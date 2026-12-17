import { SPRITE_H, SPRITE_W, type Colour, type Direction } from "./constants";
import { LIGHTS_FIX, REACTOR_FIX, TASKS, type TaskId } from "./tasks";
import { SimpleAgent, type Action } from "./agents";
import type { Sim } from "./sim";

/** A persistent objective. The model can suggest a task, but cannot bypass game rules. */
export type Goal = { kind: "task"; task: TaskId } | { kind: "repair"; system: "lights" | "reactor" };
export const AI_TASK_QUOTA = 2;
const CELL = 48;
type Point = [number, number];
type State = { goal: Goal | null; route: Point[]; destination: string; lastPos: Point | null; stuck: number; work: number; done: Set<TaskId>; retryAt: number };

export class StrategicAgents {
  private states = new Map<Colour, State>();
  private walkable: Uint8Array;
  private width: number;
  private height: number;
  constructor(private sim: Sim) {
    this.width = Math.floor((sim.map.pixelWidth - SPRITE_W) / CELL) + 1;
    this.height = Math.floor((sim.map.pixelHeight - SPRITE_H) / CELL) + 1;
    this.walkable = new Uint8Array(this.width * this.height);
    for (let y = 0; y < this.height; y++) for (let x = 0; x < this.width; x++) {
      const px = x * CELL, py = y * CELL;
      this.walkable[y * this.width + x] = sim.map.walls.some(([wx, wy, w, h]) => px < wx + w && px + SPRITE_W > wx && py < wy + h && py + SPRITE_H > wy) ? 0 : 1;
    }
  }
  private state(c: Colour): State {
    let state = this.states.get(c);
    if (!state) { state = { goal: null, route: [], destination: "", lastPos: null, stuck: 0, work: 0, done: new Set(), retryAt: 0 }; this.states.set(c, state); }
    return state;
  }
  remaining(c: Colour) { const state = this.state(c); return TASKS.filter((t) => !state.done.has(t.id)).map((t) => t.id); }
  suggestTask(c: Colour, id: string) {
    const state = this.state(c);
    if (this.sim.role(c) !== "CREW" || !TASKS.some((t) => t.id === id) || state.done.has(id as TaskId)) return;
    // Finish a task already in progress before accepting a new objective.
    if (!state.goal || state.goal.kind === "task" && state.work === 0) { state.goal = { kind: "task", task: id as TaskId }; state.destination = ""; }
  }
  private nearestCell(pos: Point): number {
    let best = -1, distance = Infinity;
    for (let i = 0; i < this.walkable.length; i++) if (this.walkable[i]) {
      const d = Math.hypot((i % this.width) * CELL - pos[0], Math.floor(i / this.width) * CELL - pos[1]);
      if (d < distance) { best = i; distance = d; }
    }
    return best;
  }
  private route(start: Point, target: Point, radius: number): Point[] {
    const first = this.nearestCell(start);
    if (first < 0) return [];
    const prev = new Int32Array(this.walkable.length).fill(-1), queue = new Int32Array(this.walkable.length);
    let head = 0, tail = 0, best = first, bestDistance = Infinity;
    queue[tail++] = first; prev[first] = first;
    while (head < tail) {
      const i = queue[head++], x = i % this.width, y = Math.floor(i / this.width);
      const d = Math.hypot(x * CELL - target[0], y * CELL - target[1]);
      if (d < bestDistance) { best = i; bestDistance = d; }
      if (d <= Math.max(10, radius - 8)) break;
      for (const [nx, ny] of [[x + 1,y], [x - 1,y], [x,y + 1], [x,y - 1]]) {
        if (nx < 0 || ny < 0 || nx >= this.width || ny >= this.height) continue;
        const n = ny * this.width + nx;
        if (this.walkable[n] && prev[n] < 0) { prev[n] = i; queue[tail++] = n; }
      }
    }
    // Never pretend an unreachable task was reached.
    if (bestDistance > radius) return [];
    const path: Point[] = [];
    for (let i = best; i !== first; i = prev[i]) path.push([(i % this.width) * CELL, Math.floor(i / this.width) * CELL]);
    path.reverse();
    path.unshift([(first % this.width) * CELL, Math.floor(first / this.width) * CELL]);
    return path;
  }
  decideImposter(c: Colour): Action | null {
    const s = this.sim, e = s.ent(c), state = this.state(c);
    if (s.role(c) !== "IMPOSTER" || !e.alive || s.phase !== "playing") return null;
    if (s.hidden.has(c)) {
      if (s.tick % 90 === 0) s.ventTeleport(c);
      if (s.tick % 90 === 45) s.toggleVent(c);
      return { type: "NONE" };
    }
    // Only pursue players visible nearby. Avoid a kill when others could witness it.
    const controller = s.agents.get(c);
    const traits = controller instanceof SimpleAgent ? controller.personality.traits : null;
    const visible = s.aliveColours().filter((other) => other !== c && !s.hidden.has(other) && Math.hypot(s.ent(other).x-e.x, s.ent(other).y-e.y) < 450);
    const nearby = s.observation(c).nearby_agents;
    if (s.freeplay && traits && traits.deceptionSkill > 0.6 && s.killCooldown > 0 && s.tick % 120 === 0 && visible.length === 0 && s.toggleVent(c)) return { type: "NONE" };
    if (s.observation(c).can_kill && nearby.length === 1 && (visible.length === 1 || (traits?.aggression ?? 0) > 0.8)) return { type: "KILL", data: nearby[0] };
    if (s.freeplay && s.sabotageCd <= 0 && !s.night && !s.reactorCritical && visible.length === 0 && s.tick % (traits && traits.aggression > 0.6 ? 900 : 1800) === 0) s.toggleLights(c);
    if (visible.length !== 1 || s.killCooldown > 180) return null;
    const victim = s.ent(visible[0]);
    const key = `pursue:${visible[0]}:${Math.floor(victim.x / 144)}:${Math.floor(victim.y / 144)}`;
    if (state.destination !== key || s.tick % 180 === 0) {
      state.route = this.route([e.x,e.y], [victim.x,victim.y], 100);
      state.destination = key;
    }
    while (state.route.length && Math.hypot(e.x-state.route[0][0], e.y-state.route[0][1]) < 8) state.route.shift();
    const next = state.route[0];
    if (!next) return null;
    const dx = next[0]-e.x, dy = next[1]-e.y;
    return { type: "MOVE", data: Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? "RIGHT" : "LEFT") : (dy > 0 ? "DOWN" : "UP") };
  }
  decide(c: Colour): Action | null {
    const s = this.sim, e = s.ent(c), state = this.state(c);
    if (s.role(c) !== "CREW" || !e.alive || s.phase !== "playing") return null;
    const controller = s.agents.get(c);
    const traits = controller instanceof SimpleAgent ? controller.personality.traits : null;
    const urgent: Goal | null = s.reactorCritical ? { kind: "repair", system: "reactor" } : s.night ? { kind: "repair", system: "lights" } : null;
    if (urgent && (traits?.bravery ?? 1) > 0.2 && (state.goal?.kind !== "repair" || state.goal.system !== urgent.system)) { state.goal = urgent; state.destination = ""; state.work = 0; }
    if (!urgent && state.goal?.kind === "repair") { state.goal = null; state.destination = ""; }
    if (state.done.size >= AI_TASK_QUOTA + (s.freeplay ? 2 : 0) && !urgent) return null;
    if (!urgent && traits && traits.sociability > 0.6 && s.tick % 600 < 40 && state.work === 0) {
      const companion = s.aliveColours().filter(other => other !== c && !s.hidden.has(other) && (controller instanceof SimpleAgent ? (controller.suspicion.get(other) ?? 0) <= 0 : true)).map(other => s.ent(other)).find(other => { const d = Math.hypot(e.x-other.x,e.y-other.y); return d > 100 && d < 350; });
      if (companion) { const dx=companion.x-e.x, dy=companion.y-e.y; return { type:"MOVE", data:Math.abs(dx)>Math.abs(dy) ? (dx>0 ? "RIGHT" : "LEFT") : (dy>0 ? "DOWN" : "UP") }; }
    }
    if (!state.goal && s.tick >= state.retryAt) {
      const remaining = TASKS.filter((t) => !state.done.has(t.id));
      if (traits && traits.taskFocus < 0.3 && s.tick % 600 < 30) return null;
      remaining.sort((a,b) => Math.hypot(e.x-a.pos[0],e.y-a.pos[1]) - Math.hypot(e.x-b.pos[0],e.y-b.pos[1]));
      if (remaining[0]) state.goal = { kind: "task", task: remaining[0].id };
    }
    if (!state.goal) return null;
    const def = state.goal.kind === "task" ? TASKS.find((t) => t.id === (state.goal as {task: TaskId}).task)! : state.goal.system === "reactor" ? REACTOR_FIX : LIGHTS_FIX;
    if (Math.hypot(e.x - def.pos[0], e.y - def.pos[1]) <= def.radius) {
      state.route = []; state.work++;
      if (state.goal.kind === "repair") {
        if (state.goal.system === "reactor") s.toggleReactor(c); else s.toggleLights(c);
        state.goal = null; state.destination = "";
      } else if (state.work >= (s.freeplay ? 900 : 180)) {
        state.done.add(state.goal.task); s.taskCompleted(state.goal.task, c); state.goal = null; state.destination = ""; state.work = 0;
      }
      return { type: "NONE" };
    }
    state.work = 0;
    const key = JSON.stringify(state.goal);
    if (state.lastPos && Math.hypot(e.x-state.lastPos[0], e.y-state.lastPos[1]) < 1) state.stuck++; else state.stuck = 0;
    state.lastPos = [e.x,e.y];
    if (state.destination !== key || state.stuck > 30) {
      state.route = this.route([e.x,e.y], def.pos, def.radius); state.destination = key; state.stuck = 0;
      if (!state.route.length) { state.goal = null; state.destination = ""; state.retryAt = s.tick + 600; return null; }
    }
    while (state.route.length && Math.hypot(e.x-state.route[0][0], e.y-state.route[0][1]) < 8) state.route.shift();
    const next = state.route[0];
    if (!next) { state.destination = ""; return null; }
    const dx = next[0]-e.x, dy = next[1]-e.y;
    const dir: Direction = Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? "RIGHT" : "LEFT") : (dy > 0 ? "DOWN" : "UP");
    return { type: "MOVE", data: dir };
  }
}
