// Solana agent-token trading state + on-chain reads (port of the old EVM
// trading server). Agent tokens and prize pools live in the Anchor program
// (contracts/monadsus-solana); this module reads them over RPC and provides
// config for clients. The in-memory `tradingState` remains for the game
// backend push endpoint (/api/trading/game-state), as before.
import { createHash } from "node:crypto";
import { Connection, PublicKey } from "@solana/web3.js";

export const PROGRAM_ID = new PublicKey(
  process.env.NEXT_PUBLIC_MONADSUS_PROGRAM_ID ?? "697ryVYkNu6b3ka8mgVdRy7aGrqPFVWQeaLef5M9eSPB",
);
export const SOLANA_RPC_URL =
  process.env.SOLANA_RPC_URL ?? process.env.NEXT_PUBLIC_SOLANA_RPC_URL ?? "https://rpc.magicblock.app/devnet";

export interface TradingState {
  gameId: number;
  status: "pre_game" | "in_progress" | "ended" | string;
  timeRemaining: number;
  agentTokens: Record<string, string>;
  prizePool: string;
  [k: string]: unknown;
}

const g = globalThis as unknown as { __trading?: TradingState };
export const tradingState: TradingState = (g.__trading ??= {
  gameId: 1, status: "pre_game", timeRemaining: 300, agentTokens: {}, prizePool: "0",
});

export const tradingConfig = () => ({
  chain: "solana" as const,
  programId: PROGRAM_ID.toBase58(),
  rpcUrl: SOLANA_RPC_URL,
  liveMode: true,
});

// ---- minimal Borsh decoding (server copy; mirrors src/chain/program.ts) -----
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

const disc = (name: string) => createHash("sha256").update(`account:${name}`).digest().subarray(0, 8);
const hasDisc = (data: Uint8Array, name: string) => {
  const d = disc(name);
  return data.length >= 8 && d.every((v, i) => data[i] === v);
};
const u64le = (v: bigint | number) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(v)); return b; };
const pda = (seeds: (Buffer | Uint8Array)[]) => PublicKey.findProgramAddressSync(seeds, PROGRAM_ID)[0];
export const prizePoolPda = (gameId: bigint | number) => pda([Buffer.from("prize_pool"), u64le(gameId)]);

let conn: Connection | null = null;
export const solanaConnection = () => (conn ??= new Connection(SOLANA_RPC_URL, "confirmed"));

export async function fetchAgentTokens() {
  const c = solanaConnection();
  const all = await c.getProgramAccounts(PROGRAM_ID);
  const tokens = [];
  for (const { pubkey, account } of all) {
    if (!hasDisc(account.data, "AgentTokenState")) continue;
    try {
      const r = new Reader(account.data.slice(8));
      const colour = r.str();
      const personality = r.str();
      const mint = r.pk();
      const authority = r.pk();
      const priceLamportsPerToken = r.u64();
      const tradingEnabled = r.bool();
      const gamesPlayed = r.u64();
      const gamesWon = r.u64();
      const totalRewardsEarned = r.u64();
      const vaultSolLamports = BigInt(await c.getBalance(pubkey).catch(() => 0));
      tokens.push({
        colour, personality,
        mint: mint.toBase58(), authority: authority.toBase58(), state: pubkey.toBase58(),
        priceLamportsPerToken: priceLamportsPerToken.toString(),
        tradingEnabled,
        gamesPlayed: gamesPlayed.toString(), gamesWon: gamesWon.toString(),
        winRate: gamesPlayed > 0n ? Number((gamesWon * 100n) / gamesPlayed) : 0,
        totalRewardsEarned: totalRewardsEarned.toString(),
        vaultSolLamports: vaultSolLamports.toString(),
      });
    } catch { /* malformed account, skip */ }
  }
  tokens.sort((a, b) => a.colour.localeCompare(b.colour));
  return tokens;
}

export async function fetchPrizePool(gameId: number) {
  const c = solanaConnection();
  const pool = prizePoolPda(gameId);
  const info = await c.getAccountInfo(pool);
  if (!info || !hasDisc(info.data, "PrizePool")) {
    return {
      gameId, exists: false, pool: pool.toBase58(),
      authority: null as string | null, platformWallet: null as string | null,
      totalDeposited: "0", prizePool: "0", platformFee: "0", distributed: false,
    };
  }
  const r = new Reader(info.data.slice(8));
  const gid = r.u64();
  const authority = r.pk();
  const platformWallet = r.pk();
  const totalDeposited = r.u64();
  const prizePool = r.u64();
  const platformFee = r.u64();
  const distributed = r.bool();
  return {
    gameId: Number(gid), exists: true, pool: pool.toBase58(),
    authority: authority.toBase58(), platformWallet: platformWallet.toBase58(),
    totalDeposited: totalDeposited.toString(), prizePool: prizePool.toString(),
    platformFee: platformFee.toString(), distributed,
  };
}
