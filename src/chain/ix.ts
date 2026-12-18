// Instruction builders, PDA helpers and account decoders for the on-chain program.
//
// The web client does not ship an Anchor IDL: every instruction is Borsh-encoded here by hand and
// every account list mirrors the `#[derive(Accounts)]` struct in
// contracts/solsus-solana/programs/solsus-solana/src/lib.rs field for field.
// scripts/chain-encoding-test.ts recomputes the discriminators and compares the encoded bytes with
// the program's own `InstructionData` output, so drift between client and program fails a test.
//
// This module runs in the browser and on the server, so it keeps no Node-only imports.
import { PublicKey, SystemProgram, TransactionInstruction } from "@solana/web3.js";
import { Buffer } from "buffer";

export const PROGRAM_ID = new PublicKey(
  process.env.NEXT_PUBLIC_SOLSUS_PROGRAM_ID ?? "697ryVYkNu6b3ka8mgVdRy7aGrqPFVWQeaLef5M9eSPB",
);
export const RPC_URL = process.env.NEXT_PUBLIC_SOLANA_RPC_URL ?? "https://rpc.magicblock.app/devnet";
export const LAMPORTS_PER_SOL = 1_000_000_000;

export const DLP = new PublicKey("DELeGGvXpWV2fqJUhqcF5ZSYMS4JTLjteaAMARRSaeSh");
export const MAGIC_PROGRAM = new PublicKey("Magic11111111111111111111111111111111111111");
export const MAGIC_CONTEXT = new PublicKey("MagicContext1111111111111111111111111111111");
export const BPF_UPGRADEABLE_LOADER = new PublicKey("BPFLoaderUpgradeab1e11111111111111111111111");

/** MagicBlock session keys program (gpl_session); bets may be signed by a session key it issued. */
export const SESSION_PROGRAM_ID = new PublicKey("KeyspM2ssCJbqUhQ4k7sveSiY4WjnYsrXkC8oDbwde5");

// MagicBlock VRF (ephemeral-vrf-sdk consts)
export const VRF_PROGRAM_ID = new PublicKey("Vrf1RNUjXmQGjmQrQLvJHs9SNkvDJEsRVFPkfSQUwGz");
/** Base-layer oracle queue (devnet and mainnet). Requests here cost 0.0005 SOL. */
export const VRF_DEFAULT_QUEUE = new PublicKey("Cuj97ggrhhidhbu39TijNVqE74xvKJ69gDervRUXAxGh");
/** Oracle queue delegated to the ephemeral rollup; use it for requests sent to the rollup (fee-exempt). */
export const VRF_EPHEMERAL_QUEUE = new PublicKey("5hBR571xnXppuCPveTrctfTU7tJLSN94nq7kv7FRK5Tc");
export const SLOT_HASHES = new PublicKey("SysvarS1otHashes111111111111111111111111111");
/** GameState.imposter_index before VRF has picked the Imposter; mirrors NO_IMPOSTER in lib.rs. */
export const NO_IMPOSTER = 255;
export const GAME_STATUS = ["Created", "Running", "Finished", "Locked", "Cancelled"] as const;
export type GameStatus = (typeof GAME_STATUS)[number];

/** Market indices below this are reserved for the server (admin); mirrors USER_MARKET_START in lib.rs. */
export const USER_MARKET_START = 128;
/** Markets one ticket can bet on; mirrors MAX_POSITIONS in lib.rs. */
export const MAX_POSITIONS = 8;
/** A game that never finished can be cancelled by anyone this long after create_game. */
export const CANCEL_AFTER_SECS = 6 * 60 * 60;

/**
 * Anchor discriminators: the first 8 bytes of sha256("global:<instruction>").
 * Precomputed so the module stays synchronous and browser-safe;
 * scripts/chain-encoding-test.ts re-derives them from sha256 and fails if one is wrong.
 */
