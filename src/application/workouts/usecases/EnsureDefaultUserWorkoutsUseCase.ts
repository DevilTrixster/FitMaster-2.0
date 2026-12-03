import { User } from '../../../domain/entities/user/User.js';
import { UserWorkout } from '../../../domain/entities/workouts/UserWorkout.js';
import { UserWorkoutStatus, WorkoutPatternType } from '../../../shared/enum.js';
import { UserNotFoundError, WorkoutPatternNotFoundError } from '../../../shared/errors/index.js';
import { IDatabase, IRepositoryProvider } from '../../contracts_db/DatabaseContracts.js';
import { IEnsureDefaultUserWorkoutsUseCase } from '../Contracts.js';

import { createPlannedWorkout } from './CreateUserWorkoutUseCase.js';

const DEFAULT_PATTERN_NAMES = ['Default Chest', 'Default Back', 'Default Legs'];

function startOfDay(date: Date): number {
    return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
}

export function nextWorkoutDate(user: User, now: Date, lastScheduledAt?: Date): Date {
    const [hours, minutes] = user.preferredWorkoutTime.split(':').map(Number);
    const candidate = new Date(Math.max(now.getTime(), lastScheduledAt?.getTime() ?? 0));

    for (let offset = 0; offset <= 7; offset += 1) {
        candidate.setHours(hours, minutes, 0, 0);
        const weekday = candidate.getDay() || 7;
        if (
            user.preferredDays.includes(weekday) &&
            candidate > now &&
            (!lastScheduledAt || startOfDay(candidate) > startOfDay(lastScheduledAt))
        ) {
            return candidate;
        }
        candidate.setDate(candidate.getDate() + 1);
    }

    throw new Error(`Could not find a preferred workout day for user ${user.id}`);
}

export async function defaultPatternIds(repositories: IRepositoryProvider): Promise<string[]> {
    const patterns = await repositories
        .getUserWorkoutPatternRepository()
        .findByType(WorkoutPatternType.Default);
    return DEFAULT_PATTERN_NAMES.map((name) => {
        const pattern = patterns.find((item) => item.name === name);
        if (!pattern?.id) {
            throw new WorkoutPatternNotFoundError(name);
        }
        return pattern.id;
    });
}

async function ensureStarterWorkouts(
    repositories: IRepositoryProvider,
    user: User,
    patternIds: string[]
): Promise<UserWorkout[]> {
    const userId = user.id!;
    const repository = repositories.getUserWorkoutRepository();
    const existing = await repository.findLatestByPatternIds(userId, patternIds);
    const missingIds = patternIds.filter(
        (id) => !existing.some((workout) => workout.patternId === id)
    );
    if (!missingIds.length) return [];

    const now = new Date();
    const latest = await repository.findLatestByUserId(userId);
    const upcoming = await repository.findUpcomingByUserId(userId);
    const movable: UserWorkout[] = [];
    const patternRepository = repositories.getUserWorkoutPatternRepository();
    for (const workout of upcoming) {
        if (
            workout.status !== UserWorkoutStatus.Planned ||
            patternIds.includes(workout.patternId)
        ) {
            continue;
        }
        const rootId = await patternRepository.findRootId(workout.patternId);
        if (rootId && patternIds.includes(rootId)) {
            movable.push(workout);
        }
    }

    let lastScheduledAt = existing.reduce<Date | undefined>(
        (last, workout) => (!last || workout.scheduledAt > last ? workout.scheduledAt : last),
        undefined
    );

    // Old accounts can already have an adaptive plan even though a starter
    // workout was never scheduled. Keep occupied dates and move plans only
    // when they would otherwise run before the missing starter workouts.
    if (latest && latest.scheduledAt.getTime() >= startOfDay(now)) {
        const future = await repository.findByUserIdAndDateRange(
            userId,
            new Date(startOfDay(now)),
            new Date(latest.scheduledAt.getTime() + 1)
        );
        const movableIds = new Set(movable.map((workout) => workout.id));
        const lastFixed = future.reverse().find((workout) => !movableIds.has(workout.id));
        if (lastFixed && (!lastScheduledAt || lastFixed.scheduledAt > lastScheduledAt)) {
            lastScheduledAt = lastFixed.scheduledAt;
        }
    }

    const created: UserWorkout[] = [];
    for (const patternId of missingIds) {
        const scheduledAt = nextWorkoutDate(user, now, lastScheduledAt);
        const workout = await createPlannedWorkout(repositories, userId, {
            patternId,
            scheduledAt
        });
        created.push(workout);
        lastScheduledAt = scheduledAt;
    }

    for (const workout of movable) {
        if (startOfDay(workout.scheduledAt) <= startOfDay(lastScheduledAt!)) {
            lastScheduledAt = nextWorkoutDate(user, now, lastScheduledAt);
            await repository.reschedule(workout.id!, userId, lastScheduledAt);
        } else {
            lastScheduledAt = workout.scheduledAt;
        }
    }

    return created;
}

export class EnsureDefaultUserWorkoutsUseCase implements IEnsureDefaultUserWorkoutsUseCase {
    constructor(private readonly database: IDatabase) {}

    async execute(userId: number): Promise<UserWorkout[]> {
        return this.database.transaction(async (repositories) => {
            const user = await repositories.getUserRepository().findById(userId, true);
            if (!user) {
                throw new UserNotFoundError(userId);
            }

            const patternIds = await defaultPatternIds(repositories);
            await repositories
                .getUserWorkoutRepository()
                .removeRepeatedStarterPlans(userId, patternIds);
            return ensureStarterWorkouts(repositories, user, patternIds);
        });
    }
}
