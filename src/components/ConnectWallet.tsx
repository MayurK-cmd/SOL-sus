"use client";
import { useState } from "react";
import { useWallet } from "~/hooks/useWallet";

export default function ConnectWallet() {
  const { publicKey, walletId, wallets, activeWalletName, connect, disconnect, error } = useWallet();
  const [open, setOpen] = useState(false);
  const addr = publicKey?.toBase58();

  if (addr) {
    return (
      <div className="wallet">
        <button
          className="wallet-btn on"
          onClick={() => disconnect()}
          title={`${activeWalletName ?? "Wallet"}: ${addr} — click to disconnect`}
        >
          <span className="wallet-dot" />
          {addr.slice(0, 4)}…{addr.slice(-4)}
          {activeWalletName ? ` · ${activeWalletName}` : ""}
        </button>
        {error && <div className="wallet-err">{error}</div>}
      </div>
    );
  }

  return (
    <div className="wallet" style={{ position: "relative" }}>
      <button className="wallet-btn" onClick={() => setOpen((o) => !o)} title="Connect a Solana wallet">
        <span className="wallet-dot" />
        Connect Wallet
      </button>
      {open && (
        <div
          style={{
            position: "absolute", right: 0, top: "calc(100% + 8px)", zIndex: 50,
            background: "#111", border: "1px solid #333", borderRadius: 10, padding: 10,
            display: "flex", flexDirection: "column", gap: 6, minWidth: 220,
          }}
        >
          {wallets.map((w) =>
            w.installed ? (
              <button
                key={w.id}
                className="btn ghost small"
                style={{ justifyContent: "space-between" }}
                onClick={async () => { await connect(w.id); setOpen(false); }}
              >
                <span>{w.icon ? <img src={w.icon} alt="" width={18} height={18} style={{ verticalAlign: "middle", marginRight: 8 }} /> : null}{w.name}</span>
                <span style={{ color: "#4ade80" }}>Detected</span>
              </button>
            ) : (
              <a
                key={w.id}
                className="btn ghost small"
                style={{ justifyContent: "space-between", textDecoration: "none" }}
                href={w.installUrl}
                target="_blank"
                rel="noreferrer"
              >
                <span>{w.name}</span>
                <span style={{ color: "#888" }}>Install ↗</span>
              </a>
            ),
          )}
          <div style={{ fontSize: 11, color: "#888", padding: "2px 4px" }}>
            {walletId ? "" : "Backpack, Solflare, Phantom & MetaMask (Solana) supported."}
          </div>
        </div>
      )}
      {error && !open && <div className="wallet-err">{error}</div>}
    </div>
  );
}
