"""Unit tests for prefix-based `.env` loading and endpoint/model routing."""

from __future__ import annotations

import os
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from app import config


class ConfigTests(unittest.TestCase):
    def test_url_normalization(self) -> None:
        self.assertEqual(
            config.normalize_chat_url("https://api.openai.com/v1"),
            "https://api.openai.com/v1/chat/completions",
        )
        self.assertEqual(
            config.normalize_chat_url("https://llm.example/api/v1/models"),
            "https://llm.example/api/v1/chat/completions",
        )
        self.assertEqual(
            config.models_url_from_chat("https://llm.example/api/v1/chat/completions"),
            "https://llm.example/api/v1/models",
        )

    def test_parse_model_spec_handles_slashes_and_optional_effort(self) -> None:
        self.assertEqual(
            config.parse_model_spec("openai/gpt-4o-mini"),
            config.ModelSpec(prefix="openai", model="gpt-4o-mini", reasoning_effort=""),
        )
        self.assertEqual(
            config.parse_model_spec("local/qwen3/none"),
            config.ModelSpec(prefix="local", model="qwen3", reasoning_effort="none"),
        )
        self.assertEqual(
            config.parse_model_spec("local/qwen3/default"),
            config.ModelSpec(prefix="local", model="qwen3", reasoning_effort=""),
        )
        self.assertEqual(
            config.parse_model_spec("local/Qwen/Qwen2.5-7B-Instruct"),
            config.ModelSpec(prefix="local", model="Qwen/Qwen2.5-7B-Instruct", reasoning_effort=""),
        )
        self.assertEqual(
            config.parse_model_spec("local/Qwen/Qwen3-8B/high"),
            config.ModelSpec(prefix="local", model="Qwen/Qwen3-8B", reasoning_effort="high"),
        )
        self.assertEqual(
            config.parse_model_spec("remote//gguf/model-q4.gguf/none"),
            config.ModelSpec(prefix="remote", model="/gguf/model-q4.gguf", reasoning_effort="none"),
        )
        self.assertEqual(
            config.parse_model_spec("remote/gguf/Qwen3.8-27B-Q4_0.gguf"),
            config.ModelSpec(prefix="remote", model="gguf/Qwen3.8-27B-Q4_0.gguf", reasoning_effort=""),
        )
        self.assertEqual(
            config.parse_model_spec("remote/gguf/Qwen3.8-27B-Q4_0.gguf@low"),
            config.ModelSpec(prefix="remote", model="gguf/Qwen3.8-27B-Q4_0.gguf", reasoning_effort="low"),
        )
        self.assertEqual(
            config.parse_model_spec("remote:/gguf/Qwen3.8-27B-Q4_0.gguf@none"),
            config.ModelSpec(prefix="remote", model="/gguf/Qwen3.8-27B-Q4_0.gguf", reasoning_effort="none"),
        )
        self.assertEqual(
            config.parse_model_spec("local/qwen3:32b/none"),
            config.ModelSpec(prefix="local", model="qwen3:32b", reasoning_effort="none"),
        )
        with self.assertRaises(ValueError):
            config.parse_model_spec("missing-prefix")
        with self.assertRaises(ValueError):
            config.parse_model_spec("/no-prefix")
        with self.assertRaises(ValueError):
            config.parse_model_spec(":no-prefix")

    def test_match_model_id_handles_leading_slash_short_label_and_auto(self) -> None:
        available = ["text-embedding-3-small", "/gguf/Qwen3.8-27B-Q4_0.gguf"]
        self.assertEqual(
            config.match_model_id("gguf/Qwen3.8-27B-Q4_0.gguf", available),
            "/gguf/Qwen3.8-27B-Q4_0.gguf",
        )
        self.assertEqual(
            config.match_model_id("Qwen3.8-27B-Q4_0", available),
            "/gguf/Qwen3.8-27B-Q4_0.gguf",
        )
        self.assertEqual(
            config.match_model_id("auto", available),
            "/gguf/Qwen3.8-27B-Q4_0.gguf",
        )
        self.assertIsNone(config.match_model_id("nonexistent", available))

    def test_numbered_endpoints_sort_numerically_and_resolve_features(self) -> None:
        env = {
            "KNITSIM_ENDPOINT_10_NAME": "Backup",
            "KNITSIM_ENDPOINT_10_API": "https://backup.example/v1",
            "KNITSIM_ENDPOINT_10_API_KEY": "secret-backup",
            "KNITSIM_ENDPOINT_0_NAME": "local",
            "KNITSIM_ENDPOINT_0_API": "http://127.0.0.1:8080/v1",
            "KNITSIM_ENDPOINT_0_USE_GBNF": "true",
            "KNITSIM_ENDPOINT_1_NAME": "openai",
            "KNITSIM_ENDPOINT_1_API": "https://api.openai.com/v1",
            "KNITSIM_ENDPOINT_1_API_KEY": "sk-secret-openai-key",
            "KNITSIM_EXTRACT_MODELS": "local/qwen3/none, openai/gpt-4o-mini",
            "KNITSIM_AGENT_MODELS": "openai/gpt-4o-mini",
            "KNITSIM_POLISH_MODELS": "backup/polish-model/low",
        }
        with mock.patch.dict(os.environ, env, clear=True):
            settings = config.load_settings(load_env=False)

        self.assertEqual([ep.index for ep in settings.endpoints], ["0", "1", "10"])
        self.assertEqual([ep.prefix for ep in settings.endpoints], ["local", "openai", "backup"])
        self.assertTrue(settings.endpoints[0].use_gbnf)
        self.assertNotIn("sk-secret-openai-key", repr(settings.endpoints[1]))

        extract = settings.targets_for("extract")
        self.assertEqual(len(extract), 2)
        self.assertEqual((extract[0].endpoint.prefix, extract[0].model, extract[0].reasoning_effort), ("local", "qwen3", "none"))
        self.assertEqual((extract[1].endpoint.prefix, extract[1].model, extract[1].reasoning_effort), ("openai", "gpt-4o-mini", ""))

        polish = settings.targets_for("polish")
        self.assertEqual((polish[0].endpoint.prefix, polish[0].model, polish[0].reasoning_effort), ("backup", "polish-model", "low"))
        self.assertEqual(settings.features_available(), {"extract": True, "agent": True, "polish": True})

    def test_duplicate_or_invalid_prefix_and_unknown_feature_prefix_fail_loudly(self) -> None:
        dup_env = {
            "KNITSIM_ENDPOINT_0_NAME": "local",
            "KNITSIM_ENDPOINT_0_API": "http://127.0.0.1:8080/v1",
            "KNITSIM_ENDPOINT_1_NAME": "LOCAL",
            "KNITSIM_ENDPOINT_1_API": "http://127.0.0.1:8081/v1",
        }
        with mock.patch.dict(os.environ, dup_env, clear=True):
            with self.assertRaisesRegex(ValueError, "Duplicate endpoint prefix"):
                config.load_endpoints()

        slash_env = {
            "KNITSIM_ENDPOINT_0_NAME": "my/local",
            "KNITSIM_ENDPOINT_0_API": "http://127.0.0.1:8080/v1",
        }
        with mock.patch.dict(os.environ, slash_env, clear=True):
            with self.assertRaisesRegex(ValueError, "must not contain '/'"):
                config.load_endpoints()

        unknown_env = {
            "KNITSIM_ENDPOINT_0_NAME": "local",
            "KNITSIM_ENDPOINT_0_API": "http://127.0.0.1:8080/v1",
            "KNITSIM_AGENT_MODELS": "missing/gpt-4o-mini",
        }
        with mock.patch.dict(os.environ, unknown_env, clear=True):
            with self.assertRaisesRegex(ValueError, "unknown endpoint prefix 'missing'"):
                config.load_settings(load_env=False)

    def test_load_env_files_precedence(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            local_env = Path(tmp) / ".env.local"
            root_env = Path(tmp) / ".env"
            local_env.write_text('KNITSIM_ENDPOINT_0_NAME=local\nSHARED="from-local"\n', "utf-8")
            root_env.write_text('KNITSIM_ENDPOINT_0_API=http://127.0.0.1:8080/v1\nSHARED="from-root"\n', "utf-8")
            with mock.patch.dict(os.environ, {"SHARED": "from-shell"}, clear=True):
                config.load_env_files([local_env, root_env])
                self.assertEqual(os.environ["SHARED"], "from-shell")
                self.assertEqual(os.environ["KNITSIM_ENDPOINT_0_NAME"], "local")
                self.assertEqual(os.environ["KNITSIM_ENDPOINT_0_API"], "http://127.0.0.1:8080/v1")

    def test_settings_reloader_picks_up_env_edits_and_survives_invalid_mid_save(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            env_file = Path(tmp) / ".env"
            env_file.write_text(
                "KNITSIM_ENDPOINT_0_NAME=local\n"
                "KNITSIM_ENDPOINT_0_API=http://127.0.0.1:9292/v1\n"
                "KNITSIM_AGENT_MODELS=local/qwen4-35b-worker\n",
                "utf-8",
            )
            with mock.patch.dict(os.environ, {}, clear=True):
                reloader = config.SettingsReloader(env_paths=[env_file])
                self.assertEqual(reloader.get().targets_for("agent")[0].model, "qwen4-35b-worker")
                # `.env` loading must not pollute os.environ
                self.assertNotIn("KNITSIM_AGENT_MODELS", os.environ)

                # Edit `.env` to switch model (bump mtime/size cleanly)
                env_file.write_text(
                    "KNITSIM_ENDPOINT_0_NAME=local\n"
                    "KNITSIM_ENDPOINT_0_API=http://127.0.0.1:9292/v1\n"
                    "KNITSIM_AGENT_MODELS=local/bonsai2.5-27b-worker\n",
                    "utf-8",
                )
                os.utime(env_file, (env_file.stat().st_atime + 2, env_file.stat().st_mtime + 2))
                self.assertEqual(reloader.get().targets_for("agent")[0].model, "bonsai2.5-27b-worker")

                # Temporarily invalid `.env` (unknown prefix) keeps previous working settings
                env_file.write_text(
                    "KNITSIM_ENDPOINT_0_NAME=local\n"
                    "KNITSIM_ENDPOINT_0_API=http://127.0.0.1:9292/v1\n"
                    "KNITSIM_AGENT_MODELS=typo/bonsai2.5-27b-worker\n",
                    "utf-8",
                )
                os.utime(env_file, (env_file.stat().st_atime + 4, env_file.stat().st_mtime + 4))
                self.assertEqual(reloader.get().targets_for("agent")[0].model, "bonsai2.5-27b-worker")


if __name__ == "__main__":
    unittest.main()
