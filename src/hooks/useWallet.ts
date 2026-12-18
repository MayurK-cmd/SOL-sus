"use client";
import { Connection, Keypair, PublicKey, Transaction } from "@solana/web3.js";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { RPC_URL } from "~/chain/program";

// Multi-wallet support: Backpack, Solflare, Phantom and MetaMask (native
// Solana via Wallet Standard, plus its injected `window.metamask.solana`
// provider where present). Detection order per wallet kind:
//   1. legacy injected globals (window.backpack / window.solflare /
//      window.solana / window.metamask.solana) — plain signTransaction;
//   2. Wallet Standard registrations (window 'wallet-standard:register-wallet'
//      + 'wallet-standard:app-ready') — solana:signTransaction /
//      solana:signAndSendTransaction features, used by MetaMask native Solana.
// The chosen wallet id is persisted (localStorage) and silently reconnected
// on mount where the provider allows it (onlyIfTrusted / already-approved).

export type WalletId = "backpack" | "solflare" | "phantom" | "metamask" | string;

export interface DetectedWallet {
  id: WalletId;
  name: string;
  installed: boolean;
  installUrl?: string;
  icon?: string;
}

const STORAGE_KEY = "solsus.wallet.v1";
const INSTALL_URLS: Record<string, string> = {
  backpack: "https://backpack.app/downloads",
  solflare: "https://solflare.com/download",
  phantom: "https://phantom.app/",
  metamask: "https://metamask.io/download",
};
const KNOWN: { id: string; name: string }[] = [
  { id: "backpack", name: "Backpack" },
  { id: "solflare", name: "Solflare" },
  { id: "phantom", name: "Phantom" },
  { id: "metamask", name: "MetaMask" },
];

// ---- Wallet Standard plumbing (minimal, no dependency) -----------------------
/* eslint-disable @typescript-eslint/no-explicit-any */
type AnyWallet = any;
const standardWallets = new Set<AnyWallet>();
const standardListeners = new Set<() => void>();
let standardBootstrapped = false;

function initWalletStandard() {
  if (standardBootstrapped || typeof window === "undefined") return;
  standardBootstrapped = true;
  const notify = () => standardListeners.forEach((f) => { try { f(); } catch { /* noop */ } });
  const api = {
    register(wallet: AnyWallet) {
      if (wallet && !standardWallets.has(wallet)) {
        standardWallets.add(wallet);
        notify();
      }
      return () => { standardWallets.delete(wallet); notify(); };
    },
  };
  try {
    window.addEventListener("wallet-standard:register-wallet", (event: any) => {
      try { event.detail?.(api); } catch { /* noop */ }
    });
  } catch { /* noop */ }
  try {
    window.dispatchEvent(new CustomEvent("wallet-standard:app-ready", { detail: api } as any));
  } catch { /* noop */ }
}

function standardIdFor(wallet: AnyWallet): string {
  const name = String(wallet?.name ?? "").toLowerCase();
  if (name.includes("metamask")) return "metamask";
  if (name.includes("backpack")) return "backpack";
  if (name.includes("solflare")) return "solflare";
  if (name.includes("phantom")) return "phantom";
  return `standard:${String(wallet?.name ?? "wallet").toLowerCase().replace(/\s+/g, "-")}`;
}

function solanaStandardWallets(): AnyWallet[] {
  return [...standardWallets].filter((w) => {
    const f = w?.features ?? {};
    const hasSign = !!f["solana:signTransaction"] || !!f["solana:signAndSendTransaction"];
    if (!hasSign) return false;
    const chains: string[] = [...(w.chains ?? []), ...(w.accounts ?? []).flatMap((a: AnyWallet) => a.chains ?? [])];
    return chains.length === 0 || chains.some((c) => String(c).startsWith("solana:"));
  });
}

// ---- Legacy provider plumbing --------------------------------------------------
function legacyInjected(): Record<string, AnyWallet> {
  if (typeof window === "undefined") return {};
  const w = window as unknown as Record<string, AnyWallet>;
  return {
    backpack: w.backpack,
    solflare: w.solflare,
    solana: w.solana,
    metamaskSolana: w.metamask?.solana,
  };
}

