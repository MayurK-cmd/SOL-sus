import { NextRequest, NextResponse } from "next/server";
import { chainEnabled, endOnChain } from "~/server/chain";
import { requireApiKey } from "~/server/auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  if (!chainEnabled()) return NextResponse.json({ error: "on-chain writer disabled (set CHAIN_WRITER=1)" }, { status: 503 });
  const denied = requireApiKey(req, "CHAIN_API_KEY");
  if (denied) return denied;
  try {
    const b = await req.json();
    if (b.winner !== "CREW" && b.winner !== "IMPOSTER") return NextResponse.json({ error: "winner required" }, { status: 400 });
    const replayHash = String(b.replayHash ?? "");
    if (!/^[0-9a-f]{64}$/i.test(replayHash)) return NextResponse.json({ error: "replayHash: 64-char sha256 hex required" }, { status: 400 });
    return NextResponse.json(await endOnChain(
      Number(b.gameId),
      b.winner,
      String(b.imposter ?? ""),
      Array.isArray(b.alive) ? b.alive.map(String) : [],
      replayHash,
    ));
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 });
  }
}
