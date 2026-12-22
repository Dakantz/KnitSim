"""Unified `.env` loader, numbered OpenAI-compatible endpoint registry, and `<prefix>/<model>[/<effort>]` routing.

Configuration precedence:
  OS environment > KNITSIM_ENV_FILE > <repo-root>/.env.local > <repo-root>/.env > knitviz-backend/.env

Endpoints are an ongoing numbered list:
  KNITSIM_ENDPOINT_0_NAME=local
  KNITSIM_ENDPOINT_0_API=http://127.0.0.1:8080/v1
  KNITSIM_ENDPOINT_0_API_KEY=

Feature model lists reference endpoints by prefix (optional trailing reasoning effort):
  KNITSIM_EXTRACT_MODELS=local/qwen3/none
  KNITSIM_AGENT_MODELS=openai/gpt-4o-mini
  KNITSIM_POLISH_MODELS=openai/gpt-4o-mini
"""

from __future__ import annotations

import logging
import os
import re
from dataclasses import dataclass, field
from pathlib import Path
from typing import Iterable, Mapping, Optional

log = logging.getLogger("knitsim.config")

PACKAGE_ROOT = Path(__file__).resolve().parent.parent
REPO_ROOT = PACKAGE_ROOT.parent
LLM_FEATURES: tuple[str, ...] = ("extract", "agent", "polish")
EFFORT_VALUES: frozenset[str] = frozenset({"none", "minimal", "low", "medium", "high", "xhigh", "default"})

_INDEXED_API_RE = re.compile(r"^KNITSIM_ENDPOINT_(\d+)_API$")
_NON_CHAT_MODEL_RE = re.compile(
    r"(^|[-_/.:])(embed|embedding|embeddings|rerank|reranker|whisper|tts|audio|dall-e|moderation|transcribe)($|[-_/.:])",
    re.IGNORECASE,
)


def parse_env_file(path: Path) -> dict[str, str]:
    values: dict[str, str] = {}
    if not path.is_file():
        return values
    for raw_line in path.read_text("utf-8").splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        if line.startswith("export "):
            line = line[len("export ") :].strip()
        key, value = line.split("=", 1)
        key = key.strip()
        value = value.strip()
        if len(value) >= 2 and value[0] == value[-1] and value[0] in ("'", '"'):
            value = value[1:-1]
        if key:
            values[key] = value
    return values


def default_env_paths() -> list[Path]:
    custom = os.environ.get("KNITSIM_ENV_FILE", "").strip()
    if custom:
        return [Path(custom)]
    return [REPO_ROOT / ".env.local", REPO_ROOT / ".env", PACKAGE_ROOT / ".env"]


def read_merged_env(paths: Optional[Iterable[Path]] = None) -> dict[str, str]:
    """Read `.env` files merged with `os.environ` WITHOUT mutating `os.environ`.

    Precedence: OS environment > earlier path in `paths` (`.env.local` > `.env` > `knitviz-backend/.env`).
    Because `os.environ` is never polluted by `.env` entries, editing `.env` on disk can be reloaded
    cleanly (including changing or removing keys) while preserving explicit shell overrides.
    """
    candidates = default_env_paths() if paths is None else list(paths)
    merged: dict[str, str] = {}
    for path in reversed(candidates):
        merged.update(parse_env_file(path))
    merged.update(os.environ)
    return merged


def load_env_files(paths: Optional[Iterable[Path]] = None) -> list[Path]:
    """Populate `os.environ` from `.env` files without overwriting already-set env vars."""
    candidates = default_env_paths() if paths is None else list(paths)
    loaded: list[Path] = []
    for path in candidates:
        parsed = parse_env_file(path)
        if not parsed:
            continue
        for key, value in parsed.items():
            os.environ.setdefault(key, value)
        loaded.append(path)
    return loaded


def normalize_chat_url(url: str) -> str:
    """Turn a base, `/v1`, or `/v1/models` URL into its `/chat/completions` endpoint."""
    cleaned = url.strip().rstrip("/")
    if not cleaned:
        return ""
    if cleaned.endswith("/chat/completions"):
        return cleaned
    if cleaned.endswith("/models"):
        return cleaned[: -len("/models")] + "/chat/completions"
    if cleaned.endswith("/v1"):
        return cleaned + "/chat/completions"
    return cleaned + "/v1/chat/completions"


