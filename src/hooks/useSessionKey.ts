"use client";
// MagicBlock session keys for the live markets. The wallet approves once: it authorises a fresh
// key for this program for one hour and tops it up with a small stake budget. Bets and claims are
// then signed by that key with no wallet popup. The program only lets the key spend its own top-up,
// and every payout goes to the wallet. Ending the session sweeps what is left back and revokes it.
import { useCallback, useEffect, useState } from "react";
import { Keypair, SystemProgram, Transaction, type Connection, type PublicKey, type Signer, type TransactionInstruction } from "@solana/web3.js";
import { createSessionIx, revokeSessionIx } from "~/chain/magicblock";

const FEE = 5_000;

// The session key survives a reload so its budget is never stranded, but never sits in storage in
// clear text: it is sealed with AES-GCM under a non-extractable CryptoKey that only this origin's
// IndexedDB holds (the raw wrapping key cannot be read back out, even by page scripts).
interface Sealed { wallet: string; iv: Uint8Array<ArrayBuffer>; sealed: ArrayBuffer; validUntil: number }
const DB = "solsus-session", STORE = "keys";
function idb<T>(mode: IDBTransactionMode, run: (s: IDBObjectStore) => IDBRequest): Promise<T> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open(DB, 1);
    open.onupgradeneeded = () => open.result.createObjectStore(STORE);
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const req = run(open.result.transaction(STORE, mode).objectStore(STORE));
      req.onsuccess = () => { resolve(req.result as T); open.result.close(); };
      req.onerror = () => { reject(req.error); open.result.close(); };
    };
  });
}
async function wrappingKey(): Promise<CryptoKey> {
  const existing = await idb<CryptoKey | undefined>("readonly", (s) => s.get("wrap"));
  if (existing) return existing;
  const key = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
  await idb("readwrite", (s) => s.put(key, "wrap"));
  return key;
}
async function seal(wallet: PublicKey, k: Keypair, validUntil: number) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const sealed = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await wrappingKey(), new Uint8Array(k.secretKey));
  await idb("readwrite", (s) => s.put({ wallet: wallet.toBase58(), iv, sealed, validUntil } satisfies Sealed, "session"));
}
async function unseal(wallet: PublicKey): Promise<{ key: Keypair; validUntil: number } | null> {
  const v = await idb<Sealed | undefined>("readonly", (s) => s.get("session"));
  if (!v || v.wallet !== wallet.toBase58()) return null;
  const raw = await crypto.subtle.decrypt({ name: "AES-GCM", iv: v.iv }, await wrappingKey(), v.sealed);
  return { key: Keypair.fromSecretKey(new Uint8Array(raw)), validUntil: v.validUntil };
}
const forget = () => idb("readwrite", (s) => s.delete("session")).catch(() => undefined);

export function useSessionKey(connection: Connection, wallet: PublicKey | null,
  sendTxWith: (cosigners: Signer[], ...ixs: TransactionInstruction[]) => Promise<string>) {
  const [key, setKey] = useState<Keypair | null>(null);
  const [validUntil, setValidUntil] = useState(0);
  const [balance, setBalance] = useState(0);

  // Restore a sealed session for this wallet (also an expired one, so End session can sweep it).
  useEffect(() => {
    setKey(null);
    if (!wallet) return;
    let live = true;
    unseal(wallet).then((s) => { if (live && s) { setKey(s.key); setValidUntil(s.validUntil); } }).catch(() => undefined);
    return () => { live = false; };
  }, [wallet]);

  const refresh = useCallback(async () => {
    if (key) setBalance(await connection.getBalance(key.publicKey).catch(() => 0));
  }, [connection, key]);
  useEffect(() => { void refresh(); }, [refresh]);

  const enable = useCallback(async (budgetLamports: bigint) => {
    if (!wallet) throw new Error("Connect a wallet first");
    const k = Keypair.generate();
    const until = Math.floor(Date.now() / 1000) + 3600;
    await sendTxWith([k], createSessionIx(k.publicKey, wallet, until, budgetLamports));
    await seal(wallet, k, until).catch(() => undefined); // without IndexedDB it lives in memory only
    setKey(k);
    setValidUntil(until);
    setBalance(await connection.getBalance(k.publicKey));
  }, [wallet, sendTxWith, connection]);

  /** Sign and send with the session key (it pays its own fee from the top-up). */
  const send = useCallback(async (...ixs: TransactionInstruction[]) => {
    if (!key) throw new Error("No active session");
    const recent = await connection.getLatestBlockhash("confirmed");
    const tx = new Transaction({ ...recent, feePayer: key.publicKey }).add(...ixs);
    tx.sign(key);
    const sig = await connection.sendRawTransaction(tx.serialize());
    const r = await connection.confirmTransaction({ signature: sig, ...recent }, "confirmed");
    if (r.value.err) throw new Error(`Transaction ${sig} failed: ${JSON.stringify(r.value.err)}`);
    void refresh();
    return sig;
  }, [key, connection, refresh]);

  const end = useCallback(async () => {
    if (!key || !wallet) return;
    const left = await connection.getBalance(key.publicKey);
    if (left > FEE) await send(SystemProgram.transfer({ fromPubkey: key.publicKey, toPubkey: wallet, lamports: left - FEE }));
    await sendTxWith([], revokeSessionIx(key.publicKey, wallet)).catch(() => undefined); // already expired is fine
    await forget();
    setKey(null);
    setBalance(0);
  }, [key, wallet, connection, send, sendTxWith]);

  const active = !!key && validUntil > Date.now() / 1000 + 30;
  return { active, key, validUntil, balance, enable, send, end, refresh };
}
