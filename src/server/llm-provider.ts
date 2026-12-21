/**
 * Server-only LLM access shared by /api/agent and the relay. Keys never leave the server.
 *
 * Works with any provider: Anthropic and Ollama natively, every OpenAI-compatible API
 * (OpenAI, OpenRouter, Groq, Gemini, DeepSeek, Mistral, xAI, Cerebras, Together, LM Studio,
 * vLLM, ...) through presets or LLM_BASE_URL, and a LiteLLM proxy for everything else
 * (Bedrock, Vertex, Azure OpenAI, fallbacks, budgets, caching). See docs/LLM.md.
 */
export type LlmEnv = Record<string, string | undefined>;
export type LlmProvider = "openai" | "anthropic" | "ollama" | "litellm";
export interface LlmConfig {
  /** Wire format actually used. */
  provider: LlmProvider;
  /** The name configured in LLM_PROVIDER (a preset such as "groq" maps onto "openai"). */
  name: string;
  model: string;
  baseUrl: string;
  ready: boolean;
  timeoutMs: number;
}
export interface LlmCall { system?: string; prompt: string; maxTokens: number; timeoutMs?: number; signal?: AbortSignal; /** Overrides LLM_MODEL for this call. */ model?: string }

/** OpenAI-compatible presets: base URL, key variable and a default model (if one is safe to assume). */
const PRESETS: Record<string, { baseUrl: string; keyEnv?: string; model?: string; keyless?: boolean }> = {
  openai: { baseUrl: "https://api.openai.com/v1", keyEnv: "OPENAI_API_KEY", model: "gpt-4o-mini" },
  openrouter: { baseUrl: "https://openrouter.ai/api/v1", keyEnv: "OPENROUTER_API_KEY", model: "openai/gpt-4o-mini" },
  groq: { baseUrl: "https://api.groq.com/openai/v1", keyEnv: "GROQ_API_KEY", model: "llama-3.1-8b-instant" },
  gemini: { baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai", keyEnv: "GEMINI_API_KEY", model: "gemini-2.5-flash-lite" },
  deepseek: { baseUrl: "https://api.deepseek.com/v1", keyEnv: "DEEPSEEK_API_KEY", model: "deepseek-chat" },
  mistral: { baseUrl: "https://api.mistral.ai/v1", keyEnv: "MISTRAL_API_KEY", model: "mistral-small-latest" },
  xai: { baseUrl: "https://api.x.ai/v1", keyEnv: "XAI_API_KEY" },
  cerebras: { baseUrl: "https://api.cerebras.ai/v1", keyEnv: "CEREBRAS_API_KEY", model: "llama3.1-8b" },
  together: { baseUrl: "https://api.together.xyz/v1", keyEnv: "TOGETHER_API_KEY" },
  fireworks: { baseUrl: "https://api.fireworks.ai/inference/v1", keyEnv: "FIREWORKS_API_KEY" },
  lmstudio: { baseUrl: "http://localhost:1234/v1", keyless: true },
  vllm: { baseUrl: "http://localhost:8000/v1", keyless: true },
  "openai-compatible": { baseUrl: "https://api.openai.com/v1", keyEnv: "OPENAI_API_KEY" },
};

function jsonEnv(raw: string | undefined): Record<string, unknown> {
  if (!raw) return {};
  try { const v = JSON.parse(raw); return v && typeof v === "object" && !Array.isArray(v) ? v : {}; } catch { return {}; }
}
const trim = (u: string) => u.replace(/\/+$/, "");

export function llmConfig(env: LlmEnv = process.env): LlmConfig {
  const name = (env.LLM_PROVIDER ?? "openai").trim().toLowerCase();
  const timeoutMs = Math.max(500, Number(env.LLM_TIMEOUT_MS) || 4000);
  if (name === "anthropic" || name === "claude") {
    const model = env.LLM_MODEL || "claude-haiku-5-5";
    return { provider: "anthropic", name, model, baseUrl: trim(env.ANTHROPIC_BASE_URL || "https://api.anthropic.com"), ready: !!(env.ANTHROPIC_API_KEY || env.LLM_API_KEY), timeoutMs };
  }
  if (name === "ollama") {
    return { provider: "ollama", name, model: env.LLM_MODEL || "llama3.2", baseUrl: env.OLLAMA_URL || "http://localhost:11434/api/generate", ready: true, timeoutMs };
  }
  if (name === "litellm") {
    // A LiteLLM proxy speaks the OpenAI format; the model is a name from its config (docs/litellm.config.yaml).
    return { provider: "litellm", name, model: env.LLM_MODEL || "solsus-agent", baseUrl: trim(env.LITELLM_BASE_URL || env.LLM_BASE_URL || "http://localhost:4000"), ready: true, timeoutMs };
  }
  const preset = PRESETS[name] ?? PRESETS["openai-compatible"];
  const custom = !!env.LLM_BASE_URL;
  const baseUrl = trim(env.LLM_BASE_URL || preset.baseUrl);
  const key = env.LLM_API_KEY || (preset.keyEnv ? env[preset.keyEnv] : undefined) || env.OPENAI_API_KEY;
  const model = env.LLM_MODEL || preset.model || "";
  // Local servers (LM Studio, vLLM, a custom base URL) may not need a key.
  let host = "";
  try { host = new URL(baseUrl).hostname; } catch { /* invalid URL: not ready without a key */ }
  const ready = !!model && (!!key || !!preset.keyless || (custom && !!host && host !== "api.openai.com"));
  return { provider: "openai", name, model, baseUrl, ready, timeoutMs };
}

export class LlmError extends Error {
  constructor(readonly status: number) { super(`provider error ${status}`); }
}

function openAiKey(env: LlmEnv, cfg: LlmConfig) {
  if (cfg.provider === "litellm") return env.LITELLM_API_KEY || env.LLM_API_KEY;
  const preset = PRESETS[cfg.name];
  return env.LLM_API_KEY || (preset?.keyEnv ? env[preset.keyEnv] : undefined) || env.OPENAI_API_KEY;
}

/** Newer OpenAI reasoning models take max_completion_tokens; override with LLM_MAX_TOKENS_PARAM. */
function maxTokensParam(env: LlmEnv, cfg: LlmConfig, model: string) {
  if (env.LLM_MAX_TOKENS_PARAM === "max_tokens" || env.LLM_MAX_TOKENS_PARAM === "max_completion_tokens") return env.LLM_MAX_TOKENS_PARAM;
  return cfg.name === "openai" && /^(gpt-5|o\d)/.test(model) ? "max_completion_tokens" : "max_tokens";
}

/** Returns the model's text, or throws LlmError / a timeout or abort error. */
export async function callLlm(call: LlmCall, env: LlmEnv = process.env, send: typeof fetch = fetch): Promise<string> {
  const cfg = llmConfig(env);
  if (!cfg.ready) throw new LlmError(503);
  const { provider } = cfg;
  const model = call.model || cfg.model;
  const temperature = env.LLM_TEMPERATURE !== undefined && env.LLM_TEMPERATURE !== "" && Number.isFinite(Number(env.LLM_TEMPERATURE)) ? { temperature: Number(env.LLM_TEMPERATURE) } : {};
  const extraBody = jsonEnv(env.LLM_EXTRA_BODY);
  let headers: Record<string, string> = { "content-type": "application/json" };
  for (const [k, v] of Object.entries(jsonEnv(env.LLM_EXTRA_HEADERS))) if (typeof v === "string") headers[k] = v;
  let url: string; let body: object;
  if (provider === "anthropic") {
    url = `${cfg.baseUrl}/v1/messages`;
    headers = { ...headers, "x-api-key": (env.ANTHROPIC_API_KEY || env.LLM_API_KEY)!, "anthropic-version": "2023-06-01" };
    body = { model, max_tokens: call.maxTokens, ...temperature, ...(call.system ? { system: call.system } : {}), messages: [{ role: "user", content: call.prompt }], ...extraBody };
  } else if (provider === "ollama") {
    url = cfg.baseUrl;
    body = { model, prompt: call.system ? `${call.system}\n\n${call.prompt}` : call.prompt, stream: false, options: { num_predict: call.maxTokens, ...temperature }, ...extraBody };
  } else {
    url = `${cfg.baseUrl}/chat/completions`;
    const key = openAiKey(env, cfg);
    if (key) headers.authorization = `Bearer ${key}`;
    body = { model, [maxTokensParam(env, cfg, model)]: call.maxTokens, ...temperature, messages: [...(call.system ? [{ role: "system", content: call.system }] : []), { role: "user", content: call.prompt }], ...extraBody };
  }
  const timeout = AbortSignal.timeout(call.timeoutMs ?? cfg.timeoutMs);
  const signal = call.signal ? AbortSignal.any([call.signal, timeout]) : timeout;
  const response = await send(url, { method: "POST", headers, body: JSON.stringify(body), signal });
  if (!response.ok) throw new LlmError(response.status);
  const data = await response.json();
  const text: unknown = provider === "anthropic" ? data.content?.find?.((b: { type?: string }) => b.type === "text")?.text ?? data.content?.[0]?.text
    : provider === "ollama" ? data.response : data.choices?.[0]?.message?.content;
  if (typeof text !== "string") throw new LlmError(502);
  return text;
}

/** Optional per-colour models, e.g. LLM_MODELS_BY_COLOUR={"Red":"gpt-4o-mini","Blue":"claude-haiku-5-5"}. */
export function modelFor(colour: string, env: LlmEnv = process.env): string {
  const map = jsonEnv(env.LLM_MODELS_BY_COLOUR);
  const m = map[colour];
  return typeof m === "string" && m.trim() ? m.trim() : llmConfig(env).model;
}

/** Pull the first JSON object out of a reply, tolerating code fences or stray prose. */
export function parseJsonObject(text: string): Record<string, unknown> | null {
  const start = text.indexOf("{"); const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    const parsed = JSON.parse(text.slice(start, end + 1));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : null;
  } catch { return null; }
}
