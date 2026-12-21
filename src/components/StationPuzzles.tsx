"use client";

import { useRef, useState, type ReactNode } from "react";
import styles from "./StationPuzzles.module.css";

type PuzzleProps = { finish: () => void };

function Status({ children, retry }: { children: ReactNode; retry?: boolean }) {
  return <div className={styles.status} role="status" data-retry={retry}>{children}</div>;
}

// Wrong answers leave the current step playable, including on touchscreens.
function useRounds(count: number, finish: () => void) {
  const [step, setStep] = useState(0);
  const [retry, setRetry] = useState(false);
  function answer(correct: boolean) {
    setRetry(!correct);
    if (!correct) return;
    if (step + 1 === count) finish();
    else setStep(step + 1);
  }
  return { step, retry, answer };
}

const targets = [3, 5, 2];
function Calibrate({ finish }: PuzzleProps) {
  const [levels, setLevels] = useState([1, 2, 1]);
  const locked = levels.filter((level, i) => level === targets[i]).length;
  function raise(index: number) {
    const next = levels.map((n, i) => i === index ? n + 1 : n);
    setLevels(next);
    if (next.every((n, i) => n === targets[i])) finish();
  }
  return <>
    <p>Tap each breaker to raise its level to the marked target.</p>
    <div className={styles.breakers}>
      {levels.map((level, i) => {
        const label = "ABC"[i], target = targets[i];
        return <button key={label} type="button" disabled={level === target} onClick={() => raise(i)}
          aria-label={`Breaker ${label}, level ${level}, target ${target}`}>
          {label}
          <span className={styles.meter}>
            {[1, 2, 3, 4, 5].map(n => <i key={n} data-lit={n <= level} data-target={n === target} />)}
          </span>
          <span>{level === target ? "✓" : `${level} → ${target}`}</span>
        </button>;
      })}
    </div>
    <Status>{locked} / 3 breakers calibrated</Status>
  </>;
}

const batches = [[2, 4, 1, 3], [3, 1, 2, 4]];
function Samples({ finish }: PuzzleProps) {
  const { step, retry, answer } = useRounds(batches.length, finish);
  return <>
    <p>Find the tube with four bubbles in each batch.</p>
    <div className={styles.rack}>
      {batches[step].map((count, i) => (
        <button key={i} type="button" onClick={() => answer(count === 4)}
          aria-label={`Sample ${"ABCD"[i]}, ${count} ${count === 1 ? "bubble" : "bubbles"}`}>
          <span className={styles.tube}>
            {Array.from({ length: count }, (_, n) => <i key={n} />)}
          </span>
          {"ABCD"[i]}
        </button>
      ))}
    </div>
    <Status retry={retry}>{retry ? "Count again. Look for four bubbles." : `Batch ${step + 1} / ${batches.length}`}</Status>
  </>;
}

function Filter({ finish }: PuzzleProps) {
  const [clogs, setClogs] = useState([1, 3, 4, 8, 9]);
  function clear(cell: number) {
    const next = clogs.filter(n => n !== cell);
    setClogs(next);
    if (!next.length) finish();
  }
  return <>
    <p>Tap the leaves to clear the air intake.</p>
    <div className={styles.filter}>
      {[1, 2, 3, 4, 5, 6, 7, 8, 9].map(cell => {
        const blocked = clogs.includes(cell);
        return <button key={cell} type="button" disabled={!blocked} onClick={() => clear(cell)}
          aria-label={blocked ? `Clear clog ${cell}` : `Vent ${cell} clear`}>
          {blocked && <span className={styles.leaf} />}
        </button>;
      })}
    </div>
    <Status>{9 - clogs.length} / 9 vents clear</Status>
  </>;
}

