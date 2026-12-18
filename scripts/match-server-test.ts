// Server-run match checks (no network, no chain): the match pauses at the end of the betting window
// until the Imposter is picked (VRF stand-in), nothing names the Imposter before that, the pick is
// not the one the seed alone would give, the seed is only revealed after the match and matches its
// commitment, and re-running seed + Imposter reproduces the winner and the replay hash.
import { readFileSync } from "node:fs";
import { Sim, type SimEvent } from "../src/engine/sim";
import { buildReplay } from "../src/chain/replay";
import { MatchHost, seedCommitment, type MatchInfo, type StreamMsg } from "../src/server/match";

const map = JSON.parse(readFileSync(new URL("../public/data/map.json", import.meta.url), "utf8"));

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(`assert: ${msg}`);
}

async function runOne(seed?: number) {
  // Stand-in for the VRF callback: slow, and deliberately not the seed's own Imposter.
  let pickCalls = 0;
  let tickAtPick = -1;
  const host: MatchHost = new MatchHost({
    realtime: false, chain: false, map, seed,
    pickImposter: async (colours) => {
      pickCalls++;
      tickAtPick = host.sim!.preGameTimer;
      const seedOwn = new Sim(map, { seed: (host as unknown as { currentSeed: number }).currentSeed }).imposter;
      await new Promise((r) => setTimeout(r, 30));
      return colours.find((c) => c !== seedOwn)!;
    },
  });
  const msgs: StreamMsg[] = [];
  host.subscribe((m) => msgs.push(m));
  for (let i = 0; i < 200 && !(host.info?.status === "over" && host.lastReplay); i++) await new Promise((r) => setTimeout(r, 10));
  assert(host.info?.status === "over" && host.lastReplay, "match finished");
  host.stop();
  assert(pickCalls === 1, `Imposter picked exactly once (${pickCalls})`);
  assert(tickAtPick === host.sim!.preGameTicks - 1, `pick happens at the last pre-game tick (${tickAtPick})`);
  return { host, msgs, info: host.info as MatchInfo };
}

async function check(seed?: number) {
  const { msgs, info, host } = await runOne(seed);

  // 1. seed: hidden until over, then revealed and matching the commitment published up front
  const infos = msgs.filter((m): m is Extract<StreamMsg, { t: "match" }> => m.t === "match").map((m) => m.info);
  assert(infos.length >= 2, "match info streamed");
  const commit = infos[0].seedCommit;
  assert(infos.every((i) => i.seedCommit === commit), "commitment never changes");
  assert(infos.filter((i) => i.status !== "over").every((i) => i.seed === null), "seed hidden before the match ends");
  assert(info.seed !== null && seedCommitment(info.seed) === commit, "revealed seed matches its commitment");
  if (seed !== undefined) assert(info.seed === seed, "fixed seed revealed");

  // 2. betting window: no snapshot or log line names the Imposter until trading locks
  let locked = false;
  let pregameSnaps = 0;
  let sawImposterLine = false;
  for (const m of msgs) {
    if (m.t === "snap") {
      if (m.s.phase === "pregame") {
        pregameSnaps++;
        assert(m.s.imposter === null, "imposter hidden in pre-game snapshot");
      } else assert(typeof m.s.imposter === "string" && m.s.imposter, "imposter present once play starts");
    }
    if (m.t === "ev") {
      for (const e of m.ev as SimEvent[]) {
        if (e.kind === "trading_locked") locked = true;
        if (e.kind === "info" && e.text.startsWith("Imposter:")) {
          assert(locked, "Imposter log line only after trading locks");
          sawImposterLine = true;
        }
      }
    }
  }
  assert(pregameSnaps > 0, "pre-game snapshots were streamed");
  assert(locked && sawImposterLine, "held-back Imposter line is released after the lock");

  // 3. the Imposter came from the pick, not from the seed
  assert(info.imposter && info.imposterSource === "local", "imposter and its source published");
  assert(new Sim(map, { seed: info.seed }).imposter !== info.imposter, "seed alone does not determine the Imposter");
  const lockedSnaps = msgs.filter((m) => m.t === "snap" && m.s.phase !== "pregame") as Extract<StreamMsg, { t: "snap" }>[];
  assert(lockedSnaps.every((m) => m.s.imposter === info.imposter), "every in-play snapshot shows the picked Imposter");

  // 4. anyone can verify: re-running seed + Imposter reproduces the match
  const replay = new Sim(map, { seed: info.seed, imposter: info.imposter as Sim["imposter"] });
  while (replay.phase !== "over") replay.step();
  const r = await buildReplay(replay);
  assert(replay.winner === info.winner, `winner reproduces (${replay.winner} vs ${info.winner})`);
  assert(r.hash === info.replayHash, "replay hash reproduces from the revealed seed");
  assert(host.lastReplay!.events.length === r.events.length, "published replay events match");
  return { seed: info.seed, winner: info.winner, hash: info.replayHash!.slice(0, 12), snaps: msgs.filter((m) => m.t === "snap").length };
}

(async () => {
  const fixed = await check(4242);
  const random = await check();
  console.log(`server-run match checks passed ${JSON.stringify({ fixed, random })}`);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