def models_url_from_chat(chat_url: str) -> str:
    """Derive the sibling `/models` URL from any OpenAI-compatible chat URL."""
    cleaned = chat_url.strip().rstrip("/")
    if not cleaned:
        return ""
    if cleaned.endswith("/chat/completions"):
        return cleaned[: -len("/chat/completions")] + "/models"
    if cleaned.endswith("/models"):
        return cleaned
    if cleaned.endswith("/v1"):
        return cleaned + "/models"
    return cleaned + "/v1/models"


def env_bool(name: str, default: bool = False, *, env: Optional[Mapping[str, str]] = None) -> bool:
    source = os.environ if env is None else env
    raw = source.get(name)
    if raw is None or not raw.strip():
        return default
    return raw.strip().lower() in ("1", "true", "yes", "on")


def env_int(name: str, default: int, *, env: Optional[Mapping[str, str]] = None) -> int:
    source = os.environ if env is None else env
    raw = source.get(name, "").strip()
    return int(raw) if raw else default


def env_float(name: str, default: float, *, env: Optional[Mapping[str, str]] = None) -> float:
    source = os.environ if env is None else env
    raw = source.get(name, "").strip()
    return float(raw) if raw else default


def env_list(name: str, *, env: Optional[Mapping[str, str]] = None) -> list[str]:
    source = os.environ if env is None else env
    return [item.strip() for item in source.get(name, "").split(",") if item.strip()]


def short_model_label(model_id: str) -> str:
    name = model_id.strip().rstrip("/")
    if "/" in name:
        name = name.rsplit("/", 1)[-1]
    for ext in (".gguf", ".bin", ".safetensors"):
        if name.lower().endswith(ext):
            name = name[: -len(ext)]
    return name or model_id


def is_chat_model(model_id: str) -> bool:
    return not bool(_NON_CHAT_MODEL_RE.search(model_id.strip()))


@dataclass(frozen=True)
class EndpointConfig:
    index: str
    prefix: str
    display_name: str
    chat_url: str
    models_url: str
    api_key: str
    use_gbnf: bool = False

    def __repr__(self) -> str:
        # Never expose api_key or URL credentials/query in logs or tracebacks.
        from urllib.parse import urlsplit

        parts = urlsplit(self.chat_url)
        safe_host = parts.hostname or ""
        return (
            f"EndpointConfig(index={self.index!r}, prefix={self.prefix!r}, "
            f"host={safe_host!r}, has_key={bool(self.api_key)}, use_gbnf={self.use_gbnf})"
        )


@dataclass(frozen=True)
class ModelSpec:
    prefix: str
    model: str
    reasoning_effort: str = ""

    @property
    def spec_id(self) -> str:
        base = f"{self.prefix}/{self.model}"
        return f"{base}/{self.reasoning_effort}" if self.reasoning_effort else base


@dataclass(frozen=True)
class ResolvedTarget:
    endpoint: EndpointConfig
    model: str
    reasoning_effort: str = ""

    @property
    def spec_id(self) -> str:
        base = f"{self.endpoint.prefix}/{self.model}"
        return f"{base}/{self.reasoning_effort}" if self.reasoning_effort else base


def match_model_id(requested: str, available: Iterable[str]) -> Optional[str]:
    """Match a configured model name against an endpoint's `/models` IDs.

    Supports `auto` (first chat-capable model), exact match, leading-slash-insensitive
    match (e.g. `gguf/Qwen3.8-27B-Q4_0.gguf` -> `/gguf/Qwen3.8-27B-Q4_0.gguf`), and
    unambiguous `short_model_label` match.
    """
    candidates = [m.strip() for m in available if isinstance(m, str) and m.strip()]
    if not candidates:
        return None

    wanted = requested.strip()
    if not wanted:
        return None
    if wanted.lower() == "auto":
        for mid in candidates:
            if is_chat_model(mid):
                return mid
        return candidates[0]

    for mid in candidates:
        if mid == wanted:
            return mid

    wanted_no_slash = wanted.lstrip("/")
    for mid in candidates:
        if mid.lstrip("/") == wanted_no_slash:
            return mid

    wanted_lower = wanted_no_slash.lower()
    for mid in candidates:
        if mid.lstrip("/").lower() == wanted_lower:
            return mid

    wanted_short = short_model_label(wanted).lower()
    short_matches = [mid for mid in candidates if short_model_label(mid).lower() == wanted_short]
    if len(short_matches) == 1:
        return short_matches[0]

    return None


