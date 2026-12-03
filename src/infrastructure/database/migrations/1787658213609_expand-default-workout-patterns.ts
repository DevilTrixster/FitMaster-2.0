import type { MigrationBuilder } from 'node-pg-migrate';

import {
    defaultWorkoutPatterns,
    defaultWorkoutPlan
} from './1787602303840_base-filling-workout-patterns.js';

function updateDefaultPlans(pgm: MigrationBuilder, restoreLegacyPlan: boolean): void {
    for (const pattern of defaultWorkoutPatterns) {
        const expandedPlan = defaultWorkoutPlan(pattern);
        const legacyPlan = { ...expandedPlan, exercises: expandedPlan.exercises.slice(0, 1) };
        const [from, to] = restoreLegacyPlan
            ? [expandedPlan, legacyPlan]
            : [legacyPlan, expandedPlan];

        pgm.sql(`
            UPDATE workout_pattern
            SET workout_plan = $plan$${JSON.stringify(to)}$plan$::jsonb
            WHERE id = '${pattern.id}'
              AND type = 'DEFAULT'
              AND generation_source = 'SYSTEM'
              AND workout_plan = $plan$${JSON.stringify(from)}$plan$::jsonb;
        `);
    }
}

export function up(pgm: MigrationBuilder): void {
    updateDefaultPlans(pgm, false);
}

export function down(pgm: MigrationBuilder): void {
    updateDefaultPlans(pgm, true);
}
