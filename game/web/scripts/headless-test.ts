// Runs full matches without a browser to sanity-check the engine.
import { readFileSync } from "node:fs";
import { Sim } from "../src/engine/sim";

const map = JSON.parse(readFileSync(new URL("../public/data/map.json", import.meta.url), "utf8"));
const stats = { CREW: 0, IMPOSTER: 0, ticks: [] as number[], kills: 0, meetings: 0 };
for (let seed = 1; seed <= 30; seed++) {
  const s = new Sim(map, { seed, preGameTicks: 0 });
  let n = 0;
  while (s.phase !== "over" && n++ < 200000) s.step();
  if (s.phase !== "over") throw new Error(`seed ${seed} never finished`);
  stats[s.winner!]++;
  stats.ticks.push(s.tick);
  stats.kills += s.eventLog.filter((e) => e.kind === "kill").length;
  stats.meetings += s.eventLog.filter((e) => e.kind === "meeting").length;
  for (const e of s.entities.values()) {
    if (!Number.isFinite(e.x) || e.x < -100 || e.x > map.pixelWidth + 100) throw new Error("entity escaped map");
  }
}
console.log(JSON.stringify({ ...stats, avgTicks: Math.round(stats.ticks.reduce((a, b) => a + b) / stats.ticks.length), ticks: undefined }));
