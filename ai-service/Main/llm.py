from __future__ import annotations

import asyncio
import json
import logging
import os
import re
import time
from typing import Any
from urllib.parse import urlsplit

from openai import AsyncOpenAI, AuthenticationError
from pydantic import ValidationError

from Schema.output import GeneratedWorkoutOutput
from Service.guards import validate_generated_workout

logger = logging.getLogger(__name__)

FREE_ROUTER = "openrouter/free"
OPTIONAL_REASONING_MODELS = (
    "google/gemma-4-26b-a4b-it:free",
    "google/gemma-4-31b-it:free",
)
MAX_COMPLETION_TOKENS = 2400
DEFAULT_GENERATION_TIMEOUT = 90.0
MAX_ATTEMPT_TIMEOUT = 35.0


class LLMClient:
    """Generate validated workouts using free OpenRouter models."""

    def __init__(self) -> None:
        self.api_key = os.getenv("AI_API_KEY") or os.getenv("API_KEY")
        if not self.api_key:
            raise RuntimeError("AI_API_KEY or API_KEY is not configured")

        base_url = os.getenv("AI_BASE_URL", "https://openrouter.ai/api/v1")
        self.is_openrouter = urlsplit(base_url).hostname == "openrouter.ai"
        configured_model = (os.getenv("AI_MODEL") or "").strip()
        if self.is_openrouter:
            preferred = (configured_model,) if configured_model.endswith(":free") else ()
            direct_models = tuple(dict.fromkeys((*preferred, *OPTIONAL_REASONING_MODELS)))
            self.models = (*direct_models[:2], FREE_ROUTER)
        else:
            self.models = (configured_model or FREE_ROUTER,) * 2
        if self.is_openrouter and configured_model and configured_model not in self.models:
            logger.warning(
                "Ignoring AI_MODEL=%s because FitMaster uses free OpenRouter models",
                configured_model,
            )

        self.client = AsyncOpenAI(
            base_url=base_url,
            api_key=self.api_key,
            max_retries=0,
        )

    async def generate(self, context: dict[str, Any]) -> tuple[GeneratedWorkoutOutput, str]:
        system_prompt = """
Ты — движок адаптации FitMaster. Создай следующий шаблон тренировки пользователя по переданному профилю, текущей завершённой тренировке и истории.

Правила:
- Выбирай exercise_id ТОЛЬКО из available_exercises. Не придумывай ID и не добавляй упражнения вне каталога.
- Если exercise_requirements задан, составь тренировку из 5–7 упражнений. Для основной группы выбери 3–4, для вспомогательной 2–3. Для каждой группы используй её exercise_ids и диапазон min_exercises–max_exercises. Сначала поставь упражнения на основную группу.
- Учитывай основную нагрузку каждого упражнения. Например, участие трицепса в жиме для груди не заменяет отдельное упражнение на трицепс.
- Если exercise_requirements пуст, сохрани направленность завершённой тренировки. Если каталог позволяет выделить основную и вспомогательную группы, подбери для них 3–4 и 2–3 упражнения соответственно.
- Не повторяй exercise_id. Расположи упражнения в порядке выполнения.
- Учитывай fitness_goal, experience_level, нагрузку, динамику повторений и веса, фактическое выполнение подходов, замены, самочувствие и усталость. Не повышай нагрузку автоматически при плохом выполнении или высокой усталости.
- Сохраняй тип измерения: reps/count для повторений, weight/kg для веса, duration/min_sec для времени (строка MM:SS), distance/metr для дистанции.
- Каждый элемент target должен содержать type и value. Повторения — целое число больше 0; вес и дистанция — число от 0.
- Для упражнений подбирай число подходов и цели с учётом опыта и фактического выполнения. При добавлении упражнений адаптируй общее число подходов и вес. Допустимо 1–20 подходов на упражнение и целое число rest_seconds от 0 до 900.
- Ответ — один JSON-объект, без markdown, reasoning, вступления и текста после JSON. Не добавляй поля вне описанной структуры.

Формат ответа (в примере показан один элемент массива, в ответе заполни весь план):
{
  "name": "Название тренировки",
  "workout_plan": {
    "rest_seconds": 90,
    "exercises": [
      {
        "exercise_id": 123,
        "sets": 3,
        "target": [
          {"type": "reps", "value": 8},
          {"type": "weight", "value": 40}
        ]
      }
    ]
  },
  "rationale": "Краткое объяснение на русском"
}
""".strip()

        user_prompt = (
            "Контекст пользователя, завершённой тренировки и истории. "
            "Используй только эти данные. Верни полный JSON-объект по схеме выше:\n"
            + json.dumps(context, ensure_ascii=False, separators=(",", ":"), default=str)
        )
        messages: list[dict[str, str]] = [
            {"role": "system", "content": system_prompt},
            {"role": "user", "content": user_prompt},
        ]

        try:
            configured_timeout = float(
                os.getenv("AI_GENERATION_TIMEOUT_SECONDS", str(DEFAULT_GENERATION_TIMEOUT))
            )
        except ValueError:
            configured_timeout = DEFAULT_GENERATION_TIMEOUT
        total_timeout = min(max(5.0, configured_timeout), MAX_ATTEMPT_TIMEOUT * 3)
        deadline = time.monotonic() + total_timeout

        last_error: Exception | None = None
        validation_feedback = ""
        attempts = 0

        for model in self.models:
            remaining = deadline - time.monotonic()
            if remaining < 3:
                break

            attempts += 1
            attempt_messages = messages
            if validation_feedback:
                attempt_messages = [
                    *messages,
                    {
                        "role": "user",
                        "content": (
                            f"Предыдущий план не прошёл проверку: {validation_feedback}. "
                            "Верни полный JSON и учти эту ошибку."
                        ),
                    },
                ]

            attempt_timeout = min(MAX_ATTEMPT_TIMEOUT, remaining)
            try:
                async with asyncio.timeout(attempt_timeout):
                    completion = await self._create_completion(
                        attempt_messages,
                        model=model,
                        timeout_seconds=attempt_timeout,
                    )
            except AuthenticationError:
                raise
            except Exception as exc:
                last_error = exc if not isinstance(exc, TimeoutError) else RuntimeError(
                    f"Model {model} exceeded its {attempt_timeout:.0f}-second deadline"
                )
                logger.warning(
                    "AI adaptation attempt %s could not get a response (model=%s): %s",
                    attempts,
                    model,
                    str(last_error)[:500],
                )
                continue

            choice = completion.choices[0] if completion.choices else None
            message = choice.message if choice else None
            raw = self._message_text(getattr(message, "content", None)) if message else ""
            used_model = getattr(completion, "model", None) or model
            finish_reason = getattr(choice, "finish_reason", "no_choices") if choice else "no_choices"

            if not raw.strip():
                usage = getattr(completion, "usage", None)
                completion_details = getattr(usage, "completion_tokens_details", None)
                last_error = RuntimeError(
                    "AI returned an empty response "
                    f"(model={used_model!r}, finish_reason={finish_reason!r})"
                )
                logger.warning(
                    "AI adaptation attempt %s returned no final text "
                    "(model=%s, finish_reason=%s, reasoning_present=%s, refusal_present=%s, "
                    "completion_tokens=%s, reasoning_tokens=%s)",
                    attempts,
                    used_model,
                    finish_reason,
                    bool(getattr(message, "reasoning", None)) if message else False,
                    bool(getattr(message, "refusal", None)) if message else False,
                    getattr(usage, "completion_tokens", None),
                    getattr(completion_details, "reasoning_tokens", None),
                )
                continue

            try:
                payload = _normalize_generated_payload(_parse_json(raw))
                generated = GeneratedWorkoutOutput.model_validate(payload)
                validate_generated_workout(generated, context)
                return generated, str(used_model)
            except (RuntimeError, ValidationError, ValueError, TypeError) as exc:
                last_error = exc
                validation_feedback = str(exc)[:400]
                logger.warning(
                    "AI adaptation attempt %s returned invalid workout JSON "
                    "(model=%s, finish_reason=%s, chars=%s): %s",
                    attempts,
                    used_model,
                    finish_reason,
                    len(raw),
                    str(exc)[:500],
                )

        raise RuntimeError(
            f"AI failed to return a valid workout JSON object after {attempts} attempts. "
            f"Last error: {last_error or 'request time budget exhausted'}"
        ) from last_error

    @staticmethod
    def _message_text(content: Any) -> str:
        if isinstance(content, str):
            return content
        if isinstance(content, list):
            parts: list[str] = []
            for part in content:
                if isinstance(part, dict):
                    text = part.get("text")
                else:
                    text = getattr(part, "text", None)
                if isinstance(text, str):
                    parts.append(text)
            return "".join(parts)
        return ""

    async def _create_completion(
        self,
        messages: list[dict[str, str]],
        *,
        model: str,
        timeout_seconds: float,
    ):
        deadline = time.monotonic() + timeout_seconds
        request: dict[str, Any] = {
            "model": model,
            "max_tokens": MAX_COMPLETION_TOKENS,
            "timeout": timeout_seconds,
            "messages": messages,
            "extra_headers": {
                "HTTP-Referer": os.getenv("AI_HTTP_REFERER", "http://localhost"),
                "X-Title": os.getenv("AI_APP_TITLE", "FitMaster Adaptation"),
            },
        }
        if self.is_openrouter and model in OPTIONAL_REASONING_MODELS:
            request["extra_body"] = {"reasoning": {"enabled": False}}

        # JSON mode is a useful preference for OpenRouter's router. If an
        # OpenAI-compatible provider rejects it, retry the same request using
        # only the widely supported chat-completions parameters.
        try:
            return await self.client.chat.completions.create(
                **request,
                response_format={"type": "json_object"},
            )
        except Exception as exc:
            message = str(exc).lower()
            unsupported_markers = (
                "unsupported",
                "not support",
                "does not support",
                "not allowed",
                "invalid parameter",
                "unrecognized",
                "unknown parameter",
            )
            unsupported_json_mode = (
                "response_format" in message or "json_object" in message
            ) and any(marker in message for marker in unsupported_markers)
            if not unsupported_json_mode:
                raise

            remaining = deadline - time.monotonic()
            if remaining < 3:
                raise
            logger.warning(
                "Provider does not support JSON mode; retrying with prompt-only JSON instructions"
            )
            request["timeout"] = remaining
            return await self.client.chat.completions.create(**request)

    async def ping(self, prompt: str = "Скажи 'FitMaster AI готов к работе' одной фразой.") -> dict:
        """Explicit, low-cost test call. /health itself does not spend a model request."""
        start = time.perf_counter()
        try:
            async with asyncio.timeout(15.0):
                completion = await self._create_completion(
                    [{"role": "user", "content": f'{prompt}\nОтветь JSON-объектом с полем "reply".'}],
                    model=self.models[0],
                    timeout_seconds=15.0,
                )
            choice = completion.choices[0] if completion.choices else None
            message = choice.message if choice else None
            text = self._message_text(getattr(message, "content", None) if message else None)
            reply = _parse_json(text).get("reply")
            if not isinstance(reply, str) or not reply.strip():
                raise RuntimeError("The selected free model returned no text")

            return {
                "status": "ok",
                "reply": reply,
                "model": getattr(completion, "model", None) or self.models[0],
                "latency_ms": round((time.perf_counter() - start) * 1000),
                "tokens_used": getattr(completion.usage, "total_tokens", None),
            }
        except Exception as exc:
            return {
                "status": "error",
                "reply": None,
                "error": str(exc),
                "model": self.models[0],
                "latency_ms": round((time.perf_counter() - start) * 1000),
            }


