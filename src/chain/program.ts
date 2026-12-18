// Port of the on-chain helpers in the original Solana betting UI. Seeds mirror
// contracts/solsus-solana/programs/solsus-solana/src/lib.rs exactly.
import { PublicKey, SystemProgram, TransactionInstruction } from "@solana/web3.js";
import { Buffer } from "buffer";

export const PROGRAM_ID = new PublicKey(
  process.env.NEXT_PUBLIC_SOLSUS_PROGRAM_ID ?? "697ryVYkNu6b3ka8mgVdRy7aGrqPFVWQeaLef5M9eSPB",
);
export const RPC_URL = process.env.NEXT_PUBLIC_SOLANA_RPC_URL ?? "https://rpc.magicblock.app/devnet";
export const LAMPORTS_PER_SOL = 1_000_000_000;

const enc = new TextEncoder();

async function sha8(s: string): Promise<Uint8Array> {
  const h = await crypto.subtle.digest("SHA-256", enc.encode(s));
  return new Uint8Array(h).slice(0, 8);
}
export const accountDisc = (name: string) => sha8(`account:${name}`);
export const ixDisc = (name: string) => sha8(`global:${name}`);

export function u64le(v: bigint | number): Uint8Array {
  const b = new Uint8Array(8);
  let n = BigInt(v);
  for (let i = 0; i < 8; i++) {
    b[i] = Number(n & 0xffn);
    n >>= 8n;
  }
  return b;
}

export function marketPda(gameId: bigint | number, marketIndex: number): PublicKey {
  return PublicKey.findProgramAddressSync([enc.encode("market"), u64le(gameId), Uint8Array.of(marketIndex)], PROGRAM_ID)[0];
}
/** Admin config PDA; must be passed to create_market, create_agent_token and create_prize_pool. */
export function configPda(): PublicKey {
  return PublicKey.findProgramAddressSync([enc.encode("config")], PROGRAM_ID)[0];
}
/** Admin key from the Config account, or null if the config has not been initialised. */
export async function fetchConfigAdmin(connection: { getAccountInfo(k: PublicKey): Promise<{ data: Uint8Array } | null> }): Promise<PublicKey | null> {
  const info = await connection.getAccountInfo(configPda());
  if (!info || info.data.length < 8 + 32) return null;
  return new PublicKey(info.data.slice(8, 40));
}
/** Market indices below this are reserved for the server; users create markets at this index or above. */
export const USER_MARKET_START = 128;
export function betPda(market: PublicKey, bettor: PublicKey): PublicKey {
  return PublicKey.findProgramAddressSync([enc.encode("bet"), market.toBytes(), bettor.toBytes()], PROGRAM_ID)[0];
}

// ---- Borsh decoding ---------------------------------------------------------

class Reader {
  o = 0;
  constructor(private b: Uint8Array) {}
  u8() { return this.b[this.o++]; }
  bool() { return this.u8() !== 0; }
  u64(): bigint {
    let v = 0n;
    for (let i = 7; i >= 0; i--) v = (v << 8n) | BigInt(this.b[this.o + i]);
    this.o += 8;
    return v;
  }
  str(): string {
    const len = this.b[this.o] | (this.b[this.o + 1] << 8) | (this.b[this.o + 2] << 16) | (this.b[this.o + 3] * 16777216);
    this.o += 4;
    const s = new TextDecoder().decode(this.b.slice(this.o, this.o + len));
    this.o += len;
    return s;
  }
  pk() { const p = new PublicKey(this.b.slice(this.o, this.o + 32)); this.o += 32; return p; }
}

export interface MarketState {
  gameId: bigint;
  marketIndex: number;
  question: string;
  yesPool: bigint;
  noPool: bigint;
  resolved: boolean;
  outcome: boolean;
  creator: PublicKey;
}
export interface BetRecord {
  bettor: PublicKey;
  yesAmount: bigint;
  noAmount: bigint;
  claimed: boolean;
}

export function decodeMarket(data: Uint8Array): MarketState {
  const r = new Reader(data.slice(8));
  const gameId = r.u64();
  const marketIndex = r.u8();
  const question = r.str();
  const yesPool = r.u64();
  const noPool = r.u64();
  const resolved = r.bool();
  const outcome = r.bool();
  // Pre-CRUD accounts on devnet lack `creator` — default rather than crash.
  const creator = data.length - 8 - r.o >= 32 ? r.pk() : PublicKey.default;
  return { gameId, marketIndex, question, yesPool, noPool, resolved, outcome, creator };
}
export function decodeBet(data: Uint8Array): BetRecord {
  const r = new Reader(data.slice(8));
  return { bettor: r.pk(), yesAmount: r.u64(), noAmount: r.u64(), claimed: r.bool() };
}

// ---- Instructions -----------------------------------------------------------