export const DISC = {
  register_agent: "879d42c30271af1e",
  update_agent: "5502b209778b66a4",
  create_game: "7c454b42b8dc48ce",
  delegate_game: "74b7466b70df7ad2",
  lock_game: "2d0edc43fb7621a8",
  callback_pick_imposter: "24a7a18078fc5c6c",
  record_game_tick: "d7d39becd57393eb",
  create_market: "67e261ebc8bcfbfe",
  delegate_market: "df7d6e9463b08f48",
  place_bet: "de3e43dc3fa67e21",
  finish_game: "a878567140740292",
  commit_and_undelegate_game: "6d63bc09c62c5997",
  resolve_market_base: "53b106f772e4c823",
  open_ticket: "9a78a6459b6f1bcf",
  delegate_ticket: "c3034e4080ebd1ab",
  settle_accounts: "baac62e70da2159d",
  claim_ticket: "7ae590a72a7110dc",
  cancel_game: "79c29a7667eb9534",
  initialize_config: "d07f1501c2bec446",
  set_admin: "fba300345bc2bb5c",
} as const;

/** Account discriminators, same recipe with "account:<name>". */
export const ACCOUNT_DISC = {
  AgentStats: "2bc01a70a2b04da4",
  GameState: "905ed0acf8638678",
  MarketState: "007d7bd75f60a4c2",
  Ticket: "29e418a54e5aebc8",
  Config: "9b0caae01efacc82",
  // sha256("account:SessionTokenV2")[..8]: a public Anchor discriminator, not a credential
  SessionTokenV2: "b20355fe0d748029", // ggignore
} as const;

/** gpl_session (MagicBlock session keys) instructions, same Anchor recipe. */
export const SESSION_DISC = {
  create_session_v2: "dfe96c0741c2eb26",
  revoke_session_v2: "d33b7dbc2b9b0866",
} as const;

export type IxName = keyof typeof DISC;
export type AccountName = keyof typeof ACCOUNT_DISC;

const hexToBytes = (hex: string) => Uint8Array.from(hex.match(/../g)!.map((h) => parseInt(h, 16)));
export const disc = (name: IxName) => hexToBytes(DISC[name]);
export const accountDisc = (name: AccountName) => hexToBytes(ACCOUNT_DISC[name]);

export const u8 = (v: number) => Uint8Array.of(v & 0xff);
export const bool = (v: boolean) => Uint8Array.of(v ? 1 : 0);
export function u64le(v: bigint | number): Uint8Array {
  const b = new Uint8Array(8);
  let n = BigInt(v);
  for (let i = 0; i < 8; i++) {
    b[i] = Number(n & 0xffn);
    n >>= 8n;
  }
  return b;
}
export function borshStr(s: string): Uint8Array {
  const d = new TextEncoder().encode(s);
  const out = new Uint8Array(4 + d.length);
  new DataView(out.buffer).setUint32(0, d.length, true);
  out.set(d, 4);
  return out;
}
export function borshVec(items: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(4 + items.reduce((n, i) => n + i.length, 0));
  new DataView(out.buffer).setUint32(0, items.length, true);
  let o = 4;
  for (const i of items) {
    out.set(i, o);
    o += i.length;
  }
  return out;
}
/** 32-byte value from a hex string (shorter input is right-padded, longer is truncated). */
export function hash32(hex: string): Uint8Array {
  const out = new Uint8Array(32);
  const clean = hex.replace(/^0x/, "").slice(0, 64);
  for (let i = 0; i < clean.length / 2; i++) out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  return out;
}
const cat = (...parts: Uint8Array[]) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return Buffer.from(out);
};

// ---- PDAs (seeds mirror lib.rs) ---------------------------------------------
export const pda = (seeds: (Buffer | Uint8Array)[], program = PROGRAM_ID) =>
  PublicKey.findProgramAddressSync(seeds.map((s) => Buffer.from(s)), program)[0];

export const agentPda = (colour: string) => pda([Buffer.from("agent"), Buffer.from(colour)]);
export const gamePda = (gameId: bigint | number) => pda([Buffer.from("game"), u64le(gameId)]);
export const marketPda = (gameId: bigint | number, index: number) => pda([Buffer.from("market"), u64le(gameId), u8(index)]);
/** A bettor's deposit for one game: funded on the base layer, delegated, spent by place_bet. */
export const ticketPda = (gameId: bigint | number, owner: PublicKey) => pda([Buffer.from("ticket"), u64le(gameId), owner.toBytes()]);
/** gpl_session SessionTokenV2 letting `sessionSigner` act for `authority` in this program. */
export const sessionTokenPda = (sessionSigner: PublicKey, authority: PublicKey) =>
  pda([Buffer.from("session_token_v2"), PROGRAM_ID.toBytes(), sessionSigner.toBytes(), authority.toBytes()], SESSION_PROGRAM_ID);