def _parse_json(raw: str) -> dict[str, Any]:
    cleaned = raw.strip().lstrip("\ufeff")
    if cleaned.startswith("```"):
        cleaned = re.sub(r"^```(?:json)?\s*", "", cleaned, flags=re.IGNORECASE)
        cleaned = re.sub(r"\s*```$", "", cleaned)

    try:
        value = json.loads(cleaned)
        if isinstance(value, dict):
            return value
    except json.JSONDecodeError:
        pass

    decoder = json.JSONDecoder()
    parse_errors: list[str] = []
    for index, character in enumerate(cleaned):
        if character != "{":
            continue
        try:
            value, _ = decoder.raw_decode(cleaned, index)
        except json.JSONDecodeError as exc:
            parse_errors.append(str(exc))
            continue
        if isinstance(value, dict):
            return value

    if "{" not in cleaned:
        raise RuntimeError(
            f"AI response does not contain a JSON object (response length: {len(cleaned)} characters)"
        )
    detail = parse_errors[-1] if parse_errors else "no valid JSON object found"
    raise RuntimeError(f"AI returned invalid JSON: {detail}")


def _normalize_generated_payload(value: dict[str, Any]) -> dict[str, Any]:
    """Normalize common model variations before strict schema validation."""
    payload = value
    for wrapper in ("generated_workout", "generatedWorkout", "workout", "result", "data"):
        wrapped = payload.get(wrapper)
        if isinstance(wrapped, dict):
            payload = wrapped
            break

    name = _pick(payload, "name", "title", default="Адаптивная тренировка")
    rationale = _pick(
        payload,
        "rationale",
        "explanation",
        "reason",
        default="План сформирован на основе профиля и истории выполнения тренировок.",
    )

    plan = _pick(payload, "workout_plan", "workoutPlan", "plan", default=None)
    if not isinstance(plan, dict):
        if isinstance(payload.get("exercises"), list):
            plan = payload
        else:
            raise RuntimeError("AI JSON does not contain workout_plan/workoutPlan")

    exercises = _pick(plan, "exercises", "workout_exercises", "workoutExercises", default=None)
    if not isinstance(exercises, list):
        raise RuntimeError("AI workout plan does not contain an exercises array")

    normalized_exercises: list[dict[str, Any]] = []
    for index, item in enumerate(exercises):
        if not isinstance(item, dict):
            raise RuntimeError(f"AI exercise at index {index} is not a JSON object")

        exercise_id = _pick(item, "exercise_id", "exerciseId", "id")
        target = _pick(item, "target", "targets", "metrics", default=[])
        if isinstance(target, dict):
            target = [target]
        if not isinstance(target, list):
            target = []

        normalized_targets: list[dict[str, Any]] = []
        default_metrics = {
            "reps": "count",
            "weight": "kg",
            "duration": "min_sec",
            "distance": "metr",
        }
        for metric_item in target:
            if not isinstance(metric_item, dict):
                continue
            metric_type = _pick(metric_item, "type", "metric_type", "metricType")
            metric_name = _pick(metric_item, "metric", "unit", default=default_metrics.get(metric_type))
            metric_value = _pick(metric_item, "value", "target_value", "targetValue")
            if metric_type is None or metric_name is None or metric_value is None:
                continue
            normalized_targets.append(
                {"type": metric_type, "metric": metric_name, "value": metric_value}
            )

        normalized_exercises.append(
            {
                "exercise_id": exercise_id,
                # The TypeScript server replaces this placeholder with the DB name.
                "exercise_name": _pick(item, "exercise_name", "exerciseName", "name", default="Упражнение"),
                "order_index": _pick(item, "order_index", "orderIndex", "position", default=index),
                "sets": _pick(item, "sets", "set_count", "setCount", default=3),
                "target": normalized_targets,
            }
        )

    return {
        "name": name,
        "workout_plan": {
            "rest_seconds": _pick(plan, "rest_seconds", "restSeconds", default=90),
            "exercises": normalized_exercises,
        },
        "rationale": rationale,
    }


def _pick(source: dict[str, Any], *keys: str, default: Any = None) -> Any:
    for key in keys:
        if key in source and source[key] is not None:
            return source[key]
    return default
