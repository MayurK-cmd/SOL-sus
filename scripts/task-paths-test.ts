import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { COLOURS, DT, PLAYER_SPEED, SPRITE_H, SPRITE_W } from "../src/engine/constants";
import { Sim, type MapData } from "../src/engine/sim";
import { StrategicAgents } from "../src/engine/strategy";
import {
  ADMIN_MAP, dealTasks, GAS_CAN_POS, GAS_CAN_RADIUS, LIGHTS_FIX, REACTOR_FIX, SECURITY_MONITOR, TASKS, TaskUI,
  type TaskCommand,
} from "../src/engine/tasks";

type Point = [number, number];
const map: MapData = JSON.parse(readFileSync(new URL("../public/data/map.json", import.meta.url), "utf8"));
const movement = { w: "up", a: "left", s: "down", d: "right" } as const;
type Leg = { key: keyof typeof movement; ticks: number; distance: number };
const step = PLAYER_SPEED * DT;

// The bot can stop exactly at a waypoint. A keyboard move rounds to the nearest
// whole tick, so plan with half a tick of clearance and walk on the real map.
const pad = Math.ceil(step / 2);
const navigator = new StrategicAgents(new Sim({
  ...map,
  walls: map.walls.map(([x, y, w, h]) => [x - pad, y - pad, w + 2 * pad, h + 2 * pad]),
}, { seed: 1 }));

/** Consecutive key holds for a walk between two top-left sprite positions. */
export function taskPath(origin: Point, target: Point): Leg[] {
  const route = navigator["route"](origin, target, 24);
  assert(route.length, `No route from ${origin} to ${target}`);
  const plan: Leg[] = [];
  function move(key: Leg["key"], ticks: number) {
    if (!ticks) return;
    const last = plan.at(-1);
    if (last?.key === key) {
      last.ticks += ticks;
      last.distance = last.ticks * step;
    } else plan.push({ key, ticks, distance: ticks * step });
  }
  let [x, y] = origin;
  for (const [tx, ty] of route) {
    const dx = Math.round((tx - x) / step), dy = Math.round((ty - y) / step);
    move(dx > 0 ? "d" : "a", Math.abs(dx));
    move(dy > 0 ? "s" : "w", Math.abs(dy));
    x += dx * step;
    y += dy * step;
  }
  return plan;
}

function checkTaskPaths() {
  const targets = [...TASKS, { id: "gas" as const, pos: GAS_CAN_POS, radius: GAS_CAN_RADIUS }];
  const panels = [
    { id: "admin", ...ADMIN_MAP }, { id: "security", ...SECURITY_MONITOR },
    { id: "lights", ...LIGHTS_FIX }, { id: "reactor repair", ...REACTOR_FIX },
  ];
  const origins = [...map.playerSpawns, ...map.botSpawns];
  const [bx, by, bw, bh] = map.emergencyButton;
  assert.equal(new Set(TASKS.map(t => t.id)).size, TASKS.length, "unique task IDs");
  for (const target of targets) {
    const { id, pos: [x, y], radius } = target;
    const blocked = map.walls.some(([wx, wy, w, h]) =>
      x < wx + w && x + SPRITE_W > wx && y < wy + h && y + SPRITE_H > wy);
    assert(!blocked, `${id} marker must be walkable`);
    const dx = Math.max(0, bx - SPRITE_W - x, x - bx - bw);
    const dy = Math.max(0, by - SPRITE_H - y, y - by - bh);
    assert(Math.hypot(dx, dy) > radius, `${id} overlaps the emergency button`);
    for (const other of [...targets, ...panels]) {
      if (target === other) continue;
      assert(Math.hypot(other.pos[0] - x, other.pos[1] - y) > radius + other.radius,
        `${id} overlaps ${other.id}`);
    }

    // Online colours can start at any bot spawn. Give every other seat idle
    // human input so AI meetings, kills and wins cannot interrupt the walk.
    const seed = Array.from({ length: 100 }, (_, i) => i)
      .find(i => dealTasks(i, "Red").includes(id === "gas" ? "fuel" : id));
    assert(seed !== undefined, `${id} was never assigned`);
    const starts = id === "fuel" ? [...origins, GAS_CAN_POS] : origins;
    for (const origin of starts) {
      const sim: Sim = new Sim(map, { seed, humans: [...COLOURS], human: "Red", imposter: "Blue", preGameTicks: 0 });
      const player = sim.ent("Red");
      [player.x, player.y] = origin;
      for (const { key, ticks } of taskPath(origin, target.pos)) {
        sim.input[movement[key]] = true;
        for (let i = 0; i < ticks; i++) sim.step();
        sim.input[movement[key]] = false;
      }
      assert(Math.hypot(player.x - x, player.y - y) <= radius, `${id} unreachable from ${origin}`);
      const ui: TaskUI = new TaskUI(sim.assignedTasks("Red"), { sfx() {}, submit() {}, changed() {} });
      if (id === "fuel") ui.restore([], true);
      ui.update(sim);
      assert.equal(ui.nearby, id, `wrong prompt at ${id}`);
      ui.use(sim);
      assert.equal(id === "gas" ? ui.pending : ui.active, id, `unable to use ${id}`);
    }
  }
  console.log(`Task paths OK: ${TASKS.length} stations and fuel pickup from all ${origins.length} spawns`);
}

