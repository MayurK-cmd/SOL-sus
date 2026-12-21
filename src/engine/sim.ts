// Headless port of game/autonomous_game.py (+ the bits of game.py it relies on:
// map obstacles, spawn points, sprite physics). No DOM access in here.
import {
  AUTO_MEETING_INTERVAL, BODY_DETECT_RANGE, Colour, DIRECTIONS, DT, EJECT_TICKS,
  KILL_COOLDOWN, KILL_RANGE, MAX_GAME_TICKS, MEETING_ALERT_TICKS, MEETING_COOLDOWN,
  MEETING_DIALOGUE_TICKS, MEETING_VOTE_MIN_TICKS, MEETING_VOTE_TICKS, PLAYER_SPEED, PRE_GAME_TRADING_TICKS, SPRITE_H,
  SPRITE_W, Direction,
} from "./constants";
import { Action, AgentController, Observation, Role, SimpleAgent } from "./agents";
import { Rng, choice, mulberry32, shuffle } from "./rng";
import { matchCast } from "./personalities";
import { AI_TASK_QUOTA, StrategicAgents } from "./strategy";
import { dealTasks, LIGHTS_FIX, REACTOR_FIX, TASKS, taskDef, type TaskId } from "./tasks";

const BOT_TASKS = TASKS.map(t => t.id);
export const SABOTAGE_COOLDOWN = 900; // 15 s
export const REACTOR_TICKS = 1200; // 20 s until meltdown
export const MEETING_BUTTON_COOLDOWN = 900; // 15 s

export interface MapData {
  pixelWidth: number;
  pixelHeight: number;
  walls: [number, number, number, number][]; // x, y, w, h
  botSpawns: [number, number][];
  playerSpawns: [number, number][];
  vents: [number, number, number, number][];
  ventTeleports: [number, number][];
  emergencyButton: [number, number, number, number];
}

export interface Entity {
  colour: Colour;
  x: number;
  y: number;
  vx: number;
  vy: number;
  alive: boolean;
  facing: "up" | "down" | "left" | "right";
  frame: { up: number; down: number; left: number; right: number };
  moving: boolean;
}

export type Ghost = Pick<Entity, "x" | "y" | "facing" | "moving">;

export type Phase = "pregame" | "playing" | "meeting" | "eject" | "over";
export type Winner = "CREW" | "IMPOSTER" | null;
export type SimEventKind =
  | "start" | "kill" | "meeting" | "speak" | "vote" | "eject" | "win" | "info" | "trading_locked"
  | "sabotage" | "fixed" | "task" | "vent";

export interface SimEvent {
  tick: number;
  kind: SimEventKind;
  text: string;
  data?: Record<string, unknown>;
}

export interface ReplayFrame {
  tick: number;
  positions: [Colour, number, number][];
}

export interface HumanInput {
  left: boolean;
  right: boolean;
  up: boolean;
  down: boolean;
  kill: boolean;
  /** Freeze movement while a task window is open. */
  frozen?: boolean;
}

export interface SimOptions {
  seed?: number;
  strategicTasks?: boolean;
  /** Colour the player controls; omit for spectator-only (autonomous) mode. */
  human?: Colour | null;
  /** Online matches: every colour controlled by a person (the host's `human` is included). */
  humans?: Colour[];
  /** Online matches: which colour is the imposter (otherwise random). */
  imposter?: Colour;
  /** Length of the pre-game trading countdown in ticks (0 to skip). */
  preGameTicks?: number;
  onEvent?: (e: SimEvent) => void;
}

// Walk-cycle frames per direction (settings.py: range(1,18) / range(1,19)). Only these five
// colours ship animated sprites; the rest have a single frame per direction, as in the Python game.
const ANIMATED = new Set<Colour>(["Blue", "Green", "Orange", "Red", "Yellow"]);
const FULL = { up: 17, down: 18, left: 17, right: 17 };
export const frameCount = (c: Colour, d: "up" | "down" | "left" | "right") => (ANIMATED.has(c) ? FULL[d] : 1);

const overlap = (ax: number, ay: number, bx: number, by: number, bw: number, bh: number) =>
  ax < bx + bw && ax + SPRITE_W > bx && ay < by + bh && ay + SPRITE_H > by;

export type SnapEnt = [Colour, number, number, number, Entity["facing"], number, number, number, number, number];
export interface Snapshot {
  tick: number; phase: Phase; winner: Winner; imposter: Colour | null; colours: Colour[]; ents: SnapEnt[];
  humans: Colour[]; spoken: Colour[]; taskGoal: number;
  bodies: { x: number; y: number; colour: Colour }[];
  /** Private to eliminated participants. Never part of the public position track. */
  ghosts?: [Colour, number, number, Entity["facing"], boolean][];
  killCooldown: number; meetingCooldown: number; sabotageCd: number;
  meetingPhase: 0 | 1 | 2; meetingTimer: number; meetingTrigger: Colour | null;
  votes: [Colour, Colour | null][]; dialogue: { colour: Colour; text: string; ai?: boolean }[];
  ejectTimer: number; ejected: Colour | null;
  night: boolean; reactorCritical: boolean; reactorTimer: number;
  hidden: Colour[]; tasksDone: number; preGameTimer: number; log: number;
}

export class Sim {
  readonly rng: Rng;
  readonly map: MapData;
  readonly human: Colour | null;
  /** All human-controlled colours (one in freeplay, several online). */
  readonly humans = new Set<Colour>();
  private castSeed: number;
  private strategy: StrategicAgents | null = null;
  private forcedImposter: Colour | null = null;
  readonly onEvent?: (e: SimEvent) => void;

  entities = new Map<Colour, Entity>();
  agents = new Map<Colour, AgentController>();
  allColours: Colour[] = [];
  // Null only on a participant's mirror while the role is concealed.
  imposter: Colour | null = null;

  phase: Phase = "playing";
  tick = 0;
  winner: Winner = null;

  deadBodies: { x: number; y: number; colour: Colour }[] = [];
  readonly ghosts = new Map<Colour, Ghost>();
  private ghostPatrols = new Map<Colour, number>();
  private ghostCredits = 0;
  killCooldown = 0;
  meetingCooldown = 0;
  ticksSinceMeeting = 0;

  meetingPhase: 0 | 1 | 2 = 0;
  meetingTimer = 0;
  meetingTrigger: Colour | null = null;
  votes = new Map<Colour, Colour | null>();
  dialogueOrder: Colour[] = [];
  dialogueMessages: { colour: Colour; text: string; ai?: boolean }[] = [];
  spoken = new Set<Colour>();

  ejectTimer = 0;
  ejected: Colour | null = null;

