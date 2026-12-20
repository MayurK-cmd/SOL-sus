// Canvas port of the _draw* methods of autonomous_game.py.
import { COLOUR_RGB, Colour, HEIGHT, MEETING_DIALOGUE_TICKS, MEETING_VOTE_TICKS, SPRITE_H, SPRITE_W, WIDTH } from "./constants";
import { Assets } from "./assets";
import { Entity, Sim, frameCount } from "./sim";
import { GAS_CAN_POS, GAS_CAN_RADIUS, TASKS, TaskUI } from "./tasks";
import { REACTOR_TICKS, SABOTAGE_COOLDOWN } from "./sim";
import { playerEvent } from "./public-events";

export const FONT = '"RubikXB", "Rubik", Arial, sans-serif';
const WHITE = "#fff";

export interface HitRegion {
  target: Colour | null; // null = skip
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface RenderView {
  cameraTarget: Colour;
  /** colour the human plays, if any */
  human: Colour | null;
  /** When true the spectator hint ("*" next to the imposter) is shown. */
  revealImposter: boolean;
  tasks?: TaskUI | null;
  showMap?: boolean;
  paused?: boolean;
  endPrompt?: string;
}

const font = (px: number) => `${px}px ${FONT}`;

function text(ctx: CanvasRenderingContext2D, s: string, x: number, y: number, size: number, color: string, align: CanvasTextAlign = "left") {
  ctx.font = font(size);
  ctx.fillStyle = color;
  ctx.textAlign = align;
  ctx.textBaseline = "top";
  ctx.fillText(s, x, y);
}

function panel(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, a: number) {
  ctx.fillStyle = `rgba(0,0,0,${a})`;
  ctx.fillRect(x, y, w, h);
}

function spriteFor(a: Assets, e: Entity): HTMLImageElement {
  if (!e.alive) return a.dead[e.colour];
  return a.walk[e.colour][e.facing][e.frame[e.facing]];
}

export function render(ctx: CanvasRenderingContext2D, sim: Sim, a: Assets, view: RenderView): HitRegion[] {
  ctx.clearRect(0, 0, WIDTH, HEIGHT);
  const hits: HitRegion[] = [];

  if (sim.phase === "pregame") {
    drawPreGame(ctx, sim);
    if (view.paused) drawPause(ctx, view);
    return hits;
  }

  // Camera (tilemap.Camera.update): centre target, clamp to the map
  const t = sim.ent(view.cameraTarget);
  const cx = Math.max(-(sim.map.pixelWidth - WIDTH), Math.min(0, -Math.trunc(t.x) + WIDTH / 2));
  const cy = Math.max(-(sim.map.pixelHeight - HEIGHT), Math.min(0, -Math.trunc(t.y) + HEIGHT / 2));

  // draw only the visible slice of the 5792x3168 map
  ctx.drawImage(a.map, -cx, -cy, WIDTH, HEIGHT, 0, 0, WIDTH, HEIGHT);

  const draw = (e: Entity) => {
    const hiddenSelf = sim.hidden.has(e.colour);
    if (hiddenSelf && e.colour !== view.human) return; // invisible in a vent
    let img = spriteFor(a, e);
    if (hiddenSelf) {
      ctx.globalAlpha = 0.45;
      img = a.images["Player/invisble3.png"] ?? img;
    }
    const w = e.alive ? SPRITE_W : img.naturalWidth;
    const h = e.alive ? SPRITE_H : img.naturalHeight;
    // Black/Brown/Pink/Purple/White ship one frame per direction (like the Python assets): bob while walking
    const bob = e.alive && e.moving && frameCount(e.colour, e.facing) === 1 ? Math.round(Math.abs(Math.sin(sim.tick / 3)) * -5) : 0;
    ctx.drawImage(img, Math.round(e.x + cx), Math.round(e.y + cy) + bob, w, h);
    ctx.globalAlpha = 1;
  };
  const ents = sim.allColours.map((c) => sim.ent(c));
  // The corpse that can be reported is the only one that should be visible.
  for (const body of sim.deadBodies) draw({ ...sim.ent(body.colour), x: body.x, y: body.y, alive: false });
  ents.filter((e) => e.alive).forEach(draw);

  for (const e of ents) {
    if (!e.alive || (sim.hidden.has(e.colour) && e.colour !== view.human)) continue;
    text(ctx, e.colour, Math.round(e.x + cx + SPRITE_W / 2), Math.round(e.y + cy) - 20, 16, COLOUR_RGB[e.colour], "center");
  }

  // Lighting sabotage / reactor alarm tint (game.py render_fog / render_fog_reactor)
  if (sim.night) drawFog(ctx, a, "rgb(20,20,20)", a.images["Environment/light_350_med.png"], Math.round(t.x + cx + SPRITE_W / 2), Math.round(t.y + cy + SPRITE_H / 2));
  if (sim.reactorCritical) {
    const pulse = 0.5 + 0.5 * Math.sin(sim.tick / 8);
    drawFog(ctx, a, `rgb(${Math.round(200 + 55 * pulse)},${Math.round(30 + 20 * (1 - pulse))},30)`, null, 0, 0);
  }

  drawHud(ctx, sim, view);
  if (sim.freeplay) drawFreeplayHud(ctx, sim, a, view);

  if (view.tasks?.open) {
    view.tasks.draw(ctx, a, { drawMiniMap: (admin) => drawMiniMap(ctx, sim, a, admin, true, view.human) });
  } else if (view.showMap && sim.phase !== "meeting") {
    panel(ctx, 0, 0, WIDTH, HEIGHT, 0.7);
    drawMiniMap(ctx, sim, a, false, false, view.human);
    text(ctx, "TAB to close", WIDTH / 2, HEIGHT - 28, 16, "rgb(200,200,200)", "center");
  }
  if (sim.phase === "meeting") drawMeeting(ctx, sim, view, hits);
  if (sim.phase === "eject") drawEject(ctx, sim);
  if (view.paused) drawPause(ctx, view);
  if (sim.phase === "over") drawGameOver(ctx, sim, view);
  return hits;
}

function drawPause(ctx: CanvasRenderingContext2D, view: RenderView) {
  panel(ctx, 0, 0, WIDTH, HEIGHT, 0.7);
  text(ctx, "PAUSED", WIDTH / 2, HEIGHT / 2 - 40, 42, WHITE, "center");
  text(ctx, view.human ? "P or ESC to resume" : "P or ESC to return to live", WIDTH / 2, HEIGHT / 2 + 20, 16, WHITE, "center");
}

function drawPreGame(ctx: CanvasRenderingContext2D, sim: Sim) {
  ctx.fillStyle = "rgb(20,20,40)";
  ctx.fillRect(0, 0, WIDTH, HEIGHT);
  const remaining = Math.max(0, Math.floor((sim.preGameTicks - sim.preGameTimer) / 60));
  text(ctx, "PRE-GAME TRADING", WIDTH / 2, HEIGHT / 4 - 21, 42, "rgb(100,200,255)", "center");
  text(ctx, `${Math.floor(remaining / 60)}:${String(remaining % 60).padStart(2, "0")}`, WIDTH / 2, HEIGHT / 2 - 21, 42,
    remaining > 60 ? "rgb(255,200,50)" : "rgb(255,100,100)", "center");
  const lines = ["Buy agent tokens now!", "Trading will lock when the game starts.", "", "Winners' token holders split 90% of prize pool."];
  lines.forEach((l, i) => text(ctx, l, WIDTH / 2, HEIGHT * 0.58 + i * 35, 22, WHITE, "center"));
  text(ctx, "Agents in this game:", WIDTH / 2, HEIGHT - 108, 16, "rgb(150,150,150)", "center");
  text(ctx, sim.allColours.join(", "), WIDTH / 2, HEIGHT - 78, 16, "rgb(200,200,200)", "center");
}

function drawHud(ctx: CanvasRenderingContext2D, sim: Sim, view: RenderView) {
  const alive = sim.aliveColours();
  panel(ctx, 10, 10, 360, 125, 0.63);
  text(ctx, view.human ? "YOU ARE " + view.human.toUpperCase() : view.revealImposter ? "AUTONOMOUS AGENT MODE" : "SPECTATING", 20, 15, 22, "rgb(255,200,50)");
  text(ctx, `Alive: ${alive.length}/${sim.allColours.length}`, 20, 45, 16, WHITE);
  const secs = Math.floor(sim.tick / 60);
  text(ctx, `Time: ${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, "0")}`, 200, 45, 16, WHITE);

  const tc = view.cameraTarget;
  const role = sim.role(tc);
  const showRole = view.revealImposter || tc === view.human;
  if (showRole) {
    text(ctx, `${view.human ? "Role" : "Following"}: ${tc} (${role})`, 20, 70, 16, role === "IMPOSTER" ? "rgb(255,80,80)" : "rgb(100,255,100)");
  } else {
    text(ctx, `Following: ${tc}`, 20, 70, 16, WHITE);
  }
  if (role === "IMPOSTER" && showRole) {
    const cd = sim.killCooldown > 0 ? `Kill CD: ${Math.ceil(sim.killCooldown / 60)}s` : view.human ? "Kill ready — ENTER near crew" : "Kill ready";
    text(ctx, cd, 20, 93, 16, sim.killCooldown > 0 ? "rgb(255,100,100)" : "rgb(255,220,120)");
  }
  text(ctx, view.human ? "WASD move · SPACE act · TAB map" : "TAB camera · 1–9 or 0 pick agent", 20, 110, 16, "rgb(185,185,185)");

  // roster
  panel(ctx, WIDTH - 180, 10, 170, 22 * sim.allColours.length + 10, 0.55);
  sim.allColours.forEach((c, i) => {
    const isAlive = sim.ent(c).alive;
    let label = c + (isAlive ? "" : " [DEAD]");
    if (c === sim.imposter && view.revealImposter) label += " *";
    if (c === view.human) label += " (you)";
    text(ctx, label, WIDTH - 175, 15 + i * 22, 16, isAlive ? COLOUR_RGB[c] : "rgb(80,80,80)");
  });

  // event log (the on-screen feed uses the last 6 non-vote lines)
  const log = [];
  for (let i = sim.eventLog.length - 1; i >= 0 && log.length < 6; i--) {
    const e = sim.eventLog[i];
    if (e.kind === "speak" || e.kind === "vote") continue;
    const visible = view.human && !sim.mirror ? playerEvent(e, view.human) : e;
    if (visible) log.unshift(visible);
  }
  if (log.length) {
    const h = 20 * log.length + 10;
    const y0 = HEIGHT - h - 10;
    panel(ctx, 10, y0, 550, h, 0.55);
    log.forEach((e, i) => text(ctx, `[${String(Math.floor(e.tick / 60)).padStart(3)}s] ${e.text}`, 15, y0 + 5 + i * 20, 16, "rgb(220,220,220)"));
  }
}

function drawMeeting(ctx: CanvasRenderingContext2D, sim: Sim, view: RenderView, hits: HitRegion[]) {
  panel(ctx, 0, 0, WIDTH, HEIGHT, 0.7);
  if (sim.meetingPhase === 0) {
    text(ctx, "EMERGENCY MEETING!", WIDTH / 2, HEIGHT / 3 - 21, 42, "rgb(255,50,50)", "center");
    text(ctx, `Called by ${sim.meetingTrigger}`, WIDTH / 2, HEIGHT / 3 + 44, 22, WHITE, "center");
  } else if (sim.meetingPhase === 1) {
    text(ctx, "DISCUSSION", WIDTH / 2, 24, 42, "rgb(100,200,255)", "center");
    const rem = Math.max(0, Math.floor((MEETING_DIALOGUE_TICKS - sim.meetingTimer) / 60));
    text(ctx, `Time: ${rem}s`, WIDTH / 2, 74, 22, "rgb(255,200,50)", "center");
    let y = 120;
    for (const m of sim.dialogueMessages.slice(-10)) {
      text(ctx, `[${m.colour}]:`, 60, y, 22, COLOUR_RGB[m.colour]);
      const msg = m.text.length < 92 ? m.text : m.text.slice(0, 89) + "...";
      text(ctx, msg, 194, y + 4, 18, "rgb(230,230,230)");
      y += 39;
    }
    const waiting = sim.aliveColours().filter((c) => !sim.humans.has(c) && !sim.spoken.has(c));
    if (waiting.length) text(ctx, `Waiting: ${waiting.slice(0, 4).join(", ")}${waiting.length > 4 ? "..." : ""}`, 60, HEIGHT - 80, 16, "rgb(150,150,150)");
  } else {
    text(ctx, "VOTING", WIDTH / 2, 34, 42, WHITE, "center");
    const rem = Math.max(0, Math.floor((MEETING_VOTE_TICKS - sim.meetingTimer) / 60));
    text(ctx, `Time: ${rem}s`, WIDTH / 2, 84, 22, "rgb(255,200,50)", "center");
    const human = view.human;
    const canVote = !!human && sim.ent(human).alive && !sim.votes.has(human);
    if (canVote) text(ctx, "Click a player to vote, or SKIP", WIDTH / 2, 112, 16, "rgb(180,180,180)", "center");
    let y = 135;
    for (const c of sim.aliveColours()) {
      const rowW = WIDTH / 2 + 220;
      const rowX = WIDTH / 4 - 20;
      if (canVote) {
        panel(ctx, rowX, y - 4, rowW, 36, 0.35);
        hits.push({ target: c, x: rowX, y: y - 4, w: rowW, h: 36 });
      }
      text(ctx, c + (c === human ? " (you)" : ""), WIDTH / 4, y, 22, COLOUR_RGB[c]);
      if (sim.votes.has(c)) {
        const v = sim.votes.get(c);
        text(ctx, v ? `-> ${v}` : "-> SKIP", WIDTH / 2, y + 4, 16, "rgb(180,180,180)");
      } else {
        text(ctx, "thinking...", WIDTH / 2, y + 4, 16, "rgb(120,120,120)");
      }
      const got = [...sim.votes.values()].filter((v) => v === c).length;
      if (got) text(ctx, `(${got})`, (WIDTH * 3) / 4, y + 4, 16, "rgb(255,100,100)");
      y += 40;
    }
    if (canVote) {
      const w = 160, x = WIDTH / 2 - w / 2;
      panel(ctx, x, y + 6, w, 38, 0.6);
      text(ctx, "SKIP", WIDTH / 2, y + 14, 22, WHITE, "center");
      hits.push({ target: null, x, y: y + 6, w, h: 38 });
    }
  }
}

function drawEject(ctx: CanvasRenderingContext2D, sim: Sim) {
  panel(ctx, 0, 0, WIDTH, HEIGHT, 0.7);
  if (!sim.ejected) return;
  const imp = sim.role(sim.ejected) === "IMPOSTER";
  text(ctx, `${sim.ejected} was ejected.`, WIDTH / 2, HEIGHT / 3 - 21, 42, WHITE, "center");
  text(ctx, imp ? "They were the Imposter!" : "They were NOT the Imposter.", WIDTH / 2, HEIGHT / 3 + 44, 22,
    imp ? "rgb(255,80,80)" : "rgb(100,255,100)", "center");
}

function drawGameOver(ctx: CanvasRenderingContext2D, sim: Sim, view: RenderView) {
  panel(ctx, 0, 0, WIDTH, HEIGHT, 0.7);
  const crew = sim.winner === "CREW";
  text(ctx, crew ? "CREW WINS!" : "IMPOSTER WINS!", WIDTH / 2, HEIGHT / 3 - 21, 42, crew ? "rgb(60,200,255)" : "rgb(255,50,50)", "center");
  text(ctx, `Imposter was: ${sim.imposter}`, WIDTH / 2, HEIGHT / 3 + 44, 22, "rgb(255,100,100)", "center");
  const deaths = sim.allColours.length - sim.aliveColours().length;
  const secs = Math.floor(sim.tick / 60);
  text(ctx, `Duration: ${Math.floor(secs / 60)}m ${String(secs % 60).padStart(2, "0")}s  |  Deaths: ${deaths}`, WIDTH / 2, HEIGHT / 3 + 87, 16, "rgb(180,180,180)", "center");
  if (view.human) {
    const won = (crew && sim.role(view.human) === "CREW") || (!crew && sim.role(view.human) === "IMPOSTER");
    text(ctx, won ? "You won!" : "You lost.", WIDTH / 2, HEIGHT / 3 + 120, 22, won ? "rgb(100,255,100)" : "rgb(255,100,100)", "center");
  }
  text(ctx, view.endPrompt ?? "SPACE = new match", WIDTH / 2, HEIGHT / 3 + 160, 16, "rgb(215,215,215)", "center");
}



// ---------------------------------------------------------------------------
// Freeplay extras: fog, mini map, task bar, ability icons
// ---------------------------------------------------------------------------

let fogCanvas: HTMLCanvasElement | null = null;

function drawFog(ctx: CanvasRenderingContext2D, _a: Assets, color: string, mask: HTMLImageElement | null, cx: number, cy: number) {
  if (!fogCanvas) {
    fogCanvas = document.createElement("canvas");
    fogCanvas.width = WIDTH;
    fogCanvas.height = HEIGHT;
  }
  const f = fogCanvas.getContext("2d")!;
  f.globalCompositeOperation = "source-over";
  f.fillStyle = color;
  f.fillRect(0, 0, WIDTH, HEIGHT);
  if (mask) f.drawImage(mask, cx - 250, cy - 250, 500, 500); // LIGHT_RADIUS = (500, 500)
  ctx.save();
  ctx.globalCompositeOperation = "multiply";
  ctx.drawImage(fogCanvas, 0, 0);
  ctx.restore();
}

function drawMiniMap(ctx: CanvasRenderingContext2D, sim: Sim, a: Assets, admin: boolean, everyone: boolean, human: Colour | null) {
  // game.py: map image scaled to 3*(5792/15) x 3*(3168/15), blitted at (25, 30); dots at 3*pos/15
  const w = 3 * (sim.map.pixelWidth / 15);
  const h = 3 * (sim.map.pixelHeight / 15);
  const img = admin ? a.adminMiniMap : a.miniMap;
  ctx.drawImage(img, 25, 30, w, h);
  const dots = everyone ? sim.aliveColours() : human ? [human] : [];
  for (const c of dots) {
    if (sim.hidden.has(c) && c !== human) continue;
    const e = sim.ent(c);
    ctx.fillStyle = c.toLowerCase();
    ctx.fillRect(25 + Math.trunc((3 * e.x) / 15), 30 + Math.trunc((3 * e.y) / 15), 15, 15);
  }
}

function bar(ctx: CanvasRenderingContext2D, x: number, y: number, frac: number, color: string, label: string, labelColor: string) {
  panel(ctx, x, y, 350, 32, 0.6);
  ctx.fillStyle = color;
  ctx.fillRect(x, y, 350 * Math.max(0, Math.min(1, frac)), 32);
  text(ctx, label, x + 175, y + 7, 14, labelColor, "center");
}

function drawFreeplayHud(ctx: CanvasRenderingContext2D, sim: Sim, a: Assets, view: RenderView) {
  const human = view.human;
  if (!human) return;
  const imp = sim.role(human) === "IMPOSTER";
  const tasks = view.tasks;

  // top bar: tasks done (crew) / kills (imposter)
  if (imp) {
    const kills = sim.allColours.filter((c) => !sim.ent(c).alive && c !== human).length;
    const targets = sim.allColours.length - 1;
    bar(ctx, (WIDTH - 350) / 2, 10, kills / targets, "rgb(255,0,0)", "K I L L   A L L   C R E W", WHITE);
  } else {
    const goal = Math.max(1, sim.taskGoal);
    const done = Math.min(goal, sim.tasksDone);
    const col = done >= 5 ? "rgb(0,255,0)" : done < 2 ? "rgb(255,0,0)" : "rgb(135,206,235)";
    bar(ctx, (WIDTH - 350) / 2, 10, done / goal, col, `Crew tasks: ${done} / ${goal}`, done / goal >= 0.625 ? "#000" : WHITE);
  }

  // crew task list (draw_missions_box)
  if (!imp && sim.ent(human).alive) {
    const h = 24 * TASKS.length + 34;
    panel(ctx, 10, 150, 330, h, 0.5);
    text(ctx, "TASKS", 20, 156, 14, "rgb(255,200,50)");
    TASKS.forEach((t, i) => {
      const done = tasks?.done.has(t.id);
      let title = t.title;
      if (t.id === "fuel" && !done) title += tasks?.hasGasCan ? " (have gas can)" : " (fetch gas can first)";
      text(ctx, (done ? "✓ " : "• ") + title, 20, 178 + i * 24, 14, done ? "rgb(100,255,100)" : WHITE);
    });
  }

  // Ability icons are dimmed on cooldown with seconds beneath them.
  const img = (k: string) => a.images[k];
  const icon = (k: string, x: number, y: number, secs: number) => {
    const i = img(secs > 0 ? k.replace(".png", "_dim.png") : k);
    if (i) ctx.drawImage(i, x, y);
    if (secs > 0) text(ctx, String(secs), x + 30, y + 80, 22, "rgb(255,255,0)", "center");
  };
  icon("UI/emergency_icon.png", WIDTH - 540, HEIGHT - 109, Math.ceil(sim.meetingCooldown / 60));
  if (imp) {
    icon("UI/kill_icon.png", WIDTH - 400, HEIGHT - 110, Math.ceil(sim.killCooldown / 60));
    icon("UI/sabotage_icon.png", WIDTH - 280, HEIGHT - 110, Math.ceil(sim.sabotageCd / 60));
    icon("UI/light_bulb_icon.png", WIDTH - 160, HEIGHT - 117, sim.night ? 1 : Math.ceil(sim.sabotageCd / 60));
    text(ctx, "ENTER", WIDTH - 370, HEIGHT - 24, 12, "rgb(200,200,200)", "center");
    text(ctx, "SHIFT", WIDTH - 250, HEIGHT - 24, 12, "rgb(200,200,200)", "center");
    text(ctx, "CTRL", WIDTH - 130, HEIGHT - 24, 12, "rgb(200,200,200)", "center");
  }

  // sabotage warnings
  if (sim.reactorCritical) {
    const secs = Math.ceil(sim.reactorTimer / 60);
    text(ctx, `REACTOR MELTDOWN  ${secs}s`, WIDTH / 2, 56, 30, "rgb(255,60,60)", "center");
    text(ctx, "Crew: stand at the reactor panel and press SHIFT", WIDTH / 2, 94, 16, WHITE, "center");
    void REACTOR_TICKS;
  } else if (sim.night) {
    text(ctx, "LIGHTS OUT — fix them at the breaker (CTRL)", WIDTH / 2, 56, 22, "rgb(255,220,120)", "center");
  }
  void SABOTAGE_COOLDOWN;

  // context prompt
  if (sim.phase === "playing" && sim.ent(human).alive && !tasks?.open) {
    let prompt = sim.humanPrompt(human).label;
    const e = sim.ent(human);
    if (!prompt && !imp) {
      const t = TASKS.find((t) => !tasks?.done.has(t.id) && Math.hypot(e.x - t.pos[0], e.y - t.pos[1]) <= t.radius);
      if (t) prompt = `SPACE: ${t.title}`;
      else if (!tasks?.hasGasCan && !tasks?.done.has("fuel") && Math.hypot(e.x - GAS_CAN_POS[0], e.y - GAS_CAN_POS[1]) <= GAS_CAN_RADIUS) prompt = "SPACE: pick up gas can";
    }
    if (!prompt && (sim.night || sim.reactorCritical)) prompt = sim.reactorCritical ? "SHIFT at the reactor panel" : "CTRL at the breaker";
    if (prompt) {
      panel(ctx, WIDTH / 2 - 230, HEIGHT - 70, 460, 34, 0.65);
      text(ctx, prompt, WIDTH / 2, HEIGHT - 63, 18, "rgb(255,220,120)", "center");
    }
  }
  if (tasks?.hasGasCan && !tasks.open && a.images["Tasks/Fuel Engines/gas_can.png"]) {
    ctx.drawImage(a.images["Tasks/Fuel Engines/gas_can.png"], WIDTH - 640, HEIGHT - 110);
  }
}
