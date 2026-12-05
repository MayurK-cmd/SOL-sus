// Server side of the OpenClaw LLM agents: same prompts and providers as game/openclaw_agent.py
// (OpenAI / Anthropic / Ollama), configured with the same env vars.
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { NextResponse } from "next/server";

export const runtime = "nodejs";

interface Body {
  kind: "dialogue" | "vote";
  agent: string;
  role: "CREW" | "IMPOSTER";
  personality: string;
  alive: string[];
  dead: string[];
  dialogue: { agent: string; text: string }[];
  votes: Record<string, string | null>;
  memory: string[];
}

const PROVIDER = () => (process.env.LLM_PROVIDER ?? "openai").toLowerCase();
const MODEL = () => process.env.LLM_MODEL ?? (PROVIDER() === "anthropic" ? "claude-haiku-4-5" : "gpt-4o-mini");

function configured() {
  const p = PROVIDER();
  if (p === "openai") return !!process.env.OPENAI_API_KEY;
  if (p === "anthropic") return !!process.env.ANTHROPIC_API_KEY;
  return p === "ollama";
}

async function personality(role: string, kind: string) {
  const dir = process.env.AGENT_PERSONALITY_DIR ?? join(process.cwd(), "data", "agent_personalities");
  try {
    return (await readFile(join(dir, `${role.toLowerCase()}_${kind}.md`), "utf8")).slice(0, 1800);
  } catch {
    return role === "IMPOSTER" ? "You are a deceptive imposter. Blend in and deflect blame." : "You are a careful crew member who wants to find the imposter.";
  }
}

const fmt = (d: Body["dialogue"]) => (d.length ? d.map((m) => `${m.agent}: ${m.text}`).join("\n") : "(nobody has spoken yet)");

function prompt(b: Body, desc: string) {
  const head = `You are ${b.agent}, a ${b.role} in Among Us.\n${desc}\n`;
  if (b.kind === "dialogue") {
    return `${head}\nMeeting called! Recent dialogue:\n${fmt(b.dialogue)}\n\nAlive: ${JSON.stringify(b.alive)}\nDead: ${JSON.stringify(b.dead)}\nYour memory: ${b.memory.slice(-3).join(", ")}\n\nWhat do you say? (Keep it under 100 characters, be natural)\n\nYour message:`;
  }
  return `${head}\nVoting time! Dialogue summary:\n${fmt(b.dialogue.slice(-5))}\n\nCurrent votes: ${JSON.stringify(b.votes)}\nAlive: ${JSON.stringify(b.alive)}\n\nWho do you vote for? Respond with:\n- VOTE <agent_name>\n- SKIP (vote to skip)\n\nYour vote:`;
}

async function callLlm(text: string): Promise<string> {
  const p = PROVIDER();
  if (p === "anthropic") {
    const r = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: { "content-type": "application/json", "x-api-key": process.env.ANTHROPIC_API_KEY!, "anthropic-version": "2023-06-01" },
      body: JSON.stringify({ model: MODEL(), max_tokens: 100, messages: [{ role: "user", content: text }] }),
    });
    if (!r.ok) throw new Error(`anthropic ${r.status}`);
    return ((await r.json()).content?.[0]?.text ?? "").trim();
  }
  if (p === "ollama") {
    const r = await fetch(process.env.OLLAMA_URL ?? "http://localhost:11434/api/generate", {
      method: "POST",
      body: JSON.stringify({ model: MODEL(), prompt: text, stream: false }),
    });
    if (!r.ok) throw new Error(`ollama ${r.status}`);
    return ((await r.json()).response ?? "").trim();
  }
  const r = await fetch("https://api.openai.com/v1/chat/completions", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${process.env.OPENAI_API_KEY}` },
    body: JSON.stringify({ model: MODEL(), max_tokens: 100, temperature: 0.7, messages: [{ role: "user", content: text }] }),
  });
  if (!r.ok) throw new Error(`openai ${r.status}`);
  return ((await r.json()).choices?.[0]?.message?.content ?? "").trim();
}

export async function POST(req: Request) {
  if (!configured()) return NextResponse.json({ error: "no LLM configured" }, { status: 503 });
  const b = (await req.json()) as Body;
  if (!b?.agent || !["dialogue", "vote"].includes(b.kind)) return NextResponse.json({ error: "bad request" }, { status: 400 });
  try {
    const out = await callLlm(prompt(b, await personality(b.role, b.personality)));
    if (b.kind === "dialogue") {
      return NextResponse.json({ text: out.replace(/^your message:\s*/i, "").replace(/^"|"$/g, "").slice(0, 200) });
    }
    // Match the answer against the live roster case-insensitively (the Python parser upper-cased
    // the reply and then compared it with "Blue", so LLM votes/kills never matched).
    if (/\bSKIP\b/i.test(out)) return NextResponse.json({ target: null });
    const hit = b.alive.find((n) => new RegExp(`\\b${n}\\b`, "i").test(out));
    return NextResponse.json({ target: hit ?? null });
  } catch (e) {
    return NextResponse.json({ error: String(e) }, { status: 502 });
  }
}
