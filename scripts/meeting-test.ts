import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { SimpleAgent } from "../src/engine/agents";
import type { Colour } from "../src/engine/constants";
import { Sim, type MapData } from "../src/engine/sim";

const map: MapData = JSON.parse(readFileSync(new URL("../public/data/map.json", import.meta.url), "utf8"));

function setup(seed: number, ship = map) {
  const s = new Sim(ship, { seed, human: "Blue", imposter: "White", preGameTicks: 0 });
  s.meetingCooldown = s.killCooldown = 0;
  // Everyone except Green is away from the kill in Admin. Blue is at the button.
  s.allColours.forEach((c, i) => {
    const [x, y] = ship.playerSpawns[i % ship.playerSpawns.length];
    Object.assign(s.ent(c), { x, y });
  });
  Object.assign(s.ent("White"), { x: 3648, y: 1608 });
  Object.assign(s.ent("Red"), { x: 3720, y: 1608 });
  Object.assign(s.ent("Green"), { x: 3672, y: 1704 });
  Object.assign(s.ent("Blue"), { x: 3300, y: 790 });
  return s;
}

function finishMeeting(s: Sim, skippingHumans: Iterable<Colour> = ["Blue"]) {
  assert.equal(s.phase, "meeting");
  for (let i = 0; i < 1500 && s.phase === "meeting"; i++) {
    if (s.meetingPhase === 2 && !s.votes.has("Blue")) {
      for (const c of skippingHumans) s.humanVote(null, c);
    }
    s.step();
  }
  assert.notEqual(s.phase, "meeting");
  assert.equal(s.votes.get("Blue"), null, "a human can still skip");
}

for (let seed = 0; seed < 100; seed++) {
  const s = setup(seed);
  assert(s.tryKill("White", "Red"));
  assert.equal(s.pressEmergencyButton("Blue"), "ok");
  assert.equal(s.fullLog.at(-1)?.data?.body, false, "the button is distinct from reporting a body");
  const listener = s.agents.get("Yellow");
  assert(listener instanceof SimpleAgent);
  assert(!listener.publicClaims.has("White"), "the witness has not yet spoken");
  assert.deepEqual(s.snapshot().dialogue, []);
  finishMeeting(s);
  assert.deepEqual(s.dialogueMessages[0], { colour: "Green", text: "I saw White kill Red." });
  assert.equal(s.votes.get("Green"), "White");
  assert(listener.publicClaims.has("White"), "testimony reached other bots through discussion");
  assert.equal(s.ejected, "White", "a clear sighting outweighs skips in this uncontested meeting");
}

{
  const s = setup(0);
  assert(s.tryKill("White", "Red"));
  s.step(); // Green discovers the body and reports it automatically.
  assert.equal(s.meetingTrigger, "Green");
  assert.equal(s.fullLog.at(-1)?.data?.body, true);
  finishMeeting(s);
  assert.equal(s.dialogueMessages[0].text, "I saw White kill Red.");
  assert.equal(s.ejected, "White");
}

{
  // Two eyewitnesses should each give their own account. A human majority
  // can still skip, and the witnesses remember the kill next meeting.
  const s = setup(0);
  Object.assign(s.ent("Yellow"), { x: 3696, y: 1608 });
  for (const c of s.allColours) if (c !== "Green" && c !== "Yellow") s.humans.add(c);
  assert(s.tryKill("White", "Red"));
  for (let round = 0; round < 2; round++) {
    s.meetingCooldown = 0;
    s.startMeeting("Blue");
    finishMeeting(s, s.humans);
    assert.equal(s.phase, "playing");
    assert.equal(s.dialogueMessages.length, 2);
    for (const { colour, text } of s.dialogueMessages) {
      assert.equal(text, "I saw White kill Red.");
      assert.equal(s.votes.get(colour), "White");
    }
  }
}

for (const scenario of ["behind wall", "killed before meeting", "human witness"]) {
  const ship: MapData = scenario === "behind wall" ? { ...map, walls: [...map.walls, [3600, 1698, 230, 4]] } : map;
  const s = setup(0, ship);
  if (scenario === "human witness") s.humans.add("Green");
  assert(s.tryKill("White", "Red"));
  if (scenario === "killed before meeting") {
    s.killCooldown = 0;
    assert(s.tryKill("White", "Green"));
  }
  assert.equal(s.pressEmergencyButton("Blue"), "ok");
  finishMeeting(s);
  assert(!s.dialogueMessages.some(m => m.text.includes("White")), scenario);
  assert(![...s.votes.values()].includes("White"), scenario);
  if (scenario !== "behind wall") assert(!s.votes.has("Green"), scenario);
}

{
  const s = setup(0);
  const [x, y] = map.vents[0];
  for (const c of ["White", "Green"] as const) Object.assign(s.ent(c), { x, y });
  assert(s.toggleVent("White"));
  assert.equal(s.pressEmergencyButton("Blue"), "ok");
  finishMeeting(s);
  assert(s.dialogueMessages.some(m => m.colour === "Green" && m.text === "I saw White use a vent."));
  assert.equal(s.votes.get("Green"), "White");
}
console.log("Meeting checks passed for witnessed kills, body reports, wall occlusion, dead and human witnesses, and vents");
