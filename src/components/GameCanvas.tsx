"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { Assets, Audio_, loadAssets } from "~/engine/assets";
import { Colour, DT, HEIGHT, WIDTH } from "~/engine/constants";
import { HitRegion, observeCanvas, overlayPoint, render } from "~/engine/render";
import { Sim, SimEvent } from "~/engine/sim";
import { playerEvent, shouldPlayKillSound } from "~/engine/public-events";
import { playerActions, type PlayerAction } from "~/engine/player-actions";
import {
  ADMIN_MAP, GAS_CAN_POS, GAS_CAN_RADIUS, SECURITY_MONITOR, TASKS, TaskUI,
} from "~/engine/tasks";
import TouchControls from "./TouchControls";
import { SoloCrew, type SoloRound } from "./CrewRoster";
import Lobby, { GameLoading } from "./Lobby";
import PlayerSidebar, { PlayerControls } from "./PlayerSidebar";
import MatchSidebar from "./MatchSidebar";
import { watchLive, type WatchStatus } from "~/net/spectate";
import { BUILD_LLM_MODE } from "~/engine/llm-mode.generated";
import { buildReplay, downloadReplay } from "~/chain/replay";
import { useAgentBrain } from "~/engine/llm";
import { ChainRecorder } from "~/chain/recorder";

export type GameMode = "watch" | "play";
const near = (e: { x: number; y: number }, p: [number, number], r: number) => Math.hypot(e.x - p[0], e.y - p[1]) <= r;
function debugMatch(sim: Sim | null, tasks: TaskUI | null, matchId?: string) {
  if (process.env.NODE_ENV !== "production" || process.env.NEXT_PUBLIC_GAME_TEST === "1") {
    (window as unknown as { __game: unknown }).__game = sim ? { sim, tasks, matchId } : null;
  }
}

