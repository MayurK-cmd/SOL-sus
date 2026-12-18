// Server-authoritative spectator matches.
//
// The server, not a viewer's browser, runs every AI match that is recorded on-chain: it picks the
// seed, steps the deterministic Sim at 60 Hz, writes the match to Solana itself (src/server/chain.ts,
// no HTTP hop and no API key in the browser) and streams redacted snapshots to viewers
// (/api/match/stream). Viewers only render what they receive.
//
// Fairness:
//  - Nobody knows the Imposter while bets are open, the server included. The pre-game countdown
//    runs on a placeholder match (it only shows the agents and the timer, which depend on the seed
//    alone). When it ends the server sends lock_game, which closes betting on-chain and asks
//    MagicBlock VRF to pick the Imposter; the match pauses until the VRF callback lands, then the
//    real match `new Sim(map, { seed, imposter })` takes over. finish_game rejects any other
//    Imposter. Without CHAIN_WRITER the pick is a local crypto-random draw instead.
//  - The seed comes from node:crypto and stays on the server until the match is over. Its
//    commitment sha256("solsus-seed:<seed>") is what create_game stores on-chain, and the seed is
//    published afterwards, so anyone can re-run `new Sim(map, { seed, imposter })` (imposter from
//    GameState on-chain) and check the winner and the replay hash (scripts/match-server-test.ts).
//  - The stream also withholds the Imposter until play starts: the snapshot's `imposter` is null
//    and the setup log line naming them is held back.
//
// Runs only on a long-lived Node host (`next start` / `next dev`), like the rest of the chain writer.
import { createHash, randomBytes, randomInt } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { FPS } from "~/engine/constants";
import { Sim, type MapData, type SimEvent, type Snapshot } from "~/engine/sim";
import { buildReplay } from "~/chain/replay";
import { chainEnabled, endOnChain, lockOnChain, startOnChain, tickOnChain } from "~/server/chain";

/** What viewers receive. `imposter` is null while bets are open. */
export type PublicSnapshot = Omit<Snapshot, "imposter"> & { imposter: Snapshot["imposter"] | null };

export interface MatchInfo {
  /** Increments per match on this server. */
  matchNo: number;
  status: "preparing" | "running" | "over";
  /** sha256("solsus-seed:<seed>") — published before the match, stored by create_game on-chain. */
  seedCommit: string;
  /** Revealed once the match is over. */
  seed: number | null;
  /** On-chain game id when the match is recorded. */
  chainGameId: number | null;
  chainStatus: string;
  winner: "CREW" | "IMPOSTER" | null;
  /** Revealed once the match is over (also on-chain in GameState after the VRF callback). */
  imposter: string | null;
  /** How the Imposter was picked: MagicBlock VRF on-chain, or a local draw when not recording. */
  imposterSource: "vrf" | "local" | null;
  replayHash: string | null;
  startedAt: number;
}

export type StreamMsg =
  | { t: "match"; info: MatchInfo }
  | { t: "snap"; s: PublicSnapshot }
  | { t: "ev"; ev: SimEvent[] };

const TICK_KINDS: Partial<Record<SimEvent["kind"], string>> = { kill: "KILL", meeting: "MEETING_START", vote: "VOTE", eject: "EJECT" };
const SNAP_EVERY = 3; // ticks: 20 Hz snapshots, like the online mode
const isSecret = (e: SimEvent) => e.kind === "info" && e.text.startsWith("Imposter:");

export const seedCommitment = (seed: number) => createHash("sha256").update(`solsus-seed:${seed}`).digest("hex");

export interface MatchHostOptions {
  /** false: step as fast as possible (tests). */
  realtime?: boolean;
  /** Record on Solana. Defaults to CHAIN_WRITER=1. */
  chain?: boolean;
  /** Pause between matches, ms. */
  intermissionMs?: number;
  /** Keep starting matches with nobody watching (MATCH_ALWAYS_ON=1). Chain writes cost SOL. */
  alwaysOn?: boolean;
  /** Fixed seed (tests only). */
  seed?: number;
  map?: MapData;
  /** Override the Imposter pick at the lock (tests only). */
  pickImposter?: (colours: string[]) => Promise<string>;
}

