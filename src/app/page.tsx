import Link from "next/link";
import ConnectWallet from "~/components/ConnectWallet";

const MODES = [
  { href: "/watch", icon: "👁", title: "Spectate", text: "Watch a full autonomous match: kills, body reports, meetings, votes. Cycle the camera between agents." },
  { href: "/watch?mode=play", icon: "🎮", title: "Play", text: "Take control of Red. Move around the ship, hunt as the Imposter, or survive and vote out the culprit." },
  { href: "/online", icon: "🌐", title: "Online", text: "Host or join a room with friends (up to 8 humans, AI fills the rest), with WebRTC voice chat." },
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
              Monad<span>Sus</span>
            </span>
            <span className="network-badge">Solana · MagicBlock devnet</span>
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
            <Link className="btn big" href="/watch?mode=play">
              Play now
            </Link>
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
