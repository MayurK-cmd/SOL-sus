// Server-side Solana writer for server-run matches (src/server/match.ts). Every instruction comes
// from the tested builders in src/chain/ix.ts.
//
//   start  : register_agent* -> create_game (pinned to one MagicBlock validator) -> create_market*
//            -> delegate_game / delegate_market*                         bets open on the rollup
//   lock   : lock_game (rollup) -> MagicBlock VRF callback picks the Imposter  (bets closed)
//   tick   : record_game_tick (rollup)
//   end    : finish_game -> resolve_market_base* (rollup) -> settle_accounts* (tickets, user markets)
//            -> commit_and_undelegate_game (game + auto markets) -> wait for the base layer
//            -> update_agent*                     bettors then claim_ticket on the base layer
//
// Transactions are packed with several instructions each, so recording a 10-agent match takes
// about a dozen transactions instead of ~65.
//
// DEVNET ONLY and OFF by default: it spends the SOL of the keypair in SOLANA_KEYPAIR /
// SOLANA_KEYPAIR_PATH and only runs with CHAIN_WRITER=1. No HTTP route lets a browser write here.
import { createHash, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import {
  ComputeBudgetProgram, Connection, Keypair, PublicKey, SystemProgram, Transaction, TransactionInstruction,
} from "@solana/web3.js";
import {
  DISC, DLP, NO_IMPOSTER, PROGRAM_ID, VRF_DEFAULT_QUEUE, VRF_EPHEMERAL_QUEUE, decodeGameState, gamePda, ixCommitAndUndelegate,
  ixCreateGame, ixCreateMarket, ixDelegateGame, ixDelegateMarket, ixFinishGame, ixLockGame, ixRecordTick, ixRegisterAgent,
  ixResolveMarket, ixSettleAccounts, ixUpdateAgent, marketPda,
} from "~/chain/ix";
import { DEFAULT_VALIDATOR, rollupFor, validatorUrl } from "~/chain/magicblock";

const BASE_RPC = process.env.SOLANA_RPC_URL ?? process.env.NEXT_PUBLIC_SOLANA_RPC_URL ?? "https://rpc.magicblock.app/devnet";
/** MAGICBLOCK_VALIDATOR=any leaves the choice to MagicBlock (not recommended: tickets must share the game's rollup). */
const PIN = process.env.MAGICBLOCK_VALIDATOR === "any" ? PublicKey.default : DEFAULT_VALIDATOR;
const MAX_TX_BYTES = 1232;

const disc = (n: string) => createHash("sha256").update(`global:${n}`).digest().subarray(0, 8);
const u64 = (v: bigint | number) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(v)); return b; };
const u8 = (v: number) => Buffer.from([v]);
const str = (s: string) => { const d = Buffer.from(s, "utf8"); const l = Buffer.alloc(4); l.writeUInt32LE(d.length); return Buffer.concat([l, d]); };
const pda = (seeds: (Buffer | Uint8Array)[], program = PROGRAM_ID) => PublicKey.findProgramAddressSync(seeds, program)[0];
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

export const chainEnabled = () => process.env.CHAIN_WRITER === "1";

let kp: Keypair | null = null;
function keypair(): Keypair {
  if (kp) return kp;
  const raw = process.env.SOLANA_KEYPAIR ?? readFileSync((process.env.SOLANA_KEYPAIR_PATH ?? `${homedir()}/.config/solana/id.json`), "utf8");
  return (kp = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(raw))));
}
const meta = (pubkey: PublicKey, isSigner: boolean, isWritable: boolean) => ({ pubkey, isSigner, isWritable });
const ix = (keys: ReturnType<typeof meta>[], data: Buffer) => new TransactionInstruction({ programId: PROGRAM_ID, keys, data });

async function send(conn: Connection, ...ixs: TransactionInstruction[]): Promise<string> {
  const k = keypair();
  const tx = new Transaction().add(...ixs);
  tx.feePayer = k.publicKey;
  const { blockhash, lastValidBlockHeight } = await conn.getLatestBlockhash();
  tx.recentBlockhash = blockhash;
  tx.sign(k);
  const sig = await conn.sendRawTransaction(tx.serialize(), { skipPreflight: false });
  const res = await conn.confirmTransaction({ signature: sig, blockhash, lastValidBlockHeight }, "confirmed");
  if (res.value.err) throw new Error(`transaction ${sig} failed: ${JSON.stringify(res.value.err)}`);
  return sig;
}

