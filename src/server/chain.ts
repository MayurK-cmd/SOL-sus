// Server-side Solana writer: the web game's counterpart of the original Python integration.
// Sequence (identical to SolanaGameIntegration):
//   start : register_agent* -> create_game -> create_market* -> delegate_game/market -> start_game
//   tick  : record_game_tick (ER)
//   end   : finish_game (ER) -> commit_and_undelegate_game (ER) -> wait base layer -> resolve_market_base*
//
// DEVNET ONLY and OFF by default: it spends the SOL of the keypair in SOLANA_KEYPAIR / SOLANA_KEYPAIR_PATH,
// so it only runs when CHAIN_WRITER=1 (and requires CHAIN_API_KEY if set). Not exercised against a live
// validator in this repo's tests — see README.md.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import {
  ComputeBudgetProgram, Connection, Keypair, PublicKey, SystemProgram, Transaction, TransactionExpiredBlockheightExceededError,
  TransactionInstruction,
} from "@solana/web3.js";

const PROGRAM_ID = new PublicKey(process.env.NEXT_PUBLIC_SOLSUS_PROGRAM_ID ?? "697ryVYkNu6b3ka8mgVdRy7aGrqPFVWQeaLef5M9eSPB");
const BASE_RPC = process.env.SOLANA_RPC_URL ?? process.env.NEXT_PUBLIC_SOLANA_RPC_URL ?? "https://rpc.magicblock.app/devnet";
const ROUTER = process.env.MAGICBLOCK_ROUTER_URL ?? "https://devnet-router.magicblock.app/";
const DLP = new PublicKey("DELeGGvXpWV2fqJUhqcF5ZSYMS4JTLjteaAMARRSaeSh");
const MAGIC_PROGRAM = new PublicKey("Magic11111111111111111111111111111111111111");
const MAGIC_CONTEXT = new PublicKey("MagicContext1111111111111111111111111111111");

const disc = (n: string) => createHash("sha256").update(`global:${n}`).digest().subarray(0, 8);
const u64 = (v: bigint | number) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(v)); return b; };
const u8 = (v: number) => Buffer.from([v]);
const bool = (v: boolean) => Buffer.from([v ? 1 : 0]);
const str = (s: string) => { const d = Buffer.from(s, "utf8"); const l = Buffer.alloc(4); l.writeUInt32LE(d.length); return Buffer.concat([l, d]); };
const vec = (items: Buffer[]) => { const l = Buffer.alloc(4); l.writeUInt32LE(items.length); return Buffer.concat([l, ...items]); };

const pda = (seeds: (Buffer | Uint8Array)[], program = PROGRAM_ID) => PublicKey.findProgramAddressSync(seeds, program)[0];
const agentPda = (c: string) => pda([Buffer.from("agent"), Buffer.from(c)]);
const agentTokenStatePda = (c: string) => pda([Buffer.from("agent_token"), Buffer.from(c)]);
const prizePoolPda = (id: bigint | number) => pda([Buffer.from("prize_pool"), u64(id)]);
const readStrLen = (d: Buffer, o: number) => d.readUInt32LE(o);
// AgentTokenState layout: [8 disc][colour str][personality str][mint 32]...
function mintOfAgentTokenState(data: Buffer): PublicKey {
  let o = 8;
  o += 4 + readStrLen(data, o);
  o += 4 + readStrLen(data, o);
  return new PublicKey(data.subarray(o, o + 32));
}
const gamePda = (id: bigint | number) => pda([Buffer.from("game"), u64(id)]);
const marketPda = (id: bigint | number, i: number) => pda([Buffer.from("market"), u64(id), u8(i)]);

export const chainEnabled = () => process.env.CHAIN_WRITER === "1";

let kp: Keypair | null = null;
function keypair(): Keypair {
  if (kp) return kp;
  const raw = process.env.SOLANA_KEYPAIR ?? readFileSync((process.env.SOLANA_KEYPAIR_PATH ?? `${homedir()}/.config/solana/id.json`), "utf8");
  return (kp = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(raw))));
}

