// End-to-end on-chain test against the deployed program (devnet).
// Exercises: agent-token create/buy/sell + trading lock, prize pool
// create/deposit/distribute/claim/platform-fee, and market create/update/
// delete, betting tickets (open/bet/session-key bet/lock/VRF/finish/claim)
// and the cancel-and-refund path. Uses a fresh keypair funded with 1 SOL from a funded devnet
// wallet (the devnet RPC faucet is closed): set SOLANA_KEYPAIR_PATH (or
// E2E_FUNDER_KEYPAIR) to a keypair JSON with devnet SOL, e.g. the deploy
// wallet at ~/.config/solana/id.json (WSL path is auto-detected).
// Creating agent tokens, prize pools and server markets is admin-only, so
// when the funder is the Config admin the test runs as the funder itself
// and also checks that a non-admin key is rejected. Otherwise the
// admin-only steps fail with NotAdmin (run scripts/init-config.ts first).
// Run: npm run test:e2e
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { Connection, Keypair, PublicKey, SystemProgram, Transaction, TransactionInstruction } from "@solana/web3.js";
import {
  PROGRAM_ID, RPC_URL, agentMintPda, agentTokenPda, buyAgentTokensIx, claimPlatformFeeIx,
  claimPrizeRewardIx, createAgentTokenIx, createMarketIx, createPrizePoolIx, createTokenRewardIx, decodeAgentToken,
  decodeMarket, decodePrizePool, decodeTokenReward, deleteMarketIx, depositPrizeIx,
  distributePrizeRewardsIx, marketPda, prizeClaimPda, prizePoolPda, sellAgentTokensIx,
  setAgentTradingIx, tokenRewardPda, updateMarketIx, ataAddress, fetchConfigAdmin, USER_MARKET_START,
} from "../src/chain/program";
import {
  GAME_STATUS, NO_IMPOSTER, VRF_DEFAULT_QUEUE, decodeGameState, decodeTicket, gamePda, ixCancelGame, ixClaimTicket, ixCreateGame,
  ixCreateSession, ixFinishGame, ixLockGame, ixOpenTicket, ixPlaceBet, ixResolveMarket, ixRevokeSession, ticketPda,
} from "../src/chain/ix";
import { randomBytes } from "node:crypto";

const conn = new Connection(RPC_URL, "confirmed");
const devnet = new Connection("https://api.devnet.solana.com", "confirmed");
let passed = 0;
let failed = 0;

async function step(name: string, fn: () => Promise<void>) {
  try {
    await fn();
    console.log(`PASS  ${name}`);
    passed++;
  } catch (e) {
    console.log(`FAIL  ${name}: ${e instanceof Error ? e.message : String(e)}`);
    failed++;
  }
}

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(`assert: ${msg}`);
}

async function send(kp: Keypair, ix: TransactionInstruction, ...cosigners: Keypair[]): Promise<string> {
  const tx = new Transaction().add(ix);
  tx.feePayer = kp.publicKey;
  const { blockhash, lastValidBlockHeight } = await conn.getLatestBlockhash();
  tx.recentBlockhash = blockhash;
  tx.sign(kp, ...cosigners);
  const sig = await conn.sendRawTransaction(tx.serialize(), { skipPreflight: false });
  const res = await conn.confirmTransaction({ signature: sig, blockhash, lastValidBlockHeight }, "confirmed");
  if (res.value.err) throw new Error(`transaction ${sig} failed: ${JSON.stringify(res.value.err)}`);
  return sig;
}

async function expectFail(name: string, fn: () => Promise<unknown>) {
  try {
    await fn();
    throw new Error("expected failure but tx succeeded");
  } catch (e) {
    if (e instanceof Error && e.message === "expected failure but tx succeeded") throw e;
    console.log(`PASS  ${name} (rejected as expected)`);
    passed++;
  }
}

