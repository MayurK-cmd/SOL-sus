import { Sim, type MapData, type SimEvent } from "~/engine/sim";
import { Room } from "./room";

export type WatchStatus = "connecting" | "waiting" | "live" | "reconnecting" | "unavailable";

interface Listener {
  onMatch(sim: Sim, matchId: string, marketAuthority?: string): void;
  onEvents(sim: Sim, events: SimEvent[], history: boolean): void;
  onStatus(state: WatchStatus, reason?: string): void;
}

/** One connection owns the current match, even while the user pauses the display. */
export function watchLive(map: MapData, target: { room?: string; match?: string }, listener: Listener) {
  let connection: Room | null = null;
  let retry: number | undefined;
  let attempts = 0;
  let lastSnapshot = 0;
  let lastPacket = 0;
  let lastCheck = performance.now();
  let current: Sim | null = null;
  let matchId = "";
  let marketAuthority: string | undefined;
  let awaitingStart = false;
  let closed = false;

  function disconnect() {
    window.clearTimeout(retry);
    connection?.close();
    connection = null;
    lastSnapshot = 0;
    lastPacket = 0;
  }

  function reconnect() {
    disconnect();
    if (closed) return;
    if (attempts++ >= 4) {
      listener.onStatus("unavailable", "The live match server is unavailable.");
      return;
    }
    listener.onStatus("reconnecting");
    retry = window.setTimeout(connect, 500 * attempts);
  }

  async function connect() {
    const socket = new Room();
    connection = socket;
    try {
      await socket.connect();
    } catch {
      if (connection === socket) reconnect();
      return;
    }
    if (connection !== socket) return;
    socket.on((m) => {
      lastPacket = performance.now();
      if (m.t === "disconnected") return reconnect();
      if (m.t === "error" || m.t === "closed") {
        disconnect();
        listener.onStatus("unavailable", m.error ?? m.reason ?? "Room unavailable.");
      }
      if (m.t === "lobby" && !m.started) {
        lastSnapshot = 0;
        current = null;
        attempts = 0;
        listener.onStatus("waiting");
      }
      if (m.t !== "bcast") return;
      if (m.kind === "start") {
        matchId = m.matchId;
        marketAuthority = typeof m.marketAuthority === "string" ? m.marketAuthority : undefined;
        current = new Sim(map);
        current.mirror = true;
        current.eventLog.length = current.fullLog.length = 0;
        awaitingStart = true;
        lastSnapshot = performance.now();
      } else if (current && m.kind === "market_wait") {
        lastSnapshot = lastPacket;
      } else if (current && m.kind === "track") {
        current.track = m.track;
      } else if (current && m.kind === "snap") {
        const progressed = awaitingStart || current.tick !== m.s.tick || current.preGameTimer !== m.s.preGameTimer;
        current.applySnapshot(m.s);
        attempts = 0;
        if (current.phase === "over") lastSnapshot = 0;
        else if (progressed) lastSnapshot = lastPacket;
        if (awaitingStart) {
          awaitingStart = false;
          listener.onStatus("live");
          listener.onMatch(current, matchId, marketAuthority);
        }
      } else if (current && m.kind === "ev") {
        if (m.replace) current.eventLog.length = current.fullLog.length = 0;
        current.ingestEvents(m.ev);
        listener.onEvents(current, m.ev, !!m.history);
        // Public links end with this round. Keep its results available offline.
        if (target.match && current.phase === "over" && m.replace) disconnect();
      }
    });
    lastPacket = lastSnapshot = performance.now();
    socket.send({ t: "watch", room: target.room, matchId: target.match });
  }

  const watchdog = window.setInterval(() => {
    const now = performance.now();
    const delayed = now - lastCheck > 2000;
    lastCheck = now;
    if (delayed || !lastPacket) return;
    if ((lastSnapshot && now - lastSnapshot > 6000) || now - lastPacket > 20000) reconnect();
    else if (now - lastPacket > 8000) connection?.send({ t: "ping", ts: now });
  }, 1000);
  listener.onStatus("connecting");
  void connect();
  return {
    resume() {
      if (current && !awaitingStart) listener.onMatch(current, matchId, marketAuthority);
    },
    close() {
      closed = true;
      window.clearInterval(watchdog);
      disconnect();
    },
  };
}