const meta = (pubkey: PublicKey, isSigner: boolean, isWritable: boolean) => ({ pubkey, isSigner, isWritable });

// Base-layer devnet drops fee-less transactions when it is busy; rollups need no priority fee.
const PRIORITY_MICRO_LAMPORTS = Number(process.env.SOLANA_PRIORITY_MICRO_LAMPORTS ?? 20_000);
const isBaseLayer = (conn: Connection) => conn.rpcEndpoint === BASE_RPC;

async function send(conn: Connection, ix: TransactionInstruction): Promise<string> {
  const k = keypair();
  for (let attempt = 1; ; attempt++) {
    const tx = new Transaction();
    if (isBaseLayer(conn) && PRIORITY_MICRO_LAMPORTS > 0) tx.add(ComputeBudgetProgram.setComputeUnitPrice({ microLamports: PRIORITY_MICRO_LAMPORTS }));
    tx.add(ix);
    tx.feePayer = k.publicKey;
    const { blockhash, lastValidBlockHeight } = await conn.getLatestBlockhash();
    tx.recentBlockhash = blockhash;
    tx.sign(k);
    const sig = await conn.sendRawTransaction(tx.serialize(), { skipPreflight: false });
    try {
      const confirmation = await conn.confirmTransaction({ signature: sig, blockhash, lastValidBlockHeight }, "confirmed");
      if (confirmation.value.err) throw new Error(`Solana transaction ${sig} failed: ${JSON.stringify(confirmation.value.err)}`);
      return sig;
    } catch (e) {
      // An expired blockhash means the transaction never landed, so resending it is safe.
      if (attempt < 3 && e instanceof TransactionExpiredBlockheightExceededError) continue;
      throw e;
    }
  }
}
const ix = (keys: ReturnType<typeof meta>[], data: Buffer) => new TransactionInstruction({ programId: PROGRAM_ID, keys, data });

/** Accounts generated by the program's #[delegate] macro: buffer, record, metadata, <pda>, payer, owner_program, delegation_program, system_program. */
function delegateKeys(target: PublicKey) {
  return [
    meta(pda([Buffer.from("buffer"), target.toBuffer()]), false, true),
    meta(pda([Buffer.from("delegation"), target.toBuffer()], DLP), false, true),
    meta(pda([Buffer.from("delegation-metadata"), target.toBuffer()], DLP), false, true),
    meta(target, false, true),
    meta(keypair().publicKey, true, true),
    meta(PROGRAM_ID, false, false),
    meta(DLP, false, false),
    meta(SystemProgram.programId, false, false),
  ];
}

interface ActiveGame { id: number; conn: Connection; er: Connection; markets: Record<string, number>; colours: string[]; delegated: boolean }
const games = new Map<number, ActiveGame>();

/**
 * Rollup endpoint of a delegated account, from the Magic Router's JSON-RPC getDelegationStatus.
 * Retries briefly: the router can take a moment to see a fresh delegation. Throws instead of
 * falling back to the base layer, where every write to the delegated account would fail.
 */
