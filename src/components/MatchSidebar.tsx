"use client";
import { useCallback, useEffect, useState } from "react";
import { PublicKey } from "@solana/web3.js";
import { accountDisc, type AgentTokenState, buyAgentTokensIx, decodeAgentToken, decodeBet, fmtSol, PROGRAM_ID } from "~/chain/program";
import { liveBetIx, liveClaimIx, liveMarketPda, livePositionPda } from "~/chain/live-market";
import { useWallet } from "~/hooks/useWallet";
import { useSessionKey } from "~/hooks/useSessionKey";
import MagicBlockProof from "./MagicBlockProof";
import type { SimEvent } from "~/engine/sim";
import MatchLog from "./MatchLog";

export default function MatchSidebar({ events, phase, colours, active, matchId, marketAuthority }: { events: SimEvent[]; phase: string; colours: string[]; active: boolean; matchId: string; marketAuthority?: string }) {
  const { connection, publicKey, connect, sendTx } = useWallet();
  const [tab, setTab] = useState<"log" | "tokens" | "predictions">("log");
  const [tokens, setTokens] = useState<AgentTokenState[]>([]);
  const [amount, setAmount] = useState<Record<string, string>>({});
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => {
    try {
      const disc = await accountDisc("AgentTokenState");
      const accounts = await connection.getProgramAccounts(PROGRAM_ID);
      setTokens(accounts.filter(({ account }) => account.data.length >= 8 && disc.every((v, i) => account.data[i] === v)).map(({ account }) => decodeAgentToken(account.data)));
      setStatus("");
    } catch (e) { setStatus(`Could not load tokens: ${e instanceof Error ? e.message : String(e)}`); }
  }, [connection]);
  useEffect(() => { if (tab === "tokens") void load(); }, [tab, load]);
  async function buy(token: AgentTokenState) {
    if (!publicKey) { await connect(); return; }
    const value = amount[token.colour] ?? "1";
    if (!/^[1-9]\d*$/.test(value)) { setStatus("Enter a positive whole number of tokens."); return; }
    setBusy(true);
    try {
      const sig = await sendTx(await buyAgentTokensIx(token.colour, BigInt(value), publicKey));
      setStatus(`Purchase confirmed: ${sig.slice(0, 16)}…`);
    } catch (e) { setStatus(`Purchase failed: ${e instanceof Error ? e.message : String(e)}`); }
    finally { setBusy(false); }
  }
  const available = tokens.filter(t => colours.includes(t.colour));
  return <aside className="match-sidebar">
    <nav className="match-tabs" aria-label="Match sidebar">
      {(["log", "tokens", "predictions"] as const).map(t => <button key={t} type="button" aria-pressed={tab === t} onClick={() => setTab(t)}>{t === "log" ? "Match log" : t === "tokens" ? "Agent tokens" : "Predictions"}</button>)}
    </nav>
    {tab === "log" && <MatchLog events={events} />}
    {tab === "predictions" && <LivePrediction matchId={matchId} authority={marketAuthority} />}
    {tab === "tokens" && <div className="match-panel"><h3>Agent tokens</h3>
      <p>Tokens persist across matches. Purchases here are available during the pre-game countdown.</p>
      {!active ? <p>Waiting for a match.</p> : available.length === 0 ? <p>No agent tokens found for this match.</p> : available.map(t => <div className="match-token" key={t.colour}>
        <strong>{t.colour}</strong><span>{fmtSol(t.priceLamportsPerToken)} SOL each</span>
        <input aria-label={`${t.colour} token amount`} type="number" min="1" step="1" value={amount[t.colour] ?? "1"} onChange={e => setAmount(a => ({ ...a, [t.colour]: e.target.value }))} />
        <button className="btn small" disabled={busy || phase !== "pregame" || !t.tradingEnabled} onClick={() => void buy(t)}>{!t.tradingEnabled ? "Unavailable" : phase !== "pregame" ? "Pre-game only" : publicKey ? "Buy" : "Connect to buy"}</button>
      </div>)}
      {status && <p role="status">{status}</p>}
    </div>}
  </aside>;
}

