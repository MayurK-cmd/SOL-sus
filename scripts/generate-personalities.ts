// Offline tool: generate the complete cast in one OpenAI-compatible request.
// Run with an appropriately configured LLM_BASE_URL, LLM_MODEL and LLM_API_KEY.
import { mkdir, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
const key = process.env.LLM_API_KEY || process.env.OPENAI_API_KEY;
if (!key || !process.env.LLM_MODEL) throw new Error("Set LLM_MODEL and LLM_API_KEY before generating personalities.");
const traits = ["aggression","taskFocus","suspicion","sociability","bravery","deceptionSkill","talkativeness","stubbornness"];
const situations = ["reportBody","accuse","defend","agree","doubt","claimAlibi","skipVote","afterEjectionRight","afterEjectionWrong","idleBanter"];
const dir = join(process.cwd(), "src", "data", "agent_personalities");
const ids = (await readdir(dir)).filter(name=>name.endsWith(".json")).map(name=>name.slice(0,-5)).sort();
if (ids.length !== 20) throw new Error("Expected an existing pool of 20 personality files");
const prompt = `Use exactly these IDs: ${ids.join(", ")}. Return JSON array of exactly 20 role-independent social deduction game personalities. Each has id (unique lowercase letters), name, description, traits with 0..1 values for ${traits.join(", ")}, voice with 3 to 5 short style instructions, and lines object with 6 or more short distinct lines for each of ${situations.join(", ")}. Lines may use {player}, {room}, {task}. Never reveal a role.`;
const response = await fetch(`${(process.env.LLM_BASE_URL ?? "https://api.openai.com/v1").replace(/\/$/, "")}/chat/completions`, { method:"POST", headers:{"content-type":"application/json",authorization:`Bearer ${key}`}, body:JSON.stringify({ model:process.env.LLM_MODEL, messages:[{role:"user",content:prompt}], max_tokens:16000 }) });
if (!response.ok) throw new Error(`Generation failed: ${response.status}`);
const result = await response.json();
const items = JSON.parse(result.choices[0].message.content.replace(/^```(?:json)?\s*|\s*```$/g,""));
if (!Array.isArray(items) || items.length !== 20 || JSON.stringify(items.map((x: {id:string}) => x.id).sort()) !== JSON.stringify(ids)) throw new Error("Expected 20 unique personalities");
for (const x of items) if (!/^[a-z]+$/.test(x.id) || typeof x.name !== "string" || typeof x.description !== "string" || !Array.isArray(x.voice) || x.voice.length < 3 || x.voice.length > 5 || !traits.every(t => typeof x.traits?.[t] === "number" && x.traits[t] >= 0 && x.traits[t] <= 1) || !situations.every(t => Array.isArray(x.lines?.[t]) && x.lines[t].length >= 6 && x.lines[t].every((line: unknown) => typeof line === "string"))) throw new Error(`Invalid personality: ${x.id}`);
await mkdir(dir,{recursive:true});
for (const x of items) await writeFile(join(dir,`${x.id}.json`),JSON.stringify(x,null,2)+"\n");
console.log("Wrote the existing 20 personalities.");
