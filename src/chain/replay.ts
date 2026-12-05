// Port of EventLogger (the original Python EventLogger): same event shape, same
// "|"-joined sorted-key JSON, same SHA-256 replay hash, same game_log_<id>.json export.
import type { Sim, SimEvent } from "~/engine/sim";

interface ChainEvent {
  t: number;
  type: string;
  agent_id: string | null;
  data: Record<string, unknown>;
}

const TYPE: Partial<Record<SimEvent["kind"], string>> = {
  kill: "KILL", meeting: "MEETING_START", speak: "SPEAK", vote: "VOTE", eject: "EJECT", win: "GAME_END",
};

export function toChainEvents(sim: Sim): ChainEvent[] {
  const out: ChainEvent[] = [{ t: 0, type: "GAME_START", agent_id: null, data: {} }];
  for (const e of sim.fullLog) {
    const type = TYPE[e.kind];
    if (!type) continue;
    const d = (e.data ?? {}) as Record<string, any>;
    const t = e.tick / 60;
    switch (e.kind) {
      case "kill": out.push({ t, type, agent_id: d.killer, data: { victim: d.victim } }); break;
      case "meeting": out.push({ t, type, agent_id: d.trigger, data: {} }); break;
      case "speak": out.push({ t, type, agent_id: d.agent, data: { message: d.message } }); break;
      case "vote": out.push({ t, type, agent_id: d.voter, data: { target: d.target ?? null } }); break;
      case "eject": out.push({ t, type, agent_id: d.ejected, data: { was_imposter: d.wasImposter } }); break;
      case "win": out.push({ t, type, agent_id: null, data: { winner: d.winner, imposter: d.imposter } }); break;
    }
  }
  return out;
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
