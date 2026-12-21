import { NextResponse } from "next/server";
import { COLOURS, type Colour } from "../../../engine/constants";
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
  const provider = (process.env.LLM_PROVIDER ?? "openai").toLowerCase();
  const model = process.env.LLM_MODEL ?? (provider === "anthropic" ? "claude-haiku-4-5" : "gpt-4o-mini");
  const key = process.env.LLM_API_KEY || process.env.OPENAI_API_KEY;
  const prompt = `Rewrite each public line in the given voice, preserving the exact meaning, target and uncertainty. Do not add facts or reveal roles. Return a compact JSON object mapping speakers to very short lines. Include only as many speakers as fit in the response; omit the rest.\n${JSON.stringify(publicIntents)}`;
  try {
    let url: string, headers: Record<string,string> = {"content-type":"application/json"}, body: object;
    if (provider === "anthropic") {
      if (!process.env.ANTHROPIC_API_KEY) return NextResponse.json({error:"unconfigured"}, {status:503});
      url="https://api.anthropic.com/v1/messages"; headers={...headers,"x-api-key":process.env.ANTHROPIC_API_KEY,"anthropic-version":"2023-06-01"}; body={model,max_tokens:60,messages:[{role:"user",content:prompt}]};
    } else if (provider === "ollama") {
      url=process.env.OLLAMA_URL ?? "http://localhost:11434/api/generate"; body={model,prompt,stream:false,options:{num_predict:60}};
    } else {
      if (!key) return NextResponse.json({error:"unconfigured"}, {status:503});
      url=`${(process.env.LLM_BASE_URL ?? "https://api.openai.com/v1").replace(/\/$/, "")}/chat/completions`; headers.authorization=`Bearer ${key}`; body={model,max_tokens:60,messages:[{role:"user",content:prompt}]};
    }
    const response = await fetch(url,{method:"POST",headers,body:JSON.stringify(body),signal:AbortSignal.timeout(4000)});
    if (!response.ok) return NextResponse.json({error:"provider unavailable"}, {status:response.status === 429 ? 429 : 502});
    const data = await response.json();
    const text: string = provider === "anthropic" ? data.content?.[0]?.text : provider === "ollama" ? data.response : data.choices?.[0]?.message?.content;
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
