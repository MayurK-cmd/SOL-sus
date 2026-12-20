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
import { GameRoom, Peer, PUBLIC_MATCH } from "../server/rooms";
import { MAX_GAME_TICKS, PRE_GAME_TRADING_TICKS } from "../src/engine/constants";
import { playerEvent } from "../src/engine/public-events";
import type { RoomMsg } from "../src/net/room";
import type { Snapshot } from "../src/engine/sim";

async function main() {
  const map = JSON.parse(readFileSync("public/data/map.json", "utf8"));
  // Run through the end without waiting for a full round on the wall clock.
  const channel = new GameRoom(PUBLIC_MATCH, 0, map, () => {}, () => {});
  channel.restore({
    code: PUBLIC_MATCH, seats: [], maxPlayers: 0, host: 0, nextId: 1,
    game: Match.create(map, [], false).save(), savedAt: Date.now(),
  });
  const messages: RoomMsg[] = [];
  const socket = {
    readyState: 1, bufferedAmount: 0,
    send(raw: string) { messages.push(JSON.parse(raw)); },
  };
  const viewer = new Peer(socket as WebSocket);
  assert(channel.liveMatch());
  channel.watch(viewer, true);
  channel.advance(PRE_GAME_TRADING_TICKS + MAX_GAME_TICKS + 1);
  assert.equal(messages.findLast(m => m.kind === "snap")?.s.phase, "over");
  assert.equal(messages.at(-1)?.ev.at(-1)?.kind, "win");
  assert.equal(viewer.room, undefined);
  assert.equal(channel.liveMatch(), undefined, "a completed round must leave the directory");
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
  process.env.LIVE_MARKETS = "0";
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
  type Client = Awaited<ReturnType<typeof open>>;
  const matches = async (client: Client) => {
    client.send({ t: "matches" });
    const reply = await client.take("matches");
    assert(Array.isArray(reply.matches));
    return reply.matches;
  };
  const rejectWatch = async (client: Client, params: object) => {
    client.send({ t: "watch", ...params });
    assert((await client.take("error")).error);
  };
  const watch = async (client: Client, matchId: string) => {
    client.send({ t: "watch", matchId });
    const start = await client.take("bcast", "start");
    assert.equal(start.matchId, matchId);
    assert.equal(start.room, undefined);
    const snapshot: Snapshot = (await client.take("bcast", "snap")).s;
    const history = await client.take("bcast", "ev");
    assert.equal(snapshot.imposter, null);
    assert.equal(snapshot.killCooldown, 0);
    assert.equal(snapshot.sabotageCd, 0);
    assert(!JSON.stringify(history.ev).includes("Imposter:"));
    return snapshot;
  };
  try {
    await once(server.http, "listening");
    const browser = await open();
    assert.deepEqual(await matches(browser), []);
    await rejectWatch(browser, {});
    await rejectWatch(browser, { next: true });
    assert.deepEqual(await matches(browser), [], "a spectator cannot spawn a match");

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
    assert.deepEqual(await matches(browser), [], "room links remain private by default");
    await rejectWatch(browser, { matchId: id });

    const listedHost = await open();
    const name = "Private name";
    listedHost.send({ t: "create", name });
    const listed = await listedHost.take("created");
    assert.deepEqual(await matches(browser), [], "a lobby is not a live match");
    listedHost.send({ t: "start", listed: true });
    const { matchId } = await listedHost.take("bcast", "start");
    const checkListing = async (client: Client) => {
      const entries = await matches(client);
      assert.equal(entries.length, 1);
      const entry = entries[0];
      assert.equal(entry.matchId, matchId);
      assert.equal(entry.humans, 1);
      assert.equal(entry.total, 10);
      assert.equal(entry.alive, 10);
      assert.equal(entry.phase, "playing");
      const payload = JSON.stringify(entry);
      for (const value of [listed.room, listed.token, name]) assert(!payload.includes(JSON.stringify(value)));
      assert(!("imposter" in entry));
    };
    await checkListing(browser);
    await watch(await open(), matchId);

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
    const directory = await open();
    const owner = await open();
    owner.send({ t: "resume", room: listed.room, token: listed.token });
    assert.equal((await owner.take("bcast", "start")).matchId, matchId);
    await checkListing(directory);
    const viewer = await open();
    await watch(viewer, matchId);
    owner.send({ t: "leave" });
    await viewer.take("closed");
    assert.deepEqual(await matches(directory), []);
    await rejectWatch(directory, { matchId });

    // The optional AI game starts on the server and advances before anyone watches.
    server.shutdown();
    server = startServer({ aiMatch: true });
    await once(server.http, "listening");
    await delay(200);
    const aiDirectory = await open();
    const games = await matches(aiDirectory);
    assert.equal(games.length, 1);
    const ai = games[0];
    assert.equal(ai.humans, 0);
    assert.equal(ai.total, 10);
    assert.equal(ai.phase, "pregame");
    assert(ai.seconds > 0 && ai.seconds <= 30);
    assert.equal(typeof ai.matchId, "string");
    assert.notEqual(ai.matchId, matchId);
    await rejectWatch(aiDirectory, { matchId });
    await rejectWatch(aiDirectory, { next: true });
    const watchers = await Promise.all([open(), open()]);
    const snapshots = await Promise.all(watchers.map(w => watch(w, ai.matchId)));
    assert(snapshots.every(s => s.preGameTimer > 0 || s.tick > 0));
    assert.deepEqual((await matches(aiDirectory)).map(m => m.matchId), [ai.matchId]);
    console.log("Online OK: 10 seats, overflow, private and listed spectators, redaction, host loss, reconnect, restart, server-owned AI");
  } finally {
    for (const socket of clients) socket.terminate();
    server.shutdown();
    rmSync(storage, { recursive: true, force: true });
  }
}
main().catch(e => { console.error(e); process.exitCode = 1; });
