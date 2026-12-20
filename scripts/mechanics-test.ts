// Mechanics and physics checks that do not need a browser.
//
//   npx tsx scripts/mechanics-test.ts
//
// Every assertion here is about a rule the game is supposed to obey: sprites never end a tick
// inside geometry, kills respect range/cooldown/phase, vents hold the imposter in place, the
// emergency button and sabotages honour their cooldowns, tasks only count for crew, and a match
// always terminates. It runs the real Sim, not a mock.
import { readFileSync } from "node:fs";
import { toChainEvents } from "../src/chain/replay";
import { playerEvent } from "../src/engine/public-events";
import { Sim } from "../src/engine/sim";
import { COLOURS, KILL_COOLDOWN, KILL_RANGE, MAX_GAME_TICKS, SPRITE_H, SPRITE_W } from "../src/engine/constants";
import { TASKS, REACTOR_FIX } from "../src/engine/tasks";
import type { MapData } from "../src/engine/sim";

const map: MapData = JSON.parse(readFileSync(new URL("../public/data/map.json", import.meta.url), "utf8"));
let checks = 0;
let failures = 0;
const ok = (cond: boolean, label: string, detail = "") => {
  checks++;
  if (!cond) {
    failures++;
    console.error(`FAIL ${label}${detail ? ` — ${detail}` : ""}`);
  }
};
const overlapsWall = (x: number, y: number) =>
  map.walls.some((w) => x < w[0] + w[2] && x + SPRITE_W > w[0] && y < w[1] + w[3] && y + SPRITE_H > w[1]);

// ---- 1. no sprite ever ends a tick inside a wall or outside the map -------------------------
for (let seed = 1; seed <= 20; seed++) {
  const s = new Sim(map, { seed, preGameTicks: 0 });
  for (let i = 0; i < 4000 && s.phase !== "over"; i++) {
    s.step();
    for (const e of s.entities.values()) {
      if (!e.alive) continue;
      ok(!overlapsWall(e.x, e.y), `seed ${seed} tick ${s.tick}: ${e.colour} inside a wall`, `${e.x.toFixed(1)},${e.y.toFixed(1)}`);
      ok(e.x >= 0 && e.y >= 0 && e.x <= map.pixelWidth - SPRITE_W + 1e-6 && e.y <= map.pixelHeight - SPRITE_H + 1e-6,
        `seed ${seed}: ${e.colour} outside the map`, `${e.x.toFixed(1)},${e.y.toFixed(1)}`);
      if (failures > 5) break;
    }
    if (failures > 5) break;
  }
  if (failures > 5) break;
}

// ---- 2. walking into a wall stops exactly at its face ---------------------------------------
{
  // find a wall with open space to its left
  const wall = map.walls.find((w) => w[2] > 80 && w[3] > 80 && w[0] > 300);
  ok(!!wall, "map has a usable wall");
  if (wall) {
    const s = new Sim(map, { seed: 3, human: "Red", preGameTicks: 0 });
    const e = s.ent("Red");
    e.x = wall[0] - SPRITE_W - 60;
    e.y = wall[1] + 10;
    ok(!overlapsWall(e.x, e.y), "start position is clear");
    s.input.right = true;
    for (let i = 0; i < 60; i++) s.step();
    ok(!overlapsWall(e.x, e.y), "sprite did not enter the wall");
    const atFace = map.walls.some((w) => Math.abs(e.x + SPRITE_W - w[0]) < 0.5);
    ok(atFace, "sprite stopped flush against a wall face", `x=${e.x}`);
    // blocked on x, still free on y: movement on the other axis keeps working
    const y0 = e.y;
    s.input.right = false;
    s.input.down = true;
    for (let i = 0; i < 10; i++) s.step();
    ok(Math.abs(e.y - y0) > 1 || overlapsWall(e.x, e.y + 1), "blocked axis does not block the other axis", `dy=${(e.y - y0).toFixed(1)}`);
  }
}

// ---- 3. kills: range, cooldown, phase, vents ------------------------------------------------
{
  const s = new Sim(map, { seed: 5, human: "Red", preGameTicks: 0, imposter: "Green" });
  const imp = s.ent("Green");
  const victim = s.ent("Blue");
  // An unobstructed ship corridor, independent of the random spawn.
  victim.x = 3046;
  victim.y = 651;
  s.killCooldown = 0;
  imp.x = victim.x;
  imp.y = victim.y + KILL_RANGE + 40;
  ok(!s.tryKill("Green", "Blue"), "kill out of range is refused");
  imp.x = victim.x;
  imp.y = victim.y + KILL_RANGE - 10;
  ok(s.tryKill("Green", "Blue"), "kill in range works");
  ok(!s.ent("Blue").alive, "victim is dead");
  ok(s.killCooldown === KILL_COOLDOWN, "kill starts the cooldown", String(s.killCooldown));
  ok(!s.tryKill("Green", "Yellow"), "kill during cooldown is refused");
  ok(!s.tryKill("Red", "Yellow"), "crew cannot kill");
  s.killCooldown = 0;
  ok(!s.tryKill("Green", "Green"), "imposter cannot kill itself");
  s.meetingCooldown = 0;
  s.startMeeting("Red");
  ok(s.phase === "meeting", "kill test reached a meeting");
  s.killCooldown = 0;
  ok(!s.tryKill("Green", "Yellow"), "no kills during a meeting");
}