function checkInterruptions() {
  const sim = new Sim(map, { seed: 1, human: "Red", imposter: "Blue", preGameTicks: 0 });
  const sent: TaskCommand[] = [];
  const ui = new TaskUI(sim.assignedTasks("Red"), { sfx() {}, submit(id) { sent.push(id); }, changed() {} });
  const id = ui.assigned.find(t => t !== "fuel")!;
  const player = sim.ent("Red");
  [player.x, player.y] = ui.stop(id).pos;
  ui.update(sim, true);
  ui.use(sim);
  assert(!ui.open, "a map overlay cannot start a task");
  ui.update(sim);
  ui.use(sim);
  assert.equal(ui.active, id);
  sim.meetingCooldown = 0;
  sim.startMeeting("Green");
  assert.equal(sim.phase, "meeting");
  ui.update(sim);
  ui.finish(id);
  assert(!ui.open && !ui.visible && !sent.length, "a meeting cancels the puzzle without submitting it");

  sim.phase = "playing";
  ui.update(sim);
  ui.use(sim);
  ui.finish(id);
  ui.finish(id);
  ui.update(sim);
  ui.use(sim);
  assert.deepEqual(sent, [id]);
  assert(!ui.done.size && !ui.open, "waiting for confirmation cannot grant credit or reopen the task");
  ui.restore([], false);
  ui.update(sim);
  ui.use(sim);
  assert.equal(ui.active, id, "rejected submissions can be retried");
  ui.finish(id);
  ui.confirm(id, [id], false);
  ui.update(sim);
  assert(ui.done.has(id) && !ui.nearby, "a confirmed task no longer has a prompt");

  const next = ui.assigned.find(t => t !== id && t !== "fuel")!;
  [player.x, player.y] = ui.stop(next).pos;
  ui.update(sim);
  ui.use(sim);
  assert.equal(ui.active, next);
  const imp = sim.ent("Blue");
  imp.x = player.x;
  imp.y = player.y;
  sim.killCooldown = 0;
  assert(sim.tryKill("Blue", "Red"));
  ui.update(sim);
  ui.finish(next);
  assert(!ui.open && ui.ghost && ui.done.size === 1, "death interrupts the panel and retains earlier credit");
  assert.deepEqual(sent, [id, id]);
  const ghost = sim.ghosts.get("Red")!;
  for (const monitor of [ADMIN_MAP, SECURITY_MONITOR]) {
    [ghost.x, ghost.y] = monitor.pos;
    ui.update(sim);
    ui.use(sim);
    assert(!ui.open && !ui.nearby, "a ghost cannot use living player monitors");
  }
  [ghost.x, ghost.y] = ui.stop(next).pos;
  ui.update(sim);
  ui.use(sim);
  assert.equal(ui.active, next, "ghost can restart a task");
  ui.finish(next);
  assert.deepEqual(sent, [id, id, next]);
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  checkTaskPaths();
  checkInterruptions();
}
