import { randomInt, randomUUID } from "node:crypto";
import { COLOURS, type Colour } from "../src/engine/constants";
import { LlmBrain } from "../src/engine/llm";
import { ServerBrain, type SpeechEvent } from "../src/server/agent-brain";
import { BUILD_LLM_MODE } from "../src/engine/llm-mode.generated";
import { mulberry32, shuffle } from "../src/engine/rng";
import { Sim, type HumanInput, type MapData } from "../src/engine/sim";
import { GAS_CAN_POS, GAS_CAN_RADIUS, TASKS } from "../src/engine/tasks";

type Command =
  | { k: "in"; i: HumanInput }
  | { k: "act"; a: "gas" | "vent" | "emergency" | "reactor" | "lights" | "tp" }
  | { k: "vote"; target: Colour | null }
  | { k: "task"; id: string }
  | { k: "bot" };

export interface MatchRecord {
  id: string;
  seed: number;
  assign: Record<number, Colour>;
  llm: boolean;
  steps: number;
  commands: [number, Colour, Command][];
  speech?: string[];
  /** Parallel to speech: true where a server-side LLM wrote the line. */
  speechAi?: boolean[];
  /** One entry per LLM attempt: source, model, prompt hash and latency. */
  speechLog?: SpeechEvent[];
}

const idle = (): HumanInput => ({ left: false, right: false, up: false, down: false, kill: false, frozen: false });

/** One authority for every browser. A seed and input transitions are sufficient to
 * reconstruct the engine (including bot routes, RNG state and meeting ballots). */
export class Match {
  readonly sim: Sim;
  readonly gas = new Set<Colour>();
  private brain?: LlmBrain | ServerBrain;
  private lastInput = new Map<Colour, number>();
  private constructor(map: MapData, readonly record: MatchRecord) {
    const humans = Object.values(record.assign);
    this.sim = new Sim(map, { seed: record.seed, humans, preGameTicks: humans.length ? 0 : undefined });
    const mode = process.env.LLM_MODE ?? BUILD_LLM_MODE;
    if (record.llm && mode !== "off") {
      // Prefer per-agent speech written on the relay when it holds a provider key;
      // otherwise fall back to the web app's batched rewrite endpoint.
      if (ServerBrain.enabled()) {
        this.brain = new ServerBrain({ maxCalls: Number(process.env.LLM_MAX_CALLS_PER_MATCH) || 60 });
      } else if (BUILD_LLM_MODE !== "off") {
        const url = new URL("/api/agent", process.env.MP_WEB_URL || "http://localhost:3000");
        this.brain = new LlmBrain(BUILD_LLM_MODE, (_, init) => fetch(url, init));
      }
    }
  }

  static create(map: MapData, ids: number[], llm: boolean, reserved: Record<number, Colour> = {}, seed = randomInt(2 ** 32)) {
    // Reserve every explicit pick before allocating random colours, regardless of join order.
    const taken = Object.values(reserved);
    const colours = shuffle(mulberry32(randomInt(2 ** 32)), COLOURS.filter(c => !taken.includes(c)));
    return new Match(map, {
      id: randomUUID(), seed, llm, steps: 0, commands: [],
      assign: Object.fromEntries(ids.map(id => [id, reserved[id] ?? colours.pop()!])),
    });
  }

  static restore(map: MapData, record: MatchRecord) {
    const game = new Match(map, record);
    const { sim } = game;
    let n = 0;
    for (let i = 0; i <= record.steps; i++) {
      while (record.commands[n]?.[0] === i) {
        const [, c, cmd] = record.commands[n++];
        game.apply(c, cmd);
      }
      if (i < record.steps) sim.step();
    }
    // Optional text rewrites never decide actions. Restore what was actually said.
    let line = 0;
    for (const e of sim.fullLog) {
      if (e.kind !== "speak") continue;
      const ai = record.speechAi?.[line];
      const text = record.speech?.[line++];
      if (ai && e.data) e.data.ai = true;
      if (text && e.data) {
        e.text = text;
        e.data.message = text.slice(text.indexOf("]: ") + 3);
      }
    }
    if (sim.phase === "meeting") {
      const lines = sim.fullLog.filter(e => e.kind === "speak").slice(-sim.dialogueMessages.length);
      sim.dialogueMessages.forEach((m, i) => { m.text = String(lines[i]?.data?.message ?? m.text); if (lines[i]?.data?.ai) m.ai = true; });
    }
    for (const c of sim.humans) game.release(c);
    return game;
  }

