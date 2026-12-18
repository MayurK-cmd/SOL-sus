import { timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";

/**
 * Shared-secret check for server write endpoints. Fails closed: if the key variable is unset,
 * requests are refused. Local development can opt out with ALLOW_UNAUTHENTICATED_WRITES=1, which is
 * ignored when NODE_ENV is "production".
 *
 * Returns a response to send back when the request is refused, or null when it may proceed.
 */
export function requireApiKey(req: Request, envName: "CHAIN_API_KEY" | "TRADING_API_KEY"): NextResponse | null {
  const key = process.env[envName];
  if (!key) {
    const devOpen = process.env.ALLOW_UNAUTHENTICATED_WRITES === "1" && process.env.NODE_ENV !== "production";
    if (devOpen) return null;
    return NextResponse.json({ error: `${envName} not configured; endpoint disabled` }, { status: 503 });
  }
  const got = Buffer.from(req.headers.get("x-api-key") ?? "");
  const want = Buffer.from(key);
  if (got.length !== want.length || !timingSafeEqual(got, want)) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  return null;
}
