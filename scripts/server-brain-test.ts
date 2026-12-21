import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Sim } from "../src/engine/sim";
import { SimpleAgent } from "../src/engine/agents";
import type { Colour } from "../src/engine/constants";
import { ServerBrain, agentView, acceptLine, speechPrompt, type AgentView } from "../src/server/agent-brain";

const map = JSON.parse(readFileSync(new URL("../public/data/map.json", import.meta.url), "utf8"));
const env = { LLM_PROVIDER: "openai", OPENAI_API_KEY: "test-key", LLM_MODEL: "test-model" };
const tickYield = () => new Promise<void>(r => setTimeout(r, 0));

/** A fake OpenAI-compatible provider that voices each stance and records what it was sent. */
function fakeProvider(seen: { system: string; user: string }[], fail?: "throw" | "garbage") {
  const send: typeof fetch = async (_url, init) => {
    if (fail === "throw") throw new Error("offline");
    const body = JSON.parse(String(init?.body)) as { messages: { role: string; content: string }[] };
    const system = body.messages.find(m => m.role === "system")?.content ?? "";
    const user = body.messages.find(m => m.role === "user")!.content;
    seen.push({ system, user });
    const view = JSON.parse(user.slice(user.indexOf("{"))) as AgentView;
    const line = fail === "garbage" ? "not json at all"
      : JSON.stringify({ line: view.stance.target ? `Honestly, ${view.stance.target} has me worried.` : `${view.persona.name} has nothing solid yet.` });
    return Response.json({ choices: [{ message: { content: line } }] });
  };
  return send;
}

async function play(seed: number, brain?: ServerBrain) {
  const s = new Sim(map, { seed, preGameTicks: 0 });
  let phase = "";
  while (s.phase !== "over") {
    brain?.tick(s);
    s.step();
    const next = `${s.phase}:${s.meetingPhase}`;
    if (next !== phase) { phase = next; await tickYield(); }
  }
  return s;
}

async function main() {
  // 1. Crew prompts carry no role information about anyone else.
  for (let seed = 0; seed < 6; seed++) {
    const s = new Sim(map, { seed, preGameTicks: 0 });
    s.startMeeting(s.aliveColours()[0]);
    const imposter = s.imposter!;
    for (const c of s.dialogueOrder) {
      const view = agentView(s, c);
      if (!view) continue;
      const prompt = speechPrompt(view);
      if (c === imposter) {
        assert.equal(view.role, "IMPOSTER");
        assert(prompt.includes("You are the imposter"));
        continue;
      }
      assert.equal(view.role, "CREW");
      assert(!prompt.includes("You are the imposter"), `${c}: crew prompt claims imposter role`);
      assert(!/IMPOSTER/.test(JSON.stringify(view)), `${c}: crew view leaks a role`);
      // The imposter's colour may appear only through this agent's own evidence or public facts.
      const legit = new Set<Colour>([view.you, ...view.meeting.alive, ...view.meeting.dead]);
      assert(legit.has(imposter) || !prompt.includes(imposter));
      const named = [view.stance.target, ...view.notes.suspects.map(x => x.colour)].filter(Boolean);
      const agent = s.agents.get(c) as SimpleAgent;
      for (const n of named) assert(n === view.stance.target || (agent.suspicion.get(n!) ?? 0) > 0.2, "suspects come from this agent's own notes");
    }
  }

  // 2. Reply validation keeps the stance and the roster honest.
  const base: AgentView = {
    you: "Red", role: "CREW", persona: { name: "Aster", description: "", voice: [] },
    stance: { act: "accuse", target: "Blue" }, draft: "I think Blue is sus.",
    meeting: { calledBy: "Green", bodyReported: true, alive: ["Red", "Blue", "Green", "Pink"], dead: ["White"] },
    notes: { lastRoom: "Cafeteria", suspects: [] },
  };
  assert.equal(acceptLine(base, '{"line":"Blue was near White. I am voting Blue."}'), "Blue was near White. I am voting Blue.");
  assert.equal(acceptLine(base, '```json\n{"line":"Blue, explain yourself."}\n```'), "Blue, explain yourself.");
  assert.equal(acceptLine(base, '{"line":"Pink looks shady too."}'), null, "names a colour outside the stance");
  assert.equal(acceptLine(base, '{"line":"Something feels off."}'), null, "an accusation must name its target");
  assert.equal(acceptLine({ ...base, stance: { act: "skipVote" } }, '{"line":"I\'m the imposter, skip."}'), null, "no confessions");
  assert.equal(acceptLine(base, "plain text"), null);
  assert.equal(acceptLine(base, `{"line":"${"x".repeat(240)}"}`), null);

  // 3. LLM speech changes words only: the match plays out identically.
  for (const seed of [1, 2, 5]) {
    const seen: { system: string; user: string }[] = [];
    const brain = new ServerBrain({ env, send: fakeProvider(seen) });
    const [plain, voiced] = [await play(seed), await play(seed, brain)];
    const outcome = (s: Sim) => JSON.stringify([s.winner, s.tick, s.fullLog.filter(e => e.kind !== "speak").map(e => e.text)]);
    assert.equal(outcome(voiced), outcome(plain), `seed ${seed}: speech must not change the outcome`);
    const meetings = voiced.fullLog.filter(e => e.kind === "meeting").length;
    if (meetings) {
      assert(seen.length > 0, `seed ${seed}: requests were made`);
      assert(voiced.fullLog.some(e => e.kind === "speak" && e.data?.ai === true), `seed ${seed}: some lines came from the LLM`);
      assert(brain.events.some(e => e.source === "llm" && e.model === "test-model" && e.promptHash.length === 16));
    }
    for (const { user } of seen) {
      const view = JSON.parse(user.slice(user.indexOf("{"))) as AgentView;
      if (view.role === "CREW") assert(!user.includes("You are the imposter"));
    }
    console.log(JSON.stringify({ seed, meetings, calls: brain.calls, llmLines: brain.events.filter(e => e.source === "llm").length, winner: voiced.winner }));
  }

  // 4. Failures fall back to the agent's own line and every meeting still has dialogue.
  for (const fail of ["throw", "garbage"] as const) {
    const brain = new ServerBrain({ env, send: fakeProvider([], fail) });
    const s = await play(2, brain);
    assert(!s.fullLog.some(e => e.data?.ai === true), `${fail}: no LLM lines`);
    assert(brain.events.length > 0 && brain.events.every(e => e.source === "fallback"));
    let waiting = false;
    for (const e of s.fullLog) { if (e.kind === "meeting") { assert(!waiting); waiting = true; } if (e.kind === "speak") waiting = false; }
    assert(!waiting, `${fail}: every meeting had dialogue`);
  }

  // 5. The per-match call budget holds.
  const capped = new ServerBrain({ env, send: fakeProvider([]), maxCalls: 3 });
  await play(1, capped);
  assert(capped.calls <= 3);
  if (capped.events.length > 3) assert(capped.events.some(e => e.reason === "budget"));

  // 6. No key, no brain.
  assert.equal(ServerBrain.enabled({ LLM_PROVIDER: "openai" }), false);
  assert.equal(ServerBrain.enabled({ LLM_PROVIDER: "anthropic", ANTHROPIC_API_KEY: "k" }), true);
  console.log("server-brain-test: ok");
}
void main().catch(e => { console.error(e); process.exit(1); });
