import Link from "next/link";
import type { ReactNode } from "react";

type Props = {
  title: string;
  badge?: ReactNode;
  children: ReactNode;
  backToPlay?: boolean;
  onExit?: () => void;
};

export function GameLoading({ progress, error, retry }: {
  progress: [number, number]; error: string | null; retry: () => void;
}) {
  return (
    <section className="lobby-panel watch-empty" role={error ? "alert" : "status"}>
      {error ? (
        <>
          <h2>Couldn’t load the game</h2>
          <p>{error}</p>
          <button className="btn" onClick={retry}>Try again</button>
        </>
      ) : (
        <>
          <h2>Loading game…</h2>
          <progress aria-label="Loading game" value={progress[0]} max={progress[1]} />
        </>
      )}
    </section>
  );
}

export default function Lobby({ title, badge, children, backToPlay, onExit }: Props) {
  return (
    <main className="lobby">
      <div className="lobby-content">
        <header>
          <Link href="/" className="logo-img" aria-label="SolSus home" onClick={onExit}>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src="/logo.png" alt="SolSus" />
          </Link>
          <Link href={backToPlay ? "/play" : "/"} onClick={onExit}>
            ← {backToPlay ? "Play lobby" : "Home"}
          </Link>
        </header>
        <div className="lobby-title">
          <h1>{title}</h1>
          {badge}
        </div>
        {children}
      </div>
    </main>
  );
}