export async function placeBetIx(gameId: bigint, marketIndex: number, yes: boolean, lamports: bigint, bettor: PublicKey) {
  const market = marketPda(gameId, marketIndex);
  const data = new Uint8Array(8 + 8 + 1 + 1 + 8);
  data.set(await ixDisc("place_bet"), 0);
  data.set(u64le(gameId), 8);
  data[16] = marketIndex;
  data[17] = yes ? 1 : 0;
  data.set(u64le(lamports), 18);
  return new TransactionInstruction({
    programId: PROGRAM_ID,
    keys: [
      { pubkey: market, isSigner: false, isWritable: true },
      { pubkey: betPda(market, bettor), isSigner: false, isWritable: true },
      { pubkey: bettor, isSigner: true, isWritable: true },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      // read-only: the program accepts bets only while the game is open (before lock_game)
      { pubkey: PublicKey.findProgramAddressSync([enc.encode("game"), u64le(gameId)], PROGRAM_ID)[0], isSigner: false, isWritable: false },
    ],
    data: Buffer.from(data),
  });
}

export async function claimIx(gameId: bigint, marketIndex: number, bettor: PublicKey) {
  const market = marketPda(gameId, marketIndex);
  const data = new Uint8Array(8 + 8 + 1);
  data.set(await ixDisc("claim_reward"), 0);
  data.set(u64le(gameId), 8);
  data[16] = marketIndex;
  return new TransactionInstruction({
    programId: PROGRAM_ID,
    keys: [
      { pubkey: market, isSigner: false, isWritable: true },
      { pubkey: betPda(market, bettor), isSigner: false, isWritable: true },
      { pubkey: bettor, isSigner: true, isWritable: true },
    ],
    data: Buffer.from(data),
  });
}

// ---- Market CRUD / agent tokens / prize pool --------------------------------
// Instruction/account layouts mirror contracts/solsus-solana/.../lib.rs.
// Discriminators are sha256("global:<ix>") / sha256("account:<Type>")[:8].

export const TOKEN_PROGRAM_ID = new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
export const ASSOCIATED_TOKEN_PROGRAM_ID = new PublicKey("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");

function borshStr(s: string): Uint8Array {
  const b = enc.encode(s);
  const out = new Uint8Array(4 + b.length);
  new DataView(out.buffer).setUint32(0, b.length, true);
  out.set(b, 4);
  return out;
}
const meta = (pubkey: PublicKey, isSigner: boolean, isWritable: boolean) => ({ pubkey, isSigner, isWritable });
async function ixData(name: string, ...parts: Uint8Array[]): Promise<Buffer> {
  const disc = await ixDisc(name);
  const body = parts.reduce((a, p) => a + p.length, 8);
  const d = new Uint8Array(body);
  d.set(disc, 0);
  let o = 8;
  for (const p of parts) { d.set(p, o); o += p.length; }
  return Buffer.from(d);
}
const u8arr = (v: number) => Uint8Array.of(v);
const boolarr = (v: boolean) => Uint8Array.of(v ? 1 : 0);

export function agentTokenPda(colour: string): PublicKey {
  return PublicKey.findProgramAddressSync([enc.encode("agent_token"), enc.encode(colour)], PROGRAM_ID)[0];
}
export function agentMintPda(colour: string): PublicKey {
  return PublicKey.findProgramAddressSync([enc.encode("agent_mint"), enc.encode(colour)], PROGRAM_ID)[0];
}
export function prizePoolPda(gameId: bigint | number): PublicKey {
  return PublicKey.findProgramAddressSync([enc.encode("prize_pool"), u64le(gameId)], PROGRAM_ID)[0];
}
export function tokenRewardPda(pool: PublicKey, mint: PublicKey): PublicKey {
  return PublicKey.findProgramAddressSync([enc.encode("prize_reward"), pool.toBytes(), mint.toBytes()], PROGRAM_ID)[0];
}
export function prizeClaimPda(tokenReward: PublicKey, user: PublicKey): PublicKey {
  return PublicKey.findProgramAddressSync([enc.encode("prize_claim"), tokenReward.toBytes(), user.toBytes()], PROGRAM_ID)[0];
}
export function ataAddress(owner: PublicKey, mint: PublicKey): PublicKey {
  return PublicKey.findProgramAddressSync([owner.toBytes(), TOKEN_PROGRAM_ID.toBytes(), mint.toBytes()], ASSOCIATED_TOKEN_PROGRAM_ID)[0];
}

export interface AgentTokenState {
  colour: string; personality: string; mint: PublicKey; authority: PublicKey;
  priceLamportsPerToken: bigint; tradingEnabled: boolean;
  gamesPlayed: bigint; gamesWon: bigint; totalRewardsEarned: bigint;
}
export function decodeAgentToken(data: Uint8Array): AgentTokenState {
  const r = new Reader(data.slice(8));
  return {
    colour: r.str(), personality: r.str(), mint: r.pk(), authority: r.pk(),
    priceLamportsPerToken: r.u64(), tradingEnabled: r.bool(),
    gamesPlayed: r.u64(), gamesWon: r.u64(), totalRewardsEarned: r.u64(),
  };
}