/** Admin config: names the key allowed to create games, agents, agent tokens and prize pools. */
export const configPda = () => pda([Buffer.from("config")]);
/** The upgradeable loader's ProgramData account for this program (holds the upgrade authority). */
export const programDataPda = () => pda([PROGRAM_ID.toBytes()], BPF_UPGRADEABLE_LOADER);
/** This program's VRF requester identity (signs the request; injected by #[vrf]). */
export const vrfProgramIdentityPda = () => pda([Buffer.from("identity")]);
/** Scoped identity the VRF program signs callbacks with (checked by #[vrf_callback]). */
export const vrfCallbackIdentityPda = () => pda([Buffer.from("identity"), PROGRAM_ID.toBytes()], VRF_PROGRAM_ID);

const meta = (pubkey: PublicKey, isSigner: boolean, isWritable: boolean) => ({ pubkey, isSigner, isWritable });
const ix = (keys: ReturnType<typeof meta>[], data: Buffer) => new TransactionInstruction({ programId: PROGRAM_ID, keys, data });
const data = (name: IxName, ...parts: Uint8Array[]) => cat(disc(name), ...parts);

// ---- instructions -----------------------------------------------------------

/** One-time setup; `authority` must be the program's upgrade authority. */
export const ixInitializeConfig = (authority: PublicKey, admin: PublicKey) =>
  ix([meta(configPda(), false, true), meta(authority, true, true), meta(PROGRAM_ID, false, false),
      meta(programDataPda(), false, false), meta(SystemProgram.programId, false, false)],
    data("initialize_config", admin.toBytes()));

export const ixSetAdmin = (admin: PublicKey, newAdmin: PublicKey) =>
  ix([meta(configPda(), false, true), meta(admin, true, false)], data("set_admin", newAdmin.toBytes()));

export const ixRegisterAgent = (authority: PublicKey, colour: string) =>
  ix([meta(agentPda(colour), false, true), meta(authority, true, true), meta(SystemProgram.programId, false, false),
      meta(configPda(), false, false)],
    data("register_agent", borshStr(colour)));

export const ixUpdateAgent = (authority: PublicKey, colour: string, won: boolean) =>
  ix([meta(agentPda(colour), false, true), meta(authority, true, false)],
    data("update_agent", borshStr(colour), bool(won)));

/**
 * `erValidator` pins the game, its markets and every ticket to one MagicBlock validator, so a bet
 * (ticket + market) always runs on a single rollup. PublicKey.default lets MagicBlock choose.
 */
export const ixCreateGame = (
  authority: PublicKey, gameId: number | bigint, gameHashHex: string, colours: string[], erValidator: PublicKey = PublicKey.default,
) =>
  ix([meta(gamePda(gameId), false, true), meta(authority, true, true), meta(SystemProgram.programId, false, false),
      meta(configPda(), false, false)],
    data("create_game", u64le(gameId), hash32(gameHashHex), borshVec(colours.map(borshStr)), erValidator.toBytes()));

export const ixCreateMarket = (authority: PublicKey, gameId: number | bigint, index: number, question: string) =>
  ix([meta(marketPda(gameId, index), false, true), meta(authority, true, true), meta(SystemProgram.programId, false, false),
      meta(configPda(), false, false)],
    data("create_market", u64le(gameId), u8(index), borshStr(question)));

/** Delegation program PDAs for a delegated account (dlp_api::pda; checked by the encoding test). */
export const delegateBufferPda = (target: PublicKey) => pda([Buffer.from("buffer"), target.toBuffer()]);
export const delegationRecordPda = (target: PublicKey) => pda([Buffer.from("delegation"), target.toBuffer()], DLP);
export const delegationMetadataPda = (target: PublicKey) => pda([Buffer.from("delegation-metadata"), target.toBuffer()], DLP);

/**
 * Accounts generated by the program's `#[delegate]` macro: buffer, delegation record and
 * delegation metadata are inserted before the delegated account, then the other declared fields,
 * then owner_program, delegation_program and system_program.
 */
const delegateKeys = (target: PublicKey, payer: PublicKey, extra: ReturnType<typeof meta>[] = []) => [
  meta(delegateBufferPda(target), false, true),
  meta(delegationRecordPda(target), false, true),
  meta(delegationMetadataPda(target), false, true),
  meta(target, false, true),
  meta(payer, true, true),
  ...extra,
  meta(PROGRAM_ID, false, false),
  meta(DLP, false, false),
  meta(SystemProgram.programId, false, false),
];