def parse_model_spec(raw: str) -> ModelSpec:
    """Parse `<prefix>/<model>[/<effort>]` or `<prefix>:<model>[@<effort>]`.

    Preserves internal `/` (e.g. `remote/gguf/Qwen3.8-27B-Q4_0.gguf` or `local/Qwen/Qwen3-8B/high`)
    and Ollama-style `:tag` suffixes (e.g. `local/qwen3:32b`).
    """
    cleaned = raw.strip()
    if not cleaned:
        raise ValueError(f"Invalid model spec {raw!r}: expected '<prefix>/<model>' or '<prefix>:<model>'")

    slash_idx = cleaned.find("/")
    colon_idx = cleaned.find(":")
    if slash_idx == -1 and colon_idx == -1:
        raise ValueError(f"Invalid model spec {raw!r}: expected '<prefix>/<model>' or '<prefix>:<model>'")

    # Use ':' as the prefix separator only when it appears before any '/'.
    if colon_idx != -1 and (slash_idx == -1 or colon_idx < slash_idx):
        prefix_raw, rest = cleaned.split(":", 1)
    else:
        prefix_raw, rest = cleaned.split("/", 1)

    prefix = prefix_raw.strip().lower()
    rest = rest.strip()
    if not prefix or not rest:
        raise ValueError(f"Invalid model spec {raw!r}: both endpoint prefix and model name are required")

    effort = ""
    effort_parsed = False
    model = rest
    if "@" in rest:
        maybe_model, maybe_effort = rest.rsplit("@", 1)
        effort_candidate = maybe_effort.strip().lower()
        if effort_candidate in EFFORT_VALUES and maybe_model.strip():
            model = maybe_model.strip()
            effort = "" if effort_candidate == "default" else effort_candidate
            effort_parsed = True
    if not effort_parsed and "/" in model:
        maybe_model, maybe_effort = model.rsplit("/", 1)
        effort_candidate = maybe_effort.strip().lower()
        if effort_candidate in EFFORT_VALUES and maybe_model.strip():
            model = maybe_model.strip()
            effort = "" if effort_candidate == "default" else effort_candidate

    return ModelSpec(prefix=prefix, model=model, reasoning_effort=effort)


def load_endpoints(*, env: Optional[Mapping[str, str]] = None) -> list[EndpointConfig]:
    """Load numbered `KNITSIM_ENDPOINT_<N>_*` endpoints sorted numerically (`0, 1, 2, ...`)."""
    source = os.environ if env is None else env
    indices: list[int] = []
    for key in source:
        match = _INDEXED_API_RE.match(key)
        if match and source.get(key, "").strip():
            indices.append(int(match.group(1)))

    endpoints: list[EndpointConfig] = []
    seen_prefixes: set[str] = set()
    for idx in sorted(indices):
        env_prefix = f"KNITSIM_ENDPOINT_{idx}_"
        chat_url = normalize_chat_url(source.get(f"{env_prefix}API", ""))
        if not chat_url:
            continue
        if not chat_url.lower().startswith(("http://", "https://")):
            raise ValueError(f"KNITSIM_ENDPOINT_{idx}_API must use http:// or https://")
        display_name = source.get(f"{env_prefix}NAME", "").strip() or str(idx)
        if "/" in display_name or ":" in display_name:
            raise ValueError(f"KNITSIM_ENDPOINT_{idx}_NAME ({display_name!r}) must not contain '/' or ':'")
        prefix = display_name.lower()
        if prefix in seen_prefixes:
            raise ValueError(f"Duplicate endpoint prefix {display_name!r} at KNITSIM_ENDPOINT_{idx}_NAME")
        seen_prefixes.add(prefix)
        api_key = source.get(f"{env_prefix}API_KEY", "").strip()
        use_gbnf = env_bool(f"{env_prefix}USE_GBNF", default=False, env=source)
        endpoints.append(
            EndpointConfig(
                index=str(idx),
                prefix=prefix,
                display_name=display_name,
                chat_url=chat_url,
                models_url=models_url_from_chat(chat_url),
                api_key=api_key,
                use_gbnf=use_gbnf,
            )
        )
    return endpoints