interface ActiveWallet {
  id: WalletId;
  publicKey: PublicKey;
  legacyProvider?: AnyWallet; // .signTransaction(tx)
  standardWallet?: AnyWallet; // wallet-standard wallet object
  standardAccount?: AnyWallet;
}

const B58_ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
function encodeBase58(bytes: Uint8Array): string {
  let zeros = 0;
  while (zeros < bytes.length && bytes[zeros] === 0) zeros++;
  let n = BigInt(`0x${[...bytes].map((b) => b.toString(16).padStart(2, "0")).join("") || "0"}`);
  let out = "";
  while (n > 0n) {
    out = B58_ALPHABET[Number(n % 58n)] + out;
    n /= 58n;
  }
  return "1".repeat(zeros) + out;
}

function toPublicKey(v: unknown): PublicKey {
  if (v instanceof PublicKey) return v;
  return new PublicKey(String((v as AnyWallet)?.toBase58?.() ?? v));
}

async function legacyConnect(provider: AnyWallet, silent: boolean): Promise<PublicKey> {
  const res = silent && provider.connect.length >= 0
    ? await provider.connect({ onlyIfTrusted: true }).catch(() => provider.connect({ onlyIfTrusted: true }))
    : await provider.connect();
  return toPublicKey(res.publicKey ?? res);
}

async function standardConnect(wallet: AnyWallet): Promise<{ account: AnyWallet; publicKey: PublicKey }> {
  const connect = wallet.features?.["standard:connect"]?.connect;
  if (typeof connect !== "function") throw new Error(`${wallet.name ?? "Wallet"} does not support standard:connect`);
  const { accounts } = await connect();
  const list: AnyWallet[] = accounts ?? wallet.accounts ?? [];
  if (!list.length) throw new Error("No Solana account returned by wallet");
  const account =
    list.find((a) => (a.chains ?? []).includes("solana:devnet")) ??
    list.find((a) => (a.chains ?? []).some((c: string) => String(c).startsWith("solana:"))) ??
    list[0];
  return { account, publicKey: new PublicKey(account.address) };
}

