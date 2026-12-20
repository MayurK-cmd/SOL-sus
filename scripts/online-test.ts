// A real loopback WebSocket server and independently connected player and watcher sockets.
import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import WebSocket from "ws";
import { startServer } from "../server/multiplayer";
import { Match } from "../server/match";
import { playerEvent } from "../src/engine/public-events";
import type { RoomMsg } from "../src/net/room";
import type { Snapshot } from "../src/engine/sim";

async function main() {
  const map = JSON.parse(readFileSync("public/data/map.json", "utf8"));
  const game = Match.create(map, [1, 2, 3], false);
  const c = game.record.assign[2];
  game.input(c, { left: true });
  for (let n = 0; n < 60; n++) game.step();
  game.release(c);
  game.takeOver(c);
  for (let n = 0; n < 300; n++) game.step();
  const restored = Match.restore(map, JSON.parse(JSON.stringify(game.save())));
  for (let n = 0; n < 60; n++) { restored.step(); game.step(); }
  assert.deepEqual(restored.sim.snapshot(), game.sim.snapshot());
  assert.deepEqual(restored.sim.fullLog, game.sim.fullLog);
  assert.equal(playerEvent({tick: 0, kind: "vent", text: "Red entered a vent", data: {agent:"Red"}}, "Blue"), null);
  assert.deepEqual(playerEvent({tick: 1, kind: "kill", text: "Red killed Blue!", data: {killer:"Red", victim:"Blue"}}, "Green")?.data, {victim:"Blue"});
  assert.equal(playerEvent({tick: 2, kind: "sabotage", text: "Lights sabotaged!", data: {agent:"Red"}}, "Blue")?.data?.agent, undefined);

  const storage = mkdtempSync(join(tmpdir(), "solsus-room-test-"));
  process.env.MP_STATE_DIR = storage;
  process.env.MP_HOST = "127.0.0.1";
  process.env.PORT = "0";
  const clients = new Set<WebSocket>();
  let server = startServer();
  const open = async () => {
    const addr = server.http.address();
    assert(addr && typeof addr === "object");
    const socket = new WebSocket("ws://127.0.0.1:" + addr.port);
    clients.add(socket);
    const messages: RoomMsg[] = [];
    socket.on("message", raw => messages.push(JSON.parse(raw.toString())));
    await once(socket, "open");
    return {
      socket, send: (msg: object) => socket.send(JSON.stringify(msg)),
      async take(t: string, kind?: string) {
        const deadline = Date.now() + 5000;
        while (Date.now() < deadline) {
          const index = messages.findIndex(m => m.t === t && (!kind || m.kind === kind));
          if (index >= 0) return messages.splice(index, 1)[0];
          await delay(10);
        }
        throw new Error("Timed out waiting for " + t + " " + (kind ?? ""));
      },
    };
  };
  try {
    await once(server.http, "listening");
    const players = await Promise.all(Array.from({ length: 10 }, open));
    const [host] = players;
    host.send({ t: "create", maxPlayers: 10 });
    const { room } = await host.take("created");
    const joined = await Promise.all(players.slice(1).map(async p => {
      p.send({ t: "join", room });
      return p.take("joined");
    }));
    const extra = await open();
    extra.send({ t: "join", room });
    assert.equal((await extra.take("error")).error, "Room is full");
    const spectator = await open();
    spectator.send({ t: "watch", room });
    await spectator.take("lobby");
    // Don't consume the host's roster notification before starting.
    host.send({ t: "start" });
    const views = await Promise.all([...players, spectator].map(async p => {
      const start = await p.take("bcast", "start");
      assert.equal(new Set(Object.values(start.assign)).size, 10);
      const snapshot: Snapshot = (await p.take("bcast", "snap")).s;
      const history = await p.take("bcast", "ev");
      assert(!JSON.stringify(history.ev).includes("Imposter:"));
      return { id: start.matchId, snapshot };
    }));
    assert.equal(new Set(views.map(v => v.id)).size, 1);
    assert.equal(views.filter(v => v.snapshot.imposter).length, 1);
    assert.equal(views.at(-1)?.snapshot.imposter, null);
    const id = views[0].id;
    host.socket.terminate();
    players[1].socket.terminate();
    const resume = async () => {
      const rejoined = await open();
      rejoined.send({ t: "resume", room, token: joined[0].token });
      const start = await rejoined.take("bcast", "start");
      assert.equal(start.matchId, id);
      assert.equal(Object.keys(start.assign).length, 10);
      return (await rejoined.take("bcast", "snap")).s as Snapshot;
    };
    await delay(200);
    const live = await resume();
    assert(live.tick > views[0].snapshot.tick);
    server.shutdown();
    server = startServer();
    await once(server.http, "listening");
    const recovered = await resume();
    assert(recovered.tick >= live.tick);
    const watchers = await Promise.all([open(), open()]);
    const ids = await Promise.all(watchers.map(async w => {
      w.send({ t: "watch" });
      return (await w.take("bcast", "start")).matchId;
    }));
    assert.equal(ids[0], ids[1]);
    assert.notEqual(ids[0], id);
    console.log("Online OK: 10 seats, overflow, room spectator, redaction, host loss, reconnect, restart, shared Watch");
  } finally {
    for (const socket of clients) socket.terminate();
    server.shutdown();
    rmSync(storage, { recursive: true, force: true });
  }
}
main().catch(e => { console.error(e); process.exitCode = 1; });
