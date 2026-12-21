// A real loopback WebSocket server and independently connected player and watcher sockets.
import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import WebSocket from "ws";
import { startServer } from "../server/multiplayer";
import { Match } from "../server/match";
import { GameRoom, Peer, PUBLIC_MATCH, type SavedRoom } from "../server/rooms";
import { SimpleAgent } from "../src/engine/agents";
import {
  AUTO_MEETING_INTERVAL, COLOURS, FPS, MAX_GAME_TICKS, MEETING_ALERT_TICKS, MEETING_DIALOGUE_TICKS,
  PRE_GAME_TRADING_TICKS, type Colour,
} from "../src/engine/constants";
import type { CrewView } from "../src/engine/crew-lobby";
import { playerEvent } from "../src/engine/public-events";
import type { LobbyPlayer, RoomMsg } from "../src/net/room";
import type { MapData, ReplayFrame, Snapshot } from "../src/engine/sim";
import { GAS_CAN_POS, TASKS, taskDef } from "../src/engine/tasks";
import { taskPath } from "./task-paths-test";

/** Build a replayable two-ghost checkpoint with normal human inputs on the real ship. */
function ghostCheckpoint(map: MapData): SavedRoom {
  const seats = COLOURS.map((colour, i) => ({ id: i + 1, name: colour, colour, token: colour, expires: 0 }));
  const game = Match.create(map, seats.map(p => p.id), false, Object.fromEntries(seats.map(p => [p.id, p.colour])), 1);
  const { sim } = game;
  const step = (ticks: number) => { for (let i = 0; i < ticks; i++) game.step(); };
  assert.equal(sim.imposter, "Orange");
  const killer = sim.ent("Orange");
  for (const victim of ["Red", "Purple"] as const) {
    const e = sim.ent(victim);
    for (const { key, ticks } of taskPath([killer.x, killer.y], [e.x, e.y])) {
      const direction = { w: "up", a: "left", s: "down", d: "right" }[key];
      for (let left = ticks; left > 0; left -= FPS) {
        game.input("Orange", { [direction]: true });
        step(Math.min(FPS, left));
      }
    }
    game.release("Orange");
    step(sim.killCooldown);
    game.input("Orange", { kill: true });
    step(1);
    game.release("Orange");
    assert(!e.alive && sim.ghosts.has(victim));
  }
  const bodies = sim.deadBodies.map(b => ({ ...b }));
  const fly = ([x, y]: [number, number]) => {
    // Travel straight through the cafeteria wall and the engine bulkheads.
    for (let i = 0; i < 180; i++) {
      const g = sim.ghosts.get("Red")!;
      const dx = x - g.x, dy = y - g.y;
      if (Math.abs(dx) < 35 && Math.abs(dy) < 35) return game.release("Red");
      game.input("Red", Math.abs(dx) >= 35 ? { right: dx > 0, left: dx < 0 } : { down: dy > 0, up: dy < 0 });
      step(4);
    }
    assert.fail("ghost could not reach " + [x, y]);
  };
  assert(!game.send("Red", { k: "act", a: "gas" }), "ghost cannot pick up fuel remotely");
  fly(GAS_CAN_POS);
  assert(game.send("Red", { k: "act", a: "gas" }));
  assert(!game.send("Red", { k: "task", id: "fuel" }), "ghost must reach the engine");
  fly(taskDef("fuel").pos);
  assert(game.send("Red", { k: "task", id: "fuel" }));
  assert(!game.send("Red", { k: "task", id: "fuel" }));
  assert.equal(sim.tasksDone, 1);
  assert.deepEqual(sim.deadBodies, bodies, "the body stays reportable where the victim died");
  fly(taskDef("wires").pos);
  for (const a of ["emergency", "lights", "reactor", "vent", "tp"] as const) {
    assert(!game.send("Red", { k: "act", a }), "ghosts cannot use " + a);
  }
  return { code: "TEST", host: 1, nextId: 11, seats, maxPlayers: 10, game: game.save(), savedAt: Date.now() };
}

