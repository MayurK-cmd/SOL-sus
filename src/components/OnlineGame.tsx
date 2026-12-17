"use client";

// Online multiplayer (port of game/server.py + game/server_voice.py).
// Host-authoritative: the host's browser runs the Sim (AI fills the remaining colours),
// guests send inputs/actions and render 20 Hz snapshots. Voice is a WebRTC mesh.
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { Assets, Audio_, loadAssets } from "~/engine/assets";
import { COLOURS, Colour, DT, HEIGHT, WIDTH } from "~/engine/constants";
import { HitRegion, render } from "~/engine/render";
import { HumanInput, Sim, SimEvent, Snapshot } from "~/engine/sim";
import { ADMIN_MAP, CAFE_COMP, GAS_CAN_POS, GAS_CAN_RADIUS, SECURITY_MONITOR, TASKS, TaskUI } from "~/engine/tasks";
import { shuffle, mulberry32 } from "~/engine/rng";
import { LobbyPlayer, Room, RoomMsg } from "~/net/room";
import { useAgentBrain } from "~/engine/llm";
import { VoiceMesh } from "~/net/voice";

const near = (e: { x: number; y: number }, p: [number, number], r: number) => Math.hypot(e.x - p[0], e.y - p[1]) <= r;
type Stage = "menu" | "lobby" | "playing";
type Act = "vent" | "emergency" | "lights" | "reactor" | "tp";

