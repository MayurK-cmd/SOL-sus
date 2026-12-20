// Port of the task minigames from game/game.py (windows, button rects and trigger spots are
// taken from the Python source: Button(...) definitions, display_* helpers and the
// "Task trigger" blocks in draw()).
import { HEIGHT, WIDTH } from "./constants";
import type { Assets, SoundName } from "./assets";

export type TaskId = "stabilize" | "garbage" | "wifi" | "wires" | "divert" | "align" | "fuel" | "asteroids";

export interface TaskDef {
  id: TaskId;
  title: string;
  pos: [number, number];
  radius: number;
}

// settings.py radii + game.py trigger coordinates
export const TASKS: TaskDef[] = [
  { id: "stabilize", title: "Stabilize The Ship's Navigation", pos: [5610, 1290], radius: 140 },
  { id: "garbage", title: "Empty The Garbage", pos: [3940, 321], radius: 70 },
  { id: "wifi", title: "Reboot The Wifi", pos: [3700, 1554], radius: 50 },
  { id: "wires", title: "Fix The Electricity Wires", pos: [3166, 1846], radius: 50 },
  { id: "divert", title: "Divert Power To Reactor", pos: [1031, 1216], radius: 50 },
  { id: "align", title: "Align Engine Output", pos: [1117, 837], radius: 50 },
  { id: "fuel", title: "Fuel Lower Engine", pos: [1226, 2300], radius: 50 },
  { id: "asteroids", title: "Clear the Asteroids (30)", pos: [4513, 450], radius: 250 },
];
export const GAS_CAN_POS: [number, number] = [3056, 2443];
export const GAS_CAN_RADIUS = 50;
export const SECURITY_MONITOR = { pos: [1756, 1062] as [number, number], radius: 170 };
export const ADMIN_MAP = { pos: [3820, 1806] as [number, number], radius: 85 };
export const LIGHTS_FIX: { pos: [number, number]; radius: number } = { pos: [2472, 1721], radius: 50 };
export const REACTOR_FIX: { pos: [number, number]; radius: number } = { pos: [889, 999], radius: 50 };
export const NO_OF_MISSIONS = TASKS.length;

type Rect = [number, number, number, number]; // x, y, w, h
const hit = (r: Rect, x: number, y: number) => x >= r[0] && x <= r[0] + r[2] && y >= r[1] && y <= r[1] + r[3];

const W3 = WIDTH / 3;
const CLOSE: Rect = [WIDTH / 1.5 + 80, 40, 65, 65];
const T = "Tasks/";

export type Overlay = TaskId | "security" | "admin" | "nogas";

export interface TaskHooks {
  sfx(n: SoundName): void;
  stop(n: SoundName): void;
  complete(id: TaskId): void;
}

export class TaskUI {
  active: Overlay | null = null;
  done = new Set<TaskId>();
  hasGasCan = false;

  // per-minigame state (reset on open)
  private s = {
    stabilizeDone: false,
    garbageDone: false,
    wifiDone: false,
    wires: new Set<string>(),
    divertDone: false,
    alignStep: 0,
    fuelLevel: 310,
  };
  private ast = this.freshAsteroids();
  private keys = new Set<string>();

  constructor(private hooks: TaskHooks) {}

  get open() {
    return this.active !== null;
  }

  private freshAsteroids() {
    return {
      shipX: 370, shipY: 550, dx: 0,
      imgIdx: [0, 1, 2, 3, 0, 1, 2, 3, 0, 1].map((i) => i + 1),
      ax: Array.from({ length: 10 }, () => 50 + Math.random() * 1150),
      ay: Array.from({ length: 10 }, () => -200 + Math.random() * 100),
      bx: 0, by: 550, firing: false,
      left: 30, killed: 0,
    };
  }

  /** Opens the window for a task trigger. Returns false if it can't open (already done / no gas can). */
  openTask(id: TaskId): boolean {
    if (this.done.has(id)) return false;
    if (id === "fuel" && !this.hasGasCan) {
      this.active = "nogas";
      this.hooks.sfx("selected");
      return true;
    }
    this.active = id;
    this.hooks.sfx("selected");
    if (id === "align") this.s.alignStep = 0;
    if (id === "wires") this.s.wires = new Set();
    if (id === "fuel") this.s.fuelLevel = 310;
    if (id === "asteroids") {
      this.ast = this.freshAsteroids();
      this.hooks.sfx("space");
    }
    return true;
  }
  /** Restore acknowledged progress after reconnect or a rejected completion. */
  restore(done: TaskId[], hasGasCan: boolean) {
    if (this.open) this.close();
    this.keys.clear();
    this.done = new Set(done);
    this.hasGasCan = hasGasCan;
    this.s.stabilizeDone = this.done.has("stabilize");
    this.s.garbageDone = this.done.has("garbage");
    this.s.wifiDone = this.done.has("wifi");
    this.s.divertDone = this.done.has("divert");
  }
  openOverlay(o: "security" | "admin") {
    this.active = o;
    this.hooks.sfx("selected");
  }
  close() {
    if (this.active === "asteroids") this.hooks.stop("space");
    this.active = null;
    this.keys.clear();
    this.hooks.sfx("back");
  }

