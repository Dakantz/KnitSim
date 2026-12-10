"""Async OpenAI-compatible LLM client with server-owned prefix routing and safe error redaction."""

from __future__ import annotations

import logging
from typing import Any, Callable, Optional, Union

import httpx

from app.config import ResolvedTarget, Settings
from app.security.guardrails import redact_sensitive

log = logging.getLogger("knitsim.llm.client")


class LlmNotConfiguredError(RuntimeError):
    """Raised when no model target is configured in `.env` for a requested feature."""


class UpstreamLlmError(RuntimeError):
    """Safe, secret-free error surfaced when an upstream LLM call fails."""


def _first_choice(payload: Any) -> dict[str, Any]:
    choices = payload.get("choices") if isinstance(payload, dict) else None
    if not isinstance(choices, list) or not choices or not isinstance(choices[0], dict):
        raise UpstreamLlmError("Upstream returned no choices")
    return choices[0]


class LlmClient:
    def __init__(
        self,
        http_client: httpx.AsyncClient,
        settings: Union[Settings, Callable[[], Settings]],
    ) -> None:
        self._http = http_client
        self._get_settings: Callable[[], Settings] = settings if callable(settings) else (lambda: settings)

    @property
    def settings(self) -> Settings:
        return self._get_settings()

    def _secrets(self) -> list[str]:
        return [ep.api_key for ep in self.settings.endpoints if ep.api_key]

    def _headers(self, target: ResolvedTarget) -> dict[str, str]:
        return {"Authorization": f"Bearer {target.endpoint.api_key}"} if target.endpoint.api_key else {}

    async def _post_target(self, target: ResolvedTarget, body: dict[str, Any]) -> dict[str, Any]:
        cfg = self.settings
        timeout = httpx.Timeout(cfg.upstream_timeout_s, connect=cfg.connect_timeout_s)
        payload = {**body, "model": target.model}
        if target.reasoning_effort:
            payload["reasoning_effort"] = target.reasoning_effort

        response = await self._http.post(
            target.endpoint.chat_url,
            json=payload,
            headers=self._headers(target),
            timeout=timeout,
        )
        # Official OpenAI strict json_schema rejects Pydantic schemas without additionalProperties=false on every node.
        # Retry once with strict=False so OpenAI works seamlessly without altering llama.cpp/vLLM defaults.
        if (
            response.status_code == 400
            and isinstance(payload.get("response_format"), dict)
            and payload["response_format"].get("type") == "json_schema"
            and isinstance(payload["response_format"].get("json_schema"), dict)
            and payload["response_format"]["json_schema"].get("strict") is True
        ):
            relaxed = {
                **payload,
                "response_format": {
                    "type": "json_schema",
                    "json_schema": {**payload["response_format"]["json_schema"], "strict": False},
                },
            }
            response = await self._http.post(
                target.endpoint.chat_url,
                json=relaxed,
                headers=self._headers(target),
                timeout=timeout,
            )

        if not (200 <= response.status_code < 300):
            snippet = redact_sensitive(response.text[:300], self._secrets())
            log.error(
                "Upstream HTTP %s on endpoint=%s model=%s: %s",
                response.status_code,
                target.endpoint.prefix,
                target.model,
                snippet,
            )
            raise UpstreamLlmError(f"Upstream LLM returned HTTP {response.status_code}")

        try:
            data = response.json()
        except Exception as exc:
            raise UpstreamLlmError("Upstream returned invalid JSON") from exc
        return _first_choice(data)

    async def complete(
        self,
        feature: str,
        messages: list[dict[str, Any]],
        *,
        temperature: float = 0.0,
        max_tokens: int = 2048,
        json_schema: Optional[dict[str, Any]] = None,
        gbnf_grammar: Optional[str] = None,
        tools: Optional[list[dict[str, Any]]] = None,
    ) -> dict[str, Any]:
        targets = self.settings.targets_for(feature)
        if not targets:
            raise LlmNotConfiguredError(f"Feature '{feature}' is not configured on this server")

        last_err: Optional[Exception] = None
        for idx, target in enumerate(targets):
            body: dict[str, Any] = {
                "temperature": temperature,
                "max_tokens": max_tokens,
                "messages": messages,
            }
            if tools is not None:
                body["tools"] = tools
                body["tool_choice"] = "auto"
            elif gbnf_grammar and target.endpoint.use_gbnf:
                body["grammar"] = gbnf_grammar
            elif json_schema is not None:
                body["response_format"] = {
                    "type": "json_schema",
                    "json_schema": {
                        "name": "knitting_pattern",
                        "strict": True,
                        "schema": json_schema,
                    },
                }

            try:
                return await self._post_target(target, body)
            except (httpx.HTTPError, UpstreamLlmError) as exc:
                last_err = exc
                safe_msg = redact_sensitive(str(exc), self._secrets())
                log.warning(
                    "LLM target %d/%d failed for feature=%s (%s): %s",
                    idx + 1,
                    len(targets),
                    feature,
                    target.spec_id,
                    safe_msg,
                )
                continue

        raise UpstreamLlmError("AI service temporarily unavailable") from last_err