export default function OnlineGame() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [ready, setReady] = useState(false);
  const [progress, setProgress] = useState<[number, number]>([0, 1]);
  const [stage, setStage] = useState<Stage>("menu");
  const [name, setName] = useState("Crewmate");
  const [joinCode, setJoinCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [maxPlayers, setMaxPlayers] = useState(10);
  const [llmEnabled, setLlmEnabled] = useState(false);
  const brain = useAgentBrain();
  const [players, setPlayers] = useState<LobbyPlayer[]>([]);
  const [code, setCode] = useState("");
  const [isHost, setIsHost] = useState(false);
  const [log, setLog] = useState<SimEvent[]>([]);
  const [voiceOn, setVoiceOn] = useState(false);
  const [voiceMuted, setVoiceMuted] = useState(false);
  const [voicePeers, setVoicePeers] = useState(0);

  const assets = useRef<Assets | null>(null);
  const audio = useRef<Audio_ | null>(null);
  const room = useRef<Room | null>(null);
  const voice = useRef<VoiceMesh | null>(null);
  const sim = useRef<Sim | null>(null);
  const tasks = useRef<TaskUI | null>(null);
  const me = useRef<Colour>("Red");
  const colourOf = useRef(new Map<number, Colour>()); // host: peer id -> colour
  const doneTasks = useRef(new Set<string>()); // host: "colour:task" already credited
  const hits = useRef<HitRegion[]>([]);
  const keys = useRef(new Set<string>());
  const showMap = useRef(false);
  const lobby = useRef<LobbyPlayer[]>([]);

  // ---- assets -----------------------------------------------------------------
  useEffect(() => {
    let dead = false;
    (async () => {
      try {
        await new FontFace("RubikXB", "url(/assets/fonts/Rubik-ExtraBold.ttf)").load().then((f) => document.fonts.add(f)).catch(() => {});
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
      voice.current?.stop();
      room.current?.close();
    };
  }, []);

  // ---- sim construction ---------------------------------------------------------
  const onSimEvent = useCallback((e: SimEvent) => {
    setLog((l) => [...l.slice(-60), e]);
    const au = audio.current;
    if (!au) return;
    if (e.kind === "kill") au.play("kill");
    else if (e.kind === "meeting") {
      au.play(e.data?.body ? "body" : "alarm");
      tasks.current?.active && tasks.current.close();
      showMap.current = false;
    } else if (e.kind === "sabotage" && String(e.text).includes("REACTOR")) au.play("crisis");
    else if (e.kind === "fixed" || e.kind === "win") au.stop("crisis");
    if (e.kind === "win") {
      au.stop("music");
      au.play(e.data?.winner === "CREW" ? "victory_crew" : "victory_imposter");
    }
    if (e.kind === "vent") au.play("vent");
  }, []);

  const makeTasks = useCallback((s: Sim, host: boolean) => {
    const au = audio.current;
    tasks.current = new TaskUI({
      sfx: (n) => au?.play(n),
      stop: (n) => au?.stop(n),
      complete: (id) => {
        if (host) creditTask(s, me.current, id);
        else room.current?.send({ t: "to-host", k: "task", id });
      },
      toggleRole: () => {}, // the "Become Imposter" cheat is disabled online
    });
    (window as unknown as { __game: unknown }).__game = { sim: s, tasks: tasks.current };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const creditTask = (s: Sim, colour: Colour, id: string) => {
    if (!s.humans.has(colour) || s.role(colour) !== "CREW" || !s.ent(colour).alive) return;
    const key = `${colour}:${id}`;
    if (doneTasks.current.has(key)) return;
    doneTasks.current.add(key);
    s.taskCompleted(id, colour);
  };

  // ---- host: start the match ------------------------------------------------------
  const startMatch = useCallback(() => {
    const r = room.current!;
    const a = assets.current!;
    const ids = lobby.current.map((p) => p.id);
    const rng = mulberry32((Math.random() * 2 ** 32) >>> 0);
    const cols = shuffle(rng, [...COLOURS]).slice(0, ids.length);
    ids.forEach((id, i) => colourOf.current.set(id, cols[i]));
    me.current = colourOf.current.get(r.id)!;
    doneTasks.current.clear();

    const s = new Sim(a.mapData, {
      human: me.current, humans: cols, preGameTicks: 0,
      onEvent: (e) => onSimEvent(e),
    });
    sim.current = s;
    makeTasks(s, true);
    r.send({ t: "start" });
    r.send({ t: "bcast", kind: "start", assign: Object.fromEntries(colourOf.current) });
    setStage("playing");
  }, [makeTasks, onSimEvent]);

  // ---- connection setup -----------------------------------------------------------
  const wire = useCallback((r: Room) => {
    r.on((m: RoomMsg) => {
      if (m.t === "lobby") {
        lobby.current = m.players;
        setPlayers(m.players);
        setMaxPlayers(m.maxPlayers);
        voice.current?.sync(m.players.map((p: LobbyPlayer) => p.id));
      } else if (m.t === "error") setError(m.error);
      else if (m.t === "closed" || m.t === "disconnected") {
        setError(m.reason ?? "Disconnected from the server");
        setStage("menu");
        sim.current = null;
        voice.current?.stop();
        setVoiceOn(false);
      } else if (m.t === "peer-leave" && r.isHost) {
        const c = colourOf.current.get(m.id);
        if (c && sim.current) {
          sim.current.humans.delete(c); // an AI takes the colour over
          sim.current.inputs.delete(c);
        }
      } else if (r.isHost) {
        // guest -> host
        const s = sim.current;
        const c = colourOf.current.get(m.from ?? -1);
        if (!s || !c || m.t !== "to-host") return;
        if (m.k === "in") s.inputs.set(c, sanitize(m.i));
        else if (m.k === "vote") s.humanVote(m.target ?? null, c);
        else if (m.k === "task") creditTask(s, c, String(m.id));
        else if (m.k === "act") applyAct(s, c, m.a as Act);
      } else if (m.t === "bcast" || m.t === "to") {
        // host -> guest
        if (m.kind === "start") {
          const assign = m.assign as Record<string, Colour>;
          me.current = assign[String(r.id)];
          const s = new Sim(assets.current!.mapData, {
            human: me.current, humans: Object.values(assign), preGameTicks: 0,
            onEvent: (e) => onSimEvent(e),
          });
          s.mirror = true;
          s.eventLog.length = 0;
          s.fullLog.length = 0;
          sim.current = s;
          makeTasks(s, false);
          setLog([]);
          setStage("playing");
        } else if (m.kind === "snap" && sim.current) sim.current.applySnapshot(m.s as Snapshot);
        else if (m.kind === "ev" && sim.current) sim.current.ingestEvents(m.ev as SimEvent[]);
      }
    });
  }, [makeTasks, onSimEvent]);

  const create = async () => {
    setError(null);
    try {
      const r = (room.current = new Room());
      await r.connect();
      wire(r);
      r.send({ t: "create", name, maxPlayers });
      const m = await r.once("created");
      setCode(m.room);
      setIsHost(true);
      setStage("lobby");
      lobby.current = [{ id: r.id, name, host: true }];
      setPlayers(lobby.current);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };
  const join = async () => {
    setError(null);
    try {
      const r = (room.current = new Room());
      await r.connect();
      wire(r);
      r.send({ t: "join", room: joinCode.trim().toUpperCase(), name });
      const m = await r.once("joined");
      setCode(m.room);
      setIsHost(false);
      setStage("lobby");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  // ---- voice ----------------------------------------------------------------------
  const toggleVoice = async () => {
    const r = room.current;
    if (!r) return;
    if (voiceOn) {
      voice.current?.stop();
      voice.current = null;
      setVoiceOn(false);
      setVoicePeers(0);
      return;
    }
    try {
      const v = (voice.current = new VoiceMesh(r, (ids) => setVoicePeers(ids.length)));
      await v.start();
      (window as unknown as { __voice: unknown }).__voice = v;
      setVoiceOn(true);
      v.sync(lobby.current.map((p) => p.id));
    } catch (e) {
      setError("Microphone unavailable: " + (e instanceof Error ? e.message : String(e)));
    }
  };

  // ---- actions (host applies directly, guests ask the host) ---------------------------
  const act = useCallback((a: Act) => {
    const s = sim.current;
    if (!s) return;
    if (!room.current?.isHost) return void room.current?.send({ t: "to-host", k: "act", a });
    applyAct(s, me.current, a, audio.current);
  }, []);

  const interact = useCallback(() => {
    const s = sim.current!;
    const t = tasks.current!;
    const au = audio.current;
    if (s.phase !== "playing" || t.open) return;
    const c = me.current;
    const e = s.ent(c);
    if (!e.alive) return;
    const imp = s.role(c) === "IMPOSTER";
    const prompt = s.humanPrompt(c);
    if (prompt.kind === "vent") return act("vent");
    if (prompt.kind === "emergency") return act("emergency");
    if (near(e, CAFE_COMP.pos, CAFE_COMP.radius)) return t.openOverlay("cafe");
    if (near(e, SECURITY_MONITOR.pos, SECURITY_MONITOR.radius)) return t.openOverlay("security");
    if (near(e, ADMIN_MAP.pos, ADMIN_MAP.radius)) return t.openOverlay("admin");
    if (imp) return;
    if (!t.hasGasCan && !t.done.has("fuel") && near(e, GAS_CAN_POS, GAS_CAN_RADIUS)) {
      t.hasGasCan = true;
      au?.play("pick_gas");
      return;
    }
    const def = TASKS.find((d) => near(e, d.pos, d.radius));
    if (def) t.openTask(def.id);
  }, [act]);

  // ---- game loop -------------------------------------------------------------------
  useEffect(() => {
    if (stage !== "playing") return;
    const r = room.current!;
    const canvas = canvasRef.current!;
    const ctx = canvas.getContext("2d")!;
    audio.current?.play("music");
    let raf = 0;
    let last = performance.now();
    let acc = 0;
    let tickN = 0;
    let sentEv = 0;
    let lastIn = "";
    let lastInAt = 0;

    const frame = (now: number) => {
      raf = requestAnimationFrame(frame);
      const s = sim.current;
      if (!s || !s.entities.has(me.current)) return;
      const tk = tasks.current!;
      acc += Math.min(0.25, (now - last) / 1000);
      last = now;

      const k = keys.current;
      const input: HumanInput = {
        left: k.has("ArrowLeft") || k.has("KeyA"), right: k.has("ArrowRight") || k.has("KeyD"),
        up: k.has("ArrowUp") || k.has("KeyW"), down: k.has("ArrowDown") || k.has("KeyS"),
        kill: k.has("Enter") || k.has("NumpadEnter"), frozen: tk.open,
      };
      if (r.isHost) {
        Object.assign(s.input, input);
        while (acc >= DT) {
          if (llmEnabled) brain.tick(s);
          s.step();
          tk.step(assets.current!);
          acc -= DT;
          if (++tickN % 3 === 0) {
            r.send({ t: "bcast", kind: "snap", s: s.snapshot(), lossy: true });
            const ev = s.eventsSince(sentEv);
            if (ev.length) {
              sentEv += ev.length;
              r.send({ t: "bcast", kind: "ev", ev });
            }
          }
        }
      } else {
        acc = 0;
        tk.step(assets.current!);
        const sig = JSON.stringify(input);
        if (sig !== lastIn || now - lastInAt > 400) {
          lastIn = sig;
          lastInAt = now;
          r.send({ t: "to-host", k: "in", i: input });
        }
      }

      hits.current = render(ctx, s, assets.current!, {
        cameraTarget: me.current, human: me.current, revealImposter: false, tasks: tk, showMap: showMap.current, paused: false,
      });
    };
    raf = requestAnimationFrame(frame);

    const onKeyDown = (e: KeyboardEvent) => {
      if (["Space", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Tab", "AltLeft", "AltRight"].includes(e.code)) e.preventDefault();
      if ((e.target as HTMLElement)?.tagName === "INPUT") return;
      const s = sim.current;
      const tk = tasks.current;
      if (!s || !tk) return;
      keys.current.add(e.code);
      if (e.repeat) return;
      tk.keyDown(e.code);
      if (e.code === "Escape" && tk.open) return tk.close();
      if (e.code === "Tab" && !tk.open && s.ent(me.current).alive) {
        showMap.current = !showMap.current;
        audio.current?.play("pause");
      }
      if (e.code === "Space" && !tk.open) interact();
      if (e.code === "ControlLeft" || e.code === "ControlRight") act("lights");
      if (e.code === "ShiftLeft" || e.code === "ShiftRight") act("reactor");
      if (e.code === "AltLeft" || e.code === "AltRight") act("tp");
      if (e.code === "KeyM") toggleMute();
    };
    const onKeyUp = (e: KeyboardEvent) => {
      keys.current.delete(e.code);
      tasks.current?.keyUp(e.code);
    };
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
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stage, interact, act]);

  const toggleMute = () => {
    const v = voice.current;
    if (!v) return;
    v.setMuted(!v.muted);
    setVoiceMuted(v.muted);
  };

  const onCanvasClick = (ev: React.MouseEvent<HTMLCanvasElement>) => {
    const c = canvasRef.current!;
    const rc = c.getBoundingClientRect();
    const x = ((ev.clientX - rc.left) / rc.width) * WIDTH;
    const y = ((ev.clientY - rc.top) / rc.height) * HEIGHT;
    if (tasks.current?.open && assets.current) return tasks.current.click(x, y, assets.current);
    const h = hits.current.find((q) => x >= q.x && x <= q.x + q.w && y >= q.y && y <= q.y + q.h);
    if (!h || !sim.current) return;
    audio.current?.play("selected");
    if (room.current?.isHost) sim.current.humanVote(h.target, me.current);
    else room.current?.send({ t: "to-host", k: "vote", target: h.target });
  };

  const bots = Math.max(0, 10 - players.length);
  return (
    <div className="gamewrap">
      <div className="canvasbox" style={{ display: stage === "playing" ? undefined : "none" }}>
        <canvas ref={canvasRef} width={WIDTH} height={HEIGHT} onClick={onCanvasClick} />
      </div>

      {stage !== "playing" && (
        <div className="container" style={{ maxWidth: 560 }}>
          <h2>Online multiplayer</h2>
          {!ready && !error && (
            <>
              <p>Loading assets…</p>
              <progress value={progress[0]} max={progress[1]} />
            </>
          )}
          {error && <p style={{ color: "#ff6b6b" }}>{error}</p>}
          {ready && stage === "menu" && (
            <div className="card" style={{ display: "grid", gap: 10 }}>
              <label>
                Name <input value={name} maxLength={16} onChange={(e) => setName(e.target.value)} />
              </label>
              <label>Human player slots (including host) <select value={maxPlayers} onChange={(e) => setMaxPlayers(Number(e.target.value))}>{Array.from({ length: 10 }, (_, i) => <option key={i + 1} value={i + 1}>{i + 1}</option>)}</select></label>
              <button className="btn" onClick={create}>Host a game</button>
              <div>
                <input placeholder="ROOM CODE" value={joinCode} maxLength={4} onChange={(e) => setJoinCode(e.target.value.toUpperCase())} />
                <button className="btn small" onClick={join} disabled={joinCode.length !== 4}>Join</button>
              </div>
              <p style={{ opacity: 0.7, fontSize: 13 }}>
                Needs the relay: <code>npm run mp-server</code> (port 3001, or set <code>NEXT_PUBLIC_MP_URL</code>). The host&apos;s browser
                runs the match; unfilled colours are AI agents.
              </p>
            </div>
          )}
          {stage === "lobby" && (
            <div className="card" style={{ display: "grid", gap: 10 }}>
              <h3>
                Room <code>{code}</code>
              </h3>
              <ul>
                {players.map((p) => (
                  <li key={p.id}>
                    {p.name}
                    {p.host ? " (host)" : ""}
                    {p.id === room.current?.id ? " — you" : ""}
                  </li>
                ))}
              </ul>
              <p>Human players: {players.length} / {maxPlayers}</p>
              {isHost && <label><input type="checkbox" checked={llmEnabled} onChange={(e) => setLlmEnabled(e.target.checked)} /> Enable LLM agents (uses server API configuration)</label>}
              <p>{bots} AI agent{bots === 1 ? "" : "s"} will fill the rest.</p>
              <button className="btn small" onClick={toggleVoice}>{voiceOn ? "Leave voice" : "Join voice chat"}</button>
              {isHost ? (
                <button className="btn" onClick={startMatch}>Start match</button>
              ) : (
                <p>Waiting for the host to start…</p>
              )}
            </div>
          )}
        </div>
      )}

      <div className="toolbar">
        <Link href="/">← Home</Link>
        {stage === "playing" && (
          <>
            <button className="btn small" onClick={toggleVoice}>{voiceOn ? `Voice on (${voicePeers})` : "Join voice"}</button>
            {voiceOn && <button className="btn small" onClick={toggleMute}>{voiceMuted ? "Unmute mic (M)" : "Mute mic (M)"}</button>}
            <span className="pill">Room {code}</span>
          </>
        )}
      </div>
      {stage === "playing" && (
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
      )}
    </div>
  );
}

function sanitize(i: Partial<HumanInput> | undefined): HumanInput {
  return { left: !!i?.left, right: !!i?.right, up: !!i?.up, down: !!i?.down, kill: !!i?.kill, frozen: !!i?.frozen };
}

function applyAct(s: Sim, c: Colour, a: Act, au?: Audio_ | null) {
  if (a === "vent") s.toggleVent(c);
  else if (a === "emergency") {
    if (s.pressEmergencyButton(c) === "cooldown") au?.play("kill_cooldown");
  } else if (a === "lights") {
    if (s.toggleLights(c) === "denied") au?.play("kill_cooldown");
  } else if (a === "reactor") {
    if (s.toggleReactor(c) === "denied") au?.play("kill_cooldown");
  } else if (a === "tp") {
    if (s.ventTeleport(c)) au?.play("swap");
  }
}