  save(): MatchRecord {
    if (this.brain) {
      const spoken = this.sim.fullLog.filter(e => e.kind === "speak");
      this.record.speech = spoken.map(e => e.text);
      if (this.brain instanceof ServerBrain) {
        this.record.speechAi = spoken.map(e => e.data?.ai === true);
        this.record.speechLog = this.brain.events;
      }
    }
    return this.record;
  }

  step() {
    if (this.sim.phase === "over") return;
    for (const [c, last] of this.lastInput) if (this.record.steps - last > 90) this.release(c);
    this.sim.step();
    this.record.steps++;
    this.brain?.tick(this.sim);
  }

  release(c: Colour) {
    this.lastInput.delete(c);
    this.send(c, { k: "in", i: idle() });
  }

  takeOver(c: Colour) {
    this.release(c);
    this.send(c, { k: "bot" });
  }

  input(c: Colour, i: Partial<HumanInput>) {
    this.lastInput.set(c, this.record.steps);
    this.send(c, { k: "in", i: {
      up: !!i.up, down: !!i.down, left: !!i.left, right: !!i.right, frozen: !!i.frozen,
      kill: !!i.kill && this.sim.ent(c).alive,
    } });
  }

  send(c: Colour, cmd: Command) {
    if (!this.sim.humans.has(c) || this.sim.phase === "over") return false;
    if (!this.apply(c, cmd)) return false;
    this.record.commands.push([this.record.steps, c, cmd]);
    return true;
  }

  private apply(c: Colour, cmd: Command) {
    const s = this.sim;
    if (cmd.k === "bot") {
      s.humans.delete(c);
      s.inputs.delete(c);
      return true;
    }
    if (cmd.k === "in") {
      const old = s.inputs.get(c) ?? idle();
      if ((Object.keys(cmd.i) as (keyof HumanInput)[]).every(k => !!old[k] === cmd.i[k])) return false;
      s.inputs.set(c, cmd.i);
      return true;
    }
    const e = s.ent(c);
    // Ghosts can move and work on their assignments, but cannot interact
    // with living players or ship systems. The body stays where it fell.
    if (!e.alive && cmd.k !== "task" && !(cmd.k === "act" && cmd.a === "gas")) return false;
    if (cmd.k === "vote") {
      if (s.phase !== "meeting" || s.meetingPhase !== 2 || s.votes.has(c) ||
          (cmd.target !== null && !s.entities.get(cmd.target)?.alive)) return false;
      s.humanVote(cmd.target, c);
      return true;
    }
    if (s.phase !== "playing") return false;
    const actor = s.playerPosition(c);
    if (!actor) return false;
    // The displayed snapshot can be a few frames behind the server.
    const tolerance = 30;
    const near = ([x, y]: number[], radius: number) => Math.hypot(actor.x - x, actor.y - y) <= radius + tolerance;
    if (cmd.k === "task") {
      const def = TASKS.find(t => t.id === cmd.id);
      if (!def || s.role(c) !== "CREW" || !near(def.pos, def.radius)) return false;
      if (def.id === "fuel" && !this.gas.has(c)) return false;
      if (!s.taskCompleted(def.id, c, tolerance)) return false;
      if (def.id === "fuel") this.gas.delete(c);
      return true;
    }
    switch (cmd.a) {
      case "gas":
        if (!s.assignedTasks(c).includes("fuel") || this.gas.has(c) || s.completedTasks(c).has("fuel")
            || !near(GAS_CAN_POS, GAS_CAN_RADIUS)) return false;
        this.gas.add(c);
        return true;
      case "vent": return s.toggleVent(c);
      case "tp": return s.ventTeleport(c);
      case "emergency": return s.pressEmergencyButton(c) === "ok";
      case "lights": return ["sabotage", "fixed"].includes(s.toggleLights(c));
      case "reactor": return ["sabotage", "fixed"].includes(s.toggleReactor(c));
      default: return false;
    }
  }
}
