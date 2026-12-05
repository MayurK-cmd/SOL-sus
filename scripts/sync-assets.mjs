// Copies the subset of assets the web game needs into public/assets.
import { cpSync, existsSync, mkdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const src = join(here, "..", "assets");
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
  "Images/Alerts",
  "Images/Tasks",
  "Images/Environment",
  "Images/UI",
  "Images/Meeting",
  "Maps/mini_map3.png",
  "Sounds/Electric Shock",
  "Sounds/Clear Asteroids",
  "Sounds/General",
  "Sounds/Kill",
  "Sounds/UI",
  "Sounds/Footsteps",
  "Images/Menu/title.png",
  "fonts/Rubik-ExtraBold.ttf",
  "Sounds/Ambience/AMB_Main.wav",
].forEach(copy);
// LLM-agent personality prompts (used by /api/agent)
mkdirSync(join(here, "..", "data"), { recursive: true });
cpSync(join(here, "..", "docs", "agent_personalities"), join(here, "..", "data", "agent_personalities"), { recursive: true });
console.log("assets synced -> public/assets");
