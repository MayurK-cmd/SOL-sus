"use client";

// All seats, including the host, render the server's simulation. Only the local
// minigame and input handlers run here, so suspending a tab cannot pause a room.
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { Assets, Audio_, loadAssets } from "~/engine/assets";
import { COLOURS, Colour, DT, HEIGHT, WIDTH } from "~/engine/constants";
import type { CrewView } from "~/engine/crew-lobby";
import { BUILD_LLM_MODE } from "~/engine/llm-mode.generated";
import { HitRegion, observeCanvas, overlayPoint, render } from "~/engine/render";
import { HumanInput, Sim, SimEvent, Snapshot } from "~/engine/sim";
import { playerActions, type PlayerAction } from "~/engine/player-actions";
import { shouldPlayKillSound } from "~/engine/public-events";
import { ADMIN_MAP, GAS_CAN_POS, GAS_CAN_RADIUS, SECURITY_MONITOR, TASKS, TaskUI } from "~/engine/tasks";
import { LobbyPlayer, Room, RoomMsg } from "~/net/room";
import { VoiceMesh } from "~/net/voice";
import TouchControls from "./TouchControls";
import ColourPicker from "./ColourPicker";
import CrewRoster from "./CrewRoster";
import PlayerSidebar from "./PlayerSidebar";
import Lobby, { GameLoading } from "./Lobby";
import RoomCodeForm from "./RoomCodeForm";

const near = (e: { x: number; y: number }, p: [number, number], r: number) => Math.hypot(e.x - p[0], e.y - p[1]) <= r;
type Stage = "menu" | "lobby" | "playing";
type Act = "vent" | "emergency" | "lights" | "reactor" | "tp" | "gas";
type Seat = { t: "resume"; room: string; token: string };
type Request = Seat | { t: "create"; name: string; maxPlayers: number } | { t: "join"; name: string; room: string };

const SEAT_KEY = "solsus.online.seat";
const diagnostics = process.env.NODE_ENV !== "production" || process.env.NEXT_PUBLIC_GAME_TEST === "1";
type DebugWindow = Window & { __game?: { sim: Sim; tasks: TaskUI | null; matchId: string }; __voice?: VoiceMesh };
function loadSeat(): Seat | null {
  try {
    const s = JSON.parse(sessionStorage.getItem(SEAT_KEY) ?? "null");
    if (typeof s?.room === "string" && typeof s.token === "string") return { t: "resume", room: s.room, token: s.token };
  } catch { /* Storage can be unavailable in private browsing. */ }
  return null;
}
function saveSeat(s: Seat | null) {
  try {
    if (s) sessionStorage.setItem(SEAT_KEY, JSON.stringify(s));
    else sessionStorage.removeItem(SEAT_KEY);
  } catch { /* Automatic retries in this page still use the in-memory seat. */ }
}

