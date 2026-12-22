"""End-to-end ASGI contract tests for KnitSim API v1."""

from __future__ import annotations

import asyncio
import json
import os
import tempfile
import unittest
from pathlib import Path
from typing import Any
from unittest import mock

import httpx

from app.config import EndpointConfig, ResolvedTarget, Settings
from app.main import create_app


def _two_target_settings() -> Settings:
    ep0 = EndpointConfig(
        index="0",
        prefix="local",
        display_name="local",
        chat_url="http://127.0.0.1:8080/v1/chat/completions",
        models_url="http://127.0.0.1:8080/v1/models",
        api_key="",
    )
    ep1 = EndpointConfig(
        index="1",
        prefix="openai",
        display_name="openai",
        chat_url="https://api.openai.com/v1/chat/completions",
        models_url="https://api.openai.com/v1/models",
        api_key="sk-test-key",
    )
    t_local = ResolvedTarget(endpoint=ep0, model="qwen3", reasoning_effort="none")
    t_openai = ResolvedTarget(endpoint=ep1, model="gpt-4o-mini", reasoning_effort="")
    return Settings(
        endpoints=(ep0, ep1),
        feature_targets={
            "extract": [t_openai],
            "agent": [t_local, t_openai],
            "polish": [t_openai],
        },
    )


