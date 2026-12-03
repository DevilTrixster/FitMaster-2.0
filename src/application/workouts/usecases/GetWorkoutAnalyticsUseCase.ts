import { UserWorkoutExerciseTarget } from '../../../domain/types/workouts/UserWorkoutExerciseTarget.js';
import { WorkoutAnalyticsRecord } from '../../../domain/types/workouts/WorkoutAnalyticsRecord.js';
import { WorkoutValue } from '../../../domain/types/workouts/WorkoutValue.js';
import { MetricType, Muscle } from '../../../shared/enum.js';
import { IDatabase } from '../../contracts_db/DatabaseContracts.js';

const muscleGroups = new Set([
    Muscle.Chest,
    Muscle.Back,
    Muscle.Shoulders,
    Muscle.Legs,
    Muscle.Arms,
    Muscle.Core
]);
const metricTypes = Object.values(MetricType);

type Metrics = Partial<Record<MetricType, number>>;
type BestSets = Partial<Record<MetricType, { value: number; values: WorkoutValue[] }>>;

function readMetrics(values: Array<WorkoutValue | UserWorkoutExerciseTarget>): Metrics {
    const metrics: Metrics = {};
    for (const item of values) {
        const type = 'type' in item ? item.type : item.metric;
        const { value } = item;
        if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {
            metrics[type] = value;
        } else if (type === MetricType.Duration && typeof value === 'string') {
            const parts = /^(\d+):([0-5]\d)$/.exec(value);
            if (parts) metrics[type] = Number(parts[1]) * 60 + Number(parts[2]);
        }
    }
    return metrics;
}

function validRating(value: number | undefined): number | null {
    return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 5
        ? value
        : null;
}

function summarizeWorkout(
    record: WorkoutAnalyticsRecord,
    loadByExercise: Map<number, Map<Muscle, number>>
) {
    const muscleSets: Partial<Record<Muscle, number>> = {};
    let completedSets = 0;
    let volumeKg: number | null = null;
    let targetSets = 0;
    let metTargetSets = 0;

    const plans = new Map(
        record.plannedData.exercises.map((exercise) => {
            const replacement = record.replacements[exercise.exerciseId];
            return [
                exercise.orderIndex,
                {
                    exerciseId: replacement?.exerciseId ?? exercise.exerciseId,
                    sets: replacement?.adaptationData?.sets ?? exercise.sets,
                    target: readMetrics(replacement?.adaptationData?.target ?? exercise.target)
                }
            ];
        })
    );
    const actualByOrder = new Map(
        (record.actualData?.exercises ?? []).map((exercise) => [exercise.orderIndex, exercise])
    );

    if (record.isAdaptive && record.actualData) {
        for (const [order, plan] of plans) {
            const actual = actualByOrder.get(order);
            const plannedMetrics = metricTypes.filter((type) => plan.target[type] !== undefined);
            if (!plannedMetrics.length || (actual && actual.exerciseId !== plan.exerciseId))
                continue;

            targetSets += plan.sets;
            for (const values of (actual?.actualValues ?? []).slice(0, plan.sets)) {
                if (!values?.length) continue;
                const metrics = readMetrics(values);
                if (plannedMetrics.every((type) => (metrics[type] ?? -1) >= plan.target[type]!)) {
                    metTargetSets += 1;
                }
            }
        }
    }

    const exercises = (record.actualData?.exercises ?? []).map((exercise) => {
        const best: BestSets = {};
        let exerciseSets = 0;
        for (const values of exercise.actualValues) {
            if (!values?.length) continue;
            const metrics = readMetrics(values);
            const activity = [metrics.reps, metrics.duration, metrics.distance].filter(
                (value) => value !== undefined
            );
            if (activity.length ? !activity.some((value) => value > 0) : !metrics.weight) continue;

            exerciseSets += 1;
            if (metrics.reps && metrics.weight) {
                volumeKg = (volumeKg ?? 0) + metrics.reps * metrics.weight;
            }
            for (const type of metricTypes) {
                const value = metrics[type];
                const previous = best[type];
                const previousReps = previous?.values.find(
                    (item) => item.type === MetricType.Reps
                )?.value;
                if (
                    value &&
                    (!previous ||
                        value > previous.value ||
                        (value === previous.value &&
                            (metrics.reps ?? 0) > Number(previousReps ?? 0)))
                ) {
                    best[type] = { value, values };
                }
            }
        }

        completedSets += exerciseSets;
        const weights = loadByExercise.get(exercise.exerciseId);
        if (exerciseSets && weights) {
            const totalWeight = [...weights.values()].reduce((total, weight) => total + weight, 0);
            for (const [group, weight] of weights) {
                muscleSets[group] =
                    (muscleSets[group] ?? 0) + (exerciseSets * weight) / totalWeight;
            }
        }

        const plan = plans.get(exercise.orderIndex);
        return {
            exerciseId: exercise.exerciseId,
            name: exercise.exerciseName,
            best,
            target: plan?.exerciseId === exercise.exerciseId ? plan.target : {}
        };
    });

    return {
        workoutId: record.workoutId,
        completedAt: record.completedAt,
        wellness: validRating(record.actualData?.wellness),
        fatigue: validRating(record.actualData?.fatigue),
        completedSets,
        volumeKg,
        muscleSets,
        exercises,
        isAdaptive: record.isAdaptive,
        targetSets,
        metTargetSets
    };
}

export class GetWorkoutAnalyticsUseCase {
    constructor(private readonly database: IDatabase) {}

    async execute(userId: number, from: Date, to: Date) {
        return this.database.transaction(async (repositories) => {
            const records = await repositories
                .getUserWorkoutRepository()
                .findAnalyticsRecords(userId, from, to);
            const exerciseIds = [
                ...new Set(
                    records.flatMap((record) =>
                        (record.actualData?.exercises ?? []).map((exercise) => exercise.exerciseId)
                    )
                )
            ];
            const loadByExercise = new Map<number, Map<Muscle, number>>();
            if (exerciseIds.length) {
                const groups = await repositories.getMuscleGroupRepository().findAll();
                const groupsById = new Map(groups.map((group) => [group.id, group]));
                const links = await repositories
                    .getExerciseMuscleGroupRepository()
                    .findByExerciseIds(exerciseIds);
                for (const link of links) {
                    let group = groupsById.get(link.muscleGroupId);
                    while (group?.parentId != null) {
                        group = groupsById.get(group.parentId);
                    }
                    if (!group || !muscleGroups.has(group.code) || link.loadRatio <= 0) continue;

                    const weights =
                        loadByExercise.get(link.exerciseId) ?? new Map<Muscle, number>();
                    weights.set(group.code, (weights.get(group.code) ?? 0) + link.loadRatio);
                    loadByExercise.set(link.exerciseId, weights);
                }
            }
            return records.map((record) => summarizeWorkout(record, loadByExercise));
        });
    }
}