export class MatchHost {
  info: MatchInfo | null = null;
  sim: Sim | null = null;
  /** Last finished match, for /api/match/replay. */
  lastReplay: { info: MatchInfo; events: unknown[] } | null = null;

  private subs = new Set<(m: StreamMsg) => void>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private nextTimer: ReturnType<typeof setTimeout> | null = null;
  private sentEv = 0;
  private held: SimEvent[] = [];
  private lastSnapTick = -SNAP_EVERY;
  private chainQ: Promise<unknown> = Promise.resolve();
  private chainFailed = false;
  private running = false;
  private currentSeed: number | null = null;
  private map: MapData | null = null;
  /** Set while the match is paused at the end of the betting window, waiting for the Imposter. */
  private locking: Promise<void> | null = null;
  private imposterPicked = false;
  private readonly opts: Required<Omit<MatchHostOptions, "seed" | "map" | "pickImposter">> &
    Pick<MatchHostOptions, "seed" | "map" | "pickImposter">;

  constructor(opts: MatchHostOptions = {}) {
    this.opts = {
      realtime: opts.realtime ?? true,
      chain: opts.chain ?? chainEnabled(),
      intermissionMs: opts.intermissionMs ?? Number(process.env.MATCH_INTERMISSION_MS ?? 15_000),
      alwaysOn: opts.alwaysOn ?? process.env.MATCH_ALWAYS_ON === "1",
      seed: opts.seed,
      map: opts.map,
      pickImposter: opts.pickImposter,
    };
  }

  /** Start the match loop if it is idle. */
  ensureRunning() {
    if (this.running) return;
    this.running = true;
    void this.runMatch();
  }

  /** Register a viewer; it immediately gets the current match, snapshot and recent log. */
  subscribe(fn: (m: StreamMsg) => void): () => void {
    this.subs.add(fn);
    if (this.info) fn({ t: "match", info: this.info });
    if (this.sim) {
      fn({ t: "snap", s: this.publicSnapshot(this.sim) });
      const recent = this.sim.fullLog.slice(0, this.sentEv).filter((e) => !this.redacting() || !isSecret(e)).slice(-60);
      if (recent.length) fn({ t: "ev", ev: recent });
    }
    this.ensureRunning();
    return () => this.subs.delete(fn);
  }

  get viewers() {
    return this.subs.size;
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    if (this.nextTimer) clearTimeout(this.nextTimer);
    this.timer = this.nextTimer = null;
    this.running = false;
  }

  /** Resolves when chain writes queued so far are done (tests, shutdown). */
  flushChain() {
    return this.chainQ;
  }

  private emit(m: StreamMsg) {
    for (const fn of this.subs) {
      try {
        fn(m);
      } catch {
        this.subs.delete(fn);
      }
    }
  }

  private redacting() {
    return this.sim?.phase === "pregame" || !this.imposterPicked;
  }

  publicSnapshot(s: Sim): PublicSnapshot {
    const snap = s.snapshot();
    return this.redacting() ? { ...snap, imposter: null } : snap;
  }

  private setInfo(patch: Partial<MatchInfo>) {
    this.info = { ...this.info!, ...patch };
    this.emit({ t: "match", info: this.info });
  }

  private chain(label: string, fn: () => Promise<unknown>) {
    this.chainQ = this.chainQ.then(async () => {
      if (this.chainFailed) return;
      try {
        await fn();
      } catch (e) {
        this.chainFailed = true;
        this.setInfo({ chainStatus: `chain ${label} failed: ${e instanceof Error ? e.message : String(e)}` });
      }
    });
  }

  private loadMap(): MapData {
    return this.opts.map ?? JSON.parse(readFileSync(join(process.cwd(), "public", "data", "map.json"), "utf8"));
  }

