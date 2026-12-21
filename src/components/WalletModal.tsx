"use client";
// The one wallet picker for the whole app. Opened by <ConnectWallet/> or by any connect() call that
// has no remembered wallet; mounted once in the root layout.
import { useEffect, useRef } from "react";
import { useWallet, type DetectedWallet } from "~/hooks/useWallet";

const BRAND: Record<string, string> = { backpack: "#e33e3f", solflare: "#fc7227", phantom: "#ab9ff2", metamask: "#f6851b" };
const LAST_USED = "solsus.wallet.v1";

export function WalletIcon({ wallet, size = 32 }: { wallet: Pick<DetectedWallet, "id" | "name" | "icon">; size?: number }) {
  if (wallet.icon) return <img className="wm-icon" src={wallet.icon} alt="" width={size} height={size} />;
  return <span className="wm-icon wm-letter" style={{ width: size, height: size, background: BRAND[wallet.id] ?? "#3a3f55" }} aria-hidden>{wallet.name.slice(0, 1)}</span>;
}

export default function WalletModal() {
  const { wallets, pickerOpen, closePicker, connect, connecting, error } = useWallet();
  const dialog = useRef<HTMLDivElement>(null);
  const opener = useRef<Element | null>(null);

  useEffect(() => {
    if (!pickerOpen) return;
    opener.current = document.activeElement;
    dialog.current?.querySelector<HTMLElement>("button.wm-row, a.wm-row")?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") closePicker();
      if (e.key !== "Tab" || !dialog.current) return;
      // Keep focus inside the dialog.
      const items = [...dialog.current.querySelectorAll<HTMLElement>("button, a[href]")];
      const first = items[0], last = items[items.length - 1];
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last?.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first?.focus(); }
    };
    document.addEventListener("keydown", onKey);
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = overflow;
      (opener.current as HTMLElement | null)?.focus?.();
    };
  }, [pickerOpen, closePicker]);

  if (!pickerOpen) return null;
  let lastUsed: string | null = null;
  try { lastUsed = localStorage.getItem(LAST_USED); } catch { /* noop */ }
  const installed = wallets.filter((w) => w.installed);
  const others = wallets.filter((w) => !w.installed);

  return (
    <div className="wm-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) closePicker(); }}>
      <div className="wm" role="dialog" aria-modal="true" aria-labelledby="wm-title" ref={dialog}>
        <header className="wm-head">
          <div>
            <h2 id="wm-title">Connect a wallet</h2>
            <p>Your wallet signs bets and purchases. SolSus never sees your keys.</p>
          </div>
          <button className="wm-close" onClick={closePicker} aria-label="Close">×</button>
        </header>

        {installed.length > 0 ? (
          <section aria-label="Detected wallets">
            <h3>Detected</h3>
            {installed.map((w) => {
              const busy = connecting === w.id;
              return (
                <button key={w.id} className="wm-row" disabled={!!connecting} aria-busy={busy} onClick={() => void connect(w.id)}>
                  <WalletIcon wallet={w} />
                  <span className="wm-name">{w.name}{w.id === lastUsed && <em>Last used</em>}</span>
                  {busy ? <span className="wm-status"><span className="wm-spin" aria-hidden /> Approve in {w.name}…</span> : <span className="wm-pill">Detected</span>}
                </button>
              );
            })}
          </section>
        ) : (
          <div className="wm-empty">
            <strong>No Solana wallet found in this browser.</strong>
            <span>Install one below, then reload this page.</span>
          </div>
        )}

        {others.length > 0 && (
          <section aria-label="Other wallets">
            <h3>{installed.length ? "More wallets" : "Get a wallet"}</h3>
            {others.map((w) => (
              <a key={w.id} className="wm-row" href={w.installUrl} target="_blank" rel="noreferrer">
                <WalletIcon wallet={w} />
                <span className="wm-name">{w.name}</span>
                <span className="wm-install">Install ↗</span>
              </a>
            ))}
          </section>
        )}

        {error && <p className="wm-error" role="alert">{error}</p>}

        <footer className="wm-foot">
          <span className="wm-net"><span className="wm-netdot" aria-hidden /> Solana devnet</span>
          <span>Set your wallet to Devnet. Need test SOL? <a href="https://faucet.solana.com" target="_blank" rel="noreferrer">faucet.solana.com ↗</a></span>
        </footer>
      </div>
    </div>
  );
}
