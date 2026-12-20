"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { Room, type LiveMatch } from "~/net/room";
import { LivePrediction } from "./MatchSidebar";

const phases = { pregame: "Countdown", playing: "In play", meeting: "Meeting", eject: "Ejection" };

export default function SpectatorLobby() {
  const router = useRouter();
  const [code, setCode] = useState("");
  const [matches, setMatches] = useState<LiveMatch[]>([]);
  const [status, setStatus] = useState<"loading" | "ready" | "offline">("loading");
  const [attempt, setAttempt] = useState(0);
  const [pastMarkets, setPastMarkets] = useState<{ matchId: string; authority: string }[]>([]);

  useEffect(() => {
    try {
      const saved = JSON.parse(localStorage.getItem("solsus.live-markets.v1") ?? "[]");
      if (Array.isArray(saved)) setPastMarkets(saved.filter((v: { matchId?: unknown; authority?: unknown }) => typeof v?.matchId === "string" && typeof v?.authority === "string"));
    } catch { /* Invalid local history can be ignored. */ }
  }, []);

  useEffect(() => {
    let connection: Room | undefined;
    let timer: number;
    let closed = false;
    async function refresh() {
      try {
        if (!connection) {
          connection = new Room();
          await connection.connect();
        }
        if (closed) return;
        const reply = connection.once("matches", 5000);
        connection.send({ t: "matches" });
        const data = await reply;
        if (closed) return;
        if (!Array.isArray(data.matches)) throw new Error("Invalid match list");
        setMatches(data.matches);
        setStatus("ready");
      } catch {
        if (closed) return;
        connection?.close();
        connection = undefined;
        setStatus("offline");
      }
      timer = window.setTimeout(refresh, 4000);
    }
    void refresh();
    return () => {
      closed = true;
      window.clearTimeout(timer);
      connection?.close();
    };
  }, [attempt]);

  return (
    <main className="watch-lobby">
      <div className="watch-content">
        <header>
          <Link href="/" className="logo-img" aria-label="SolSus home">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src="/logo.png" alt="SolSus" />
          </Link>
          <Link href="/">← Home</Link>
        </header>
        <div className="watch-title">
          <h1>Spectator lobby</h1>
          {status === "ready" && matches.length > 0 && (
            <span className="live-badge"><i /> {matches.length} live</span>
          )}
        </div>
        {status === "ready" && matches.length ? (
          <ul className="watch-list" aria-label="Live matches">
            {matches.map(m => (
              <li key={m.matchId}>
                <Link href={`/watch?match=${m.matchId}`} className="watch-match">
                  <div>
                    <h2>{m.humans ? "Online match" : "AI match"} <small>#{m.matchId.slice(0, 6).toUpperCase()}</small></h2>
                    <p>{m.humans > 0 && `${m.humans} human${m.humans === 1 ? "" : "s"} · `}{m.total - m.humans} AI · {m.alive}/{m.total} alive</p>
                  </div>
                  <span className="watch-time">{phases[m.phase]} · {Math.floor(m.seconds / 60)}:{String(m.seconds % 60).padStart(2, "0")}</span>
                  <span className="btn">Watch →</span>
                </Link>
              </li>
            ))}
          </ul>
        ) : (
          <section className="watch-empty" role="status">
            <svg viewBox="0 0 48 48" width="48" height="48" fill="none" stroke="currentColor" strokeWidth="2.5" aria-hidden="true">
              <path d="M3 24Q24 -6 45 24Q24 54 3 24Z" /><circle cx="24" cy="24" r="7" />
            </svg>
            {status === "loading" ? <h2>Checking for live matches…</h2> : status === "offline" ? (
              <>
                <h2>Can’t reach the game server</h2>
                <p>We’ll keep trying to reconnect.</p>
                <button className="btn ghost" onClick={() => { setStatus("loading"); setAttempt(n => n + 1); }}>Retry now</button>
              </>
            ) : (
              <>
                <h2>No live matches</h2>
                <p>Public matches will appear here automatically when they start.</p>
              </>
            )}
          </section>
        )}
        <form className="watch-invite" onSubmit={e => {
          e.preventDefault();
          router.push(`/watch?room=${encodeURIComponent(code)}`);
        }}>
          <label htmlFor="watch-code">Have a room code?</label>
          <input id="watch-code" placeholder="Room code" required maxLength={4} pattern="[A-Z2-9]{4}" value={code}
            onChange={e => setCode(e.target.value.trim().toUpperCase())} autoComplete="off" />
          <button className="btn ghost" disabled={code.length !== 4}>Watch room</button>
        </form>
        {pastMarkets.length > 0 && <section><h2>Your recent match predictions</h2>
          <p>Saved in this browser. Connect the wallet you used to check a position or claim.</p>
          {pastMarkets.map(m => <details key={`${m.authority}:${m.matchId}`}><summary>Match {m.matchId.slice(0, 8)}</summary><LivePrediction matchId={m.matchId} authority={m.authority} /></details>)}
        </section>}
      </div>
    </main>
  );
}
