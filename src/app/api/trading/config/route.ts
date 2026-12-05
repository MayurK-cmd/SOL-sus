import { NextResponse } from "next/server";
import { tradingConfig } from "~/server/trading";

export const dynamic = "force-dynamic";
export const GET = () => NextResponse.json(tradingConfig());