  private finish(id: TaskId) {
    this.done.add(id);
    this.hooks.sfx("task_done");
    this.hooks.complete(id);
  }

  // ---- input --------------------------------------------------------------

  keyDown(code: string) {
    this.keys.add(code);
  }
  keyUp(code: string) {
    this.keys.delete(code);
  }

  click(x: number, y: number, a: Assets) {
    const o = this.active;
    if (!o) return;
    const s = this.s;
    const closeRect: Rect =
      o === "fuel" || o === "nogas" ? [WIDTH / 1.5 - 10, 70, 65, 65]
      : o === "security" || o === "admin" ? [WIDTH / 1.5 + 140, 30, 65, 65]
      : CLOSE;
    if (o !== "asteroids" && hit(closeRect, x, y)) return this.close();
    switch (o) {
      case "stabilize":
        if (!s.stabilizeDone && hit([WIDTH / 2 - 33, HEIGHT / 2 - 19, 40, 40], x, y)) {
          s.stabilizeDone = true;
          this.finish("stabilize");
        }
        break;
      case "garbage":
        if (!s.garbageDone && hit([WIDTH / 1.5 - 80, HEIGHT / 2 - 80, 64, 64], x, y)) {
          s.garbageDone = true;
          this.finish("garbage");
        }
        break;
      case "wifi":
        if (!s.wifiDone && hit([WIDTH / 2 + 61, 187, 63, 45], x, y)) {
          s.wifiDone = true;
          this.finish("wifi");
        }
        break;
      case "wires": {
        const ys: [string, number][] = [["red", 185], ["blue", 290], ["yellow", 400], ["pink", 505]];
        for (const [c, by] of ys) {
          if (!s.wires.has(c) && hit([WIDTH / 1.5 - 63, by, 91, 26], x, y)) {
            s.wires.add(c);
            this.hooks.sfx((["shock1", "shock2", "shock3", "shock4"] as const)[Math.floor(Math.random() * 4)]);
            if (s.wires.size === 4) this.finish("wires");
          }
        }
        break;
      }
      case "divert":
        if (!s.divertDone && hit([W3 - 7, 500, 423, 36], x, y)) {
          s.divertDone = true;
          this.finish("divert");
        }
        break;
      case "align":
        if (s.alignStep === 0 && hit([WIDTH / 2 + 156 - 8, 213 - 8, 25, 24], x, y)) s.alignStep = 1;
        else if (s.alignStep === 1 && hit([WIDTH / 2 + 144 - 8, 302 - 8, 25, 24], x, y)) {
          s.alignStep = 2;
          this.finish("align");
        }
        break;
      case "fuel":
        if (!this.done.has("fuel") && hit([WIDTH / 1.5 - 45, 467, 76, 77], x, y)) {
          s.fuelLevel -= 10;
          this.hooks.sfx("fill_gas");
          if (s.fuelLevel <= 0) {
            this.hasGasCan = false;
            this.finish("fuel");
          }
        }
        break;
      default:
    }
    void a;
  }

  // ---- asteroid minigame step (60 Hz) -------------------------------------