  preGameTimer = 0;
  preGameTicks: number;

  // ---- freeplay-only systems (tasks / sabotage / vents) — enabled when a human plays ----
  readonly freeplay: boolean;
  night = false; // lights sabotaged
  reactorCritical = false;
  reactorTimer = 0;
  sabotageCd = 0;
  hidden = new Set<Colour>(); // imposters currently inside a vent
  tasksDone = 0;
  private readonly assignments = new Map<Colour, readonly TaskId[]>();
  private readonly completed = new Map<Colour, Set<TaskId>>();
  private mirroredTaskGoal: number | null = null;
  /** AI task participation is enabled for the strategic agent mode. */
  strategicTasks = false;
  private ventCd = 0;
  private aiFixTimer = 0;
  private aiReactorFix = true; // will the AI crew rescue this meltdown?

  /** Optional LLM hook (see engine/llm.ts): return an action, "wait" to skip this tick, or null for the default agent. */
  llm: ((c: Colour, obs: Observation) => Action | "wait" | null) | null = null;
  private agentAction(c: Colour): Action {
    const strategicPlay = this.phase === "playing" && this.strategicTasks;
    if (strategicPlay) {
      this.strategy ??= new StrategicAgents(this);
      const strategic = this.role(c) === "CREW" ? this.strategy.decide(c) : this.strategy.decideImposter(c);
      if (strategic) return strategic;
    }
    const obs = this.observation(c);
    // Fall back to wandering without overriding a decision to avoid a witnessed kill.
    if (strategicPlay) obs.can_kill = false;
    return this.agents.get(c)!.getAction(obs);
  }

  eventLog: SimEvent[] = [];
  /** Full ordered log kept for the replay hash / export (eventLog is capped). */
  readonly fullLog: SimEvent[] = [];
  /** Sampled positions for the completed replay only, never a live snapshot. */
  track: ReplayFrame[] = [];
  input: HumanInput = { left: false, right: false, up: false, down: false, kill: false };
  /** Per-colour inputs for online matches (the local `input` is used for `human`). */
  readonly inputs = new Map<Colour, HumanInput>();
  private killLatches = new Set<Colour>();
  /** Online guest mirror: never steps, only renders host snapshots. */
  mirror = false;

  constructor(map: MapData, opts: SimOptions = {}) {
    this.map = map;
    this.strategicTasks = opts.strategicTasks ?? true;
    this.castSeed = opts.seed ?? ((Math.random() * 2 ** 32) >>> 0);
    this.rng = mulberry32(this.castSeed);
    this.human = opts.human ?? null;
    if (opts.human) this.humans.add(opts.human);
    for (const h of opts.humans ?? []) this.humans.add(h);
    this.freeplay = this.humans.size > 0;
    this.forcedImposter = opts.imposter ?? null;
    this.onEvent = opts.onEvent;
    this.preGameTicks = opts.preGameTicks ?? PRE_GAME_TRADING_TICKS;
    this.setup();
  }

  // ---- setup (autonomous_game.setup + game.new) ---------------------------

  private setup() {
    const r = this.rng;
    const mk = (colour: Colour, x: number, y: number, facing: Entity["facing"]): Entity => ({
      colour, x, y, vx: 0, vy: 0, alive: true, facing,
      frame: { up: 0, down: 0, left: 0, right: 0 }, moving: false,
    });

    // Reserve the cafeteria spawn for the selected solo colour. Server and
    // autonomous matches keep the original seeded spawn order.
    const player = this.human ?? "Red";
    const { spawnColours, profiles } = matchCast(this.castSeed, player, r);
    this.map.botSpawns.forEach(([x, y], i) => {
      const c = spawnColours[i];
      if (!c || c === player) return;
      this.entities.set(c, mk(c, x, y, choice(r, ["left", "right", "down", "up"] as const)));
    });
    const [px, py] = choice(r, this.map.playerSpawns);
    this.entities.set(player, mk(player, px, py, "down"));

    this.allColours = [player, ...[...this.entities.keys()].filter((c) => c !== player)];
    const pick = choice(r, this.allColours);
    this.imposter = this.forcedImposter && this.allColours.includes(this.forcedImposter) ? this.forcedImposter : pick;

    for (const c of this.allColours) {
      const role: Role = c === this.imposter ? "IMPOSTER" : "CREW";
      this.agents.set(c, new SimpleAgent(c, role, r, profiles.get(c)));
    }

    if (this.preGameTicks > 0) this.phase = "pregame";
    if (this.freeplay) {
      // game.py: every cooldown starts counting from game start
      this.killCooldown = 900;
      this.sabotageCd = SABOTAGE_COOLDOWN;
      this.meetingCooldown = MEETING_BUTTON_COOLDOWN;
    }
    this.log("start", `${this.phase === "pregame" ? "Countdown started" : "Match started"} — ${this.allColours.length} agents`);
    this.log("info", `Imposter: ${this.imposter}`);
  }

  // ---- helpers ------------------------------------------------------------

  log(kind: SimEventKind, text: string, data?: Record<string, unknown>) {
    const e: SimEvent = { tick: this.tick, kind, text, data };
    this.eventLog.push(e);
    this.fullLog.push(e);
    if (this.eventLog.length > 200) this.eventLog.shift();
    this.onEvent?.(e);
  }

  ent(c: Colour) {
    return this.entities.get(c)!;
  }
  /** Use for personal movement and tasks. Living interactions always use ent(). */
  playerPosition(c: Colour) {
    const e = this.ent(c);
    return e.alive ? e : this.ghosts.get(c);
  }
  role(c: Colour): Role {
    return this.agents.get(c)!.role;
  }
  isActiveImposter(c: Colour | null): boolean {
    return c !== null && this.phase === "playing" && this.ent(c).alive && this.role(c) === "IMPOSTER";
  }
  aliveColours(): Colour[] {
    return this.allColours.filter((c) => this.ent(c).alive);
  }
  private dist(a: Entity, b: Entity) {
    return Math.hypot(a.x - b.x, a.y - b.y);
  }

  /** Clip the segment between sprite centres against each solid tile rectangle. */
  canSee(a: Pick<Entity, "x" | "y">, b: Pick<Entity, "x" | "y">): boolean {
    const x = a.x + SPRITE_W / 2, y = a.y + SPRITE_H / 2;
    const dx = b.x - a.x, dy = b.y - a.y;
    for (const [wx, wy, w, h] of this.map.walls) {
      if (Math.max(x, x + dx) < wx || Math.min(x, x + dx) > wx + w ||
          Math.max(y, y + dy) < wy || Math.min(y, y + dy) > wy + h) continue;
      if (!dx || !dy) return false;
      const x1 = (wx - x) / dx, x2 = (wx + w - x) / dx;
      const y1 = (wy - y) / dy, y2 = (wy + h - y) / dy;
      if (Math.max(0, Math.min(x1, x2), Math.min(y1, y2)) <= Math.min(1, Math.max(x1, x2), Math.max(y1, y2))) return false;
    }
    return true;
  }
  private isHuman(c: Colour) {
    return this.humans.has(c);
  }

