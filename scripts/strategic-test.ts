import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Sim } from "../src/engine/sim";
import { StrategicAgents } from "../src/engine/strategy";
import { TASKS } from "../src/engine/tasks";

const map = JSON.parse(readFileSync(new URL("../public/data/map.json", import.meta.url), "utf8"));
const sim = new Sim(map, { seed: 2, imposter: "Blue", preGameTicks: 0 });
const agents = new StrategicAgents(sim);
sim.strategicTasks = true;
const agent = sim.ent("Red");
const task = TASKS[0];
agent.x = task.pos[0]; agent.y = task.pos[1];
agents.suggestTask("Red", task.id);
for (let i = 0; i < 180; i++) { agents.decide("Red"); sim.tick++; }
assert.equal(sim.tasksDone, 1, "agent completes a task after working at its location");
assert(!agents.remaining("Red").includes(task.id), "completed task is remembered");
for (let i = 0; i < 180; i++) { agents.decide("Red"); sim.tick++; }
assert.equal(sim.tasksDone, 1, "a completed task cannot be credited twice");

const humanImposter = new Sim(map, { seed: 3, human: "Blue", imposter: "Blue", preGameTicks: 0 });
humanImposter.taskCompleted("wires", "Red");
assert.equal(humanImposter.tasksDone, 1, "a crew task is credited even when the host is the imposter");
humanImposter.taskCompleted("wires", "Blue");
assert.equal(humanImposter.tasksDone, 1, "imposter tasks do not count");
const openMap = { ...map, walls: [] };
const walking = new Sim(openMap, { seed: 4, imposter: "Blue", humans: ["Blue", "Black", "Brown", "Green", "Orange", "Pink", "Purple", "White", "Yellow"], preGameTicks: 0 });
const walker = walking.ent("Red");
walker.x = TASKS[0].pos[0] - 400; walker.y = TASKS[0].pos[1];
const navigator = new StrategicAgents(walking);
navigator.suggestTask("Red", TASKS[0].id);
walking.strategicTasks = true;
walking.llm = (c) => c === "Red" ? navigator.decide(c) : null;
for (let i = 0; i < 1000 && walking.tasksDone === 0; i++) walking.step();
assert.equal(walking.tasksDone, 1, "agent navigates to and completes its chosen task");
const obstacleMap = { ...map, walls: [[TASKS[0].pos[0] - 250, TASKS[0].pos[1] - 200, 64, 300]] };
const detour = new Sim(obstacleMap, { seed: 4, imposter: "Blue", humans: ["Blue", "Black", "Brown", "Green", "Orange", "Pink", "Purple", "White", "Yellow"], preGameTicks: 0 });
detour.ent("Red").x = TASKS[0].pos[0] - 400; detour.ent("Red").y = TASKS[0].pos[1];
const around = new StrategicAgents(detour); around.suggestTask("Red", TASKS[0].id); detour.strategicTasks = true;
detour.llm = (c) => c === "Red" ? around.decide(c) : null;
for (let i = 0; i < 1800 && detour.tasksDone === 0; i++) detour.step();
assert.equal(detour.tasksDone, 1, "agent navigates around a wall to reach its objective");
const shared = new Sim(map, {seed: 8, human: "Red", imposter: "Blue", preGameTicks: 0});
const aiCrew = shared.allColours.filter(c => c !== "Red" && shared.role(c) === "CREW");
for (let i = 0; i < 26; i++) shared.taskCompleted(`simulated-${i}`, aiCrew[i % aiCrew.length]);
assert.notEqual(shared.phase, "over", "human-game task goal does not resolve early");
shared.taskCompleted("simulated-final", aiCrew[0]);
assert.equal(shared.winner, "CREW", "AI crew can reach the shared goal without idle human input");
console.log("strategic agent task checks passed");
