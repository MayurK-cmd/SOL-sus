import { NextRequest, NextResponse } from "next/server";
import { tradingState } from "~/server/trading";
import { requireApiKey } from "~/server/auth";

export const dynamic = "force-dynamic";

/** Called by the game backend with `x-api-key: $TRADING_API_KEY`. Refused when the key is unset. */
export async function POST(req: NextRequest) {
  const denied = requireApiKey(req, "TRADING_API_KEY");
  if (denied) return denied;
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "invalid json" }, { status: 400 });
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) return NextResponse.json({ error: "object expected" }, { status: 400 });
  const b = body as Record<string, unknown>;

  // Copy only known fields with the right types; never merge arbitrary keys into shared state.
  if (typeof b.gameId === "number" && Number.isSafeInteger(b.gameId) && b.gameId >= 0) tradingState.gameId = b.gameId;
  if (typeof b.status === "string" && b.status.length <= 32) tradingState.status = b.status;
  if (typeof b.timeRemaining === "number" && Number.isFinite(b.timeRemaining) && b.timeRemaining >= 0) tradingState.timeRemaining = b.timeRemaining;
  if (typeof b.prizePool === "string" && /^\d{1,30}$/.test(b.prizePool)) tradingState.prizePool = b.prizePool;
  if (b.agentTokens && typeof b.agentTokens === "object" && !Array.isArray(b.agentTokens)) {
    const tokens: Record<string, string> = {};
    for (const [k, v] of Object.entries(b.agentTokens as Record<string, unknown>).slice(0, 32)) {
      if (k.length <= 32 && typeof v === "string" && v.length <= 64) tokens[k] = v;
    }
    tradingState.agentTokens = tokens;
  }
  return NextResponse.json({ success: true });
}
