"use client";
import { useWallet } from "~/hooks/useWallet";

export default function ConnectWallet() {
  const { publicKey, connect, disconnect, error } = useWallet();
  const addr = publicKey?.toBase58();
  return (
    <div className="wallet">
      <button
        className={`wallet-btn${addr ? " on" : ""}`}
        onClick={() => (addr ? disconnect() : connect())}
        title={addr ? `${addr} — click to disconnect` : "Connect Phantom"}
      >
        <span className="wallet-dot" />
        {addr ? `${addr.slice(0, 4)}…${addr.slice(-4)}` : "Connect Wallet"}
      </button>
      {error && !addr && <div className="wallet-err">{error}</div>}
    </div>
  );
}
