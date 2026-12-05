// Port of the on-chain helpers in the original Solana betting UI. Seeds mirror
// contracts/monadsus-solana/programs/monadsus-solana/src/lib.rs exactly.
import { PublicKey, SystemProgram, TransactionInstruction } from "@solana/web3.js";
import { Buffer } from "buffer";

export const PROGRAM_ID = new PublicKey(
  process.env.NEXT_PUBLIC_MONADSUS_PROGRAM_ID ?? "7jhhQhPfuJZVbB7CZmmcRBvXSKXBPf3J9fpnfcJhi2qi",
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
}
export interface BetRecord {
  bettor: PublicKey;
  yesAmount: bigint;
  noAmount: bigint;
  claimed: boolean;
}

export function decodeMarket(data: Uint8Array): MarketState {
  const r = new Reader(data.slice(8));
  return { gameId: r.u64(), marketIndex: r.u8(), question: r.str(), yesPool: r.u64(), noPool: r.u64(), resolved: r.bool(), outcome: r.bool() };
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

export const fmtSol = (lamports: bigint) => {
  const n = Number(lamports) / LAMPORTS_PER_SOL;
  return n < 0.001 && lamports > 0n ? "<0.001" : n.toFixed(3);
};
