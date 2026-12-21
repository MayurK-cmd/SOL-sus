# LLM configuration

SOL-sus agents work without any LLM. Every move, kill, accusation and vote comes from rule-based
controllers (`src/engine/agents.ts`, `strategy.ts`). An LLM, when configured, writes what each agent
says in meetings:

- **On the relay** (online and hosted matches), each agent gets its own call with a prompt built only
  from what it knows (`src/server/agent-brain.ts`). This is the main path.
- **On the web app**, `/api/agent` rewrites lines in batches for solo matches in the browser
  (`src/engine/llm.ts`).

Both use one client, `src/server/llm-provider.ts`, and the same environment variables. Set them on the
process that makes the calls: the relay (`npm run mp-server` / `solsus-relay`) for online matches, the
web app for solo matches. Keys stay on the server and are never sent to browsers.

## Quick start

```bash
# Anthropic
LLM_MODE=full LLM_PROVIDER=anthropic ANTHROPIC_API_KEY=… npm run mp-server

# Any OpenAI-compatible API
LLM_MODE=full LLM_PROVIDER=openai LLM_BASE_URL=https://my-gateway/v1 LLM_API_KEY=… LLM_MODEL=my-model npm run mp-server

# Local model, no key
LLM_MODE=full LLM_PROVIDER=ollama LLM_MODEL=llama3.2 npm run mp-server

# LiteLLM proxy (100+ providers, fallbacks, budgets)
LLM_MODE=full LLM_PROVIDER=litellm LITELLM_BASE_URL=http://localhost:4000 LITELLM_API_KEY=… npm run mp-server
```

The host also has to tick "Use AI dialogue rewrites" in the lobby. The public hosted match always has it on.

## Providers

| `LLM_PROVIDER` | Format | Key variable | Default `LLM_MODEL` | Default base URL |
|---|---|---|---|---|
| `anthropic` (or `claude`) | Anthropic Messages | `ANTHROPIC_API_KEY` | `claude-haiku-5-5` | `https://api.anthropic.com` (`ANTHROPIC_BASE_URL`) |
| `openai` | OpenAI chat | `OPENAI_API_KEY` | `gpt-4o-mini` | `https://api.openai.com/v1` |
| `openrouter` | OpenAI chat | `OPENROUTER_API_KEY` | `openai/gpt-4o-mini` | `https://openrouter.ai/api/v1` |
| `groq` | OpenAI chat | `GROQ_API_KEY` | `llama-3.1-8b-instant` | `https://api.groq.com/openai/v1` |
| `gemini` | OpenAI chat | `GEMINI_API_KEY` | `gemini-2.5-flash-lite` | `https://generativelanguage.googleapis.com/v1beta/openai` |
| `deepseek` | OpenAI chat | `DEEPSEEK_API_KEY` | `deepseek-chat` | `https://api.deepseek.com/v1` |
| `mistral` | OpenAI chat | `MISTRAL_API_KEY` | `mistral-small-latest` | `https://api.mistral.ai/v1` |
| `cerebras` | OpenAI chat | `CEREBRAS_API_KEY` | `llama3.1-8b` | `https://api.cerebras.ai/v1` |
| `xai`, `together`, `fireworks` | OpenAI chat | `XAI_API_KEY`, `TOGETHER_API_KEY`, `FIREWORKS_API_KEY` | none: set `LLM_MODEL` | provider's `/v1` |
| `lmstudio`, `vllm` | OpenAI chat | none | none: set `LLM_MODEL` | `http://localhost:1234/v1`, `http://localhost:8000/v1` |
| `openai-compatible` | OpenAI chat | `LLM_API_KEY` | none: set `LLM_MODEL` | set `LLM_BASE_URL` |
| `litellm` | OpenAI chat via proxy | `LITELLM_API_KEY` (optional) | `solsus-agent` | `http://localhost:4000` (`LITELLM_BASE_URL`) |
| `ollama` | Ollama generate | none | `llama3.2` | `http://localhost:11434/api/generate` (`OLLAMA_URL`) |