  private async runMatch() {
    const seed = this.opts.seed ?? randomBytes(4).readUInt32LE(0);
    this.currentSeed = seed; // private until the match is over
    const seedCommit = seedCommitment(seed);
    this.map = this.loadMap();
    // Placeholder for the betting window: same agents and spawns as the real match (seed only),
    // but its Imposter is never used or shown. The real one is picked at the lock.
    const sim = new Sim(this.map, { seed, onEvent: (e) => this.onEvent(e) });
    this.sim = sim;
    this.imposterPicked = false;
    this.locking = null;
    this.sentEv = 0;
    this.held = [];
    this.lastSnapTick = -SNAP_EVERY;
    this.chainQ = Promise.resolve();
    this.chainFailed = false;
    this.info = {
      matchNo: (this.info?.matchNo ?? 0) + 1,
      status: "preparing",
      seedCommit,
      seed: null,
      chainGameId: null,
      chainStatus: this.opts.chain ? "creating game + markets on-chain…" : "not recorded on-chain (CHAIN_WRITER off)",
      winner: null,
      imposter: null,
      imposterSource: null,
      replayHash: null,
      startedAt: Date.now(),
    };
    this.emit({ t: "match", info: this.info });
    this.emit({ t: "snap", s: this.publicSnapshot(sim) });

    // Markets must exist before the betting window opens, so the match waits for them.
    if (this.opts.chain) {
      try {
        const r = await startOnChain(sim.allColours, seedCommit);
        this.setInfo({ chainGameId: r.gameId, chainStatus: `game ${r.gameId} live (${Object.keys(r.markets).length} markets)` });
      } catch (e) {
        this.chainFailed = true;
        this.setInfo({ chainStatus: `chain start failed: ${e instanceof Error ? e.message : String(e)}` });
      }
    }
    this.setInfo({ status: "running" });

    if (!this.opts.realtime) {
      while (this.sim!.phase !== "over") {
        if (this.locking) await this.locking;
        this.advance(1);
      }
      return;
    }
    let last = process.hrtime.bigint();
    let acc = 0;
    this.timer = setInterval(() => {
      const now = process.hrtime.bigint();
      acc += Math.min(0.25, Number(now - last) / 1e9);
      last = now;
      let n = 0;
      while (acc >= 1 / FPS && n < 15) {
        acc -= 1 / FPS;
        n++;
      }
      if (n) this.advance(n);
    }, 1000 / FPS);
  }

  private advance(ticks: number) {
    if (this.locking) return; // paused at the end of the betting window
    const sim = this.sim!;
    for (let i = 0; i < ticks && sim.phase !== "over"; i++) {
      // stop one tick before the pre-game would flip to play, and lock + pick the Imposter first
      if (!this.imposterPicked && (sim.phase !== "pregame" || sim.preGameTimer >= sim.preGameTicks - 1)) {
        this.beginLock();
        break;
      }
      sim.step();
    }
    this.flushEvents();
    if (sim.tick - this.lastSnapTick >= SNAP_EVERY || sim.phase === "over") {
      this.lastSnapTick = sim.tick;
      this.emit({ t: "snap", s: this.publicSnapshot(sim) });
    }
    if (sim.phase === "over" && this.info?.status !== "over") void this.finish();
  }

  /** Close betting, get the Imposter (VRF when recording), then swap in the real match. */
  private beginLock() {
    const placeholder = this.sim!;
    this.locking = (async () => {
      const { imposter: picked, source } = await this.pickImposter(placeholder.allColours);
      const imposter = placeholder.allColours.find((c) => c === picked);
      if (!imposter) throw new Error(`picked Imposter ${picked} is not an agent in this match`);
      const real = new Sim(this.map!, { seed: this.currentSeed!, imposter, onEvent: (e) => this.onEvent(e) });
      if (real.allColours.join() !== placeholder.allColours.join() || real.imposter !== imposter) {
        throw new Error("real match does not line up with the placeholder"); // would mean the sim is not deterministic
      }
      real.preGameTimer = placeholder.preGameTimer;
      this.sim = real;
      this.held = []; // the placeholder's own "Imposter:" line is discarded, never sent
      this.sentEv = 1; // "Match started" was already streamed by the placeholder
      this.imposterPicked = true;
      // flush now, while still pre-game, so the real "Imposter:" line is held until trading_locked
      this.flushEvents();
      this.setInfo({ imposterSource: source });
    })()
      .catch((e) => {
        // cannot happen unless the sim stops being deterministic; end the match loop loudly
        this.setInfo({ chainStatus: `match aborted: ${e instanceof Error ? e.message : String(e)}` });
        this.stop();
      })
      .finally(() => {
        this.locking = null;
      });
  }

