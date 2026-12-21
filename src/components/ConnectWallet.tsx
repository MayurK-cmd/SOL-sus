"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { fmtSol } from "~/chain/program";
import { useWallet } from "~/hooks/useWallet";
import { WalletIcon } from "./WalletModal";

export default function ConnectWallet() {
  const { connection, publicKey, walletId, wallets, activeWalletName, openPicker, disconnect, connecting } = useWallet();
  const [menu, setMenu] = useState(false);
  const [balance, setBalance] = useState<bigint | null>(null);
  const [copied, setCopied] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const addr = publicKey?.toBase58();

  const loadBalance = useCallback(async () => {
    if (!publicKey) return;
    try { setBalance(BigInt(await connection.getBalance(publicKey))); } catch { setBalance(null); }
  }, [connection, publicKey]);

  useEffect(() => {
    if (!menu) return;
    void loadBalance();
    const onDown = (e: MouseEvent) => { if (!root.current?.contains(e.target as Node)) setMenu(false); };
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setMenu(false); };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => { document.removeEventListener("mousedown", onDown); document.removeEventListener("keydown", onKey); };
  }, [menu, loadBalance]);
  useEffect(() => { if (!publicKey) setMenu(false); }, [publicKey]);

  if (!addr) {
    return (
      <div className="wallet">
        <button className="wallet-btn" onClick={openPicker} aria-haspopup="dialog" title="Connect a Solana wallet">
          <span className="wallet-dot" />
          {connecting ? "Connecting…" : "Connect wallet"}
        </button>
      </div>
    );
  }

  const meta = wallets.find((w) => w.id === walletId) ?? { id: walletId ?? "wallet", name: activeWalletName ?? "Wallet" };
  const copy = async () => {
    try { await navigator.clipboard.writeText(addr); setCopied(true); setTimeout(() => setCopied(false), 1500); } catch { /* clipboard blocked */ }
  };

  return (
    <div className="wallet" ref={root}>
      <button className="wallet-btn on" onClick={() => setMenu((m) => !m)} aria-haspopup="menu" aria-expanded={menu} title={`${meta.name}: ${addr}`}>
        <span className="wallet-dot" />
        {addr.slice(0, 4)}…{addr.slice(-4)}
      </button>
      {menu && (
        <div className="wallet-menu" role="menu">
          <div className="wallet-menu-head">
            <WalletIcon wallet={meta} size={36} />
            <div>
              <strong>{meta.name}</strong>
              <code title={addr}>{addr.slice(0, 6)}…{addr.slice(-6)}</code>
            </div>
          </div>
          <div className="wallet-menu-bal">
            <span>Devnet balance</span>
            <strong>{balance === null ? "…" : `${fmtSol(balance)} SOL`}</strong>
          </div>
          <button role="menuitem" onClick={() => void copy()}>{copied ? "Copied ✓" : "Copy address"}</button>
          <a role="menuitem" href={`https://explorer.solana.com/address/${addr}?cluster=devnet`} target="_blank" rel="noreferrer">View on Solana Explorer ↗</a>
          <button role="menuitem" onClick={() => { setMenu(false); openPicker(); }}>Switch wallet</button>
          <button role="menuitem" className="danger" onClick={() => { setMenu(false); void disconnect(); }}>Disconnect</button>
        </div>
      )}
    </div>
  );
}
