import { readFileSync } from "node:fs";
import { Sim } from "../src/engine/sim";
const map = JSON.parse(readFileSync(new URL("../public/data/map.json", import.meta.url), "utf8"));
let seed = 1;
let s: Sim;
for (;; seed++) { s = new Sim(map, { seed, human: "Red", preGameTicks: 0 }); if (s.role("Red") === "IMPOSTER") break; }
const out: Record<string, unknown> = { seed };
for (let i = 0; i < 1000; i++) s.step();
out.reactor = s.toggleReactor("Red");
out.lightsWhileReactor = s.toggleLights("Red");
// stand at the panel and fix as "crew" would
const e = s.ent("Red"); e.x = 889; e.y = 999;
out.fix = s.toggleReactor("Red");
out.cdAfterFix = s.sabotageCd;
for (let i = 0; i < 1000; i++) s.step();
out.lights = s.toggleLights("Red");
// vent: teleport onto a vent rect
const v = map.vents[0]; e.x = v[0]; e.y = v[1];
out.prompt = s.humanPrompt().label;
out.vent = s.toggleVent("Red");
for (let i = 0; i < 60; i++) s.step();
out.tp = s.ventTeleport("Red");
// emergency button
const b = map.emergencyButton; e.x = b[0]; e.y = b[1];
for (let i = 0; i < 60; i++) s.step();
out.btn = s.pressEmergencyButton("Red");
console.log(JSON.stringify(out));
