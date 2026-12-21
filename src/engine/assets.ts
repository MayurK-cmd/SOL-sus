// Browser-side asset loading (sprites, map, audio). Mirrors the image loading in settings.py.
import { COLOURS, Colour } from "./constants";
import { MapData, frameCount } from "./sim";

/** Images outside the player sprites, keyed by path relative to /assets/Images (see UI_IMAGES). */
export const UI_IMAGES = [
  "Environment/light_350_med.png", "Environment/light_350_med_reactor.png",
  "Items/ventilation.png",
  "UI/kill_icon.png", "UI/kill_icon_dim.png", "UI/emergency_icon.png", "UI/emergency_icon_dim.png",
  "UI/sabotage_icon.png", "UI/sabotage_icon_dim.png", "UI/light_bulb_icon.png", "UI/light_bulb_icon_dim.png",
  "UI/map_button.png", "UI/close.PNG",
  "Player/invisble3.png",
] as const;

export interface Assets {
  images: Record<string, HTMLImageElement>;
  /** mini maps (loaded from /assets/Maps) */
  miniMap: HTMLImageElement;
  adminMiniMap: HTMLImageElement;
  map: HTMLImageElement;
  mapData: MapData;
  walk: Record<Colour, Record<"up" | "down" | "left" | "right", HTMLImageElement[]>>;
  dead: Record<Colour, HTMLImageElement>;
}

const BASE = "/assets";

async function retry<T>(load: () => Promise<T>): Promise<T> {
  try {
    return await load();
  } catch {
    await new Promise(resolve => setTimeout(resolve, 300));
    return load();
  }
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return retry(() => new Promise<HTMLImageElement>((resolve, reject) => {
    const img = new Image();
    const timeout = setTimeout(() => reject(new Error("Image download timed out")), 15000);
    img.onload = () => { clearTimeout(timeout); resolve(img); };
    img.onerror = () => { clearTimeout(timeout); reject(new Error("Image download failed")); };
    img.src = src;
  }));
}

export async function loadAssets(onProgress?: (done: number, total: number) => void): Promise<Assets> {
  const mapData: MapData = await retry(async () => {
    const response = await fetch("/data/map.json", { signal: AbortSignal.timeout(15000) });
    if (!response.ok) throw new Error("Map download failed");
    return response.json();
  });
  const jobs: Promise<void>[] = [];
  let done = 0;
  let total = 1;
  const track = <T,>(p: Promise<T>) => {
    total++;
    return p.then((v) => {
      onProgress?.(++done, total);
      return v;
    });
  };

  const map = await track(loadImage(`${BASE}/Maps/map2.png`));
  const miniMap = await track(loadImage(`${BASE}/Maps/mini_map.PNG`).catch(() => map));
  const adminMiniMap = await track(loadImage(`${BASE}/Maps/mini_map3.png`).catch(() => miniMap));
  const images: Record<string, HTMLImageElement> = {};
  for (const k of UI_IMAGES) {
    jobs.push(track(loadImage(`${BASE}/Images/${k}`).catch(() => null)).then((img) => {
      if (img) images[k] = img;
    }));
  }
  const walk = {} as Assets["walk"];
  const dead = {} as Assets["dead"];

  for (const c of COLOURS) {
    const lc = c.toLowerCase();
    walk[c] = { up: [], down: [], left: [], right: [] };
    for (const d of ["up", "down", "left", "right"] as const) {
      const n = frameCount(c, d);
      walk[c][d] = new Array(n);
      for (let i = 1; i <= n; i++) {
        jobs.push(
          track(loadImage(`${BASE}/Images/Player/${c}/${lc}_${d}_walk/step${i}.png`).catch(() => null)).then((img) => {
            if (img) walk[c][d][i - 1] = img;
          }),
        );
      }
    }
    jobs.push(
      track(loadImage(`${BASE}/Images/Player/Dead/Dead${lc}.png`).catch(() => null)).then((img) => {
        if (img) dead[c] = img;
      }),
    );
  }
  await Promise.all(jobs);
  // Reuse a frame of the same colour if part of an animation failed to load.
  for (const c of COLOURS) {
    const directions = Object.values(walk[c]);
    const fallback = directions.flat().find(Boolean);
    if (!fallback) throw new Error("Player images unavailable");
    for (const frames of directions) {
      const still = frames.find(Boolean) ?? fallback;
      for (let i = 0; i < frames.length; i++) frames[i] ??= still;
    }
    dead[c] ??= fallback;
  }
  onProgress?.(total, total);
  return { map, miniMap, adminMiniMap, images, mapData, walk, dead };
}

