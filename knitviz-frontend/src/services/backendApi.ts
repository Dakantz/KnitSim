import {
  formatAgentContext,
  type AgentPatternContext,
  type AgentToolStep,
  type AgentUiAction,
  type LlmPattern,
} from "@/knitting/llmPattern";

export const BACKEND_URL = (import.meta.env.VITE_BACKEND_URL ?? "").trim().replace(/\/+$/, "");

export type BackendErrorCode =
  | "unconfigured"
  | "offline"
  | "rate_limited"
  | "busy"
  | "turn_limit"
  | "too_large"
  | "unavailable"
  | "not_found"
  | "unknown";

export class BackendApiError extends Error {
  readonly status: number;
  readonly code: BackendErrorCode;
  readonly retryAfterSeconds: number;

  constructor(message: string, status: number, code: BackendErrorCode, retryAfterSeconds = 0) {
    super(message);
    this.name = "BackendApiError";
    this.status = status;
    this.code = code;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

export type BackendHealthResponse = {
  ok: boolean;
  features: {
    agent: boolean;
    extract: boolean;
    polish: boolean;
  };
};

export type SessionCreateResponse = {
  session_id: string;
  max_turns: number;
};

export type ChatTurnResponse = {
  reply: string;
  steps: AgentToolStep[];
  ui_actions: AgentUiAction[];
  pattern: LlmPattern | null;
  uv_paint: Record<string, string | null>;
  math_ok: boolean;
  math_issues: string[];
  turns_remaining?: number;
};

const apiUrl = (path: string): string => {
  if (!BACKEND_URL) {
    throw new BackendApiError("Backend URL is not configured.", 0, "unconfigured");
  }
  return `${BACKEND_URL}/api/v1${path}`;
};

const parseError = async (response: Response): Promise<BackendApiError> => {
  let detail = "";
  try {
    const data = (await response.json()) as { error?: string; detail?: string };
    detail = String(data.error ?? data.detail ?? "").trim();
  } catch {
    detail = "";
  }
  const retryAfter = Number.parseInt(response.headers.get("Retry-After") ?? "0", 10) || 0;
  let code: BackendErrorCode = "unknown";
  if (response.status === 404) code = "not_found";
  else if (response.status === 409) code = "busy";
  else if (response.status === 413) code = "too_large";
  else if (response.status === 429) code = /message limit|session/i.test(detail) ? "turn_limit" : "rate_limited";
  else if (response.status === 502 || response.status === 503) code = "unavailable";

  return new BackendApiError(detail || `Request failed (${response.status})`, response.status, code, retryAfter);
};

const requestJson = async <T>(
  path: string,
  init: RequestInit,
): Promise<T> => {
  const url = apiUrl(path);
  let response: Response;
  try {
    response = await fetch(url, init);
  } catch (error) {
    if ((error as Error)?.name === "AbortError") throw error;
    throw new BackendApiError("Could not reach the KnitSim backend.", 0, "offline");
  }
  if (!response.ok) throw await parseError(response);
  return (await response.json()) as T;
};

export const fetchBackendHealth = (signal?: AbortSignal): Promise<BackendHealthResponse> =>
  requestJson<BackendHealthResponse>("/health", { method: "GET", signal });

export const createChatSession = (signal?: AbortSignal): Promise<SessionCreateResponse> =>
  requestJson<SessionCreateResponse>("/sessions", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({}),
    signal,
  });

export const deleteChatSession = async (sessionId: string): Promise<void> => {
  if (!BACKEND_URL || !sessionId) return;
  try {
    await fetch(apiUrl(`/sessions/${encodeURIComponent(sessionId)}`), { method: "DELETE" });
  } catch {
    // Best-effort cleanup on session reset.
  }
};

export const sendChatTurn = (
  sessionId: string,
  message: string,
  context?: AgentPatternContext,
  signal?: AbortSignal,
): Promise<ChatTurnResponse> =>
  requestJson<ChatTurnResponse>(`/sessions/${encodeURIComponent(sessionId)}/chat`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      message,
      ...(context ? { context, context_text: formatAgentContext(context) } : {}),
    }),
    signal,
  });

export const polishPatternGuide = async (
  title: string,
  guide: string,
  language: "en" | "de",
  signal?: AbortSignal,
): Promise<string> => {
  const payload = await requestJson<{ text?: string }>("/guide/polish", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ title, guide, language }),
    signal,
  });
  const text = (payload.text ?? "").trim();
  if (!text) throw new BackendApiError("Empty response from polish service.", 502, "unavailable");
  return text;
};