export function useWallet() {
  const connection = useMemo(() => new Connection(RPC_URL, "confirmed"), []);
  const [publicKey, setPublicKey] = useState<PublicKey | null>(null);
  const [walletId, setWalletId] = useState<WalletId | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [wallets, setWallets] = useState<DetectedWallet[]>([]);
  const active = useRef<ActiveWallet | null>(null);

  const detect = useCallback((): DetectedWallet[] => {
    const inj = legacyInjected();
    const byId = new Map<string, DetectedWallet>();
    const add = (d: DetectedWallet) => { if (!byId.has(d.id)) byId.set(d.id, d); };

    if (inj.backpack?.connect || inj.solana?.isBackpack) add({ id: "backpack", name: "Backpack", installed: true });
    if (inj.solflare?.connect || inj.solana?.isSolflare) add({ id: "solflare", name: "Solflare", installed: true });
    if (inj.solana?.isPhantom) add({ id: "phantom", name: "Phantom", installed: true });
    if (inj.metamaskSolana?.connect) add({ id: "metamask", name: "MetaMask", installed: true });

    for (const w of solanaStandardWallets()) {
      const id = standardIdFor(w);
      add({ id, name: w.name ?? id, installed: true, icon: w.icon });
    }

    if (inj.solana?.connect && !inj.solana.isPhantom && !inj.solana.isBackpack && !inj.solana.isSolflare && !byId.has("phantom")) {
      // Some other injected Solana wallet (only claim generic slot if the
      // shared window.solana was not already attributed above).
      const already = [...byId.values()].some((d) => ["backpack", "solflare", "phantom"].includes(d.id) && (d.id === "backpack" ? inj.backpack || inj.solana?.isBackpack : d.id === "solflare" ? inj.solflare || inj.solana?.isSolflare : inj.solana?.isPhantom));
      if (!already) add({ id: "generic-solana", name: (inj.solana.name as string) || "Solana Wallet", installed: true });
    }

    for (const k of KNOWN) {
      if (!byId.has(k.id)) byId.set(k.id, { id: k.id, name: k.name, installed: false, installUrl: INSTALL_URLS[k.id] });
    }
    const order = ["backpack", "solflare", "phantom", "metamask"];
    return [...byId.values()].sort((a, b) => {
      const ai = a.installed ? order.indexOf(a.id) : 99;
      const bi = b.installed ? order.indexOf(b.id) : 99;
      const ao = ai === -1 ? 50 : ai;
      const bo = bi === -1 ? 50 : bi;
      return ao - bo;
    });
  }, []);

  useEffect(() => {
    initWalletStandard();
    const refresh = () => setWallets(detect());
    refresh();
    standardListeners.add(refresh);
    const t = setInterval(refresh, 1500);
    return () => { standardListeners.delete(refresh); clearInterval(t); };
  }, [detect]);

  const connect = useCallback(
    async (id?: WalletId, opts?: { silent?: boolean }) => {
      setError(null);
      const silent = !!opts?.silent;
      const inj = legacyInjected();
      let want = typeof id === "string" ? id : null;
      if (!want && typeof window !== "undefined") {
        try { want = window.localStorage.getItem(STORAGE_KEY); } catch { /* noop */ }
      }
      const detected = detect();
      const pickStandard = (wid: string) => solanaStandardWallets().find((w) => standardIdFor(w) === wid);

      const tryLegacy = async (wid: string): Promise<ActiveWallet | null> => {
        const provider =
          wid === "backpack" ? (inj.backpack ?? (inj.solana?.isBackpack ? inj.solana : undefined)) :
          wid === "solflare" ? (inj.solflare ?? (inj.solana?.isSolflare ? inj.solana : undefined)) :
          wid === "phantom" ? (inj.solana?.isPhantom ? inj.solana : undefined) :
          wid === "metamask" ? inj.metamaskSolana :
          wid === "generic-solana" ? inj.solana :
          undefined;
        if (!provider?.connect) return null;
        const pk = await legacyConnect(provider, silent);
        return { id: wid, publicKey: pk, legacyProvider: provider };
      };

      const tryStandard = async (wid: string): Promise<ActiveWallet | null> => {
        const w = pickStandard(wid);
        if (!w) return null;
        const { account, publicKey: pk } = await standardConnect(w);
        return { id: wid, publicKey: pk, standardWallet: w, standardAccount: account };
      };

      try {
        let chosen: ActiveWallet | null = null;
        const order = want
          ? [want]
          : detected.filter((d) => d.installed).map((d) => d.id);
        for (const wid of order) {
          chosen = (await tryLegacy(wid).catch(() => null)) ?? (await tryStandard(wid).catch(() => null));
          if (chosen) break;
          if (silent) continue;
        }
        if (!chosen) {
          const name = want ? detected.find((d) => d.id === want)?.name ?? want : "wallet";
          if (!silent) {
            setError(want ? `${name} not found — install it or pick another wallet` : "No Solana wallet detected — install Backpack, Solflare, Phantom or MetaMask");
            const w = window as unknown as Record<string, unknown>;
            if (!w.solana && !w.backpack && !w.solflare && !w.metamask) {
              window.open("https://solana.com/wallets", "_blank");
            }
          }
          return;
        }
        active.current = chosen;
        setPublicKey(chosen.publicKey);
        setWalletId(chosen.id);
        try { window.localStorage.setItem(STORAGE_KEY, chosen.id); } catch { /* noop */ }
      } catch (e) {
        if (!silent) setError(e instanceof Error ? e.message : String(e));
      }
    },
    [detect],
  );

  // Silent reconnect for the previously used wallet (separate hook instances,
  // e.g. ConnectWallet button vs Betting page, converge on the same account).
  useEffect(() => {
    let cancelled = false;
    (async () => {
      if (cancelled || active.current) return;
      let stored: string | null = null;
      try { stored = window.localStorage.getItem(STORAGE_KEY); } catch { /* noop */ }
      if (stored) await connect(stored, { silent: true });
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const disconnect = useCallback(async () => {
    const a = active.current;
    try { await a?.legacyProvider?.disconnect?.(); } catch { /* noop */ }
    try { await a?.standardWallet?.features?.["standard:disconnect"]?.disconnect?.(); } catch { /* noop */ }
    active.current = null;
    setPublicKey(null);
    setWalletId(null);
    try { window.localStorage.removeItem(STORAGE_KEY); } catch { /* noop */ }
  }, []);

  // Everything below signs through the active wallet; `conn` picks the layer the transaction is
  // submitted to, so a bet can go to the rollup that owns a delegated market.
  // `extraSigners` (e.g. a new session key) sign after the wallet, so a wallet that rewrites the
  // transaction before signing cannot invalidate their signatures.
  const sendVia = useCallback(
    async (conn: Connection, ixs: Transaction["instructions"], extraSigners: Keypair[] = []) => {
      const a = active.current;
      if (!a) throw new Error("Connect a wallet first (Backpack, Solflare, Phantom or MetaMask)");
      const { blockhash, lastValidBlockHeight } = await conn.getLatestBlockhash();
      const tx = new Transaction({ recentBlockhash: blockhash, feePayer: a.publicKey }).add(...ixs);
      const serialized = tx.serialize({ requireAllSignatures: false, verifySignatures: false });
      const cosign = (raw: Uint8Array) => {
        if (!extraSigners.length) return raw;
        const t = Transaction.from(raw);
        t.partialSign(...extraSigners);
        return t.serialize();
      };

      if (a.legacyProvider?.signTransaction) {
        const signed = await a.legacyProvider.signTransaction(tx);
        const sig = await conn.sendRawTransaction(cosign(signed.serialize()));
        await conn.confirmTransaction({ signature: sig, blockhash, lastValidBlockHeight }, "confirmed");
        return sig;
      }

      const w = a.standardWallet;
      const account = a.standardAccount;
      const signFeat = w?.features?.["solana:signTransaction"];
      const sendFeat = w?.features?.["solana:signAndSendTransaction"];
      if (signFeat?.signTransaction) {
        const [out] = await signFeat.signTransaction({ transaction: serialized, account });
        const sig = await conn.sendRawTransaction(cosign(out.signedTransaction));
        await conn.confirmTransaction({ signature: sig, blockhash, lastValidBlockHeight }, "confirmed");
        return sig;
      }
      if (sendFeat?.signAndSendTransaction) {
        // send-only wallets: co-signers have to sign first
        if (extraSigners.length) tx.partialSign(...extraSigners);
        const [out] = await sendFeat.signAndSendTransaction({
          transaction: extraSigners.length ? tx.serialize({ requireAllSignatures: false, verifySignatures: false }) : serialized,
          account,
        });
        const sig = typeof out.signature === "string" ? out.signature : encodeBase58(out.signature);
        await conn.confirmTransaction({ signature: sig, blockhash, lastValidBlockHeight }, "confirmed");
        return sig;
      }
      throw new Error(`Wallet ${a.id} cannot sign Solana transactions`);
    },
    [connection],
  );

  const sendTx = useCallback(
    (...ixs: Transaction["instructions"]) => sendVia(connection, ixs),
    [sendVia, connection],
  );

  const sendTxOn = useCallback(
    (conn: Connection, ...ixs: Transaction["instructions"]) => sendVia(conn, ixs),
    [sendVia],
  );

  /** Like sendTxOn, with extra keypairs co-signing (used to create a session key). */
  const sendTxWith = useCallback(
    (conn: Connection, extraSigners: Keypair[], ...ixs: Transaction["instructions"]) => sendVia(conn, ixs, extraSigners),
    [sendVia],
  );

  return {
    connection,
    publicKey,
    walletId,
    wallets,
    activeWalletName: wallets.find((w) => w.id === walletId)?.name ?? walletId,
    connect,
    disconnect,
    sendTx,
    sendTxOn,
    sendTxWith,
    error,
  };
}