export default function GameCanvas({ mode, room, match }: { mode: GameMode; room?: string; match?: string }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [progress, setProgress] = useState<[number, number]>([0, 1]);
  const [ready, setReady] = useState(false);
  const local = mode === "play";
  const [colour, setColour] = useState<Colour | null>(null);
  const [actions, setActions] = useState<readonly PlayerAction[]>([]);
  const [round, setRound] = useState<SoloRound | null>(null);
  const started = !local || round !== null;
  const [retry, setRetry] = useState(0);
  const [watchStatus, setWatchStatus] = useState<WatchStatus>("connecting");
  const [watchError, setWatchError] = useState("");
  const [matchId, setMatchId] = useState("");
  const [marketAuthority, setMarketAuthority] = useState<string>();
  const [isPaused, setIsPaused] = useState(false);
  const feed = useRef<ReturnType<typeof watchLive> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [muted, setMuted] = useState(!local);
  const [spectatorLog, setSpectatorLog] = useState<SimEvent[]>([]);
  const [phase, setPhase] = useState("pregame");
  const [llm, setLlm] = useState(false);
  const [replayHash, setReplayHash] = useState<string | null>(null);
  const [chain, setChain] = useState(false);
  const [chainStatus, setChainStatus] = useState("");
  const chainOn = useRef(false);
  const recorder = useRef<ChainRecorder | null>(null);

  const assets = useRef<Assets | null>(null);
  const audio = useRef<Audio_ | null>(null);
  const sim = useRef<Sim | null>(null);
  const tasks = useRef<TaskUI | null>(null);
  const hits = useRef<HitRegion[]>([]);
  const camIdx = useRef(0);
  const keys = useRef(new Set<string>());
  const showMap = useRef(false);
  const paused = useRef(false);
  const llmOn = useRef(false);
  const brain = useAgentBrain();

  const playEvent = useCallback((e: SimEvent) => {
    const au = audio.current;
    const me = sim.current?.human ?? null;
    if (shouldPlayKillSound(e, me)) au?.play("kill");
    if (e.kind === "meeting") au?.play(e.data?.body ? "body" : "alarm");
    if (e.kind === "meeting" || e.kind === "win" || (e.kind === "kill" && e.data?.victim === me)) {
      if (tasks.current?.open) tasks.current.close();
      showMap.current = false;
    }
    if (e.kind === "trading_locked") au?.play("start");
    if (e.kind === "sabotage" && e.text.includes("REACTOR")) au?.play("crisis");
    if (e.kind === "fixed") au?.stop("crisis");
    if (e.kind === "vent") au?.play("vent");
    if (e.kind === "win") {
      au?.stopAll();
      au?.play(e.data?.winner === "CREW" ? "victory_crew" : "victory_imposter");
    }
  }, []);

  useEffect(() => {
    llmOn.current = llm;
  }, [llm]);
  useEffect(() => {
    chainOn.current = chain;
  }, [chain]);

  const returnToLobby = useCallback(() => {
    audio.current?.stopAll();
    sim.current = null;
    tasks.current = null;
    setPhase("pregame");
    setRound(null);
  }, []);

  const newMatch = useCallback(({ human, seed }: SoloRound) => {
    const a = assets.current!;
    const au = audio.current;
    setReplayHash(null);
    recorder.current = null;
    const s = new Sim(a.mapData, {
      human, seed,
      preGameTicks: 0,
      onEvent: (e) => {
        recorder.current?.event(e);
        const visible = playerEvent(e, human);
        if (visible) playEvent(visible);
        if (e.kind === "win" && s.imposter) {
          recorder.current?.end(e.data?.winner as "CREW" | "IMPOSTER", s.imposter, s.aliveColours());
        }
      },
    });
    sim.current = s;
    setPhase(s.phase);
    setActions(playerActions(s));
    if (chainOn.current) {
      recorder.current = new ChainRecorder(setChainStatus);
      recorder.current.start(s.allColours);
    } else setChainStatus("");
    tasks.current = new TaskUI({
      sfx: (n) => au?.play(n),
      stop: (n) => au?.stop(n),
      complete: (id) => s.taskCompleted(id),
    });
    debugMatch(s, tasks.current);
    showMap.current = false;
    paused.current = false;
    setIsPaused(false);
    keys.current.clear();
    camIdx.current = s.allColours.indexOf(human);
    if (au) {
      au.stopAll();
      au.play("music");
      au.play("start");
    }
  }, [playEvent]);

  // Solo results are complete immediately. Spectators may receive the
  // unredacted event history after the final snapshot.
  const replayReady = phase === "over" && (local || spectatorLog.at(-1)?.kind === "win");
  useEffect(() => {
    const s = sim.current;
    if (!replayReady || !s) return;
    let current = true;
    void buildReplay(s).then(r => { if (current) setReplayHash(r.hash); });
    return () => { current = false; };
  }, [replayReady, spectatorLog]);

  useEffect(() => {
    if (!ready || !started || local) return;
    const au = audio.current!;
    const stream = watchLive(assets.current!.mapData, { room, match }, {
      onStatus(status, reason) {
        setWatchStatus(status);
        setWatchError(reason || "");
        if (status !== "live") au.stopAll();
        if (status === "waiting" || status === "unavailable") {
          sim.current = null;
          paused.current = false;
          setIsPaused(false);
          setSpectatorLog([]);
          setMatchId("");
          debugMatch(null, null);
        }
      },
      onMatch(s, id, authority) {
        if (paused.current) return;
        sim.current = s;
        debugMatch(s, null, id);
        setReplayHash(null);
        setMatchId(id);
        setMarketAuthority(authority);
        setSpectatorLog(s.eventLog.slice(-60));
        setPhase(s.phase);
        camIdx.current = s.allColours.indexOf(s.imposter ?? s.aliveColours()[0] ?? s.allColours[0]);
        au.stopAll();
        if (s.phase !== "over") {
          au.play("music");
          if (s.reactorCritical) au.play("crisis");
        }
      },
      onEvents(s, events, history) {
        if (paused.current || s !== sim.current) return;
        setSpectatorLog(s.eventLog.slice(-60));
        if (!history) events.forEach(playEvent);
        else if (s.phase === "over") au.stopAll();
      },
    });
    feed.current = stream;
    return () => {
      stream.close();
      feed.current = null;
      sim.current = null;
      au.stopAll();
      debugMatch(null, null);
    };
  }, [ready, started, room, match, local, retry, playEvent]);

  // ---- load assets once ----------------------------------------------------
  useEffect(() => {
    let dead = false;
    (async () => {
      try {
        void document.fonts.load('16px "RubikXB"').catch(() => {});
        const a = await loadAssets((d, t) => !dead && setProgress([d, t]));
        if (dead) return;
        assets.current = a;
        audio.current = new Audio_();
        audio.current.setMuted(!local);
        setReady(true);
      } catch (e) {
        if (!dead) setError(e instanceof Error ? e.message : String(e));
      }
    })();
    return () => {
      dead = true;
      audio.current?.stopAll();
    };
  }, [local]);

  // ---- SPACE: context-sensitive interaction (game.py draw() trigger blocks) --
  const interact = useCallback(() => {
    const s = sim.current!;
    const t = tasks.current!;
    const au = audio.current;
    const human = s.human;
    if (!human || s.phase !== "playing" || t.open) return;
    const me = s.ent(human);
    if (!me.alive) return;
    const imp = s.isActiveImposter(human);

    const prompt = s.humanPrompt();
    if (prompt.kind === "vent") {
      s.toggleVent(human);
      return;
    }
    if (prompt.kind === "emergency") {
      if (s.pressEmergencyButton(human) === "cooldown") au?.play("kill_cooldown");
      return;
    }
    if (near(me, SECURITY_MONITOR.pos, SECURITY_MONITOR.radius)) return t.openOverlay("security");
    if (near(me, ADMIN_MAP.pos, ADMIN_MAP.radius)) return t.openOverlay("admin");
    if (imp) return;
    if (!t.hasGasCan && !t.done.has("fuel") && near(me, GAS_CAN_POS, GAS_CAN_RADIUS)) {
      t.hasGasCan = true;
      au?.play("pick_gas");
      return;
    }
    const def = TASKS.find((d) => !t.done.has(d.id) && near(me, d.pos, d.radius));
    if (def) t.openTask(def.id);
  }, []);

  // ---- game loop -----------------------------------------------------------
  useEffect(() => {
    if (!ready || !started) return;
    if (round) newMatch(round);
    const canvas = canvasRef.current!;
    const ctx = canvas.getContext("2d")!;
    let raf = 0;
    let last = performance.now();
    let acc = 0;
    let lastPhase = "";
    let lastActions: readonly PlayerAction[] | undefined;
    let stepSound = 0;
    let lastView: Sim | null = null;
    let lastFrame = "";
    const stopObserving = observeCanvas(canvas, () => { lastView = null; });

    const frame = (now: number) => {
      raf = requestAnimationFrame(frame);
      const s = sim.current;
      const tk = tasks.current;
      if (!s) return;
      acc += Math.min(0.25, (now - last) / 1000);
      last = now;

      const k = keys.current;
      const human = s.human;
      s.input.left = k.has("ArrowLeft") || k.has("KeyA");
      s.input.right = k.has("ArrowRight") || k.has("KeyD");
      s.input.up = k.has("ArrowUp") || k.has("KeyW");
      s.input.down = k.has("ArrowDown") || k.has("KeyS");
      s.input.kill = !!human && (k.has("Enter") || k.has("NumpadEnter")) && s.isActiveImposter(human) && !s.hidden.has(human);
      s.input.frozen = !!tk?.open;

      while (acc >= DT) {
        if (local && !paused.current && tk) {
          s.step();
          tk.step(assets.current!);
          if (llmOn.current) brain.tick(s);
          if (human && s.phase === "playing" && (s.ent(human).vx || s.ent(human).vy) && ++stepSound % 14 === 0) audio.current?.play("step");
        }
        acc -= DT;
      }
      if (s.phase !== lastPhase) {
        lastPhase = s.phase;
        setPhase(s.phase);
      }

      if (human) {
        const nextActions = playerActions(s);
        if (nextActions !== lastActions) {
          lastActions = nextActions;
          setActions(nextActions);
        }
      }
      const target = human ?? s.allColours[camIdx.current % s.allColours.length];
      if (!local) {
        // An incoming spectator frame can span multiple display refreshes.
        const view = [s.tick, s.preGameTimer, s.phase, target, paused.current, s.fullLog.length].join("/");
        if (s === lastView && view === lastFrame) return;
        lastFrame = view;
        lastView = s;
      }
      hits.current = render(ctx, s, assets.current!, {
        cameraTarget: target, human, tasks: tk, showMap: showMap.current, paused: paused.current,
        endPrompt: room ? "Waiting for everyone to ready up" : local ? "SPACE = return to the lobby" : "Return to the spectator lobby to watch another match",
      });
    };
    raf = requestAnimationFrame(frame);

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLElement && (e.target.isContentEditable || /^(INPUT|TEXTAREA|SELECT|BUTTON)$/.test(e.target.tagName))) return;
      if (["Space", "Enter", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Tab", "AltLeft", "AltRight"].includes(e.code)) e.preventDefault();
      const s = sim.current;
      const tk = tasks.current;
      if (!s) return;
      if (e.repeat && e.code !== "ArrowLeft" && e.code !== "ArrowRight") {
        keys.current.add(e.code);
        return;
      }
      keys.current.add(e.code);
      tk?.keyDown(e.code);

      if (s.phase === "over") {
        if (local && e.code === "Space") returnToLobby();
        return;
      }
      if (e.code === "Escape" || e.code === "KeyP") {
        if (tk?.open) return tk.close();
        paused.current = !paused.current;
        setIsPaused(paused.current);
        if (!local && paused.current) {
          // Freeze a copy. The shared feed keeps receiving live state and events.
          const frozen = new Sim(s.map);
          frozen.mirror = true;
          frozen.applySnapshot(s.snapshot());
          frozen.eventLog = [...s.eventLog];
          sim.current = frozen;
          debugMatch(frozen, null, matchId);
          audio.current?.stopAll();
        } else if (!local) feed.current?.resume();
        else audio.current?.play("back");
        return;
      }
      if (paused.current) return;
      if (mode === "watch") {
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
        return;
      }

      // ---- play mode ----
      const human = s.human;
      if (!tk || !human || s.phase !== "playing" || !s.ent(human).alive) return;
      if (e.code === "Tab" && !tk.open) {
        showMap.current = !showMap.current;
        audio.current?.play("pause");
      }
      if (e.code === "Space" && !tk.open) interact();
      if (e.code === "ControlLeft" || e.code === "ControlRight") {
        if (s.toggleLights(human) === "denied") audio.current?.play("kill_cooldown");
      }
      if (e.code === "ShiftLeft" || e.code === "ShiftRight") {
        if (s.toggleReactor(human) === "denied") audio.current?.play("kill_cooldown");
      }
      if ((e.code === "AltLeft" || e.code === "AltRight") && s.isActiveImposter(human)) {
        if (s.ventTeleport(human)) audio.current?.play("swap");
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      keys.current.delete(e.code);
      tasks.current?.keyUp(e.code);
    };
    const onBlur = () => {
      keys.current.forEach(code => tasks.current?.keyUp(code));
      keys.current.clear();
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", onBlur);
    return () => {
      cancelAnimationFrame(raf);
      stopObserving();
      onBlur();
      if (local) debugMatch(null, null);
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", onBlur);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, started, mode, round, newMatch, returnToLobby, interact, local, room, matchId]);

  const onCanvasClick = (ev: React.MouseEvent<HTMLCanvasElement>) => {
    const s = sim.current;
    if (paused.current || !s?.human || !s.ent(s.human).alive) return;
    const { x, y } = overlayPoint(ev.currentTarget, ev.clientX, ev.clientY);
    if (tasks.current?.open && assets.current) {
      tasks.current.click(x, y, assets.current);
      return;
    }
    const h = hits.current.find((q) => x >= q.x && x <= q.x + q.w && y >= q.y && y <= q.y + q.h);
    if (h) {
      s.humanVote(h.target);
      audio.current?.play("selected");
    }
  };

  const showGame = started && (local || watchStatus === "live");
  const atResults = showGame && phase === "over";
  const settings = local && (
    <>
      {String(BUILD_LLM_MODE) !== "off" && <label className="pill" title="Polish AI dialogue. Actions and votes stay local.">
        <input type="checkbox" checked={llm} onChange={e => setLlm(e.target.checked)} /> LLM dialogue
      </label>}
      <label className="pill" title="Writes this match to Solana devnet via /api/chain (server needs CHAIN_WRITER=1 and a funded keypair). Applies from the next match.">
        <input type="checkbox" checked={chain} onChange={e => setChain(e.target.checked)} /> Record on Solana (next match)
      </label>
    </>
  );
  const muteButton = (
    <button className={started ? "btn small" : "btn ghost"} onClick={() => {
      setMuted(!muted);
      audio.current?.setMuted(!muted);
    }}>
      {muted ? "Unmute" : "Mute"}
    </button>
  );

  if (local && !started) {
    return (
      <Lobby title="Solo match" backToPlay>
        {!ready ? (
          <GameLoading progress={progress} error={error} retry={() => window.location.reload()} />
        ) : (
          <>
            <section className="lobby-panel solo-setup">
              <SoloCrew colour={colour} onColour={setColour} onStart={setRound}
                onReady={() => audio.current?.play("select")} />
              <PlayerControls />
              <p className="touch-hint">Use the buttons below the game to move, interact and open the map.</p>
            </section>
            <div className="room-actions solo-settings">{settings}{muteButton}</div>
          </>
        )}
      </Lobby>
    );
  }

  return (
    <div className="gamewrap match-layout">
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
            <p>The ship or player images could not be loaded. Check your connection and try again.</p>
            <button className="btn" onClick={() => window.location.reload()}>Retry</button>
          </div>
        )}
        {ready && started && !showGame && (
          <div className="overlay" role="status">
            <h2>{watchStatus === "waiting" ? `Waiting for room ${room}` :
              watchStatus === "unavailable" ? "Live match unavailable" :
              watchStatus === "reconnecting" ? "Reconnecting…" : "Connecting to the match…"}</h2>
            {watchStatus === "waiting" && <p>The match will appear when everyone is ready.</p>}
            {watchStatus === "unavailable" && <>
              <p>{watchError}</p>
              <button className="btn" onClick={() => setRetry(n => n + 1)}>Retry</button>
            </>}
          </div>
        )}
      </div>

      {showGame && !atResults && <TouchControls mode={mode} actions={actions} />}
      <div className="toolbar">
        <Link href="/">← Home</Link>
        {!local && <Link href="/watch">Spectator lobby</Link>}
        {showGame && mode === "watch" && <span className="pill" data-match-id={matchId}>
          {isPaused ? "Paused" : room ? `Room ${room}` : `Match #${matchId.slice(0, 6).toUpperCase()}`}
        </span>}
        {settings}
        {chainStatus && <span className="pill">{chainStatus}</span>}
        {atResults && local && (
          <button className="btn small" onClick={returnToLobby}>Return to lobby</button>
        )}
        {atResults && replayReady && sim.current && (
          <button className="btn small ghost" style={{ marginLeft: 0 }} onClick={() => buildReplay(sim.current!).then(downloadReplay)}>
            Download replay{replayHash ? ` · ${replayHash.slice(0, 10)}…` : ""}
          </button>
        )}
        {muteButton}
      </div>

      {mode === "watch" ? (
        <MatchSidebar events={spectatorLog} phase={phase} colours={sim.current?.allColours ?? []}
          active={showGame} matchId={matchId} marketAuthority={marketAuthority} />
      ) : <PlayerSidebar actions={actions} />}
    </div>
  );
}
