import { NextResponse } from "next/server";
import { matchHost } from "~/server/match";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Replay of the last finished server-run match: the revealed seed, its commitment and the event log
 * the replay hash is computed from. Re-running `new Sim(map, { seed })` reproduces the match.
 */
export async function GET() {
  const r = matchHost().lastReplay;
  if (!r) return NextResponse.json({ error: "no finished match yet" }, { status: 404 });
  return NextResponse.json(r, { headers: { "content-disposition": `inline; filename="game_log_${r.info.replayHash?.slice(0, 8)}.json"` } });
}