const sectors = [
  "M94 8H14V64H94Z", "M100 8H180V64H100Z",
  "M14 70H94V149Q30 124 14 70", "M180 70H100V149Q164 124 180 70",
];
function Shields({ finish }: PuzzleProps) {
  const [online, setOnline] = useState([false, true, true, false]);
  function flip(pair: number) {
    const next = online.map((on, i) => i === pair || i === pair + 1 ? !on : on);
    setOnline(next);
    if (next.every(Boolean)) finish();
  }
  return <>
    <p>Switch pairs of sectors until all four are online.</p>
    <svg viewBox="0 0 194 156" className={styles.shield} role="img"
      aria-label={online.map((on, i) => `Sector ${i + 1} ${on ? "online" : "offline"}`).join(", ")}>
      {sectors.map((shape, i) => (
        <g key={i} data-lit={online[i]}>
          <path d={shape} />
          <text x={[54, 140, 63, 131][i]} y={i < 2 ? 44 : 106}>{i + 1} {online[i] ? "✓" : "×"}</text>
        </g>
      ))}
    </svg>
    <div className={styles.row}>
      {[0, 1, 2].map(i => <button type="button" key={i} onClick={() => flip(i)}>{i + 1} + {i + 2}</button>)}
    </div>
    <Status>{online.filter(Boolean).length} / 4 sectors online</Status>
  </>;
}

const frequency = 102;
function Signal({ finish }: PuzzleProps) {
  const [mhz, setMhz] = useState(98);
  function tune(next: number) {
    setMhz(next);
    if (next === frequency) finish();
  }
  return <>
    <p>Tune the receiver to {frequency} MHz.</p>
    <div className={styles.dial} aria-hidden="true">
      {Array.from({ length: 13 }, (_, i) => {
        const tick = 94 + i;
        return <span key={tick} data-target={tick === frequency} data-current={tick === mhz}>
          {i % 4 === 0 && tick}
        </span>;
      })}
    </div>
    <div className={styles.row}>
      <button type="button" onClick={() => tune(mhz - 1)} disabled={mhz === 94} aria-label="Lower frequency">−</button>
      <strong className={styles.frequency}>{mhz} MHz</strong>
      <button type="button" onClick={() => tune(mhz + 1)} disabled={mhz === 106} aria-label="Raise frequency">+</button>
    </div>
    <Status>{mhz} MHz · {100 - Math.abs(frequency - mhz) * 10}% signal</Status>
  </>;
}

const docks = ["Medical", "Power", "Food"];
const cargo = ["Power", "Food", "Medical", "Food"];
function Cargo({ finish }: PuzzleProps) {
  const { step, retry, answer } = useRounds(cargo.length, finish);
  return <>
    <p>Send each crate to the dock that matches its label.</p>
    <div className={styles.conveyor}>
      <div className={styles.crate}><strong>{cargo[step]}</strong></div>
    </div>
    <div className={styles.row}>
      {docks.map(dock => <button type="button" key={dock} onClick={() => answer(dock === cargo[step])}>{dock}</button>)}
    </div>
    <Status retry={retry}>{retry ? "Wrong dock. Check the label." : `Crate ${step + 1} / ${cargo.length} · ${cargo[step]}`}</Status>
  </>;
}

const code = [3, 1, 4, 2, 3];
function Sequence({ finish }: PuzzleProps) {
  const { step, retry, answer } = useRounds(code.length, finish);
  return <>
    <p>Enter the start code from left to right.</p>
    <div className={styles.code} aria-label={`Code ${code.join(" ")}`}>
      {code.map((n, i) => <span key={i} data-lit={i < step} data-current={i === step}>{n}</span>)}
    </div>
    <div className={styles.keys}>
      {[1, 2, 3, 4].map(n => <button key={n} type="button" onClick={() => answer(code[step] === n)}>{n}</button>)}
    </div>
    <Status retry={retry}>{retry ? `Try ${code[step]} next.` : `${step} / ${code.length} digits entered`}</Status>
  </>;
}

const puzzles = { calibrate: Calibrate, samples: Samples, filter: Filter, shields: Shields, signal: Signal, cargo: Cargo, sequence: Sequence };

export default function StationPuzzles({ id, finish }: PuzzleProps & { id: keyof typeof puzzles }) {
  const Puzzle = puzzles[id];
  const completed = useRef(false);
  return <Puzzle finish={() => {
    if (completed.current) return;
    completed.current = true;
    finish();
  }} />;
}