async function erEndpoint(target: PublicKey): Promise<string> {
  let last = "no answer";
  for (let attempt = 0; attempt < 10; attempt++) {
    try {
      const r = await fetch(ROUTER, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getDelegationStatus", params: [target.toBase58()] }),
        signal: AbortSignal.timeout(5000),
      });
      const j = (await r.json()) as { result?: { isDelegated?: boolean; fqdn?: string }; error?: { message?: string } };
      if (j.result?.isDelegated && j.result.fqdn) return j.result.fqdn.replace(/\/+$/, "");
      last = j.error?.message ?? JSON.stringify(j.result ?? j);
    } catch (e) {
      last = e instanceof Error ? e.message : String(e);
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error(`Magic Router has no rollup for ${target.toBase58()}: ${last}`);
}

export async function startOnChain(colours: string[], gameHashHex: string) {
  const k = keypair();
  const conn = new Connection(BASE_RPC, "confirmed");
  const id = Math.floor(Date.now() / 1000);
  const log: string[] = [];

  for (const c of colours) {
    try {
      await send(conn, ix([meta(agentPda(c), false, true), meta(k.publicKey, true, true), meta(SystemProgram.programId, false, false)], Buffer.concat([disc("register_agent"), str(c)])));
    } catch { /* already registered */ }
  }
  const hash = Buffer.alloc(32);
  Buffer.from(gameHashHex.slice(0, 64), "hex").copy(hash);
  await send(conn, ix([meta(gamePda(id), false, true), meta(k.publicKey, true, true), meta(SystemProgram.programId, false, false)],
    Buffer.concat([disc("create_game"), u64(id), hash, vec(colours.map(str))])));
  log.push(`game ${id} created`);

  const markets: Record<string, number> = {};
  let idx = 0;
  const mk = async (key: string, q: string) => {
    idx++;
    markets[key] = idx;
    await send(conn, ix([meta(marketPda(id, idx), false, true), meta(k.publicKey, true, true), meta(SystemProgram.programId, false, false)],
      Buffer.concat([disc("create_market"), u64(id), u8(idx), str(q)])));
  };
  await mk("CREW_WINS", "Will the Crew win?");
  for (const c of colours) {
    await mk(`${c}_IS_IMPOSTER`, `Is ${c} the Imposter?`);
    await mk(`${c}_SURVIVES`, `Will ${c} survive?`);
  }
  log.push(`${idx} markets created`);

  // start_game runs on the base layer before delegation: once delegated, the base-layer
  // GameState is owned by the delegation program and the program rejects it.
  await send(conn, ix([meta(gamePda(id), false, true), meta(k.publicKey, true, false)], Buffer.concat([disc("start_game"), u64(id)])));

  // Only the GameState goes to the rollup, where ticks and finish_game run. Markets stay on the
  // base layer (place_bet is closed for these markets) and resolve there once the game is back:
  // committing the game together with every market exceeds MagicBlock's commit-intent size
  // limit (custom error 0xA0000002) and would leave the match stuck on the rollup.
  let erUrl = BASE_RPC;
  let delegated = false;
  try {
    await send(conn, ix(delegateKeys(gamePda(id)), Buffer.concat([disc("delegate_game"), u64(id)])));
    delegated = true;
    erUrl = await erEndpoint(gamePda(id));
    log.push(`delegated to ER ${erUrl}`);
  } catch (e) {
    log.push(`delegation failed (continuing on base layer): ${e instanceof Error ? e.message : e}`);
  }
  games.set(id, { id, conn, er: new Connection(erUrl, "confirmed"), markets, colours, delegated });
  return { gameId: id, markets, erUrl, delegated, log };
}

export async function tickOnChain(gameId: number, type: string, agent: string, data: unknown) {
  const g = games.get(gameId);
  if (!g) throw new Error("unknown game");
  return send(g.er, ix([meta(gamePda(gameId), false, true), meta(keypair().publicKey, true, false)],
    Buffer.concat([disc("record_game_tick"), u64(gameId), str(type), str(agent), str(JSON.stringify(data ?? {}))])));
}

/**
 * Best-effort prize payout after settlement: if a prize pool exists for this
 * game, is undistributed with a funded prize portion, and the winner is the
 * imposter (single winning colour), distribute 100% to that agent's token.
 * Crew wins have no single token — the pool authority distributes manually
 * via /trade. Any failure is reported, never thrown (game already settled).
 */
async function distributeWinnerPrize(gameId: number, winner: "CREW" | "IMPOSTER", imposter: string, conn: Connection): Promise<string> {
  if (winner !== "IMPOSTER") return "crew win: distribute prizes manually via /trade";
  const k = keypair();
  const poolpk = prizePoolPda(gameId);
  const poolInfo = await conn.getAccountInfo(poolpk);
  if (!poolInfo) return "no prize pool for this game";
  const prizeAmount = poolInfo.data.readBigUInt64LE(80); // 8 disc + 8 game + 32 authority + 32 platform
  const distributed = poolInfo.data[104] !== 0;
  if (distributed) return "prize pool already distributed";
  if (prizeAmount === 0n) return "prize pool has no funds";
  // Pool authority must be the server signer to call distribute (has_one).
  const poolAuthority = new PublicKey(poolInfo.data.subarray(16, 48));
  if (!poolAuthority.equals(k.publicKey)) return "prize pool authority is not the chain writer; distribute via /trade";
  const statepk = agentTokenStatePda(imposter);
  const stateInfo = await conn.getAccountInfo(statepk);
  if (!stateInfo) return `no agent token created for ${imposter} yet`;
  const mint = mintOfAgentTokenState(Buffer.from(stateInfo.data));
  const rewardpk = pda([Buffer.from("prize_reward"), poolpk.toBuffer(), mint.toBuffer()]);
  const pcts = Buffer.concat([Buffer.from([1, 0, 0, 0]), Buffer.from([100])]);
  // TokenReward pots are created first (amount derived on-chain), then distributed.
  await send(conn, ix(
    [
      meta(poolpk, false, false),
      meta(statepk, false, false),
      meta(rewardpk, false, true),
      meta(k.publicKey, true, true),
      meta(SystemProgram.programId, false, false),
    ],
    Buffer.concat([disc("create_token_reward"), u64(gameId), str(imposter), u8(100)]),
  ));
  await send(conn, ix(
    [
      meta(poolpk, false, true),
      meta(k.publicKey, true, true),
      meta(SystemProgram.programId, false, false),
      meta(statepk, false, true),
      meta(rewardpk, false, true),
    ],
    Buffer.concat([disc("distribute_prize_rewards"), u64(gameId), pcts]),
  ));
  return `prize distributed 100% to ${imposter} agent token`;
}

export async function endOnChain(gameId: number, winner: "CREW" | "IMPOSTER", imposter: string, alive: string[]) {
  const g = games.get(gameId);
  if (!g) throw new Error("unknown game");
  const k = keypair();
  const outcomes = new Map<number, boolean>();
  outcomes.set(g.markets.CREW_WINS, winner === "CREW");
  for (const c of g.colours) {
    outcomes.set(g.markets[`${c}_IS_IMPOSTER`], c === imposter);
    outcomes.set(g.markets[`${c}_SURVIVES`], alive.includes(c));
  }
  const indices = [...outcomes.keys()].sort((a, b) => a - b);

  await send(g.er, ix([meta(gamePda(gameId), false, true), meta(k.publicKey, true, false)],
    Buffer.concat([disc("finish_game"), u64(gameId), str(imposter), str(winner), vec(indices.map((i) => bool(outcomes.get(i)!)))])));
  let commitSig: string | null = null;
  if (g.delegated) {
    commitSig = await send(g.er, ix([
      meta(k.publicKey, true, true), meta(gamePda(gameId), false, true), meta(MAGIC_PROGRAM, false, false), meta(MAGIC_CONTEXT, false, true),
    ], disc("commit_and_undelegate_game")));

    // wait for the GameState to be owned by the program on the base layer again
    let back = false;
    for (let n = 0; n < 90 && !back; n++) {
      const info = await g.conn.getAccountInfo(gamePda(gameId));
      back = !!info && info.owner.equals(PROGRAM_ID);
      if (!back) await new Promise((r) => setTimeout(r, 1000));
    }
    if (!back) throw new Error("GameState did not return to base layer within 90s");
  }
  for (const i of indices) {
    await send(g.conn, ix([meta(gamePda(gameId), false, false), meta(marketPda(gameId, i), false, true), meta(k.publicKey, true, false)],
      Buffer.concat([disc("resolve_market_base"), u64(gameId), u8(i), bool(outcomes.get(i)!)])));
  }
  const prizeNote = await distributeWinnerPrize(gameId, winner, imposter, g.conn).catch(
    (e) => `prize distribution skipped: ${e instanceof Error ? e.message : String(e)}`,
  );
  games.delete(gameId);
  return { resolved: indices.length, prizeNote, commitSig };
}
