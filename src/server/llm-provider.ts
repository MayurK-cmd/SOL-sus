/** Server-only LLM access shared by /api/agent and the relay. Keys never leave the server. */
export type LlmEnv = Record<string, string | undefined>;
export type LlmProvider = "openai" | "anthropic" | "ollama";
export interface LlmConfig { provider: LlmProvider; model: string; ready: boolean }
export interface LlmCall { system?: string; prompt: string; maxTokens: number; timeoutMs: number; signal?: AbortSignal }

export function llmConfig(env: LlmEnv = process.env): LlmConfig {
  const raw = (env.LLM_PROVIDER ?? "openai").toLowerCase();
  const provider: LlmProvider = raw === "anthropic" || raw === "ollama" ? raw : "openai";
  const model = env.LLM_MODEL ?? (provider === "anthropic" ? "claude-haiku-5-5" : provider === "ollama" ? "llama3.2" : "gpt-4o-mini");
  const ready = provider === "anthropic" ? !!env.ANTHROPIC_API_KEY : provider === "ollama" ? true : !!(env.LLM_API_KEY || env.OPENAI_API_KEY);
  return { provider, model, ready };
}

export class LlmError extends Error {
  constructor(readonly status: number) { super(`provider error ${status}`); }
}

/** Returns the model's text, or throws LlmError / a timeout or abort error. */
export async function callLlm(call: LlmCall, env: LlmEnv = process.env, send: typeof fetch = fetch): Promise<string> {
  const { provider, model, ready } = llmConfig(env);
  if (!ready) throw new LlmError(503);
  let url: string; let headers: Record<string, string> = { "content-type": "application/json" }; let body: object;
  if (provider === "anthropic") {
    url = "https://api.anthropic.com/v1/messages";
    headers = { ...headers, "x-api-key": env.ANTHROPIC_API_KEY!, "anthropic-version": "2023-06-01" };
    body = { model, max_tokens: call.maxTokens, ...(call.system ? { system: call.system } : {}), messages: [{ role: "user", content: call.prompt }] };
  } else if (provider === "ollama") {
    url = env.OLLAMA_URL ?? "http://localhost:11434/api/generate";
    body = { model, prompt: call.system ? `${call.system}\n\n${call.prompt}` : call.prompt, stream: false, options: { num_predict: call.maxTokens } };
  } else {
    url = `${(env.LLM_BASE_URL ?? "https://api.openai.com/v1").replace(/\/$/, "")}/chat/completions`;
    headers.authorization = `Bearer ${env.LLM_API_KEY || env.OPENAI_API_KEY}`;
    body = { model, max_tokens: call.maxTokens, messages: [...(call.system ? [{ role: "system", content: call.system }] : []), { role: "user", content: call.prompt }] };
  }
  const timeout = AbortSignal.timeout(call.timeoutMs);
  const signal = call.signal ? AbortSignal.any([call.signal, timeout]) : timeout;
  const response = await send(url, { method: "POST", headers, body: JSON.stringify(body), signal });
  if (!response.ok) throw new LlmError(response.status);
  const data = await response.json();
  const text: unknown = provider === "anthropic" ? data.content?.[0]?.text : provider === "ollama" ? data.response : data.choices?.[0]?.message?.content;
  if (typeof text !== "string") throw new LlmError(502);
  return text;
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