/** Fits a transaction under the 1232-byte packet limit? (checked on the unsigned message) */
function fits(ixs: TransactionInstruction[]): boolean {
  const tx = new Transaction().add(ComputeBudgetProgram.setComputeUnitLimit({ units: 1_400_000 }), ...ixs);
  tx.feePayer = keypair().publicKey;
  tx.recentBlockhash = PublicKey.default.toBase58();
  try {
    return tx.serializeMessage().length + 1 + 64 <= MAX_TX_BYTES;
  } catch {
    return false;
  }
}

/** Send instructions in as few transactions as fit (in order, at most `maxPerTx` each). */
async function sendPacked(conn: Connection, ixs: TransactionInstruction[], maxPerTx = 8): Promise<number> {
  let sent = 0;
  let batch: TransactionInstruction[] = [];
  const flush = async () => {
    if (!batch.length) return;
    await send(conn, ComputeBudgetProgram.setComputeUnitLimit({ units: 1_400_000 }), ...batch);
    sent++;
    batch = [];
  };
  for (const i of ixs) {
    if (batch.length >= maxPerTx || !fits([...batch, i])) await flush();
    batch.push(i);
  }
  await flush();
  return sent;
}

interface ActiveGame {
  id: number;
  conn: Connection;
  er: Connection;
  erUrl: string;
  delegated: boolean;
  validator: string;
  markets: Record<string, number>;
  colours: string[];
}
const games = new Map<number, ActiveGame>();

/** The match this server is writing, so the betting page can find live markets on the rollup. */
export function activeGame(gameId?: number) {
  const g = gameId != null ? games.get(gameId) : [...games.values()].sort((a, b) => b.id - a.id)[0];
  if (!g) return null;
  const markets = Object.entries(g.markets).map(([question, index]) => ({
    index,
    question,
    pubkey: marketPda(g.id, index).toBase58(),
  }));
  return { gameId: g.id, erUrl: g.erUrl, baseUrl: BASE_RPC, delegated: g.delegated, validator: g.validator, markets };
}

export async function startOnChain(colours: string[], gameHashHex: string) {
  const k = keypair();
  const conn = new Connection(BASE_RPC, "confirmed");
  const id = Math.floor(Date.now() / 1000);
  const log: string[] = [];
  let txs = 0;

  // register_agent is init_if_needed and admin-only. Agent stats must never stop a match from being
  // recorded, so a failed batch is logged and skipped (re-run scripts/init-config.ts if every match logs it).
  try {
    txs += await sendPacked(conn, colours.map((c) => ixRegisterAgent(k.publicKey, c)), 5);
  } catch (e) {
    log.push(`register agents failed: ${e instanceof Error ? e.message : e}`);
  }

  const markets: Record<string, number> = { CREW_WINS: 1 };
  const questions: [number, string][] = [[1, "Will the Crew win?"]];
  let idx = 1;
  for (const c of colours) {
    markets[`${c}_IS_IMPOSTER`] = ++idx;
    questions.push([idx, `Is ${c} the Imposter?`]);
    markets[`${c}_SURVIVES`] = ++idx;
    questions.push([idx, `Will ${c} survive?`]);
  }
  // create_game first (markets do not depend on it on-chain, but bets do)
  txs += await sendPacked(conn, [
    ixCreateGame(k.publicKey, id, gameHashHex, colours, PIN),
    ...questions.map(([i, q]) => ixCreateMarket(k.publicKey, id, i, q)),
  ]);
  log.push(`game ${id} + ${questions.length} markets created`);

  let erUrl = BASE_RPC;
  let delegated = false;
  const validator = PIN.equals(PublicKey.default) ? "any" : PIN.toBase58();
  try {
    txs += await sendPacked(conn, [ixDelegateGame(k.publicKey, id), ...questions.map(([i]) => ixDelegateMarket(k.publicKey, id, i))], 4);
    // Confirm with the router which rollup holds the game (falls back to the pinned validator's URL).
    erUrl = (await rollupFor(gamePda(id)).catch(() => null)) ?? (await validatorUrl(PIN));
    delegated = true;
    log.push(`delegated to MagicBlock rollup ${erUrl} (validator ${validator})`);
  } catch (e) {
    log.push(`delegation failed (continuing on base layer): ${e instanceof Error ? e.message : e}`);
  }
  const er = new Connection(erUrl, "confirmed");
  if (delegated) {
    // The rollup clones a delegated account on first use; wait until it serves the game.
    for (let n = 0; n < 20; n++) {
      const info = await er.getAccountInfo(gamePda(id)).catch(() => null);
      if (info?.owner.equals(PROGRAM_ID)) break;
      await new Promise((r) => setTimeout(r, 500));
    }
  }
  log.push(`game ${id} open for bets on ${delegated ? "the rollup" : "base layer"} (${txs} transactions)`);
  games.set(id, { id, conn, er, erUrl, delegated, validator, markets, colours });
  return { gameId: id, markets, erUrl, delegated, validator, log, transactions: txs };
}

