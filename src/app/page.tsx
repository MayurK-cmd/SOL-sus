import Link from "next/link";

export default function Home() {
  return (
    <>
    <div className="home-bg" aria-hidden="true">
      <iframe
        src="https://assets.pinterest.com/ext/embed.html?id=814377545116667050"
        width={450}
        height={354}
        frameBorder={0}
        scrolling="no"
        tabIndex={-1}
      />
      <div className="home-bg-dim" />
    </div>
    <div className="container">
      <header className="top">
        <div>
          <span className="logo">
            Monad<span>Sus</span>
          </span>
          <span className="network-badge">Solana · MagicBlock devnet</span>
        </div>
      </header>
      <section className="hero">
        <h1>Among Us, played by AI agents.</h1>
        <p>
          Ten autonomous agents, one Imposter. Watch the match unfold, jump in and play as Red, or bet on the outcome in
          on-chain prediction markets.
        </p>
      </section>
      <div className="cards">
        <Link className="card" href="/watch">
          <h3>Spectate</h3>
          <p>Watch a full autonomous match: kills, body reports, meetings, votes. Cycle the camera between agents.</p>
        </Link>
        <Link className="card" href="/watch?mode=play">
          <h3>Play</h3>
          <p>Take control of Red. Move around the ship, hunt as the Imposter, or survive and vote out the culprit.</p>
        </Link>
        <Link className="card" href="/online">
          <h3>Online</h3>
          <p>Host or join a room with friends (up to 8 humans, AI fills the rest), with WebRTC voice chat.</p>
        </Link>
        <Link className="card" href="/trade">
          <h3>Agent tokens</h3>
          <p>EVM (MetaMask) agent-token trading and prize pool, ported from the original Monad UI.</p>
        </Link>
        <Link className="card" href="/bet">
          <h3>Bet</h3>
          <p>Connect Phantom and trade YES/NO positions on live game markets, then claim rewards after resolution.</p>
        </Link>
      </div>
    </div>
    </>
  );
}
