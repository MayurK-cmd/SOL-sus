// MagicBlock Magic Router client, shared by the server writer and the betting page (both the
// router and the rollup endpoints send CORS headers, so the browser talks to them directly).
//
// The router speaks JSON-RPC (https://docs.magicblock.gg, "Magic Router"):
//   getRoutes                -> [{ identity, fqdn, baseFee, blockTimeMs, countryCode }]
//   getDelegationStatus [a]  -> { isDelegated, fqdn?, delegationRecord?: { authority, owner, ... } }
// Sending a transaction to the router also works (it forwards by writable accounts), but this app
// sends to the rollup endpoint of the game's pinned validator directly, which keeps confirmation
// and blockhash handling on one RPC.
import { Connection, PublicKey } from "@solana/web3.js";

export const ROUTER_URL =
  process.env.NEXT_PUBLIC_MAGICBLOCK_ROUTER_URL ?? process.env.MAGICBLOCK_ROUTER_URL ?? "https://devnet-router.magicblock.app";

/** Devnet validators as of Dec 2026, used if the router cannot be reached. */
export const KNOWN_VALIDATORS: Record<string, string> = {
  MAS1Dt9qreoRMQ14YQuhg8UTZMMzDdKhmkZMECCzk57: "https://devnet-as.magicblock.app",
  MEUGGrYPxKk17hCr7wpT6s8dtNokZj5U2L57vjYMS8e: "https://devnet-eu.magicblock.app",
  MUS3hc9TCw4cGC12vHNoYcCGzJG1txjgQLZWVoeNHNd: "https://devnet-us.magicblock.app",
};

/** Validator games are pinned to: MAGICBLOCK_VALIDATOR, default devnet-as (Singapore). */
export const DEFAULT_VALIDATOR = new PublicKey(
  process.env.NEXT_PUBLIC_MAGICBLOCK_VALIDATOR ?? process.env.MAGICBLOCK_VALIDATOR ?? "MAS1Dt9qreoRMQ14YQuhg8UTZMMzDdKhmkZMECCzk57",
);

export interface Route { identity: string; fqdn: string; baseFee: number; blockTimeMs: number; countryCode: string }
export interface DelegationStatus {
  isDelegated: boolean;
  fqdn?: string;
  delegationRecord?: { authority: string; owner: string; delegationSlot: number; lamports: number };
}

const trim = (u: string) => u.replace(/\/+$/, "");

export async function routerRpc<T>(method: string, params: unknown[] = [], timeoutMs = 8000): Promise<T> {
  const r = await fetch(ROUTER_URL, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!r.ok) throw new Error(`router ${method}: HTTP ${r.status}`);
  const j = (await r.json()) as { result?: T; error?: { message: string } };
  if (j.error) throw new Error(`router ${method}: ${j.error.message}`);
  return j.result as T;
}

let routesCache: { at: number; routes: Route[] } | null = null;
export async function getRoutes(): Promise<Route[]> {
  if (routesCache && Date.now() - routesCache.at < 60_000) return routesCache.routes;
  const routes = await routerRpc<Route[]>("getRoutes");
  routesCache = { at: Date.now(), routes };
  return routes;
}

/** Rollup RPC URL of a validator identity (router first, then the built-in table). */
export async function validatorUrl(identity: PublicKey | string): Promise<string> {
  const id = typeof identity === "string" ? identity : identity.toBase58();
  const override = process.env.MAGICBLOCK_ER_URL;
  if (override) return trim(override);
  try {
    const hit = (await getRoutes()).find((r) => r.identity === id);
    if (hit) return trim(hit.fqdn);
  } catch {
    /* fall through to the table */
  }
  const known = KNOWN_VALIDATORS[id];
  if (!known) throw new Error(`unknown MagicBlock validator ${id}`);
  return known;
}

export async function delegationStatus(account: PublicKey | string): Promise<DelegationStatus> {
  return routerRpc<DelegationStatus>("getDelegationStatus", [typeof account === "string" ? account : account.toBase58()]);
}

/** Rollup endpoint holding a delegated account, or null when it is on the base layer. */
export async function rollupFor(account: PublicKey | string): Promise<string | null> {
  const s = await delegationStatus(account);
  if (!s.isDelegated) return null;
  if (s.fqdn) return trim(s.fqdn);
  if (s.delegationRecord?.authority) return validatorUrl(s.delegationRecord.authority);
  return null;
}

/** Connection to the layer that owns `account` right now (rollup if delegated, else `base`). */
export async function connectionFor(account: PublicKey, base: Connection): Promise<{ conn: Connection; delegated: boolean; url: string }> {
  const er = await rollupFor(account).catch(() => null);
  return er ? { conn: new Connection(er, "confirmed"), delegated: true, url: er } : { conn: base, delegated: false, url: base.rpcEndpoint };
}