  step(a: Assets) {
    if (this.active !== "asteroids") return;
    const t = this.ast;
    const k = this.keys;
    t.dx = k.has("ArrowLeft") ? -10 : k.has("ArrowRight") ? 10 : 0;
    if (k.has("Space") && !t.firing) {
      t.firing = true;
      t.bx = t.shipX + 27;
      t.by = t.shipY - 20;
      this.hooks.sfx("laser");
    }
    t.shipX = Math.max(0, Math.min(1185, t.shipX + t.dx));
    for (let i = 0; i < 10; i++) {
      t.ay[i] += 1;
      if (t.ay[i] >= 640) {
        t.ax[i] = 50 + Math.random() * 1150;
        t.ay[i] = -200 + Math.random() * 50;
      }
      const img = a.images[`${T}Clear Asteroids/asteroid${t.imgIdx[i]}.png`];
      const laser = a.images[`${T}Clear Asteroids/laser.png`];
      if (t.firing) {
        const per = ((img?.naturalWidth ?? 100) + (laser?.naturalWidth ?? 10)) / 2;
        if (Math.hypot(t.ax[i] - t.bx + 50, t.ay[i] - t.by + 27) <= per) {
          t.firing = false;
          t.by = t.shipY;
          t.killed++;
          t.left--;
          t.ax[i] = 50 + Math.random() * 1150;
          t.ay[i] = -200 + Math.random() * 50;
          this.hooks.sfx("explosion");
        }
      }
    }
    if (t.firing) {
      t.by -= 30;
      if (t.by <= 0) {
        t.firing = false;
        t.by = t.shipY;
      }
    }
    if (t.killed >= 30) {
      this.finish("asteroids");
      this.hooks.stop("space");
      this.active = null;
      this.keys.clear();
    }
  }

  // ---- drawing --------------------------------------------------------------

