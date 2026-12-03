import asyncio
import json
import unittest
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

from Main.llm import (
    LLMClient,
    MAX_COMPLETION_TOKENS,
    OPTIONAL_REASONING_MODELS,
    _normalize_generated_payload,
    _parse_json,
)


VALID_RESPONSE = '''{
  "name": "Тренировка адаптации",
  "workout_plan": {
    "rest_seconds": 90,
    "exercises": [
      {
        "exercise_id": 12,
        "exercise_name": "Упражнение",
        "order_index": 0,
        "sets": 3,
        "target": [{"type": "reps", "metric": "count", "value": 8}]
      }
    ]
  },
  "rationale": "Учтены результаты предыдущей тренировки"
}'''


def completion(content: str | None, model: str = "sample/free-model"):
    return SimpleNamespace(
        choices=[SimpleNamespace(
            message=SimpleNamespace(content=content),
            finish_reason="stop",
        )],
        model=model,
    )


class ParseJsonTests(unittest.TestCase):
    def test_parses_plain_json(self):
        self.assertEqual(_parse_json('{"name":"ok"}'), {"name": "ok"})

    def test_parses_json_inside_markdown(self):
        self.assertEqual(
            _parse_json('Вот результат:\n```json\n{"name":"ok"}\n```'),
            {"name": "ok"},
        )

    def test_reports_missing_object(self):
        with self.assertRaisesRegex(RuntimeError, "does not contain a JSON object"):
            _parse_json("I cannot generate the requested object.")

    def test_normalizes_camel_case_and_extra_fields(self):
        normalized = _normalize_generated_payload({
            "title": "Адаптация",
            "workoutPlan": {
                "restSeconds": 60,
                "extraModelComment": "ignored",
                "exercises": [{
                    "exerciseId": "12",
                    "name": "Жим",
                    "sets": 3,
                    "targets": [{"type": "reps", "value": 8, "extra": True}],
                }],
            },
        })
        self.assertEqual(normalized["name"], "Адаптация")
        self.assertEqual(normalized["workout_plan"]["rest_seconds"], 60)
        self.assertEqual(normalized["workout_plan"]["exercises"][0]["order_index"], 0)
        self.assertEqual(
            normalized["workout_plan"]["exercises"][0]["target"],
            [{"type": "reps", "metric": "count", "value": 8}],
        )


