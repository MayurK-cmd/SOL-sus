"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { Assets, Audio_, loadAssets } from "~/engine/assets";
import { Colour, DT, HEIGHT, WIDTH } from "~/engine/constants";
import { HitRegion, render } from "~/engine/render";
import { Sim, SimEvent } from "~/engine/sim";

export type GameMode = "watch" | "play";
const HUMAN: Colour = "Red";

export default function GameCanvas({ mode }: { mode: GameMode }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [progress, setProgress] = useState<[number, number]>([0, 1]);
  const [ready, setReady] = useState(false);
  const [started, setStarted] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [muted, setMuted] = useState(false);
  const [log, setLog] = useState<SimEvent[]>([]);
  const [phase, setPhase] = useState("pregame");

  const assets = useRef<Assets | null>(null);
  const audio = useRef<Audio_ | null>(null);
  const sim = useRef<Sim | null>(null);
  const hits = useRef<HitRegion[]>([]);
  const camIdx = useRef(0);
  const keys = useRef(new Set<string>());

  const newMatch = useCallback(() => {
    const a = assets.current!;
    const au = audio.current;
    const s = new Sim(a.mapData, {
      human: mode === "play" ? HUMAN : null,
      preGameTicks: mode === "play" ? 0 : undefined,
      onEvent: (e) => {
        setLog((l) => [...l.slice(-60), e]);
        if (!au) return;
        if (e.kind === "kill") au.play("kill");
        else if (e.kind === "meeting") au.play(e.data?.body ? "body" : "alarm");
        else if (e.kind === "trading_locked") au.play("start");
        else if (e.kind === "win") {
          au.stop("music");
          au.play(e.data?.winner === "CREW" ? "victory_crew" : "victory_imposter");
        }
      },
    });
    sim.current = s;
    setLog([...s.eventLog]);
    camIdx.current = mode === "play" ? s.allColours.indexOf(HUMAN) : s.allColours.indexOf(s.imposter);
    if (au && started) {
      au.stopAll();
      au.play("music");
      if (mode === "play") au.play("start");
    }
  }, [mode, started]);

  // ---- load assets once ----------------------------------------------------
  useEffect(() => {
    let dead = false;
    (async () => {
      try {
        await Promise.all([
          new FontFace("RubikXB", "url(/assets/fonts/Rubik-ExtraBold.ttf)").load().then((f) => document.fonts.add(f)).catch(() => {}),
        ]);
        const a = await loadAssets((d, t) => !dead && setProgress([d, t]));
        if (dead) return;
        assets.current = a;
        audio.current = new Audio_();
        setReady(true);
      } catch (e) {
        if (!dead) setError(e instanceof Error ? e.message : String(e));
      }
    })();
    return () => {
      dead = true;
      audio.current?.stopAll();
    };
  }, []);

  // ---- game loop -----------------------------------------------------------
  useEffect(() => {
    if (!ready || !started) return;
    newMatch();
    const canvas = canvasRef.current!;
    const ctx = canvas.getContext("2d")!;
    let raf = 0;
    let last = performance.now();
    let acc = 0;
    let lastPhase = "";

    const frame = (now: number) => {
      raf = requestAnimationFrame(frame);
      const s = sim.current!;
      acc += Math.min(0.25, (now - last) / 1000);
      last = now;

      const k = keys.current;
      s.input.left = k.has("ArrowLeft") || k.has("KeyA");
      s.input.right = k.has("ArrowRight") || k.has("KeyD");
      s.input.up = k.has("ArrowUp") || k.has("KeyW");
      s.input.down = k.has("ArrowDown") || k.has("KeyS");
      s.input.kill = k.has("Space") || k.has("KeyQ");

      while (acc >= DT) {
        s.step();
        acc -= DT;
      }
      if (s.phase !== lastPhase) {
        lastPhase = s.phase;
        setPhase(s.phase);
      }

      const human = mode === "play" ? HUMAN : null;
      const target = human ?? s.allColours[camIdx.current % s.allColours.length];
      hits.current = render(ctx, s, assets.current!, { cameraTarget: target, human, revealImposter: mode === "watch" });
    };
    raf = requestAnimationFrame(frame);

    const onKeyDown = (e: KeyboardEvent) => {
      if (["Space", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Tab"].includes(e.code)) e.preventDefault();
      keys.current.add(e.code);
      const s = sim.current!;
      if (e.code === "Space" && s.phase === "over") {
        newMatch();
        return;
      }
      if (mode !== "watch") return;
      if (e.code === "Tab") {
        const alive = s.aliveColours();
        if (!alive.length) return;
        const cur = s.allColours[camIdx.current % s.allColours.length];
        const ni = (Math.max(0, alive.indexOf(cur)) + (alive.includes(cur) ? 1 : 0)) % alive.length;
        camIdx.current = s.allColours.indexOf(alive[ni]);
      }
      const m = e.code.match(/^Digit(\d)$/);
      if (m) {
        const n = Number(m[1]);
        const idx = n === 0 ? 9 : n - 1;
        if (idx < s.allColours.length) camIdx.current = idx;
      }
    };
    const onKeyUp = (e: KeyboardEvent) => keys.current.delete(e.code);
    const onBlur = () => keys.current.clear();
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", onBlur);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", onBlur);
    };
  }, [ready, started, mode, newMatch]);

  const onCanvasClick = (ev: React.MouseEvent<HTMLCanvasElement>) => {
    const c = canvasRef.current!;
    const r = c.getBoundingClientRect();
    const x = ((ev.clientX - r.left) / r.width) * WIDTH;
    const y = ((ev.clientY - r.top) / r.height) * HEIGHT;
    const h = hits.current.find((q) => x >= q.x && x <= q.x + q.w && y >= q.y && y <= q.y + q.h);
    if (h) {
      sim.current?.humanVote(h.target);
      audio.current?.play("selected");
    }
  };

  const start = () => {
    setStarted(true);
    audio.current?.play("music");
  };

  return (
    <div className="gamewrap">
      <div className="canvasbox">
        <canvas ref={canvasRef} width={WIDTH} height={HEIGHT} onClick={onCanvasClick} />
        {!ready && !error && (
          <div className="overlay">
            <h2>Loading assets…</h2>
            <progress value={progress[0]} max={progress[1]} />
          </div>
        )}
        {error && (
          <div className="overlay">
            <h2>Could not load the game</h2>
            <p>{error}</p>
            <p>
              Run <code>npm run sync</code> in <code>game/web</code> to copy assets and build the map data.
            </p>
          </div>
        )}
        {ready && !started && (
          <div className="overlay">
            <h2>{mode === "play" ? "Play as Red" : "Spectate an autonomous match"}</h2>
            <p>
              {mode === "play"
                ? "WASD / arrows to move. If you are the Imposter, SPACE kills a nearby crewmate. Click to vote in meetings."
                : "Ten AI agents, one Imposter. TAB cycles the camera, 1–9 picks an agent."}
            </p>
            <button className="btn" onClick={start}>
              Start
            </button>
          </div>
        )}
      </div>

      <div className="toolbar">
        <Link href="/">← Home</Link>
        <Link href="/bet">Betting markets</Link>
        {phase === "pregame" && <span className="pill">Pre-game trading — bets close when the countdown ends</span>}
        <button
          className="btn small"
          onClick={() => {
            const m = !muted;
            setMuted(m);
            audio.current?.setMuted(m);
          }}
        >
          {muted ? "Unmute" : "Mute"}
        </button>
      </div>

      <details className="chat" open>
        <summary>Match log</summary>
        <ul>
          {log.slice(-25).map((e, i) => (
            <li key={i} className={e.kind}>
              <span>{Math.floor(e.tick / 60)}s</span> {e.text}
            </li>
          ))}
        </ul>
      </details>
    </div>
  );
}
