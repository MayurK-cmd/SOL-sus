"use client";

import { useEffect, useRef } from "react";
import type { PlayerAction } from "~/engine/player-actions";

const directions = [
  ["ArrowUp", "↑", "Move up"], ["ArrowLeft", "←", "Move left"],
  ["ArrowDown", "↓", "Move down"], ["ArrowRight", "→", "Move right"],
];

function press(code: string, down: boolean) {
  window.dispatchEvent(new KeyboardEvent(down ? "keydown" : "keyup", { code, cancelable: true }));
}

/** Map separate fingers to the same actions as the keyboard, including held fire. */
export default function TouchControls({ mode, actions = [] }: {
  mode: "online" | "play" | "watch";
  actions?: readonly PlayerAction[];
}) {
  const active = useRef(new Map<number, string>());
  const pending = useRef(new Map<string, number>());
  const release = (id: number) => {
    const code = active.current.get(id);
    active.current.delete(id);
    if (!code || [...active.current.values()].includes(code)) return;
    // Even a short tap must span at least one game tick.
    if (code.startsWith("Arrow") || code === "Space" || code === "Enter") {
      pending.current.set(code, window.setTimeout(() => {
        pending.current.delete(code);
        press(code, false);
      }, 40));
    } else press(code, false);
  };
  useEffect(() => {
    const clear = () => {
      pending.current.forEach((timer, code) => { window.clearTimeout(timer); press(code, false); });
      pending.current.clear();
      active.current.forEach(code => press(code, false));
      active.current.clear();
    };
    window.addEventListener("blur", clear);
    return () => {
      clear();
      window.removeEventListener("blur", clear);
    };
  }, []);

  const button = ([code, label, description]: string[]) => (
    <button key={code} type="button" aria-label={description || label}
      onPointerDown={(e) => {
        e.preventDefault();
        e.currentTarget.setPointerCapture(e.pointerId);
        window.clearTimeout(pending.current.get(code));
        pending.current.delete(code);
        active.current.set(e.pointerId, code);
        press(code, true);
      }}
      onPointerUp={(e) => release(e.pointerId)}
      onPointerCancel={(e) => release(e.pointerId)}
      onLostPointerCapture={(e) => release(e.pointerId)}
      onContextMenu={(e) => e.preventDefault()}
      onClick={(e) => {
        if (e.detail === 0) { press(code, true); press(code, false); }
      }}
    >{label}</button>
  );
  if (mode === "watch") return (
    <div className="touch-controls watch-controls">
      {button(["Tab", "Next camera"])}
      {button(["KeyP", "Pause / resume"])}
    </div>
  );
  return (
    <div className="touch-controls">
      <div className="touch-pad">{directions.map(button)}</div>
      <div className="touch-actions">
        {button(["Space", "Use / fire"])}
        {button(["Tab", "Map"])}
        {actions.map(action => button([action.code, action.label]))}
        {button(["Escape", mode === "play" ? "Close / pause" : "Close"])}
      </div>
    </div>
  );
}
