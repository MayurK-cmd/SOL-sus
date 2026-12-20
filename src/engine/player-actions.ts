import type { Sim } from "./sim";

export interface PlayerAction {
  label: string;
  key: string;
  code: string;
}

const none: readonly PlayerAction[] = [];
const imposter: readonly PlayerAction[] = [
  { label: "Kill", key: "Enter", code: "Enter" },
  { label: "Hop vent", key: "Alt", code: "AltLeft" },
  { label: "Lights", key: "Ctrl", code: "ControlLeft" },
  { label: "Reactor", key: "Shift", code: "ShiftLeft" },
];
const venting = imposter.filter(action => action.code !== "Enter");
const lights = [{ label: "Fix lights", key: "Ctrl", code: "ControlLeft" }];
const reactor = [{ label: "Fix reactor", key: "Shift", code: "ShiftLeft" }];

/** The touch bar and keyboard guide share the same role-specific actions. */
export function playerActions(sim: Sim): readonly PlayerAction[] {
  const me = sim.human;
  if (!me || sim.phase !== "playing" || !sim.ent(me).alive) return none;
  if (sim.isActiveImposter(me)) return sim.hidden.has(me) ? venting : imposter;
  if (sim.night) return lights;
  if (sim.reactorCritical) return reactor;
  return none;
}
