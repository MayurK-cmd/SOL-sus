"use client";

import { useState } from "react";
import type { SimEvent } from "~/engine/sim";
import MatchLog from "./MatchLog";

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

export default function PlayerSidebar({ events, online = false }: { events: SimEvent[]; online?: boolean }) {
  const [controls, setControls] = useState(false);
  return (
    <aside className="match-sidebar player-sidebar">
      <nav className="match-tabs" aria-label="Match sidebar">
        <button aria-pressed={!controls} onMouseDown={e => e.preventDefault()} onClick={() => setControls(false)}>Match log</button>
        <button aria-pressed={controls} onMouseDown={e => e.preventDefault()} onClick={() => setControls(true)}>Controls</button>
      </nav>
      <div hidden={controls}><MatchLog events={events} /></div>
      {controls && (
        <section className="match-panel">
          <h3>Keyboard controls</h3>
          <PlayerControls online={online} />
          <p>Press Esc to close a task. On touchscreens, use the buttons below the game.</p>
        </section>
      )}
    </aside>
  );
}
