import { UserWorkoutStatus } from '../../shared/enum.js';
import { UserWorkout } from '../entities/workouts/UserWorkout.js';
import { WorkoutAnalyticsRecord } from '../types/workouts/WorkoutAnalyticsRecord.js';

export interface IUserWorkoutRepository {
    findById(id: number): Promise<UserWorkout | null>;
    findByIdAndUserId(id: number, userId: number, lock?: boolean): Promise<UserWorkout | null>;
    findByUserIdAndDateRange(userId: number, from: Date, to: Date): Promise<UserWorkout[]>;
    findUpcomingByUserId(userId: number): Promise<UserWorkout[]>;
    findLatestByPatternIds(userId: number, patternIds: string[]): Promise<UserWorkout[]>;
    findLatestCompletedByPatternFamily(userId: number, patternId: string): Promise<UserWorkout | null>;
    findCompletedByUserIdAndDateRange(userId: number, from: Date, to: Date): Promise<UserWorkout[]>;
    findAnalyticsRecords(userId: number, from: Date, to: Date): Promise<WorkoutAnalyticsRecord[]>;
    findLatestByUserId(userId: number): Promise<UserWorkout | null>;
    create(userWorkout: UserWorkout): Promise<UserWorkout>;
    updateStatus(
        id: number,
        userId: number,
        status: UserWorkoutStatus,
        startedAt: Date | null,
        completedAt: Date | null
    ): Promise<UserWorkout | null>;
    reschedule(id: number, userId: number, scheduledAt: Date): Promise<UserWorkout | null>;
    removeRepeatedStarterPlans(userId: number, patternIds: string[]): Promise<void>;
}