export const ixDelegateGame = (payer: PublicKey, gameId: number | bigint) =>
  ix(delegateKeys(gamePda(gameId), payer), data("delegate_game", u64le(gameId)));

/** Delegates to the game's pinned validator (read from the game account). */
export const ixDelegateMarket = (payer: PublicKey, gameId: number | bigint, index: number) =>
  ix(delegateKeys(marketPda(gameId, index), payer, [meta(gamePda(gameId), false, false)]),
    data("delegate_market", u64le(gameId), u8(index)));

/**
 * Close betting and request the VRF Imposter pick. `oracleQueue` must match the layer the transaction
 * is sent to: VRF_EPHEMERAL_QUEUE on the rollup, VRF_DEFAULT_QUEUE on the base layer.
 */
export const ixLockGame = (resolver: PublicKey, gameId: number | bigint, callerSeed: Uint8Array, oracleQueue: PublicKey) => {
  if (callerSeed.length !== 32) throw new Error("callerSeed must be 32 bytes");
  return ix([
    meta(resolver, true, true),
    meta(gamePda(gameId), false, true),
    meta(oracleQueue, false, true),
    meta(vrfProgramIdentityPda(), false, false),
    meta(VRF_PROGRAM_ID, false, false),
    meta(SLOT_HASHES, false, false),
    meta(SystemProgram.programId, false, false),
  ], data("lock_game", u64le(gameId), callerSeed));
};

/** Built by the VRF oracle, never by us; here so the encoding test can check the layout. */
export const ixCallbackPickImposter = (gameId: number | bigint, randomness: Uint8Array) =>
  ix([meta(vrfCallbackIdentityPda(), true, false), meta(gamePda(gameId), false, true)], data("callback_pick_imposter", randomness));

export const ixRecordTick = (authority: PublicKey, gameId: number | bigint, type: string, agent: string, json: string) =>
  ix([meta(gamePda(gameId), false, true), meta(authority, true, false)],
    data("record_game_tick", u64le(gameId), borshStr(type), borshStr(agent), borshStr(json)));

export const ixFinishGame = (
  authority: PublicKey,
  gameId: number | bigint,
  imposter: string,
  winner: string,
  outcomes: boolean[],
  replayHashHex: string,
) =>
  ix([meta(gamePda(gameId), false, true), meta(authority, true, false)],
    data("finish_game", u64le(gameId), borshStr(imposter), borshStr(winner), borshVec(outcomes.map(bool)), hash32(replayHashHex)));

/**
 * CommitGame: declared accounts, the macro-appended magic_program and magic_context, then every
 * delegated market and ticket. Committing them in one intent lets the lamports that bets moved
 * between tickets and markets on the rollup settle together.
 */
export const ixCommitAndUndelegate = (payer: PublicKey, gameId: number | bigint, marketIndices: number[], ticketOwners: PublicKey[] = []) =>
  ix([
    meta(payer, true, true),
    meta(gamePda(gameId), false, true),
    meta(MAGIC_PROGRAM, false, false),
    meta(MAGIC_CONTEXT, false, true),
    ...marketIndices.map((i) => meta(marketPda(gameId, i), false, true)),
    ...ticketOwners.map((o) => meta(ticketPda(gameId, o), false, true)),
  ], data("commit_and_undelegate_game"));

/** Resolver any time, anyone CANCEL_AFTER_SECS after create_game; refunds every stake. */
export const ixCancelGame = (caller: PublicKey, gameId: number | bigint) =>
  ix([meta(gamePda(gameId), false, true), meta(caller, true, false)], data("cancel_game", u64le(gameId)));

export const ixResolveMarket = (authority: PublicKey, gameId: number | bigint, index: number, outcome: boolean) =>
  ix([meta(gamePda(gameId), false, false), meta(marketPda(gameId, index), false, true), meta(authority, true, false)],
    data("resolve_market_base", u64le(gameId), u8(index), bool(outcome)));

// ---- betting: tickets + MagicBlock session keys -------------------------------