// ---- audio --------------------------------------------------------------

const SOUNDS = {
  music: "Sounds/Ambience/AMB_Main.wav",
  start: "Sounds/General/roundstart.wav",
  alarm: "Sounds/General/alarm_emergencymeeting.wav",
  body: "Sounds/General/report_Bodyfound.wav",
  victory_crew: "Sounds/General/victory_crew.wav",
  victory_imposter: "Sounds/General/victory_impostor.wav",
  kill: "Sounds/Kill/imposter_kill.wav",
  kill_cooldown: "Sounds/Kill/imposter_kill_cooldown.wav",
  select: "Sounds/UI/select.wav",
  selected: "Sounds/UI/selected2.wav",
  back: "Sounds/UI/back2.wav",
  pause: "Sounds/UI/pause.wav",
  task_done: "Sounds/General/task_complete.wav",
  vent: "Sounds/General/vent.wav",
  swap: "Sounds/General/swap.wav",
  crisis: "Sounds/General/crises.wav",
  pick_gas: "Sounds/General/pick_up_gas_can.wav",
  fill_gas: "Sounds/General/gas_can_fill.wav",
  shock1: "Sounds/Electric Shock/AMB_Electricshock1.wav",
  shock2: "Sounds/Electric Shock/AMB_Electricshock2.wav",
  shock3: "Sounds/Electric Shock/AMB_Electricshock3.wav",
  shock4: "Sounds/Electric Shock/AMB_Electricshock4.wav",
  laser: "Sounds/Clear Asteroids/fire3.mp3",
  explosion: "Sounds/Clear Asteroids/explosion2.mp3",
  space: "Sounds/Clear Asteroids/AMB_Space.wav",
  step: "Sounds/Footsteps/Footstep01.wav",
} as const;
export type SoundName = keyof typeof SOUNDS;
const LOOPING: SoundName[] = ["music", "crisis", "space"];

export class Audio_ {
  private els = new Map<SoundName, HTMLAudioElement>();
  private loops = new Set<SoundName>();
  muted = false;

  constructor() {
    for (const [k, v] of Object.entries(SOUNDS)) {
      const a = new Audio(`${BASE}/${v}`);
      a.preload = "auto";
      if (LOOPING.includes(k as SoundName)) a.loop = true;
      this.els.set(k as SoundName, a);
    }
    this.els.get("music")!.volume = 0.35;
    this.els.get("space")!.volume = 0.5;
  }
  play(n: SoundName) {
    if (LOOPING.includes(n)) this.loops.add(n);
    if (this.muted) return;
    const a = this.els.get(n);
    if (!a) return;
    a.currentTime = 0;
    a.play().catch(() => {});
  }
  stop(n: SoundName) {
    this.loops.delete(n);
    const a = this.els.get(n);
    if (a) {
      a.pause();
      a.currentTime = 0;
    }
  }
  setMuted(m: boolean) {
    this.muted = m;
    if (m) this.els.forEach((a) => a.pause());
    else this.loops.forEach(n => this.els.get(n)?.play().catch(() => {}));
  }
  stopAll() {
    this.loops.clear();
    this.els.forEach((a) => {
      a.pause();
      a.currentTime = 0;
    });
  }
}
