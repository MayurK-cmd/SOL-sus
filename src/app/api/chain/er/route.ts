import { NextRequest, NextResponse } from "next/server";
import { betTarget, erEndpoint } from "~/server/chain";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Which layer owns a market right now. Bets and claims have to be sent to the rollup that holds a
 * delegated account, and the browser cannot ask the MagicBlock router itself (cross-origin), so the
 * page asks here.
 */
export async function GET(req: NextRequest) {
  const account = req.nextUrl.searchParams.get("account");
  if (!account) return NextResponse.json({ error: "account required" }, { status: 400 });
  if (req.nextUrl.searchParams.get("route") === "1") return NextResponse.json({ account, ...(await betTarget(account)) });
  return NextResponse.json({ account, erUrl: await erEndpoint(account) });
}
