// End-to-end run of the MagicBlock rollup path on devnet, through the server's own chain writer
// (src/server/chain.ts) plus a bettor doing what the /bet page does:
//
//   start  : game + markets created and delegated to the pinned MagicBlock validator
//   bettor : open_ticket + delegate_ticket (one base-layer tx), then place_bet ON THE ROLLUP,
//            once signed by the wallet and once by a MagicBlock session key
//   lock   : lock_game on the rollup, MagicBlock VRF picks the Imposter (ephemeral queue)
//   ticks  : record_game_tick on the rollup
//   end    : finish + resolve on the rollup, settle_accounts (the ticket, found from history),
//            commit_and_undelegate_game, wait for the base layer
//   claim  : claim_ticket on the base layer; checks the exact payout
//
// Spends devnet SOL from SOLANA_KEYPAIR_PATH (default ~/.config/solana/id.json), which must be the
// Config admin (scripts/init-config.ts). Run: CHAIN_WRITER=1 npx tsx scripts/rollup-e2e.ts
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { Connection, Keypair, PublicKey, SystemProgram, Transaction, TransactionInstruction } from "@solana/web3.js";
import {
  DLP, PROGRAM_ID, RPC_URL, decodeGameState, decodeMarket, decodeTicket, gamePda, ixClaimTicket, ixCreateSession, ixDelegateTicket,
  ixOpenTicket, ixPlaceBet, marketPda, ticketPda,
} from "../src/chain/ix";
import { delegationStatus } from "../src/chain/magicblock";
import { endOnChain, lockOnChain, startOnChain, tickOnChain } from "../src/server/chain";

const SOL = 1_000_000_000n;
const base = new Connection(process.env.SOLANA_RPC_URL ?? RPC_URL, "confirmed");
const admin = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(
  process.env.SOLANA_KEYPAIR_PATH ?? `${homedir()}/.config/solana/id.json`, "utf8"))));
const t0 = Date.now();
const log = (m: string) => console.log(`[${((Date.now() - t0) / 1000).toFixed(1).padStart(6)}s] ${m}`);
let checks = 0;
function assert(c: unknown, m: string): asserts c {
  if (!c) throw new Error(`assert: ${m}`);
  checks++;
  log(`ok  ${m}`);
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function send(conn: Connection, signers: Keypair[], ...ixs: TransactionInstruction[]) {
  const tx = new Transaction().add(...ixs);
  tx.feePayer = signers[0].publicKey;
  const { blockhash, lastValidBlockHeight } = await conn.getLatestBlockhash();
  tx.recentBlockhash = blockhash;
  tx.sign(...signers);
  const sig = await conn.sendRawTransaction(tx.serialize(), { skipPreflight: false });
  const r = await conn.confirmTransaction({ signature: sig, blockhash, lastValidBlockHeight }, "confirmed");
  if (r.value.err) throw new Error(`tx ${sig} failed: ${JSON.stringify(r.value.err)}`);
  return sig;
}
async function waitFor<T>(what: string, fn: () => Promise<T | null | undefined | false>, timeoutMs = 60_000): Promise<T> {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const v = await fn().catch(() => null);
    if (v) return v as T;
    await sleep(1000);
  }
  throw new Error(`timed out waiting for ${what}`);
}

