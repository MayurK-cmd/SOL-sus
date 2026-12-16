import { NextResponse } from "next/server";
import { fetchPrizePool } from "~/server/trading";

export const dynamic = "force-dynamic";

/** On-chain prize pool for a game id. Amount fields are lamport strings. */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const gameId = Number(id);
  if (!Number.isInteger(gameId) || gameId < 0) return NextResponse.json({ error: "bad game id" }, { status: 404 });
  try {
    const pool = await fetchPrizePool(gameId);
    return NextResponse.json({
      gameId: pool.gameId,
      exists: pool.exists,
      pool: pool.pool,
      authority: pool.authority,
      platformWallet: pool.platformWallet,
      totalDeposited: pool.totalDeposited,
      prizePoolAmount: pool.prizePool,
      platformFee: pool.platformFee,
      distributed: pool.distributed,
    });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 502 });
  }
}