  private inputFor(c: Colour): HumanInput {
    if (c === this.human) return this.input;
    let i = this.inputs.get(c);
    if (!i) this.inputs.set(c, (i = { left: false, right: false, up: false, down: false, kill: false }));
    return i;
  }

  observation(c: Colour): Observation {
    const e = this.ent(c);
    const alive = this.aliveColours();
    const nearby = alive.filter((o) => o !== c && !this.hidden.has(o) && this.dist(e, this.ent(o)) <= KILL_RANGE && this.canSee(e, this.ent(o)));
    const inMeeting = this.phase === "meeting";
    return {
      position: [e.x, e.y],
      nearby_agents: nearby,
      alive_agents: alive.filter((o) => o !== c),
      dead_agents: this.allColours.filter((o) => !this.ent(o).alive),
      role: this.role(c),
      meeting_active: inMeeting,
      meeting_phase: inMeeting ? (this.meetingPhase === 1 ? "dialogue" : this.meetingPhase === 2 ? "voting" : "none") : "none",
      can_kill: this.role(c) === "IMPOSTER" && this.killCooldown <= 0 && !inMeeting && e.alive,
    };
  }

  // ---- physics ------------------------------------------------------------

  private applyMove(c: Colour, dir: Direction | "", maxDistance = Infinity) {
    const e = this.ent(c);
    e.vx = 0;
    e.vy = 0;
    e.moving = true;
    const f = dir === "LEFT" ? "left" : dir === "RIGHT" ? "right" : dir === "UP" ? "up" : dir === "DOWN" ? "down" : null;
    if (!f) {
      e.moving = false;
      return;
    }
    const speed = Math.min(PLAYER_SPEED, maxDistance / DT);
    if (f === "left") e.vx = -speed;
    if (f === "right") e.vx = speed;
    if (f === "up") e.vy = -speed;
    if (f === "down") e.vy = speed;
    e.facing = f;
    e.frame[f] = (e.frame[f] + 1) % frameCount(e.colour, f);
  }

  private firstWallHit(x: number, y: number) {
    for (const w of this.map.walls) if (overlap(x, y, w[0], w[1], w[2], w[3])) return w;
    return null;
  }

  /**
   * Sweep one axis of a sprite box from `from` to `to` and return the coordinate where it first
   * touches a wall, or null when the path is clear.
   *
   * The old code moved both axes and then snapped the sprite to whichever wall happened to come
   * first in the map file, which teleported it to the far side of a room whenever two walls were
   * in play and let diagonal movement cut corners. Sweeping the leading edge against the walls the
   * sprite actually crosses fixes both: a blocked axis stops at the wall face, the other axis keeps
   * its motion, so walking diagonally into a wall slides along it.
   */
  private sweepAxis(
    from: number,
    to: number,
    other: number,
    size: number,
    otherSize: number,
    axis: 0 | 1,
  ): number | null {
    const dir = Math.sign(to - from);
    if (!dir) return null;
    let best: number | null = null;
    for (const w of this.map.walls) {
      const wPos = axis === 0 ? w[0] : w[1];
      const wSize = axis === 0 ? w[2] : w[3];
      const wOther = axis === 0 ? w[1] : w[0];
      const wOtherSize = axis === 0 ? w[3] : w[2];
      // Only walls the sprite actually overlaps on the other axis can block it.
      if (other + otherSize <= wOther || other >= wOther + wOtherSize) continue;
      if (dir > 0) {
        const edge = wPos - size;
        if (edge >= from - 1e-6 && edge < to) best = best === null ? edge : Math.min(best, edge);
      } else {
        const edge = wPos + wSize;
        if (edge <= from + 1e-6 && edge > to) best = best === null ? edge : Math.max(best, edge);
      }
    }
    return best;
  }

  /** Push a sprite out of any wall it is already standing in (spawns, vent teleports). */
  private depenetrate(e: Entity) {
    for (let guard = 0; guard < 4; guard++) {
      const hit = this.firstWallHit(e.x, e.y);
      if (!hit) return;
      const pushLeft = e.x + SPRITE_W - hit[0];
      const pushRight = hit[0] + hit[2] - e.x;
      const pushUp = e.y + SPRITE_H - hit[1];
      const pushDown = hit[1] + hit[3] - e.y;
      const min = Math.min(pushLeft, pushRight, pushUp, pushDown);
      if (min === pushLeft) e.x = hit[0] - SPRITE_W;
      else if (min === pushRight) e.x = hit[0] + hit[2];
      else if (min === pushUp) e.y = hit[1] - SPRITE_H;
      else e.y = hit[1] + hit[3];
    }
  }

  private stepPhysics() {
    for (const e of this.entities.values()) {
      if (!e.alive) continue;
      if (e.vx !== 0) {
        const from = e.x;
        const to = from + e.vx * DT;
        const stop = this.sweepAxis(from, to, e.y, SPRITE_W, SPRITE_H, 0);
        e.x = stop ?? to;
        if (stop !== null) e.vx = 0;
      }
      if (e.vy !== 0) {
        const from = e.y;
        const to = from + e.vy * DT;
        const stop = this.sweepAxis(from, to, e.x, SPRITE_H, SPRITE_W, 1);
        e.y = stop ?? to;
        if (stop !== null) e.vy = 0;
      }
      // The Tiled map has no boundary walls on its outer edge, so the Python game
      // lets agents wander off into the void; keep them inside the map here.
      e.x = Math.max(0, Math.min(this.map.pixelWidth - SPRITE_W, e.x));
      e.y = Math.max(0, Math.min(this.map.pixelHeight - SPRITE_H, e.y));
      this.depenetrate(e);
      e.x = Math.max(0, Math.min(this.map.pixelWidth - SPRITE_W, e.x));
      e.y = Math.max(0, Math.min(this.map.pixelHeight - SPRITE_H, e.y));
    }
  }

  // ---- kill / meeting / win ----------------------------------------------

  private eliminate(c: Colour) {
    const e = this.ent(c);
    e.alive = e.moving = false;
    e.vx = e.vy = 0;
    if (this.freeplay) this.ghosts.set(c, { x: e.x, y: e.y, facing: e.facing, moving: false });
  }