function checkGhostMeeting(map: MapData, checkpoint: SavedRoom) {
  const room = new GameRoom(checkpoint.code, 10, map, () => {}, () => {});
  room.restore(structuredClone(checkpoint));
  const connect = (colour?: Colour) => {
    const messages: RoomMsg[] = [];
    const peer = new Peer({ readyState: 1, bufferedAmount: 0,
      send(raw: string) { messages.push(JSON.parse(raw)); } } as WebSocket);
    if (colour) room.resume(peer, colour);
    else room.watch(peer, false);
    return { peer, messages };
  };
  const red = connect("Red"), purple = connect("Purple"), white = connect("White"), orange = connect("Orange");
  const spectator = connect();
  const signal = (from: typeof red, to: typeof red) => {
    const before = to.messages.length;
    room.message(from.peer, { t: "to", kind: "voice", to: to.peer.seat!.id, hello: true });
    return to.messages[before]?.from === from.peer.seat!.id;
  };
  assert(signal(red, purple) && signal(white, orange), "voice works within each group");
  assert(!signal(red, white) && !signal(orange, purple), "live and dead voice groups are separate");
  room.advance(AUTO_MEETING_INTERVAL + MEETING_ALERT_TICKS + MEETING_DIALOGUE_TICKS - checkpoint.game!.steps);
  const ballot = { t: "to-host", k: "vote", target: "Orange", matchId: checkpoint.game!.id };
  room.message(red.peer, ballot);
  room.message(white.peer, ballot);
  room.advance(3);
  const meeting: Snapshot = white.messages.findLast(m => m.kind === "snap")!.s;
  assert.deepEqual(meeting.votes, [["White", "Orange"]], "ghosts cannot vote");
  assert(!signal(red, white), "a meeting still keeps ghost voice private");
  room.advance(MAX_GAME_TICKS);
  const final: Snapshot = white.messages.findLast(m => m.kind === "snap")!.s;
  assert.equal(final.phase, "over");
  assert.equal(final.ghosts, undefined);
  assert.equal(spectator.messages.findLast(m => m.kind === "snap")!.s.ghosts, undefined);
  const track: ReplayFrame[] = spectator.messages.findLast(m => m.kind === "track")!.track;
  const body = final.ents.find(e => e[0] === "Red")!;
  assert(track.every(frame => frame.positions.every(([c, x, y]) => c !== "Red" || (x === body[1] && y === body[2]))),
    "stationary Red's replay cannot trace the ghost to its tasks");
  assert(signal(red, white) && signal(orange, purple), "voice groups reunite after the round");
}

/** Drive a seeded round using the actual room protocol and game clock. */
function checkTaskProgress(map: MapData) {
  // Seed 1 deals fuel to Red. Seeds 2 and 4 cover an Imposter and a crew
  // member without fuel, even when they stand directly on the pickup.
  const round = (seed: number) => Match.create(map, [1], false, { 1: "Red" }, seed);
  for (const seed of [2, 4]) {
    const game = round(seed);
    const e = game.sim.ent("Red");
    assert.equal(game.sim.role("Red"), seed === 2 ? "IMPOSTER" : "CREW");
    assert(!game.sim.assignedTasks("Red").includes("fuel"));
    [e.x, e.y] = GAS_CAN_POS;
    assert(!game.send("Red", { k: "act", a: "gas" }));
    const other = TASKS.find(t => t.id !== "fuel" && !game.sim.assignedTasks("Red").includes(t.id))!;
    [e.x, e.y] = other.pos;
    assert(!game.send("Red", { k: "task", id: other.id }));
    assert.equal(game.sim.tasksDone, 0);
  }
  const emptyTank = round(1);
  const e = emptyTank.sim.ent("Red");
  [e.x, e.y] = taskDef("fuel").pos;
  assert(!emptyTank.send("Red", { k: "task", id: "fuel" }), "fuel cannot be delivered without the can");

  const packets: RoomMsg[] = [];
  const peer = new Peer({ readyState: 1, bufferedAmount: 0,
    send(raw: string) { packets.push(JSON.parse(raw)); } } as WebSocket);
  const seat = { id: 1, name: "Crew", token: "test", colour: "Red" as const, expires: 0 };
  const createRoom = () => new GameRoom("TASK", 1, map, () => {}, () => {});
  let room = createRoom();
  room.restore({ code: "TASK", maxPlayers: 1, seats: [seat], host: 1, nextId: 2, game: round(1).save(), savedAt: Date.now() });
  room.resume(peer, seat.token);
  const start = () => packets.findLast(m => m.kind === "start")!;
  const { assigned, matchId } = start();
  assert(assigned.includes("fuel"));
  const send = (command: object) => room.message(peer, { t: "to-host", matchId, ...command });
  const walk = (target: [number, number]) => {
    const snapshot: Snapshot = packets.findLast(m => m.kind === "snap")!.s;
    const [, x, y] = snapshot.ents.find(row => row[0] === "Red")!;
    const movement = { w: "up", a: "left", s: "down", d: "right" };
    for (const { key, ticks } of taskPath([x, y], target)) {
      for (let left = ticks; left > 0; left -= FPS) {
        send({ k: "in", i: { [movement[key]]: true } });
        room.advance(Math.min(FPS, left));
      }
    }
    send({ k: "in", i: {} });
  };
  const restart = () => {
    room.disconnect(peer);
    const saved = JSON.parse(JSON.stringify(room.save()));
    room = createRoom();
    room.restore(saved);
    room.resume(peer, seat.token);
    assert.deepEqual(start().assigned, assigned);
  };
  const expected = (id: "gas" | "fuel", accepted: boolean, done: string[], hasGasCan: boolean) => {
    send(id === "gas" ? { k: "act", a: "gas" } : { k: "task", id });
    assert.deepEqual(packets.at(-1), { t: accepted ? "task-accepted" : "task-rejected", matchId, id, done, hasGasCan });
  };
  expected("gas", false, [], false);
  walk(GAS_CAN_POS);
  expected("gas", true, [], true);
  expected("gas", false, [], true);
  expected("fuel", false, [], true);
  restart();
  assert.equal(start().hasGasCan, true);
  walk(taskDef("fuel").pos);
  expected("fuel", true, ["fuel"], false);
  expected("fuel", false, ["fuel"], false);
  restart();
  assert.equal(start().hasGasCan, false);
  assert.deepEqual(start().done, ["fuel"]);
  assert.equal(packets.findLast(m => m.kind === "snap")!.s.tasksDone, 1);
}

