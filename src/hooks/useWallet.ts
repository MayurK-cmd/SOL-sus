"use client";
import { Connection, PublicKey, Transaction, type Signer } from "@solana/web3.js";
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";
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
// Official icons (from the Apache-2.0 Solana wallet adapters, see public/assets/wallets/NOTICE.md),
// shown when the wallet is not installed or its injected provider exposes no icon.
const WALLET_ICONS: Record<string, string> = {
  backpack: "/assets/wallets/backpack.png",
  solflare: "/assets/wallets/solflare.svg",
  phantom: "/assets/wallets/phantom.svg",
};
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

// One wallet session for the whole page: every useWallet() reads this store, so connecting in the
// picker, the header or a match sidebar updates them all. connect() with no wallet and nothing
// remembered opens the picker (<WalletModal/>) instead of guessing.
interface WalletState {
  publicKey: PublicKey | null;
  walletId: WalletId | null;
  error: string | null;
  connecting: WalletId | null;
  pickerOpen: boolean;
}
let state: WalletState = { publicKey: null, walletId: null, error: null, connecting: null, pickerOpen: false };
let activeWallet: ActiveWallet | null = null;
let autoReconnectTried = false;
const subscribers = new Set<() => void>();
function setState(patch: Partial<WalletState>) {
  state = { ...state, ...patch };
  subscribers.forEach((f) => f());
}
const subscribe = (f: () => void) => { subscribers.add(f); return () => { subscribers.delete(f); }; };
const snapshot = () => state;
const SERVER_STATE = state;
export const openWalletPicker = () => setState({ pickerOpen: true, error: null });
export const closeWalletPicker = () => setState({ pickerOpen: false, connecting: null });

function friendlyError(e: unknown): string {
  const msg = e instanceof Error ? e.message : String(e);
  if (/reject|denied|cancel|declined/i.test(msg)) return "Request cancelled in the wallet.";
  return msg;
}

export function useWallet() {
  const connection = useMemo(() => new Connection(RPC_URL, "confirmed"), []);
  const { publicKey, walletId, error, connecting, pickerOpen } = useSyncExternalStore(subscribe, snapshot, () => SERVER_STATE);
  const [wallets, setWallets] = useState<DetectedWallet[]>([]);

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
    return [...byId.values()].map((d) => (d.icon || !WALLET_ICONS[d.id] ? d : { ...d, icon: WALLET_ICONS[d.id] })).sort((a, b) => {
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
      const silent = !!opts?.silent;
      if (!silent) setState({ error: null });
      const inj = legacyInjected();
      let want = typeof id === "string" ? id : null;
      if (!want && typeof window !== "undefined") {
        try { want = window.localStorage.getItem(STORAGE_KEY); } catch { /* noop */ }
      }
      const detected = detect();
      if (!want && !silent) { openWalletPicker(); return; }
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

      if (!silent && want) setState({ connecting: want });
      try {
        let chosen: ActiveWallet | null = null;
        const order = want
          ? [want]
          : detected.filter((d) => d.installed).map((d) => d.id);
        let lastError: unknown = null;
        const attempt = (p: Promise<ActiveWallet | null>) => p.catch((e) => { lastError = e; return null; });
        for (const wid of order) {
          chosen = (await attempt(tryLegacy(wid))) ?? (await attempt(tryStandard(wid)));
          if (chosen) break;
          if (silent) continue;
        }
        if (!chosen) {
          const name = want ? detected.find((d) => d.id === want)?.name ?? want : "wallet";
          if (!silent) setState({ connecting: null, error: lastError ? friendlyError(lastError) : `${name} is not available. Install it or pick another wallet.` });
          return;
        }
        activeWallet = chosen;
        setState({ publicKey: chosen.publicKey, walletId: chosen.id, connecting: null, error: null, pickerOpen: false });
        try { window.localStorage.setItem(STORAGE_KEY, chosen.id); } catch { /* noop */ }
      } catch (e) {
        if (!silent) setState({ connecting: null, error: friendlyError(e) });
      }
    },
    [detect],
  );

  // Silent reconnect for the previously used wallet (separate hook instances,
  // e.g. ConnectWallet button vs Betting page, converge on the same account).
  useEffect(() => {
    let cancelled = false;
    (async () => {
      if (cancelled || activeWallet || autoReconnectTried) return;
      autoReconnectTried = true;
      let stored: string | null = null;
      try { stored = window.localStorage.getItem(STORAGE_KEY); } catch { /* noop */ }
      if (stored) await connect(stored, { silent: true });
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const disconnect = useCallback(async () => {
    const a = activeWallet;
    try { await a?.legacyProvider?.disconnect?.(); } catch { /* noop */ }
    try { await a?.standardWallet?.features?.["standard:disconnect"]?.disconnect?.(); } catch { /* noop */ }
    activeWallet = null;
    setState({ publicKey: null, walletId: null, error: null });
    try { window.localStorage.removeItem(STORAGE_KEY); } catch { /* noop */ }
  }, []);

  /** Wallet-signed transaction, optionally co-signed first by local keys (e.g. a new session key). */
  const sendTxWith = useCallback(
    async (cosigners: Signer[], ...ixs: Transaction["instructions"]) => {
      const a = activeWallet;
      if (!a) throw new Error("Connect a wallet first (Backpack, Solflare, Phantom or MetaMask)");
      const { blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash();
      const tx = new Transaction({ recentBlockhash: blockhash, feePayer: a.publicKey }).add(...ixs);
      if (cosigners.length) tx.partialSign(...cosigners);
      const serialized = tx.serialize({ requireAllSignatures: false, verifySignatures: false });
      const confirm = async (sig: string) => {
        const result = await connection.confirmTransaction({ signature: sig, blockhash, lastValidBlockHeight }, "confirmed");
        if (result.value.err) throw new Error(`Transaction ${sig} failed: ${JSON.stringify(result.value.err)}`);
        return sig;
      };

      if (a.legacyProvider?.signTransaction) {
        const signed = await a.legacyProvider.signTransaction(tx);
        const sig = await connection.sendRawTransaction(signed.serialize());
        return confirm(sig);
      }

      const w = a.standardWallet;
      const account = a.standardAccount;
      const signFeat = w?.features?.["solana:signTransaction"];
      const sendFeat = w?.features?.["solana:signAndSendTransaction"];
      if (signFeat?.signTransaction) {
        const [out] = await signFeat.signTransaction({ transaction: serialized, account });
        const sig = await connection.sendRawTransaction(out.signedTransaction);
        return confirm(sig);
      }
      if (sendFeat?.signAndSendTransaction) {
        const [out] = await sendFeat.signAndSendTransaction({ transaction: serialized, account });
        const sig = typeof out.signature === "string" ? out.signature : encodeBase58(out.signature);
        return confirm(sig);
      }
      throw new Error(`Wallet ${a.id} cannot sign Solana transactions`);
    },
    [connection],
  );
  const sendTx = useCallback((...ixs: Transaction["instructions"]) => sendTxWith([], ...ixs), [sendTxWith]);

  return {
    connection,
    publicKey,
    walletId,
    wallets,
    activeWalletName: wallets.find((w) => w.id === walletId)?.name ?? walletId,
    connect,
    disconnect,
    sendTx,
    sendTxWith,
    error,
    connecting,
    pickerOpen,
    openPicker: openWalletPicker,
    closePicker: closeWalletPicker,
  };
}
