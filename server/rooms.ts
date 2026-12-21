import { randomInt, randomUUID } from "node:crypto";
import type WebSocket from "ws";
import type { MapData, SimEvent, Snapshot } from "../src/engine/sim";
import { COLOURS, FPS, type Colour } from "../src/engine/constants";
import { CrewLobby } from "../src/engine/crew-lobby";
import type { LiveMatch, LobbyPlayer } from "../src/net/room";
import { playerEvent } from "../src/engine/public-events";
import { Match, type MatchRecord } from "./match";
import { LiveMarkets } from "./live-markets";
import { RollupMatches } from "./rollup-match";

export const PUBLIC_MATCH = "spectate";
export const GRACE_MS = 90_000;

interface Seat {
  id: number;
  name: string;
  colour: Colour | null;
  token: string;
  expires: number;
  peer?: Peer;
}

// Only peers with a dead seat may receive the additional positions. Keep
// these snapshots separate even after the Imposter has been revealed.
interface BroadcastFrame {
  public?: Snapshot;
  dead?: Snapshot;
}

export interface SavedRoom {
  code: string;
  maxPlayers: number;
  seats: Omit<Seat, "peer">[];
  host: number;
  nextId: number;
  game?: MatchRecord;
  listed?: boolean;
  savedAt: number;
}

export class Peer {
  room?: GameRoom;
  seat?: Seat;
  matchOnly = false;
  alive = true;
  // A ready vote belongs to this connection, never to a saved seat.
  ready = false;
  cursor = 0;
  constructor(readonly socket: WebSocket) {}
  send(message: object) {
    if (this.socket.readyState === 1) this.socket.send(JSON.stringify(message));
  }
  error(error: string, code?: string) {
    this.send({ t: "error", error, code });
  }
}

/** A player has a persistent seat. A spectator only has a subscription. */
export class GameRoom {
  host = 0;
  private nextId = 1;
  readonly seats = new Map<number, Seat>();
  readonly watchers = new Set<Peer>();
  private crew?: CrewLobby;
  private hostOptions = { llm: false, listed: false };
  private game?: Match;
  private finalSent = false;
  private lastBroadcast = 0;
  private listed = false;
  private marketReady = false;
  private marketDone = false;
  // MagicBlock: the match's GameState on an Ephemeral Rollup, its VRF seed and Magic Action settlement.
  private readonly rollup?: RollupMatches;
  private rollupOpen = false;
  private seeded = false;
  private marketBusy = false;
  private marketRetryAt = 0;
  private marketHeartbeatAt = 0;

  constructor(readonly code: string, readonly maxPlayers: number, private map: MapData,
              private persist: (room: GameRoom) => void, private remove: (room: GameRoom) => void,
              private markets?: LiveMarkets) {
    if (markets && process.env.MAGICBLOCK_ROLLUP !== "0") this.rollup = new RollupMatches(markets);
    if (code !== PUBLIC_MATCH) this.crew = new CrewLobby(randomInt(2 ** 32));
  }

  restore(saved: SavedRoom) {
    this.host = saved.host;
    this.nextId = saved.nextId;
    this.listed = saved.listed === true || this.code === PUBLIC_MATCH;
    for (const seat of saved.seats) {
      seat.expires ||= saved.savedAt + GRACE_MS;
      seat.colour ??= null; // Checkpoints from before colour selection.
      this.seats.set(seat.id, seat);
    }
    if (saved.game) {
      this.crew = undefined;
      this.game = Match.restore(this.map, saved.game);
      this.finalSent = this.game.sim.phase === "over" && !this.markets;
      this.lastBroadcast = this.game.record.steps;
    } else this.refreshRoster();
  }

  save(): SavedRoom {
    return {
      code: this.code, maxPlayers: this.maxPlayers, host: this.host, nextId: this.nextId,
      seats: [...this.seats.values()].map(({ id, name, colour, token, expires }) => ({ id, name, colour, token, expires })),
      game: this.game?.save(), listed: this.listed, savedAt: Date.now(),
    };
  }

  join(peer: Peer, name: string) {
    if (this.game) return peer.error("Match already started");
    if (this.seats.size >= this.maxPlayers) return peer.error("Room is full");
    const seat = { id: this.nextId++, name, colour: null, token: randomUUID(), expires: 0 };
    this.seats.set(seat.id, seat);
    this.host ||= seat.id;
    this.attach(peer, seat);
  }

  resume(peer: Peer, token: string) {
    const seat = [...this.seats.values()].find(s => s.token === token);
    if (!seat || (seat.expires && seat.expires <= Date.now())) return peer.error("Seat expired", "resume-invalid");
    if (seat.peer) {
      const previous = seat.peer;
      previous.room = undefined;
      previous.seat = undefined;
      previous.send({ t: "closed", reason: "Your seat was resumed in another tab." });
      previous.socket.close();
      if (this.game) this.game.release(this.game.record.assign[seat.id]);
    }
    this.attach(peer, seat);
  }

