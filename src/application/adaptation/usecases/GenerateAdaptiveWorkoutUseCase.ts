import { IExerciseMuscleGroupRepository } from '../../../domain/repositories/IExerciseMuscleGroupRepository.js';
import { UserWorkout } from '../../../domain/entities/workouts/UserWorkout.js';
import { UserWorkoutExercise } from '../../../domain/entities/workouts/UserWorkoutExercise.js';
import { UserWorkoutPattern } from '../../../domain/entities/workouts/UserWorkoutPattern.js';
import { UserWorkoutResult } from '../../../domain/entities/workouts/UserWorkoutResult.js';
import {
    UserWorkoutStatus,
    WorkoutPatternGeneration,
    WorkoutPatternType
} from '../../../shared/enum.js';
import { IDatabase, IRepositoryProvider } from '../../contracts_db/DatabaseContracts.js';
import { createPlannedWorkout } from '../../workouts/usecases/CreateUserWorkoutUseCase.js';
import { CreateWorkoutPatternUseCase } from '../../workouts/usecases/CreateWorkoutPatternUseCase.js';
import {
    defaultPatternIds,
    nextWorkoutDate
} from '../../workouts/usecases/EnsureDefaultUserWorkoutsUseCase.js';
import {
    AdaptationGenerateClientRequest,
    AdaptationProfilePayload,
    AdaptationWorkoutPayload,
    IAdaptationClient,
    IGenerateAdaptiveWorkoutUseCase
} from '../Contracts.js';

type CatalogItem = AdaptationWorkoutPayload['exerciseCatalog'][number];

export class GenerateAdaptiveWorkoutUseCase implements IGenerateAdaptiveWorkoutUseCase {
    constructor(
        private readonly database: IDatabase,
        private readonly adaptationClient: IAdaptationClient,
        private readonly createWorkoutPatternUseCase: CreateWorkoutPatternUseCase
    ) {}

    async execute(userId: number): Promise<UserWorkoutPattern | null> {
        let lastPattern: UserWorkoutPattern | null = null;

        while (true) {
            const source = await this.database.transaction((repositories) =>
                this.findNextSource(repositories, userId)
            );
            if (!source) return lastPattern;

            const payload = await this.buildRequest(userId, source.id!);
            const response = await this.adaptationClient.generate(payload);
            if (response.userId !== userId) {
                throw new Error('AI service returned an unexpected userId');
            }

            const pattern = await this.database.transaction(async (repositories) => {
                const user = await repositories.getUserRepository().findById(userId, true);
                if (!user) return null;

                const currentSource = await this.findNextSource(repositories, userId);
                if (currentSource?.id !== source.id) return null;

                const pattern = await this.createWorkoutPatternUseCase.execute(
                    {
                        parentPatternId: payload.workout.patternId,
                        name: response.generatedWorkout.name,
                        type: WorkoutPatternType.Adaptive,
                        generationSource: WorkoutPatternGeneration.Adaptation,
                        patternData: response.generatedWorkout.workoutPlan
                    },
                    repositories
                );

                const lastWorkout = await repositories
                    .getUserWorkoutRepository()
                    .findLatestByUserId(userId);
                await createPlannedWorkout(repositories, userId, {
                    patternId: pattern.id!,
                    scheduledAt: nextWorkoutDate(user, new Date(), lastWorkout?.scheduledAt)
                });
                return pattern;
            });

            if (pattern) {
                lastPattern = pattern;
            }
        }
    }

    private async findNextSource(
        repositories: IRepositoryProvider,
        userId: number
    ): Promise<UserWorkout | null> {
        const workouts = repositories.getUserWorkoutRepository();
        const patterns = repositories.getUserWorkoutPatternRepository();
        const cycle = await defaultPatternIds(repositories);
        const upcoming = await workouts.findUpcomingByUserId(userId);
        if (upcoming.length >= cycle.length) return null;

        const occupied = new Set<string>();
        for (const workout of upcoming) {
            const root = await patterns.findRootId(workout.patternId);
            if (root) occupied.add(root);
        }

        const lastWorkout = await workouts.findLatestByUserId(userId);
        const lastRoot = lastWorkout ? await patterns.findRootId(lastWorkout.patternId) : null;
        const lastIndex = lastRoot ? cycle.indexOf(lastRoot) : -1;
        for (let step = 1; step <= cycle.length; step += 1) {
            const root = cycle[(lastIndex + step) % cycle.length];
            if (occupied.has(root)) continue;

            const source = await workouts.findLatestCompletedByPatternFamily(userId, root);
            if (source) return source;
        }

        return null;
    }

