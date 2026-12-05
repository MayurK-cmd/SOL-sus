import { NextResponse } from "next/server";
import { tradingState } from "~/server/trading";

export const dynamic = "force-dynamic";
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const gameId = Number(id);
  if (!Number.isInteger(gameId) || gameId < 0) return NextResponse.json({ error: "bad game id" }, { status: 404 });
  return NextResponse.json({
    gameId,
    totalDeposited: tradingState.prizePool ?? "0",
    prizePoolAmount: tradingState.prizePool ?? "0",
    platformFee: "0",
    distributed: false,
  });
}
