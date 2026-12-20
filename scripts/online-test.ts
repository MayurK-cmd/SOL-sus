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
import { SimpleAgent } from "../src/engine/agents";
import { COLOURS, FPS, MAX_GAME_TICKS, PRE_GAME_TRADING_TICKS } from "../src/engine/constants";
import type { CrewView } from "../src/engine/crew-lobby";
import { playerEvent } from "../src/engine/public-events";
import type { LobbyPlayer, RoomMsg } from "../src/net/room";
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

  // Drive lobby time explicitly so even the very last tick can be tested.
  const lobby = () => new GameRoom("ABCD", 2, map, () => {}, () => {});
  const lastLobby = () => messages.findLast(m => m.t === "lobby") as RoomMsg & CrewView;
  const hostReady = { t: "ready", ready: true, llm: false, listed: true };
  const original = lobby();
  const owner = new Peer(socket as WebSocket);
  original.join(owner, "Host");
  original.message(owner, { t: "colour", colour: "Green" });
  original.message(owner, hostReady);
  assert.equal(lastLobby().agents.length, 0);
  const colours = new Set(["Green"]);
  for (let i = 1; i < COLOURS.length; i++) {
    original.advance(FPS / 2);
    const { agents, started, countdown } = lastLobby();
    assert.equal(started, false);
    assert.equal(countdown, null, "a joining agent cannot count as ready");
    assert.equal(agents.length, i, "agents join one at a time");
    const next = agents[i - 1];
    assert(next.name && COLOURS.includes(next.colour));
    assert.equal(next.ready, false);
    if (i > 1) assert.equal(agents[i - 2].ready, true);
    colours.add(next.colour);
    assert.equal(colours.size, i + 1, "each player has a unique colour");
  }
  original.advance(FPS / 2);
  assert(lastLobby().agents.every(a => a.ready));
  assert.equal(lastLobby().countdown, 3);
  assert.equal(original.liveMatch(), undefined);
  original.message(owner, { t: "ready", ready: false });
  original.advance(4 * FPS);
  assert.equal(lastLobby().countdown, null);
  assert.equal(original.save().game, undefined, "withdrawing readiness cancels the countdown");
  original.message(owner, hostReady);
  assert.equal(lastLobby().countdown, 3);

  // Checkpoints and reconnects preserve colours, but cannot consent for people.
  const saved = original.save();
  const resumed = lobby();
  resumed.restore(saved);
  const player = new Peer(socket as WebSocket);
  resumed.resume(player, saved.seats[0].token);
  assert.equal(lastLobby().players[0].colour, "Green");
  assert.equal(lastLobby().players[0].ready, false);
  resumed.watch(viewer, false);
  resumed.message(viewer, { t: "colour", colour: "Blue", id: player.seat!.id });
  resumed.message(viewer, { ...hostReady, id: player.seat!.id });
  resumed.message(player, { t: "start" }); // Legacy host command must not bypass readiness.
  resumed.advance(10 * FPS);
  assert.equal(resumed.save().game, undefined);
  assert.equal(lastLobby().players[0].ready, false);
  resumed.message(player, hostReady);
  resumed.advance(FPS);
  assert.equal(lastLobby().countdown, 2);
  resumed.disconnect(player);
  resumed.advance(4 * FPS);
  assert.equal(lastLobby().countdown, null);
  assert.equal(resumed.save().game, undefined, "disconnect cancels a pending start");
  resumed.resume(player, saved.seats[0].token);
  resumed.advance(10 * FPS);
  assert.equal(lastLobby().players[0].ready, false);
  assert.equal(resumed.save().game, undefined);
  resumed.message(player, hostReady);
  const { assign, agents } = lastLobby();
  assert.equal(assign[player.seat!.id], "Green");
  assert(!("seed" in lastLobby()) && !("imposter" in lastLobby()));
  for (const seconds of [3, 2, 1]) {
    assert.equal(lastLobby().countdown, seconds);
    assert.equal(resumed.liveMatch(), undefined, "a countdown is not a live match");
    resumed.advance(seconds === 1 ? FPS - 1 : FPS);
  }
  assert.equal(resumed.save().game, undefined);
  resumed.advance(1);
  assert(resumed.liveMatch());
  assert.deepEqual(messages.findLast(m => m.kind === "start")?.assign, assign);
  const launched = Match.restore(map, resumed.save().game!);
  for (const { colour, name } of agents) {
    const controller = launched.sim.agents.get(colour);
    assert(controller instanceof SimpleAgent);
    assert.equal(controller.personality.name, name, "each lobby agent keeps its colour in the match");
  }
  resumed.message(player, { t: "colour", colour: "Pink" });
  resumed.advance(MAX_GAME_TICKS + 1);
  resumed.message(player, { t: "rematch" });
  resumed.advance(10 * FPS);
  assert.equal(lastLobby().players[0].colour, "Green");
  assert.equal(lastLobby().players[0].ready, false);
  assert.equal(resumed.save().game, undefined, "a rematch requires fresh consent");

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
      async take(t: string, kind?: string, accept: (m: RoomMsg) => boolean = () => true) {
        // Nine agents can take five seconds to get ready before the countdown.
        const deadline = Date.now() + (t === "lobby" || kind === "start" ? 15000 : 5000);
        while (Date.now() < deadline) {
          const index = messages.findIndex(m => m.t === t && (!kind || m.kind === kind));
          if (index >= 0) {
            const [message] = messages.splice(index, 1);
            if (accept(message)) return message;
            continue;
          }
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
    // AI arrivals also broadcast lobby messages. Wait for the relevant human change.
    const roster = (test: (players: LobbyPlayer[]) => boolean) =>
      spectator.take("lobby", undefined, m => test(m.players));
    await roster(players => players.length === 10 && players.every(p => p.colour === null));
    players[1].send({ t: "colour", colour: "Blue" });
    await roster(list => list.find(p => p.id === joined[0].id)?.colour === "Blue");
    host.send({ t: "colour", colour: "Blue" });
    assert.equal((await host.take("error")).code, "colour-taken");
    host.send({ t: "colour", colour: "Invisible" });
    assert.equal((await host.take("error")).code, "colour-invalid");
    players[1].send({ t: "colour", colour: null });
    await roster(list => list.every(p => p.colour === null));
    players[2].send({ t: "colour", colour: "Blue" });
    await roster(list => list.find(p => p.id === joined[1].id)?.colour === "Blue");
    players[1].send({ t: "colour", colour: "Yellow" });
    await roster(list => list.find(p => p.id === joined[0].id)?.colour === "Yellow");

    host.send({ t: "ready", ready: true, listed: false, llm: false });
    for (const peer of players.slice(1, -1)) peer.send({ t: "ready", ready: true });
    const waiting = await roster(list => list.filter(p => p.ready).length === 9);
    assert.equal(waiting.started, false);
    assert.equal(waiting.countdown, null, "the last human must agree");
    assert.deepEqual(waiting.agents, []);
    players.at(-1)!.send({ t: "ready", ready: true, listed: true });
    const agreed = await roster(list => list.every(p => p.ready));
    assert.equal(agreed.countdown, 3);
    assert.equal(agreed.started, false);
    const views = await Promise.all([...players, spectator].map(async p => {
      const start = await p.take("bcast", "start");
      assert.deepEqual(start.assign, agreed.assign);
      assert.equal(new Set(Object.values(start.assign)).size, 10);
      assert.equal(start.assign[joined[0].id], "Yellow");
      assert.equal(start.assign[joined[1].id], "Blue");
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
    listedHost.send(hostReady);
    const full = await listedHost.take("lobby", undefined, m => m.countdown === 3) as RoomMsg & CrewView;
    assert.equal(full.agents.length, 9);
    assert(full.agents.every(a => a.ready));
    assert.deepEqual(await matches(browser), [], "a listed room stays private during countdown");
    const { matchId, assign: liveAssign } = await listedHost.take("bcast", "start");
    assert.deepEqual(liveAssign, full.assign);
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
      assert.equal(start.assign[joined[0].id], "Yellow");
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
    console.log("Online OK: 10 seats, colour selection, sequential AI joins, unanimous readiness, countdown cancellation, overflow, private and listed spectators, redaction, host loss, reconnect, restart, server-owned AI");
  } finally {
    for (const socket of clients) socket.terminate();
    server.shutdown();
    rmSync(storage, { recursive: true, force: true });
  }
}
main().catch(e => { console.error(e); process.exitCode = 1; });