// ---- 4. vents: the imposter is held in place, cannot kill, and can jump ----------------------
{
  const s = new Sim(map, { seed: 2, human: "Red", preGameTicks: 0, imposter: "Red" });
  const vent = map.vents[0];
  const e = s.ent("Red");
  e.x = vent[0];
  e.y = vent[1];
  ok(s.toggleVent("Red"), "imposter can enter a vent");
  const before = [e.x, e.y];
  s.input.right = true;
  for (let i = 0; i < 40; i++) s.step();
  s.input.right = false;
  ok(e.x === before[0] && e.y === before[1], "hidden imposter does not move", `${e.x},${e.y} vs ${before}`);
  s.killCooldown = 0;
  ok(!s.tryKill("Red", "Blue"), "hidden imposter cannot kill");
  const pos = [e.x, e.y];
  ok(s.ventTeleport("Red"), "vent teleport works while hidden");
  ok(e.x !== pos[0] || e.y !== pos[1], "teleport changed position");
  ok(!overlapsWall(e.x, e.y), "teleport destination is not inside a wall");
  ok(toChainEvents(s).some(e => e.type === "VENT"), "vent events survive replay export");
  ok(!s.fullLog.some(e => e.kind === "vent" && playerEvent(e, "Blue")), "vent events are private in play");
}

// ---- 5. emergency button -------------------------------------------------------------------
{
  const s = new Sim(map, { seed: 4, human: "Red", preGameTicks: 0, imposter: "Green" });
  const b = map.emergencyButton;
  const e = s.ent("Red");
  e.x = b[0];
  e.y = b[1];
  s.meetingCooldown = 0;
  ok(s.pressEmergencyButton("Red") === "ok", "emergency button starts a meeting");
  ok(s.phase === "meeting", "meeting phase entered");
}

// ---- 6. tasks: crew tasks count, imposter tasks are fake -----------------------------------
{
  const crew = new Sim(map, { seed: 6, human: "Red", preGameTicks: 0, imposter: "Green" });
  crew.taskCompleted("stabilize");
  ok(crew.tasksDone === 1, "crew task counts", String(crew.tasksDone));
  for (const task of TASKS) crew.taskCompleted(task.id);
  ok(crew.tasksDone === 8 && crew.taskGoal === 27 && crew.phase === "playing", "personal completion counts once toward the team goal");
  for (const c of ["Purple", "Blue", "Orange"] as const) for (const task of TASKS) crew.taskCompleted(task.id, c);
  ok(crew.tasksDone === 27 && crew.phase === "over" && crew.winner === "CREW", "crew wins at the shared task target");

  const imp = new Sim(map, { seed: 6, human: "Red", preGameTicks: 0, imposter: "Red" });
  imp.taskCompleted("stabilize");
  ok(imp.tasksDone === 0, "imposter task does not count", String(imp.tasksDone));
  ok(imp.phase !== "over", "imposter tasks cannot win the game");
}

// ---- 7. reactor meltdown ends the match for the imposter ------------------------------------
{
  // Ten idle humans guarantee no strategic repair or automatic rescue.
  const s = new Sim(map, { seed: 11, humans: [...COLOURS], preGameTicks: 0, imposter: "Green" });
  s.sabotageCd = 0;
  ok(s.toggleReactor("Green") === "sabotage", "imposter can start a meltdown");
  ok(s.reactorCritical, "reactor is critical");
  for (let i = 0; i < 1199; i++) s.step();
  ok(s.reactorTimer === 1 && s.phase === "playing", "meltdown lasts a full 20 seconds");
  s.step();
  ok(s.phase === "over" && s.winner === "IMPOSTER", "meltdown wins for the imposter", `${s.phase}/${s.winner}`);
  const replay = toChainEvents(s);
  ok(replay.some(e => e.type === "SABOTAGE" && e.agent_id === "Green") &&
     replay.some(e => e.type === "POSITIONS") && replay.at(-1)?.data.reason === s.fullLog.at(-1)?.text,
     "replay exports sabotage, positions and the reason for the win");

  const rescued = new Sim(map, { seed: 11, human: "Red", preGameTicks: 0, imposter: "Green" });
  rescued.sabotageCd = 0;
  rescued.toggleReactor("Green");
  const bot = rescued.ent("Blue");
  [bot.x, bot.y] = REACTOR_FIX.pos;
  rescued.step();
  ok(!rescued.reactorCritical && rescued.fullLog.some(e => e.kind === "fixed" && e.data?.agent === "Blue"), "strategic bot at the reactor repairs it");
  ok(toChainEvents(rescued).some(e => e.type === "REPAIR" && e.agent_id === "Blue"), "replay includes the repair");
}

