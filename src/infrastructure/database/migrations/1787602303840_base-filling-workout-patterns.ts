import type { ColumnDefinitions, MigrationBuilder } from 'node-pg-migrate';

export const shorthands: ColumnDefinitions | undefined = undefined;

export const defaultWorkoutPatterns = [
    {
        id: '22222222-2222-4222-8222-222222222222',
        name: 'Default Chest',
        restSeconds: 90,
        exercises: [
            [2, 'Жим штанги лежа', 3, 10],
            [42, 'Жим гантелей на наклонной скамье', 3, 10],
            [44, 'Сведение рук в кроссовере (верхние блоки)', 2, 12],
            [49, 'Разгибание рук на верхнем блоке (трицепс)', 2, 12],
            [60, 'Отжимания с узкой постановкой рук', 2, 8]
        ]
    },
    {
        id: '33333333-3333-4333-8333-333333333333',
        name: 'Default Back',
        restSeconds: 120,
        exercises: [
            [6, 'Подтягивания широким хватом', 3, 8],
            [29, 'Тяга нижнего блока к поясу', 3, 10],
            [22, 'Тяга гантели к поясу одной рукой', 2, 10],
            [21, 'Гиперэкстензия (в тренажере)', 2, 12],
            [12, 'Сгибание рук с гантелями (бицепс)', 2, 12],
            [89, 'Сгибание рук на бицепс на скамье Скотта', 2, 12]
        ]
    },
    {
        id: '44444444-4444-4444-8444-444444444444',
        name: 'Default Legs',
        restSeconds: 120,
        exercises: [
            [1, 'Приседания со штангой на плечах', 3, 10],
            [43, 'Румынская тяга с гантелями', 3, 10],
            [14, 'Жим ногами в тренажере', 2, 12],
            [23, 'Подъем на носки стоя (в тренажере)', 2, 15],
            [19, 'Скручивания на пресс лежа', 2, 12],
            [20, 'Планка', 2, '00:30']
        ]
    }
] as const;

export function defaultWorkoutPlan(pattern: (typeof defaultWorkoutPatterns)[number]) {
    return {
        restSeconds: pattern.restSeconds,
        exercises: pattern.exercises.map(([exerciseId, exerciseName, sets, value], orderIndex) => ({
            exerciseId,
            exerciseName,
            orderIndex,
            sets,
            target: [
                typeof value === 'number'
                    ? { type: 'reps', metric: 'count', value }
                    : { type: 'duration', metric: 'min_sec', value }
            ]
        }))
    };
}

export async function up(pgm: MigrationBuilder): Promise<void> {
    // Шаблон последнняя надежда
    pgm.sql(`
        INSERT INTO workout_pattern (id, name, type, generation_source, workout_plan)
        VALUES ('11111111-1111-4111-8111-111111111111','Fallback', 'FALLBACK', 'SYSTEM',
            '{
                "exercises": [
                    {
                        "exerciseId": 8,
                        "exerciseName": "Приседания с собственным весом",
                        "orderIndex": 0,
                        "sets": 3,
                        "target": [
                            {
                                "type": "reps",
                                "metric": "count",
                                "value": 12
                            }
                        ]
                    },
                    {
                        "exerciseId": 7,
                        "exerciseName": "Отжимания от пола",
                        "orderIndex": 1,
                        "sets": 3,
                        "target": [
                            {
                                "type": "reps",
                                "metric": "count",
                                "value": 10
                            }
                        ]
                    },
                    {
                        "exerciseId": 20,
                        "exerciseName": "Планка",
                        "orderIndex": 2,
                        "sets": 3,
                        "target": [
                            {
                                "type": "duration",
                                "metric": "min_sec",
                                "value": "00:30"
                            }
                        ]
                    }
                ],
                "restSeconds": 60
            }'::jsonb
        )
        ON CONFLICT (id) DO NOTHING;    
    `);

    for (const pattern of defaultWorkoutPatterns) {
        pgm.sql(`
            INSERT INTO workout_pattern (id, name, type, generation_source, workout_plan)
            VALUES ('${pattern.id}', '${pattern.name}', 'DEFAULT', 'SYSTEM',
                $plan$${JSON.stringify(defaultWorkoutPlan(pattern))}$plan$::jsonb
            )
            ON CONFLICT (id) DO NOTHING;
        `);
    }
}

export async function down(pgm: MigrationBuilder): Promise<void> {
    pgm.sql(`
        DELETE FROM workout_pattern
        WHERE id IN (
            '11111111-1111-4111-8111-111111111111',
            '22222222-2222-4222-8222-222222222222',
            '33333333-3333-4333-8333-333333333333',
            '44444444-4444-4444-8444-444444444444'
        );
    `);
}
