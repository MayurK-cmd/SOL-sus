// Port of game/agent_controller.py (SimpleAgent + dialogue templates).
import { Colour, DIRECTIONS, Direction } from "./constants";
import { Rng, choice, randInt } from "./rng";

export type Role = "IMPOSTER" | "CREW";

export interface Observation {
  position: [number, number];
  nearby_agents: Colour[];
  alive_agents: Colour[];
  dead_agents: Colour[];
  role: Role;
  meeting_active: boolean;
  meeting_phase: "none" | "dialogue" | "voting";
  can_kill: boolean;
}

export type Action =
  | { type: "MOVE"; data: Direction }
  | { type: "KILL"; data: Colour }
  | { type: "VOTE"; data: Colour | null }
  | { type: "SPEAK"; data: string }
  | { type: "NONE" };

const ACCUSATION = [
  "I think {target} is suspicious.",
  "I saw {target} acting weird near the body.",
  "{target} was following me... very sus.",
  "Vote {target}! I'm pretty sure it's them.",
  "Has anyone else noticed {target} lurking around?",
];
const DEFENSE = [
  "I was just doing tasks, I swear!",
  "It's not me, I was nowhere near there.",
  "I've been in the other room the whole time.",
  "Why would I kill? Check my task progress!",
  "I'm innocent, you have to believe me.",
];
const UNCERTAINTY = [
  "Not enough info, maybe we should skip.",
  "I'm not sure who it is...",
  "Could be anyone at this point.",
  "I didn't see anything useful.",
  "Let's not vote randomly, we might lose.",
];
const OBSERVATION = [
  "I saw {target} near the body area.",
  "{target} was running away from the scene.",
  "I was with {safe} so it's not them.",
  "The body was found near {room}, anyone there?",
  "{target} has been quiet... too quiet.",
];
const IMPOSTER_DEFLECT = [
  "I think it's {target}, they've been acting sus.",
  "Why is everyone looking at me? Check {target}!",
  "I saw {target} vent! ...wait, no, maybe not.",
  "{target} was near the body, not me!",
  "Let's focus on {target}, I have a bad feeling.",
];
const ROOMS = ["Cafeteria", "Medbay", "Electrical", "Storage", "Admin", "Navigation", "Reactor"];

export interface AgentController {
  role: Role;
  agentId: Colour;
  getAction(obs: Observation): Action;
  resetVote(): void;
}

export class SimpleAgent implements AgentController {
  currentDirection: Direction;
  directionTicks = 0;
  directionDuration: number;
  hasVoted = false;
  hasSpoken = false;
  voteTarget: Colour | null = null;
  wallStuckCounter = 0;
  lastPos: [number, number] | null = null;

  constructor(public agentId: Colour, public role: Role, private rng: Rng) {
    this.currentDirection = choice(rng, DIRECTIONS);
    this.directionDuration = randInt(rng, 30, 120);
  }

  generateDialogue(obs: Observation): string {
    const r = this.rng;
    const alive = obs.alive_agents;
    const candidates = alive.filter((a) => a !== this.agentId);
    const target: string = candidates.length ? choice(r, candidates) : "someone";
    let template: string;

    if (this.role === "IMPOSTER") {
      template = r() < 0.7 ? choice(r, IMPOSTER_DEFLECT) : choice(r, DEFENSE);
      this.voteTarget = (candidates.length ? (target as Colour) : null);
    } else {
      const roll = r();
      if (roll < 0.4) {
        template = choice(r, ACCUSATION);
        this.voteTarget = target as Colour;
      } else if (roll < 0.6) {
        template = choice(r, OBSERVATION);
        this.voteTarget = target as Colour;
      } else if (roll < 0.8) {
        template = choice(r, UNCERTAINTY);
        this.voteTarget = null;
      } else {
        template = choice(r, DEFENSE);
        this.voteTarget = candidates.length ? choice(r, candidates) : null;
      }
    }
    const safes = alive.filter((a) => a !== target && a !== this.agentId);
    const safe = alive.length > 1 && safes.length ? choice(r, safes) : this.agentId;
    const room = choice(r, ROOMS);
    return template.replace("{target}", target).replace("{safe}", safe).replace("{room}", room);
  }

  getAction(obs: Observation): Action {
    const r = this.rng;
    if (obs.meeting_active) {
      if (obs.meeting_phase === "dialogue") {
        if (!this.hasSpoken) {
          this.hasSpoken = true;
          return { type: "SPEAK", data: this.generateDialogue(obs) };
        }
        return { type: "NONE" };
      }
      if (obs.meeting_phase === "voting") {
        if (!this.hasVoted) {
          this.hasVoted = true;
          if (this.voteTarget && obs.alive_agents.includes(this.voteTarget)) {
            return { type: "VOTE", data: this.voteTarget };
          }
          const cands: (Colour | null)[] = obs.alive_agents.filter((a) => a !== this.agentId);
          cands.push(null);
          return { type: "VOTE", data: choice(r, cands) };
        }
        return { type: "NONE" };
      }
      return { type: "NONE" };
    }

    this.hasVoted = false;
    this.hasSpoken = false;
    this.voteTarget = null;

    const cur = obs.position;
    if (this.lastPos) {
      const dx = Math.abs(cur[0] - this.lastPos[0]);
      const dy = Math.abs(cur[1] - this.lastPos[1]);
      this.wallStuckCounter = dx < 1 && dy < 1 ? this.wallStuckCounter + 1 : 0;
    }
    this.lastPos = cur;

    if (this.wallStuckCounter > 10) {
      this.wallStuckCounter = 0;
      this.currentDirection = choice(r, DIRECTIONS);
      this.directionDuration = randInt(r, 20, 60);
      this.directionTicks = 0;
    }

    if (this.role === "IMPOSTER" && obs.can_kill) {
      if (obs.nearby_agents.length && r() < 0.5) {
        return { type: "KILL", data: choice(r, obs.nearby_agents) };
      }
    }

    this.directionTicks += 1;
    if (this.directionTicks >= this.directionDuration) {
      this.currentDirection = choice(r, DIRECTIONS);
      this.directionDuration = randInt(r, 30, 120);
      this.directionTicks = 0;
    }
    return { type: "MOVE", data: this.currentDirection };
  }

  resetVote() {
    this.hasVoted = false;
    this.hasSpoken = false;
    this.voteTarget = null;
  }
}