/** Base layer: create or top up the owner's ticket (only while it is not delegated). */
export const ixOpenTicket = (owner: PublicKey, gameId: number | bigint, lamports: bigint) =>
  ix([meta(ticketPda(gameId, owner), false, true), meta(owner, true, true), meta(gamePda(gameId), false, false),
      meta(SystemProgram.programId, false, false)],
    data("open_ticket", u64le(gameId), u64le(lamports)));

/** Base layer: delegate the owner's ticket to the game's rollup validator. Send with ixOpenTicket. */
export const ixDelegateTicket = (owner: PublicKey, gameId: number | bigint) =>
  ix(delegateKeys(ticketPda(gameId, owner), owner, [meta(gamePda(gameId), false, false)]), data("delegate_ticket", u64le(gameId)));

/**
 * Bet from a ticket, on the rollup once the ticket and market are delegated. `signer` is the owner,
 * or a session key: then pass `withSession` so the SessionTokenV2 is included (an absent optional
 * account is encoded as the program id, Anchor's convention). The signer can be the fee payer:
 * rollup transactions cost nothing.
 */
export const ixPlaceBet = (
  gameId: bigint | number, marketIndex: number, yes: boolean, lamports: bigint,
  owner: PublicKey, signer: PublicKey = owner, withSession = !signer.equals(owner),
) =>
  ix([
    meta(marketPda(gameId, marketIndex), false, true),
    meta(ticketPda(gameId, owner), false, true),
    meta(signer, true, false),
    meta(gamePda(gameId), false, false),
    withSession ? meta(sessionTokenPda(signer, owner), false, false) : meta(PROGRAM_ID, false, false),
  ], data("place_bet", u64le(gameId), u8(marketIndex), bool(yes), u64le(lamports)));

/**
 * Rollup: commit + undelegate tickets and/or markets of a game that is over (anyone can send it),
 * so they can be claimed on the base layer.
 */
export const ixSettleAccounts = (payer: PublicKey, gameId: number | bigint, accounts: PublicKey[]) =>
  ix([meta(payer, true, true), meta(gamePda(gameId), false, false),
      meta(MAGIC_PROGRAM, false, false), meta(MAGIC_CONTEXT, false, true),
      ...accounts.map((a) => meta(a, false, true))],
    data("settle_accounts", u64le(gameId)));

/** Base layer: pay out and close the ticket. `marketIndices` in the ticket's position order. */
export const ixClaimTicket = (gameId: number | bigint, owner: PublicKey, marketIndices: number[]) =>
  ix([meta(gamePda(gameId), false, false), meta(ticketPda(gameId, owner), false, true), meta(owner, false, true),
      ...marketIndices.map((i) => meta(marketPda(gameId, i), false, true))],
    data("claim_ticket", u64le(gameId)));

const optionU64 = (v: bigint | number | null) => (v == null ? Uint8Array.of(0) : cat(Uint8Array.of(1), u64le(v)));
const optionI64 = optionU64; // two's complement little endian is identical for the non-negative timestamps we send
const optionBool = (v: boolean | null) => (v == null ? Uint8Array.of(0) : Uint8Array.of(1, v ? 1 : 0));
const sessionIx = (name: keyof typeof SESSION_DISC, keys: ReturnType<typeof meta>[], ...parts: Uint8Array[]) =>
  new TransactionInstruction({ programId: SESSION_PROGRAM_ID, keys, data: cat(hexToBytes(SESSION_DISC[name]), ...parts) });

/**
 * MagicBlock session key for this program (gpl_session create_session_v2). The wallet signs once
 * as authority and fee payer; `sessionSigner` is a throwaway keypair kept by the page, topped up
 * with `topUpLamports` (it signs base-layer transactions such as settle/claim; rollup ones are free).
 * gpl_session caps validity at one week.
 */
export const ixCreateSession = (sessionSigner: PublicKey, authority: PublicKey, validUntilUnix: number, topUpLamports: bigint | null = null) =>
  sessionIx("create_session_v2", [
    meta(sessionTokenPda(sessionSigner, authority), false, true),
    meta(sessionSigner, true, true),
    meta(authority, true, true),
    meta(authority, true, false),
    meta(PROGRAM_ID, false, false),
    meta(SystemProgram.programId, false, false),
  ], optionBool(topUpLamports != null), optionI64(validUntilUnix), optionU64(topUpLamports));

