// MagicBlock lifecycle of one live-market match, run by the relay with the market authority key:
//   open   : create the match's GameState on Solana, start it and delegate it to an Ephemeral Rollup
//   seed   : once betting closed, ask MagicBlock VRF (on the rollup, fee-exempt) for the match seed
//   settle : finish on the rollup, then commit + undelegate with a Magic Action that resolves the
//            live market from the committed game in the same base-layer transaction
// Every step is best effort: when the rollup is unavailable the relay keeps its base-layer path
// (local seed, resolve_live_market), so a MagicBlock outage never blocks a match.
import { randomBytes } from "node:crypto";
import { Connection, ComputeBudgetProgram, Transaction, TransactionExpiredBlockheightExceededError, type Keypair, type TransactionInstruction } from "@solana/web3.js";
import {
  VRF_EPHEMERAL_QUEUE, commitAndSettleIx, createGameIx, decodeGame, delegateGameIx, delegationEndpoint,
  finishGameIx, gamePda, matchGameHash, matchGameId, recordTickIx, requestMatchSeedIx, seedToU32, startGameIx,
} from "../src/chain/magicblock";
import type { LiveMarkets } from "./live-markets";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const PRIORITY = Number(process.env.SOLANA_PRIORITY_MICRO_LAMPORTS ?? 20_000);

export interface RollupInfo { gameId: string; erUrl: string; seed?: string; settledBy?: "magic-action" | "resolver"; commitSig?: string }

export class RollupMatches {
  private readonly signer: Keypair;
  private readonly base: Connection;
  private readonly er = new Map<string, Connection>();
  readonly info = new Map<string, RollupInfo>();
  constructor(private readonly markets: LiveMarkets) {
    this.signer = markets.signer;
    this.base = markets.connection;
  }

  private async send(conn: Connection, ...ixs: Promise<TransactionInstruction>[]) {
    const isBase = conn === this.base;
    for (let attempt = 1; ; attempt++) {
      const tx = new Transaction();
      if (isBase && PRIORITY > 0) tx.add(ComputeBudgetProgram.setComputeUnitPrice({ microLamports: PRIORITY }));
      tx.add(...(await Promise.all(ixs)));
      const recent = await conn.getLatestBlockhash("confirmed");
      tx.recentBlockhash = recent.blockhash;
      tx.feePayer = this.signer.publicKey;
      tx.sign(this.signer);
      const sig = await conn.sendRawTransaction(tx.serialize());
      try {
        const c = await conn.confirmTransaction({ signature: sig, ...recent }, "confirmed");
        if (c.value.err) throw new Error(`transaction ${sig} failed: ${JSON.stringify(c.value.err)}`);
        return sig;
      } catch (e) {
        if (attempt < 3 && e instanceof TransactionExpiredBlockheightExceededError) continue;
        throw e;
      }
    }
  }

  /** Create, start and delegate the match's GameState. Idempotent across relay restarts. */
  async open(matchId: string, colours: string[]): Promise<RollupInfo> {
    const known = this.info.get(matchId);
    if (known) return known;
    const gameId = matchGameId(matchId);
    const pda = gamePda(gameId);
    const existing = await this.base.getAccountInfo(pda);
    if (!existing) {
      await this.send(this.base,
        createGameIx(this.signer.publicKey, gameId, matchGameHash(matchId), colours.slice(0, 10)),
        startGameIx(this.signer.publicKey, gameId),
        delegateGameIx(this.signer.publicKey, gameId));
    }
    let erUrl: string | null = null;
    for (let i = 0; i < 15 && !erUrl; i++) {
      erUrl = await delegationEndpoint(pda).catch(() => null);
      if (!erUrl) await sleep(1000);
    }
    if (!erUrl) throw new Error(`Magic Router has no rollup for game ${gameId}`);
    this.er.set(matchId, new Connection(erUrl, "confirmed"));
    const info: RollupInfo = { gameId: gameId.toString(), erUrl };
    this.info.set(matchId, info);
    return info;
  }

  /** Request the VRF match seed on the rollup and wait for the callback. Null if it does not arrive. */
  async seed(matchId: string, timeoutMs = 45_000): Promise<number | null> {
    const er = this.er.get(matchId);
    const info = this.info.get(matchId);
    if (!er || !info) return null;
    const gameId = BigInt(info.gameId);
    const read = async () => decodeGame((await er.getAccountInfo(gamePda(gameId)))!.data);
    if (!(await read()).seedReady) await this.send(er, requestMatchSeedIx(this.signer.publicKey, gameId, randomBytes(32), VRF_EPHEMERAL_QUEUE));
    const end = Date.now() + timeoutMs;
    while (Date.now() < end) {
      const g = await read().catch(() => null);
      if (g?.seedReady) {
        info.seed = Buffer.from(g.seed).toString("hex");
        return seedToU32(g.seed);
      }
      await sleep(1000);
    }
    return null;
  }

  /** Gasless event record on the rollup; failures are ignored. */
  tick(matchId: string, type: string, agent: string, data: object) {
    const er = this.er.get(matchId);
    const info = this.info.get(matchId);
    if (!er || !info) return;
    void this.send(er, recordTickIx(this.signer.publicKey, BigInt(info.gameId), type, agent, JSON.stringify(data).slice(0, 200))).catch(() => undefined);
  }

  /**
   * Finish on the rollup and commit with the Magic Action that settles the market. Returns true once
   * the market is settled on Solana by the action; false means the caller must resolve it directly.
   */
  async settle(matchId: string, winner: "CREW" | "IMPOSTER", imposter: string): Promise<boolean> {
    // After a relay restart the match's game is still on the rollup: find it again (no new account).
    if (!this.info.has(matchId) && await this.base.getAccountInfo(gamePda(matchGameId(matchId)))) await this.open(matchId, []);
    const er = this.er.get(matchId);
    const info = this.info.get(matchId);
    if (!er || !info) return false;
    const gameId = BigInt(info.gameId);
    const g = decodeGame((await er.getAccountInfo(gamePda(gameId)))!.data);
    if (g.status === "Running") await this.send(er, finishGameIx(this.signer.publicKey, gameId, imposter, winner));
    info.commitSig = await this.send(er, commitAndSettleIx(this.signer.publicKey, gameId, matchId));
    const end = Date.now() + 90_000;
    while (Date.now() < end) {
      const m = await this.markets.read(matchId).catch(() => null);
      if (m && m.status !== 0) {
        info.settledBy = "magic-action";
        return true;
      }
      await sleep(2000);
    }
    return false;
  }
}
