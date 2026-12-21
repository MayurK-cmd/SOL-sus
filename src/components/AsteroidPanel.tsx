"use client";

import { useEffect, useRef, useState } from "react";
import type { SoundName } from "~/engine/assets";
import styles from "./AsteroidPanel.module.css";

// The sprites drift within stationary hit regions so a moving target can't dodge a tap.
const targets = [
  { x: "16%", y: "18%", sprite: 1 }, { x: "48%", y: "22%", sprite: 3 }, { x: "81%", y: "17%", sprite: 2 },
  { x: "21%", y: "52%", sprite: 4 }, { x: "52%", y: "56%", sprite: 2 }, { x: "84%", y: "51%", sprite: 1 },
];

export default function AsteroidPanel({ finish, sfx }: { finish: () => void; sfx: (sound: SoundName) => void }) {
  const field = useRef<HTMLDivElement>(null);
  const [hits, setHits] = useState<number[]>([]);
  const last = targets[hits[hits.length - 1]];

  useEffect(() => {
    const aim = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.repeat || event.ctrlKey || event.metaKey || event.altKey) return;
      if (!/^[1-6]$/.test(event.key)) return;
      field.current?.querySelectorAll("button")[Number(event.key) - 1]?.click();
    };
    window.addEventListener("keydown", aim);
    return () => window.removeEventListener("keydown", aim);
  }, []);

  function fire(index: number) {
    if (hits.includes(index)) return;
    const next = [...hits, index];
    setHits(next);
    sfx("laser");
    if (next.length === targets.length) {
      sfx("explosion");
      finish();
    }
  }

  return <>
    <p>Tap the asteroids or press 1–6 to fire.</p>
    <div className={styles.field} ref={field}>
      {targets.map(({ x, y, sprite }, i) => (
        <button key={i} type="button" aria-label={`Asteroid ${i + 1}`} aria-keyshortcuts={String(i + 1)}
          style={{ left: x, top: y }} disabled={hits.includes(i)} onClick={() => fire(i)}>
          <span className={styles.rock} style={{ backgroundImage: `url("/assets/Images/Tasks/Clear Asteroids/asteroid${sprite}.png")` }} />
          <span className={styles.number}>{i + 1}</span>
        </button>
      ))}
      {last && <svg className={styles.beam} key={hits.length} aria-hidden="true">
        <line x1="50%" y1="76%" x2={last.x} y2={last.y} />
        <circle cx={last.x} cy={last.y} r="22" />
      </svg>}
      <span className={styles.ship} />
      <span role="status" className={styles.score}>{hits.length} / {targets.length} cleared</span>
    </div>
  </>;
}