// ---- 8. determinism and termination ---------------------------------------------------------
{
  const a = new Sim(map, { seed: 42, preGameTicks: 0 });
  const b = new Sim(map, { seed: 42, preGameTicks: 0 });
  let n = 0;
  while (a.phase !== "over" && n++ < MAX_GAME_TICKS + 100) a.step();
  n = 0;
  while (b.phase !== "over" && n++ < MAX_GAME_TICKS + 100) b.step();
  ok(a.phase === "over", "a match always ends");
  ok(a.tick <= MAX_GAME_TICKS, "match ends within the tick limit", String(a.tick));
  ok(a.winner === b.winner && a.tick === b.tick && a.fullLog.length === b.fullLog.length, "same seed replays identically");
}

// A winning kill takes precedence over automatic reporting. The victim would
// otherwise still be in this tick's turn order and could continue moving.
{
  const s = new Sim(map, { seed: 4, human: "Red", humans: [...COLOURS], imposter: "Red", preGameTicks: 0 });
  for (const c of s.allColours) {
    const e = s.ent(c);
    e.alive = ["Red", "Blue", "Green"].includes(c);
    [e.x, e.y] = map.playerSpawns[0];
  }
  s.ent("Blue").x += 20;
  s.ent("Green").x += 40;
  s.killCooldown = s.meetingCooldown = 0;
  s.input.kill = true;
  s.step();
  ok(s.winner === "IMPOSTER" && s.phase === "over" && !s.ent("Blue").alive, "1v1 wins before the survivor can report");
  s.startMeeting("Green");
  s.taskCompleted("wires", "Green");
  ok(s.phase === "over" && s.fullLog.filter(e => e.kind === "win").length === 1 && s.tasksDone === 0,
    "terminal result cannot be reopened");
}

{
  const s = new Sim(map, { seed: 3, human: "Red", humans: [...COLOURS], imposter: "Red", preGameTicks: 0 });
  Object.assign(s.ent("Red"), { x: 3792, y: 2718 });
  Object.assign(s.ent("Green"), { x: 3890, y: 2718 });
  s.killCooldown = 0;
  ok(!s.tryKill("Red", "Green"), "a solid obstacle blocks short-range kills");
  s.ent("Green").x = 3780;
  s.inputs.set("Green", { left: true, right: false, up: false, down: false, kill: false });
  s.input.kill = true;
  for (let i = 0; i < 70; i++) s.step();
  ok(!s.ent("Green").alive && s.ent("Green").x === s.deadBodies[0]?.x, "killed actor never walks away from the report location");
  s.taskCompleted("wifi", "Green");
  ok(s.tasksDone === 0, "dying inside a task cancels credit");
}

{
  // On the tick of a nearby kill, the last active bot completes the final task.
  const s = new Sim(map, { seed: 3, human: "Red", humans: COLOURS.filter(c => c !== "Blue"), imposter: "Red", preGameTicks: 0 });
  for (const c of ["Red", "Green", "Blue"] as const) {
    Object.assign(s.ent(c), { x: c === "Blue" ? 3700 : c === "Green" ? 3740 : 3745, y: 1554 });
  }
  s.tasksDone = 26;
  s.tick = 60; // start outside the bot's social movement window
  for (let i = 0; i < 899; i++) s.step();
  s.input.kill = true;
  s.step();
  ok(s.fullLog.slice(-3).map(e => e.kind).join(",") === "kill,task,win" && s.phase === "over" && s.winner === "CREW",
    "report detection cannot reopen a final task win", JSON.stringify(s.fullLog.slice(-4)));
}

{
  const s = new Sim(map, { seed: 2, preGameTicks: 0, human: "Red", humans: ["Red", "Green"] });
  s.meetingCooldown = 0;
  s.startMeeting("Red");
  while (s.phase === "meeting" && s.meetingPhase !== 2 && s.tick < 1000) s.step();
  ok(s.dialogueMessages.length === 8 && s.dialogueMessages.every(m => !s.humans.has(m.colour)), "only bots can generate dialogue");
  const guest = new Sim(map);
  guest.applySnapshot(s.snapshot());
  ok(guest.spoken.size === 8 && guest.dialogueMessages.every(m => guest.spoken.has(m.colour)),
    "guest knows every bot that has spoken");
  const spoken = s.fullLog.filter(e => e.kind === "speak");
  ok(spoken.every((e, i) => !i || e.tick - spoken[i - 1].tick >= 60), "at least one second between speakers");
  s.humanVote(null, "Red");
  s.humanVote(null, "Green");
  for (let i = 0; i < 120; i++) s.step();
  ok(s.phase === "meeting" && s.meetingPhase === 2, "vote results stay visible after all votes arrive");
}

{
  const s = new Sim(map, { seed: 1, imposter: "Red", preGameTicks: 0 });
  s.ent("Purple").alive = false;
  ok(s.taskGoal === 18 && s.botTaskLimit * 8 >= 18, "survivors can finish a dead crewmate's assignment");
  for (const c of s.allColours) s.ent(c).alive = ["Red", "Green", "Blue"].includes(c);
  ok(s.taskGoal === 16, "two surviving crew can finish at most sixteen unique tasks");
}

if (failures) {
  console.error(`\n${failures} of ${checks} checks failed`);
  process.exit(1);
}
console.log(`mechanics OK — ${checks} checks passed`);