  /** Ghosts pass through walls, but stay on the map. Their movement never
   * moves a reportable body or consumes the living agents' random draws. */
  private stepGhosts() {
    for (const [c, ghost] of this.ghosts) {
      let dx = 0, dy = 0;
      const human = this.isHuman(c);
      if (human) {
        const input = this.inputFor(c);
        if (!input.frozen) {
          dx = Number(input.right) - Number(input.left);
          dy = Number(input.down) - Number(input.up);
        }
      } else {
        // Eliminated bots drift between stations without doing more work.
        const index = this.ghostPatrols.get(c) ?? this.allColours.indexOf(c);
        const [x, y] = TASKS[index].pos;
        dx = x - ghost.x;
        dy = y - ghost.y;
        if (Math.hypot(dx, dy) < 8) {
          this.ghostPatrols.set(c, (index + 7) % TASKS.length);
          dx = dy = 0;
        }
      }
      const length = Math.hypot(dx, dy);
      ghost.moving = false;
      if (!length) continue;
      const stride = PLAYER_SPEED * DT * (human ? 1.25 : 0.65) / length;
      const x = Math.max(0, Math.min(this.map.pixelWidth - SPRITE_W, ghost.x + dx * stride));
      const y = Math.max(0, Math.min(this.map.pixelHeight - SPRITE_H, ghost.y + dy * stride));
      ghost.moving = x !== ghost.x || y !== ghost.y;
      ghost.facing = Math.abs(dx) >= Math.abs(dy) ? (dx > 0 ? "right" : "left") : (dy > 0 ? "down" : "up");
      ghost.x = x;
      ghost.y = y;
    }
  }

  tryKill(killerC: Colour, victimC: Colour): boolean {
    const killer = this.ent(killerC);
    const victim = this.ent(victimC);
    if (this.phase !== "playing") return false;
    if (!victim.alive || !killer.alive || this.role(killerC) !== "IMPOSTER" || this.killCooldown > 0) return false;
    if (this.hidden.has(killerC) || this.hidden.has(victimC)) return false;
    if (killerC === victimC) return false;
    if (this.dist(killer, victim) > KILL_RANGE || !this.canSee(killer, victim)) return false;
    for (const witness of this.aliveColours()) {
      if (witness === killerC || witness === victimC || this.hidden.has(witness)) continue;
      const observer = this.ent(witness);
      if (this.dist(observer, victim) <= 200 && this.dist(observer, killer) <= 200 && this.canSee(observer, victim) && this.canSee(observer, killer)) {
        const agent = this.agents.get(witness);
        if (agent instanceof SimpleAgent) agent.witnessKill(killerC, victimC);
      }
    }
    this.eliminate(victimC);
    this.deadBodies.push({ x: victim.x, y: victim.y, colour: victimC });
    this.killCooldown = KILL_COOLDOWN;
    this.log("kill", `${killerC} killed ${victimC}!`, { killer: killerC, victim: victimC, x: victim.x, y: victim.y });
    this.checkWin();
    return true;
  }

  startMeeting(trigger: Colour, reportedBody = false) {
    if (this.phase !== "playing" || this.meetingCooldown > 0 || !this.ent(trigger).alive || this.reactorCritical) return;
    this.phase = "meeting";
    this.meetingPhase = 0;
    this.meetingTimer = 0;
    this.meetingTrigger = trigger;
    this.votes = new Map();
    this.dialogueOrder = shuffle(this.rng, this.aliveColours().filter(c => !this.isHuman(c)));
    this.dialogueMessages = [];
    this.spoken = new Set();
    this.agents.forEach((a) => a.resetVote());
    // Decide public intents before any optional dialogue rewrite is requested.
    const witnesses = new Set<Colour>();
    for (const c of this.dialogueOrder) {
      const agent = this.agents.get(c);
      if (agent instanceof SimpleAgent) {
        if (c === trigger && reportedBody) agent.markSituation("reportBody");
        if (agent.prepareIntent(this.observation(c)).reason) witnesses.add(c);
      }
    }
    // Let the room hear eyewitnesses before anyone announces a skip. Preserve
    // the shuffled order within each group. Only spoken lines affect others.
    this.dialogueOrder.sort((a, b) => Number(witnesses.has(b)) - Number(witnesses.has(a)));
    this.hidden.clear();
    for (const ghost of this.ghosts.values()) ghost.moving = false;
    this.allColours.forEach((c) => {
      const e = this.ent(c);
      e.vx = e.vy = 0;
      e.moving = false;
    });
    this.log("meeting", `Meeting called by ${trigger}!`, { trigger, body: reportedBody });
  }

  /** Human clicked a candidate (or null for skip) during the voting phase. */
  humanVote(target: Colour | null, who: Colour | null = this.human) {
    if (!who || !this.humans.has(who) || this.phase !== "meeting" || this.meetingPhase !== 2) return;
    if (!this.ent(who).alive || this.votes.has(who)) return;
    if (target !== null && !this.entities.get(target)?.alive) return;
    this.votes.set(who, target);
  }

  private processVotes(): Colour | null {
    const counts = new Map<Colour, number>();
    let skips = 0;
    for (const v of this.votes.values()) {
      if (v === null) skips++;
      else counts.set(v, (counts.get(v) ?? 0) + 1);
    }
    if (!counts.size) return null;
    const max = Math.max(...counts.values());
    const top = [...counts.entries()].filter(([, n]) => n === max).map(([c]) => c);
    return top.length === 1 && max > skips ? top[0] : null;
  }

  private endMeeting() {
    const ejected = this.processVotes();
    const summary = [...this.votes.entries()].map(([v, t]) => `${v}->${t ?? "skip"}`).join(", ");
    this.log("info", `Votes: ${summary}`);
    this.votes.forEach((target, voter) => this.log("vote", `${voter} voted ${target ?? "skip"}`, { voter, target }));

    if (ejected) {
      this.phase = "eject";
      this.ejectTimer = 0;
      this.ejected = ejected;
      this.eliminate(ejected);
      const imp = this.role(ejected) === "IMPOSTER";
      for (const [c, agent] of this.agents) if (c !== ejected && agent instanceof SimpleAgent) agent.markSituation(imp ? "afterEjectionRight" : "afterEjectionWrong");
      this.log("eject", `${ejected} was ejected! ${imp ? "They were the Imposter!" : "They were NOT the Imposter."}`, {
        ejected, wasImposter: imp,
      });
      const observer = this.aliveColours().find(c => !this.humans.has(c) && this.agents.get(c) instanceof SimpleAgent);
      if (observer) {
        const agent = this.agents.get(observer) as SimpleAgent;
        const message = agent.speakSituation(imp ? "afterEjectionRight" : "afterEjectionWrong");
        this.log("speak", `[${observer}]: ${message}`, { agent: observer, message });
      }
    } else {
      this.phase = "playing";
      this.log("info", "No one was ejected (tie or skip).");
    }

    this.agents.forEach((agent) => { if (agent instanceof SimpleAgent) agent.endMeeting(); });
    this.deadBodies = [];
    this.aliveColours().forEach((c, i) => {
      const [sx, sy] = this.map.playerSpawns[i % this.map.playerSpawns.length];
      const e = this.ent(c);
      e.x = sx;
      e.y = sy;
    });
    this.meetingCooldown = MEETING_COOLDOWN;
    this.ticksSinceMeeting = 0;
    if (!ejected) this.checkWin();
  }

