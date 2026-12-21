// Multi-human Sim checks (online mode): per-colour inputs, per-colour votes, task win threshold,
// disconnect hand-over to AI, snapshot round-trip into a mirror Sim.
import { readFileSync } from "node:fs";
import { SimpleAgent } from "../src/engine/agents";
import { Sim } from "../src/engine/sim";
const map = JSON.parse(readFileSync(new URL("../public/data/map.json", import.meta.url), "utf8"));
const fail = (m: string) => { console.error("FAIL:", m); process.exit(1); };

let s = new Sim(map, { seed: 7, strategicTasks: false, human: "Red", humans: ["Red", "Blue"], preGameTicks: 0, imposter: "Green" });
if (s.imposter !== "Green") fail("forced imposter");
if (!s.humans.has("Blue") || !s.humans.has("Red")) fail("humans set");

// per-colour input: Blue walks right, Red stands still
const bx = s.ent("Blue").x, rx = s.ent("Red").x;
s.inputs.set("Blue", { left: false, right: true, up: false, down: false, kill: false });
for (let i = 0; i < 60; i++) s.step();
if (s.ent("Blue").x <= bx) fail("Blue did not move");
if (Math.abs(s.ent("Red").x - rx) > 1) fail("Red moved without input");

// Without strategic bots, each human must finish their own five assignments.
if (s.taskGoal !== 10) fail("wrong target for two human crew");
for (const id of s.assignedTasks("Red")) s.taskCompleted(id, "Red");
if (s.phase === "over") fail("won after only one player's worth of tasks");
for (const id of s.assignedTasks("Blue")) s.taskCompleted(id, "Blue");
if (s.phase !== "over" || s.winner !== "CREW") fail("crew should win after all tasks");

// meeting: both humans vote independently
s = new Sim(map, { seed: 8, human: "Red", humans: ["Red", "Blue"], preGameTicks: 0, imposter: "Green" });
s.meetingCooldown = 0;
// Give the AI witnesses evidence so the test does not depend on random votes.
for (const [c, agent] of s.agents) if (c !== "Red" && c !== "Blue" && c !== "Green" && agent instanceof SimpleAgent) agent.witness("Green", "vent");
s.startMeeting("Red");
while (s.meetingPhase !== 2) s.step();
s.humanVote("Green", "Red");
s.humanVote("Green", "Blue");
s.humanVote("Blue", "Blue"); // second vote ignored
if (s.votes.get("Blue") !== "Green") fail("Blue's vote overwritten");
for (let i = 0; i < 2000 && s.phase === "meeting"; i++) s.step();
if (s.ejected !== "Green" && s.phase !== "over") fail("Green should be ejected: " + s.ejected + " " + s.phase);

// hand-over: removing a human makes the AI drive that colour
s = new Sim(map, { seed: 9, human: "Red", humans: ["Red", "Blue"], preGameTicks: 0 });
s.humans.delete("Blue");
const b0 = [s.ent("Blue").x, s.ent("Blue").y];
for (let i = 0; i < 300; i++) s.step();
if (s.ent("Blue").alive && s.ent("Blue").x === b0[0] && s.ent("Blue").y === b0[1]) fail("AI did not take over Blue");

// snapshot round trip
const host = new Sim(map, { seed: 10, human: "Red", humans: ["Red", "Blue"], preGameTicks: 0 });
for (let i = 0; i < 400; i++) host.step();
const mirror = new Sim(map, { seed: 99, human: "Blue", humans: ["Red", "Blue"], preGameTicks: 0 });
mirror.mirror = true;
mirror.applySnapshot(JSON.parse(JSON.stringify(host.snapshot())));
for (const c of host.allColours) {
  const a = host.ent(c), b = mirror.ent(c);
  if (Math.abs(a.x - b.x) > 1 || Math.abs(a.y - b.y) > 1 || a.alive !== b.alive) fail("mirror mismatch " + c);
  if (host.role(c) !== mirror.role(c)) fail("role mismatch " + c);
}
const t0 = mirror.tick;
mirror.step();
if (mirror.tick !== t0) fail("mirror must not step");

host.meetingCooldown = 0;
host.startMeeting("Red");
for (let i = 0; i < 400 && !host.spoken.size; i++) host.step();
mirror.applySnapshot({ ...host.snapshot(), imposter: null });
if (!mirror.spoken.size || mirror.spoken.size !== host.spoken.size) fail("waiting list disagrees with server");
if (mirror.humans.size !== 2 || mirror.taskGoal !== host.taskGoal) fail("redacted role affected crew goal");
if (mirror.allColours.some(c => mirror.role(c) === "IMPOSTER")) fail("participant mirror invented a role");
console.log("multi-human OK");