export interface PrizePoolState {
  gameId: bigint; authority: PublicKey; platformWallet: PublicKey;
  totalDeposited: bigint; prizePool: bigint; platformFee: bigint; distributed: boolean;
}
export function decodePrizePool(data: Uint8Array): PrizePoolState {
  const r = new Reader(data.slice(8));
  return {
    gameId: r.u64(), authority: r.pk(), platformWallet: r.pk(),
    totalDeposited: r.u64(), prizePool: r.u64(), platformFee: r.u64(), distributed: r.bool(),
  };
}

export interface TokenRewardState { prizePool: PublicKey; mint: PublicKey; amount: bigint }
export function decodeTokenReward(data: Uint8Array): TokenRewardState {
  const r = new Reader(data.slice(8));
  return { prizePool: r.pk(), mint: r.pk(), amount: r.u64() };
}

// -- Market CRUD ---------------------------------------------------------------

export async function createMarketIx(gameId: bigint, marketIndex: number, question: string, creator: PublicKey) {
  const market = marketPda(gameId, marketIndex);
  return new TransactionInstruction({
    programId: PROGRAM_ID,
    keys: [
      meta(market, false, true),
      meta(creator, true, true),
      meta(SystemProgram.programId, false, false),
      meta(configPda(), false, false),
    ],
    data: await ixData("create_market", u64le(gameId), u8arr(marketIndex), borshStr(question)),
  });
}

export async function updateMarketIx(gameId: bigint, marketIndex: number, question: string, creator: PublicKey) {
  return new TransactionInstruction({
    programId: PROGRAM_ID,
    keys: [meta(marketPda(gameId, marketIndex), false, true), meta(creator, true, false)],
    data: await ixData("update_market", u64le(gameId), u8arr(marketIndex), borshStr(question)),
  });
}

export async function deleteMarketIx(gameId: bigint, marketIndex: number, creator: PublicKey) {
  return new TransactionInstruction({
    programId: PROGRAM_ID,
    keys: [meta(marketPda(gameId, marketIndex), false, true), meta(creator, true, true)],
    data: await ixData("delete_market", u64le(gameId), u8arr(marketIndex)),
  });
}

// -- Agent tokens ---------------------------------------------------------------

export async function createAgentTokenIx(colour: string, personality: string, priceLamports: bigint, authority: PublicKey) {
  const state = agentTokenPda(colour);
  return new TransactionInstruction({
    programId: PROGRAM_ID,
    keys: [
      meta(state, false, true),
      meta(agentMintPda(colour), false, true),
      meta(ataAddress(state, agentMintPda(colour)), false, true),
      meta(authority, true, true),
      meta(TOKEN_PROGRAM_ID, false, false),
      meta(ASSOCIATED_TOKEN_PROGRAM_ID, false, false),
      meta(SystemProgram.programId, false, false),
      meta(configPda(), false, false),
    ],
    data: await ixData("create_agent_token", borshStr(colour), borshStr(personality), u64le(priceLamports)),
  });
}

export async function setAgentTradingIx(colour: string, enabled: boolean, authority: PublicKey) {
  return new TransactionInstruction({
    programId: PROGRAM_ID,
    keys: [meta(agentTokenPda(colour), false, true), meta(authority, true, false)],
    data: await ixData("set_agent_trading", borshStr(colour), boolarr(enabled)),
  });
}

export async function setAgentTokenPriceIx(colour: string, priceLamports: bigint, authority: PublicKey) {
  return new TransactionInstruction({
    programId: PROGRAM_ID,
    keys: [meta(agentTokenPda(colour), false, true), meta(authority, true, false)],
    data: await ixData("set_agent_token_price", borshStr(colour), u64le(priceLamports)),
  });
}

export async function updateAgentTokenStatsIx(colour: string, won: boolean, authority: PublicKey) {
  return new TransactionInstruction({
    programId: PROGRAM_ID,
    keys: [meta(agentTokenPda(colour), false, true), meta(authority, true, false)],
    data: await ixData("update_agent_token_stats", borshStr(colour), boolarr(won)),
  });
}

export async function buyAgentTokensIx(colour: string, tokenAmount: bigint, buyer: PublicKey) {
  const state = agentTokenPda(colour);
  const mint = agentMintPda(colour);
  return new TransactionInstruction({
    programId: PROGRAM_ID,
    keys: [
      meta(state, false, true),
      meta(mint, false, false),
      meta(ataAddress(state, mint), false, true),
      meta(ataAddress(buyer, mint), false, true),
      meta(buyer, true, true),
      meta(TOKEN_PROGRAM_ID, false, false),
      meta(ASSOCIATED_TOKEN_PROGRAM_ID, false, false),
      meta(SystemProgram.programId, false, false),
    ],
    data: await ixData("buy_agent_tokens", borshStr(colour), u64le(tokenAmount)),
  });
}

