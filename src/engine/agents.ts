import { Colour, DIRECTIONS, Direction } from "./constants";
import { Rng, choice, randInt } from "./rng";
import { PERSONALITIES, type Personality, type Situation } from "./personalities";

export type Role = "IMPOSTER" | "CREW";
export interface Observation { position: [number, number]; nearby_agents: Colour[]; alive_agents: Colour[]; dead_agents: Colour[]; role: Role; meeting_active: boolean; meeting_phase: "none" | "dialogue" | "voting"; can_kill: boolean; }
export type Action = { type: "MOVE"; data: Direction; maxDistance?: number } | { type: "KILL"; data: Colour } | { type: "VOTE"; data: Colour | null } | { type: "SPEAK"; data: string } | { type: "NONE" };
export interface PublicIntent { speaker: Colour; act: Situation; target?: Colour; reason?: "kill" | "vent"; claimedRoom?: string; claimedAtTick?: number; line: string; voice: string[]; /** Set when a server-side LLM wrote the line. */ source?: "llm" }
export interface AgentController { role: Role; agentId: Colour; getAction(obs: Observation): Action; resetVote(): void; }

/** Local social reasoning: evidence is supplied only by simulation witnesses. */
export class SimpleAgent implements AgentController {
  currentDirection: Direction; directionTicks = 0; directionDuration: number;
  hasVoted = false; hasSpoken = false; voteTarget: Colour | null = null;
  wallStuckCounter = 0; lastPos: [number, number] | null = null;
  readonly suspicion = new Map<Colour, number>();
  readonly usedLines = new Set<string>();
  readonly publicClaims = new Map<Colour, number>();
  // One imposter per round. Keep the strongest first-hand observation across
  // meetings, even if the witness later sees someone else near the body.
  private sighting: { target: Colour; reason: "kill"; victim: Colour } | { target: Colour; reason: "vent" } | null = null;
  lastRoom = "the ship";
  private seenRooms = new Map<Colour, { room: string; tick: number }>();
  private lastRoomTick = -1;
  private nextSituation: Situation | null = null;
  private reaction: { act: Situation; target?: Colour } | null = null;
  markSituation(situation: Situation) { this.nextSituation = situation; }
  intent: PublicIntent | null = null;
  constructor(public agentId: Colour, public role: Role, private rng: Rng, public personality: Personality = PERSONALITIES[0]) {
    this.currentDirection = choice(rng, DIRECTIONS); this.directionDuration = randInt(rng,30,120);
  }
  witnessKill(killer: Colour, victim: Colour) {
    this.sighting = { target: killer, reason: "kill", victim };
    this.suspicion.set(killer, 3);
  }
  witness(target: Colour, evidence: "body" | "vent" | "task" | "alone" | "contradiction") {
    if (target === this.agentId) return;
    if (evidence === "vent") this.sighting ??= { target, reason: "vent" };
    const weights = { body: 0.3, vent: 1, task: -0.2, alone: 0.45, contradiction: 0.55 };
    const rate = 0.5 + this.personality.traits.suspicion;
    this.suspicion.set(target, Math.max(-1, Math.min(3, (this.suspicion.get(target) ?? 0) + weights[evidence] * rate)));
  }
  observeRoom(room: string, nearby: Colour[], tick: number) {
    this.lastRoom = room; this.lastRoomTick = tick;
    for (const c of nearby) this.seenRooms.set(c, { room, tick });
  }
  /** Hearing a public accusation is distinct from personally witnessing an event. */
  hear(intent: PublicIntent) {
    if (intent.speaker === this.agentId || this.intent?.reason) return;
    const seen = this.seenRooms.get(intent.speaker);
    if (intent.act === "claimAlibi" && seen && seen.tick === intent.claimedAtTick && seen.room !== "the ship" && intent.claimedRoom && intent.claimedRoom !== "the ship" && intent.claimedRoom !== seen.room) this.witness(intent.speaker, "contradiction");
    if (intent.act === "accuse" && intent.target === this.agentId && !this.hasSpoken) this.reaction = { act: "defend" };
    if (!intent.target || intent.target === this.agentId || intent.act !== "accuse") return;
    // A specific account carries more weight than a guess. It remains a
    // public claim, so listeners still weigh their own evidence and traits.
    const testimony = intent.reason === "kill" ? 0.75 : intent.reason === "vent" ? 0.5 : 0;
    if (!this.hasSpoken) {
      const suspicion = this.suspicion.get(intent.target) ?? 0;
      const reconsiderSkip = intent.reason && this.intent?.act === "skipVote" && this.role === "CREW";
      if (reconsiderSkip || (suspicion > 0.2 && this.personality.traits.sociability > 0.55)) {
        this.reaction = { act: "agree", target: intent.target };
      } else if (suspicion < 0 && this.personality.traits.bravery > 0.5) {
        this.reaction = { act: "doubt", target: intent.target };
      }
    }
    const weight = testimony + 0.5 + this.personality.traits.sociability * 0.65 - this.personality.traits.stubbornness * 0.2;
    this.publicClaims.set(intent.target, (this.publicClaims.get(intent.target) ?? 0) + weight);
  }
  prepareIntent(obs: Observation): PublicIntent {
    const candidates = obs.alive_agents.filter(c => c !== this.agentId);
    const queued = this.nextSituation; this.nextSituation = null;
    const seen = this.sighting;
    if (seen && candidates.includes(seen.target)) {
      this.voteTarget = seen.target;
      const line = seen.reason === "kill" ? `I saw ${seen.target} kill ${seen.victim}.` : `I saw ${seen.target} use a vent.`;
      return this.intent = { speaker: this.agentId, act: "accuse", target: seen.target, reason: seen.reason, line, voice: this.personality.voice };
    }
    const ranked = [...candidates].sort((a,b) => (this.suspicion.get(b) ?? 0) - (this.suspicion.get(a) ?? 0));
    const best = ranked[0]; const score = best ? this.suspicion.get(best) ?? 0 : 0;
    const threshold = 0.65 - this.personality.traits.suspicion * 0.35 + this.personality.traits.stubbornness * 0.1;
    let target: Colour | undefined = score >= threshold ? best : undefined;
    if (this.role === "IMPOSTER" && !target && candidates.length && this.rng() < this.personality.traits.deceptionSkill) target = choice(this.rng, candidates);
    this.voteTarget = target ?? null;
    const act: Situation = queued ?? (target ? "accuse" : this.personality.traits.talkativeness > 0.78 && this.rng() < 0.35 ? "idleBanter" : this.rng() < this.personality.traits.talkativeness ? "claimAlibi" : "skipVote");
    const claimedRoom = act === "claimAlibi" && this.role === "IMPOSTER" && this.rng() < this.personality.traits.deceptionSkill ? choice(this.rng, ["the ship", "Cafeteria", "Reactor", "Electrical"]) : this.lastRoom;
    const lines = this.personality.lines[act];
    const available = lines.filter(line => !this.usedLines.has(`${act}:${line}`));
    let line = choice(this.rng, available.length ? available : lines);
    if (!available.length) {
      const suffixes = ["That is my view.", "I stand by that.", "Let's keep looking.", "We should pay attention.", "That's all I know."];
      const unused = lines.flatMap(base => suffixes.map(suffix => `${base} ${suffix}`)).filter(candidate => !this.usedLines.has(`${act}:${candidate}`));
      if (unused.length) line = choice(this.rng, unused);
    }
    this.usedLines.add(`${act}:${line}`);
    const text = line.replaceAll("{player}", target ?? "someone").replaceAll("{room}", claimedRoom).replaceAll("{task}", "a task");
    return this.intent = { speaker: this.agentId, act, ...(target && ["accuse", "agree", "doubt"].includes(act) ? { target } : {}), ...(act === "claimAlibi" ? { claimedRoom, claimedAtTick: this.lastRoomTick } : {}), line: text, voice: this.personality.voice };
  }
  speakSituation(act: Situation): string {
    const lines = this.personality.lines[act];
    const unused = lines.filter(line => !this.usedLines.has(`${act}:${line}`));
    const line = choice(this.rng, unused.length ? unused : lines);
    this.usedLines.add(`${act}:${line}`);
    return line.replaceAll("{player}", "someone").replaceAll("{room}", this.lastRoom).replaceAll("{task}", "a task");
  }
  generateDialogue(obs: Observation): string { return (this.intent ?? this.prepareIntent(obs)).line; }
  getAction(obs: Observation): Action {
    if (obs.meeting_active) {
      if (obs.meeting_phase === "dialogue" && !this.hasSpoken) {
        if (this.reaction) {
          const { act, target } = this.reaction; this.reaction = null;
          const lines = this.personality.lines[act];
          const unused = lines.filter(line => !this.usedLines.has(`${act}:${line}`));
          const selected = choice(this.rng, unused.length ? unused : lines);
          this.usedLines.add(`${act}:${selected}`);
          this.intent = { speaker: this.agentId, act, ...(target ? {target} : {}), line: selected.replaceAll("{player}",target ?? "someone").replaceAll("{room}",this.lastRoom).replaceAll("{task}","a task"), voice:this.personality.voice };
        }
        this.hasSpoken = true; return { type: "SPEAK", data: this.generateDialogue(obs) };
      }
      if (obs.meeting_phase === "voting" && !this.hasVoted) {
        this.hasVoted = true;
        const intent = this.intent ?? this.prepareIntent(obs);
        if (intent.reason && intent.target && obs.alive_agents.includes(intent.target)) return { type: "VOTE", data: intent.target };
        const contenders = obs.alive_agents.filter(c => c !== this.agentId);
        const score = (c: Colour) => (this.suspicion.get(c) ?? 0) + (this.publicClaims.get(c) ?? 0) * (1 - this.personality.traits.stubbornness * 0.5);
        const sorted = [...contenders].sort((a,b) => score(b) - score(a));
        const best = sorted[0];
        const choice = best && score(best) >= 0.65 && (score(best) > (sorted[1] ? score(sorted[1]) : 0)) ? best : this.voteTarget;
        return { type: "VOTE", data: choice && obs.alive_agents.includes(choice) ? choice : null };
      }
      return { type: "NONE" };
    }
    this.hasVoted = false; this.hasSpoken = false; this.intent = null;
    if (this.lastPos) this.wallStuckCounter = Math.abs(obs.position[0]-this.lastPos[0]) + Math.abs(obs.position[1]-this.lastPos[1]) < 1 ? this.wallStuckCounter+1 : 0;
    this.lastPos = obs.position;
    if (this.wallStuckCounter > 10 || ++this.directionTicks >= this.directionDuration) { this.wallStuckCounter=0; this.currentDirection=choice(this.rng,DIRECTIONS); this.directionDuration=randInt(this.rng,30,120); this.directionTicks=0; }
    if (this.role === "IMPOSTER" && obs.can_kill && obs.nearby_agents.length && this.rng() < 0.05 + this.personality.traits.aggression * 0.25) return { type:"KILL", data:choice(this.rng,obs.nearby_agents) };
    return { type:"MOVE", data:this.currentDirection };
  }
  resetVote() { this.hasVoted = false; this.hasSpoken = false; this.voteTarget = null; this.intent = null; this.publicClaims.clear(); this.reaction = null; }
  endMeeting() { this.seenRooms.clear(); }
}
