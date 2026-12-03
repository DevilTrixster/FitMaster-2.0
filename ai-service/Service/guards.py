from __future__ import annotations

from Schema.output import GeneratedWorkoutOutput


def validate_generated_workout(
    generated: GeneratedWorkoutOutput,
    context: dict,
) -> None:
    exercises = generated.workout_plan.exercises
    ids = {exercise.exercise_id for exercise in exercises}
    if len(ids) != len(exercises):
        raise ValueError("exercise_id values must be unique")

    if sorted(item.order_index for item in exercises) != list(range(len(exercises))):
        raise ValueError("order_index values must be unique and contiguous from 0")

    if "available_exercises" in context:
        catalog = {item["id"]: item for item in context["available_exercises"]}
        invalid_ids = ids - catalog.keys()
        if invalid_ids:
            raise ValueError(f"exercise_id values {sorted(invalid_ids)} are not in available_exercises")
        for item in exercises:
            item.exercise_name = catalog[item.exercise_id]["name"]

    requirements = context.get("exercise_requirements", [])
    for group in requirements:
        count = len(ids.intersection(group["exercise_ids"]))
        if not group["min_exercises"] <= count <= group["max_exercises"]:
            raise ValueError(
                f"{group['muscle_group']} has {count} exercises, "
                f"expected {group['min_exercises']}–{group['max_exercises']}"
            )
