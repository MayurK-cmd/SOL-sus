// Headless port of game/autonomous_game.py (+ the bits of game.py it relies on:
// map obstacles, spawn points, sprite physics). No DOM access in here.
import {
  AUTO_MEETING_INTERVAL, BODY_DETECT_RANGE, COLOURS, Colour, DIRECTIONS, DT, EJECT_TICKS,
  KILL_COOLDOWN, KILL_RANGE, MAX_GAME_TICKS, MEETING_ALERT_TICKS, MEETING_COOLDOWN,
  MEETING_DIALOGUE_TICKS, MEETING_VOTE_TICKS, PLAYER_SPEED, PRE_GAME_TRADING_TICKS, SPRITE_H,
  SPRITE_W, Direction,
} from "./constants";
import { Action, AgentController, Observation, Role, SimpleAgent } from "./agents";
import { Rng, choice, mulberry32, shuffle } from "./rng";

export interface MapData {
  pixelWidth: number;
  pixelHeight: number;
  walls: [number, number, number, number][]; // x, y, w, h
  botSpawns: [number, number][];
  playerSpawns: [number, number][];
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

export type Phase = "pregame" | "playing" | "meeting" | "eject" | "over";
export type Winner = "CREW" | "IMPOSTER" | null;
export type SimEventKind =
  | "start" | "kill" | "meeting" | "speak" | "vote" | "eject" | "win" | "info" | "trading_locked";

export interface SimEvent {
  tick: number;
  kind: SimEventKind;
  text: string;
  data?: Record<string, unknown>;
}

export interface HumanInput {
  left: boolean;
  right: boolean;
  up: boolean;
  down: boolean;
  kill: boolean;
}

export interface SimOptions {
  seed?: number;
  /** Colour the player controls; omit for spectator-only (autonomous) mode. */
  human?: Colour | null;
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

export class Sim {
  readonly rng: Rng;
  readonly map: MapData;
  readonly human: Colour | null;
  readonly onEvent?: (e: SimEvent) => void;

  entities = new Map<Colour, Entity>();
  agents = new Map<Colour, AgentController>();
  allColours: Colour[] = [];
  imposter!: Colour;

  phase: Phase = "playing";
  tick = 0;
  winner: Winner = null;

  deadBodies: { x: number; y: number; colour: Colour }[] = [];
  killCooldown = 0;
  meetingCooldown = 0;
  ticksSinceMeeting = 0;

  meetingPhase: 0 | 1 | 2 = 0;
  meetingTimer = 0;
  meetingTrigger: Colour | null = null;
  votes = new Map<Colour, Colour | null>();
  dialogueOrder: Colour[] = [];
  dialogueMessages: { colour: Colour; text: string }[] = [];
  spoken = new Set<Colour>();

  ejectTimer = 0;
  ejected: Colour | null = null;

  preGameTimer = 0;
  preGameTicks: number;

  eventLog: SimEvent[] = [];
  input: HumanInput = { left: false, right: false, up: false, down: false, kill: false };
  private killLatch = false;

  constructor(map: MapData, opts: SimOptions = {}) {
    this.map = map;
    this.rng = mulberry32(opts.seed ?? (Math.random() * 2 ** 32) >>> 0);
    this.human = opts.human ?? null;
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

    // 10 bot spawn objects each get a random colour; the Red bot is removed and
    // Red becomes the camera-target "player" at a cafeteria spawn point.
    const spawnColours = shuffle(r, [...COLOURS]);
    this.map.botSpawns.forEach(([x, y], i) => {
      const c = spawnColours[i];
      if (!c || c === "Red") return;
      this.entities.set(c, mk(c, x, y, choice(r, ["left", "right", "down", "up"] as const)));
    });
    const [px, py] = choice(r, this.map.playerSpawns);
    this.entities.set("Red", mk("Red", px, py, "down"));

    this.allColours = ["Red", ...[...this.entities.keys()].filter((c) => c !== "Red")];
    this.imposter = choice(r, this.allColours);

    for (const c of this.allColours) {
      const role: Role = c === this.imposter ? "IMPOSTER" : "CREW";
      this.agents.set(c, new SimpleAgent(c, role, r));
    }

    if (this.preGameTicks > 0) this.phase = "pregame";
    this.log("start", `Match started — ${this.allColours.length} agents`);
    this.log("info", `Imposter: ${this.imposter}`);
  }

  // ---- helpers ------------------------------------------------------------

  log(kind: SimEventKind, text: string, data?: Record<string, unknown>) {
    const e: SimEvent = { tick: this.tick, kind, text, data };
    this.eventLog.push(e);
    if (this.eventLog.length > 200) this.eventLog.shift();
    this.onEvent?.(e);
  }

