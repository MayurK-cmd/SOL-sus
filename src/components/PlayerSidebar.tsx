"use client";

import { useState } from "react";
import type { PlayerAction } from "~/engine/player-actions";

interface ControlsProps {
  online?: boolean;
  actions?: readonly PlayerAction[];
}

export function PlayerControls({ online = false, actions = [] }: ControlsProps) {
  return (
    <dl className="player-controls">
      <div><dt>Move</dt><dd><kbd>WASD</kbd></dd></div>
      <div><dt>Interact</dt><dd><kbd>Space</kbd></dd></div>
      <div><dt>Map</dt><dd><kbd>Tab</kbd></dd></div>
      {online
        ? <div><dt>Mute mic</dt><dd><kbd>M</kbd></dd></div>
        : <div><dt>Pause</dt><dd><kbd>P</kbd></dd></div>}
      {actions.map(action => (
        <div key={action.code}><dt>{action.label}</dt><dd><kbd>{action.key}</kbd></dd></div>
      ))}
    </dl>
  );
}

export default function PlayerSidebar({ online, actions }: ControlsProps) {
  const [open, setOpen] = useState(false);
  return (
    <aside className="match-sidebar player-sidebar">
      <button type="button" className="controls-toggle" aria-expanded={open}
        onMouseDown={e => e.preventDefault()} onClick={() => setOpen(value => !value)}>
        Controls
      </button>
      {open && (
        <section className="match-panel">
          <h3>Keyboard controls</h3>
          <PlayerControls online={online} actions={actions} />
          <p>Press Esc to close a task. On touchscreens, use the buttons below the game.</p>
        </section>
      )}
    </aside>
  );
}
