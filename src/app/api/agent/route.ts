import { NextResponse } from "next/server";
import { COLOURS, type Colour } from "../../../engine/constants";
import { callLlm, llmConfig, LlmError } from "../../../server/llm-provider";
export const runtime = "nodejs";

type Intent = { speaker: string; act: string; target?: string; reason?: string; claimedRoom?: string; line: string; voice: string[] };
const allowedSpeakers = new Set<string>(COLOURS);
const allowedActs = new Set(["reportBody","accuse","defend","agree","doubt","claimAlibi","skipVote","afterEjectionRight","afterEjectionWrong","idleBanter"]);
export async function POST(req: Request) {
  const mode = process.env.LLM_MODE ?? "off";
  if (mode !== "lite" && mode !== "full") return NextResponse.json({ error: "disabled" }, { status: 503 });
  let input: { kind?: string; intents?: Intent[] };
  try { input = await req.json(); } catch { return NextResponse.json({error:"invalid JSON"}, {status:400}); }
  if (input?.kind !== "rewrite" || !Array.isArray(input.intents) || input.intents.length < 1 || input.intents.length > COLOURS.length) return NextResponse.json({error:"invalid request"}, {status:400});
  const intents = input.intents;
  if (intents.some(i => !i || !allowedSpeakers.has(i.speaker) || !allowedActs.has(i.act) || typeof i.line !== "string" || i.line.length > 240 || !Array.isArray(i.voice) || i.voice.length > 5 || i.voice.some(v => typeof v !== "string" || v.length > 120))) return NextResponse.json({error:"invalid intent"}, {status:400});
  const requestedSpeakers = new Set(intents.map(i => i.speaker));
  // Reconstruct the allowlisted public fields; never forward arbitrary client fields.
  const publicIntents = intents.map(i => ({ speaker:i.speaker, act:i.act, target:typeof i.target === "string" ? i.target.slice(0,16) : undefined, reason:typeof i.reason === "string" ? i.reason.slice(0,120) : undefined, claimedRoom:typeof i.claimedRoom === "string" ? i.claimedRoom.slice(0,40) : undefined, line:i.line, voice:i.voice }));
  const prompt = `Rewrite each public line in the given voice, preserving the exact meaning, target and uncertainty. Do not add facts or reveal roles. Return a compact JSON object mapping speakers to very short lines. Include only as many speakers as fit in the response; omit the rest.\n${JSON.stringify(publicIntents)}`;
  if (!llmConfig().ready) return NextResponse.json({error:"unconfigured"}, {status:503});
  try {
    let text: string;
    try { text = await callLlm({ prompt, maxTokens: 60, timeoutMs: 4000 }); }
    catch (e) { return NextResponse.json({error:"provider unavailable"}, {status: e instanceof LlmError && e.status === 429 ? 429 : 502}); }
    const parsed = JSON.parse(text.replace(/^```(?:json)?\s*|\s*```$/g,""));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return NextResponse.json({error:"provider unavailable"}, {status:502});
    const lines: Partial<Record<Colour, string>> = {};
    // Only the game's fixed roster supplies output keys.
    for (const speaker of COLOURS) {
      if (!requestedSpeakers.has(speaker) || !Object.hasOwn(parsed, speaker)) continue;
      const line = parsed[speaker];
      if (typeof line === "string" && line.length <= 240) lines[speaker] = line;
    }
    return NextResponse.json({lines});
  } catch { return NextResponse.json({error:"provider unavailable"}, {status:502}); }
}
