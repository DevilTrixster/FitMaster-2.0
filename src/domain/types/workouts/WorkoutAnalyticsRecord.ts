import { UserWorkoutExerciseAdaptation } from './UserWorkoutExerciseAdaptation.js';
import { WorkoutPlan } from './WorkoutPlan.js';
import { WorkoutResult } from './WorkoutResult.js';

export interface WorkoutAnalyticsRecord {
    workoutId: number;
    completedAt: Date;
    isAdaptive: boolean;
    plannedData: WorkoutPlan;
    actualData: WorkoutResult | null;
    replacements: Record<
        number,
        { exerciseId: number; adaptationData: UserWorkoutExerciseAdaptation | null }
    >;
}
