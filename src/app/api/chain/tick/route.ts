import { NextRequest, NextResponse } from "next/server";
import { chainEnabled, tickOnChain } from "~/server/chain";
import { requireApiKey } from "~/server/auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  if (!chainEnabled()) return NextResponse.json({ error: "on-chain writer disabled (set CHAIN_WRITER=1)" }, { status: 503 });
  const denied = requireApiKey(req, "CHAIN_API_KEY");
  if (denied) return denied;
  try {
    const b = await req.json();
    return NextResponse.json({ sig: await tickOnChain(Number(b.gameId), String(b.type ?? ""), String(b.agent ?? ""), b.data) });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 });
  }
}
