"use client";

import { useEffect, useRef, useState } from "react";
import { taskDef, type TaskId, type TaskUI } from "~/engine/tasks";
import AsteroidPanel from "./AsteroidPanel";
import StationPuzzles from "./StationPuzzles";
import "./tasks.css";

type BoardProps = { tasks: TaskUI; toggleMap: () => void };
type PuzzleProps = { finish: () => void };

export function TaskPrompt({ tasks, useStation, toggleMap }: BoardProps & { useStation: () => void }) {
  const { nearby, notice } = tasks;
  const [message, setMessage] = useState("");
  useEffect(() => {
    setMessage(notice);
    if (!notice) return;
    const timer = window.setTimeout(() => setMessage(""), 2200);
    return () => window.clearTimeout(timer);
  }, [notice]);

  if (tasks.mapOpen || tasks.monitor) return (
    <button className="task-map-close" aria-label="Close map" onClick={tasks.monitor ? () => tasks.close() : toggleMap}>
      <span>Close map </span>×
    </button>
  );
  if (!tasks.visible || tasks.open) return null;
  const label = nearby === "gas" ? "Pick up fuel can" : nearby === "security" ? "View security"
    : nearby === "admin" ? "View admin map" : nearby ? taskDef(nearby).title : "";
  if (tasks.pending || (message && !label)) return (
    <div className="station-notice" role="status">{tasks.pending ? "Saving progress…" : "✓ " + message}</div>
  );
  return label ? (
    <button className="station-use" type="button" onClick={useStation}>
      <kbd>Space</kbd> {label}
    </button>
  ) : null;
}

export function TaskBoard({ tasks, toggleMap }: BoardProps) {
  const id = tasks.active;
  if (id && id !== "admin" && id !== "security") {
    return <PuzzleDialog key={id} id={id} tasks={tasks} />;
  }
  if ((!tasks.visible && !tasks.mapOpen) || !tasks.assigned.length) return null;
  return (
    <section className="task-list" data-map={tasks.mapOpen} aria-label="Your tasks">
      {tasks.ghost && <p className="ghost-tip" role="status">
        You're a ghost. Fly through walls to finish your tasks. Only other ghosts can see you.
      </p>}
      <button type="button" onMouseDown={e => e.preventDefault()} onClick={toggleMap}
        aria-label={tasks.mapOpen ? "Hide task map" : "Show task map"}>
        <strong>My tasks · {tasks.done.size}/{tasks.assigned.length}</strong>
        <span>{tasks.mapOpen ? "Hide map" : "Map"} <kbd>Tab</kbd></span>
      </button>
      <ol>
        {tasks.assigned.map((task, i) => {
          const stop = tasks.stop(task);
          const done = tasks.done.has(task);
          const near = tasks.nearby === task || (task === "fuel" && tasks.nearby === "gas");
          return (
            <li key={task} data-done={done} data-near={near}>
              <b>{done ? "✓" : i + 1}</b>
              <div>{stop.title}<small>{stop.room}</small></div>
            </li>
          );
        })}
      </ol>
    </section>
  );
}

function PuzzleDialog({ id, tasks }: { id: TaskId; tasks: TaskUI }) {
  const ref = useRef<HTMLDialogElement>(null);
  const { room, title } = taskDef(id);
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    dialog.querySelector("h2")?.focus();
    return () => dialog.close();
  }, []);
  return (
    <dialog className="station-dialog" ref={ref} aria-labelledby="station-name" onCancel={() => tasks.close()}>
      <div className="station-header">
        <div><small>{room}</small><h2 id="station-name" tabIndex={-1}>{title}</h2></div>
        <button type="button" aria-label="Close task" onClick={() => tasks.close()}>×</button>
      </div>
      <div className="task-body">
        <Puzzle id={id} tasks={tasks} />
      </div>
    </dialog>
  );
}

function Puzzle({ id, tasks }: { id: TaskId; tasks: TaskUI }) {
  const finish = () => tasks.finish(id);
  switch (id) {
    case "stabilize": return <Steering finish={finish} />;
    case "wires": return <Wires finish={finish} spark={() => tasks.sound("shock1")} />;
    case "align": return <Align finish={finish} />;
    case "divert": return <Divert finish={finish} />;
    case "wifi": return <Wifi finish={finish} />;
    case "garbage": return <Garbage finish={finish} />;
    case "fuel": return <Fuel finish={finish} pump={() => tasks.sound("fill_gas")} />;
    case "asteroids": return <AsteroidPanel finish={finish} sfx={sound => tasks.sound(sound)} />;
    default: return <StationPuzzles id={id} finish={finish} />;
  }
}

const beacons = [2, 6, 4];
function Steering({ finish }: PuzzleProps) {
  const [index, setIndex] = useState(0);
  return <>
    <p>Lock onto each illuminated beacon to center the ship.</p>
    <div className="steering-grid">
      {Array.from({ length: 9 }, (_, i) => (
        <button key={i} type="button" aria-label={i === beacons[index] ? "Lock beacon" : "Inactive"}
          disabled={i !== beacons[index]} onClick={() => index === beacons.length - 1 ? finish() : setIndex(index + 1)}>
          {i === beacons[index] ? "◎" : "+"}
        </button>
      ))}
    </div>
    <p role="status">{index} / 3 beacons locked</p>
  </>;
}

