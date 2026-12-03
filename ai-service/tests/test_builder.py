from __future__ import annotations

import unittest

from Service.builder import build_ai_context


class BuildAIContextTests(unittest.TestCase):
    def test_legacy_back_workout_gets_biceps_options_from_the_active_catalog(self):
        def exercise(exercise_id, code, *, active=True, equipment_type="dumbbell"):
            return {
                "id": exercise_id,
                "name": f"Exercise {exercise_id}",
                "equipment_type": equipment_type,
                "is_active": active,
                "muscle_groups": [{"code": code, "is_primary": True, "load_ratio": 1}],
            }

        workout = {
            "source_workout_id": 7,
            "status": "COMPLETED",
            "planned_data": {"exercises": [{"exercise_id": 6, "order_index": 0}]},
        }
        catalog = [
            exercise(6, "LATS", active=False),
            exercise(13, "LATS"),
            exercise(21, "SPINAL_ERECTORS"),
            exercise(29, "LATS"),
            exercise(12, "BICEPS"),
            exercise(36, "BRACHIALIS"),
            exercise(49, "TRICEPS"),
            exercise(56, "LATS", equipment_type="cardio"),
            exercise(89, "BICEPS"),
        ]
        context = build_ai_context(
            profile={
                "id": 1, "gender": "male", "height": 180, "weight": 80,
                "experience_level": "beginner", "fitness_goal": "muscle_gain",
                "preferred_workout_time": "18:00", "preferred_days": [1, 3, 5],
            },
            indicators={}, history=[workout], current_workout=workout, current_catalog=catalog,
        )

        self.assertEqual([item["id"] for item in context["available_exercises"]], [13, 21, 29, 12, 89])
        self.assertEqual(context["exercise_requirements"], [
            {"muscle_group": "BACK", "min_exercises": 3, "max_exercises": 4, "exercise_ids": [13, 21, 29]},
            {"muscle_group": "BICEPS", "min_exercises": 2, "max_exercises": 3, "exercise_ids": [12, 89]},
        ])

    def test_prompt_context_keeps_only_candidate_exercise_metrics(self) -> None:
        profile = {
            "id": 1,
            "gender": "unspecified",
            "height": 180,
            "weight": 80,
            "experience_level": "intermediate",
            "fitness_goal": "strength",
            "preferred_workout_time": "18:00",
            "preferred_days": [1, 3, 5],
        }
        indicators = {
            "catalog": [{"id": "internal-indicator-description"}],
            "profile": {"fitness_goal": "strength"},
            "exercise_metrics": {
                "12": {"sessions": 4, "average_weight_kg": 50, "unused_large_field": "x" * 1000},
                "99": {"sessions": 20},
            },
            "muscle_group_metrics": {"chest": {"sets": 12}},
        }
        workout = {
            "source_workout_id": 7,
            "status": "COMPLETED",
            "exercise_catalog": [{"id": 12}],
            "planned_data": {"exercises": []},
        }

        context = build_ai_context(
            profile=profile,
            indicators=indicators,
            history=[workout],
            current_workout=workout,
            current_catalog=[{"id": 12, "name": "Bench press"}],
        )

        prompt_indicators = context["user"]["indicators"]
        self.assertNotIn("catalog", prompt_indicators)
        self.assertEqual(set(prompt_indicators["exercise_metrics"]), {"12"})
        self.assertNotIn("unused_large_field", prompt_indicators["exercise_metrics"]["12"])
        self.assertNotIn("exercise_catalog", context["current_workout"])
        self.assertEqual(context["available_exercises"][0]["id"], 12)


if __name__ == "__main__":
    unittest.main()
