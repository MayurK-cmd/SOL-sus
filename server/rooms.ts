import { randomUUID } from "node:crypto";
import type WebSocket from "ws";
import type { MapData, SimEvent, Snapshot } from "../src/engine/sim";
import { FPS, type Colour } from "../src/engine/constants";
import type { LiveMatch } from "../src/net/room";
import { playerEvent } from "../src/engine/public-events";
import { Match, type MatchRecord } from "./match";
import { LiveMarkets } from "./live-markets";

export const PUBLIC_MATCH = "spectate";
export const GRACE_MS = 90_000;

interface Seat {
  id: number;
  name: string;
  token: string;
  expires: number;
  peer?: Peer;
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
  private game?: Match;
  private finalSent = false;
  private lastBroadcast = 0;
  private listed = false;
  private marketReady = false;
  private marketDone = false;
  private marketBusy = false;
  private marketRetryAt = 0;
  private marketHeartbeatAt = 0;

  constructor(readonly code: string, readonly maxPlayers: number, private map: MapData,
              private persist: (room: GameRoom) => void, private remove: (room: GameRoom) => void,
              private markets?: LiveMarkets) {}

  restore(saved: SavedRoom) {
    this.host = saved.host;
    this.nextId = saved.nextId;
    this.listed = saved.listed === true || this.code === PUBLIC_MATCH;
    for (const seat of saved.seats) {
      seat.expires ||= saved.savedAt + GRACE_MS;
      this.seats.set(seat.id, seat);
    }
    if (saved.game) {
      this.game = Match.restore(this.map, saved.game);
      this.finalSent = this.game.sim.phase === "over" && !this.markets;
      this.lastBroadcast = this.game.record.steps;
    }
  }

  save(): SavedRoom {
    return {
      code: this.code, maxPlayers: this.maxPlayers, host: this.host, nextId: this.nextId,
      seats: [...this.seats.values()].map(({ id, name, token, expires }) => ({ id, name, token, expires })),
      game: this.game?.save(), listed: this.listed, savedAt: Date.now(),
    };
  }

  join(peer: Peer, name: string) {
    if (this.game) return peer.error("Match already started");
    if (this.seats.size >= this.maxPlayers) return peer.error("Room is full");
    const seat = { id: this.nextId++, name, token: randomUUID(), expires: 0 };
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

  private lobby() {
    const players = [...this.seats.values()].map(s => ({
      id: s.id, host: s.id === this.host, name: s.name, connected: !!s.peer,
    }));
    for (const p of this.audience()) {
      if (!p.matchOnly) p.send({ t: "lobby", players, maxPlayers: this.maxPlayers, started: !!this.game });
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
    // The server locks and assigns the same roster synchronously, even when
    // a join crossed the host's Start click in flight.
    this.game = Match.create(this.map, [...this.seats.keys()], llm);
    this.listed = listed;
    this.finalSent = false;
    this.marketReady = false;
    this.marketDone = false;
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
      done: c ? [...game.sim.completedTasks(c)] : [], hasGasCan: !!c && game.gas.has(c) });
    this.publish(p, game, game.sim.snapshot(), true);
  }

  private publish(p: Peer, game: Match, snapshot: Snapshot, initial = false) {
    const { sim, record } = game;
    const over = sim.phase === "over";
    const c = p.seat ? record.assign[p.seat.id] : null;
    const privateView = !over && c !== sim.imposter && snapshot.ejected !== sim.imposter;
    const replace = !p.seat && over;
    if (over && !p.seat) p.send({ t: "bcast", kind: "track", track: sim.track });
    // Never skip the final state. A congested socket can skip intermediate
    // positions, but gets all reliable events in order.
    if (initial || over || p.socket.bufferedAmount < 256 * 1024) {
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
    if (m.t === "to" && m.kind === "voice") {
      this.seats.get(m.to)?.peer?.send({ ...m, from: seat.id });
      return;
    }
    const game = this.game;
    if (!game) {
      if (m.t === "start" && seat.id === this.host) this.start(m.llm === true, m.listed === true);
      return;
    }
    if (m.matchId && m.matchId !== game.record.id) return;
    if (game.sim.phase === "over") {
      if (m.t === "rematch" && this.finalSent) {
        this.game = undefined;
        this.persist(this);
        this.lobby();
      }
      return;
    }
    if (m.t !== "to-host") return;
    const c = game.record.assign[seat.id];
    if (m.k === "in" && m.i) game.input(c, m.i);
    if (m.k === "vote") game.send(c, { k: "vote", target: m.target ?? null });
    if (m.k === "act" && !game.send(c, { k: "act", a: m.a }) && m.a === "gas") {
      p.send({ t: "task-rejected", id: "gas", hasGasCan: game.gas.has(c), done: [...game.sim.completedTasks(c)] });
    }
    if (m.k === "task" && !game.send(c, { k: "task", id: m.id })) {
      p.send({ t: "task-rejected", id: m.id, hasGasCan: game.gas.has(c), done: [...game.sim.completedTasks(c)] });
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
      this.lobby();
      this.persist(this);
    }
  }

  advance(ticks: number) {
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
          const blockTime = await markets.connection.getBlockTime(await markets.connection.getSlot("confirmed"));
          // Leave a margin after the confirmed cluster timestamp reaches the
          // cutoff before any gameplay or outcome can be revealed.
          if (blockTime === null || blockTime < market.closesAt + 5) return;
          this.marketReady = true;
          if (game.sim.phase === "over") {
            if (!game.sim.winner) throw new Error("Finished match has no winner");
            if (blockTime < market.refundAt) await markets.resolve(id, game.sim.winner === "CREW");
            this.marketDone = true;
          }
        })().catch(e => console.error("Live market processing failed", game.record.id, e)).finally(() => {
          this.marketBusy = false;
          this.marketRetryAt = Date.now() + 3000;
        });
      }
      return;
    }
    for (let i = 0; i < ticks; i++) game.step();
    const ended = game.sim.phase === "over";
    if (ended && this.markets && !this.marketDone) { this.persist(this); return; }
    if (!ended && game.record.steps - this.lastBroadcast < 3) return;
    this.lastBroadcast = game.record.steps;
    const snap = game.sim.snapshot();
    for (const p of this.audience()) this.publish(p, game, snap);
    if (ended) {
      this.finalSent = true;
      // A public link grants access to this round only. Invite links follow the room.
      for (const p of this.watchers) if (p.matchOnly) this.disconnect(p);
      this.persist(this);
    }
  }
}