  ent(c: Colour) {
    return this.entities.get(c)!;
  }
  role(c: Colour): Role {
    return this.agents.get(c)!.role;
  }
  aliveColours(): Colour[] {
    return this.allColours.filter((c) => this.ent(c).alive);
  }
  private dist(a: Entity, b: Entity) {
    return Math.hypot(a.x - b.x, a.y - b.y);
  }
  private isHuman(c: Colour) {
    return this.human === c;
  }

  observation(c: Colour): Observation {
    const e = this.ent(c);
    const alive = this.aliveColours();
    const nearby = alive.filter((o) => o !== c && this.dist(e, this.ent(o)) <= KILL_RANGE);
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

  private applyMove(c: Colour, dir: Direction | "") {
    const e = this.ent(c);
    e.vx = 0;
    e.vy = 0;
    e.moving = true;
    const f = dir === "LEFT" ? "left" : dir === "RIGHT" ? "right" : dir === "UP" ? "up" : dir === "DOWN" ? "down" : null;
    if (!f) {
      e.moving = false;
      return;
    }
    if (f === "left") e.vx = -PLAYER_SPEED;
    if (f === "right") e.vx = PLAYER_SPEED;
    if (f === "up") e.vy = -PLAYER_SPEED;
    if (f === "down") e.vy = PLAYER_SPEED;
    e.facing = f;
    e.frame[f] = (e.frame[f] + 1) % frameCount(e.colour, f);
  }

  private firstWallHit(x: number, y: number) {
    for (const w of this.map.walls) if (overlap(x, y, w[0], w[1], w[2], w[3])) return w;
    return null;
  }

  private stepPhysics() {
    for (const e of this.entities.values()) {
      e.x += e.vx * DT;
      e.y += e.vy * DT;
      // x axis
      let hit = this.firstWallHit(e.x, e.y);
      if (hit) {
        if (e.vx > 0) e.x = hit[0] - SPRITE_W;
        if (e.vx < 0) e.x = hit[0] + hit[2];
        e.vx = 0;
      }
      // y axis
      hit = this.firstWallHit(e.x, e.y);
      if (hit) {
        if (e.vy > 0) e.y = hit[1] - SPRITE_H;
        if (e.vy < 0) e.y = hit[1] + hit[3];
        e.vy = 0;
      }
      // The Tiled map has no boundary walls on its outer edge, so the Python game
      // lets agents wander off into the void; keep them inside the map here.
      e.x = Math.max(0, Math.min(this.map.pixelWidth - SPRITE_W, e.x));
      e.y = Math.max(0, Math.min(this.map.pixelHeight - SPRITE_H, e.y));
    }
  }

  // ---- kill / meeting / win ----------------------------------------------

  tryKill(killerC: Colour, victimC: Colour): boolean {
    const killer = this.ent(killerC);
    const victim = this.ent(victimC);
    if (!victim.alive || !killer.alive || this.role(killerC) !== "IMPOSTER" || this.killCooldown > 0) return false;
    if (this.dist(killer, victim) > KILL_RANGE) return false;
    victim.alive = false;
    victim.vx = victim.vy = 0;
    victim.moving = false;
    this.deadBodies.push({ x: victim.x, y: victim.y, colour: victimC });
    this.killCooldown = KILL_COOLDOWN;
    this.log("kill", `${killerC} killed ${victimC}!`, { killer: killerC, victim: victimC });
    return true;
  }

  startMeeting(trigger: Colour) {
    if (this.phase === "meeting" || this.meetingCooldown > 0) return;
    this.phase = "meeting";
    this.meetingPhase = 0;
    this.meetingTimer = 0;
    this.meetingTrigger = trigger;
    this.votes = new Map();
    this.dialogueOrder = shuffle(this.rng, this.aliveColours());
    this.dialogueMessages = [];
    this.spoken = new Set();
    this.agents.forEach((a) => a.resetVote());
    this.allColours.forEach((c) => {
      const e = this.ent(c);
      e.vx = e.vy = 0;
      e.moving = false;
    });
    this.log("meeting", `Meeting called by ${trigger}!`, { trigger, body: this.deadBodies.length > 0 });
  }

  /** Human clicked a candidate (or null for skip) during the voting phase. */
  humanVote(target: Colour | null) {
    if (!this.human || this.phase !== "meeting" || this.meetingPhase !== 2) return;
    if (!this.ent(this.human).alive || this.votes.has(this.human)) return;
    this.votes.set(this.human, target);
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
      const e = this.ent(ejected);
      e.alive = false;
      e.vx = e.vy = 0;
      const imp = this.role(ejected) === "IMPOSTER";
      this.log("eject", `${ejected} was ejected! ${imp ? "They were the Imposter!" : "They were NOT the Imposter."}`, {
        ejected, wasImposter: imp,
      });
    } else {
      this.phase = "playing";
      this.log("info", "No one was ejected (tie or skip).");
    }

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
    if (!this.deadBodies.length || this.phase === "meeting" || this.meetingCooldown > 0) return;
    for (const c of this.aliveColours()) {
      if (this.role(c) === "IMPOSTER") continue;
      const e = this.ent(c);
      for (const b of this.deadBodies) {
        if (Math.hypot(e.x - b.x, e.y - b.y) <= BODY_DETECT_RANGE) {
          this.startMeeting(c);
          return;
        }
      }
    }
  }

