import { NextResponse } from "next/server";
import { fetchPrizePool, tradingState } from "~/server/trading";

export const dynamic = "force-dynamic";

/** Game-backend pushed state plus the on-chain prize pool for that game. */
export async function GET() {
  let prizePool: Awaited<ReturnType<typeof fetchPrizePool>> | null = null;
  try { prizePool = await fetchPrizePool(tradingState.gameId); } catch { /* RPC unavailable */ }
  return NextResponse.json({ ...tradingState, prizePoolSolana: prizePool });
}