  private checkBodyDetection() {
    if (!this.deadBodies.length || this.phase !== "playing" || this.meetingCooldown > 0 || this.reactorCritical) return;
    for (const c of this.aliveColours()) {
      if (this.role(c) === "IMPOSTER") continue;
      const e = this.ent(c);
      for (const b of this.deadBodies) {
        if (Math.hypot(e.x - b.x, e.y - b.y) <= BODY_DETECT_RANGE && this.canSee(e, b)) {
          const agent = this.agents.get(c);
          if (agent instanceof SimpleAgent) for (const other of this.aliveColours()) {
            if (other !== c && !this.hidden.has(other) && this.dist(e, this.ent(other)) <= BODY_DETECT_RANGE &&
                this.canSee(e, this.ent(other)) && Math.hypot(this.ent(other).x-b.x, this.ent(other).y-b.y) <= BODY_DETECT_RANGE) agent.witness(other, "body");
          }
          this.startMeeting(c, true);
          return;
        }
      }
    }
  }

  /** Human assignments survive meetings and reconnects. A bot taking over
   * the seat can help with any unfinished task, like the other bots. */
  assignedTasks(c: Colour): readonly TaskId[] {
    if (this.role(c) !== "CREW") return [];
    if (!this.isHuman(c)) return BOT_TASKS;
    let tasks = this.assignments.get(c);
    if (!tasks) {
      tasks = dealTasks(this.castSeed, c);
      this.assignments.set(c, tasks);
    }
    return tasks;
  }

  completedTasks(c: Colour): ReadonlySet<TaskId> {
    let done = this.completed.get(c);
    if (!done) this.completed.set(c, done = new Set());
    return done;
  }

  get taskGoal(): number {
    if (this.mirror && this.mirroredTaskGoal !== null) return this.mirroredTaskGoal;
    // Keep the original goal unless it exceeds every surviving player's remaining
    // unique tasks. Work already credited to a dead player still counts.
    // Ghost work helps reach the existing goal without raising the cap or
    // making the living crew depend on a dead player staying connected.
    let target = 0, capacity = this.tasksDone - this.ghostCredits;
    for (const c of this.allColours) {
      if (this.role(c) !== "CREW" || (!this.strategicTasks && !this.isHuman(c))) continue;
      const count = this.assignedTasks(c).length;
      target += this.strategicTasks ? (this.freeplay ? 3 : AI_TASK_QUOTA) : count;
      if (this.ent(c).alive) capacity += count - (this.completed.get(c)?.size ?? 0);
    }
    return Math.min(target, capacity);
  }

  /** Redistribute unfinished assignments without requiring any duplicate task. */
  get botTaskLimit(): number {
    const crew = this.aliveColours().filter(c => this.role(c) === "CREW");
    let needed = this.taskGoal - this.tasksDone, humanCapacity = 0, bots = 0;
    for (const c of crew) {
      needed += this.completed.get(c)?.size ?? 0;
      if (this.isHuman(c)) humanCapacity += this.assignedTasks(c).length;
      else bots++;
    }
    // When only a few crew survive, a human's five assignments may cover
    // less than an even share. Allow bots to finish the difference.
    return Math.max(AI_TASK_QUOTA + (this.freeplay ? 2 : 0),
      Math.ceil(needed / Math.max(1, crew.length)),
      Math.ceil((needed - humanCapacity) / Math.max(1, bots)));
  }

  private checkWin(): boolean {
    if (this.winner) return true;
    const alive = this.aliveColours();
    const crew = alive.filter((c) => this.role(c) === "CREW");
    const imps = alive.filter((c) => this.role(c) === "IMPOSTER");
    if (!imps.length) return this.finish("CREW", "CREW WINS — the imposter was eliminated!");
    if (imps.length >= crew.length) return this.finish("IMPOSTER", "IMPOSTER WINS — the Imposter reached parity!");
    const goal = this.taskGoal;
    if (goal > 0 && this.tasksDone >= goal) return this.finish("CREW", "CREW WINS — task goal reached!");
    return false;
  }

  private finish(w: "CREW" | "IMPOSTER", msg: string) {
    if (this.winner) return true;
    this.phase = "over";
    this.winner = w;
    this.recordPositions();
    this.log("win", msg, { winner: w, imposter: this.imposter, alive: this.aliveColours(), reason: msg });
    return true;
  }

  private recordPositions() {
    const positions = this.allColours.map((c): [Colour, number, number] => {
      const e = this.ent(c);
      return [c, Math.round(e.x), Math.round(e.y)];
    });
    const previous = this.track[this.track.length - 1];
    if (previous?.tick === this.tick) previous.positions = positions;
    else this.track.push({ tick: this.tick, positions });
  }

  // ---- main step (one 1/60 s tick) ---------------------------------------

  step() {
    if (this.mirror || this.phase === "over") return;

    if (this.phase === "pregame") {
      this.preGameTimer++;
      if (this.preGameTimer >= this.preGameTicks) {
        this.phase = "playing";
        this.log("trading_locked", "Countdown over. Match underway!");
      }
      return;
    }

    if (this.phase === "meeting") {
      this.stepMeeting();
    } else if (this.phase === "eject") {
      this.ejectTimer++;
      if (this.ejectTimer >= EJECT_TICKS) {
        this.phase = "playing";
        this.ejected = null;
        this.checkWin();
      }
    } else {
      this.stepPlaying();
    }

    this.tick++;
    if (this.tick >= MAX_GAME_TICKS && (this.phase as Phase) !== "over") {
      this.finish("CREW", "Time limit reached — crew wins by default.");
    }
  }

