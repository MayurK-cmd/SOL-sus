// MagicBlock session keys for the betting page (browser only).
//
// "Quick bets" creates a throwaway keypair and a gpl_session SessionTokenV2 that lets it act for
// the wallet in this program only, for SESSION_HOURS. The program accepts it on place_bet alone:
// a session key can move a ticket's deposit into markets of that ticket's game, never withdraw it
// (claims always pay the ticket owner). So keeping the key in localStorage risks at most bets the
// owner did not choose, until the token expires or is revoked with "End session".
import { Connection, Keypair, PublicKey, SystemProgram, Transaction, TransactionInstruction } from "@solana/web3.js";
import { PROGRAM_ID, ixCreateSession, ixRevokeSession } from "./ix";

export const SESSION_HOURS = 2;
/** Lamports the wallet gives the session key so it exists as a fee payer; swept back on "End session". */
export const SESSION_TOP_UP = 1_000_000n;

const storageKey = (owner: PublicKey) => `solsus:session:${PROGRAM_ID.toBase58()}:${owner.toBase58()}`;

export interface StoredSession { keypair: Keypair; validUntil: number }

export function loadSession(owner: PublicKey): StoredSession | null {
  try {
    const raw = window.localStorage.getItem(storageKey(owner));
    if (!raw) return null;
    const j = JSON.parse(raw) as { secret: number[]; validUntil: number };
    if (j.validUntil < Date.now() / 1000 + 60) return null; // expired, or about to be
    return { keypair: Keypair.fromSecretKey(Uint8Array.from(j.secret)), validUntil: j.validUntil };
  } catch {
    return null;
  }
}

export function saveSession(owner: PublicKey, s: StoredSession) {
  window.localStorage.setItem(storageKey(owner), JSON.stringify({ secret: Array.from(s.keypair.secretKey), validUntil: s.validUntil }));
}

export function forgetSession(owner: PublicKey) {
  window.localStorage.removeItem(storageKey(owner));
}

/** A new session key and the instruction that registers it (wallet + session key both sign). */
export function newSession(owner: PublicKey): { session: StoredSession; ix: TransactionInstruction } {
  const keypair = Keypair.generate();
  const validUntil = Math.floor(Date.now() / 1000) + SESSION_HOURS * 3600;
  return { session: { keypair, validUntil }, ix: ixCreateSession(keypair.publicKey, owner, validUntil, SESSION_TOP_UP) };
}

/** Revoke the token and send what is left on the session key back to the owner. */
export async function endSessionIxs(conn: Connection, owner: PublicKey, s: StoredSession): Promise<TransactionInstruction[]> {
  const left = await conn.getBalance(s.keypair.publicKey).catch(() => 0);
  const ixs = [ixRevokeSession(s.keypair.publicKey, owner)];
  if (left > 0) ixs.push(SystemProgram.transfer({ fromPubkey: s.keypair.publicKey, toPubkey: owner, lamports: left }));
  return ixs;
}

/** Send a transaction signed (and paid) by the session key alone: no wallet popup. */
export async function sendAsSession(conn: Connection, s: StoredSession, ...ixs: TransactionInstruction[]): Promise<string> {
  const { blockhash, lastValidBlockHeight } = await conn.getLatestBlockhash();
  const tx = new Transaction({ recentBlockhash: blockhash, feePayer: s.keypair.publicKey }).add(...ixs);
  tx.sign(s.keypair);
  const sig = await conn.sendRawTransaction(tx.serialize());
  const res = await conn.confirmTransaction({ signature: sig, blockhash, lastValidBlockHeight }, "confirmed");
  if (res.value.err) throw new Error(`transaction failed: ${JSON.stringify(res.value.err)}`);
  return sig;
}
