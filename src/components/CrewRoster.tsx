"use client";

import { useEffect, useState } from "react";
import { COLOURS, FPS, type Colour } from "~/engine/constants";
import { CrewLobby, type CrewView } from "~/engine/crew-lobby";
import type { LobbyPlayer } from "~/net/room";
import ColourPicker from "./ColourPicker";

interface RosterProps {
  crew: CrewView;
  players: LobbyPlayer[];
  me: number;
  disabled?: boolean;
  onReady: (ready: boolean) => void;
}

export default function CrewRoster({ crew, players, me, disabled, onReady }: RosterProps) {
  const { agents, assign, countdown } = crew;
  const seats = [
    ...players.map(p => ({
      id: p.id, colour: assign[p.id], name: p.name, ready: p.ready && p.connected,
      tag: p.host ? "Host" : "", pending: p.connected ? "Not ready" : "Reconnecting…",
    })),
    ...agents.map(a => ({ ...a, id: a.name, tag: "AI", pending: "Joining…" })),
  ];
  const ready = players.find(p => p.id === me)?.ready ?? false;
  const total = COLOURS.length;
  const waiting = players.filter(p => !p.ready);
  const status = disabled ? "Connecting…"
    : countdown !== null ? `Starting in ${countdown}…`
    : players.some(p => !p.connected) ? "Waiting for a player to reconnect…"
    : seats.length < total || agents.some(a => !a.ready) ? "AI agents are joining…"
    : !ready ? "Ready up when you're set."
    : waiting.length ? `Waiting for ${waiting.length} player${waiting.length === 1 ? "" : "s"}…`
    : "Everyone is ready";

  return (
    <section className="crew-roster" aria-label="Match roster">
      <div className="crew-header">
        <div>
          <h2>Crew <span>{seats.length}/{total}</span> <small>{seats.filter(s => s.ready).length} ready</small></h2>
          <p role="status" className={countdown !== null ? "countdown" : undefined}>{status}</p>
        </div>
        <button className={ready ? "btn ghost" : "btn"} type="button" disabled={disabled}
          onClick={() => onReady(!ready)}>{ready ? "Unready" : "Ready"}</button>
      </div>
      <ul>
        {seats.map(s => (
          <li key={s.id} className={s.id === me ? "crew-self" : undefined}>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            {s.colour && <img src={`/assets/Images/Player/${s.colour}/${s.colour.toLowerCase()}_down_walk/step1.png`}
              alt="" width="30" height="40" />}
            <div>
              <div className="crew-name">
                <strong title={s.name}>{s.name}</strong>
                {s.id === me && s.name !== "You" && <span>(you)</span>}
                {s.tag && <small>{s.tag}</small>}
              </div>
              <div className="crew-detail">{s.colour} · <span className={s.ready ? "is-ready" : undefined}>
                {s.ready ? "Ready" : s.pending}
              </span></div>
            </div>
          </li>
        ))}
        {Array.from({ length: total - seats.length }, (_, i) => (
          <li className="crew-open" key={`open-${i}`} aria-hidden="true">Open seat</li>
        ))}
      </ul>
    </section>
  );
}

export interface SoloRound { seed: number; human: Colour }

export function SoloCrew({ colour, onColour, onReady, onStart }: {
  colour: Colour | null;
  onColour: (colour: Colour | null) => void;
  onReady: () => void;
  onStart: (round: SoloRound) => void;
}) {
  const [lobby] = useState(() => {
    const room = new CrewLobby(Math.floor(Math.random() * 2 ** 32), true);
    room.setPlayers([{ id: 1, colour }]);
    return room;
  });
  const [crew, setCrew] = useState(() => lobby.view());
  const [ready, setReady] = useState(false);

  useEffect(() => {
    const timer = window.setInterval(() => {
      if (!lobby.advance(FPS / 10, ready)) return;
      if (lobby.done) {
        window.clearInterval(timer);
        onStart({ seed: lobby.seed, human: lobby.assign[1] });
      } else setCrew(lobby.view());
    }, 100);
    return () => window.clearInterval(timer);
  }, [lobby, ready, onStart]);

  return (
    <>
      <ColourPicker value={colour} disabled={ready} onChange={next => {
        lobby.setPlayers([{ id: 1, colour: next }]);
        setCrew(lobby.view());
        onColour(next);
      }} />
      <CrewRoster crew={crew} me={1}
        players={[{ id: 1, name: "You", ready, colour, connected: true, host: false }]}
        onReady={next => {
          if (next) onReady();
          else lobby.cancelCountdown();
          setCrew(lobby.view());
          setReady(next);
        }} />
    </>
  );
}