/**
 * Close betting and have MagicBlock VRF pick the Imposter, then wait for the VRF callback and
 * return the picked colour. lock_game goes to the layer that owns the game (the rollup once
 * delegated, with its fee-exempt queue), so no bet can land after it. If no callback arrives in
 * time the request is sent again; lock_game allows that while the game is Locked, and only the
 * first callback counts.
 */
export async function lockOnChain(gameId: number, opts: { timeoutMs?: number; retries?: number } = {}): Promise<string> {
  const g = games.get(gameId);
  if (!g) throw new Error("unknown game");
  const k = keypair();
  const layer = g.delegated ? g.er : g.conn;
  const queue = g.delegated ? VRF_EPHEMERAL_QUEUE : VRF_DEFAULT_QUEUE;
  const timeoutMs = opts.timeoutMs ?? 30_000;
  const retries = opts.retries ?? 2;
  const picked = async (): Promise<string | null> => {
    const info = await layer.getAccountInfo(gamePda(gameId), "confirmed");
    if (!info) return null;
    const gs = decodeGameState(info.data);
    if (gs.status !== "Running" || gs.imposterIndex === NO_IMPOSTER) return null;
    const imposter = gs.agentColours[gs.imposterIndex];
    if (!imposter) throw new Error(`VRF imposter index ${gs.imposterIndex} out of range`);
    return imposter;
  };
  for (let attempt = 0; attempt <= retries; attempt++) {
    // a late callback may have landed since the last poll; re-requesting would then fail (game Running)
    const already = attempt > 0 ? await picked() : null;
    if (already) return already;
    await send(layer, ixLockGame(k.publicKey, gameId, randomBytes(32), queue));
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 500));
      const p = await picked();
      if (p) return p;
    }
  }
  throw new Error(`no VRF callback after ${retries + 1} requests`);
}

export async function tickOnChain(gameId: number, type: string, agent: string, data: unknown) {
  const g = games.get(gameId);
  if (!g) throw new Error("unknown game");
  return send(g.delegated ? g.er : g.conn, ixRecordTick(keypair().publicKey, gameId, type, agent, JSON.stringify(data ?? {})));
}

/**
 * Tickets and user-created markets delegated for this game, found from the base-layer history of
 * the game account: delegate_ticket and delegate_market both pass it, so their transactions list
 * the account they delegated (index 3 of the #[delegate] account list). Only accounts still owned
 * by the delegation program are returned.
 */