/** Revoke a session (authority signs while it is still valid; rent goes back to the fee payer). */
export const ixRevokeSession = (sessionSigner: PublicKey, authority: PublicKey) =>
  sessionIx("revoke_session_v2", [
    meta(sessionTokenPda(sessionSigner, authority), false, true),
    meta(authority, false, true),
    // authority is a SystemAccount in the program; it signs as the transaction's fee payer
    meta(authority, false, false),
    meta(SystemProgram.programId, false, false),
  ]);

// ---- Borsh decoding ---------------------------------------------------------

class Reader {
  o = 0;
  constructor(private b: Uint8Array) {}
  private need(n: number) {
    if (this.o + n > this.b.length) throw new Error("account data too short");
  }
  u8() { this.need(1); return this.b[this.o++]; }
  bool() { return this.u8() !== 0; }
  u64(): bigint {
    this.need(8);
    let v = 0n;
    for (let i = 7; i >= 0; i--) v = (v << 8n) | BigInt(this.b[this.o + i]);
    this.o += 8;
    return v;
  }
  str(): string {
    this.need(4);
    const len = this.b[this.o] | (this.b[this.o + 1] << 8) | (this.b[this.o + 2] << 16) | (this.b[this.o + 3] << 24);
    this.o += 4;
    this.need(len);
    const s = new TextDecoder().decode(this.b.slice(this.o, this.o + len));
    this.o += len;
    return s;
  }
  pk() { this.need(32); const p = new PublicKey(this.b.slice(this.o, this.o + 32)); this.o += 32; return p; }
  bytes(n: number) { this.need(n); const b = this.b.slice(this.o, this.o + n); this.o += n; return b; }
  u32() { this.need(4); const v = (this.b[this.o] | (this.b[this.o + 1] << 8) | (this.b[this.o + 2] << 16)) + this.b[this.o + 3] * 2 ** 24; this.o += 4; return v; }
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

export function decodeMarket(data: Uint8Array): MarketState {
  const r = new Reader(data.slice(8));
  return { gameId: r.u64(), marketIndex: r.u8(), question: r.str(), yesPool: r.u64(), noPool: r.u64(), resolved: r.bool(), outcome: r.bool() };
}


export interface GameStateView {
  gameId: bigint;
  gameHash: Uint8Array;
  status: GameStatus;
  resolver: PublicKey;
  agentColours: string[];
  imposterColour: string;
  winner: string;
  tickCount: bigint;
  /** Index into agentColours picked by VRF, or NO_IMPOSTER. */
  imposterIndex: number;
  vrfRandomness: Uint8Array;
  /** Validator the game, markets and tickets are delegated to (PublicKey.default = any). */
  erValidator: PublicKey;
  createdAt: number;
}
export function decodeGameState(data: Uint8Array): GameStateView {
  const r = new Reader(data.slice(8));
  const gameId = r.u64();
  const gameHash = r.bytes(32);
  const status = GAME_STATUS[r.u8()] ?? ("Created" as GameStatus);
  const resolver = r.pk();
  const n = r.u32();
  const agentColours = Array.from({ length: n }, () => r.str());
  const imposterColour = r.str();
  const winner = r.str();
  const tickCount = r.u64();
  r.u8(); // bump
  const imposterIndex = r.u8();
  const vrfRandomness = r.bytes(32);
  return {
    gameId, gameHash, status, resolver, agentColours, imposterColour, winner, tickCount, imposterIndex, vrfRandomness,
    erValidator: r.pk(), createdAt: Number(r.u64()),
  };
}

export interface TicketPosition { marketIndex: number; yes: bigint; no: bigint }
export interface TicketView {
  gameId: bigint;
  owner: PublicKey;
  /** Deposited and not yet staked. */
  balance: bigint;
  deposited: bigint;
  positions: TicketPosition[];
}
export function decodeTicket(data: Uint8Array): TicketView {
  const r = new Reader(data.slice(8));
  const gameId = r.u64();
  const owner = r.pk();
  const balance = r.u64();
  const deposited = r.u64();
  const count = r.u8();
  const all = Array.from({ length: MAX_POSITIONS }, () => ({ marketIndex: r.u8(), yes: r.u64(), no: r.u64() }));
  return { gameId, owner, balance, deposited, positions: all.slice(0, count) };
}

export const fmtSol = (lamports: bigint) => {
  const n = Number(lamports) / LAMPORTS_PER_SOL;
  return n < 0.001 && lamports > 0n ? "<0.001" : n.toFixed(3);
};
