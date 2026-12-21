// Print a proposed cast for review. Only --apply <local.json> updates the game.
import { readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { z } from "zod";

const text = (limit: number) => z.string().max(limit).regex(/^[^\p{Cc}]+$/u).trim().min(1);
const score = z.number().min(0).max(1);
const options = z.array(text(240)).min(6).refine(lines => new Set(lines).size >= 6, "Expected six distinct lines");

// Each object schema creates a new record with only these fields. Share the
// trait and situation keys with the prompt to keep both in sync.
const traits = z.object({
  aggression: score, taskFocus: score, suspicion: score, sociability: score,
  bravery: score, deceptionSkill: score, talkativeness: score, stubbornness: score,
});
const situations = z.object({
  reportBody: options, accuse: options, defend: options, agree: options, doubt: options,
  claimAlibi: options, skipVote: options, afterEjectionRight: options, afterEjectionWrong: options, idleBanter: options,
});
const profile = z.object({
  id: z.string().regex(/^[a-z]+$/),
  name: text(64),
  description: text(512),
  traits,
  voice: z.array(text(120)).min(3).max(5),
  lines: situations,
});

export function parseCast(content: unknown, ids: readonly string[]) {
  if (typeof content !== "string" || content.length > 1_000_000) throw new Error("Invalid generation response");
  const items: unknown = JSON.parse(content.trim().replace(/^```(?:json)?|```$/g, ""));
  const cast = z.array(profile).length(ids.length).safeParse(items);
  if (!cast.success) {
    const issue = cast.error.issues[0];
    throw new Error(`Invalid cast at ${issue.path.join(".") || "root"}: ${issue.message}`);
  }
  const byId = new Map(cast.data.map(item => [item.id, item]));
  return ids.map(id => {
    const item = byId.get(id);
    if (!item) throw new Error(`Missing personality for ${id}`);
    return item;
  });
}

async function proposeCast(ids: readonly string[]) {
  const key = process.env.LLM_API_KEY || process.env.OPENAI_API_KEY;
  if (!key || !process.env.LLM_MODEL) throw new Error("Set LLM_MODEL and LLM_API_KEY before generating personalities.");
  const prompt = [
    `Use exactly these IDs: ${ids.join(", ")}. Return a JSON array of 20 role-independent social deduction game personalities.`,
    "Give each a unique id, name (64 characters max), description (512 max), and voice with 3 to 5 style instructions (120 max each).",
    `Include a traits object with 0..1 values for ${Object.keys(traits.shape).join(", ")}.`,
    `Include a lines object with at least 6 distinct lines (240 characters max each) for each of ${Object.keys(situations.shape).join(", ")}.`,
    "Keep each string on a single line. Lines may use {player}, {room}, {task}. Never reveal a role.",
  ].join(" ");
  const response = await fetch(`${(process.env.LLM_BASE_URL ?? "https://api.openai.com/v1").replace(/\/$/, "")}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
    body: JSON.stringify({ model: process.env.LLM_MODEL, messages: [{ role: "user", content: prompt }], max_tokens: 16000 }),
  });
  if (!response.ok) throw new Error(`Generation failed: ${response.status}`);
  const result = await response.json();
  const cast = parseCast(result?.choices?.[0]?.message?.content, ids);
  process.stdout.write(JSON.stringify(cast, null, 2) + "\n");
}

async function main() {
  const dir = join(process.cwd(), "src", "data", "agent_personalities");
  const files = (await readdir(dir, { withFileTypes: true }))
    .filter(file => file.isFile() && /^[a-z]+\.json$/.test(file.name))
    .map(file => file.name).sort();
  if (files.length !== 20) throw new Error("Expected an existing pool of 20 personality files");
  const ids = files.map(name => name.slice(0, -5));
  const args = process.argv.slice(2);
  if (!args.length) return proposeCast(ids);
  if (args.length !== 2 || args[0] !== "--apply" || !args[1]) {
    throw new Error("Usage: tsx scripts/generate-personalities.ts [--apply reviewed.json]");
  }

  // The offline import validates every profile again before the first write.
  // Only existing local filenames determine the destinations.
  const cast = parseCast(await readFile(args[1], "utf8"), ids);
  for (const [index, file] of files.entries()) {
    await writeFile(join(dir, file), JSON.stringify(cast[index], null, 2) + "\n");
  }
  console.log("Wrote the existing 20 personalities.");
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  void main().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
