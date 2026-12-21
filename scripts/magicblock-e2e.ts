// Devnet end-to-end check of the MagicBlock features the live markets use:
//   session keys : a wallet authorises a session key once; the key bets and claims for it
//   delegation   : the match's GameState is delegated to an Ephemeral Rollup (Magic Router lookup)
//   VRF          : after betting closes, MagicBlock VRF draws the match seed on the rollup
//   Magic Action : commit + undelegate the game and settle the live market in one base-layer step
// Spends devnet SOL from SOLANA_KEYPAIR_PATH (default ~/.config/solana/id.json), which becomes the
// market authority / game resolver. Run: npx tsx scripts/magicblock-e2e.ts
import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { Connection, Keypair, PublicKey, SystemProgram, Transaction, type TransactionInstruction } from "@solana/web3.js";
import { PROGRAM_ID, ixDisc } from "../src/chain/program";
import {
  DLP, VRF_EPHEMERAL_QUEUE, actionEscrowPda, commitAndSettleIx, createGameIx, createSessionIx, decodeGame,
  delegateGameIx, delegationEndpoint, finishGameIx, gamePda, liveBetIx, liveClaimIx, liveMarketPda, matchBytes,
  matchGameHash, recordTickIx, requestMatchSeedIx, revokeSessionIx, sessionTokenPda, startGameIx,
} from "../src/chain/magicblock";
import { LiveMarkets } from "../server/live-markets";

const BASE_RPC = process.env.SOLANA_RPC_URL ?? "https://api.devnet.solana.com";
const KEY = process.env.SOLANA_KEYPAIR_PATH ?? join(homedir(), ".config", "solana", "id.json");
const resolver = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(KEY, "utf8"))));
const base = new Connection(BASE_RPC, "confirmed");
let checks = 0;
const log = (m: string) => console.log(m);
function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(`FAILED: ${msg}`);
  checks++;
  log(`PASS  ${msg}`);
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function waitFor<T>(what: string, fn: () => Promise<T | null | undefined | false>, ms = 60_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn().catch(() => null);
    if (v) return v as T;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleep(1500);
  }
}
async function send(conn: Connection, signers: Keypair[], ...ixs: (TransactionInstruction | Promise<TransactionInstruction>)[]) {
  const tx = new Transaction().add(...(await Promise.all(ixs)));
  const { blockhash, lastValidBlockHeight } = await conn.getLatestBlockhash("confirmed");
  tx.recentBlockhash = blockhash;
  tx.feePayer = signers[0].publicKey;
  tx.sign(...signers);
  const sig = await conn.sendRawTransaction(tx.serialize());
  const c = await conn.confirmTransaction({ signature: sig, blockhash, lastValidBlockHeight }, "confirmed");
  if (c.value.err) throw new Error(`tx ${sig} failed: ${JSON.stringify(c.value.err)}`);
  return sig;
}
async function rejects(fn: () => Promise<unknown>) {
  try { await fn(); return false; } catch { return true; }
}
const SOL = 1_000_000_000n;
const explorer = (sig: string, rpc?: string) =>
  `https://explorer.solana.com/tx/${sig}?cluster=${rpc ? `custom&customUrl=${encodeURIComponent(rpc)}` : "devnet"}`;

