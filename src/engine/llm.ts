"use client";
// Browser side of the OpenClaw LLM agents (game/openclaw_agent.py). Dialogue and votes are
// requested from /api/agent when a meeting reaches the matching phase; until an answer arrives
// the agent simply waits its turn, and after a timeout falls back to SimpleAgent.
import { useRef } from "react";
import type { Colour } from "./constants";
import type { Action } from "./agents";
import type { Sim } from "./sim";

const PERSONALITIES = {
  IMPOSTER: ["aggressive", "subtle"],
  CREW: ["detective", "follower", "balanced"],
} as const;
const TIMEOUT_TICKS = 240;

type Slot = { state: "pending" | "ready" | "failed"; since: number; text?: string; target?: Colour | null };

export function useAgentBrain() {
  const ref = useRef<LlmBrain | null>(null);
  if (!ref.current) ref.current = new LlmBrain();
  return ref.current;
}

export class LlmBrain {
  private dialogue = new Map<Colour, Slot>();
  private votes = new Map<Colour, Slot>();
  private personality = new Map<Colour, string>();
  private lastPhase = -1;
  private lastMeetingTick = -1;
  private disabled = false;
  private memory = new Map<Colour, string[]>();

  /** Called every sim tick while LLM mode is on. */
  tick(sim: Sim) {
    if (this.disabled) {
      sim.llm = null;
      return;
    }
    sim.llm = (c, obs) => this.decide(sim, c, obs.meeting_phase);
    if (sim.phase !== "meeting") {
      this.lastPhase = -1;
      return;
    }
    if (sim.meetingTimer === 0 && sim.meetingPhase === 0 && this.lastMeetingTick !== sim.tick) {
      this.dialogue.clear();
      this.votes.clear();
      this.lastMeetingTick = sim.tick;
    }
    if (sim.meetingPhase !== this.lastPhase) {
      this.lastPhase = sim.meetingPhase;
      if (sim.meetingPhase === 1) this.requestAll(sim, "dialogue");
      if (sim.meetingPhase === 2) this.requestAll(sim, "vote");
    }
  }

  private persona(sim: Sim, c: Colour) {
    let p = this.personality.get(c);
    if (!p) {
      const list = PERSONALITIES[sim.role(c)];
      p = list[Math.floor(Math.random() * list.length)];
      this.personality.set(c, p);
    }
    return p;
  }

  private requestAll(sim: Sim, kind: "dialogue" | "vote") {
    const slots = kind === "dialogue" ? this.dialogue : this.votes;
    for (const c of sim.aliveColours()) {
      if (sim.humans.has(c)) continue;
      slots.set(c, { state: "pending", since: sim.tick });
      const body = {
        kind,
        agent: c,
        role: sim.role(c),
        personality: this.persona(sim, c),
        alive: sim.aliveColours().filter((x) => x !== c),
        dead: sim.allColours.filter((x) => !sim.ent(x).alive),
        dialogue: sim.dialogueMessages.map((m) => ({ agent: m.colour, text: m.text })),
        votes: Object.fromEntries(sim.votes),
        memory: this.memory.get(c) ?? [],
      };
      fetch("/api/agent", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) })
        .then(async (r) => {
          if (r.status === 503) {
            this.disabled = true; // no API key configured on the server
            throw new Error("llm not configured");
          }
          if (!r.ok) throw new Error(String(r.status));
          return r.json() as Promise<{ text?: string; target?: Colour | null }>;
        })
        .then((j) => {
          const s = slots.get(c);
          if (s) Object.assign(s, { state: "ready", text: j.text, target: j.target });
        })
        .catch(() => {
          const s = slots.get(c);
          if (s) s.state = "failed";
        });
    }
  }

  private decide(sim: Sim, c: Colour, phase: string): Action | "wait" | null {
    if (sim.humans.has(c)) return null;
    const slots = phase === "dialogue" ? this.dialogue : phase === "voting" ? this.votes : null;
    const s = slots?.get(c);
    if (!s || s.state === "failed") return null;
    if (s.state === "pending") return sim.tick - s.since > TIMEOUT_TICKS ? null : "wait";
    if (phase === "dialogue") return s.text ? { type: "SPEAK", data: s.text } : null;
    const alive = sim.aliveColours();
    const t = s.target && alive.includes(s.target) && s.target !== c ? s.target : null;
    return { type: "VOTE", data: t };
  }
}