    private async buildRequest(
        userId: number,
        workoutId: number
    ): Promise<AdaptationGenerateClientRequest> {
        return this.database.transaction(async (repositories) => {
            const userRepository = repositories.getUserRepository();
            const workoutRepository = repositories.getUserWorkoutRepository();
            const workoutExerciseRepository = repositories.getUserWorkoutExerciseRepository();
            const resultRepository = repositories.getUserWorkoutResultRepository();
            const exerciseRepository = repositories.getExerciseRepository();
            const exerciseMuscleGroupRepository = repositories.getExerciseMuscleGroupRepository();
            const muscleGroupRepository = repositories.getMuscleGroupRepository();

            const user = await userRepository.findById(userId);
            if (!user) throw new Error(`User ${userId} not found for adaptation`);

            const workout = await workoutRepository.findByIdAndUserId(workoutId, userId);
            if (!workout) throw new Error(`Workout ${workoutId} not found for adaptation`);
            if (workout.status !== UserWorkoutStatus.Completed) {
                throw new Error(`Workout ${workoutId} must be completed before adaptation`);
            }

            const currentResult = await resultRepository.findByUserWorkoutId(workoutId);
            if (!currentResult?.actualData) {
                throw new Error(`Workout result for ${workoutId} is not available for adaptation`);
            }

            const from = new Date(user.createdAt);
            const to = new Date();
            const allCompletedWorkouts = await workoutRepository.findCompletedByUserIdAndDateRange(
                userId,
                from,
                to
            );
            // The AI uses recent history; sending every workout since registration
            // only grows the request and delays generation. Keep the latest 9,
            // including the workout just completed (up to 8 previous sessions).
            const completedWorkouts = [...allCompletedWorkouts]
                .sort((a, b) => {
                    const dateA = new Date(a.completedAt ?? a.scheduledAt).getTime();
                    const dateB = new Date(b.completedAt ?? b.scheduledAt).getTime();
                    return dateB - dateA;
                })
                .slice(0, 9)
                .sort((a, b) => {
                    const dateA = new Date(a.completedAt ?? a.scheduledAt).getTime();
                    const dateB = new Date(b.completedAt ?? b.scheduledAt).getTime();
                    return dateA - dateB;
                });
            const completedWorkoutIds = completedWorkouts
                .map((item) => item.id)
                .filter((id): id is number => id !== undefined);
            const historicalResults = await resultRepository.findByUserWorkoutIds(completedWorkoutIds);
            const resultsByWorkoutId = new Map(
                historicalResults.map((item) => [item.userWorkoutId, item])
            );

            // All repositories in this transaction share one PoolClient. Do not run
            // queries concurrently on that client; pg queues them and emits a warning.
            const workoutExercisesByWorkoutId = new Map<
                number,
                Awaited<ReturnType<typeof workoutExerciseRepository.findByWorkoutId>>
            >();
            for (const id of completedWorkoutIds) {
                const exercises = await workoutExerciseRepository.findByWorkoutId(id);
                workoutExercisesByWorkoutId.set(id, exercises);
            }

            const historicalExerciseIds = new Set<number>();
            for (const historicalWorkout of completedWorkouts) {
                for (const item of historicalWorkout.workoutPlan.exercises) {
                    historicalExerciseIds.add(item.exerciseId);
                }
                const historicalResult = resultsByWorkoutId.get(historicalWorkout.id!);
                for (const item of historicalResult?.actualData?.exercises ?? []) {
                    historicalExerciseIds.add(item.exerciseId);
                }
                for (const item of workoutExercisesByWorkoutId.get(historicalWorkout.id!) ?? []) {
                    historicalExerciseIds.add(item.exerciseId);
                    historicalExerciseIds.add(item.plannedExerciseId);
                }
            }

            for (const item of workout.workoutPlan.exercises) {
                historicalExerciseIds.add(item.exerciseId);
            }
            for (const item of currentResult.actualData.exercises) {
                historicalExerciseIds.add(item.exerciseId);
            }

            const activeExercises = await exerciseRepository.findAllActive();
            for (const item of activeExercises) historicalExerciseIds.add(item.id!);

            const catalogExercises = await exerciseRepository.findByIds([...historicalExerciseIds]);
            const muscleGroups = await muscleGroupRepository.findAll();
            const muscleGroupsById = new Map(muscleGroups.map((group) => [group.id!, group]));
            const exerciseMuscleGroups = await this.loadMuscleGroups(
                exerciseMuscleGroupRepository,
                [...historicalExerciseIds]
            );
            const catalogById = this.buildCatalog(
                catalogExercises,
                exerciseMuscleGroups,
                muscleGroupsById
            );

            const profile = this.buildProfile(user);
            const currentWorkoutExercises =
                workoutExercisesByWorkoutId.get(workoutId) ??
                (await workoutExerciseRepository.findByWorkoutId(workoutId));
            const currentCatalog = new Map(
                [...catalogById].filter(([, exercise]) => exercise.isActive)
            );
            // Keep muscle data for inactive exercises from the completed workout as well.
            for (const exercise of this.buildHistoricalCatalog(
                workout,
                currentResult,
                currentWorkoutExercises,
                catalogById
            )) {
                currentCatalog.set(exercise.id, exercise);
            }
            const currentWorkout = this.buildWorkoutPayload(
                workout,
                currentResult,
                currentWorkoutExercises,
                [...currentCatalog.values()]
            );

            const history = completedWorkouts
                .filter((item) => item.id !== workoutId)
                .map((historicalWorkout) => {
                    const result = resultsByWorkoutId.get(historicalWorkout.id!);
                    if (!result?.actualData) return null;
                    const catalog = this.buildHistoricalCatalog(
                        historicalWorkout,
                        result,
                        workoutExercisesByWorkoutId.get(historicalWorkout.id!) ?? [],
                        catalogById
                    );
                    return this.buildWorkoutPayload(
                        historicalWorkout,
                        result,
                        workoutExercisesByWorkoutId.get(historicalWorkout.id!) ?? [],
                        catalog
                    );
                })
                .filter((item): item is AdaptationWorkoutPayload => item !== null);

            return {
                profile,
                workout: currentWorkout,
                history
            };
        });
    }