  private attach(peer: Peer, seat: Seat) {
    peer.room = this;
    peer.seat = seat;
    seat.peer = peer;
    seat.expires = 0;
    if (!this.seats.get(this.host)?.peer) this.host = seat.id;
    this.refreshRoster();
    this.persist(this);
    peer.send({ t: this.host === seat.id ? "created" : "joined", room: this.code,
      token: seat.token, host: this.host, hostId: this.host, id: seat.id });
    this.lobby();
    if (this.game) this.initial(peer, this.game);
  }

  private *audience() {
    for (const seat of this.seats.values()) if (seat.peer) yield seat.peer;
    yield* this.watchers;
  }

  // A changed seat list requires fresh votes. Switching colours only
  // withdraws the vote of the player who switched.
  private refreshRoster(colourChange?: Peer) {
    if (!this.crew) return;
    if (colourChange) colourChange.ready = false;
    else {
      for (const { peer } of this.seats.values()) if (peer) peer.ready = false;
    }
    this.crew.setPlayers([...this.seats.values()]);
  }

  private everyoneReady() {
    for (const { peer } of this.seats.values()) {
      if (!peer?.ready || peer.socket.readyState !== 1) return false;
    }
    return this.seats.size > 0;
  }

  private lobby() {
    const players: LobbyPlayer[] = [...this.seats.values()].map(s => ({
      id: s.id, host: s.id === this.host, name: s.name, colour: s.colour, connected: !!s.peer, ready: !!s.peer?.ready,
    }));
    const update = { t: "lobby", players, maxPlayers: this.maxPlayers, started: !!this.game, ...this.crew?.view() };
    for (const p of this.audience()) {
      if (!p.matchOnly) p.send(update);
    }
  }

  /** The public directory describes one round, never its invite code or player names. */
  liveMatch(): LiveMatch | undefined {
    if (!this.game || !this.listed) return;
    const { sim, record } = this.game;
    if (sim.phase === "over") return;
    return {
      matchId: record.id, phase: sim.phase, humans: sim.humans.size,
      alive: sim.aliveColours().length, total: sim.allColours.length,
      seconds: sim.phase === "pregame" ? Math.ceil((sim.preGameTicks - sim.preGameTimer) / FPS) : Math.floor(sim.tick / FPS),
    };
  }

  watch(peer: Peer, matchOnly: boolean) {
    peer.room = this;
    peer.matchOnly = matchOnly;
    this.watchers.add(peer);
    if (this.game) this.initial(peer, this.game);
    else this.lobby();
  }

  startAI() {
    if (this.code === PUBLIC_MATCH && !this.game) this.start(true, true);
  }

  private start(llm: boolean, listed: boolean) {
    // Reuse the staged colours and cast, including random picks.
    this.game = Match.create(this.map, [...this.seats.keys()], llm, this.crew?.assign, this.crew?.seed);
    this.crew = undefined;
    this.listed = listed;
    this.finalSent = false;
    this.marketReady = false;
    this.marketDone = false;
    this.rollupOpen = false;
    this.seeded = false;
    this.marketBusy = false;
    this.marketRetryAt = 0;
    this.lastBroadcast = 0;
    this.persist(this);
    if (this.seats.size) this.lobby();
    for (const p of this.audience()) this.initial(p, this.game);
  }

  private initial(p: Peer, game: Match) {
    const { id: matchId, assign } = game.record;
    const c = p.seat && assign[p.seat.id];
    p.cursor = 0;
    p.send({ t: "bcast", kind: "start", matchId, assign, marketAuthority: this.markets?.signer.publicKey.toBase58(), room: p.matchOnly ? undefined : this.code,
      assigned: c ? game.sim.assignedTasks(c) : undefined, done: c ? [...game.sim.completedTasks(c)] : [], hasGasCan: !!c && game.gas.has(c) });
    this.publish(p, game, {}, true);
  }

