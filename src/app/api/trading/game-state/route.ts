import { NextRequest, NextResponse } from "next/server";
import { tradingState } from "~/server/trading";

export const dynamic = "force-dynamic";

/** Called by the game backend. If TRADING_API_KEY is set, requests must send it as `x-api-key`. */
export async function POST(req: NextRequest) {
  const key = process.env.TRADING_API_KEY;
  if (key && req.headers.get("x-api-key") !== key) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "invalid json" }, { status: 400 });
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) return NextResponse.json({ error: "object expected" }, { status: 400 });
  Object.assign(tradingState, body);
  return NextResponse.json({ success: true });
}