async function main() {
  log(`program ${PROGRAM_ID.toBase58()} · resolver ${resolver.publicKey.toBase58()}`);
  const matchId = randomUUID();
  const gameId = BigInt(Math.floor(Date.now() / 1000));
  const colours = ["Red", "Blue", "Lime", "Pink", "Cyan"];

  // ---- live market (base layer) -------------------------------------------------------------------
  const markets = new LiveMarkets(BASE_RPC, KEY, PROGRAM_ID.toBase58());
  const now = Math.floor(Date.now() / 1000);
  const market = await markets.create(matchId, now + 45, now + 3600);
  assert(market.status === 0, `live market ${liveMarketPda(matchId, resolver.publicKey).toBase58().slice(0, 8)}… open until ${market.closesAt}`);

  // ---- game on the rollup -----------------------------------------------------------------------
  await send(base, [resolver],
    createGameIx(resolver.publicKey, gameId, matchGameHash(matchId), colours),
    startGameIx(resolver.publicKey, gameId),
    delegateGameIx(resolver.publicKey, gameId));
  assert((await base.getAccountInfo(gamePda(gameId)))?.owner.equals(DLP), `game ${gameId} created, started and delegated in one transaction`);
  const erUrl = await waitFor("Magic Router endpoint", () => delegationEndpoint(gamePda(gameId)));
  const er = new Connection(erUrl, "confirmed");
  assert(true, `Magic Router routes the game to ${erUrl}`);
  await waitFor("game on the rollup", async () => (await er.getAccountInfo(gamePda(gameId)))?.owner.equals(PROGRAM_ID));

  // ---- session key: one wallet approval, then bets without the wallet ------------------------------
  const wallet = Keypair.generate();
  const sessionKey = Keypair.generate();
  await send(base, [resolver], SystemProgram.transfer({ fromPubkey: resolver.publicKey, toPubkey: wallet.publicKey, lamports: Number(SOL / 20n) }));
  await send(base, [wallet, sessionKey], createSessionIx(sessionKey.publicKey, wallet.publicKey, now + 3600, SOL / 50n));
  assert((await base.getBalance(sessionKey.publicKey)) >= Number(SOL / 50n), "wallet created a session key topped up with 0.02 SOL (its stake budget)");
  const walletBefore = await base.getBalance(wallet.publicKey);
  const betSig = await send(base, [sessionKey], liveBetIx(matchId, resolver.publicKey, wallet.publicKey, true, SOL / 200n, sessionKey.publicKey));
  assert((await base.getBalance(wallet.publicKey)) === walletBefore, `session key bet 0.005 SOL on CREW for the wallet without a wallet signature (${betSig.slice(0, 16)}…)`);
  await send(base, [wallet], liveBetIx(matchId, resolver.publicKey, wallet.publicKey, false, SOL / 500n));
  const stranger = Keypair.generate();
  assert(await rejects(() => send(base, [sessionKey], liveBetIx(matchId, resolver.publicKey, stranger.publicKey, true, 1000n, sessionKey.publicKey))),
    "the session key cannot bet for another wallet (InvalidSession)");

  // ---- betting closes; VRF draws the match seed on the rollup ------------------------------------
  await waitFor("betting window to close", async () => {
    const t = await base.getBlockTime(await base.getSlot("confirmed"));
    return t !== null && t >= market.closesAt + 2;
  }, 120_000);
  assert(await rejects(() => send(base, [wallet], liveBetIx(matchId, resolver.publicKey, wallet.publicKey, true, 1000n))), "bets after the cutoff are rejected (MarketClosed)");
  const vrfSig = await send(er, [resolver], requestMatchSeedIx(resolver.publicKey, gameId, randomBytes(32), VRF_EPHEMERAL_QUEUE));
  log(`VRF request on the rollup ${explorer(vrfSig, erUrl)}`);
  const seeded = await waitFor("VRF callback", async () => {
    const g = decodeGame((await er.getAccountInfo(gamePda(gameId)))!.data);
    return g.seedReady ? g : null;
  }, 90_000);
  assert(seeded.seedReady && seeded.seed.some((b) => b !== 0), `MagicBlock VRF seed on the rollup: ${Buffer.from(seeded.seed).toString("hex").slice(0, 16)}…`);
  assert(await rejects(() => send(er, [resolver], requestMatchSeedIx(resolver.publicKey, gameId, randomBytes(32)))), "a second seed request is rejected (SeedAlreadyDrawn)");

  // ---- play: ticks on the rollup, then finish -----------------------------------------------------
  await send(er, [resolver], recordTickIx(resolver.publicKey, gameId, "kill", "Red", '{"victim":"Blue"}'));
  await send(er, [resolver], finishGameIx(resolver.publicKey, gameId, "Red", "CREW"));
  const fin = decodeGame((await er.getAccountInfo(gamePda(gameId)))!.data);
  assert(fin.status === "Finished" && fin.ticks === 1n, "tick and finish recorded on the rollup (gasless)");

  // a direct call to the action handler (no delegation-program escrow signature) must fail
  const escrow = actionEscrowPda(resolver.publicKey);
  const direct = new Transaction().add({
    programId: PROGRAM_ID,
    keys: [
      { pubkey: liveMarketPda(matchId, resolver.publicKey), isSigner: false, isWritable: true },
      { pubkey: gamePda(gameId), isSigner: false, isWritable: false },
      { pubkey: PROGRAM_ID, isSigner: false, isWritable: false },
      { pubkey: resolver.publicKey, isSigner: false, isWritable: false },
      { pubkey: escrow, isSigner: false, isWritable: false },
    ],
    data: Buffer.concat([Buffer.from(await ixDisc("settle_live_market_action")), matchBytes(matchId)]),
  });
  assert(await rejects(async () => { direct.feePayer = resolver.publicKey; direct.recentBlockhash = (await base.getLatestBlockhash()).blockhash; direct.sign(resolver); await base.sendRawTransaction(direct.serialize()); }),
    "settle_live_market_action cannot be called directly (escrow signer missing)");

  // ---- Magic Action: commit the game and settle the market in one base-layer step ------------------
  const commitSig = await send(er, [resolver], commitAndSettleIx(resolver.publicKey, gameId, matchId));
  log(`commit + settle scheduled on the rollup ${explorer(commitSig, erUrl)}`);
  await waitFor("game back on the base layer", async () => (await base.getAccountInfo(gamePda(gameId)))?.owner.equals(PROGRAM_ID), 120_000);
  assert(decodeGame((await base.getAccountInfo(gamePda(gameId)))!.data).status === "Finished", "GameState committed back to Solana, Finished");
  const settled = await waitFor("market settled by the Magic Action", async () => {
    const m = await markets.read(matchId);
    return m && m.status !== 0 ? m : null;
  }, 60_000);
  assert(settled.status === 1, "Magic Action resolved the live market YES (CREW) from the committed game");
  const [last] = await base.getSignaturesForAddress(liveMarketPda(matchId, resolver.publicKey), { limit: 1 });
  log(`settlement transaction ${explorer(last.signature)}`);

  // ---- claim with the session key: the payout goes to the wallet ------------------------------------
  const before = await base.getBalance(wallet.publicKey);
  await send(base, [sessionKey], liveClaimIx(matchId, resolver.publicKey, wallet.publicKey, sessionKey.publicKey));
  const gained = BigInt(await base.getBalance(wallet.publicKey)) - BigInt(before);
  assert(gained === SOL / 200n + SOL / 500n, `session key claimed; the wallet received the whole pool (${gained} lamports)`);
  await send(base, [wallet], revokeSessionIx(sessionKey.publicKey, wallet.publicKey));
  assert((await base.getAccountInfo(sessionTokenPda(sessionKey.publicKey, wallet.publicKey))) === null, "wallet revoked the session (token closed)");
  log(`MAGICBLOCK E2E PASSED: ${checks} checks · match ${matchId} · game ${gameId}`);
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
