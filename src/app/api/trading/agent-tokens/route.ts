import { NextResponse } from "next/server";
import { fetchAgentTokens } from "~/server/trading";

export const dynamic = "force-dynamic";

/** On-chain agent tokens (AgentTokenState PDAs). Amounts are lamport/token-unit strings. */
export async function GET() {
  try {
    const tokens = await fetchAgentTokens();
    return NextResponse.json({ tokens, count: tokens.length });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e), tokens: [], count: 0 }, { status: 502 });
  }
}
