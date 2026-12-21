import { COLOURS, type Colour } from "./constants";
import { mulberry32, shuffle } from "./rng";
import type { SoundName } from "./assets";
import type { Sim } from "./sim";

export type TaskId = "stabilize" | "garbage" | "wifi" | "wires" | "divert" | "align" | "fuel" | "asteroids"
  | "calibrate" | "samples" | "filter" | "shields" | "signal" | "cargo" | "sequence";

interface Station {
  pos: [number, number];
  radius: number;
}

export interface TaskDef extends Station {
  id: TaskId;
  title: string;
  room: string;
}

// Each point is a walkable player position, using the same top-left coordinates as movement.
export const TASKS: TaskDef[] = [
  { id: "stabilize", title: "Stabilize steering", room: "Navigation", pos: [5400, 1368], radius: 110 },
  { id: "garbage", title: "Empty garbage", room: "Cafeteria", pos: [3840, 408], radius: 110 },
  { id: "wifi", title: "Reboot Wi-Fi", room: "Admin", pos: [3696, 1608], radius: 110 },
  { id: "wires", title: "Connect wires", room: "Storage", pos: [3168, 1896], radius: 110 },
  { id: "divert", title: "Divert power", room: "Reactor", pos: [984, 1320], radius: 110 },
  { id: "align", title: "Align engine", room: "Upper Engine", pos: [1152, 888], radius: 110 },
  { id: "fuel", title: "Fuel engine", room: "Lower Engine", pos: [1224, 2352], radius: 110 },
  { id: "asteroids", title: "Clear asteroids", room: "Weapons", pos: [4512, 672], radius: 110 },
  { id: "calibrate", title: "Calibrate breakers", room: "Electrical", pos: [2304, 2088], radius: 110 },
  { id: "samples", title: "Inspect samples", room: "MedBay", pos: [2424, 1296], radius: 110 },
  { id: "filter", title: "Clean filter", room: "O2", pos: [4176, 1176], radius: 110 },
  { id: "shields", title: "Restore shields", room: "Shields", pos: [4488, 2232], radius: 110 },
  { id: "signal", title: "Tune signal", room: "Communications", pos: [3864, 2592], radius: 110 },
  { id: "cargo", title: "Sort cargo", room: "Storage", pos: [3336, 2688], radius: 110 },
  { id: "sequence", title: "Start sequence", room: "Reactor", pos: [744, 1656], radius: 110 },
];
export const GAS_CAN_POS: [number, number] = [2952, 2544];
export const GAS_CAN_RADIUS = 110;
export const SECURITY_MONITOR: Station = { pos: [1756, 1062], radius: 170 };
export const ADMIN_MAP: Station = { pos: [3820, 1806], radius: 85 };
export const LIGHTS_FIX: Station = { pos: [2472, 1721], radius: 50 };
export const REACTOR_FIX: Station = { pos: [889, 999], radius: 50 };

const pickup: TaskDef = { id: "fuel", title: "Pick up fuel can", room: "Storage", pos: GAS_CAN_POS, radius: GAS_CAN_RADIUS };
export const taskDef = (id: TaskId) => TASKS.find(t => t.id === id)!;

/** A private draw per seat. Dealing tasks never advances the simulation's RNG. */
export function dealTasks(seed: number, colour: Colour): TaskId[] {
  const rng = mulberry32(seed ^ Math.imul(COLOURS.indexOf(colour) + 1, 0x9e3779b9));
  return shuffle(rng, TASKS.map(t => t.id)).slice(0, 5);
}

export type TaskCommand = TaskId | "gas";
type Console = "admin" | "security";
interface TaskHooks {
  sfx(n: SoundName): void;
  submit(id: TaskCommand): void;
  changed(): void;
}

/** Shared solo and multiplayer controller. The checklist and both maps use
 * the same current stop, including the first leg of the fuel assignment. */
export class TaskUI {
  active: TaskId | Console | null = null;
  nearby: TaskCommand | Console | null = null;
  pending: TaskCommand | null = null;
  done = new Set<TaskId>();
  hasGasCan = false;
  visible = false;
  ghost = false;
  mapOpen = false;
  notice = "";

  constructor(readonly assigned: readonly TaskId[], private hooks: TaskHooks) {}

  get open() { return this.active !== null; }
  get monitor() { return this.active === "security" || this.active === "admin"; }
  sound(name: SoundName) { this.hooks.sfx(name); }
  stop(id: TaskId) {
    return id === "fuel" && !this.hasGasCan && !this.done.has(id) ? pickup : taskDef(id);
  }

  private atStation(sim: Sim): TaskCommand | Console | null {
    const c = sim.human!;
    const e = sim.playerPosition(c);
    if (!e) return null;
    const near = ({ pos, radius }: Station) => Math.hypot(e.x - pos[0], e.y - pos[1]) <= radius;
    if (sim.humanPrompt(c).kind !== "none") return null;
    if (sim.ent(c).alive) {
      if (near(SECURITY_MONITOR)) return "security";
      if (near(ADMIN_MAP)) return "admin";
    }
    if (sim.role(c) !== "CREW") return null;
    for (const id of this.assigned) {
      const station = this.stop(id);
      if (!this.done.has(id) && near(station)) return station === pickup ? "gas" : id;
    }
    return null;
  }

  update(sim: Sim, mapOpen = false, paused = false) {
    const playing = sim.phase === "playing" && sim.human && sim.playerPosition(sim.human);
    const ghost = !!sim.human && sim.ghosts.has(sim.human);
    if ((!playing || ghost !== this.ghost) && this.open) this.close();
    const visible = !!playing && !mapOpen && !paused && !this.open;
    const nearby = visible && !this.pending ? this.atStation(sim) : null;
    if (this.visible !== visible || this.nearby !== nearby || this.mapOpen !== mapOpen || this.ghost !== ghost) {
      this.ghost = ghost;
      this.visible = visible;
      this.nearby = nearby;
      this.mapOpen = mapOpen;
      this.hooks.changed();
    }
  }

  use(sim: Sim) {
    if (!this.visible || this.pending || this.open || sim.phase !== "playing" || !sim.human) return;
    const station = this.atStation(sim);
    if (!station) return;
    this.notice = "";
    if (station === "gas") {
      this.pending = station;
      this.hooks.submit(station);
    } else {
      this.active = station;
      this.hooks.sfx("selected");
    }
    this.hooks.changed();
  }

  close() {
    this.active = null;
    this.hooks.changed();
  }

  finish(id: TaskId) {
    if (this.active !== id || this.pending || this.done.has(id)) return;
    this.pending = id;
    this.active = null;
    this.hooks.submit(id);
    this.hooks.changed();
  }

  /** Do not mark an online task complete until the server confirms it. */
  restore(done: readonly TaskId[], hasGasCan: boolean) {
    this.pending = null;
    this.done = new Set(done);
    this.hasGasCan = hasGasCan;
    this.hooks.changed();
  }

  confirm(id: TaskCommand, done: readonly TaskId[], hasGasCan: boolean) {
    this.notice = id === "gas" ? "Fuel can collected · Next stop, Lower Engine" : taskDef(id).title + " complete";
    this.hooks.sfx(id === "gas" ? "pick_gas" : "task_done");
    this.restore(done, hasGasCan);
  }
}
