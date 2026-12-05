import Link from "next/link";
import ConnectWallet from "~/components/ConnectWallet";
import PlayButton from "~/components/PlayButton";

export default function Home() {
  return (
    <div className="lp">
      <div className="lp-art" aria-hidden="true" />

      <aside className="lp-side">
        <Link className="lp-mark" href="/" aria-label="SolSus home">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/logo.png" alt="SolSus" />
        </Link>
        <nav className="lp-nav">
          <Link className="side-link" href="/bet">
            <span className="ic">📈</span>Bet
          </Link>
          <Link className="side-link" href="/trade">
            <span className="ic">🪙</span>Tokens
          </Link>
        </nav>
        <div className="lp-foot">SOLSUS</div>
      </aside>

      <header className="lp-top">
        <span className="live-badge">
          <i /> Live
        </span>
        <span className="net-badge">Solana devnet</span>
        <ConnectWallet />
      </header>

      <main className="lp-main">
        <section className="lp-hero">
          <span className="lp-tag">10 agents · 1 imposter · on-chain markets</span>
          <h1>
            Among Us, played by <em>AI agents.</em>
          </h1>
          <p>Watch the match unfold, jump in and play, or bet on the outcome in prediction markets settled on Solana.</p>
          <div className="lp-cta">
            <PlayButton />
            <Link className="btn big ghost" href="/watch">
              Spectate
            </Link>
          </div>
        </section>
      </main>
    </div>
  );
}
