// Copies the subset of ../../assets the web game needs into public/assets.
import { cpSync, existsSync, mkdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const src = join(here, "..", "..", "..", "assets");
const dst = join(here, "..", "public", "assets");

if (!existsSync(src)) {
  console.error(`assets folder not found at ${src}`);
  process.exit(1);
}
rmSync(dst, { recursive: true, force: true });
mkdirSync(dst, { recursive: true });

const copy = (rel) => {
  const from = join(src, rel);
  if (!existsSync(from)) {
    console.warn(`  missing: ${rel}`);
    return;
  }
  mkdirSync(dirname(join(dst, rel)), { recursive: true });
  cpSync(from, join(dst, rel), { recursive: true });
};

[
  "Images/Player",
  "Maps/map2.png",
  "Maps/mini_map.PNG",
  "Images/Alerts/eject.png",
  "Images/Menu/title.png",
  "fonts/Rubik-ExtraBold.ttf",
  "Sounds/Ambience/AMB_Main.wav",
  "Sounds/General/roundstart.wav",
  "Sounds/General/alarm_emergencymeeting.wav",
  "Sounds/General/report_Bodyfound.wav",
  "Sounds/General/victory_crew.wav",
  "Sounds/General/victory_impostor.wav",
  "Sounds/Kill/imposter_kill.wav",
  "Sounds/UI/select.wav",
  "Sounds/UI/selected2.wav",
].forEach(copy);
console.log("assets synced -> public/assets");