export default function OnlineGame() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [ready, setReady] = useState(false);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [progress, setProgress] = useState<[number, number]>([0, 1]);
  const [stage, setStage] = useState<Stage>("menu");
  const [over, setOver] = useState(false);
  const [actions, setActions] = useState<readonly PlayerAction[]>([]);
  const [name, setName] = useState("Crewmate");
  const roomParam = useSearchParams().get("room")?.trim();
  const [invitedRoom, setInvitedRoom] = useState(roomParam);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState("");
  const [request, setRequest] = useState<Request | null>(null);
  const [maxPlayers, setMaxPlayers] = useState(10);
  const [llmEnabled, setLlmEnabled] = useState(false);
  const [listed, setListed] = useState(false);
  const [players, setPlayers] = useState<LobbyPlayer[]>([]);
  const [crew, setCrew] = useState<CrewView | null>(null);
  const [code, setCode] = useState("");
  const [isHost, setIsHost] = useState(false);
  const [voiceOn, setVoiceOn] = useState(false);
  const [voiceBusy, setVoiceBusy] = useState(false);
  const [voiceMuted, setVoiceMuted] = useState(false);
  const [voicePeers, setVoicePeers] = useState(0);

  const assets = useRef<Assets | null>(null);
  const audio = useRef<Audio_ | null>(null);
  const room = useRef<Room | null>(null);
  const voice = useRef<VoiceMesh | null>(null);
  const sim = useRef<Sim | null>(null);
  const tasks = useRef<TaskUI | null>(null);
  const me = useRef<Colour>("Red");
  const matchId = useRef<string>("");
  const hits = useRef<HitRegion[]>([]);
  const keys = useRef(new Set<string>());
  const showMap = useRef(false);
  const peers = useRef<number[]>([]);

  useEffect(() => {
    let dead = false;
    setError(null);
    setProgress([0, 1]);
    void document.fonts.load('16px "RubikXB"').catch(() => {});
    loadAssets((d, t) => !dead && setProgress([d, t])).then((a) => {
      if (dead) return;
      assets.current = a;
      audio.current = new Audio_();
      setRequest(loadSeat());
      setReady(true);
    }).catch(() => {
      if (!dead) setError("Some game files could not be loaded. Check your connection and try again.");
    });
    return () => { dead = true; audio.current?.stopAll(); };
  }, [loadAttempt]);

  const stopVoice = useCallback(() => {
    voice.current?.stop();
    voice.current = null;
    if (diagnostics) delete (window as DebugWindow).__voice;
    setVoiceOn(false);
    setVoiceMuted(false);
    setVoicePeers(0);
    setVoiceBusy(false);
  }, []);

  const clearMatch = useCallback(() => {
    audio.current?.stopAll();
    if (diagnostics) delete (window as DebugWindow).__game;
    sim.current = null;
    tasks.current = null;
    matchId.current = "";
    hits.current = [];
    keys.current.clear();
    showMap.current = false;
    setActions([]);
    setOver(false);
  }, []);

  const leave = useCallback((message: string | null = null) => {
    stopVoice();
    if (!message) room.current?.send({ t: "leave" });
    room.current?.close();
    room.current = null;
    saveSeat(null);
    clearMatch();
    setCrew(null);
    setStage("menu");
    setListed(false);
    if (!message) setInvitedRoom(undefined);
    setStatus("");
    setError(message);
    setRequest(null);
  }, [clearMatch, stopVoice]);

  const sendInput = useCallback((fields: Record<string, unknown>) => {
    if (sim.current && sim.current.phase !== "over") {
      room.current?.send({ t: "to-host", matchId: matchId.current, ...fields });
    }
  }, []);

  const onSimEvent = useCallback((e: SimEvent) => {
    const au = audio.current;
    if (!au) return;
    if (shouldPlayKillSound(e, me.current)) au.play("kill");
    else if (e.kind === "meeting") au.play(e.data?.body ? "body" : "alarm");
    else if (e.kind === "sabotage" && e.text.includes("REACTOR")) au.play("crisis");
    else if (e.kind === "fixed") au.stop("crisis");
    else if (e.kind === "win") {
      au.stopAll();
      au.play(e.data?.winner === "CREW" ? "victory_crew" : "victory_imposter");
    } else if (e.kind === "vent") au.play("vent");
  }, []);

  useEffect(() => {
    if (!request || !assets.current) return;
    let seat = request.t === "resume" ? request : null;
    let retryTimer: ReturnType<typeof setTimeout>;
    let heartbeat: ReturnType<typeof setInterval>;
    let retryCount = 0;
    let outageSince = 0;
    let disposed = false;
    setError(null);

    const connect = async () => {
      if (disposed) return;
      const r = new Room();
      room.current = r;
      const current = () => !disposed && room.current === r;
      let accepted = false;
      let lastPacket = performance.now();
      let lastPing = lastPacket;
      let lastCheck = lastPacket;
      let awaiting = true;
      let lastSnapshot = lastPacket;
      let live = false;
      setStatus(seat ? "Reconnecting to room " + seat.room + "…" : "Connecting…");

      const retry = (reason: string) => {
        if (!current()) return;
        clearInterval(heartbeat);
        r.close();
        room.current = null;
        stopVoice();
        clearMatch();
        if (!seat) return leave(reason);
        outageSince ||= Date.now();
        if (Date.now() - outageSince >= 90000) return leave("Could not restore your seat. Please join a new room.");
        setStatus(reason + " Reconnecting…");
        retryTimer = setTimeout(connect, Math.min(5000, 500 * 2 ** retryCount++));
      };

      try { await r.connect(); }
      catch { retry("Could not reach the game server."); return; }
      if (!current()) return r.close();
      lastPacket = performance.now();
      r.on((m: RoomMsg) => {
        if (!current()) return;
        lastPacket = performance.now();
        if (m.t === "disconnected") return retry("Connection lost.");
        if (m.t === "closed") return leave(m.reason ?? "The room closed.");
        if (m.t === "error") {
          if (m.code === "resume-invalid" || (!accepted && !seat)) return leave(m.error);
          if (!accepted) return retry(m.error);
          setStatus("");
          setError(m.error);
          return;
        }
        if (m.t === "created" || m.t === "joined") {
          accepted = true;
          seat = { t: "resume", room: m.room, token: m.token };
          saveSeat(seat);
          setCode(m.room);
          setError(null);
          return;
        }
        if (m.t === "lobby") {
          if (!m.started && (!Array.isArray(m.agents) || !m.assign)) {
            return leave("This server needs an update before players can ready up.");
          }
          const roster: LobbyPlayer[] = m.players;
          const player = roster.find((p) => p.id === r.id);
          if (!player) return retry("Your seat is missing from the roster.");
          setPlayers(roster);
          setMaxPlayers(m.maxPlayers);
          r.isHost = player.host;
          setIsHost(player.host);
          peers.current = roster.filter((p) => p.connected !== false).map((p) => p.id);
          voice.current?.sync(peers.current);
          if (m.started && !sim.current && !awaiting) {
            awaiting = true;
            lastSnapshot = lastPacket;
          }
          if (!m.started) {
            if (sim.current) clearMatch();
            setCrew({ assign: m.assign, agents: m.agents, countdown: m.countdown });
            live = false;
            awaiting = false;
            retryCount = outageSince = 0;
            setStage("lobby");
            setStatus("");
          }
          return;
        }
        if (m.t === "task-rejected") {
          const tk = tasks.current;
          if (tk) tk.restore(m.done ?? [...tk.done].filter((id) => id !== m.id), !!m.hasGasCan);
          setError("That task could not be recorded. Return to its panel to try again.");
          return;
        }
        if (m.t !== "bcast") return;
        if (m.kind === "start") {
          setListed(false);
          const assign = m.assign as Record<string, Colour>;
          const colour = assign?.[String(r.id)];
          if (!COLOURS.includes(colour)) return retry("No player colour was assigned.");
          clearMatch();
          setError(null);
          setStatus("Joining match…");
          me.current = colour;
          matchId.current = m.matchId;
          const s = new Sim(assets.current!.mapData, { human: colour, humans: Object.values(assign), preGameTicks: 0 });
          s.mirror = true;
          s.eventLog.length = 0;
          s.fullLog.length = 0;
          sim.current = s;
          const tk = tasks.current = new TaskUI({
            sfx: (n) => audio.current?.play(n),
            stop: (n) => audio.current?.stop(n),
            complete: (id) => {
              if (s.phase === "playing" && s.ent(colour).alive) sendInput({ k: "task", id });
            },
          });
          tk.restore(m.done ?? [], !!m.hasGasCan);
          awaiting = true;
          lastSnapshot = lastPacket;
          return;
        }
        const s = sim.current;
        if (!s) return;
        if (m.kind === "snap") {
          const snap = m.s as Snapshot;
          if (!snap.colours.includes(me.current)) return retry("Your character is missing.");
          if (awaiting || snap.tick !== s.tick) lastSnapshot = lastPacket;
          s.applySnapshot(snap);
          setActions(playerActions(s));
          live = s.phase !== "over";
          if (s.phase !== "playing" || !s.ent(me.current).alive) {
            if (tasks.current?.open) tasks.current.close();
            showMap.current = false;
          }
          if (awaiting) {
            awaiting = false;
            retryCount = outageSince = 0;
            if (diagnostics) (window as DebugWindow).__game = { sim: s, tasks: tasks.current, matchId: matchId.current };
            setStage("playing");
            setStatus("");
            if (live) audio.current?.play("music");
            if (s.reactorCritical && live) audio.current?.play("crisis");
          }
          if (!live) setOver(true);
        } else if (m.kind === "ev") {
          const events = m.ev as SimEvent[];
          s.ingestEvents(events);
          if (!m.history) events.forEach(onSimEvent);
        }
      });
      r.send(seat ?? request);
      heartbeat = setInterval(() => {
        if (!current()) return;
        const now = performance.now();
        // On wake, the timer can run before already queued socket messages.
        // Give those messages one turn to arrive before replacing a healthy seat.
        const delayed = now - lastCheck > 2000;
        lastCheck = now;
        if (delayed) return;
        if ((live || (accepted && awaiting)) && now - lastSnapshot > 4500) return retry("Match updates stopped.");
        if (now - lastPacket > (accepted ? 20000 : 8000)) return retry("The game server stopped responding.");
        if (accepted && now - lastPing > 8000) {
          lastPing = now;
          r.send({ t: "ping", ts: now });
        }
      }, 1000);
    };
    void connect();
    return () => {
      disposed = true;
      clearTimeout(retryTimer);
      clearInterval(heartbeat);
      voice.current?.stop();
      room.current?.close();
      room.current = null;
      if (diagnostics) {
        delete (window as DebugWindow).__game;
        delete (window as DebugWindow).__voice;
      }
    };
  }, [request, clearMatch, leave, onSimEvent, sendInput, stopVoice]);

  const toggleVoice = async () => {
    const r = room.current;
    if (!r || voiceBusy) return;
    if (voice.current) return stopVoice();
    setError(null);
    setVoiceBusy(true);
    const v = voice.current = new VoiceMesh(r, (ids) => setVoicePeers(ids.length));
    try {
      await v.start();
      if (voice.current !== v || !v.active) return;
      if (diagnostics) (window as DebugWindow).__voice = v;
      v.sync(peers.current);
      setVoiceOn(true);
      setVoiceBusy(false);
    } catch {
      if (voice.current !== v) return;
      stopVoice();
      setError("Microphone unavailable. Check your browser permissions and try again.");
    }
  };

  const toggleMute = useCallback(() => {
    const v = voice.current;
    if (!v?.active) return;
    v.setMuted(!v.muted);
    setVoiceMuted(v.muted);
  }, []);

  const act = useCallback((a: Act) => sendInput({ k: "act", a }), [sendInput]);

  const interact = useCallback(() => {
    const s = sim.current;
    const t = tasks.current;
    if (!s || !t || s.phase !== "playing" || t.open) return;
    const c = me.current;
    const e = s.ent(c);
    if (!e.alive) return;
    const prompt = s.humanPrompt(c);
    if (prompt.kind === "vent") return act("vent");
    if (prompt.kind === "emergency") return act("emergency");
    if (near(e, SECURITY_MONITOR.pos, SECURITY_MONITOR.radius)) return t.openOverlay("security");
    if (near(e, ADMIN_MAP.pos, ADMIN_MAP.radius)) return t.openOverlay("admin");
    if (s.role(c) === "IMPOSTER") return;
    if (!t.hasGasCan && !t.done.has("fuel") && near(e, GAS_CAN_POS, GAS_CAN_RADIUS)) {
      act("gas");
      t.hasGasCan = true;
      audio.current?.play("pick_gas");
      return;
    }
    const def = TASKS.find((d) => !t.done.has(d.id) && near(e, d.pos, d.radius));
    if (def) { setError(null); t.openTask(def.id); }
  }, [act]);

  const rematch = useCallback(() => {
    if (sim.current?.phase === "over") room.current?.send({ t: "rematch", matchId: matchId.current });
  }, []);

  // Movement is refreshed even while a key is held. Discrete actions (e.g.
  // venting) are sent once. Minigames advance at 60 Hz on every display.
  useEffect(() => {
    if (stage !== "playing" || status) return;
    const canvas = canvasRef.current!;
    const ctx = canvas.getContext("2d")!;
    let raf = 0;
    let last = performance.now();
    let acc = 0;
    let lastIn = "";
    let lastInAt = 0;
    let killUntil = 0;
    let drawnSim: Sim | null = null;
    let drawnTick = -1;
    let drewMap = false;
    let drewTask = false;

    const sendKeys = (now: number) => {
      const s = sim.current;
      if (!s || s.phase !== "playing" || !s.ent(me.current).alive) return;
      const k = keys.current;
      const input: HumanInput = {
        left: k.has("ArrowLeft") || k.has("KeyA"), right: k.has("ArrowRight") || k.has("KeyD"),
        up: k.has("ArrowUp") || k.has("KeyW"), down: k.has("ArrowDown") || k.has("KeyS"),
        kill: s.isActiveImposter(me.current) && !s.hidden.has(me.current)
          && (now < killUntil || k.has("Enter") || k.has("NumpadEnter")),
        frozen: !!tasks.current?.open,
      };
      const sig = JSON.stringify(input);
      if (sig !== lastIn || now - lastInAt > 400) {
        lastIn = sig;
        lastInAt = now;
        sendInput({ k: "in", i: input });
      }
    };
    const frame = (now: number) => {
      const s = sim.current;
      const tk = tasks.current;
      if (!s || !tk) return;
      if (s.phase !== "over") {
        raf = requestAnimationFrame(frame);
        acc += Math.min(0.25, Math.max(0, (now - last) / 1000));
        last = now;
        while (acc >= DT) {
          tk.step(assets.current!);
          acc -= DT;
        }
        sendKeys(now);
        // Snapshots arrive at 20 Hz. Repaint between them only for local UI.
        if (s === drawnSim && s.tick === drawnTick && showMap.current === drewMap && !tk.open && !drewTask) return;
      }
      drawnSim = s;
      drawnTick = s.tick;
      drewMap = showMap.current;
      drewTask = !!tk.open;
      hits.current = render(ctx, s, assets.current!, {
        cameraTarget: me.current, human: me.current, tasks: tk,
        showMap: showMap.current, paused: false, endPrompt: "SPACE = return to the lobby",
      });
    };
    raf = requestAnimationFrame(frame);
    const stopObserving = observeCanvas(canvas, () => {
      // A resize clears the canvas, including the final frame after updates stop.
      drawnSim = null;
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(frame);
    });

    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement)?.tagName === "INPUT") return;
      if (["Space", "Enter", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Tab", "AltLeft", "AltRight"].includes(e.code)) e.preventDefault();
      const s = sim.current;
      const tk = tasks.current;
      if (!s || !tk || e.repeat) return;
      if (e.code === "KeyM") return toggleMute();
      if (s.phase === "over" && e.code === "Space") return rematch();
      if (s.phase !== "playing" || !s.ent(me.current).alive) return;
      keys.current.add(e.code);
      tk.keyDown(e.code);
      if (e.code === "Escape" && tk.open) tk.close();
      else if (!tk.open) {
        // A quick tap can otherwise send both edges between two server ticks.
        const imposter = s.isActiveImposter(me.current);
        if (imposter && (e.code === "Enter" || e.code === "NumpadEnter")) killUntil = performance.now() + 50;
        if (e.code === "Tab") {
          showMap.current = !showMap.current;
          audio.current?.play("pause");
        }
        if (e.code === "Space") interact();
        if ((imposter || s.night) && (e.code === "ControlLeft" || e.code === "ControlRight")) act("lights");
        if ((imposter || s.reactorCritical) && (e.code === "ShiftLeft" || e.code === "ShiftRight")) act("reactor");
        if (imposter && (e.code === "AltLeft" || e.code === "AltRight")) act("tp");
      }
      sendKeys(performance.now());
    };
    const onKeyUp = (e: KeyboardEvent) => {
      keys.current.delete(e.code);
      tasks.current?.keyUp(e.code);
      sendKeys(performance.now());
    };
    const onBlur = () => {
      killUntil = 0;
      keys.current.forEach((code) => tasks.current?.keyUp(code));
      keys.current.clear();
      sendKeys(performance.now());
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", onBlur);
    return () => {
      cancelAnimationFrame(raf);
      stopObserving();
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", onBlur);
    };
  }, [stage, status, interact, act, sendInput, rematch, toggleMute]);

  const onCanvasClick = (ev: React.MouseEvent<HTMLCanvasElement>) => {
    const s = sim.current;
    if (!s || status || !s.ent(me.current).alive) return;
    const { x, y } = overlayPoint(ev.currentTarget, ev.clientX, ev.clientY);
    if (s.phase === "playing" && tasks.current?.open && assets.current) return tasks.current.click(x, y, assets.current);
    if (s.phase !== "meeting" || s.meetingPhase !== 2) return;
    const h = hits.current.find((q) => x >= q.x && x <= q.x + q.w && y >= q.y && y <= q.y + q.h);
    if (!h) return;
    audio.current?.play("selected");
    sendInput({ k: "vote", target: h.target });
  };

  const seat = players.find(p => p.id === room.current?.id);
  const voiceButton = (
    <button className={stage === "playing" ? "btn small" : "btn ghost"} disabled={!!status || voiceBusy} onClick={toggleVoice}>
      {voiceBusy ? "Connecting microphone…" : voiceOn ? `Leave voice (${voicePeers} connected)` : stage === "lobby" ? "Join voice chat" : "Join voice"}
    </button>
  );
  const spectatorLink = <Link href={`/watch?room=${code}`} target="_blank" rel="noopener noreferrer">Spectator link</Link>;

  if (stage !== "playing") {
    const waiting = stage === "lobby";
    return (
      <Lobby title={waiting ? "Waiting room" : "Online match"} backToPlay onExit={request ? () => leave() : undefined}>
        {!ready ? (
          <GameLoading progress={progress} error={error} retry={() => setLoadAttempt(n => n + 1)} />
        ) : (
          <>
            {error && <p className="lobby-error" role="alert">{error}</p>}
            {status && <p className="lobby-status" role="status">{status}</p>}
            {stage === "menu" && !request && (
              <>
                <section className="lobby-panel online-setup">
                  <label>Name
                    <input value={name} maxLength={16} onChange={e => setName(e.target.value)} />
                  </label>
                  {invitedRoom ? (
                    <RoomCodeForm action="join" initialCode={invitedRoom} onJoin={room => setRequest({ t: "join", room, name })} />
                  ) : (
                    <>
                      <label>Player slots
                        <select value={maxPlayers} onChange={e => setMaxPlayers(Number(e.target.value))}>
                          {Array.from({ length: 10 }, (_, i) => <option key={i} value={i + 1}>{i + 1}</option>)}
                        </select>
                      </label>
                      <button className="btn" onClick={() => setRequest({ t: "create", name, maxPlayers })}>Host a game</button>
                      <p>Slots include you. AI agents fill the rest of the ten-player crew.</p>
                    </>
                  )}
                </section>
                {!invitedRoom && <RoomCodeForm action="join" onJoin={room => setRequest({ t: "join", room, name })} />}
              </>
            )}
            {waiting && crew && (
              <section className="lobby-panel waiting-room">
                <div className="room-heading">
                  <div>
                    <p>Room code</p>
                    <h2><code data-room-code={code}>{code}</code></h2>
                  </div>
                  <div className="room-actions">
                    <span>{players.length}/{maxPlayers} human slots</span>
                    <CopyRoomCode code={code} />
                  </div>
                </div>
                <ColourPicker
                  value={seat?.colour ?? null}
                  taken={players.filter(p => p.id !== seat?.id && (p.colour || p.ready)).map(p => crew.assign[p.id])}
                  disabled={!!status || seat?.ready}
                  onChange={colour => {
                    setError(null);
                    room.current?.send({ t: "colour", colour });
                  }}
                />
                {isHost && (
                  <div className="room-settings">
                    <label><input type="checkbox" disabled={seat?.ready} checked={listed} onChange={e => setListed(e.target.checked)} /> List this match for spectators</label>
                    {(BUILD_LLM_MODE as string) !== "off" && (
                      <label><input type="checkbox" disabled={seat?.ready} checked={llmEnabled} onChange={e => setLlmEnabled(e.target.checked)} /> Use AI dialogue rewrites</label>
                    )}
                  </div>
                )}
                <CrewRoster crew={crew} players={players} me={seat?.id ?? 0}
                  disabled={!!status || !seat} onReady={ready => {
                    setError(null);
                    room.current?.send({ t: "ready", ready, llm: llmEnabled, listed });
                    if (ready) audio.current?.play("select");
                  }} />
              </section>
            )}
            {request && (
              <div className="room-actions room-footer">
                {waiting && spectatorLink}
                {waiting && voiceButton}
                <button className="btn ghost" onClick={() => leave()}>{waiting ? "Leave room" : "Cancel"}</button>
              </div>
            )}
          </>
        )}
      </Lobby>
    );
  }

  return (
    <div className="gamewrap match-layout">
      <div className="canvasbox">
        <canvas ref={canvasRef} width={WIDTH} height={HEIGHT} onClick={onCanvasClick} />
        {status && <div className="overlay" role="status">{status}</div>}
      </div>
      {!over && !status && <TouchControls mode="online" actions={actions} />}
      {error && <p role="alert" style={{ color: "#ff8b8b", padding: "12px 0" }}>{error}</p>}
      <div className="toolbar">
        <Link href="/" onClick={() => leave()}>← Home</Link>
        {voiceButton}
        {voiceOn && <button className="btn small" onClick={toggleMute}>{voiceMuted ? "Unmute mic (M)" : "Mute mic (M)"}</button>}
        <span className="pill">Room {code}</span>
        {over && <button className="btn small" onClick={rematch}>Return to lobby</button>}
        {spectatorLink}
        <button className="btn small ghost" onClick={() => leave()}>Leave room</button>
      </div>
      <PlayerSidebar online actions={actions} />
    </div>
  );
}

function CopyRoomCode({ code }: { code: string }) {
  const [label, setLabel] = useState("Copy code");
  useEffect(() => {
    if (label === "Copy code") return;
    const timer = setTimeout(() => setLabel("Copy code"), 2500);
    return () => clearTimeout(timer);
  }, [label]);

  return (
    <button className="btn ghost" aria-live="polite" onClick={async () => {
      try {
        await navigator.clipboard.writeText(code);
        setLabel("Copied!");
      } catch {
        setLabel("Select the code to copy");
      }
    }}>{label}</button>
  );
}
