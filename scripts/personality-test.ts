import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Sim } from "../src/engine/sim";
import { SimpleAgent } from "../src/engine/agents";
import { LlmBrain } from "../src/engine/llm";
import { PERSONALITIES } from "../src/engine/personalities";
import { parseCast } from "./generate-personalities";
const map = JSON.parse(readFileSync(new URL("../public/data/map.json", import.meta.url), "utf8"));

function checkGeneratedCast() {
  const ids = PERSONALITIES.map(p => p.id);
  const cast = structuredClone(PERSONALITIES).reverse();
  const profile = cast[0];
  // Extra fields, including nested ones, must never reach the output files.
  Object.assign(profile, { privateData: true });
  Object.assign(profile.lines, { extra: ["ignored"] });
  Object.assign(profile.traits, { extra: 1 });
  assert.deepEqual(parseCast("```json\n" + JSON.stringify(cast) + "\n```", ids), PERSONALITIES);

  const invalid = (patch: object) => {
    const items = [{ ...profile, ...patch }, ...cast.slice(1)];
    assert.throws(() => parseCast(JSON.stringify(items), ids));
  };
  invalid({ id: "../outside" });
  invalid({ id: cast[1].id });
  invalid({ voice: ["hello", null, "bye"] });
  invalid({ traits: { ...profile.traits, aggression: 1.1 } });
  invalid({ lines: { ...profile.lines, defend: Array(6).fill("one line") } });
  invalid({ lines: { ...profile.lines, accuse: [...profile.lines.accuse, "x".repeat(241)] } });
  invalid({ name: "two\nlines" });
  assert.throws(() => parseCast(JSON.stringify(cast.slice(1)), ids));
  assert.throws(() => parseCast(null, ids));
}

async function run() {
  checkGeneratedCast();
  assert.equal(PERSONALITIES.length, 20);
  for (const p of PERSONALITIES) { assert.equal(Object.keys(p.traits).length, 8); assert(Object.values(p.traits).every(n=>n>=0&&n<=1)); assert(p.voice.length>=3&&p.voice.length<=5); assert(Object.values(p.lines).every(lines=>lines.length>=6)); }
  const cast = (seed:number) => [...new Sim(map,{seed,preGameTicks:0}).agents.values()].map(a => (a as SimpleAgent).personality.id);
  assert.deepEqual(cast(42),cast(42)); assert.equal(new Set(cast(42)).size,10);
  let requests = 0; const bodies: string[] = [];
  const send: typeof fetch = async (_url, init) => { requests++; bodies.push(String(init?.body)); return new Response("error",{status:500}); };
  const sim = new Sim(map,{seed:12,preGameTicks:0,strategicTasks:false});
  const off = new LlmBrain("off",send); sim.meetingCooldown=0; sim.startMeeting(sim.allColours[0]); sim.meetingPhase=1; off.tick(sim); assert.equal(requests,0);
  const lite = new LlmBrain("lite",send);
  for(let i=0;i<12;i++) { sim.phase="playing"; lite.tick(sim); sim.phase="meeting"; sim.meetingPhase=1; lite.tick(sim); await new Promise(resolve=>setTimeout(resolve,0)); }
  assert.equal(requests,8); assert.equal(lite.callCount,8);
  for(const raw of bodies) { const b=JSON.parse(raw); assert(!raw.toLowerCase().includes('"role"')); assert(b.intents.every((i:Record<string,unknown>)=>!('role' in i) && !('memory' in i) && !('suspicion' in i))); }
  // Failed rewrites never stop a meeting from producing local dialogue.
  for(let i=0;i<500 && sim.phase === "meeting";i++) sim.step();
  assert(sim.fullLog.some(e=>e.kind === "speak"));
  const slow: typeof fetch = (_url, init) => new Promise((_resolve, reject) => init?.signal?.addEventListener("abort", () => reject(new Error("timeout"))));
  const timed = new LlmBrain("lite", slow);
  const slowSim = new Sim(map,{seed:13,preGameTicks:0,strategicTasks:false}); slowSim.meetingCooldown=0; slowSim.startMeeting(slowSim.allColours[0]); slowSim.meetingPhase=1;
  timed.tick(slowSim);
  for (let i=0;i<500 && slowSim.phase === "meeting";i++) slowSim.step();
  assert(slowSim.fullLog.some(e => e.kind === "speak"), "timeout cannot block dialogue");
  await new Promise(resolve=>setTimeout(resolve,4100));
  console.log(`personality checks passed; mocked calls: off=0, lite=${requests}`);
}
void run();
