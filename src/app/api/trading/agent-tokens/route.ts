import { NextResponse } from "next/server";
import { tradingState } from "~/server/trading";

export const dynamic = "force-dynamic";
export const GET = () => NextResponse.json(tradingState.agentTokens ?? {});