async function main() {
  if (process.env.CHAIN_WRITER !== "1") throw new Error("set CHAIN_WRITER=1 (spends devnet SOL)");
  log(`program ${PROGRAM_ID.toBase58()} · admin ${admin.publicKey.toBase58()} · base ${base.rpcEndpoint}`);
  const colours = ["Red", "Blue", "Lime", "Pink"];

  // ---- start: create + delegate --------------------------------------------------------------
  const start = await startOnChain(colours, createHash("sha256").update(`rollup-e2e:${t0}`).digest("hex"));
  start.log.forEach((l) => log(`writer: ${l}`));
  const gid = start.gameId;
  assert(start.delegated, `game ${gid} delegated to ${start.validator} at ${start.erUrl}`);
  const er = new Connection(start.erUrl, "confirmed");
  const ds = await delegationStatus(gamePda(gid));
  assert(ds.isDelegated, `Magic Router getDelegationStatus(game) = delegated${ds.fqdn ? ` (${ds.fqdn})` : ""}`);
  assert((await base.getAccountInfo(gamePda(gid)))?.owner.equals(DLP), "base-layer GameState owned by the delegation program");
  const crew = start.markets.CREW_WINS;

  // ---- bettor: ticket on the base layer, delegated to the same rollup ------------------------
  const bettor = Keypair.generate();
  await send(base, [admin], SystemProgram.transfer({ fromPubkey: admin.publicKey, toPubkey: bettor.publicKey, lamports: Number(SOL / 5n) }));
  const deposit = SOL / 20n; // 0.05
  await send(base, [bettor], ixOpenTicket(bettor.publicKey, gid, deposit), ixDelegateTicket(bettor.publicKey, gid));
  assert((await base.getAccountInfo(ticketPda(gid, bettor.publicKey)))?.owner.equals(DLP), "ticket funded and delegated in one transaction");
  await waitFor("ticket on the rollup", async () => (await er.getAccountInfo(ticketPda(gid, bettor.publicKey)))?.owner.equals(PROGRAM_ID));

  // ---- bets on the rollup ---------------------------------------------------------------------
  const balBefore = await base.getBalance(bettor.publicKey);
  const s1 = await send(er, [bettor], ixPlaceBet(gid, crew, true, SOL / 100n, bettor.publicKey));
  log(`rollup bet (wallet) ${s1.slice(0, 20)}…`);
  assert((await base.getBalance(bettor.publicKey)) === balBefore, "the rollup bet cost the bettor no base-layer lamports");
  const sessionKey = Keypair.generate();
  await send(base, [bettor, sessionKey], ixCreateSession(sessionKey.publicKey, bettor.publicKey, Math.floor(Date.now() / 1000) + 3600, SOL / 200n));
  const s2 = await send(er, [sessionKey], ixPlaceBet(gid, crew, false, SOL / 50n, bettor.publicKey, sessionKey.publicKey));
  log(`rollup bet (session key) ${s2.slice(0, 20)}…`);
  {
    const t = decodeTicket((await er.getAccountInfo(ticketPda(gid, bettor.publicKey)))!.data);
    const m = decodeMarket((await er.getAccountInfo(marketPda(gid, crew)))!.data);
    assert(t.balance === deposit - SOL / 100n - SOL / 50n, `ticket balance on the rollup ${t.balance}`);
    assert(m.yesPool === SOL / 100n && m.noPool === SOL / 50n, "market pools updated on the rollup");
  }

  // ---- lock + VRF on the rollup ------------------------------------------------------------------
  const imposter = await lockOnChain(gid);
  assert(colours.includes(imposter), `MagicBlock VRF picked the Imposter on the rollup: ${imposter}`);
  let rejected = false;
  try { await send(er, [bettor], ixPlaceBet(gid, crew, true, 1n, bettor.publicKey)); } catch { rejected = true; }
  assert(rejected, "bet after lock rejected on the rollup (BettingClosed)");

  // ---- ticks -------------------------------------------------------------------------------------
  await tickOnChain(gid, "kill", imposter, { victim: colours.find((c) => c !== imposter) });
  await tickOnChain(gid, "meeting", colours[0], { reason: "body" });
  const gs = decodeGameState((await er.getAccountInfo(gamePda(gid)))!.data);
  assert(gs.tickCount >= 2, `ticks recorded on the rollup (${gs.tickCount})`);

  // ---- end: finish/resolve on the rollup, settle the ticket, commit everything back ------------
  const alive = colours.filter((c) => c !== colours.find((x) => x !== imposter));
  const end = await endOnChain(gid, "CREW", imposter, alive, "ab".repeat(32));
  log(`writer: resolved ${end.resolved}, settled ${end.settled}, agents ${end.agentsUpdated}; ${end.prizeNote}`);
  assert(end.settled >= 1, "settle_accounts committed the bettor's ticket (found from the game's history)");
  const g = await base.getAccountInfo(gamePda(gid));
  assert(g?.owner.equals(PROGRAM_ID) && decodeGameState(g.data).status === "Finished", "GameState back on Solana, Finished");
  await waitFor("ticket back on the base layer", async () => (await base.getAccountInfo(ticketPda(gid, bettor.publicKey)))?.owner.equals(PROGRAM_ID), 90_000);
  await waitFor("market back on the base layer", async () => (await base.getAccountInfo(marketPda(gid, crew)))?.owner.equals(PROGRAM_ID), 90_000);
  const m = decodeMarket((await base.getAccountInfo(marketPda(gid, crew)))!.data);
  assert(m.resolved && m.outcome, "CREW_WINS resolved YES on the base layer");

  // ---- claim on the base layer ---------------------------------------------------------------------
  const t = decodeTicket((await base.getAccountInfo(ticketPda(gid, bettor.publicKey)))!.data);
  const ticketLamports = BigInt(await base.getBalance(ticketPda(gid, bettor.publicKey)));
  const before = BigInt(await base.getBalance(bettor.publicKey));
  await send(base, [bettor], ixClaimTicket(gid, bettor.publicKey, t.positions.map((p) => p.marketIndex)));
  const gained = BigInt(await base.getBalance(bettor.publicKey)) - before;
  // won YES 0.01 of a 0.03 pool with 0.01 on YES -> 0.03, plus the unbet 0.02; rent comes back too; minus one fee
  const won = (SOL / 100n) * (SOL / 100n + SOL / 50n) / (SOL / 100n);
  const rent = ticketLamports - t.balance;
  assert(gained === won + t.balance + rent - 5000n, `claim paid ${gained} lamports (pool share ${won} + unbet ${t.balance} + rent ${rent} - fee)`);
  assert((await base.getAccountInfo(ticketPda(gid, bettor.publicKey))) === null, "ticket closed");
  log(`ROLLUP E2E PASSED: ${checks} checks, game ${gid}`);
}

main().catch((e) => {
  console.error("rollup e2e failed:", e);
  process.exit(1);
});
