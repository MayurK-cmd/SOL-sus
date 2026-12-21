"use client";
// MagicBlock session keys for the live markets. The wallet approves once: it authorises a fresh
// key for this program for one hour and tops it up with a small stake budget. Bets and claims are
// then signed by that key with no wallet popup. The program only lets the key spend its own top-up,
// and every payout goes to the wallet. Ending the session sweeps what is left back and revokes it.
import { useCallback, useEffect, useState } from "react";
import { Keypair, SystemProgram, Transaction, type Connection, type PublicKey, type Signer, type TransactionInstruction } from "@solana/web3.js";
import { createSessionIx, revokeSessionIx } from "~/chain/magicblock";

const STORE = "solsus.session-key.v1";
const FEE = 5_000;

interface Stored { wallet: string; secret: number[]; validUntil: number }

export function useSessionKey(connection: Connection, wallet: PublicKey | null,
  sendTxWith: (cosigners: Signer[], ...ixs: TransactionInstruction[]) => Promise<string>) {
  const [key, setKey] = useState<Keypair | null>(null);
  const [validUntil, setValidUntil] = useState(0);
  const [balance, setBalance] = useState(0);

  // Per tab only (sessionStorage), so a reload does not strand the top-up; never logged or sent.
  useEffect(() => {
    setKey(null);
    if (!wallet) return;
    try {
      const s = JSON.parse(sessionStorage.getItem(STORE) ?? "null") as Stored | null;
      if (s && s.wallet === wallet.toBase58() && s.validUntil > Date.now() / 1000 + 60) {
        setKey(Keypair.fromSecretKey(Uint8Array.from(s.secret)));
        setValidUntil(s.validUntil);
      }
    } catch { /* no stored session */ }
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
    try { sessionStorage.setItem(STORE, JSON.stringify({ wallet: wallet.toBase58(), secret: [...k.secretKey], validUntil: until } satisfies Stored)); } catch { /* memory only */ }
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
    try { sessionStorage.removeItem(STORE); } catch { /* noop */ }
    setKey(null);
    setBalance(0);
  }, [key, wallet, connection, send, sendTxWith]);

  const active = !!key && validUntil > Date.now() / 1000 + 30;
  return { active, key, validUntil, balance, enable, send, end, refresh };
}
