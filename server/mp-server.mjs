// Online-multiplayer relay + voice signalling for the web port.
// Replaces game/server.py (asyncore state relay) and game/server_voice.py (UDP voice relay).
//
// The server is intentionally dumb: one *host* browser runs the authoritative Sim and
// streams snapshots; guests send inputs. Voice audio never touches this server — it only
// forwards WebRTC offers/answers/ICE between peers (audio flows peer-to-peer).
//
//   npm run mp-server            # ws://localhost:3001  (PORT env to change)
import { WebSocketServer } from "ws";

const PORT = Number(process.env.PORT ?? process.env.MP_PORT ?? 3001);
const MAX_PLAYERS = 10;
const wss = new WebSocketServer({ port: PORT });

/** room code -> { host: ws, peers: Map<id, ws>, started: boolean } */
const rooms = new Map();
let nextId = 1;

const send = (ws, msg) => ws.readyState === 1 && ws.send(JSON.stringify(msg));
const code = () => {
  const A = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let c;
  do c = Array.from({ length: 4 }, () => A[Math.floor(Math.random() * A.length)]).join("");
  while (rooms.has(c));
  return c;
};

wss.on("connection", (ws) => {
  ws.id = nextId++;
  ws.room = null;
  ws.name = "player";
  ws.isAlive = true;
  ws.on("pong", () => (ws.isAlive = true));

  ws.on("message", (raw) => {
    let m;
    try { m = JSON.parse(raw.toString()); } catch { return; }
    const room = ws.room ? rooms.get(ws.room) : null;

    switch (m.t) {
      case "create": {
        const c = code();
        ws.room = c;
        ws.name = String(m.name ?? "host").slice(0, 16);
        ws.isHost = true;
        const maxPlayers = Number.isInteger(m.maxPlayers) && m.maxPlayers >= 1 && m.maxPlayers <= MAX_PLAYERS ? m.maxPlayers : MAX_PLAYERS;
        rooms.set(c, { host: ws, peers: new Map([[ws.id, ws]]), started: false, maxPlayers });
        send(ws, { t: "created", room: c, id: ws.id });
        broadcastLobby(rooms.get(c));
        break;
      }
      case "join": {
        const r = rooms.get(String(m.room ?? "").toUpperCase());
        if (!r) return send(ws, { t: "error", error: "Room not found" });
        if (r.started) return send(ws, { t: "error", error: "Match already started" });
        if (r.peers.size >= r.maxPlayers) return send(ws, { t: "error", error: "Room is full" });
        ws.room = String(m.room).toUpperCase();
        ws.name = String(m.name ?? "guest").slice(0, 16);
        ws.isHost = false;
        r.peers.set(ws.id, ws);
        send(ws, { t: "joined", room: ws.room, id: ws.id, host: r.host.id });
        broadcastLobby(r);
        break;
      }
      case "start": // host only: lock the room
        if (room && ws.isHost) room.started = true;
        break;
      case "to-host": // guest -> host (inputs, actions)
        if (room && !ws.isHost) send(room.host, { ...m, from: ws.id });
        break;
      case "bcast": // host -> all guests (snapshots, events)
        if (room && ws.isHost) {
          for (const p of room.peers.values()) {
            if (p === ws) continue;
            if (m.lossy && p.bufferedAmount > 256 * 1024) continue; // drop stale snapshots for slow clients
            send(p, m);
          }
        }
        break;
      case "to": // any -> specific peer in the same room (WebRTC signalling, host->guest unicast)
        if (room) {
          const p = room.peers.get(m.to);
          if (p) send(p, { ...m, from: ws.id });
        }
        break;
      case "ping":
        send(ws, { t: "pong", ts: m.ts });
        break;
    }
  });

  ws.on("close", () => {
    const r = ws.room ? rooms.get(ws.room) : null;
    if (!r) return;
    r.peers.delete(ws.id);
    if (ws.isHost) {
      for (const p of r.peers.values()) send(p, { t: "closed", reason: "Host left" });
      rooms.delete(ws.room);
    } else {
      send(r.host, { t: "peer-leave", id: ws.id });
      for (const p of r.peers.values()) send(p, { t: "peer-leave", id: ws.id });
      broadcastLobby(r);
    }
  });
});

function broadcastLobby(r) {
  const players = [...r.peers.values()].map((p) => ({ id: p.id, name: p.name, host: !!p.isHost }));
  for (const p of r.peers.values()) send(p, { t: "lobby", players, maxPlayers: r.maxPlayers });
}

// drop dead connections
setInterval(() => {
  for (const ws of wss.clients) {
    if (!ws.isAlive) { ws.terminate(); continue; }
    ws.isAlive = false;
    ws.ping();
  }
}, 15000);

console.log(`[mp-server] listening on ws://0.0.0.0:${PORT}`);