  private stepMeeting() {
    this.meetingTimer++;
    if (this.meetingPhase === 0) {
      if (this.meetingTimer >= MEETING_ALERT_TICKS) {
        this.meetingPhase = 1;
        this.meetingTimer = 0;
        this.log("info", "Dialogue phase started...");
      }
    } else if (this.meetingPhase === 1) {
      // Leave a reading window after every line, including the last one.
      // The first line has the alert plus its own slot for optional rewriting.
      const interval = Math.floor(MEETING_DIALOGUE_TICKS / (this.dialogueOrder.length + 1));
      if (this.meetingTimer % interval === 0) for (const c of this.dialogueOrder) {
        if (!this.isHuman(c) && !this.spoken.has(c) && this.ent(c).alive) {
          const act = this.agentAction(c);
          if (act.type === "SPEAK") {
            const speaker = this.agents.get(c);
            const ai = speaker instanceof SimpleAgent && speaker.intent?.source === "llm" && speaker.intent.line === act.data;
            this.dialogueMessages.push({ colour: c, text: act.data, ...(ai ? { ai: true } : {}) });
            if (speaker instanceof SimpleAgent && speaker.intent) for (const listener of this.aliveColours()) {
              if (listener === c || this.humans.has(listener)) continue;
              const agent = this.agents.get(listener); if (agent instanceof SimpleAgent) agent.hear(speaker.intent);
            }
            this.spoken.add(c);
            this.log("speak", `[${c}]: ${act.data}`, { agent: c, message: act.data, ...(ai ? { ai: true } : {}) });
            break;
          }
        }
      }
      if (this.meetingTimer >= MEETING_DIALOGUE_TICKS) {
        this.meetingPhase = 2;
        this.meetingTimer = 0;
        this.log("info", "Voting phase started...");
      }
    } else {
      for (const c of this.aliveColours()) {
        if (this.votes.has(c) || this.isHuman(c)) continue; // humans vote by clicking
        const act = this.agentAction(c);
        if (act.type === "VOTE") this.votes.set(c, act.data);
      }
      const alive = this.aliveColours();
      if (this.meetingTimer >= MEETING_VOTE_TICKS ||
          (this.meetingTimer >= MEETING_VOTE_MIN_TICKS && alive.every((c) => this.votes.has(c)))) this.endMeeting();
    }
  }

  private humanAction(c: Colour): Action {
    const i = this.inputFor(c);
    if (i.frozen) return { type: "NONE" };
    // Inside a vent the imposter stays put: no walking, no killing.
    if (this.hidden.has(c)) return { type: "NONE" };
    if (i.kill && !this.killLatches.has(c) && this.role(c) === "IMPOSTER" && this.killCooldown <= 0) {
      this.killLatches.add(c);
      const e = this.ent(c);
      let best: Colour | null = null;
      let bestD = Infinity;
      for (const o of this.aliveColours()) {
        if (o === c) continue;
        const d = this.dist(e, this.ent(o));
        if (d <= KILL_RANGE && d < bestD && this.canSee(e, this.ent(o))) {
          best = o;
          bestD = d;
        }
      }
      if (best) return { type: "KILL", data: best };
    }
    if (!i.kill) this.killLatches.delete(c);
    // Original player movement: one axis at a time, left/right take priority.
    if (i.left) return { type: "MOVE", data: "LEFT" };
    if (i.right) return { type: "MOVE", data: "RIGHT" };
    if (i.up) return { type: "MOVE", data: "UP" };
    if (i.down) return { type: "MOVE", data: "DOWN" };
    return { type: "NONE" };
  }

  // ---- freeplay systems (game.py: sabotage / vents / emergency button) --------

  private near(c: Colour, p: [number, number], r: number) {
    const e = this.ent(c);
    return Math.hypot(e.x - p[0], e.y - p[1]) <= r;
  }

  /** Ctrl: imposter blacks out the lights; anyone standing at the breaker fixes them. */
  toggleLights(c: Colour): "sabotage" | "fixed" | "denied" | "none" {
    if (!this.freeplay || this.phase !== "playing" || !this.ent(c).alive) return "none";
    if (!this.night && !this.reactorCritical && this.role(c) === "IMPOSTER" && this.sabotageCd <= 0) {
      this.night = true;
      this.log("sabotage", "Lights sabotaged!", { agent: c, system: "lights" });
      return "sabotage";
    }
    if (this.night && this.near(c, LIGHTS_FIX.pos, LIGHTS_FIX.radius)) {
      this.night = false;
      this.sabotageCd = SABOTAGE_COOLDOWN;
      this.log("fixed", `${c} fixed the lights.`, { agent: c, system: "lights" });
      return "fixed";
    }
    return this.role(c) === "IMPOSTER" ? "denied" : "none";
  }

  /** Shift: imposter starts a 20 s reactor meltdown; anyone at the reactor panel stops it. */
  toggleReactor(c: Colour): "sabotage" | "fixed" | "denied" | "none" {
    if (!this.freeplay || this.phase !== "playing" || !this.ent(c).alive) return "none";
    if (!this.reactorCritical && !this.night && this.role(c) === "IMPOSTER" && this.sabotageCd <= 0) {
      this.reactorCritical = true;
      this.reactorTimer = REACTOR_TICKS;
      this.aiFixTimer = 0;
      this.aiReactorFix = this.rng() < 0.5; // the crew bots may or may not get there in time
      this.log("sabotage", "REACTOR MELTDOWN in 20 seconds!", { agent: c, system: "reactor" });
      return "sabotage";
    }
    if (this.reactorCritical && this.near(c, REACTOR_FIX.pos, REACTOR_FIX.radius)) {
      this.reactorCritical = false;
      this.sabotageCd = SABOTAGE_COOLDOWN;
      this.log("fixed", `${c} stabilised the reactor.`, { agent: c, system: "reactor" });
      return "fixed";
    }
    return this.role(c) === "IMPOSTER" ? "denied" : "none";
  }

  private onVent(c: Colour) {
    const e = this.ent(c);
    return this.map.vents.some((v) => overlap(e.x, e.y, v[0], v[1], v[2], v[3]));
  }

  /** SPACE on a vent (imposter): hide / unhide. */
  toggleVent(c: Colour): boolean {
    if (!this.freeplay || !this.isActiveImposter(c)) return false;
    if (this.ventCd > 0) return false;
    if (this.hidden.has(c)) {
      this.hidden.delete(c);
    } else if (this.onVent(c)) {
      this.hidden.add(c);
    } else return false;
    this.ventCd = 30;
    for (const witness of this.aliveColours()) {
      if (witness === c || this.hidden.has(witness)) continue;
      if (this.dist(this.ent(witness), this.ent(c)) <= 200 && this.canSee(this.ent(witness), this.ent(c))) {
        const agent = this.agents.get(witness); if (agent instanceof SimpleAgent) agent.witness(c, "vent");
      }
    }
    const { x, y } = this.ent(c);
    this.log("vent", `${c} ${this.hidden.has(c) ? "entered" : "left"} a vent`, {
      agent: c, action: this.hidden.has(c) ? "enter" : "exit", x, y,
    });
    return true;
  }

