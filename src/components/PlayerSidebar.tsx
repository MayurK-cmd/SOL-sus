"use client";

import { useState } from "react";

export function PlayerControls({ online = false }: { online?: boolean }) {
  return (
    <dl className="player-controls">
      <div><dt>Move</dt><dd><kbd>WASD</kbd></dd></div>
      <div><dt>Interact</dt><dd><kbd>Space</kbd></dd></div>
      <div><dt>Map</dt><dd><kbd>Tab</kbd></dd></div>
      {online
        ? <div><dt>Mute mic</dt><dd><kbd>M</kbd></dd></div>
        : <div><dt>Pause</dt><dd><kbd>P</kbd></dd></div>}
      <div><dt>Kill</dt><dd><kbd>Enter</kbd></dd></div>
      <div><dt>Hop vents</dt><dd><kbd>Alt</kbd></dd></div>
      <div><dt>Lights</dt><dd><kbd>Ctrl</kbd></dd></div>
      <div><dt>Reactor</dt><dd><kbd>Shift</kbd></dd></div>
    </dl>
  );
}

export default function PlayerSidebar({ online = false }: { online?: boolean }) {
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
          <PlayerControls online={online} />
          <p>Press Esc to close a task. On touchscreens, use the buttons below the game.</p>
        </section>
      )}
    </aside>
  );
}