const terminals = ["A", "B", "C", "D"];
const sockets = ["C", "D", "B", "A"];
function Wires({ finish, spark }: PuzzleProps & { spark: () => void }) {
  const [selected, select] = useState("");
  const [wired, connect] = useState<string[]>([]);
  const [error, setError] = useState(false);
  const pair = (to: string) => {
    if (selected !== to) { setError(true); return; }
    setError(false);
    select("");
    if (wired.length === 3) return finish();
    connect([...wired, to]);
    spark();
  };
  return <>
    <p>Pick a wire on the left, then its matching letter on the right.</p>
    <div className="wire-panel">
      <div>{terminals.map(n => (
        <button type="button" data-wire={n} key={n} aria-label={"Wire " + n}
          disabled={wired.includes(n)} aria-pressed={selected === n}
          onClick={() => { select(n); setError(false); }}>{n}</button>
      ))}</div>
      <svg viewBox="0 0 100 200" preserveAspectRatio="none" aria-hidden="true">
        {wired.map(n => <line key={n} data-wire={n} x1="0" x2="100" y1={25 + terminals.indexOf(n) * 50}
          y2={25 + sockets.indexOf(n) * 50} stroke="currentColor" strokeWidth="6" />)}
      </svg>
      <div>{sockets.map(n => (
        <button type="button" data-wire={n} key={n} aria-label={"Socket " + n}
          disabled={wired.includes(n)} onClick={() => pair(n)}>{n}</button>
      ))}</div>
    </div>
    <p role="status">{error ? "Choose two matching letters." : selected ? "Connect to " + selected : wired.length + " / 4 wires connected"}</p>
  </>;
}

function Align({ finish }: PuzzleProps) {
  const [offset, setOffset] = useState(-3);
  const move = (step: number) => offset + step === 0 ? finish() : setOffset(offset + step);
  return <>
    <p>Line up the blue beam with the center of the green guide.</p>
    <div className="engine-scope"><i style={{ transform: "rotate(" + offset * 4 + "deg)" }} /></div>
    <div className="task-row">
      <button type="button" disabled={offset <= -4} onClick={() => move(-1)}>↑ Raise</button>
      <button type="button" onClick={() => move(1)}>↓ Lower</button>
    </div>
    <p role="status">{-offset * 4}° above center</p>
  </>;
}

function Divert({ finish }: PuzzleProps) {
  const [power, setPower] = useState([2, 0, 2]);
  function reroute(from: number) {
    if (power[1] === 3) return finish();
    setPower(power.map((n, i) => i === from ? n - 1 : i === 1 ? n + 1 : n));
  }
  return <>
    <p>Transfer all four spare power cells to the reactor.</p>
    <div className="task-row power-grid">
      {["Lights", "Reactor", "Doors"].map((name, i) => (
        <div key={name} data-core={i === 1}>
          <strong>{name}</strong>
          {[4, 3, 2, 1].map(n => <i key={n} data-on={power[i] >= n} />)}
          {i === 1 ? <span role="status">{power[1]} / 4</span> : (
            <button type="button" disabled={!power[i]} onClick={() => reroute(i)}
              aria-label={"Transfer from " + name}>{i === 0 ? "→" : "←"}</button>
          )}
        </div>
      ))}
    </div>
  </>;
}

function Wifi({ finish }: PuzzleProps) {
  const [stage, setStage] = useState(0);
  const steps = ["Power off", "Reset link", "Power on"];
  return <>
    <p>Switch off the router, reset the link, then restore power.</p>
    <div className="router">
      <strong>Wi-Fi</strong>
      <span data-on={stage === 0} /> <span data-on={stage === 2} /> <span />
    </div>
    <div className="task-row">
      {steps.map((step, i) => <button type="button" key={step} disabled={i !== stage}
        onClick={() => stage === 2 ? finish() : setStage(stage + 1)}>{step}</button>)}
    </div>
    <p role="status">{["Signal lost", "Power off · Ready to reset", "Link reset · Restore power"][stage]}</p>
  </>;
}

function Garbage({ finish }: PuzzleProps) {
  const [load, setLoad] = useState(3);
  return <>
    <p>Pull the lever to eject each bag through the chute.</p>
    <div className="trash-chute" aria-hidden="true">
      {Array.from({ length: load }, (_, i) => <i key={i} />)}
    </div>
    <button type="button" className="task-wide" onClick={() => load === 1 ? finish() : setLoad(load - 1)}>↓ Pull lever</button>
    <p role="status">{load} {load === 1 ? "bag" : "bags"} left</p>
  </>;
}

function Fuel({ finish, pump }: PuzzleProps & { pump: () => void }) {
  const [level, setLevel] = useState(0);
  return <>
    <p>Pump fuel from the can until the engine tank is full.</p>
    <div className="engine-tank"><div style={{ height: level + "%" }} /><strong>{level}%</strong></div>
    <button type="button" className="task-wide"
      onClick={() => { pump(); if (level === 75) finish(); else setLevel(level + 25); }}>Pump fuel</button>
  </>;
}