  private publish(p: Peer, game: Match, frame: BroadcastFrame, initial = false) {
    const { sim, record } = game;
    const over = sim.phase === "over";
    const c = p.seat ? record.assign[p.seat.id] : null;
    const replace = !p.seat && over;
    if (over && !p.seat) p.send({ t: "bcast", kind: "track", track: sim.track });
    // Never skip the final state. A congested socket can skip intermediate
    // positions, but gets all reliable events in order.
    if (initial || over || p.socket.bufferedAmount < 256 * 1024) {
      const snapshot = c && !sim.ent(c).alive
        ? frame.dead ??= sim.snapshot(true)
        : frame.public ??= sim.snapshot();
      const privateView = !over && c !== sim.imposter && snapshot.ejected !== sim.imposter;
      const s: Snapshot = privateView ? { ...snapshot, imposter: null, killCooldown: 0, sabotageCd: 0 } : snapshot;
      if (privateView && s.hidden.length) {
        // Never relay vent destinations to a player observing the map.
        s.ents = s.ents.map(row => s.hidden.includes(row[0]) ? [row[0], -500, -500, row[3], "down", 0, 0, 0, 0, 0] : row);
        s.hidden = [];
      }
      p.send({ t: "bcast", kind: "snap", s });
    }
    let ev: SimEvent[] = sim.eventsSince(replace ? 0 : p.cursor);
    p.cursor = sim.fullLog.length;
    if (ev.length && !replace) {
      ev = ev.map(e => playerEvent(e, c)).filter((e): e is SimEvent => !!e);
    }
    if (ev.length) p.send({ t: "bcast", kind: "ev", history: initial || replace, replace, ev });
  }

  message(p: Peer, m: Record<string, any>) {
    const seat = p.seat;
    if (!seat || seat.peer !== p) return;
    const game = this.game;
    if (m.t === "to" && m.kind === "voice") {
      const recipient = this.seats.get(m.to);
      if (!recipient?.peer) return;
      if (game && game.sim.phase !== "over" && game.sim.phase !== "pregame") {
        const { sim, record } = game;
        if (sim.ent(record.assign[seat.id]).alive !== sim.ent(record.assign[recipient.id]).alive) return;
      }
      recipient.peer.send({ ...m, from: seat.id });
      return;
    }
    if (!game) {
      if (m.t === "colour") {
        const colour = m.colour;
        if (colour !== null && !COLOURS.includes(colour)) return p.error("Invalid color.", "colour-invalid");
        if (colour === seat.colour) return;
        if (colour && [...this.seats.values()].some(s =>
          s !== seat && (s.colour === colour || (s.peer?.ready && this.crew?.assign[s.id] === colour)))) {
          return p.error("Another player has already chosen that color.", "colour-taken");
        }
        seat.colour = colour;
        this.refreshRoster(p);
        this.persist(this);
        this.lobby();
        return;
      }
      if (m.t === "ready" && typeof m.ready === "boolean" && p.ready !== m.ready) {
        p.ready = m.ready;
        if (p.ready && seat.id === this.host) this.hostOptions = { llm: m.llm === true, listed: m.listed === true };
        this.crew?.advance(0, this.everyoneReady());
        this.lobby();
      }
      return;
    }
    if (m.matchId && m.matchId !== game.record.id) return;
    if (game.sim.phase === "over") {
      if (m.t === "rematch" && this.finalSent) {
        this.game = undefined;
        this.listed = false;
        this.crew = new CrewLobby(randomInt(2 ** 32));
        this.refreshRoster();
        this.persist(this);
        this.lobby();
      }
      return;
    }
    if (m.t !== "to-host") return;
    const c = game.record.assign[seat.id];
    if (m.k === "in" && m.i) game.input(c, m.i);
    if (m.k === "vote") game.send(c, { k: "vote", target: m.target ?? null });
    if (m.k === "act" || m.k === "task") {
      if (m.k === "act" && m.a !== "gas") {
        game.send(c, { k: "act", a: m.a });
        return;
      }
      // A completion sent before a kill cannot finish a ghost's new attempt.
      const sameLife = (m.ghost === true) === !game.sim.ent(c).alive;
      const accepted = sameLife && game.send(c, m.k === "act" ? { k: "act", a: "gas" } : { k: "task", id: m.id });
      if (accepted) this.persist(this);
      p.send({ t: accepted ? "task-accepted" : "task-rejected", matchId: game.record.id,
        id: m.k === "act" ? "gas" : m.id, hasGasCan: game.gas.has(c), done: [...game.sim.completedTasks(c)] });
    }
  }

  disconnect(p: Peer, leave = false) {
    p.room = undefined;
    if (this.watchers.delete(p)) {
      p.matchOnly = false;
      return;
    }
    const seat = p.seat;
    if (!seat || seat.peer !== p) return;
    p.seat = seat.peer = undefined;
    seat.expires = leave ? Date.now() : Date.now() + GRACE_MS;
    if (this.game) this.game.release(this.game.record.assign[seat.id]);
    if (this.host === seat.id) {
      const replacement = [...this.seats.values()].find(s => s.peer);
      if (replacement) this.host = replacement.id;
    }
    this.expire(Date.now());
    if (this.seats.size && !leave) {
      this.refreshRoster();
      this.lobby();
      this.persist(this);
    }
  }