  private async pickImposter(colours: string[]): Promise<{ imposter: string; source: "vrf" | "local" }> {
    if (this.opts.pickImposter) return { imposter: await this.opts.pickImposter(colours), source: "local" };
    const gameId = this.info?.chainGameId;
    if (this.opts.chain && gameId != null && !this.chainFailed) {
      this.setInfo({ chainStatus: `game ${gameId}: betting locked, MagicBlock VRF picking the Imposter…` });
      await this.chainQ;
      try {
        const imposter = await lockOnChain(gameId);
        this.setInfo({ chainStatus: `game ${gameId}: bets closed, Imposter picked by MagicBlock VRF` });
        return { imposter, source: "vrf" };
      } catch (e) {
        this.chainFailed = true;
        this.setInfo({ chainStatus: `chain lock failed (${e instanceof Error ? e.message : String(e)}); match continues unrecorded` });
      }
    }
    return { imposter: colours[randomInt(colours.length)], source: "local" };
  }

  /** Stream new log entries; the Imposter line is held back until the betting window closes. */
  private flushEvents() {
    const sim = this.sim!;
    const fresh = sim.fullLog.slice(this.sentEv);
    this.sentEv = sim.fullLog.length;
    const out: SimEvent[] = [];
    for (const e of fresh) {
      if (this.redacting() && isSecret(e)) this.held.push(e);
      else out.push(e);
      // release the held line right after the lock, so it never precedes it
      if (e.kind === "trading_locked") out.push(...this.held.splice(0));
    }
    if (!this.redacting() && this.held.length) out.push(...this.held.splice(0));
    if (out.length) this.emit({ t: "ev", ev: out });
  }

  private onEvent(e: SimEvent) {
    const type = TICK_KINDS[e.kind];
    if (!type || !this.opts.chain) return;
    const d = (e.data ?? {}) as Record<string, unknown>;
    const agent = String(d.killer ?? d.trigger ?? d.voter ?? d.ejected ?? "");
    this.chain("tick", async () => {
      if (this.info?.chainGameId != null) await tickOnChain(this.info.chainGameId, type, agent, d);
    });
  }

  private async finish() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    const sim = this.sim!;
    const r = await buildReplay(sim);
    const winner = sim.winner as "CREW" | "IMPOSTER";
    this.setInfo({ status: "over", winner, imposter: sim.imposter, replayHash: r.hash, seed: this.currentSeed });
    this.lastReplay = { info: this.info!, events: r.events };

    if (this.opts.chain && this.info!.chainGameId != null) {
      const gameId = this.info!.chainGameId;
      this.chain("end", async () => {
        this.setInfo({ chainStatus: "settling markets (finish → commit → resolve)…" });
        const j = await endOnChain(gameId, winner, sim.imposter, sim.aliveColours(), r.hash);
        this.setInfo({ chainStatus: `game ${gameId} settled, ${j.resolved} markets resolved` });
        this.lastReplay = { info: this.info!, events: r.events };
      });
    }
    await this.chainQ;

    if (!this.opts.realtime) {
      this.running = false;
      return;
    }
    this.nextTimer = setTimeout(() => {
      this.nextTimer = null;
      if (this.subs.size > 0 || this.opts.alwaysOn) void this.runMatch();
      else this.running = false; // idle until the next viewer subscribes
    }, this.opts.intermissionMs);
  }
}

// One host per server process (survives Next dev hot reloads).
const g = globalThis as unknown as { __matchHost?: MatchHost };
export const matchHost = () => (g.__matchHost ??= new MatchHost());
