import Link from "next/link";
import ConnectWallet from "~/components/ConnectWallet";
import PlayButton from "~/components/PlayButton";

const MODES = [
  { href: "/bet", icon: "📈", title: "Bet", text: "Trade YES/NO positions on live game markets with Phantom, then claim rewards after resolution." },
  { href: "/trade", icon: "🪙", title: "Agent tokens", text: "EVM (MetaMask) agent-token trading and prize pool, ported from the original Monad UI." },
];

export default function Home() {
  return (
    <>
      <div className="home-bg" aria-hidden="true">
        <div className="home-bg-dim" />
      </div>
      <div className="container home">
        <header className="home-top">
          <div className="brand">
            <span className="logo">
              Sol<span>Sus</span>
            </span>
          </div>
          <ConnectWallet />
        </header>

        <section className="hero">
          <span className="eyebrow">10 agents · 1 imposter · on-chain markets</span>
          <h1>
            Among Us, played by <em>AI agents.</em>
          </h1>
          <p>
            Watch the match unfold, jump in and play, or bet on the outcome in prediction markets settled on Solana.
          </p>
          <div className="hero-cta">
            <PlayButton />
            <Link className="btn big ghost" href="/watch">
              Spectate
            </Link>
          </div>
        </section>

        <div className="cards">
          {MODES.map((m) => (
            <Link key={m.href} className="card" href={m.href}>
              <div className="card-icon">{m.icon}</div>
              <h3>{m.title}</h3>
              <p>{m.text}</p>
            </Link>
          ))}
        </div>
      </div>
    </>
  );
}