  draw(ctx: CanvasRenderingContext2D, a: Assets, extra: { drawMiniMap(admin: boolean): void }) {
    const o = this.active;
    if (!o) return;
    const im = (k: string) => a.images[T + k];
    const blit = (img: HTMLImageElement | undefined, x: number, y: number, w?: number, h?: number) => {
      if (img) ctx.drawImage(img, x, y, w ?? img.naturalWidth, h ?? img.naturalHeight);
      else if (w && h) {
        // Keep missing controls visible and tappable even without their artwork.
        ctx.fillStyle = "#46718c";
        ctx.fillRect(x, y, w, h);
        ctx.strokeStyle = "#fff";
        ctx.strokeRect(x, y, w, h);
      }
    };
    const s = this.s;

    if (o === "security" || o === "admin") {
      ctx.fillStyle = "rgba(0,0,0,0.7)";
      ctx.fillRect(0, 0, WIDTH, HEIGHT);
      extra.drawMiniMap(o === "admin");
      blit(a.images["UI/close.PNG"], WIDTH / 1.5 + 140, 30, 65, 65);
      return;
    }
    if (o === "asteroids") {
      const t = this.ast;
      blit(im("Clear Asteroids/space3.png"), 0, 0, WIDTH, HEIGHT);
      for (let i = 0; i < 10; i++) {
        const rock = im(`Clear Asteroids/asteroid${t.imgIdx[i]}.png`);
        blit(rock, t.ax[i], t.ay[i], rock?.naturalWidth ?? 100, rock?.naturalHeight ?? 100);
      }
      if (t.firing) {
        const laser = im("Clear Asteroids/laser.png");
        blit(laser, t.bx + 15, t.by + 10, laser?.naturalWidth ?? 10, laser?.naturalHeight ?? 22);
      }
      const ship = t.dx < 0 ? "starship3.png" : t.dx > 0 ? "starship2.png" : "starship.png";
      blit(im(`Clear Asteroids/${ship}`), t.shipX, t.shipY, 96, 96);
      blit(im("Clear Asteroids/score_box.png"), WIDTH / 2.5, 10, 250, 60); // show_score(WIDTH / 2.5, 10)
      ctx.fillStyle = "#000";
      ctx.font = '20px "RubikXB", Arial';
      ctx.textAlign = "left";
      ctx.textBaseline = "top";
      ctx.fillText(`Asteroids Left: ${t.left}`, WIDTH / 2.5 + 30, 20);
      ctx.fillStyle = "rgba(255,255,255,.8)";
      ctx.font = '16px "RubikXB", Arial';
      ctx.fillText("←/→ move · SPACE fire · ESC quit", 10, HEIGHT - 28);
      return;
    }

    ctx.fillStyle = "rgba(0,0,0,0.7)";
    ctx.fillRect(0, 0, WIDTH, HEIGHT);
    const base = W3 - 45;
    const close = (x: number, y: number, k: string) => blit(im(k), x, y, 65, 65);

    switch (o) {
      case "stabilize":
        blit(im("Stabilize Steering/stabilizer_base.PNG"), W3 - 50, 70);
        blit(im("Stabilize Steering/target_center.png"), WIDTH / 2 - 18, HEIGHT / 2 - 4, 10, 10);
        if (!s.stabilizeDone) blit(im("Stabilize Steering/nav_stabilize_target.png"), WIDTH / 2, 60, 128, 128);
        close(...(CLOSE.slice(0, 2) as [number, number]), "Stabilize Steering/close.PNG");
        break;
      case "garbage":
        blit(im(s.garbageDone ? "Empty Garbage/garbage_base_empty.PNG" : "Empty Garbage/garbage_base_full.PNG"), W3 - 50, 70);
        blit(im(s.garbageDone ? "Empty Garbage/liver_down.PNG" : "Empty Garbage/liver_up.PNG"), WIDTH / 1.5 - 80, s.garbageDone ? HEIGHT / 2 - 50 : HEIGHT / 2 - 80, 64, 64);
        close(CLOSE[0], CLOSE[1], "Empty Garbage/close.PNG");
        break;
      case "wifi":
        blit(im("Reboot Wifi/panel_wifi_bg.png"), W3, -100);
        if (s.wifiDone) {
          blit(im("Reboot Wifi/wifi_on.png"), W3 + 56, 181);
          blit(im("Reboot Wifi/panel_wifi-lever.png"), WIDTH / 2 + 61, 520, 63, 45);
        } else blit(im("Reboot Wifi/panel_wifi-lever.png"), WIDTH / 2 + 61, 187, 63, 45);
        close(CLOSE[0], CLOSE[1], "Reboot Wifi/close.PNG");
        break;
      case "wires": {
        blit(im("Fix Wiring/electricity_wire_base1.png"), base, 70);
        const rows: [string, number, number, number][] = [["red", 185, 140, base], ["blue", 290, 242, base], ["yellow", 400, 348, base + 1], ["pink", 505, 452, base + 2]];
        for (const [c, by, wy, wx] of rows) {
          blit(im("Fix Wiring/electricity_wire_btn.png"), WIDTH / 1.5 - 63, by, 91, 26);
          if (s.wires.has(c)) blit(im(`Fix Wiring/${c}_wire.png`), wx, wy);
        }
        close(CLOSE[0], CLOSE[1], "Fix Wiring/close.PNG");
        break;
      }
      case "divert":
        if (s.divertDone) {
          blit(im("Divert Power/electricity_Divert_Base2.PNG"), W3 - 5, 108);
          blit(im("Divert Power/electricity_divert_btn.png"), W3 - 7, 380, 423, 36);
        } else {
          blit(im("Divert Power/electricity_Divert_Base.png"), base, 70);
          blit(im("Divert Power/electricity_divert_btn.png"), W3 - 7, 500, 423, 36);
        }
        close(CLOSE[0], CLOSE[1], "Divert Power/close.PNG");
        break;
      case "align": {
        const A = "Align Engine Output/";
        blit(im(A + "engineAlign_base.png"), base, 70);
        if (s.alignStep === 0) {
          blit(im(A + "engineAlign_base2.png"), W3 + 36, 127);
          blit(im(A + "engine_liver.png"), WIDTH / 2 + 130, 100);
        } else if (s.alignStep === 1) {
          blit(im(A + "engineAlign_base3.png"), W3 - 5, 210);
          blit(im(A + "engine_liver.png"), WIDTH / 2 + 100, 195);
        } else {
          blit(im(A + "engineAlign_base4.png"), W3 - 10, 228);
          blit(im(A + "engine_liver.png"), WIDTH / 2 + 100, 285);
        }
        close(CLOSE[0], CLOSE[1], A + "close.PNG");
        break;
      }
      case "fuel": {
        const F = "Fuel Engines/";
        ctx.fillStyle = "rgb(235,195,52)";
        ctx.fillRect(base, 70, 340, 495);
        ctx.fillStyle = "#000";
        ctx.fillRect(base, 167, 340, Math.max(1, s.fuelLevel));
        blit(im(F + "fuel_engines_base.png"), base, 70);
        blit(im(F + "engineFuel_Button.png"), WIDTH / 1.5 - 45, 467, 76, 77);
        close(WIDTH / 1.5 - 10, 70, F + "close.PNG");
        break;
      }
      case "nogas": {
        ctx.fillStyle = "#000";
        ctx.fillRect(base, 70, 340, 495);
        blit(im("Fuel Engines/fuel_engines_base.png"), base, 70);
        ctx.fillStyle = "rgba(0,0,0,.7)";
        ctx.fillRect(0, 0, WIDTH, HEIGHT);
        ctx.fillStyle = "#fff";
        ctx.font = '34px "RubikXB", Arial';
        ctx.textAlign = "left";
        ctx.textBaseline = "top";
        ctx.fillText(" Find a Gas Can Nearby", 450, HEIGHT / 2 - 30);
        close(WIDTH / 1.5 - 10, 70, "Fuel Engines/close.PNG");
        break;
      }
      default:
    }
  }
}