export async function sellAgentTokensIx(colour: string, tokenAmount: bigint, seller: PublicKey) {
  const state = agentTokenPda(colour);
  const mint = agentMintPda(colour);
  return new TransactionInstruction({
    programId: PROGRAM_ID,
    keys: [
      meta(state, false, true),
      meta(mint, false, false),
      meta(ataAddress(state, mint), false, true),
      meta(ataAddress(seller, mint), false, true),
      meta(seller, true, true),
      meta(TOKEN_PROGRAM_ID, false, false),
      meta(ASSOCIATED_TOKEN_PROGRAM_ID, false, false),
      meta(SystemProgram.programId, false, false),
    ],
    data: await ixData("sell_agent_tokens", borshStr(colour), u64le(tokenAmount)),
  });
}

// -- Prize pool -----------------------------------------------------------------

export async function createPrizePoolIx(gameId: bigint, platformWallet: PublicKey, authority: PublicKey) {
  return new TransactionInstruction({
    programId: PROGRAM_ID,
    keys: [meta(prizePoolPda(gameId), false, true), meta(authority, true, true), meta(SystemProgram.programId, false, false), meta(configPda(), false, false)],
    data: await ixData("create_prize_pool", u64le(gameId), platformWallet.toBytes()),
  });
}

export async function depositPrizeIx(gameId: bigint, amountLamports: bigint, depositor: PublicKey) {
  return new TransactionInstruction({
    programId: PROGRAM_ID,
    keys: [meta(prizePoolPda(gameId), false, true), meta(depositor, true, true), meta(SystemProgram.programId, false, false)],
    data: await ixData("deposit_prize", u64le(gameId), u64le(amountLamports)),
  });
}

export async function createTokenRewardIx(gameId: bigint, colour: string, percentage: number, authority: PublicKey) {
  const pool = prizePoolPda(gameId);
  const state = agentTokenPda(colour);
  return new TransactionInstruction({
    programId: PROGRAM_ID,
    keys: [
      meta(pool, false, false),
      meta(state, false, false),
      meta(tokenRewardPda(pool, agentMintPda(colour)), false, true),
      meta(authority, true, true),
      meta(SystemProgram.programId, false, false),
    ],
    data: await ixData("create_token_reward", u64le(gameId), borshStr(colour), u8arr(percentage)),
  });
}

export async function distributePrizeRewardsIx(
  gameId: bigint, percentages: number[], tokenStates: PublicKey[], rewardPdas: PublicKey[], authority: PublicKey,
) {
  const vecU8 = new Uint8Array(4 + percentages.length);
  new DataView(vecU8.buffer).setUint32(0, percentages.length, true);
  vecU8.set(percentages, 4);
  return new TransactionInstruction({
    programId: PROGRAM_ID,
    keys: [
      meta(prizePoolPda(gameId), false, true),
      meta(authority, true, true),
      meta(SystemProgram.programId, false, false),
      ...tokenStates.map((p) => meta(p, false, true)),
      ...rewardPdas.map((p) => meta(p, false, true)),
    ],
    data: await ixData("distribute_prize_rewards", u64le(gameId), vecU8),
  });
}

export async function claimPrizeRewardIx(gameId: bigint, mint: PublicKey, user: PublicKey) {
  const pool = prizePoolPda(gameId);
  const reward = tokenRewardPda(pool, mint);
  return new TransactionInstruction({
    programId: PROGRAM_ID,
    keys: [
      meta(pool, false, true),
      meta(mint, false, false),
      meta(reward, false, true),
      meta(prizeClaimPda(reward, user), false, true),
      meta(ataAddress(user, mint), false, false),
      meta(user, true, true),
      meta(TOKEN_PROGRAM_ID, false, false),
      meta(SystemProgram.programId, false, false),
    ],
    data: await ixData("claim_prize_reward", u64le(gameId)),
  });
}

export async function claimPlatformFeeIx(gameId: bigint, platformWallet: PublicKey) {
  return new TransactionInstruction({
    programId: PROGRAM_ID,
    keys: [meta(prizePoolPda(gameId), false, true), meta(platformWallet, true, true), meta(SystemProgram.programId, false, false)],
    data: await ixData("claim_platform_fee", u64le(gameId)),
  });
}

export const fmtSol = (lamports: bigint) => {
  const n = Number(lamports) / LAMPORTS_PER_SOL;
  return n < 0.001 && lamports > 0n ? "<0.001" : n.toFixed(3);
};
