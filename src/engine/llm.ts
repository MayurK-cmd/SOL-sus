"use client";
import { useRef } from "react";
import { SimpleAgent, type PublicIntent } from "./agents";
import type { Sim } from "./sim";
import { COLOURS } from "./constants";
import { BUILD_LLM_MODE } from "./llm-mode.generated";

export type LlmMode = "off" | "lite" | "full";
export function useAgentBrain() { const ref = useRef<LlmBrain | null>(null); if (!ref.current) ref.current = new LlmBrain(); return ref.current; }
/** Optional text polish only. Requests never block the simulation or choose actions. */
export class LlmBrain {
  private sim: Sim | null = null;
  private phase = -1;
  private calls = 0;
  private requested = false;
  private busy = false;
  constructor(private mode: LlmMode = BUILD_LLM_MODE, private send: typeof fetch = fetch) {}
  get callCount() { return this.calls; }
  tick(sim: Sim) {
    if (this.sim !== sim) { this.sim = sim; this.calls = 0; this.phase = -1; this.busy = false; this.requested = false; }
    if (sim.phase !== "meeting") { this.phase = -1; this.requested = false; return; }
    if (sim.meetingPhase === this.phase) return;
    this.phase = sim.meetingPhase;
    if (sim.meetingPhase > 1 || this.requested || this.mode === "off" || this.busy || (this.mode === "lite" && this.calls >= 8)) return;
    this.requested = true;
    const intents: PublicIntent[] = [];
    for (const c of sim.aliveColours()) {
      if (sim.humans.has(c)) continue;
      const agent = sim.agents.get(c);
      if (agent instanceof SimpleAgent) intents.push(agent.intent ?? agent.prepareIntent(sim.observation(c)));
    }
    if (!intents.length) return;
    this.busy = true;
    const run = async () => {
      if (this.mode === "lite") await this.rewrite(sim, intents);
      else for (const intent of intents) {
        if (this.sim !== sim || sim.phase !== "meeting" || sim.meetingPhase > 1) break;
        await this.rewrite(sim, [intent]);
      }
    };
    void run().finally(() => { if (this.sim === sim) this.busy = false; });
  }
  private async rewrite(sim: Sim, intents: PublicIntent[]) {
    const body = { kind: "rewrite", intents: intents.map(({speaker,act,target,claimedRoom,line,voice}) => ({speaker,act,target,claimedRoom,line,voice})) };
    for (let attempt = 0; attempt < 2 && (this.mode !== "lite" || this.calls < 8); attempt++) {
      const controller = new AbortController();
      let timer: ReturnType<typeof setTimeout>;
      const timeout = new Promise<never>((_resolve, reject) => { timer = setTimeout(() => { controller.abort(); reject(new Error("timeout")); }, 4000); });
      try {
        this.calls++;
        const res = await Promise.race([this.send("/api/agent", { method:"POST", headers:{"content-type":"application/json"}, body:JSON.stringify(body), signal:controller.signal }), timeout]);
        if (res.status === 429 && attempt === 0 && (this.mode !== "lite" || this.calls < 8)) { await new Promise(resolve => setTimeout(resolve, 250)); continue; }
        if (!res.ok) return;
        const result = await res.json() as { lines?: Record<string,string> };
        if (this.sim !== sim || sim.phase !== "meeting" || sim.meetingPhase > 1) return;
        for (const intent of intents) {
          const agent = sim.agents.get(intent.speaker); const line = result.lines?.[intent.speaker];
          if (agent instanceof SimpleAgent && !agent.hasSpoken && agent.intent === intent && typeof line === "string" && line.length <= 240) {
            const mentionsOther = COLOURS.some(c => c !== intent.speaker && c !== intent.target && new RegExp(`\\b${c}\\b`, "i").test(line));
            if (!mentionsOther && !/\b(imposter|impostor)\b/i.test(line)) intent.line = line;
          }
        }
        return;
      } catch { return; } finally { clearTimeout(timer!); }
    }
  }
}