def find_endpoint(endpoints: Iterable[EndpointConfig], key: str) -> Optional[EndpointConfig]:
    wanted = key.strip().lower()
    if not wanted:
        return None
    for ep in endpoints:
        if ep.prefix == wanted or ep.index == wanted:
            return ep
    return None


def load_feature_targets(
    endpoints: Optional[Iterable[EndpointConfig]] = None,
    *,
    env: Optional[Mapping[str, str]] = None,
) -> dict[str, list[ResolvedTarget]]:
    """Resolve `KNITSIM_{EXTRACT,AGENT,POLISH}_MODELS` against configured endpoints."""
    source = os.environ if env is None else env
    ep_list = list(load_endpoints(env=source) if endpoints is None else endpoints)
    by_feature: dict[str, list[ResolvedTarget]] = {}
    for feature in LLM_FEATURES:
        env_name = f"KNITSIM_{feature.upper()}_MODELS"
        raw_items = env_list(env_name, env=source)
        targets: list[ResolvedTarget] = []
        seen: set[str] = set()
        for raw in raw_items:
            if raw.lower() in ("none", "-", "off"):
                continue
            spec = parse_model_spec(raw)
            ep = find_endpoint(ep_list, spec.prefix)
            if ep is None:
                known = ", ".join(e.prefix for e in ep_list) or "(none)"
                raise ValueError(
                    f"{env_name} references unknown endpoint prefix {spec.prefix!r} in {raw!r}; "
                    f"configured endpoints: {known}"
                )
            target = ResolvedTarget(endpoint=ep, model=spec.model, reasoning_effort=spec.reasoning_effort)
            if target.spec_id not in seen:
                seen.add(target.spec_id)
                targets.append(target)
        by_feature[feature] = targets
    return by_feature


@dataclass(frozen=True)
class Settings:
    host: str = "127.0.0.1"
    port: int = 8090
    editor_origins: frozenset[str] = frozenset({"http://localhost:5173", "http://127.0.0.1:5173"})
    allowed_hosts: frozenset[str] = frozenset({"localhost", "127.0.0.1", "::1"})
    trust_proxy: bool = False
    trusted_proxy_hops: int = 1
    body_read_timeout_s: float = 10.0
    max_body_bytes: int = 256 * 1024
    session_ttl_seconds: float = 1800.0
    max_sessions: int = 500
    max_turns_per_session: int = 40
    rate_limit_chat_per_min: int = 12
    rate_limit_polish_per_min: int = 10
    rate_limit_sessions_per_min: int = 20
    max_concurrent_per_ip: int = 2
    upstream_timeout_s: float = 180.0
    connect_timeout_s: float = 5.0
    endpoints: tuple[EndpointConfig, ...] = ()
    feature_targets: dict[str, list[ResolvedTarget]] = field(
        default_factory=lambda: {f: [] for f in LLM_FEATURES}
    )

    def targets_for(self, feature: str) -> list[ResolvedTarget]:
        return list(self.feature_targets.get(feature, ()))

    def features_available(self) -> dict[str, bool]:
        return {feature: bool(self.feature_targets.get(feature)) for feature in LLM_FEATURES}

    def model_summary(self) -> dict[str, list[str]]:
        """Secret-free `<prefix>/<model>[/<effort>]` summary suitable for operator logs."""
        return {feature: [t.spec_id for t in self.feature_targets.get(feature, ())] for feature in LLM_FEATURES}


def _parse_origins(raw: str) -> frozenset[str]:
    cleaned = [o.strip().rstrip("/") for o in raw.split(",") if o.strip()]
    if not cleaned:
        return frozenset({"http://localhost:5173", "http://127.0.0.1:5173"})
    origins = set(cleaned)
    if origins == {"http://localhost:5173"}:
        origins.add("http://127.0.0.1:5173")
    return frozenset(origins)