class LLMRetryTests(unittest.IsolatedAsyncioTestCase):
    async def test_retries_when_total_count_is_valid_but_secondary_group_is_short(self):
        def response(ids):
            payload = json.loads(VALID_RESPONSE)
            exercise = payload["workout_plan"]["exercises"][0]
            payload["workout_plan"]["exercises"] = [
                {**exercise, "exercise_id": exercise_id, "order_index": index}
                for index, exercise_id in enumerate(ids)
            ]
            return completion(json.dumps(payload))

        client = LLMClient.__new__(LLMClient)
        client.models = OPTIONAL_REASONING_MODELS
        client._create_completion = AsyncMock(side_effect=[
            response([2, 10, 30, 42, 49]),
            response([2, 30, 42, 49, 60]),
        ])

        result, _ = await client.generate({
            "available_exercises": [
                {"id": exercise_id, "name": f"Catalog name {exercise_id}"}
                for exercise_id in (2, 10, 30, 42, 49, 60)
            ],
            "exercise_requirements": [
                {"muscle_group": "CHEST", "min_exercises": 3, "max_exercises": 4, "exercise_ids": [2, 10, 30, 42]},
                {"muscle_group": "TRICEPS", "min_exercises": 2, "max_exercises": 3, "exercise_ids": [49, 60]},
            ],
        })

        self.assertEqual(client._create_completion.call_count, 2)
        repair_messages = client._create_completion.call_args.args[0]
        self.assertIn("TRICEPS has 1 exercises", repair_messages[-1]["content"])
        self.assertEqual([item.exercise_id for item in result.workout_plan.exercises], [2, 30, 42, 49, 60])
        self.assertEqual(result.workout_plan.exercises[-1].exercise_name, "Catalog name 60")

    async def test_retries_after_non_json_response_and_reports_actual_model(self):
        client = LLMClient.__new__(LLMClient)
        client.models = OPTIONAL_REASONING_MODELS
        client._create_completion = AsyncMock(side_effect=[
            completion("I will think about the workout now.", "model-one:free"),
            completion(VALID_RESPONSE, "model-two:free"),
        ])

        result, model = await client.generate({"current_workout": {"status": "COMPLETED"}})

        self.assertEqual(result.name, "Тренировка адаптации")
        self.assertEqual(model, "model-two:free")
        self.assertEqual(client._create_completion.call_count, 2)

    async def test_retries_when_model_selects_exercise_outside_catalog(self):
        client = LLMClient.__new__(LLMClient)
        client.models = OPTIONAL_REASONING_MODELS
        invalid = VALID_RESPONSE.replace("\"exercise_id\": 12", "\"exercise_id\": 999")
        client._create_completion = AsyncMock(side_effect=[
            completion(invalid, "model-one:free"),
            completion(VALID_RESPONSE, "model-two:free"),
        ])

        result, model = await client.generate({
            "available_exercises": [{"id": 12, "name": "Упражнение"}],
            "current_workout": {"status": "COMPLETED"},
        })

        self.assertEqual(result.workout_plan.exercises[0].exercise_id, 12)
        self.assertEqual(model, "model-two:free")
        self.assertEqual(client._create_completion.call_count, 2)

    async def test_reasoning_only_response_at_token_limit_switches_models(self):
        client = LLMClient.__new__(LLMClient)
        client.is_openrouter = True
        client.models = OPTIONAL_REASONING_MODELS
        empty = SimpleNamespace(
            choices=[SimpleNamespace(
                message=SimpleNamespace(content=None, reasoning="reasoning only", refusal=None),
                finish_reason="length",
            )],
            model="model-one:free",
            id="gen-test",
            usage=SimpleNamespace(
                completion_tokens=6000,
                completion_tokens_details=SimpleNamespace(reasoning_tokens=5393),
            ),
        )
        create = AsyncMock(side_effect=[empty, completion(VALID_RESPONSE)])
        client.client = SimpleNamespace(
            chat=SimpleNamespace(completions=SimpleNamespace(create=create))
        )
        result, _ = await client.generate({"current_workout": {"status": "COMPLETED"}})
        self.assertEqual(result.name, "Тренировка адаптации")
        self.assertEqual(
            [request.kwargs["model"] for request in create.await_args_list],
            list(OPTIONAL_REASONING_MODELS),
        )
        for request in create.await_args_list:
            self.assertEqual(request.kwargs["extra_body"], {"reasoning": {"enabled": False}})
        self.assertEqual(
            create.await_args_list[0].kwargs["messages"],
            create.await_args_list[1].kwargs["messages"],
        )

    async def test_slow_provider_is_cancelled_before_switching_models(self):
        client = LLMClient.__new__(LLMClient)
        client.models = OPTIONAL_REASONING_MODELS
        cancelled = asyncio.Event()

        async def provider(*args, model, **kwargs):
            if model == OPTIONAL_REASONING_MODELS[0]:
                try:
                    await asyncio.Future()
                finally:
                    cancelled.set()
            return completion(VALID_RESPONSE)

        client._create_completion = AsyncMock(side_effect=provider)
        timeout = asyncio.timeout
        with patch("Main.llm.asyncio.timeout", side_effect=lambda _: timeout(0.01)):
            result, _ = await client.generate({"current_workout": {"status": "COMPLETED"}})

        self.assertTrue(cancelled.is_set())
        self.assertEqual(result.name, "Тренировка адаптации")

    async def test_falls_back_when_provider_rejects_json_mode(self):
        client = LLMClient.__new__(LLMClient)
        client.is_openrouter = True
        create = AsyncMock(side_effect=[
            RuntimeError("response_format json_object is not supported by this model"),
            completion('{"ok": true}'),
        ])
        client.client = SimpleNamespace(
            chat=SimpleNamespace(completions=SimpleNamespace(create=create))
        )

        result = await client._create_completion(
            [{"role": "user", "content": "JSON"}], model="openrouter/free", timeout_seconds=5
        )

        self.assertEqual(result.choices[0].message.content, '{"ok": true}')
        self.assertEqual(create.call_count, 2)
        for request in create.call_args_list:
            self.assertEqual(request.kwargs["model"], "openrouter/free")
            self.assertEqual(request.kwargs["max_tokens"], MAX_COMPLETION_TOKENS)
        self.assertLessEqual(create.call_args_list[1].kwargs["timeout"], 5)
        self.assertEqual(
            create.call_args_list[0].kwargs["response_format"],
            {"type": "json_object"},
        )
        self.assertNotIn("response_format", create.call_args_list[1].kwargs)
        self.assertNotIn("extra_body", create.call_args_list[0].kwargs)


if __name__ == "__main__":
    unittest.main()