  /** ALT while hidden: jump to another vent. */
  ventTeleport(c: Colour): boolean {
    if (!this.isActiveImposter(c) || !this.hidden.has(c) || this.ventCd > 0) return false;
    const [x, y] = choice(this.rng, this.map.ventTeleports);
    const e = this.ent(c);
    e.x = x;
    e.y = y;
    // Some vent destinations sit inside furniture on the Tiled map; never leave the imposter
    // stuck in geometry where they cannot be seen but also cannot move.
    this.depenetrate(e);
    this.ventCd = 45;
    this.log("vent", `${c} switched vents`, { agent: c, action: "teleport", x: e.x, y: e.y });
    return true;
  }

  /** SPACE on the cafeteria emergency button. */
  pressEmergencyButton(c: Colour): "ok" | "cooldown" | "blocked" {
    const e = this.ent(c);
    const b = this.map.emergencyButton;
    if (!this.freeplay || this.phase !== "playing" || !e.alive || this.reactorCritical || this.hidden.has(c)) return "blocked";
    if (!overlap(e.x, e.y, b[0], b[1], b[2], b[3])) return "blocked";
    if (this.meetingCooldown > 0) return "cooldown";
    this.startMeeting(c);
    return "ok";
  }

  /** What SPACE would do right now for the human (used for the on-screen prompt). */
  humanPrompt(who: Colour | null = this.human): { kind: "emergency" | "vent" | "none"; label: string } {
    const c = who;
    if (!c || !this.ent(c).alive || this.phase !== "playing") return { kind: "none", label: "" };
    const e = this.ent(c);
    const b = this.map.emergencyButton;
    if (overlap(e.x, e.y, b[0], b[1], b[2], b[3])) return { kind: "emergency", label: "SPACE: Emergency meeting" };
    if (this.role(c) === "IMPOSTER" && (this.hidden.has(c) || this.onVent(c))) {
      return { kind: "vent", label: this.hidden.has(c) ? "SPACE: leave vent · ALT: next vent" : "SPACE: enter vent" };
    }
    return { kind: "none", label: "" };
  }

  taskCompleted(id: TaskId, who: Colour | null = this.human, positionTolerance = 0) {
    if (this.phase !== "playing" || !who || !this.entities.has(who)) return false;
    const ghost = !this.ent(who).alive;
    if (ghost && (!this.isHuman(who) || !this.ghosts.has(who))) return false;
    // Imposters have fake tasks: doing one must not count towards the crew's task win.
    if (this.role(who) === "IMPOSTER") {
      this.log("task", `Fake task done: ${id} (imposter)`, { id, fake: true, agent: who });
      return false;
    }
    if (!this.assignedTasks(who).includes(id) || this.completedTasks(who).has(id)) return false;
    if (ghost) {
      const { pos, radius } = taskDef(id);
      const { x, y } = this.ghosts.get(who)!;
      if (Math.hypot(x - pos[0], y - pos[1]) > radius + positionTolerance) return false;
    }
    this.completed.get(who)!.add(id);
    this.tasksDone++;
    if (ghost) {
      this.ghostCredits++;
      // The task name would reveal which station a ghost is standing at.
      this.log("task", `Crew task complete (${this.tasksDone}/${this.taskGoal})`);
    } else {
      for (const witness of this.aliveColours()) {
        if (witness === who || this.hidden.has(witness)) continue;
        if (this.dist(this.ent(witness), this.ent(who)) <= 200 && this.canSee(this.ent(witness), this.ent(who))) {
          const agent = this.agents.get(witness); if (agent instanceof SimpleAgent) agent.witness(who, "task");
        }
      }
      this.log("task", `Task complete: ${id} (${this.tasksDone}/${this.taskGoal})`, { id, agent: who });
    }
    this.checkWin();
    return true;
  }

  /** Called every playing tick when a human is in the match. */
  private stepFreeplay() {
    if (this.sabotageCd > 0 && !this.night && !this.reactorCritical) this.sabotageCd--;
    if (this.ventCd > 0) this.ventCd--;

    if (this.reactorCritical) {
      this.reactorTimer--;
      if (this.reactorTimer <= 0) {
        this.finish("IMPOSTER", "IMPOSTER WINS — the reactor melted down!");
        return;
      }
    }

    // AI imposters sabotage now and then (the human can't fix what they can't find)
    const aiImp = this.aliveColours().find((c) => this.role(c) === "IMPOSTER" && !this.isHuman(c));
    if (aiImp && this.sabotageCd <= 0 && !this.night && !this.reactorCritical && this.rng() < 1 / 2400) {
      if (this.rng() < 0.8) {
        this.night = true;
        this.log("sabotage", "Lights sabotaged!", { agent: aiImp, system: "lights" });
      } else {
        this.reactorCritical = true;
        this.reactorTimer = REACTOR_TICKS;
        this.aiReactorFix = true;
        this.log("sabotage", "REACTOR MELTDOWN in 20 seconds!", { agent: aiImp, system: "reactor" });
      }
      this.aiFixTimer = 0;
    }
    // AI crew repairs lights eventually; they only rescue the reactor if the human can't
    if (this.night || this.reactorCritical) {
      this.aiFixTimer++;
      const humanCanFix = [...this.humans].some((h) => this.ent(h).alive && this.role(h) === "CREW");
      const aiCrew = this.aliveColours().some((c) => this.role(c) === "CREW" && !this.isHuman(c));
      if (this.night && aiCrew && this.aiFixTimer > 60 * 25) {
        this.night = false;
        this.sabotageCd = SABOTAGE_COOLDOWN;
        this.aiFixTimer = 0;
        this.log("fixed", "The lights are back on.", { system: "lights" });
      } else if (this.reactorCritical && aiCrew && this.aiReactorFix && this.aiFixTimer > 60 * (humanCanFix ? 16 : 10)) {
        this.reactorCritical = false;
        this.sabotageCd = SABOTAGE_COOLDOWN;
        this.aiFixTimer = 0;
        this.log("fixed", "The crew stabilised the reactor.", { system: "reactor" });
      }
    }
  }

