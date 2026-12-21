import assert from "node:assert/strict";
import { callLlm, llmConfig, modelFor, type LlmEnv } from "../src/server/llm-provider";

type Seen = { url: string; headers: Record<string, string>; body: Record<string, unknown> };
function capture(reply: unknown) {
  const seen: Seen[] = [];
  const send: typeof fetch = async (url, init) => {
    seen.push({ url: String(url), headers: init?.headers as Record<string, string>, body: JSON.parse(String(init?.body)) });
    return Response.json(reply);
  };
  return { seen, send };
}
const chat = { choices: [{ message: { content: "ok" } }] };
const call = { system: "sys", prompt: "hi", maxTokens: 50 };

async function main() {
  // Presets: URL, key variable, default model.
  const presets: [string, LlmEnv, string, string, string][] = [
    ["openai", { OPENAI_API_KEY: "k" }, "https://api.openai.com/v1/chat/completions", "gpt-4o-mini", "Bearer k"],
    ["openrouter", { OPENROUTER_API_KEY: "r" }, "https://openrouter.ai/api/v1/chat/completions", "openai/gpt-4o-mini", "Bearer r"],
    ["groq", { GROQ_API_KEY: "g" }, "https://api.groq.com/openai/v1/chat/completions", "llama-3.1-8b-instant", "Bearer g"],
    ["gemini", { GEMINI_API_KEY: "m" }, "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions", "gemini-2.5-flash-lite", "Bearer m"],
    ["deepseek", { DEEPSEEK_API_KEY: "d" }, "https://api.deepseek.com/v1/chat/completions", "deepseek-chat", "Bearer d"],
    ["cerebras", { CEREBRAS_API_KEY: "c" }, "https://api.cerebras.ai/v1/chat/completions", "llama3.1-8b", "Bearer c"],
  ];
  for (const [name, keys, url, model, auth] of presets) {
    const { seen, send } = capture(chat);
    assert.equal(await callLlm(call, { LLM_PROVIDER: name, ...keys }, send), "ok");
    assert.equal(seen[0].url, url, name);
    assert.equal(seen[0].body.model, model, name);
    assert.equal(seen[0].headers.authorization, auth, name);
    assert.deepEqual((seen[0].body.messages as { role: string }[]).map(m => m.role), ["system", "user"]);
  }
  // A preset with no default model needs LLM_MODEL; keyless local servers need no key.
  assert.equal(llmConfig({ LLM_PROVIDER: "xai", XAI_API_KEY: "x" }).ready, false);
  assert.equal(llmConfig({ LLM_PROVIDER: "xai", XAI_API_KEY: "x", LLM_MODEL: "grok" }).ready, true);
  assert.equal(llmConfig({ LLM_PROVIDER: "lmstudio", LLM_MODEL: "qwen" }).ready, true);
  assert.equal(llmConfig({ LLM_PROVIDER: "openai" }).ready, false, "OpenAI needs a key");
  assert.equal(llmConfig({ LLM_PROVIDER: "openai", LLM_BASE_URL: "https://api.openai.com/v1" }).ready, false, "OpenAI host still needs a key");
  assert.equal(llmConfig({ LLM_PROVIDER: "openai-compatible", LLM_BASE_URL: "not a url", LLM_MODEL: "m" }).ready, false);
  assert.equal(llmConfig({ LLM_PROVIDER: "openai-compatible", LLM_BASE_URL: "http://10.0.0.5:9000/v1/", LLM_MODEL: "m" }).ready, true, "custom keyless gateway");
  { const { seen, send } = capture(chat);
    await callLlm(call, { LLM_PROVIDER: "vllm", LLM_MODEL: "qwen" }, send);
    assert.equal(seen[0].url, "http://localhost:8000/v1/chat/completions");
    assert.equal(seen[0].headers.authorization, undefined); }
  // LLM_BASE_URL / LLM_API_KEY override any preset; unknown names act as OpenAI-compatible.
  { const { seen, send } = capture(chat);
    await callLlm(call, { LLM_PROVIDER: "groq", LLM_BASE_URL: "https://gw.example/v1/", LLM_API_KEY: "o", GROQ_API_KEY: "g" }, send);
    assert.equal(seen[0].url, "https://gw.example/v1/chat/completions");
    assert.equal(seen[0].headers.authorization, "Bearer o"); }
  { const { seen, send } = capture(chat);
    await callLlm(call, { LLM_PROVIDER: "my-gateway", LLM_BASE_URL: "https://gw.example/v1", LLM_API_KEY: "z", LLM_MODEL: "m" }, send);
    assert.equal(seen[0].url, "https://gw.example/v1/chat/completions"); }
  // LiteLLM proxy: OpenAI format, optional key, model alias from its config.
  { const { seen, send } = capture(chat);
    await callLlm(call, { LLM_PROVIDER: "litellm" }, send);
    assert.equal(seen[0].url, "http://localhost:4000/chat/completions");
    assert.equal(seen[0].body.model, "solsus-agent");
    assert.equal(seen[0].headers.authorization, undefined); }
  { const { seen, send } = capture(chat);
    await callLlm(call, { LLM_PROVIDER: "litellm", LITELLM_BASE_URL: "http://litellm:4000/", LITELLM_API_KEY: "sk-master", LLM_MODEL: "solsus-fast" }, send);
    assert.equal(seen[0].url, "http://litellm:4000/chat/completions");
    assert.equal(seen[0].headers.authorization, "Bearer sk-master");
    assert.equal(seen[0].body.model, "solsus-fast"); }
  // Anthropic: Messages API, system field, text block, custom base URL.
  { const { seen, send } = capture({ content: [{ type: "thinking", thinking: "…" }, { type: "text", text: "hello" }] });
    assert.equal(await callLlm(call, { LLM_PROVIDER: "anthropic", ANTHROPIC_API_KEY: "a", ANTHROPIC_BASE_URL: "https://proxy.example/" }, send), "hello");
    assert.equal(seen[0].url, "https://proxy.example/v1/messages");
    assert.equal(seen[0].headers["x-api-key"], "a");
    assert.equal(seen[0].body.system, "sys");
    assert.equal(seen[0].body.model, "claude-haiku-5-5"); }
  // Ollama native.
  { const { seen, send } = capture({ response: "yo" });
    assert.equal(await callLlm(call, { LLM_PROVIDER: "ollama", OLLAMA_URL: "http://gpu:11434/api/generate" }, send), "yo");
    assert.equal(seen[0].url, "http://gpu:11434/api/generate");
    assert.equal((seen[0].body.options as { num_predict: number }).num_predict, 50); }
  // Tuning: token parameter, temperature, extra headers and body, per-call model.
  { const { seen, send } = capture(chat);
    await callLlm({ ...call, model: "gpt-5-nano" }, { LLM_PROVIDER: "openai", OPENAI_API_KEY: "k", LLM_TEMPERATURE: "0.7", LLM_EXTRA_HEADERS: '{"HTTP-Referer":"https://x"}', LLM_EXTRA_BODY: '{"reasoning_effort":"minimal"}' }, send);
    const b = seen[0].body;
    assert.equal(b.model, "gpt-5-nano");
    assert.equal(b.max_completion_tokens, 50); assert.equal(b.max_tokens, undefined);
    assert.equal(b.temperature, 0.7);
    assert.equal(b.reasoning_effort, "minimal");
    assert.equal(seen[0].headers["HTTP-Referer"], "https://x"); }
  { const { seen, send } = capture(chat);
    await callLlm(call, { LLM_PROVIDER: "openrouter", OPENROUTER_API_KEY: "r", LLM_MAX_TOKENS_PARAM: "max_completion_tokens", LLM_EXTRA_BODY: "not json" }, send);
    assert.equal(seen[0].body.max_completion_tokens, 50); }
  assert.equal(llmConfig({ LLM_TIMEOUT_MS: "2500" }).timeoutMs, 2500);
  assert.equal(llmConfig({ LLM_TIMEOUT_MS: "nonsense" }).timeoutMs, 4000);
  // Per-colour models.
  const env = { LLM_PROVIDER: "litellm", LLM_MODEL: "solsus-agent", LLM_MODELS_BY_COLOUR: '{"Red":"solsus-fast","Blue":" "}' };
  assert.equal(modelFor("Red", env), "solsus-fast");
  assert.equal(modelFor("Blue", env), "solsus-agent");
  assert.equal(modelFor("Green", env), "solsus-agent");
  // Errors surface as LlmError with the provider status.
  await assert.rejects(callLlm(call, { LLM_PROVIDER: "openai", OPENAI_API_KEY: "k" }, async () => new Response("", { status: 429 })), (e: { status?: number }) => e.status === 429);
  await assert.rejects(callLlm(call, { LLM_PROVIDER: "openai" }), (e: { status?: number }) => e.status === 503);
  console.log("llm-provider-test: ok");
}
void main().catch(e => { console.error(e); process.exit(1); });
