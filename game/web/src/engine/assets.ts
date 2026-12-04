// Browser-side asset loading (sprites, map, audio). Mirrors the image loading in settings.py.
import { COLOURS, Colour } from "./constants";
import { MapData, frameCount } from "./sim";

export interface Assets {
  map: HTMLImageElement;
  mapData: MapData;
  walk: Record<Colour, Record<"up" | "down" | "left" | "right", HTMLImageElement[]>>;
  dead: Record<Colour, HTMLImageElement>;
}

const BASE = "/assets";

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(`failed to load ${src}`));
    img.src = src;
  });
}

export async function loadAssets(onProgress?: (done: number, total: number) => void): Promise<Assets> {
  const mapData: MapData = await (await fetch("/data/map.json")).json();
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
          track(loadImage(`${BASE}/Images/Player/${c}/${lc}_${d}_walk/step${i}.png`)).then((img) => {
            walk[c][d][i - 1] = img;
          }),
        );
      }
    }
    jobs.push(
      track(loadImage(`${BASE}/Images/Player/Dead/Dead${lc}.png`)).then((img) => {
        dead[c] = img;
      }),
    );
  }
  await Promise.all(jobs);
  onProgress?.(total, total);
  return { map, mapData, walk, dead };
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
  select: "Sounds/UI/select.wav",
  selected: "Sounds/UI/selected2.wav",
} as const;
export type SoundName = keyof typeof SOUNDS;

export class Audio_ {
  private els = new Map<SoundName, HTMLAudioElement>();
  muted = false;

  constructor() {
    for (const [k, v] of Object.entries(SOUNDS)) {
      const a = new Audio(`${BASE}/${v}`);
      a.preload = "auto";
      this.els.set(k as SoundName, a);
    }
    const m = this.els.get("music")!;
    m.loop = true;
    m.volume = 0.35;
  }
  play(n: SoundName) {
    if (this.muted) return;
    const a = this.els.get(n);
    if (!a) return;
    a.currentTime = 0;
    a.play().catch(() => {});
  }
  stop(n: SoundName) {
    const a = this.els.get(n);
    if (a) {
      a.pause();
      a.currentTime = 0;
    }
  }
  setMuted(m: boolean) {
    this.muted = m;
    if (m) this.els.forEach((a) => a.pause());
    else this.els.get("music")?.play().catch(() => {});
  }
  stopAll() {
    this.els.forEach((a) => {
      a.pause();
      a.currentTime = 0;
    });
  }
}
