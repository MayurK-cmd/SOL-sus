import { NextResponse } from "next/server";
import { matchHost } from "~/server/match";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Current server-run match: status, seed commitment (seed once over), chain game id, viewers. */
export async function GET() {
  const h = matchHost();
  h.ensureRunning();
  return NextResponse.json({ match: h.info, viewers: h.viewers, last: h.lastReplay?.info ?? null });
}