    private buildProfile(user: {
        id?: number;
        nickname: string;
        email: string;
        firstName: string;
        lastName: string;
        birthDate: string;
        gender: string;
        height: number;
        weight: number;
        avatarUrl: string | null;
        preferredWorkoutTime: string;
        preferredDays: number[];
        experienceLevel: string;
        fitnessGoal: string;
        createdAt: Date;
        updatedAt: Date;
    }): AdaptationProfilePayload {
        return {
            id: user.id!,
            nickname: user.nickname,
            email: user.email,
            firstName: user.firstName,
            lastName: user.lastName,
            birthDate: user.birthDate,
            gender: user.gender,
            height: user.height,
            weight: user.weight,
            avatarUrl: user.avatarUrl,
            preferredWorkoutTime: user.preferredWorkoutTime,
            preferredDays: user.preferredDays,
            experienceLevel: user.experienceLevel,
            fitnessGoal: user.fitnessGoal,
            createdAt: user.createdAt,
            updatedAt: user.updatedAt
        };
    }

    private buildWorkoutPayload(
        workout: UserWorkout,
        result: UserWorkoutResult,
        workoutExercises: UserWorkoutExercise[],
        exerciseCatalog: CatalogItem[]
    ): AdaptationWorkoutPayload {
        if (!workout.id || !result.actualData) {
            throw new Error('Workout payload requires persisted workout and result');
        }

        return {
            userId: workout.userId,
            sourceWorkoutId: workout.id,
            patternId: workout.patternId,
            status: workout.status,
            originalScheduledAt: workout.originalScheduledAt,
            scheduledAt: workout.scheduledAt,
            startedAt: workout.startedAt,
            completedAt: workout.completedAt,
            plannedData: workout.workoutPlan,
            actualData: result.actualData,
            replacements: workoutExercises.map((item) => ({
                plannedExerciseId: item.plannedExerciseId,
                exerciseId: item.exerciseId,
                adaptationData: item.adaptationData
            })),
            exerciseCatalog
        };
    }

    private buildHistoricalCatalog(
        workout: UserWorkout,
        result: UserWorkoutResult,
        workoutExercises: UserWorkoutExercise[],
        catalogById: Map<number, CatalogItem>
    ): CatalogItem[] {
        const ids = new Set<number>();
        for (const item of workout.workoutPlan.exercises) ids.add(item.exerciseId);
        for (const item of result.actualData?.exercises ?? []) ids.add(item.exerciseId);
        for (const item of workoutExercises) {
            ids.add(item.plannedExerciseId);
            ids.add(item.exerciseId);
        }
        return [...ids]
            .map((id) => catalogById.get(id))
            .filter((item): item is CatalogItem => Boolean(item));
    }

    private buildCatalog(
        exercises: Array<{
            id?: number;
            name: string;
            equipmentType: string;
            isActive: boolean;
        }>,
        relationsByExerciseId: Map<number, Awaited<ReturnType<IExerciseMuscleGroupRepository['findByExerciseId']>>>,
        muscleGroupsById: Map<number, { id?: number; code: string; name: string }>
    ): Map<number, CatalogItem> {
        return new Map(
            exercises.map((exercise) => [
                exercise.id!,
                {
                    id: exercise.id!,
                    name: exercise.name,
                    equipmentType: exercise.equipmentType,
                    isActive: exercise.isActive,
                    muscleGroups: (relationsByExerciseId.get(exercise.id!) ?? [])
                        .map((relation) => {
                            const group = muscleGroupsById.get(relation.muscleGroupId);
                            if (!group) return null;
                            return {
                                code: group.code,
                                name: group.name,
                                loadRatio: relation.loadRatio,
                                isPrimary: relation.isPrimary
                            };
                        })
                        .filter((value): value is NonNullable<typeof value> => value !== null)
                }
            ] as const)
        );
    }

    private async loadMuscleGroups(
        repository: IExerciseMuscleGroupRepository,
        exerciseIds: number[]
    ): Promise<
        Map<number, Awaited<ReturnType<IExerciseMuscleGroupRepository['findByExerciseId']>>>
    > {
        // The repository belongs to the same transaction-bound PoolClient, so
        // queries must be sequential rather than issued via Promise.all.
        const rows = new Map<
            number,
            Awaited<ReturnType<IExerciseMuscleGroupRepository['findByExerciseId']>>
        >();
        for (const exerciseId of exerciseIds) {
            rows.set(exerciseId, await repository.findByExerciseId(exerciseId));
        }
        return rows;
    }
}
