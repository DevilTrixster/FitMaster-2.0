import { QueryResultRow } from 'pg';

import { UserWorkout } from '../../../domain/entities/workouts/UserWorkout.js';
import { IUserWorkoutRepository } from '../../../domain/repositories/IUserWorkoutRepository.js';
import { WorkoutAnalyticsRecord } from '../../../domain/types/workouts/WorkoutAnalyticsRecord.js';
import { UserWorkoutStatus } from '../../../shared/enum.js';
import { IDatabaseExecutor } from '../../database/IDatabaseExecutor.js';

import {
    userWorkoutFindById,
    userWorkoutCreate,
    userWorkoutFindByIdAndUserId,
    userWorkoutFindByUserIdAndDateRange,
    userWorkoutFindAnalyticsRecords,
    userWorkoutFindCompletedByUserIdAndDateRange,
    userWorkoutFindLatestByPatterns,
    userWorkoutFindLatestByUserId,
    userWorkoutFindLatestCompletedByPatternFamily,
    userWorkoutFindUpcoming,
    userWorkoutRemoveRepeatedStarterPlans,
    userWorkoutUpdateStatus,
    userWorkoutReschedule
} from './query/UserWorkoutQuery.js';

interface UserWorkoutRow extends QueryResultRow {
    id: number;
    user_id: number;
    pattern_id: string;
    status: UserWorkout['status'];
    workout_plan: UserWorkout['workoutPlan'];
    original_scheduled_at: Date;
    scheduled_at: Date;
    started_at: Date | null;
    completed_at: Date | null;
    created_at: Date;
}

export class UserWorkoutRepository implements IUserWorkoutRepository {
    constructor(private readonly executor: IDatabaseExecutor) {}

    private mapToEntity(row: UserWorkoutRow): UserWorkout {
        return new UserWorkout({
            id: row.id,
            userId: row.user_id,
            patternId: row.pattern_id,
            status: row.status,
            workoutPlan: row.workout_plan,
            originalScheduledAt: row.original_scheduled_at,
            scheduledAt: row.scheduled_at,
            startedAt: row.started_at,
            completedAt: row.completed_at,
            createdAt: row.created_at
        });
    }

    async findById(id: number): Promise<UserWorkout | null> {
        const result = await this.executor.query<UserWorkoutRow>(
            userWorkoutFindById,
            [id]
        );

        if (result.rows.length === 0) {
            return null;
        }

        return this.mapToEntity(result.rows[0]);
    }

    async findByIdAndUserId(
        id: number,
        userId: number,
        lock = false
    ): Promise<UserWorkout | null> {
        const query = lock ? `${userWorkoutFindByIdAndUserId} FOR UPDATE` : userWorkoutFindByIdAndUserId;
        const result = await this.executor.query<UserWorkoutRow>(
            query,
            [id, userId]
        );

        if (result.rows.length === 0) {
            return null;
        }

        return this.mapToEntity(result.rows[0]);
    }

    async findUpcomingByUserId(userId: number): Promise<UserWorkout[]> {
        const result = await this.executor.query<UserWorkoutRow>(userWorkoutFindUpcoming, [userId]);
        return result.rows.map((row) => this.mapToEntity(row));
    }

    async findAnalyticsRecords(userId: number, from: Date, to: Date): Promise<WorkoutAnalyticsRecord[]> {
        const result = await this.executor.query<WorkoutAnalyticsRecord>(
            userWorkoutFindAnalyticsRecords,
            [userId, from, to]
        );
        return result.rows;
    }

    async findLatestByPatternIds(userId: number, patternIds: string[]): Promise<UserWorkout[]> {
        const result = await this.executor.query<UserWorkoutRow>(userWorkoutFindLatestByPatterns, [
            userId,
            patternIds
        ]);
        return result.rows.map((row) => this.mapToEntity(row));
    }

    async findLatestCompletedByPatternFamily(userId: number, patternId: string): Promise<UserWorkout | null> {
        const result = await this.executor.query<UserWorkoutRow>(
            userWorkoutFindLatestCompletedByPatternFamily,
            [userId, patternId]
        );
        return result.rows[0] ? this.mapToEntity(result.rows[0]) : null;
    }

    async findByUserIdAndDateRange(
        userId: number,
        from: Date,
        to: Date
    ): Promise<UserWorkout[]> {
        const result = await this.executor.query<UserWorkoutRow>(
            userWorkoutFindByUserIdAndDateRange,
            [userId, from, to]
        );

        return result.rows.map((row) => this.mapToEntity(row));
    }

    async findCompletedByUserIdAndDateRange(
        userId: number,
        from: Date,
        to: Date
    ): Promise<UserWorkout[]> {
        const result = await this.executor.query<UserWorkoutRow>(
            userWorkoutFindCompletedByUserIdAndDateRange,
            [userId, from, to]
        );

        return result.rows.map((row) => this.mapToEntity(row));
    }

    async findLatestByUserId(userId: number): Promise<UserWorkout | null> {
        const result = await this.executor.query<UserWorkoutRow>(
            userWorkoutFindLatestByUserId,
            [userId]
        );

        if (result.rows.length === 0) {
            return null;
        }

        return this.mapToEntity(result.rows[0]);
    }

    async create(userWorkout: UserWorkout): Promise<UserWorkout> {
        const result = await this.executor.query<UserWorkoutRow>(
            userWorkoutCreate,
            [
                userWorkout.userId,
                userWorkout.patternId,
                userWorkout.status,
                userWorkout.workoutPlan,
                userWorkout.originalScheduledAt,
                userWorkout.scheduledAt,
                userWorkout.startedAt,
                userWorkout.completedAt
            ]
        );

        return this.mapToEntity(result.rows[0]);
    }

    async updateStatus(
        id: number,
        userId: number,
        status: UserWorkoutStatus,
        startedAt: Date | null,
        completedAt: Date | null
    ): Promise<UserWorkout | null> {
        const result = await this.executor.query<UserWorkoutRow>(
            userWorkoutUpdateStatus,
            [id, userId, status, startedAt, completedAt]
        );

        if (result.rows.length === 0) {
            return null;
        }

        return this.mapToEntity(result.rows[0]);
    }

    async reschedule(
        id: number,
        userId: number,
        scheduledAt: Date
    ): Promise<UserWorkout | null> {
        const result = await this.executor.query<UserWorkoutRow>(
            userWorkoutReschedule,
            [id, userId, scheduledAt]
        );

        if (result.rows.length === 0) {
            return null;
        }

        return this.mapToEntity(result.rows[0]);
    }

    async removeRepeatedStarterPlans(userId: number, patternIds: string[]): Promise<void> {
        await this.executor.query(`
            SELECT id FROM user_workout
            WHERE user_id = $1 AND pattern_id = ANY($2::uuid[]) AND status = 'PLANNED'
            FOR UPDATE
        `, [userId, patternIds]);
        await this.executor.query(userWorkoutRemoveRepeatedStarterPlans, [userId, patternIds]);
    }
}