  expire(now: number) {
    if (this.code === PUBLIC_MATCH) {
      if (this.finalSent) this.remove(this);
      return;
    }
    let changed = false;
    for (const seat of this.seats.values()) {
      if (!seat.expires || now < seat.expires) continue;
      this.seats.delete(seat.id);
      if (this.game) this.game.takeOver(this.game.record.assign[seat.id]);
      changed = true;
    }
    if (!this.seats.size) {
      for (const p of this.watchers) {
        p.room = undefined;
        p.send({ t: "closed", reason: "Room closed" });
      }
      this.watchers.clear();
      this.remove(this);
    } else if (changed) {
      if (!this.seats.has(this.host)) this.host = this.seats.keys().next().value!;
      this.refreshRoster();
      this.lobby();
      this.persist(this);
    }
  }

  advance(ticks: number) {
    if (this.crew) {
      if (!this.seats.size) return;
      const allReady = this.everyoneReady();
      const changed = this.crew.advance(ticks, allReady);
      if (allReady && this.crew.done) this.start(this.hostOptions.llm, this.hostOptions.listed);
      else if (changed) this.lobby();
      return;
    }
    const game = this.game;
    if (!game || this.finalSent) return;
    if (this.markets && (!this.marketReady || (game.sim.phase === "over" && !this.marketDone))) {
      if (Date.now() >= this.marketHeartbeatAt) {
        for (const p of this.audience()) p.send({ t: "bcast", kind: "market_wait" });
        this.marketHeartbeatAt = Date.now() + 2000;
      }
      if (!this.marketBusy && Date.now() >= this.marketRetryAt) {
        this.marketBusy = true;
        const markets = this.markets;
        void (async () => {
          const id = game.record.id;
          let market = await markets.read(id);
          if (!market && game.record.steps === 0) {
            const now = Math.floor(Date.now() / 1000);
            market = await markets.create(id, now + 60, now + 86400);
          }
          if (!market) throw new Error("Cannot create a market after the match has started");
          if (this.rollup && !this.rollupOpen && game.record.steps === 0) {
            this.rollupOpen = true;
            await this.rollup.open(id, game.sim.allColours).catch(e => console.error("Rollup open failed; continuing on the base layer", id, e));
          }
          const blockTime = await markets.connection.getBlockTime(await markets.connection.getSlot("confirmed"));
          // Leave a margin after the confirmed cluster timestamp reaches the
          // cutoff before any gameplay or outcome can be revealed.
          if (blockTime === null || blockTime < market.closesAt + 5) return;
          if (this.rollup && !this.seeded && game.record.steps === 0) {
            // The match is a deterministic function of its seed, so it is drawn by MagicBlock VRF
            // only now that betting has closed: nobody could simulate the outcome while bets were open.
            this.seeded = true;
            const seed = await this.rollup.seed(id).catch(e => { console.error("VRF seed failed; keeping the local seed", id, e); return null; });
            if (seed !== null && this.game === game) {
              this.game = Match.restore(this.map, { ...game.record, seed });
              this.persist(this);
              for (const p of this.audience()) this.initial(p, this.game);
            }
          }
          this.marketReady = true;
          if (game.sim.phase === "over") {
            if (!game.sim.winner) throw new Error("Finished match has no winner");
            // Magic Action first: commit the rollup game and settle the market in one step.
            const viaAction = this.rollup ? await this.rollup.settle(id, game.sim.winner, game.sim.imposter ?? "").catch(e => { console.error("Magic Action settlement failed; resolving directly", id, e); return false; }) : false;
            if (!viaAction && blockTime < market.refundAt) await markets.resolve(id, game.sim.winner === "CREW");
            this.marketDone = true;
          }
        })().catch(e => console.error("Live market processing failed", game.record.id, e)).finally(() => {
          this.marketBusy = false;
          this.marketRetryAt = Date.now() + 3000;
        });
      }
      return;
    }
    const logged = game.sim.fullLog.length;
    for (let i = 0; i < ticks; i++) game.step();
    // Gasless audit trail on the rollup: kills, meetings and ejections become record_game_tick events.
    if (this.rollup) for (const e of game.sim.fullLog.slice(logged)) {
      if (e.kind === "kill" || e.kind === "meeting" || e.kind === "eject") this.rollup.tick(game.record.id, e.kind, String((e.data as { actor?: string } | undefined)?.actor ?? ""), { tick: e.tick, text: e.text });
    }
    const ended = game.sim.phase === "over";
    if (ended && this.markets && !this.marketDone) { this.persist(this); return; }
    if (!ended && game.record.steps - this.lastBroadcast < 3) return;
    this.lastBroadcast = game.record.steps;
    const frame: BroadcastFrame = {};
    for (const p of this.audience()) this.publish(p, game, frame);
    if (ended) {
      this.finalSent = true;
      // A public link grants access to this round only. Invite links follow the room.
      for (const p of this.watchers) if (p.matchOnly) this.disconnect(p);
      this.persist(this);
    }
  }
}