  private checkWin(): boolean {
    const alive = this.aliveColours();
    const crew = alive.filter((c) => this.role(c) === "CREW");
    const imps = alive.filter((c) => this.role(c) === "IMPOSTER");
    if (!imps.length) return this.finish("CREW", "CREW WINS — the imposter was eliminated!");
    if (imps.length >= crew.length) return this.finish("IMPOSTER", "IMPOSTER WINS — crew is outnumbered!");
    return false;
  }

  private finish(w: "CREW" | "IMPOSTER", msg: string) {
    this.phase = "over";
    this.winner = w;
    this.log("win", msg, { winner: w, imposter: this.imposter, alive: this.aliveColours() });
    return true;
  }

  // ---- main step (one 1/60 s tick) ---------------------------------------

  step() {
    if (this.phase === "over") return;

    if (this.phase === "pregame") {
      this.preGameTimer++;
      if (this.preGameTimer >= this.preGameTicks) {
        this.phase = "playing";
        this.log("trading_locked", "TRADING LOCKED — GAME STARTING!");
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
      for (const c of this.dialogueOrder) {
        if (!this.spoken.has(c) && this.ent(c).alive) {
          const act = this.agents.get(c)!.getAction(this.observation(c));
          if (act.type === "SPEAK") {
            this.dialogueMessages.push({ colour: c, text: act.data });
            this.spoken.add(c);
            this.log("speak", `[${c}]: ${act.data}`, { agent: c, message: act.data });
            break; // one speaker per tick
          }
        }
      }
      const alive = this.aliveColours();
      if (alive.every((c) => this.spoken.has(c)) || this.meetingTimer >= MEETING_DIALOGUE_TICKS) {
        this.meetingPhase = 2;
        this.meetingTimer = 0;
        this.log("info", "Voting phase started...");
      }
    } else {
      for (const c of this.aliveColours()) {
        if (this.votes.has(c) || this.isHuman(c)) continue; // humans vote by clicking
        const act = this.agents.get(c)!.getAction(this.observation(c));
        if (act.type === "VOTE") this.votes.set(c, act.data);
      }
      const alive = this.aliveColours();
      if (alive.every((c) => this.votes.has(c)) || this.meetingTimer >= MEETING_VOTE_TICKS) this.endMeeting();
    }
  }

  private humanAction(c: Colour): Action {
    const i = this.input;
    if (i.kill && !this.killLatch && this.role(c) === "IMPOSTER" && this.killCooldown <= 0) {
      this.killLatch = true;
      const e = this.ent(c);
      let best: Colour | null = null;
      let bestD = Infinity;
      for (const o of this.aliveColours()) {
        if (o === c) continue;
        const d = this.dist(e, this.ent(o));
        if (d <= KILL_RANGE && d < bestD) {
          best = o;
          bestD = d;
        }
      }
      if (best) return { type: "KILL", data: best };
    }
    if (!i.kill) this.killLatch = false;
    // Original player movement: one axis at a time, left/right take priority.
    if (i.left) return { type: "MOVE", data: "LEFT" };
    if (i.right) return { type: "MOVE", data: "RIGHT" };
    if (i.up) return { type: "MOVE", data: "UP" };
    if (i.down) return { type: "MOVE", data: "DOWN" };
    return { type: "NONE" };
  }

  private stepPlaying() {
    if (this.killCooldown > 0) this.killCooldown--;
    if (this.meetingCooldown > 0) this.meetingCooldown--;
    this.ticksSinceMeeting++;

    for (const c of this.aliveColours()) {
      const act = this.isHuman(c) ? this.humanAction(c) : this.agents.get(c)!.getAction(this.observation(c));
      if (act.type === "MOVE") this.applyMove(c, act.data);
      else if (act.type === "KILL") {
        if (!this.tryKill(c, act.data)) this.applyMove(c, choice(this.rng, DIRECTIONS));
      } else {
        const e = this.ent(c);
        e.vx = e.vy = 0;
        e.moving = false;
      }
    }

    this.stepPhysics();
    this.checkBodyDetection();

    if (this.ticksSinceMeeting >= AUTO_MEETING_INTERVAL && this.phase === "playing" && this.meetingCooldown <= 0) {
      const alive = this.aliveColours();
      if (alive.length) this.startMeeting(choice(this.rng, alive));
    }
    if (this.phase === "playing") this.checkWin();
  }
}
