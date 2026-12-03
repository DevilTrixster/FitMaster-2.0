from __future__ import annotations

from collections import Counter
from typing import Any


MUSCLE_GROUPS = {
    "CHEST": {"CHEST", "UPPER_CHEST", "MID_CHEST", "LOWER_CHEST"},
    "TRICEPS": {"TRICEPS"},
    "BACK": {"BACK", "LATS", "TRAPS", "RHOMBOIDS", "TERES_MAJOR", "SPINAL_ERECTORS"},
    "BICEPS": {"BICEPS"},
    "LEGS": {"LEGS", "QUADRICEPS", "GLUTES", "HAMSTRINGS", "ADDUCTORS", "CALVES"},
    "CORE": {"CORE", "RECTUS_ABDOMINIS", "OBLIQUES", "TRANSVERSE_ABDOMINIS"},
}
SECONDARY_GROUP = {"CHEST": "TRICEPS", "BACK": "BICEPS", "LEGS": "CORE"}


def _primary_group(exercise: dict[str, Any]) -> str | None:
    if exercise.get("equipment_type") == "cardio":
        return None

    primary = max(
        (muscle for muscle in exercise.get("muscle_groups", []) if muscle["is_primary"]),
        key=lambda muscle: muscle["load_ratio"],
        default=None,
    )
    if primary is None:
        return None
    return next(
        (group for group, codes in MUSCLE_GROUPS.items() if primary["code"] in codes),
        None,
    )


def _select_exercises(
    workout: dict[str, Any], catalog: list[dict[str, Any]]
) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    planned = sorted(workout["planned_data"]["exercises"], key=lambda item: item["order_index"])
    planned_ids = [item["exercise_id"] for item in planned]
    actual_ids = [item["exercise_id"] for item in workout.get("actual_data", {}).get("exercises", [])]
    used_ids = set(planned_ids + actual_ids)

    groups = {item["id"]: _primary_group(item) for item in catalog}
    main_groups = Counter(
        group for exercise_id in planned_ids
        if (group := groups.get(exercise_id)) in SECONDARY_GROUP
    )
    main_group, count = next(iter(main_groups.most_common(1)), (None, 0))
    active = [item for item in catalog if item.get("is_active", True)]

    if main_group is not None and count * 2 > main_groups.total():
        requirements = []
        selected = []
        for group, minimum, maximum in (
            (main_group, 3, 4),
            (SECONDARY_GROUP[main_group], 2, 3),
        ):
            candidates = sorted(
                (item for item in active if groups[item["id"]] == group),
                key=lambda item: (item["id"] not in used_ids, item["id"]),
            )[:18]
            requirements.append({
                "muscle_group": group,
                "min_exercises": minimum,
                "max_exercises": maximum,
                "exercise_ids": [item["id"] for item in candidates],
            })
            selected.extend(candidates)

        if all(len(group["exercise_ids"]) >= group["min_exercises"] for group in requirements):
            return selected, requirements

    # Custom workouts may have different muscle groups or a limited catalog.
    target_codes = {
        muscle["code"]
        for item in catalog if item["id"] in used_ids
        for muscle in item.get("muscle_groups", [])
        if muscle["is_primary"] or muscle["load_ratio"] >= 0.25
    }

    def relevance(item: dict[str, Any]) -> tuple[bool, float, int]:
        muscle_score = sum(
            muscle["load_ratio"] + (1.5 if muscle["is_primary"] else 0)
            for muscle in item.get("muscle_groups", [])
            if muscle["code"] in target_codes
        )
        return item["id"] not in used_ids, -muscle_score, item["id"]

    return sorted(active, key=relevance)[:24], []


def build_ai_context(
    profile: dict[str, Any],
    indicators: dict[str, Any],
    history: list[dict[str, Any]],
    current_workout: dict[str, Any],
    current_catalog: list[dict[str, Any]],
) -> dict[str, Any]:
    current_workout_id = current_workout["source_workout_id"]
    completed_history = [
        item
        for item in history
        if item.get("status") == "COMPLETED"
        and item.get("source_workout_id") != current_workout_id
    ]
    # Keep the prompt modest enough for the range of free models selected by
    # OpenRouter. Indicators above are still calculated from the full event list
    # supplied by TypeScript; this only limits the raw workout examples in text.
    recent = completed_history[-5:]
    available_exercises, exercise_requirements = _select_exercises(current_workout, current_catalog)

    def without_catalog(event: dict[str, Any]) -> dict[str, Any]:
        # The available catalog is passed once below. Duplicating it inside each
        # workout event needlessly multiplies the prompt size.
        return {key: value for key, value in event.items() if key != "exercise_catalog"}

    def compact_indicators(source: dict[str, Any]) -> dict[str, Any]:
        # Full indicators are returned to the TypeScript application, but the
        # model only needs metrics for exercises it may actually choose. This
        # avoids growing prompts indefinitely as a user builds workout history.
        compact = {
            key: value
            for key, value in source.items()
            if key not in {"catalog", "exercise_metrics"}
        }
        allowed_ids = {
            str(item.get("id"))
            for item in available_exercises
            if item.get("id") is not None
        }
        metrics = source.get("exercise_metrics", {})
        useful_fields = (
            "sessions",
            "total_sets",
            "successful_sets",
            "set_completion_rate",
            "average_reps",
            "average_weight_kg",
            "best_weight_kg",
            "best_estimated_1rm_kg",
            "last",
            "weight_progression",
            "reps_progression",
            "volume_progression",
        )
        if isinstance(metrics, dict):
            compact["exercise_metrics"] = {
                exercise_id: {
                    key: metrics[exercise_id][key]
                    for key in useful_fields
                    if key in metrics[exercise_id]
                }
                for exercise_id in allowed_ids
                if exercise_id in metrics and isinstance(metrics[exercise_id], dict)
            }
        return compact

    relevant_profile = {
        "id": profile["id"],
        "gender": profile["gender"],
        "height": profile["height"],
        "weight": profile["weight"],
        "experience_level": profile["experience_level"],
        "fitness_goal": profile["fitness_goal"],
        "preferred_workout_time": profile["preferred_workout_time"],
        "preferred_days": profile["preferred_days"],
    }

    return {
        "user": {
            "profile": relevant_profile,
            "indicators": compact_indicators(indicators),
        },
        "current_workout": without_catalog(current_workout),
        "recent_workouts": [without_catalog(item) for item in recent],
        "available_exercises": available_exercises,
        "exercise_requirements": exercise_requirements,
    }
