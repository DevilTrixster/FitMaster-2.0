import { UserWorkout } from '../../../domain/entities/workouts/UserWorkout.js';
import { UserWorkoutExercise } from '../../../domain/entities/workouts/UserWorkoutExercise.js';
import { UserWorkoutStatus } from '../../../shared/enum.js';
import {
    ExerciseNotFoundError,
    InactiveExerciseError,
    InvalidWorkoutPlanError,
    UserNotFoundError,
    WorkoutPatternNotFoundError
} from '../../../shared/errors/index.js';
import { IDatabase, IRepositoryProvider } from '../../contracts_db/DatabaseContracts.js';
import { ICreateUserWorkoutUseCase } from '../Contracts.js';
import { CreateUserWorkoutRequest } from '../DTO.js';
import { workoutPlanSchema } from '../validation/WorkoutPlanSchema.js';

export class CreateUserWorkoutUseCase implements ICreateUserWorkoutUseCase {
    constructor(private readonly database: IDatabase) {}

    async execute(userId: number, request: CreateUserWorkoutRequest): Promise<UserWorkout> {
        return this.database.transaction(async (repositories) => {
            const user = await repositories.getUserRepository().findById(userId, true);
            if (!user) {
                throw new UserNotFoundError(userId);
            }

            return createPlannedWorkout(repositories, userId, request);
        });
    }
}

export async function createPlannedWorkout(
    repositories: IRepositoryProvider,
    userId: number,
    { patternId, scheduledAt }: CreateUserWorkoutRequest
): Promise<UserWorkout> {
    const pattern = await repositories.getUserWorkoutPatternRepository().findById(patternId);
    if (!pattern) {
        throw new WorkoutPatternNotFoundError(patternId);
    }

    const parsedPlan = workoutPlanSchema.safeParse(pattern.patternData);
    if (!parsedPlan.success) {
        throw new InvalidWorkoutPlanError(parsedPlan.error);
    }

    const exerciseIds = parsedPlan.data.exercises.map(({ exerciseId }) => exerciseId);
    const exercises = await repositories.getExerciseRepository().findByIds(exerciseIds);
    const exercisesById = new Map(exercises.map((exercise) => [exercise.id, exercise]));
    for (const exerciseId of exerciseIds) {
        const exercise = exercisesById.get(exerciseId);
        if (!exercise) {
            throw new ExerciseNotFoundError(exerciseId);
        }
        if (!exercise.isActive) {
            throw new InactiveExerciseError(exerciseId);
        }
    }

    const workout = await repositories.getUserWorkoutRepository().create(
        new UserWorkout({
            userId,
            patternId,
            status: UserWorkoutStatus.Planned,
            workoutPlan: parsedPlan.data,
            originalScheduledAt: scheduledAt,
            scheduledAt
        })
    );
    const repository = repositories.getUserWorkoutExerciseRepository();
    for (const { exerciseId } of parsedPlan.data.exercises) {
        await repository.create(
            new UserWorkoutExercise({
                userWorkoutId: workout.id!,
                plannedExerciseId: exerciseId,
                exerciseId,
                adaptationData: null
            })
        );
    }

    return workout;
}