export function LivePrediction({ matchId, authority }: { matchId: string; authority?: string }) {
  const { connection, publicKey, connect, sendTx, sendTxWith } = useWallet();
  const session = useSessionKey(connection, publicKey, sendTxWith);
  const [market, setMarket] = useState<{ closesAt: number; refundAt: number; status: number; yes: bigint; no: bigint } | null>(null);
  const [position, setPosition] = useState<ReturnType<typeof decodeBet> | null>(null);
  const [amount, setAmount] = useState("0.01");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [now, setNow] = useState(() => Math.floor(Date.now() / 1000));
  const refresh = useCallback(async () => {
    if (!authority || !matchId) { setMarket(null); setPosition(null); return; }
    try {
      const auth = new PublicKey(authority), address = liveMarketPda(matchId, auth);
      const info = await connection.getAccountInfo(address);
      if (!info) { setMarket(null); setPosition(null); return; }
      const disc = await accountDisc("LiveMarket");
      if (!info.owner.equals(PROGRAM_ID) || info.data.length < 90 || !disc.every((v, i) => info.data[i] === v) || !info.data.subarray(8, 40).equals(auth.toBuffer())) throw new Error("Invalid market account");
      const d = info.data;
      setMarket({ closesAt: Number(d.readBigInt64LE(56)), refundAt: Number(d.readBigInt64LE(64)), yes: d.readBigUInt64LE(72), no: d.readBigUInt64LE(80), status: d[88] });
      const p = publicKey && await connection.getAccountInfo(livePositionPda(address, publicKey));
      setPosition(p && p.owner.equals(PROGRAM_ID) ? decodeBet(p.data) : null);
      setMessage("");
    } catch (e) { setMarket(null); setMessage(`Could not load market: ${e instanceof Error ? e.message : String(e)}`); }
  }, [authority, matchId, connection, publicKey]);
  useEffect(() => { void refresh(); const timer = setInterval(() => { setNow(Math.floor(Date.now() / 1000)); void refresh(); }, 4000); return () => clearInterval(timer); }, [refresh]);
  async function transact(action: "yes" | "no" | "claim") {
    if (!publicKey) { await connect(); return; }
    if (!authority) return;
    try {
      setBusy(true);
      const auth = new PublicKey(authority);
      let sig: string;
      if (action === "claim") sig = session.active
        ? await session.send(await liveClaimIx(matchId, auth, publicKey, session.key!.publicKey))
        : await sendTx(await liveClaimIx(matchId, auth, publicKey));
      else {
        if (!/^\d+(\.\d{1,9})?$/.test(amount)) throw new Error("Enter a SOL amount with at most 9 decimal places");
        const [whole, fraction = ""] = amount.split(".");
        const lamports = BigInt(whole) * 1_000_000_000n + BigInt(fraction.padEnd(9, "0"));
        if (lamports <= 0n || lamports > 18446744073709551615n) throw new Error("Invalid amount");
        sig = session.active
          ? await session.send(await liveBetIx(matchId, auth, publicKey, action === "yes", lamports, session.key!.publicKey))
          : await sendTx(await liveBetIx(matchId, auth, publicKey, action === "yes", lamports));
        try {
          const old = JSON.parse(localStorage.getItem("solsus.live-markets.v1") ?? "[]");
          const entries = Array.isArray(old) ? old.filter((v: { matchId?: string; authority?: string }) => v?.matchId !== matchId || v?.authority !== authority) : [];
          localStorage.setItem("solsus.live-markets.v1", JSON.stringify([...entries, { matchId, authority }]));
        } catch { /* A disabled browser store does not affect the on-chain position. */ }
      }
      await refresh();
      setMessage(`Confirmed: ${sig.slice(0, 16)}…`);
    } catch (e) { setMessage(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  }
  async function run(fn: () => Promise<unknown>, done: string) {
    try { setBusy(true); await fn(); setMessage(done); }
    catch (e) { setMessage(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  }
  const open = market && market.status === 0 && now < market.closesAt;
  const claimable = market && position && !position.claimed && (market.status !== 0 || now >= market.refundAt);
  return <div className="match-panel"><h3>Will the crew win?</h3>
    {!publicKey && <button className="btn small" onClick={() => void connect()}>Connect wallet</button>}
    {!authority ? <p>Predictions are unavailable for this match.</p> : !market ? <p>Waiting for the match market.</p> : <>
      <p>{market.status === 1 ? "Resolved: YES" : market.status === 2 ? "Resolved: NO" : now >= market.refundAt ? "Refunds available" : open ? `Closes in ${Math.max(0, market.closesAt - now)} seconds` : "Closed — awaiting result"}</p>
      <p>YES {fmtSol(market.yes)} SOL · NO {fmtSol(market.no)} SOL</p>
      {position && <p>Your stake: YES {fmtSol(position.yesAmount)} · NO {fmtSol(position.noAmount)} SOL{position.claimed ? " · claimed" : ""}</p>}
      {open && <><input className="bet-input" aria-label="Stake in SOL" value={amount} onChange={e => setAmount(e.target.value)} /><div className="bet-buttons"><button className="bet-btn yes" disabled={busy} onClick={() => void transact("yes")}>YES</button><button className="bet-btn no" disabled={busy} onClick={() => void transact("no")}>NO</button></div></>}
      {claimable && <button className="btn small" disabled={busy} onClick={() => void transact("claim")}>Claim payout or refund</button>}
      {publicKey && <div className="session-key">
        {session.active
          ? <p>Quick bets on · session key {session.key!.publicKey.toBase58().slice(0, 4)}… · {fmtSol(BigInt(session.balance))} SOL left · until {new Date(session.validUntil * 1000).toLocaleTimeString()} <button className="btn small" disabled={busy} onClick={() => void run(session.end, "Session ended; unused SOL returned to your wallet.")}>End session</button></p>
          : session.key && session.balance > 5_000
          ? <p>Your quick-bets session expired with {fmtSol(BigInt(session.balance))} SOL unused. <button className="btn small" disabled={busy} onClick={() => void run(session.end, "Unused SOL returned to your wallet.")}>Return it to my wallet</button></p>
          : <p><button className="btn small" disabled={busy} onClick={() => void run(() => session.enable(50_000_000n), "Quick bets on: bets and claims no longer need a wallet popup.")}>Enable quick bets</button> One wallet approval creates a MagicBlock session key with a 0.05 SOL stake budget for one hour; payouts always go to your wallet.</p>}
      </div>}
    </>}
    {market && <MagicBlockProof matchId={matchId} authority={authority} settled={market.status !== 0} />}
    {message && <p role="status">{message}</p>}
  </div>;
}
