import { createHash } from "node:crypto";
import { SimpleAgent, type PublicIntent } from "../engine/agents";
import { COLOURS, type Colour } from "../engine/constants";
import type { Sim } from "../engine/sim";
import { callLlm, llmConfig, modelFor, parseJsonObject, type LlmEnv } from "./llm-provider";

/**
 * Per-agent meeting speech written by an LLM on the relay.
 *
 * The rule-based SimpleAgent still decides every action, accusation and vote;
 * the LLM only voices the stance it already chose. Speech never changes game
 * state (listeners react to the intent, not the words), so a late, failed or
 * rejected reply just leaves the agent's own line in place and replays stay
 * deterministic. Each agent's prompt is built from what that agent can know.
 */

/** Everything one agent may know when it speaks. Never includes other players' roles. */
export interface AgentView {
  you: Colour;
  role: "CREW" | "IMPOSTER";
  persona: { name: string; description: string; voice: string[] };
  stance: { act: PublicIntent["act"]; target?: Colour; claimedRoom?: string };
  draft: string;
  meeting: { calledBy: Colour | null; bodyReported: boolean; alive: Colour[]; dead: Colour[] };
  notes: { lastRoom: string; suspects: { colour: Colour; level: number }[] };
}

export function agentView(sim: Sim, colour: Colour): AgentView | null {
  const agent = sim.agents.get(colour);
  if (!(agent instanceof SimpleAgent) || !agent.intent) return null;
  const obs = sim.observation(colour);
  const meeting = [...sim.fullLog].reverse().find(e => e.kind === "meeting");
  const { act, target, claimedRoom } = agent.intent;
  const suspects = [...agent.suspicion.entries()]
    .filter(([c, level]) => c !== colour && level > 0.2 && obs.alive_agents.includes(c))
    .sort((a, b) => b[1] - a[1]).slice(0, 3)
    .map(([c, level]) => ({ colour: c, level: Math.round(level * 10) / 10 }));
  return {
    you: colour,
    role: obs.role,
    persona: { name: agent.personality.name, description: agent.personality.description.slice(0, 240), voice: agent.personality.voice.slice(0, 5) },
    stance: { act, ...(target ? { target } : {}), ...(claimedRoom ? { claimedRoom } : {}) },
    draft: agent.intent.line,
    meeting: { calledBy: sim.meetingTrigger, bodyReported: meeting?.data?.body === true, alive: obs.alive_agents, dead: obs.dead_agents },
    notes: { lastRoom: agent.lastRoom, suspects },
  };
}

const ACT_GUIDE: Record<PublicIntent["act"], string> = {
  reportBody: "You found the body and are reporting it.",
  accuse: "Accuse the target. Sound as sure as your notes justify.",
  defend: "Someone accused you. Defend yourself without accusing anyone else.",
  agree: "Back up the accusation against the target.",
  doubt: "Push back on the accusation against the target.",
  claimAlibi: "Say where you were (claimedRoom).",
  skipVote: "You have no solid lead. Suggest skipping the vote.",
  afterEjectionRight: "React to the ejection.",
  afterEjectionWrong: "React to the ejection.",
  idleBanter: "Make brief small talk about the meeting.",
};

export const SPEECH_SYSTEM = [
  "You voice one player in SOL-sus, a social-deduction game on a spaceship. Ten coloured players; one is secretly the imposter.",
  "Write the single line your player says in this emergency meeting.",
  "Rules: keep exactly the given stance (same act, same target); add no new accusations or facts beyond the input;",
  "only name colours that appear as you, the target, the caller or the dead; one or two short sentences, under 160 characters;",
  "stay in the persona's voice; never reveal your own role.",
  'Reply with JSON only: {"line": "..."}',
].join(" ");

export function speechPrompt(view: AgentView): string {
  const roleNote = view.role === "IMPOSTER"
    ? "You are the imposter. Blend in and never admit it. Your stance may be a lie; deliver it convincingly."
    : "You are crew. You do not know who the imposter is.";
  return `${roleNote}\nGoal: ${ACT_GUIDE[view.stance.act]}\n${JSON.stringify(view)}`;
}