class ApiV1Tests(unittest.IsolatedAsyncioTestCase):
    async def test_health_exposes_only_feature_flags_and_no_secrets(self) -> None:
        app = create_app(_two_target_settings(), http_client=httpx.AsyncClient(transport=httpx.MockTransport(lambda r: httpx.Response(200))))
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://localhost:8090") as client:
            r = await client.get("/api/v1/health")
            self.assertEqual(r.status_code, 200)
            payload = r.json()
            self.assertEqual(payload, {"ok": True, "features": {"extract": True, "agent": True, "polish": True}})
            self.assertNotIn("sk-test-key", r.text)
            self.assertNotIn("gpt-4o-mini", r.text)

    async def test_pasted_pattern_routes_to_extractor_with_openai_strict_false_fallback(self) -> None:
        seen_strict: list[bool] = []
        seen_urls: list[str] = []

        def mock_upstream(request: httpx.Request) -> httpx.Response:
            seen_urls.append(str(request.url))
            body = json.loads(request.content)
            strict = body["response_format"]["json_schema"]["strict"]
            seen_strict.append(strict)
            if strict:
                return httpx.Response(400, text="Invalid schema: additionalProperties is required")
            draft = {
                "cast_on": 16,
                "mode": "ROUND",
                "color": "#3b82f6",
                "sections": [{"kind": "rib", "times": 4, "knit": 2, "purl": 2}, {"kind": "plain", "times": 4}],
            }
            return httpx.Response(
                200,
                json={"choices": [{"message": {"role": "assistant", "content": json.dumps(draft)}, "finish_reason": "stop"}]},
            )

        app = create_app(_two_target_settings(), http_client=httpx.AsyncClient(transport=httpx.MockTransport(mock_upstream)))
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://localhost:8090") as client:
            sid = (await client.post("/api/v1/sessions", json={})).json()["session_id"]
            long_pattern = (
                "Mini Beanie Pattern (worked in the round on circular needles): "
                "With blue yarn, cast on 16 stitches and join in the round being careful not to twist. "
                "Work k2, p2 rib for 4 rounds to form the brim. "
                "Then knit 4 rounds plain in stockinette stitch for the body of the hat. "
                "Bind off all stitches and weave in ends neatly."
            )
            r = await client.post(f"/api/v1/sessions/{sid}/chat", json={"message": long_pattern})
            self.assertEqual(r.status_code, 200, r.text)
            data = r.json()
            self.assertEqual(seen_strict, [True, False])
            self.assertTrue(all("api.openai.com" in u for u in seen_urls))
            self.assertEqual(data["pattern"]["cast_on"], 16)
            self.assertEqual(data["pattern"]["mode"], "ROUND")
            self.assertTrue(data["math_ok"])
            self.assertEqual(data["ui_actions"][0]["type"], "set_pattern")

    async def test_agent_fallback_from_primary_endpoint_to_secondary(self) -> None:
        calls: list[tuple[str, str, str]] = []

        def mock_upstream(request: httpx.Request) -> httpx.Response:
            body = json.loads(request.content)
            calls.append((str(request.url), body["model"], body.get("reasoning_effort", "")))
            if "127.0.0.1:8080" in str(request.url):
                return httpx.Response(503, text="local server warming up")
            return httpx.Response(
                200,
                json={"choices": [{"message": {"role": "assistant", "content": "Hello from fallback!"}, "finish_reason": "stop"}]},
            )

        app = create_app(_two_target_settings(), http_client=httpx.AsyncClient(transport=httpx.MockTransport(mock_upstream)))
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://localhost:8090") as client:
            sid = (await client.post("/api/v1/sessions", json={})).json()["session_id"]
            r = await client.post(f"/api/v1/sessions/{sid}/chat", json={"message": "hello"})
            self.assertEqual(r.status_code, 200)
            self.assertEqual(r.json()["reply"], "Hello from fallback!")
            self.assertEqual(
                calls,
                [
                    ("http://127.0.0.1:8080/v1/chat/completions", "qwen3", "none"),
                    ("https://api.openai.com/v1/chat/completions", "gpt-4o-mini", ""),
                ],
            )

    async def test_polish_guide_and_unconfigured_feature_503(self) -> None:
        def mock_upstream(request: httpx.Request) -> httpx.Response:
            body = json.loads(request.content)
            self.assertNotIn("reasoning_effort", body)
            return httpx.Response(
                200,
                json={"choices": [{"message": {"role": "assistant", "content": "Cast on 12 stitches cleanly."}, "finish_reason": "stop"}]},
            )

        app = create_app(_two_target_settings(), http_client=httpx.AsyncClient(transport=httpx.MockTransport(mock_upstream)))
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://localhost:8090") as client:
            r = await client.post("/api/v1/guide/polish", json={"title": "Swatch", "guide": "Cast on 12.", "language": "en"})
            self.assertEqual(r.status_code, 200)
            self.assertEqual(r.json()["text"], "Cast on 12 stitches cleanly.")

        # Unconfigured server returns 503 cleanly
        empty_app = create_app(Settings(), http_client=httpx.AsyncClient(transport=httpx.MockTransport(mock_upstream)))
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=empty_app), base_url="http://localhost:8090") as client:
            r = await client.post("/api/v1/guide/polish", json={"title": "Swatch", "guide": "Cast on 12.", "language": "en"})
            self.assertEqual(r.status_code, 503)

    async def test_job_runner_and_jobs_endpoint(self) -> None:
        app = create_app(_two_target_settings(), http_client=httpx.AsyncClient(transport=httpx.MockTransport(lambda r: httpx.Response(200))))
        runner = app.state.container.jobs

        async def sample_job() -> dict[str, Any]:
            return {"nodes": 128}

        rec = await runner.submit("simulation", sample_job)
        await asyncio.sleep(0.05)

        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://localhost:8090") as client:
            r = await client.get(f"/api/v1/jobs/{rec.id}")
            self.assertEqual(r.status_code, 200)
            data = r.json()
            self.assertEqual(data["status"], "succeeded")
            self.assertEqual(data["result"], {"nodes": 128})

            self.assertEqual((await client.get("/api/v1/jobs/nonexistent")).status_code, 404)

    async def test_failed_turn_rolls_back_session_messages_cleanly(self) -> None:
        calls = {"n": 0}

        def flaky_upstream(_request: httpx.Request) -> httpx.Response:
            calls["n"] += 1
            if calls["n"] == 1:
                return httpx.Response(500, text="upstream failed mid-turn")
            return httpx.Response(
                200,
                json={"choices": [{"message": {"role": "assistant", "content": "Recovered cleanly."}, "finish_reason": "stop"}]},
            )

        ep = EndpointConfig(
            index="0",
            prefix="local",
            display_name="local",
            chat_url="http://127.0.0.1:8080/v1/chat/completions",
            models_url="http://127.0.0.1:8080/v1/models",
            api_key="",
        )
        t = ResolvedTarget(endpoint=ep, model="qwen3", reasoning_effort="")
        app = create_app(
            Settings(endpoints=(ep,), feature_targets={"extract": [t], "agent": [t], "polish": [t]}),
            http_client=httpx.AsyncClient(transport=httpx.MockTransport(flaky_upstream)),
        )
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://localhost:8090") as client:
            sid = (await client.post("/api/v1/sessions", json={})).json()["session_id"]
            r_fail = await client.post(f"/api/v1/sessions/{sid}/chat", json={"message": "aborted prompt"})
            self.assertEqual(r_fail.status_code, 502)
            rec = await app.state.container.sessions.get(sid)
            self.assertEqual(rec.messages, [])
            self.assertEqual(rec.turn_count, 0)

            r_ok = await client.post(f"/api/v1/sessions/{sid}/chat", json={"message": "fresh prompt"})
            self.assertEqual(r_ok.status_code, 200)
            self.assertEqual(r_ok.json()["reply"], "Recovered cleanly.")

    async def test_live_env_file_change_switches_upstream_model_without_restart(self) -> None:
        seen_models: list[str] = []

        def capture_model(request: httpx.Request) -> httpx.Response:
            body = json.loads(request.content)
            seen_models.append(body["model"])
            return httpx.Response(
                200,
                json={"choices": [{"message": {"role": "assistant", "content": f"used {body['model']}"}, "finish_reason": "stop"}]},
            )

        with tempfile.TemporaryDirectory() as tmp:
            env_file = Path(tmp) / ".env"
            env_file.write_text(
                "KNITSIM_ENDPOINT_0_NAME=local\n"
                "KNITSIM_ENDPOINT_0_API=http://127.0.0.1:9292/v1\n"
                "KNITSIM_AGENT_MODELS=local/qwen4-35b-worker\n",
                "utf-8",
            )
            with mock.patch.dict(os.environ, {}, clear=True):
                app = create_app(
                    env_paths=[env_file],
                    http_client=httpx.AsyncClient(transport=httpx.MockTransport(capture_model)),
                )
                async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://localhost:8090") as client:
                    sid = (await client.post("/api/v1/sessions", json={})).json()["session_id"]
                    r1 = await client.post(f"/api/v1/sessions/{sid}/chat", json={"message": "hello"})
                    self.assertEqual(r1.status_code, 200)
                    self.assertEqual(seen_models, ["qwen4-35b-worker"])

                    # Edit `.env` while the server is running
                    env_file.write_text(
                        "KNITSIM_ENDPOINT_0_NAME=local\n"
                        "KNITSIM_ENDPOINT_0_API=http://127.0.0.1:9292/v1\n"
                        "KNITSIM_AGENT_MODELS=local/bonsai2.5-27b-worker\n",
                        "utf-8",
                    )
                    os.utime(env_file, (env_file.stat().st_atime + 2, env_file.stat().st_mtime + 2))

                    r2 = await client.post(f"/api/v1/sessions/{sid}/chat", json={"message": "hello again"})
                    self.assertEqual(r2.status_code, 200)
                    self.assertEqual(seen_models, ["qwen4-35b-worker", "bonsai2.5-27b-worker"])

    async def test_leading_slash_model_id_resolves_via_models_endpoint_and_caches(self) -> None:
        requests_seen: list[tuple[str, str]] = []

        def strict_upstream(request: httpx.Request) -> httpx.Response:
            if request.url.path.endswith("/models"):
                requests_seen.append(("GET", request.url.path))
                return httpx.Response(200, json={"data": [{"id": "/gguf/Qwen3.8-27B-Q4_0.gguf"}]})
            body = json.loads(request.content)
            requests_seen.append(("POST", body["model"]))
            if body["model"] != "/gguf/Qwen3.8-27B-Q4_0.gguf":
                return httpx.Response(404, json={"error": {"message": "model not found"}})
            return httpx.Response(
                200,
                json={"choices": [{"message": {"role": "assistant", "content": "hi"}, "finish_reason": "stop"}]},
            )

        ep = EndpointConfig(
            index="1",
            prefix="remote",
            display_name="remote",
            chat_url="http://llm.example/api/v1/chat/completions",
            models_url="http://llm.example/api/v1/models",
            api_key="tok",
        )
        target = ResolvedTarget(endpoint=ep, model="gguf/Qwen3.8-27B-Q4_0.gguf", reasoning_effort="")
        app = create_app(
            Settings(endpoints=(ep,), feature_targets={"extract": [target], "agent": [target], "polish": [target]}),
            http_client=httpx.AsyncClient(transport=httpx.MockTransport(strict_upstream)),
        )
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://localhost:8090") as client:
            sid = (await client.post("/api/v1/sessions", json={})).json()["session_id"]
            r1 = await client.post(f"/api/v1/sessions/{sid}/chat", json={"message": "first"})
            self.assertEqual(r1.status_code, 200)
            r2 = await client.post(f"/api/v1/sessions/{sid}/chat", json={"message": "second"})
            self.assertEqual(r2.status_code, 200)

        self.assertEqual(
            requests_seen,
            [
                ("POST", "gguf/Qwen3.8-27B-Q4_0.gguf"),
                ("GET", "/api/v1/models"),
                ("POST", "/gguf/Qwen3.8-27B-Q4_0.gguf"),
                ("POST", "/gguf/Qwen3.8-27B-Q4_0.gguf"),
            ],
        )

    async def test_auto_model_resolves_first_chat_model_from_models_endpoint(self) -> None:
        seen_models: list[str] = []

        def auto_upstream(request: httpx.Request) -> httpx.Response:
            if request.url.path.endswith("/models"):
                return httpx.Response(
                    200,
                    json={"data": [{"id": "text-embedding-3-small"}, {"id": "/gguf/Qwen3.8-27B-Q4_0.gguf"}]},
                )
            body = json.loads(request.content)
            seen_models.append(body["model"])
            return httpx.Response(
                200,
                json={"choices": [{"message": {"role": "assistant", "content": "ok"}, "finish_reason": "stop"}]},
            )

        ep = EndpointConfig(
            index="1",
            prefix="remote",
            display_name="remote",
            chat_url="http://llm.example/api/v1/chat/completions",
            models_url="http://llm.example/api/v1/models",
            api_key="tok",
        )
        target = ResolvedTarget(endpoint=ep, model="auto", reasoning_effort="")
        app = create_app(
            Settings(endpoints=(ep,), feature_targets={"extract": [target], "agent": [target], "polish": [target]}),
            http_client=httpx.AsyncClient(transport=httpx.MockTransport(auto_upstream)),
        )
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://localhost:8090") as client:
            sid = (await client.post("/api/v1/sessions", json={})).json()["session_id"]
            r = await client.post(f"/api/v1/sessions/{sid}/chat", json={"message": "hello"})
            self.assertEqual(r.status_code, 200)

        self.assertEqual(seen_models, ["/gguf/Qwen3.8-27B-Q4_0.gguf"])


if __name__ == "__main__":
    unittest.main()