async function delegatedExtras(g: ActiveGame): Promise<PublicKey[]> {
  const want = new Set<string>([DISC.delegate_ticket, DISC.delegate_market]);
  const auto = new Set(Object.values(g.markets).map((i) => marketPda(g.id, i).toBase58()));
  const found = new Set<string>();
  let before: string | undefined;
  for (let page = 0; page < 10; page++) {
    const sigs = await g.conn.getSignaturesForAddress(gamePda(g.id), { before, limit: 1000 });
    if (!sigs.length) break;
    before = sigs[sigs.length - 1].signature;
    const ok = sigs.filter((s) => !s.err).map((s) => s.signature);
    for (let i = 0; i < ok.length; i += 50) {
      const txs = await g.conn.getTransactions(ok.slice(i, i + 50), { maxSupportedTransactionVersion: 0 });
      for (const tx of txs) {
        if (!tx) continue;
        const keys = tx.transaction.message.getAccountKeys({ accountKeysFromLookups: tx.meta?.loadedAddresses });
        for (const ci of tx.transaction.message.compiledInstructions) {
          if (!keys.get(ci.programIdIndex)?.equals(PROGRAM_ID)) continue;
          if (!want.has(Buffer.from(ci.data.subarray(0, 8)).toString("hex"))) continue;
          const target = keys.get(ci.accountKeyIndexes[3]);
          if (target && !auto.has(target.toBase58())) found.add(target.toBase58());
        }
      }
    }
    if (sigs.length < 1000) break;
  }
  const list = [...found].map((s) => new PublicKey(s));
  const infos = list.length ? await g.conn.getMultipleAccountsInfo(list) : [];
  return list.filter((_, i) => infos[i]?.owner.equals(DLP));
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

const INTENT_TOO_LARGE = /0xa0000002/i;

/** commit_and_undelegate `accounts` via settle_accounts, halving a chunk the validator finds too large. */
async function settleChunked(er: Connection, k: Keypair, gameId: number, accounts: PublicKey[], size = 8): Promise<number> {
  let done = 0;
  for (let i = 0; i < accounts.length; ) {
    const chunk = accounts.slice(i, i + size);
    try {
      await send(er, ixSettleAccounts(k.publicKey, gameId, chunk));
    } catch (e) {
      if (size > 1 && INTENT_TOO_LARGE.test(String(e instanceof Error ? e.message : e))) {
        size = Math.max(1, size >> 1);
        continue;
      }
      throw e;
    }
    i += chunk.length;
    done += chunk.length;
  }
  return done;
}

export async function endOnChain(
  gameId: number,
  winner: "CREW" | "IMPOSTER",
  imposter: string,
  alive: string[],
  replayHashHex: string,
) {
  const g = games.get(gameId);
  if (!g) throw new Error("unknown game");
  const k = keypair();
  const layer = g.delegated ? g.er : g.conn;
  const outcomes = new Map<number, boolean>();
  outcomes.set(g.markets.CREW_WINS, winner === "CREW");
  for (const c of g.colours) {
    outcomes.set(g.markets[`${c}_IS_IMPOSTER`], c === imposter);
    outcomes.set(g.markets[`${c}_SURVIVES`], alive.includes(c));
  }
  const indices = [...outcomes.keys()].sort((a, b) => a - b);

  // finish_game carries the replay hash, so the hash on chain is the one the downloaded replay
  // hashes to (src/chain/replay.ts); the program rejects any Imposter but the VRF pick.
  await send(layer, ixFinishGame(k.publicKey, gameId, imposter, winner, indices.map((i) => outcomes.get(i)!), replayHashHex));
  // Resolve the auto markets where they live (on the rollup while delegated: fast and free).
  await sendPacked(layer, indices.map((i) => ixResolveMarket(k.publicKey, gameId, i, outcomes.get(i)!)));

  let settled = 0;
  if (g.delegated) {
    // Tickets and user markets first, in transaction-sized chunks, then the game with the auto
    // markets. Committing the tickets before the markets they paid into lets the validator's fee
    // vault net the lamports out (the market side of each bet settles after the ticket side).
    // The validator caps the size of one commit intent (custom error 0xA0000002,
    // INTENT_TOO_LARGE_ERR): the game with all nine auto markets is already over it. So every
    // ticket and market goes through settle_accounts in chunks that halve until they fit, and
    // the game commits on its own.
    const extras = await delegatedExtras(g);
    settled = await settleChunked(g.er, k, gameId, extras);
    await settleChunked(g.er, k, gameId, indices.map((i) => marketPda(gameId, i)));
    await send(g.er, ixCommitAndUndelegate(k.publicKey, gameId, []));

    // wait for the GameState to be owned by the program on the base layer again
    let back = false;
    for (let n = 0; n < 90 && !back; n++) {
      const info = await g.conn.getAccountInfo(gamePda(gameId));
      back = !!info && info.owner.equals(PROGRAM_ID);
      if (!back) await new Promise((r) => setTimeout(r, 1000));
    }
    if (!back) throw new Error("GameState did not return to base layer within 90s");
  }

  // Per-colour records: a colour won if its side won the match. Best effort.
  let agentsUpdated = 0;
  try {
    await sendPacked(g.conn, g.colours.map((c) => ixUpdateAgent(k.publicKey, c, winner === "CREW" ? c !== imposter : c === imposter)));
    agentsUpdated = g.colours.length;
  } catch { /* stats are best-effort */ }

  const prizeNote = await distributeWinnerPrize(gameId, winner, imposter, g.conn).catch(
    (e) => `prize distribution skipped: ${e instanceof Error ? e.message : String(e)}`,
  );
  games.delete(gameId);
  return { resolved: indices.length, settled, agentsUpdated, replayHash: replayHashHex, erUrl: g.erUrl, delegated: g.delegated, prizeNote };
}
