export const userWorkoutFindById = `
    SELECT
        id,
        user_id,
        pattern_id,
        status,
        workout_plan,
        original_scheduled_at,
        scheduled_at,
        started_at,
        completed_at,
        created_at
    FROM user_workout
    WHERE id = $1
`;

export const userWorkoutCreate = `
    INSERT INTO user_workout (
        user_id,
        pattern_id,
        status,
        workout_plan,
        original_scheduled_at,
        scheduled_at,
        started_at,
        completed_at
    )
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
    RETURNING
        id,
        user_id,
        pattern_id,
        status,
        workout_plan,
        original_scheduled_at,
        scheduled_at,
        started_at,
        completed_at,
        created_at
`;

export const userWorkoutFindByIdAndUserId = `
    SELECT
        id,
        user_id,
        pattern_id,
        status,
        workout_plan,
        original_scheduled_at,
        scheduled_at,
        started_at,
        completed_at,
        created_at
    FROM user_workout
    WHERE id = $1
      AND user_id = $2
`;

export const userWorkoutFindByUserIdAndDateRange = `
    SELECT
        id,
        user_id,
        pattern_id,
        status,
        workout_plan,
        original_scheduled_at,
        scheduled_at,
        started_at,
        completed_at,
        created_at
    FROM user_workout
    WHERE user_id = $1
      AND scheduled_at >= $2
      AND scheduled_at < $3
    ORDER BY scheduled_at, id
`;

export const userWorkoutFindCompletedByUserIdAndDateRange = `
    SELECT
        id,
        user_id,
        pattern_id,
        status,
        workout_plan,
        original_scheduled_at,
        scheduled_at,
        started_at,
        completed_at,
        created_at
    FROM user_workout
    WHERE user_id = $1
      AND status = 'COMPLETED'
      AND completed_at >= $2
      AND completed_at < $3
    ORDER BY completed_at DESC, id DESC
`;

export const userWorkoutFindLatestByUserId = `
    SELECT
        id,
        user_id,
        pattern_id,
        status,
        workout_plan,
        original_scheduled_at,
        scheduled_at,
        started_at,
        completed_at,
        created_at
    FROM user_workout
    WHERE user_id = $1
    ORDER BY scheduled_at DESC, id DESC
    LIMIT 1
`;

export const userWorkoutUpdateStatus = `
    UPDATE user_workout
    SET
        status = $3,
        started_at = $4,
        completed_at = $5
    WHERE id = $1
      AND user_id = $2
    RETURNING
        id,
        user_id,
        pattern_id,
        status,
        workout_plan,
        original_scheduled_at,
        scheduled_at,
        started_at,
        completed_at,
        created_at
`;

export const userWorkoutReschedule = `
    UPDATE user_workout
    SET scheduled_at = $3
    WHERE id = $1
      AND user_id = $2
    RETURNING
        id,
        user_id,
        pattern_id,
        status,
        workout_plan,
        original_scheduled_at,
        scheduled_at,
        started_at,
        completed_at,
        created_at
`;

export const userWorkoutFindUpcoming = `
    SELECT *
    FROM user_workout
    WHERE user_id = $1 AND status IN ('PLANNED', 'IN_PROGRESS')
    ORDER BY scheduled_at, id
`;

export const userWorkoutFindAnalyticsRecords = `
    SELECT workout.id AS "workoutId", workout.completed_at AS "completedAt",
           (pattern.type = 'ADAPTIVE' AND pattern.generation_source = 'ADAPTATION') AS "isAdaptive",
           COALESCE(result.planned_data, workout.workout_plan) AS "plannedData",
           result.actual_data AS "actualData",
           COALESCE(replacements.data, '{}'::jsonb) AS replacements
    FROM user_workout workout
    JOIN workout_pattern pattern ON pattern.id = workout.pattern_id
    LEFT JOIN user_workout_result result ON result.user_workout_id = workout.id
    LEFT JOIN LATERAL (
        SELECT jsonb_object_agg(
            exercise.planned_exercise_id,
            jsonb_build_object('exerciseId', exercise.exercise_id, 'adaptationData', exercise.adaptation_data)
        ) AS data
        FROM user_workout_exercises exercise
        WHERE exercise.user_workout_id = workout.id
          AND (exercise.exercise_id <> exercise.planned_exercise_id OR exercise.adaptation_data IS NOT NULL)
    ) replacements ON TRUE
    WHERE workout.user_id = $1 AND workout.status = 'COMPLETED'
      AND workout.completed_at >= $2 AND workout.completed_at < $3
    ORDER BY workout.completed_at, workout.id
`;

export const userWorkoutFindLatestByPatterns = `
    SELECT DISTINCT ON (pattern_id) *
    FROM user_workout
    WHERE user_id = $1 AND pattern_id = ANY($2::uuid[])
    ORDER BY pattern_id, scheduled_at DESC, id DESC
`;

export const userWorkoutFindLatestCompletedByPatternFamily = `
    WITH RECURSIVE ancestors(workout_id, pattern_id, parent_pattern_id) AS (
        SELECT workout.id, pattern.id, pattern.parent_pattern_id
        FROM user_workout workout
        JOIN workout_pattern pattern ON workout.pattern_id = pattern.id
        JOIN user_workout_result result ON result.user_workout_id = workout.id
        WHERE workout.user_id = $1 AND workout.status = 'COMPLETED'
          AND result.actual_data IS NOT NULL
        UNION ALL
        SELECT child.workout_id, parent.id, parent.parent_pattern_id
        FROM ancestors child
        JOIN workout_pattern parent ON parent.id = child.parent_pattern_id
        WHERE child.pattern_id <> $2
    )
    SELECT workout.*
    FROM ancestors
    JOIN user_workout workout ON workout.id = ancestors.workout_id
    WHERE ancestors.pattern_id = $2
    ORDER BY workout.completed_at DESC, workout.id DESC
    LIMIT 1
`;

// Previous versions inserted a copy of the starter while generation was running.
export const userWorkoutRemoveRepeatedStarterPlans = `
    DELETE FROM user_workout candidate
    WHERE candidate.user_id = $1
      AND candidate.pattern_id = ANY($2::uuid[])
      AND candidate.status = 'PLANNED'
      AND EXISTS (
          SELECT 1
          FROM user_workout first
          WHERE first.user_id = candidate.user_id AND first.pattern_id = candidate.pattern_id
            AND first.id < candidate.id
      )
      AND NOT EXISTS (
          SELECT 1 FROM user_workout_result result WHERE result.user_workout_id = candidate.id
      )
      AND NOT EXISTS (
          SELECT 1 FROM user_workout_exercises exercise WHERE exercise.user_workout_id = candidate.id
            AND (exercise.exercise_id <> exercise.planned_exercise_id OR exercise.adaptation_data IS NOT NULL)
      )
`;