  private stepPlaying() {
    if (this.tick % 30 === 0) this.recordPositions();
    if (this.freeplay) this.stepFreeplay();
    if (this.phase !== "playing") return;
    this.stepGhosts();
    if (this.killCooldown > 0) this.killCooldown--;
    if (this.meetingCooldown > 0) this.meetingCooldown--;
    this.ticksSinceMeeting++;

    for (const c of this.aliveColours()) {
      // A previous actor may already have killed this player in the same tick.
      if (!this.ent(c).alive) continue;
      const act = this.isHuman(c) ? this.humanAction(c) : this.agentAction(c);
      if (this.winner) return; // A task may have completed while deciding.
      if (act.type === "MOVE") this.applyMove(c, act.data, act.maxDistance);
      else if (act.type === "KILL") {
        if (!this.tryKill(c, act.data)) this.applyMove(c, choice(this.rng, DIRECTIONS));
        if (this.winner) return;
      } else {
        const e = this.ent(c);
        e.vx = e.vy = 0;
        e.moving = false;
      }
    }

    this.stepPhysics();
    if (this.tick % 120 === 0) for (const c of this.aliveColours()) {
      if (this.humans.has(c)) continue;
      const agent = this.agents.get(c); if (!(agent instanceof SimpleAgent)) continue;
      const e = this.ent(c);
      const closest = TASKS.reduce((a,b) => Math.hypot(e.x-a.pos[0],e.y-a.pos[1]) < Math.hypot(e.x-b.pos[0],e.y-b.pos[1]) ? a : b);
      const room = Math.hypot(e.x-closest.pos[0],e.y-closest.pos[1]) < 250 ? closest.room : "the ship";
      const visible = this.aliveColours().filter(o => o !== c && !this.hidden.has(o) && this.dist(e,this.ent(o)) < 200 && this.canSee(e, this.ent(o)));
      agent.observeRoom(room, visible, this.tick);
    }
    this.checkBodyDetection();

    if (this.ticksSinceMeeting >= AUTO_MEETING_INTERVAL && this.phase === "playing" && this.meetingCooldown <= 0 && !this.reactorCritical) {
      const alive = this.aliveColours();
      if (alive.length) this.startMeeting(choice(this.rng, alive));
    }
    if (this.phase === "playing") this.checkWin();
  }

  // ---- online multiplayer: host snapshots / guest mirror ------------------------

  /** Full state for the relay. Participant views are filtered before delivery. */
  snapshot(includeGhosts = false): Snapshot {
    return {
      tick: this.tick, phase: this.phase, winner: this.winner, imposter: this.imposter,
      colours: this.allColours,
      humans: [...this.humans], spoken: [...this.spoken], taskGoal: this.taskGoal,
      ents: this.allColours.map((c) => {
        const e = this.ent(c);
        return [c, Math.round(e.x), Math.round(e.y), e.alive ? 1 : 0, e.facing, e.frame.up, e.frame.down, e.frame.left, e.frame.right, e.moving ? 1 : 0] as SnapEnt;
      }),
      bodies: this.deadBodies,
      ...(includeGhosts && {
        ghosts: Array.from(this.ghosts, ([c, g]) => [c, Math.round(g.x), Math.round(g.y), g.facing, g.moving]),
      }),
      killCooldown: this.killCooldown, meetingCooldown: this.meetingCooldown, sabotageCd: this.sabotageCd,
      meetingPhase: this.meetingPhase, meetingTimer: this.meetingTimer, meetingTrigger: this.meetingTrigger,
      votes: [...this.votes.entries()], dialogue: this.dialogueMessages,
      ejectTimer: this.ejectTimer, ejected: this.ejected,
      night: this.night, reactorCritical: this.reactorCritical, reactorTimer: this.reactorTimer,
      hidden: [...this.hidden], tasksDone: this.tasksDone, preGameTimer: this.preGameTimer,
      log: this.fullLog.length,
    };
  }

  applySnapshot(s: Snapshot) {
    this.allColours = s.colours;
    this.imposter = s.imposter;
    this.humans.clear();
    for (const c of s.humans) this.humans.add(c);
    this.spoken = new Set(s.spoken);
    this.mirroredTaskGoal = s.taskGoal;
    for (const c of [...this.entities.keys()]) if (!s.colours.includes(c)) { this.entities.delete(c); this.agents.delete(c); }
    for (const row of s.ents) {
      const [c, x, y, alive, facing, fu, fd, fl, fr, moving] = row;
      let e = this.entities.get(c);
      if (!e) {
        e = { colour: c, x, y, vx: 0, vy: 0, alive: true, facing, frame: { up: 0, down: 0, left: 0, right: 0 }, moving: false };
        this.entities.set(c, e);
      }
      e.x = x; e.y = y; e.alive = !!alive; e.facing = facing; e.moving = !!moving;
      e.frame = { up: fu, down: fd, left: fl, right: fr };
      e.vx = moving ? 1 : 0; e.vy = 0;
      const role: Role = c === s.imposter ? "IMPOSTER" : "CREW";
      const ag = this.agents.get(c);
      if (!ag) this.agents.set(c, new SimpleAgent(c, role, this.rng));
      else ag.role = role;
    }
    this.tick = s.tick; this.phase = s.phase; this.winner = s.winner;
    this.deadBodies = s.bodies;
    this.ghosts.clear();
    if (this.human && !this.ent(this.human).alive && s.ghosts) {
      for (const [c, x, y, facing, moving] of s.ghosts) {
        if (this.entities.get(c)?.alive === false) this.ghosts.set(c, { x, y, facing, moving });
      }
    }
    this.killCooldown = s.killCooldown; this.meetingCooldown = s.meetingCooldown; this.sabotageCd = s.sabotageCd;
    this.meetingPhase = s.meetingPhase; this.meetingTimer = s.meetingTimer; this.meetingTrigger = s.meetingTrigger;
    this.votes = new Map(s.votes); this.dialogueMessages = s.dialogue;
    this.ejectTimer = s.ejectTimer; this.ejected = s.ejected;
    this.night = s.night; this.reactorCritical = s.reactorCritical; this.reactorTimer = s.reactorTimer;
    this.hidden = new Set(s.hidden); this.tasksDone = s.tasksDone; this.preGameTimer = s.preGameTimer;
  }

  /** Guest side: feed events the host logged (sounds, match log, replay). */
  ingestEvents(evs: SimEvent[]) {
    for (const ev of evs) {
      this.eventLog.push(ev);
      this.fullLog.push(ev);
      if (this.eventLog.length > 200) this.eventLog.shift();
      this.onEvent?.(ev);
    }
  }

  /** Index of the next fullLog entry guests have not seen yet. */
  eventsSince(n: number): SimEvent[] {
    return this.fullLog.slice(n);
  }
}
