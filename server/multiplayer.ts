import { randomInt } from "node:crypto";
import { mkdirSync, readFileSync, readdirSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createServer } from "node:http";
import { WebSocketServer } from "ws";
import type { MapData } from "../src/engine/sim";
import { GameRoom, GRACE_MS, Peer, PUBLIC_MATCH, type SavedRoom } from "./rooms";
import { LiveMarkets } from "./live-markets";

export function startServer({ aiMatch = false } = {}) {
  const markets = process.env.LIVE_MARKETS === "1" ? new LiveMarkets(
    process.env.SOLANA_RPC_URL ?? "https://api.devnet.solana.com",
    process.env.SOLANA_KEYPAIR_PATH ?? (() => { throw new Error("SOLANA_KEYPAIR_PATH is required for LIVE_MARKETS"); })(),
    process.env.NEXT_PUBLIC_SOLSUS_PROGRAM_ID ?? (() => { throw new Error("NEXT_PUBLIC_SOLSUS_PROGRAM_ID is required for LIVE_MARKETS"); })(),
  ) : undefined;
  const port = Number(process.env.PORT || process.env.MP_PORT || 3001);
  const map: MapData = JSON.parse(readFileSync(join(__dirname, "../public/data/map.json"), "utf8"));
  const storage = process.env.MP_STATE_DIR || join(__dirname, "../.mp-state");
  mkdirSync(storage, { recursive: true, mode: 0o700 });
  const rooms = new Map<string, GameRoom>();
  const peers = new Set<Peer>();
  const statePath = (room: GameRoom) => join(storage, room.code + ".json");
  const persist = (room: GameRoom) => {
    // Write a replacement first so a crash never leaves a half-written checkpoint.
    const path = statePath(room);
    try {
      writeFileSync(path + ".tmp", JSON.stringify(room.save()), { mode: 0o600 });
      renameSync(path + ".tmp", path);
    } catch (e) { console.error("Failed to checkpoint room", room.code, e); }
  };
  const remove = (room: GameRoom) => {
    rooms.delete(room.code);
    try { unlinkSync(statePath(room)); }
    catch (e) { if ((e as NodeJS.ErrnoException).code !== "ENOENT") console.error("Room cleanup failed", e); }
  };
  const createRoom = (code: string, capacity: number) => {
    const r = new GameRoom(code, capacity, map, persist, remove, markets);
    rooms.set(code, r);
    return r;
  };
  for (const name of readdirSync(storage)) {
    if (!/^(?:[A-Z2-9]{4}|spectate)\.json$/.test(name)) continue;
    try {
      const state: SavedRoom = JSON.parse(readFileSync(join(storage, name), "utf8"));
      if (name !== state.code + ".json") continue;
      if (Date.now() - state.savedAt > GRACE_MS) {
        unlinkSync(join(storage, name));
        continue;
      }
      const room = createRoom(state.code, state.maxPlayers);
      room.restore(state);
      room.expire(Date.now());
    } catch (e) {
      rooms.delete(name.slice(0, -5));
      console.error("Unable to restore room", name, e);
    }
  }

  // Only the operator can request a standalone AI round. Restore an in-progress one first.
  if (aiMatch && !rooms.has(PUBLIC_MATCH)) createRoom(PUBLIC_MATCH, 0).startAI();

  const newCode = () => {
    const letters = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
    let key: string;
    do key = Array.from({ length: 4 }, () => letters[randomInt(letters.length)]).join("");
    while (rooms.has(key));
    return key;
  };

  function receive(p: Peer, m: Record<string, any>) {
    if (m.t === "ping") return p.send({ t: "pong", ts: m.ts });
    if (m.t === "leave") return p.room?.disconnect(p, true);
    if (p.room) return p.room.message(p, m);
    if (m.t === "matches") {
      const matches = [];
      for (const room of rooms.values()) {
        const match = room.liveMatch();
        if (match) matches.push(match);
      }
      return p.send({ t: "matches", matches });
    }
    const code = String(m.room ?? "").trim().toUpperCase();
    const name = String(m.name ?? "").trim().slice(0, 16) || "Crewmate";
    if (m.t === "create") {
      const capacity = Number.isInteger(m.maxPlayers) && m.maxPlayers >= 1 && m.maxPlayers <= 10 ? m.maxPlayers : 10;
      return createRoom(newCode(), capacity).join(p, name);
    }
    if (m.t === "watch" && !code) {
      if (typeof m.matchId === "string" && m.matchId) {
        for (const room of rooms.values()) {
          if (room.liveMatch()?.matchId === m.matchId) return room.watch(p, true);
        }
      }
      return p.error("This match is no longer live.");
    }
    const room = rooms.get(code);
    if (m.t === "resume") {
      if (!room) return p.error("Room or seat expired", "resume-invalid");
      return room.resume(p, m.token);
    }
    if (!room) return p.error("Room not found");
    if (m.t === "join") room.join(p, name);
    if (m.t === "watch") room.watch(p, false);
  }

  const http = createServer((_, res) => res.end("OK"));
  const sockets = new WebSocketServer({ server: http, maxPayload: 128 * 1024 });
  sockets.on("connection", socket => {
    const peer = new Peer(socket);
    peers.add(peer);
    socket.on("pong", () => { peer.alive = true; });
    socket.on("message", raw => {
      let m;
      try { m = JSON.parse(raw.toString()); } catch { return; }
      if (m && typeof m.t === "string") receive(peer, m);
    });
    socket.on("error", () => socket.terminate());
    socket.on("close", () => {
      peers.delete(peer);
      peer.room?.disconnect(peer);
    });
  });

  // Drive the fixed simulation clock independently of any browser's render rate.
  let last = performance.now();
  let fraction = 0;
  const clock = setInterval(() => {
    const now = performance.now();
    fraction += Math.min(250, now - last) * 60 / 1000;
    last = now;
    const ticks = Math.floor(fraction);
    fraction -= ticks;
    if (ticks) for (const room of rooms.values()) room.advance(ticks);
  }, 1000 / 60);
  const heartbeat = setInterval(() => {
    for (const p of peers) {
      if (!p.alive) p.socket.terminate();
      else { p.alive = false; p.socket.ping(); }
    }
  }, 15_000);
  const checkpoint = setInterval(() => {
    for (const room of rooms.values()) {
      room.expire(Date.now());
      if (rooms.has(room.code)) persist(room);
    }
  }, 2000);
  function shutdown() {
    process.off("SIGTERM", shutdown);
    process.off("SIGINT", shutdown);
    clearInterval(clock);
    clearInterval(heartbeat);
    clearInterval(checkpoint);
    for (const room of rooms.values()) persist(room);
    for (const p of peers) { p.room = undefined; p.socket.terminate(); }
    sockets.close();
    http.close();
  }
  process.once("SIGTERM", shutdown);
  process.once("SIGINT", shutdown);
  http.listen(port, process.env.MP_HOST, () => {
    const addr = http.address();
    console.log("[mp-server] listening on port " + (typeof addr === "object" ? addr?.port : port));
  });
  return { http, shutdown };
}