async function main() {
  const map = JSON.parse(readFileSync("public/data/map.json", "utf8"));
  checkTaskProgress(map);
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

  const checkpoint = ghostCheckpoint(map);
  checkGhostMeeting(map, checkpoint);
  const storage = mkdtempSync(join(tmpdir(), "solsus-room-test-"));
  writeFileSync(join(storage, checkpoint.code + ".json"), JSON.stringify(checkpoint));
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
    assert.equal(start.assigned, undefined);
    const snapshot: Snapshot = (await client.take("bcast", "snap")).s;
    const history = await client.take("bcast", "ev");
    assert.equal(snapshot.imposter, null);
    assert.equal(snapshot.killCooldown, 0);
    assert.equal(snapshot.sabotageCd, 0);
    assert(!JSON.stringify(history.ev).includes("Imposter:"));
    return snapshot;
  };
  const checkGhostViews = async () => {
    const connect = async (token?: Colour) => {
      const client = await open();
      const room = checkpoint.code;
      client.send(token ? { t: "resume", room, token } : { t: "watch", room });
      const start = await client.take("bcast", "start");
      const snapshot: Snapshot = (await client.take("bcast", "snap")).s;
      return { ...client, snapshot, done: start.done };
    };
    const [red, purple, crew, imposter, spectator] = await Promise.all([
      connect("Red"), connect("Purple"), connect("White"), connect("Orange"), connect(),
    ]);
    const others = [crew, imposter, spectator];
    const ghost = (s: Snapshot, c: Colour) => s.ghosts?.find(row => row[0] === c);
    assert(ghost(red.snapshot, "Purple") && ghost(purple.snapshot, "Red"));
    assert.deepEqual(red.done, ["fuel"]);
    const x = ghost(red.snapshot, "Red")![1];
    for (const p of others) {
      assert.equal(p.snapshot.ghosts, undefined, "no ghosts in initial live or spectator views");
      const history = await p.take("bcast", "ev");
      const task = history.ev.find((e: { kind: string }) => e.kind === "task");
      assert(task && !/Red|fuel/i.test(JSON.stringify(task)), "ghost work cannot reveal a name or location");
    }
    const panel = { t: "to-host", matchId: checkpoint.game!.id, k: "task", id: "wires" };
    red.send(panel);
    assert.deepEqual((await red.take("task-rejected")).done, ["fuel"], "a stale living task cannot complete after death");
    red.send({ ...panel, ghost: true });
    assert.deepEqual((await red.take("task-accepted")).done, ["fuel", "wires"]);
    const input = (right: boolean) => red.send({ t: "to-host", matchId: checkpoint.game!.id, k: "in", i: { right } });
    input(true);
    const moved: Snapshot = (await purple.take("bcast", "snap", m => (ghost(m.s, "Red")?.[1] ?? 0) > x + 20)).s;
    input(false);
    for (const p of others) {
      const next: Snapshot = (await p.take("bcast", "snap", m => m.s.tick >= moved.tick)).s;
      assert.equal(next.ghosts, undefined, "no ghost movement in public updates");
      assert.deepEqual(next.ents.find(e => e[0] === "Red"), p.snapshot.ents.find(e => e[0] === "Red"));
      assert.deepEqual(next.bodies, p.snapshot.bodies);
    }
    const resumed = await connect("Red");
    assert(ghost(resumed.snapshot, "Red")![1] > x + 20, "resuming keeps the new ghost position");
    assert.deepEqual(resumed.done, ["fuel", "wires"]);
    for (const p of [purple, ...others, resumed]) p.socket.terminate();
  };
  try {
    await once(server.http, "listening");
    await checkGhostViews();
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
      if (p === spectator) assert.equal(start.assigned, undefined);
      else {
        assert.equal(start.assigned.length, snapshot.imposter ? 0 : 5);
        assert.equal(new Set(start.assigned).size, start.assigned.length);
      }
      const history = await p.take("bcast", "ev");
      assert(!JSON.stringify(history.ev).includes("Imposter:"));
      return { id: start.matchId, snapshot, assigned: start.assigned };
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
      assert.deepEqual(start.assigned, views[1].assigned);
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
    console.log("Online OK: 10 seats, colour selection, AI joins, readiness, countdown cancellation, overflow, spectators, redaction, host loss, reconnect, restart, server-owned AI, task assignments, fuel delivery, ghost movement, privacy and voice groups");
  } finally {
    for (const socket of clients) socket.terminate();
    server.shutdown();
    rmSync(storage, { recursive: true, force: true });
  }
}
main().catch(e => { console.error(e); process.exitCode = 1; });
