// Local match event export. Retain the timestamped event format and include the
// complete event stream, including the actions that explain a task or reactor win.
import type { Sim, SimEvent } from "~/engine/sim";

interface ChainEvent {
  t: number;
  type: string;
  agent_id: string | null;
  data: Record<string, unknown>;
}

const TYPE: Record<SimEvent["kind"], string> = {
  start: "GAME_START", info: "INFO", trading_locked: "TRADING_LOCKED", task: "TASK",
  vent: "VENT", sabotage: "SABOTAGE", fixed: "REPAIR",
  kill: "KILL", meeting: "MEETING_START", speak: "SPEAK", vote: "VOTE", eject: "EJECT", win: "GAME_END",
};

export function toChainEvents(sim: Sim): ChainEvent[] {
  const events = sim.fullLog.map((e) => {
    const data: Record<string, unknown> = { ...e.data, text: e.text };
    if (e.kind === "win") data.reason = e.text;
    if (e.kind === "eject") data.was_imposter = data.wasImposter;
    const actor = data.agent ?? data.killer ?? data.trigger ?? data.voter ?? data.ejected;
    return { t: e.tick / 60, type: TYPE[e.kind], agent_id: typeof actor === "string" ? actor : null, data };
  });
  const positions = sim.track.map(({ tick, positions }) => ({
    t: tick / 60, type: "POSITIONS", agent_id: null, data: { positions },
  }));
  // A final position sample can be stamped at the winning tick. Keep the
  // outcome last even when other events share that timestamp.
  const end = events.at(-1)?.type === "GAME_END" ? events.pop() : undefined;
  const timeline = [...events, ...positions].sort((a, b) => a.t - b.t);
  if (end) timeline.push(end);
  return timeline;
}

/** json.dumps(obj, sort_keys=True) — Python separators (", " and ": "). */
function pyJson(v: unknown): string {
  if (v === null || v === undefined) return "null";
  if (typeof v === "number") return Number.isInteger(v) ? String(v) : String(v);
  if (typeof v === "string" || typeof v === "boolean") return JSON.stringify(v);
  if (Array.isArray(v)) return "[" + v.map(pyJson).join(", ") + "]";
  const o = v as Record<string, unknown>;
  return "{" + Object.keys(o).sort().map((k) => `${JSON.stringify(k)}: ${pyJson(o[k])}`).join(", ") + "}";
}

export async function buildReplay(sim: Sim) {
  const events = toChainEvents(sim);
  const combined = events.map(pyJson).join("|");
  const h = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(combined));
  const hash = Array.from(new Uint8Array(h), (b) => b.toString(16).padStart(2, "0")).join("");
  return { hash, events, json: JSON.stringify(events, null, 2) };
}

export function downloadReplay(r: { hash: string; json: string }) {
  const blob = new Blob([r.json], { type: "application/json" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `game_log_${r.hash.slice(0, 8)}.json`;
  a.click();
  URL.revokeObjectURL(a.href);
}
