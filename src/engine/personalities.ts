import p0 from "../data/agent_personalities/aster.json";
import p1 from "../data/agent_personalities/beacon.json";
import p2 from "../data/agent_personalities/cipher.json";
import p3 from "../data/agent_personalities/dove.json";
import p4 from "../data/agent_personalities/echo.json";
import p5 from "../data/agent_personalities/flint.json";
import p6 from "../data/agent_personalities/glimmer.json";
import p7 from "../data/agent_personalities/harbor.json";
import p8 from "../data/agent_personalities/indigo.json";
import p9 from "../data/agent_personalities/juno.json";
import p10 from "../data/agent_personalities/kite.json";
import p11 from "../data/agent_personalities/lumen.json";
import p12 from "../data/agent_personalities/moss.json";
import p13 from "../data/agent_personalities/nova.json";
import p14 from "../data/agent_personalities/orbit.json";
import p15 from "../data/agent_personalities/pixel.json";
import p16 from "../data/agent_personalities/quill.json";
import p17 from "../data/agent_personalities/ripple.json";
import p18 from "../data/agent_personalities/sable.json";
import p19 from "../data/agent_personalities/tango.json";
import { COLOURS, type Colour } from "./constants";
import { mulberry32, shuffle, type Rng } from "./rng";
export type Situation = "reportBody" | "accuse" | "defend" | "agree" | "doubt" | "claimAlibi" | "skipVote" | "afterEjectionRight" | "afterEjectionWrong" | "idleBanter";
export type Personality = { id: string; name: string; description: string; traits: Record<"aggression" | "taskFocus" | "suspicion" | "sociability" | "bravery" | "deceptionSkill" | "talkativeness" | "stubbornness", number>; voice: string[]; lines: Record<Situation, string[]> };
export const PERSONALITIES: Personality[] = [p0,p1,p2,p3,p4,p5,p6,p7,p8,p9,p10,p11,p12,p13,p14,p15,p16,p17,p18,p19];
export function assignPersonalities(rng: Rng): Personality[] { return shuffle(rng, [...PERSONALITIES]); }

/** Both the waiting room and simulation use the same cast, before roles are drawn. */
export function matchCast(seed: number, player: Colour, rng = mulberry32(seed)) {
  const spawnColours = shuffle(rng, [...COLOURS]);
  // Red is the original cafeteria seat. Swapping just two colours lets
  // everyone else keep their profile and spawn when the solo player repicks.
  if (player !== "Red") {
    const cafeteria = spawnColours.indexOf("Red");
    const chosen = spawnColours.indexOf(player);
    spawnColours[cafeteria] = player;
    spawnColours[chosen] = "Red";
  }
  const order = [player, ...spawnColours.filter(c => c !== player)];
  const profiles = assignPersonalities(mulberry32(seed ^ 0x7198f));
  return { spawnColours, profiles: new Map(order.map((c, i) => [c, profiles[i]])) };
}
