// Canvas port of the _draw* methods of autonomous_game.py.
import { COLOUR_RGB, Colour, HEIGHT, MEETING_DIALOGUE_TICKS, MEETING_VOTE_TICKS, SPRITE_H, SPRITE_W, WIDTH } from "./constants";
import { Assets } from "./assets";
import { Entity, Sim } from "./sim";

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
    return hits;
  }

  // Camera (tilemap.Camera.update): centre target, clamp to the map
  const t = sim.ent(view.cameraTarget);
  const cx = Math.max(-(sim.map.pixelWidth - WIDTH), Math.min(0, -Math.trunc(t.x) + WIDTH / 2));
  const cy = Math.max(-(sim.map.pixelHeight - HEIGHT), Math.min(0, -Math.trunc(t.y) + HEIGHT / 2));

  // draw only the visible slice of the 5792x3168 map
  ctx.drawImage(a.map, -cx, -cy, WIDTH, HEIGHT, 0, 0, WIDTH, HEIGHT);

  const draw = (e: Entity) => {
    const img = spriteFor(a, e);
    const w = e.alive ? SPRITE_W : img.naturalWidth;
    const h = e.alive ? SPRITE_H : img.naturalHeight;
    ctx.drawImage(img, Math.round(e.x + cx), Math.round(e.y + cy), w, h);
  };
  const ents = sim.allColours.map((c) => sim.ent(c));
  ents.filter((e) => !e.alive).forEach(draw);
  ents.filter((e) => e.alive).forEach(draw);

  for (const e of ents) {
    if (!e.alive) continue;
    text(ctx, e.colour, Math.round(e.x + cx + SPRITE_W / 2), Math.round(e.y + cy) - 20, 16, COLOUR_RGB[e.colour], "center");
  }

  drawHud(ctx, sim, view);

  if (sim.phase === "meeting") drawMeeting(ctx, sim, view, hits);
  if (sim.phase === "eject") drawEject(ctx, sim);
  if (sim.phase === "over") drawGameOver(ctx, sim, view);
  return hits;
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
  text(ctx, view.human ? "YOU ARE " + view.human.toUpperCase() : "AUTONOMOUS AGENT MODE", 20, 15, 22, "rgb(255,200,50)");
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
    const cd = sim.killCooldown > 0 ? `Kill CD: ${Math.ceil(sim.killCooldown / 60)}s` : view.human ? "Kill ready — SPACE near crew" : "Kill ready";
    text(ctx, cd, 20, 93, 16, sim.killCooldown > 0 ? "rgb(255,100,100)" : "rgb(255,220,120)");
  }
  text(ctx, view.human ? "WASD/arrows move · SPACE kill" : "TAB camera · 1-9 pick agent", 20, 110, 16, "rgb(150,150,150)");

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
  const log = sim.eventLog.filter((e) => e.kind !== "speak" && e.kind !== "vote").slice(-6);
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
    for (const m of sim.dialogueMessages.slice(-8)) {
      text(ctx, `[${m.colour}]:`, 60, y, 22, COLOUR_RGB[m.colour]);
      const msg = m.text.length < 45 ? m.text : m.text.slice(0, 42) + "...";
      text(ctx, msg, 180, y + 4, 16, "rgb(220,220,220)");
      y += 32;
    }
    const waiting = sim.aliveColours().filter((c) => !sim.spoken.has(c));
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
  text(ctx, "SPACE = new match", WIDTH / 2, HEIGHT / 3 + 160, 16, "rgb(150,150,150)", "center");
}