/** Accept a line only if it keeps the stance and names no one it shouldn't. */
export function acceptLine(view: AgentView, raw: string): string | null {
  const reply = parseJsonObject(raw);
  const line = typeof reply?.line === "string" ? reply.line.replace(/\s+/g, " ").trim() : "";
  if (!line || line.length > 200) return null;
  const allowed = new Set<string>([view.you, ...view.meeting.dead, ...(view.stance.target ? [view.stance.target] : []), ...(view.meeting.calledBy ? [view.meeting.calledBy] : [])]);
  const named = COLOURS.filter(c => new RegExp(`\\b${c}\\b`, "i").test(line));
  if (named.some(c => !allowed.has(c))) return null;
  if (view.stance.target && ["accuse", "agree", "doubt"].includes(view.stance.act) && !named.includes(view.stance.target)) return null;
  if (/\b(i am|i'm|im)\s+(the\s+)?impost/i.test(line)) return null;
  return line;
}

export interface SpeechEvent { meeting: number; colour: Colour; source: "llm" | "fallback"; reason?: string; model: string; promptHash: string; latencyMs: number }

export interface ServerBrainOptions {
  /** Most LLM calls one match may make (bounds cost). */
  maxCalls?: number;
  timeoutMs?: number;
  env?: LlmEnv;
  send?: typeof fetch;
  onEvent?: (e: SpeechEvent) => void;
}

export class ServerBrain {
  private meeting: Sim["dialogueOrder"] | null = null;
  private meetingNo = 0;
  private controller: AbortController | null = null;
  calls = 0;
  readonly events: SpeechEvent[] = [];
  constructor(private opts: ServerBrainOptions = {}) {}

  static enabled(env: LlmEnv = process.env) { return llmConfig(env).ready; }

  /** Call once per simulation step; starts every speaker's request when a meeting opens. */
  tick(sim: Sim) {
    const meeting = sim.phase === "meeting" && sim.meetingPhase < 2 ? sim.dialogueOrder : null;
    if (meeting === this.meeting) return;
    this.controller?.abort();
    this.controller = null;
    this.meeting = meeting;
    if (!meeting) return;
    this.meetingNo++;
    const controller = this.controller = new AbortController();
    const max = this.opts.maxCalls ?? 60;
    for (const colour of meeting) {
      if (sim.humans.has(colour) || sim.spoken.has(colour)) continue;
      const view = agentView(sim, colour);
      const agent = sim.agents.get(colour);
      // First-hand eyewitness reports keep their exact wording.
      if (!view || !(agent instanceof SimpleAgent) || agent.intent?.reason) continue;
      if (this.calls >= max) { this.record(colour, "fallback", "budget", view, 0); continue; }
      this.calls++;
      void this.speak(sim, agent, agent.intent!, view, meeting, controller.signal);
    }
  }

  private async speak(sim: Sim, agent: SimpleAgent, intent: PublicIntent, view: AgentView, meeting: Sim["dialogueOrder"], signal: AbortSignal) {
    const started = Date.now();
    const prompt = speechPrompt(view);
    let reason = "rejected";
    try {
      const text = await callLlm({ system: SPEECH_SYSTEM, prompt, model: modelFor(view.you, this.opts.env), maxTokens: Number((this.opts.env ?? process.env).LLM_MAX_OUTPUT_TOKENS) || 80, timeoutMs: this.opts.timeoutMs, signal }, this.opts.env, this.opts.send);
      const line = acceptLine(view, text);
      const current = this.meeting === meeting && sim.phase === "meeting" && sim.meetingPhase < 2;
      if (line && current && agent.intent === intent && !agent.hasSpoken) {
        intent.line = line;
        intent.source = "llm";
        return this.record(view.you, "llm", undefined, view, Date.now() - started, prompt);
      }
      reason = !line ? "rejected" : "late";
    } catch (e) {
      reason = e instanceof Error && (e.name === "TimeoutError" || e.name === "AbortError") ? "timeout" : "error";
    }
    this.record(view.you, "fallback", reason, view, Date.now() - started, prompt);
  }

  private record(colour: Colour, source: SpeechEvent["source"], reason: string | undefined, view: AgentView, latencyMs: number, prompt = speechPrompt(view)) {
    const e: SpeechEvent = {
      meeting: this.meetingNo, colour, source, ...(reason ? { reason } : {}),
      model: modelFor(colour, this.opts.env),
      promptHash: createHash("sha256").update(SPEECH_SYSTEM).update(prompt).digest("hex").slice(0, 16),
      latencyMs,
    };
    this.events.push(e);
    this.opts.onEvent?.(e);
  }
}