`LLM_BASE_URL` and `LLM_API_KEY` override any preset, so anything that speaks the OpenAI chat format
works: a corporate gateway, Cloudflare AI Gateway, Portkey, a self-hosted server. For a provider not in
this table (Bedrock, Vertex, Azure OpenAI and others), run it behind LiteLLM.

The default models are a starting point, not a recommendation for every provider. Check your
provider's current model names.

## Tuning

| Variable | Default | Effect |
|---|---|---|
| `LLM_MODE` | `off` | `off`, `lite` or `full`. The relay reads it at run time; the web app's browser path reads it at build time. |
| `LLM_TIMEOUT_MS` | `4000` | Per-call deadline. When it passes, the agent says its rule-based line. |
| `LLM_MAX_CALLS_PER_MATCH` | `60` | Spending cap per match on the relay. |
| `LLM_MAX_OUTPUT_TOKENS` | `80` | Output budget for one line. Raise it for reasoning models. |
| `LLM_TEMPERATURE` | provider default | For example `0.7`. |
| `LLM_MAX_TOKENS_PARAM` | auto | `max_tokens` or `max_completion_tokens`. Auto picks the second for OpenAI `gpt-5*` and `o*` models. |
| `LLM_EXTRA_HEADERS` | none | JSON object, for example `{"HTTP-Referer":"https://solsus.example"}` for OpenRouter. |
| `LLM_EXTRA_BODY` | none | JSON object merged into every request, for example `{"reasoning_effort":"minimal"}`. |
| `LLM_MODELS_BY_COLOUR` | none | JSON map from colour to model, for example `{"Red":"gpt-4o-mini","Blue":"claude-haiku-5-5"}`. Colours you leave out use `LLM_MODEL`. Every model must be reachable through the same provider; with LiteLLM, use names from its config. |

## LiteLLM

[LiteLLM](https://github.com/BerriAI/litellm) is an open-source proxy that serves more than 100 providers
through one OpenAI-compatible endpoint. It adds load balancing, fallbacks, retries, spend limits and
logging. Use it when you want any of the following:

- a provider SOL-sus has no preset for (Bedrock, Vertex AI, Azure OpenAI, Cohere, Hugging Face, …)
- automatic fallback to a second model when the first is slow or down
- spend caps, per-key budgets or request logs kept outside the game
- several models behind one name, or a different model per colour through `LLM_MODELS_BY_COLOUR`

`docs/litellm.config.yaml` is a starting config. It load-balances `solsus-agent` across Claude Haiku and
Gemini Flash-Lite, falls back to Groq, and shows commented entries for Ollama, Azure OpenAI and Bedrock.

```bash
docker run --rm -p 4000:4000 \
  -v "$PWD/docs/litellm.config.yaml:/app/config.yaml" \
  -e LITELLM_MASTER_KEY -e ANTHROPIC_API_KEY -e GEMINI_API_KEY -e GROQ_API_KEY \
  ghcr.io/berriai/litellm:main-stable --config /app/config.yaml
```

Then set `LLM_PROVIDER=litellm`, `LITELLM_BASE_URL=http://localhost:4000` and
`LITELLM_API_KEY=$LITELLM_MASTER_KEY` on the relay. On Azure Container Apps, LiteLLM can run as a
sidecar or as its own internal app, with its keys stored as Container Apps secrets.

LiteLLM's open-source core is MIT-licensed. SOL-sus doesn't bundle it: it is a separate service that the
game reaches over HTTP.

## Safety rails (apply to every provider)

- Crew prompts never contain another player's role. The test in `scripts/server-brain-test.ts` checks this.
- A reply has to be JSON `{"line": …}`, keep the agent's stance, and name no colours beyond the speaker,
  the target, the caller and the dead. Otherwise the rule-based line is used.
- Words never change game state, so outcomes, VRF fairness and replays don't depend on the model.
- Each line's source (`llm` or `fallback`), model, prompt hash and latency are saved in the match record
  (`speechAi`, `speechLog`).