function loadFunder(): Keypair | null {
  const candidates = [
    process.env.E2E_FUNDER_KEYPAIR,
    process.env.SOLANA_KEYPAIR_PATH,
    join(homedir(), ".config", "solana", "id.json"),
    "\\\\wsl.localhost\\Ubuntu\\home\\mayur\\.config\\solana\\id.json",
    "\\\\wsl$\\Ubuntu\\home\\mayur\\.config\\solana\\id.json",
  ].filter(Boolean) as string[];
  for (const p of candidates) {
    try {
      if (existsSync(p)) return Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(p, "utf8"))));
    } catch { /* try next */ }
  }
  return null;
}

async function transfer(from: Keypair, to: PublicKey, lamports: number) {
  const tx = new Transaction().add(SystemProgram.transfer({ fromPubkey: from.publicKey, toPubkey: to, lamports }));
  tx.feePayer = from.publicKey;
  const { blockhash, lastValidBlockHeight } = await conn.getLatestBlockhash();
  tx.recentBlockhash = blockhash;
  tx.sign(from);
  const sig = await conn.sendRawTransaction(tx.serialize(), { skipPreflight: false });
  await conn.confirmTransaction({ signature: sig, blockhash, lastValidBlockHeight }, "confirmed");
}

async function main() {
  const funder = loadFunder();
  const configAdmin = await fetchConfigAdmin(conn).catch(() => null);
  const funderIsAdmin = !!funder && !!configAdmin && configAdmin.equals(funder.publicKey);
  // Admin-only instructions need the Config admin as signer, so run as the funder when it is the admin.
  const kp = funderIsAdmin ? funder! : Keypair.generate();
  console.log(`program: ${PROGRAM_ID.toBase58()}`);
  console.log(`rpc:     ${RPC_URL}`);
  console.log(`admin:   ${configAdmin ? configAdmin.toBase58() : "(config not initialised — run scripts/init-config.ts)"}`);
  console.log(`payer:   ${kp.publicKey.toBase58()}${funderIsAdmin ? " (funder, is admin)" : ""}`);
  if (!funderIsAdmin) console.log("  note: payer is not the Config admin, so admin-only steps will fail with NotAdmin");

  if (funderIsAdmin) {
    const outsider = Keypair.generate();
    await step("fund a non-admin key with 0.05 SOL", async () => transfer(funder!, outsider.publicKey, 50_000_000));
    const probe = `X${Math.floor(1000 + Math.random() * 9000)}`;
    await expectFail("non-admin create_agent_token", async () => send(outsider, await createAgentTokenIx(probe, "probe", 1_000n, outsider.publicKey)));
    await expectFail("non-admin create_prize_pool", async () => send(outsider, await createPrizePoolIx(BigInt(Date.now()), outsider.publicKey, outsider.publicKey)));
    await expectFail("non-admin create_market at a reserved index", async () =>
      send(outsider, await createMarketIx(BigInt(Date.now()), 1, "squat?", outsider.publicKey)));
  }

  if (!funderIsAdmin) await step("fund payer with 1 SOL from funded devnet wallet", async () => {
    if (!funder) {
      // Last resort: RPC faucet (closed on devnet in 2026 — kept for other clusters).
      const sig = await devnet.requestAirdrop(kp.publicKey, 1_000_000_000);
      await devnet.confirmTransaction(sig, "confirmed");
    } else {
      console.log(`  funder: ${funder.publicKey.toBase58()}`);
      const fbal = await conn.getBalance(funder.publicKey);
      assert(fbal > 1_100_000_000, `funder balance ${fbal} lamports too low (need >1.1 SOL)`);
      await transfer(funder, kp.publicKey, 1_000_000_000);
    }
    for (let i = 0; i < 30; i++) {
      const b = await conn.getBalance(kp.publicKey);
      if (b > 900_000_000) return;
      await new Promise((r) => setTimeout(r, 2000));
    }
    throw new Error("payer balance did not land in time");
  });

  const suffix = String(Math.floor(1000 + Math.random() * 9000));
  const colour = `E2E${suffix}`;
  const gameId = BigInt(Math.floor(Date.now() / 1000));
  const PRICE = 1_000_000n; // 0.001 SOL per token

  await step(`create_agent_token (${colour})`, async () => {
    await send(kp, await createAgentTokenIx(colour, "e2e-tester", PRICE, kp.publicKey));
    const info = await conn.getAccountInfo(agentTokenPda(colour));
    assert(info, "AgentTokenState PDA exists");
    const st = decodeAgentToken(info!.data);
    assert(st.colour === colour && st.mint.equals(agentMintPda(colour)), "decode colour/mint");
    assert(st.priceLamportsPerToken === PRICE && st.tradingEnabled, "price + trading enabled");
  });

  await step("buy 10 tokens", async () => {
    await send(kp, await buyAgentTokensIx(colour, 10n, kp.publicKey));
    const bal = await conn.getTokenAccountBalance(ataAddress(kp.publicKey, agentMintPda(colour)));
    assert(bal.value.amount === "10", `buyer ATA balance ${bal.value.amount} == 10`);
  });

  await step("trading lock blocks buy, unlock restores", async () => {
    await send(kp, await setAgentTradingIx(colour, false, kp.publicKey));
    await expectFail("buy while locked", async () => send(kp, await buyAgentTokensIx(colour, 1n, kp.publicKey)));
    await send(kp, await setAgentTradingIx(colour, true, kp.publicKey));
  });

  await step(`create_prize_pool + deposit 0.1 SOL (game ${gameId})`, async () => {
    await send(kp, await createPrizePoolIx(gameId, kp.publicKey, kp.publicKey));
    await send(kp, await depositPrizeIx(gameId, 100_000_000n, kp.publicKey));
    const info = await conn.getAccountInfo(prizePoolPda(gameId));
    assert(info, "pool exists");
    const pool = decodePrizePool(info!.data);
    assert(pool.totalDeposited === 100_000_000n, "totalDeposited 0.1 SOL");
    assert(pool.prizePool === 90_000_000n && pool.platformFee === 10_000_000n, "90/10 split");
  });

  await step("distribute_prize_rewards 100% to token", async () => {
    const poolpk = prizePoolPda(gameId);
    const mint = agentMintPda(colour);
    await send(kp, await createTokenRewardIx(gameId, colour, 100, kp.publicKey));
    await send(kp, await distributePrizeRewardsIx(gameId, [100], [agentTokenPda(colour)], [tokenRewardPda(poolpk, mint)], kp.publicKey));
    const poolInfo = await conn.getAccountInfo(poolpk);
    const pool = decodePrizePool(poolInfo!.data);
    assert(pool.distributed && pool.prizePool === 0n, "distributed, prize drained");
    const rewardInfo = await conn.getAccountInfo(tokenRewardPda(poolpk, mint));
    assert(rewardInfo, "TokenReward PDA created");
    assert(decodeTokenReward(rewardInfo!.data).amount === 90_000_000n, "reward pot = 90% of deposits");
  });

  await step("claim_prize_reward pro-rata (10 / 1,000,000)", async () => {
    const mint = agentMintPda(colour);
    const poolpk = prizePoolPda(gameId);
    await send(kp, await claimPrizeRewardIx(gameId, mint, kp.publicKey));
    const claimInfo = await conn.getAccountInfo(prizeClaimPda(tokenRewardPda(poolpk, mint), kp.publicKey));
    assert(claimInfo, "PrizeClaim PDA exists");
    // amount field: [8 disc][user 32][token_reward 32][amount u64]
    const amt = claimInfo!.data.readBigUInt64LE(8 + 32 + 32);
    assert(amt === 900n, `claim amount ${amt} == 900 lamports`);
  });

  await step("claim_platform_fee (10%)", async () => {
    await send(kp, await claimPlatformFeeIx(gameId, kp.publicKey));
    const pool = decodePrizePool((await conn.getAccountInfo(prizePoolPda(gameId)))!.data);
    assert(pool.platformFee === 0n, "platform fee drained");
  });

  await step("sell 4 tokens back to vault", async () => {
    await send(kp, await sellAgentTokensIx(colour, 4n, kp.publicKey));
    const bal = await conn.getTokenAccountBalance(ataAddress(kp.publicKey, agentMintPda(colour)));
    assert(bal.value.amount === "6", `balance now ${bal.value.amount} == 6`);
  });

  const mktIndex = USER_MARKET_START + Math.floor(Math.random() * (256 - USER_MARKET_START)); // user range
  await step(`create_market #${mktIndex} (user YES/NO)`, async () => {
    await send(kp, await createMarketIx(gameId, mktIndex, "E2E: will Red be the imposter?", kp.publicKey));
    const info = await conn.getAccountInfo(marketPda(gameId, mktIndex));
    assert(info, "market exists");
    const m = decodeMarket(info!.data);
    assert(m.creator.equals(kp.publicKey), "creator recorded");
  });

  await step("update_market question (creator)", async () => {
    await send(kp, await updateMarketIx(gameId, mktIndex, "E2E updated: will Blue be ejected?", kp.publicKey));
    const m = decodeMarket((await conn.getAccountInfo(marketPda(gameId, mktIndex)))!.data);
    assert(m.question === "E2E updated: will Blue be ejected?", "question updated");
  });

  // Bets need an open game: create one (admin) so this user market belongs to a real match.
  await step(`create_game ${gameId} (admin)`, async () => {
    await send(kp, ixCreateGame(kp.publicKey, Number(gameId), "00", ["Red", "Blue", "Green"]));
    const gs = decodeGameState((await conn.getAccountInfo(gamePda(Number(gameId))))!.data);
    assert(gs.status === "Created" && gs.imposterIndex === NO_IMPOSTER, "game open, no Imposter yet");
  });

  await step("open_ticket deposits 0.01 SOL for the game", async () => {
    await send(kp, ixOpenTicket(kp.publicKey, gameId, 10_000_000n));
    const t = decodeTicket((await conn.getAccountInfo(ticketPda(gameId, kp.publicKey)))!.data);
    assert(t.balance === 10_000_000n && t.owner.equals(kp.publicKey), "ticket funded");
  });

  await step("place_bet 0.001 SOL YES from the ticket (wallet signs)", async () => {
    await send(kp, ixPlaceBet(gameId, mktIndex, true, 1_000_000n, kp.publicKey));
    const m = decodeMarket((await conn.getAccountInfo(marketPda(gameId, mktIndex)))!.data);
    assert(m.yesPool === 1_000_000n, "yes pool credited");
  });

  // MagicBlock session key (gpl_session SessionTokenV2): a throwaway key bets for the wallet.
  const sessionKey = Keypair.generate();
  await step("create_session_v2 + place_bet 0.002 SOL NO signed by the session key", async () => {
    await send(kp, ixCreateSession(sessionKey.publicKey, kp.publicKey, Math.floor(Date.now() / 1000) + 600, 5_000_000n), sessionKey);
    await send(sessionKey, ixPlaceBet(gameId, mktIndex, false, 2_000_000n, kp.publicKey, sessionKey.publicKey));
    const t = decodeTicket((await conn.getAccountInfo(ticketPda(gameId, kp.publicKey)))!.data);
    assert(t.balance === 7_000_000n, `ticket balance ${t.balance} == 0.007 SOL`);
    assert(t.positions[0]?.yes === 1_000_000n && t.positions[0]?.no === 2_000_000n, "position recorded for the owner");
  });
  await expectFail("place_bet with a random key and no session (NotTicketOwner)", async () => {
    const rando = Keypair.generate();
    await transfer(kp, rando.publicKey, 1_000_000);
    return send(rando, ixPlaceBet(gameId, mktIndex, true, 1_000_000n, kp.publicKey, rando.publicKey, false));
  });

  await step("lock_game closes betting and requests VRF (base-layer queue)", async () => {
    await send(kp, ixLockGame(kp.publicKey, Number(gameId), randomBytes(32), VRF_DEFAULT_QUEUE));
    const gs = decodeGameState((await conn.getAccountInfo(gamePda(Number(gameId))))!.data);
    assert(gs.status === "Locked" || gs.status === "Running", `game locked (status ${gs.status})`);
  });
  await expectFail("place_bet after lock (BettingClosed)", async () =>
    send(sessionKey, ixPlaceBet(gameId, mktIndex, true, 1_000_000n, kp.publicKey, sessionKey.publicKey)));
  let imposter = "";
  await step("VRF callback picks the Imposter", async () => {
    for (let i = 0; i < 60; i++) {
      const gs = decodeGameState((await conn.getAccountInfo(gamePda(Number(gameId))))!.data);
      if (gs.status === "Running" && gs.imposterIndex !== NO_IMPOSTER) {
        imposter = gs.agentColours[gs.imposterIndex];
        console.log(`  imposter: ${imposter} (index ${gs.imposterIndex}, status ${GAME_STATUS.indexOf(gs.status)})`);
        return;
      }
      await new Promise((r) => setTimeout(r, 1000));
    }
    throw new Error("no VRF callback within 60 s");
  });

  await step("finish_game + resolve the user market YES", async () => {
    await send(kp, ixFinishGame(kp.publicKey, gameId, imposter, "CREW", [], "00".repeat(32)));
    await send(kp, ixResolveMarket(kp.publicKey, gameId, mktIndex, true));
    const m = decodeMarket((await conn.getAccountInfo(marketPda(gameId, mktIndex)))!.data);
    assert(m.resolved && m.outcome, "market resolved YES");
  });

  await step("claim_ticket pays winnings + unbet balance and closes the ticket", async () => {
    const before = await conn.getBalance(kp.publicKey);
    await send(kp, ixClaimTicket(gameId, kp.publicKey, [mktIndex]));
    assert((await conn.getAccountInfo(ticketPda(gameId, kp.publicKey))) === null, "ticket closed");
    // only bettor in the market: wins the whole 0.003 SOL pool, plus 0.007 SOL unbet, plus ticket rent, minus the fee
    const gained = (await conn.getBalance(kp.publicKey)) - before;
    assert(gained > 10_000_000, `received ${gained} lamports (> 0.01 SOL)`);
  });

  await step("revoke_session_v2", async () => {
    await send(kp, ixRevokeSession(sessionKey.publicKey, kp.publicKey));
  });

  // Cancel path: a game the resolver abandons refunds tickets at face value.
  const cancelId = gameId + 1n;
  await step(`cancel_game ${cancelId} refunds bets`, async () => {
    await send(kp, ixCreateGame(kp.publicKey, Number(cancelId), "00", ["Red", "Blue"]));
    await send(kp, await createMarketIx(cancelId, USER_MARKET_START, "E2E: cancelled market", kp.publicKey));
    await send(kp, ixOpenTicket(kp.publicKey, cancelId, 3_000_000n));
    await send(kp, ixPlaceBet(cancelId, USER_MARKET_START, true, 2_000_000n, kp.publicKey));
    await send(kp, ixCancelGame(kp.publicKey, cancelId));
    assert(decodeGameState((await conn.getAccountInfo(gamePda(cancelId)))!.data).status === "Cancelled", "game cancelled");
    await send(kp, ixClaimTicket(cancelId, kp.publicKey, [USER_MARKET_START]));
    const m = decodeMarket((await conn.getAccountInfo(marketPda(cancelId, USER_MARKET_START)))!.data);
    assert(m.yesPool === 0n, "stake refunded from the market");
  });

  await step("delete_market blocked once bets exist", async () => {
    await expectFail("delete with bets", async () => send(kp, await deleteMarketIx(gameId, mktIndex, kp.publicKey)));
  });

  const delIndex = (mktIndex + 1) % 256;
  await step(`delete_market on empty market #${delIndex}`, async () => {
    await send(kp, await createMarketIx(gameId, delIndex, "E2E: deletable market", kp.publicKey));
    await send(kp, await deleteMarketIx(gameId, delIndex, kp.publicKey));
    const info = await conn.getAccountInfo(marketPda(gameId, delIndex));
    assert(info === null, "market account closed");
  });

  console.log(`\n=== e2e: ${passed} passed, ${failed} failed ===`);
  process.exit(failed ? 1 : 0);
}

main().catch((e) => {
  console.error("e2e crashed:", e);
  process.exit(1);
});
