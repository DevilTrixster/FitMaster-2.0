import { IGenerateAdaptiveWorkoutUseCase } from './Contracts.js';

export type AdaptiveWorkoutJobStatus = 'PENDING' | 'RUNNING' | 'COMPLETED' | 'FAILED' | 'SKIPPED';

export interface AdaptiveWorkoutJobSnapshot {
    workoutId: number | null;
    status: AdaptiveWorkoutJobStatus;
    updatedAt: string;
    patternId?: string;
}

export class AdaptiveWorkoutJobTracker {
    private readonly jobs = new Map<number, AdaptiveWorkoutJobSnapshot>();
    private readonly newCompletions = new Set<number>();

    constructor(
        private readonly generateAdaptiveWorkoutUseCase: IGenerateAdaptiveWorkoutUseCase
    ) {}

    start(userId: number, workoutId?: number): void {
        const current = this.getStatus(userId);
        if (current?.status === 'PENDING' || current?.status === 'RUNNING') {
            if (workoutId !== undefined) {
                this.newCompletions.add(userId);
            }
            return;
        }

        this.setStatus(userId, workoutId ?? null, 'PENDING');
        setTimeout(() => {
            void this.run(userId, workoutId ?? null);
        }, 0);
    }

    getStatus(userId: number): AdaptiveWorkoutJobSnapshot | null {
        const expiryMs = 6 * 60 * 60 * 1000;
        const now = Date.now();
        for (const [id, job] of this.jobs) {
            if (
                job.status !== 'PENDING' &&
                job.status !== 'RUNNING' &&
                now - new Date(job.updatedAt).getTime() > expiryMs
            ) {
                this.jobs.delete(id);
            }
        }

        return this.jobs.get(userId) ?? null;
    }

    private async run(userId: number, workoutId: number | null): Promise<void> {
        this.setStatus(userId, workoutId, 'RUNNING');

        try {
            let patternId: string | undefined;
            do {
                this.newCompletions.delete(userId);
                const pattern = await this.generateAdaptiveWorkoutUseCase.execute(userId);
                patternId = pattern?.id ?? patternId;
            } while (this.newCompletions.has(userId));

            this.setStatus(userId, workoutId, patternId ? 'COMPLETED' : 'SKIPPED', patternId);
        } catch (error) {
            this.setStatus(userId, workoutId, 'FAILED');
            console.error(`[Adaptation] Failed to generate a workout for user ${userId}:`, error);
        } finally {
            this.newCompletions.delete(userId);
        }
    }

    private setStatus(
        userId: number,
        workoutId: number | null,
        status: AdaptiveWorkoutJobStatus,
        patternId?: string
    ): void {
        this.jobs.set(userId, {
            workoutId,
            status,
            updatedAt: new Date().toISOString(),
            ...(patternId ? { patternId } : {})
        });
    }
}
