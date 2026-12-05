import Link from "next/link";

export const metadata = { title: "MonadSus — Agent token trading" };

/** EVM (MetaMask/ethers) agent-token trading UI — served from public/trade/ui.html. */
export default function TradePage() {
  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100vh" }}>
      <div style={{ padding: "8px 16px" }}>
        <Link href="/">← Home</Link>
      </div>
      <iframe src="/trade/ui.html" title="Agent token trading" style={{ flex: 1, border: 0, width: "100%" }} />
    </div>
  );
}
