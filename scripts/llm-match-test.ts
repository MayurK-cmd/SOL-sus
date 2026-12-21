import {readFileSync} from "node:fs";
import assert from "node:assert/strict";
import {Sim} from "../src/engine/sim";
import {LlmBrain, type LlmMode} from "../src/engine/llm";
import {SimpleAgent} from "../src/engine/agents";
const map=JSON.parse(readFileSync(new URL("../public/data/map.json",import.meta.url),"utf8"));
async function main(){
 for (const mode of ["lite", "full"] as const) {
  const s = new Sim(map, { seed: 0, imposter: "White", preGameTicks: 0 });
  const green = s.agents.get("Green");
  assert(green instanceof SimpleAgent);
  green.witnessKill("White", "Red");
  s.ent("Red").alive = false;
  s.startMeeting("Blue");
  const requested: string[] = [];
  const brain = new LlmBrain(mode, async (_url, init) => {
   const { intents } = JSON.parse(String(init?.body)) as { intents: { speaker: string }[] };
   requested.push(...intents.map(i => i.speaker));
   return Response.json({ lines: { Green: "I didn't see anything." } });
  });
  brain.tick(s);
  await new Promise<void>(resolve => setTimeout(resolve, 0));
  assert(requested.length && !requested.includes("Green"), mode + " keeps eyewitness reports local");
  for (let i = 0; i < 200 && !s.spoken.has("Green"); i++) s.step();
  assert.equal(s.dialogueMessages[0]?.text, "I saw White kill Red.");
 }
 // A response 1.7 seconds into an alert still has time to reach its speaker.
 for (const mode of ["lite", "full"] as const) {
  const s = new Sim(map, { seed: 2, preGameTicks: 0 });
  s.startMeeting("Red");
  let unblock!: () => void;
  const delayed = new Promise<void>(resolve => { unblock = resolve; });
  const brain = new LlmBrain(mode, async (_url,init) => {
   const { intents } = JSON.parse(String(init?.body)) as { intents: { speaker: string }[] };
   await delayed;
   return Response.json({ lines: Object.fromEntries(intents.map(i => [i.speaker,"The corridor was quiet."])) });
  });
  for (let i = 0; i < 102; i++) { brain.tick(s); s.step(); }
  unblock();
  await new Promise<void>(resolve => setTimeout(resolve, 0));
  for (let i = 0; i < 100; i++) { brain.tick(s); s.step(); }
  assert.equal(s.dialogueMessages[0]?.text, "The corridor was quiet.", mode + " accepted a delayed response before speech");
 }
 for(const mode of ["off","lite","full"] as LlmMode[]){
  let calls=0;const send: typeof fetch=async (_url,init)=>{calls++;const b=JSON.parse(String(init?.body));assert(!JSON.stringify(b).includes('"role"'));return Response.json({lines:Object.fromEntries(b.intents.map((i:{speaker:string;line:string})=>[i.speaker,i.line]))});};
  const s=new Sim(map,{seed:1,preGameTicks:0});const brain=new LlmBrain(mode,send);let phase="";
  while(s.phase!=="over") {brain.tick(s);s.step();const next=`${s.phase}:${s.meetingPhase}`;if(next!==phase){phase=next;await new Promise<void>(r=>setTimeout(r,0));}}
  assert(mode!=="off" || calls===0);if (mode === "lite") assert(calls<=8);assert(s.fullLog.some(e=>e.kind==="speak"));
  console.log(JSON.stringify({mode,calls,winner:s.winner,meetings:s.fullLog.filter(e=>e.kind==="meeting").length}));
 }
 for (const failure of ["reject", "timeout"] as const) {
  const send: typeof fetch = failure === "reject" ? async () => { throw new Error("offline"); } : (_url, init) => new Promise((_resolve, reject) => init?.signal?.addEventListener("abort", () => reject(new Error("timeout"))));
  const s = new Sim(map,{seed:2,preGameTicks:0}); const brain = new LlmBrain("lite",send); let prior = "";
  while (s.phase !== "over") { brain.tick(s); s.step(); const next = `${s.phase}:${s.meetingPhase}`; if (next !== prior) { prior = next; await new Promise<void>(r=>setTimeout(r,0)); } }
  let awaitingDialogue = false; let meetings = 0;
  for (const event of s.fullLog) {
    if (event.kind === "meeting") { assert(!awaitingDialogue, "previous meeting had no dialogue"); awaitingDialogue = true; meetings++; }
    if (event.kind === "speak") awaitingDialogue = false;
  }
  assert(meetings > 0 && !awaitingDialogue, `${failure}: every meeting should have dialogue`);
  console.log(JSON.stringify({ failure, finished:true, meetings }));
 }
}
void main();
