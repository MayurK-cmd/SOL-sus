import type { Colour } from "./constants";
import type { SimEvent } from "./sim";

/** Only the killer and victim hear a kill. Spectators have no assigned colour. */
export function shouldPlayKillSound(e: SimEvent, me: Colour | null): boolean {
  return me !== null && e.kind === "kill" && (e.data?.killer === me || e.data?.victim === me);
}

/** The referee's log is for replays. A participant only receives public facts. */
export function playerEvent(e: SimEvent, me: Colour | null): SimEvent | null {
  if (e.kind === "info" && e.text.startsWith("Imposter:")) return null;
  if (e.kind === "vent" && e.data?.agent !== me) return null;
  if (e.kind === "sabotage") return { ...e, data: { system: e.data?.system } };
  if (e.kind === "task" && e.data?.fake) return null;
  if (e.kind === "kill" && e.data?.killer !== me) {
    const victim = e.data?.victim;
    return { tick: e.tick, kind: "kill", text: victim + " was killed.", data: { victim } };
  }
  return e;
}