def load_settings(*, load_env: bool = True, env_paths: Optional[Iterable[Path]] = None) -> Settings:
    source: Mapping[str, str] = read_merged_env(env_paths) if load_env else os.environ
    host = source.get("KNITSIM_BACKEND_HOST", "127.0.0.1").strip() or "127.0.0.1"
    port = env_int("KNITSIM_BACKEND_PORT", 8090, env=source)
    origins = _parse_origins(source.get("KNITSIM_EDITOR_ORIGIN", ""))
    extra_hosts = {h.strip().lower() for h in env_list("KNITSIM_ALLOWED_HOSTS", env=source)}
    bind_host = host.lower()
    base_hosts = {"localhost", "127.0.0.1", "::1"}
    if bind_host not in ("0.0.0.0", "::", "*"):
        base_hosts.add(bind_host)
    allowed_hosts = frozenset({*base_hosts, *extra_hosts})
    endpoints = load_endpoints(env=source)
    feature_targets = load_feature_targets(endpoints, env=source)
    return Settings(
        host=host,
        port=port,
        editor_origins=origins,
        allowed_hosts=allowed_hosts,
        trust_proxy=env_bool("KNITSIM_TRUST_PROXY", default=False, env=source),
        trusted_proxy_hops=max(1, env_int("KNITSIM_TRUSTED_PROXY_HOPS", 1, env=source)),
        body_read_timeout_s=max(1.0, env_float("KNITSIM_BODY_READ_TIMEOUT", 10.0, env=source)),
        max_body_bytes=max(4096, env_int("KNITSIM_MAX_BODY_BYTES", 256 * 1024, env=source)),
        session_ttl_seconds=max(60.0, env_float("KNITSIM_SESSION_TTL_SECONDS", 1800.0, env=source)),
        max_sessions=max(10, env_int("KNITSIM_MAX_SESSIONS", 500, env=source)),
        max_turns_per_session=max(1, env_int("KNITSIM_MAX_TURNS_PER_SESSION", 40, env=source)),
        rate_limit_chat_per_min=max(1, env_int("KNITSIM_RATE_LIMIT_CHAT_PER_MIN", 12, env=source)),
        rate_limit_polish_per_min=max(1, env_int("KNITSIM_RATE_LIMIT_POLISH_PER_MIN", 10, env=source)),
        rate_limit_sessions_per_min=max(1, env_int("KNITSIM_RATE_LIMIT_SESSIONS_PER_MIN", 20, env=source)),
        max_concurrent_per_ip=max(1, env_int("KNITSIM_MAX_CONCURRENT_PER_IP", 2, env=source)),
        upstream_timeout_s=max(5.0, env_float("KNITSIM_UPSTREAM_TIMEOUT", 180.0, env=source)),
        connect_timeout_s=max(1.0, env_float("KNITSIM_CONNECT_TIMEOUT", 5.0, env=source)),
        endpoints=tuple(endpoints),
        feature_targets=feature_targets,
    )


def _env_fingerprint(paths: list[Path]) -> tuple[tuple[str, int, int] | None, ...]:
    fp: list[tuple[str, int, int] | None] = []
    for path in paths:
        try:
            st = path.stat()
        except OSError:
            fp.append(None)
        else:
            fp.append((str(path), st.st_mtime_ns, st.st_size))
    return tuple(fp)


class SettingsReloader:
    """Hot-reloads `Settings` automatically whenever any watched `.env` file changes on disk."""

    def __init__(self, env_paths: Optional[Iterable[Path]] = None) -> None:
        self._paths = default_env_paths() if env_paths is None else list(env_paths)
        self._fingerprint = _env_fingerprint(self._paths)
        self._current = load_settings(load_env=True, env_paths=self._paths)

    def check_and_reload(self) -> bool:
        fp = _env_fingerprint(self._paths)
        if fp == self._fingerprint:
            return False
        self._fingerprint = fp
        try:
            updated = load_settings(load_env=True, env_paths=self._paths)
        except Exception as exc:
            log.warning("Detected .env change but config is invalid (%s); keeping previous settings", exc)
            return False
        prev = self._current
        self._current = updated
        if (prev.host, prev.port) != (updated.host, updated.port):
            log.warning(
                "Reloaded .env (host/port change %s:%s -> %s:%s requires backend restart); active models=%s",
                prev.host,
                prev.port,
                updated.host,
                updated.port,
                updated.model_summary(),
            )
        else:
            log.info(
                "Reloaded .env (endpoints=%d, models=%s)",
                len(updated.endpoints),
                updated.model_summary(),
            )
        return True

    def get(self) -> Settings:
        self.check_and_reload()
        return self._current
