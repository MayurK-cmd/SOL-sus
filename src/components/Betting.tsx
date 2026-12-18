"use client";

import { Connection, PublicKey } from "@solana/web3.js";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  LAMPORTS_PER_SOL, MarketState, PROGRAM_ID, USER_MARKET_START, accountDisc, createMarketIx, decodeMarket, deleteMarketIx,
  fmtSol, updateMarketIx,
} from "~/chain/program";
import {
  DLP, GameStatus, MAX_POSITIONS, TicketView, decodeGameState, decodeTicket, gamePda, ixClaimTicket, ixDelegateMarket,
  ixDelegateTicket, ixOpenTicket, ixPlaceBet, ixSettleAccounts, marketPda, ticketPda,
} from "~/chain/ix";
import { rollupFor } from "~/chain/magicblock";
import { SESSION_HOURS, StoredSession, endSessionIxs, forgetSession, loadSession, newSession, saveSession, sendAsSession } from "~/chain/session";
import { useWallet } from "~/hooks/useWallet";

const POLL_MS = 5000;
/** Only the most recent games get a ticket lookup on each poll. */
const GAMES_TRACKED = 4;
type Market = MarketState & { pubkey: PublicKey; onRollup: boolean; userYes: bigint; userNo: bigint };
type Toast = { id: number; msg: string; type: "info" | "success" | "error" };
/** Where a game and the caller's ticket for it currently live. */
interface GameView {
  gameId: bigint;
  status: GameStatus | null;
  /** Rollup RPC while the game is delegated. */
  erUrl: string | null;
  ticket: TicketView | null;
  ticketOnRollup: boolean;
}

/** The match the server is writing (GET /api/chain/markets). */
interface ActiveGame { gameId: number; erUrl: string; delegated: boolean; validator: string; markets: { pubkey: string }[] }

const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Program errors a bettor can hit, with what to tell them (SolSusError numbers from lib.rs). */
function friendly(msg: string): string {
  if (/BettingClosed|0x1785|6021/.test(msg)) return "Betting is closed for this match: the Imposter is being picked or the match has started.";
  if (/InsufficientBalance|0x178b|6027/.test(msg)) return "Not enough left on your ticket for this bet.";
  if (/TooManyPositions|0x178c|6028/.test(msg)) return `A ticket can hold bets on ${MAX_POSITIONS} markets.`;
  if (/InvalidSession|0x178a|6026/.test(msg)) return "Your quick-bet session expired. Start a new one or bet with your wallet.";
  return msg;
}

export default function Betting() {
  const { connection, publicKey, activeWalletName, connect, disconnect, sendTx, sendTxOn, sendTxWith, error } = useWallet();
  const [markets, setMarkets] = useState<Market[] | null>(null);
  const [games, setGames] = useState<Record<string, GameView>>({});
  const [balance, setBalance] = useState<number | null>(null);
  const [status, setStatus] = useState<{ text: string; color: "" | "green" | "red" | "pulse" }>({ text: "Connect a wallet to load live markets", color: "" });
  const [newQuestion, setNewQuestion] = useState("");
  const [newGameId, setNewGameId] = useState("");
  const [newIndex, setNewIndex] = useState("");
  const [editingKey, setEditingKey] = useState<string | null>(null);
  const [editQuestion, setEditQuestion] = useState("");
  const [amounts, setAmounts] = useState<Record<string, string>>({});
  const [deposits, setDeposits] = useState<Record<string, string>>({});
  const [session, setSession] = useState<StoredSession | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const loading = useRef(false);

  const toast = useCallback((msg: string, type: Toast["type"] = "info") => {
    const id = Date.now() + Math.random();
    setToasts((t) => [...t, { id, msg, type }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 6000);
  }, []);

  useEffect(() => {
    if (error) toast(error, "error");
  }, [error, toast]);

  useEffect(() => {
    setSession(publicKey ? loadSession(publicKey) : null);
  }, [publicKey]);

  /** Read accounts from the base layer, and from the rollup for those the delegation program owns. */
  const readLayered = useCallback(async (keys: PublicKey[], erHint: string | null) => {
    const base = await connection.getMultipleAccountsInfo(keys);
    const out: { data: Uint8Array; onRollup: boolean; erUrl: string | null }[] = [];
    for (let i = 0; i < keys.length; i++) {
      const b = base[i];
      if (!b) { out.push({ data: new Uint8Array(), onRollup: false, erUrl: null }); continue; }
      if (!b.owner.equals(DLP)) { out.push({ data: b.data, onRollup: false, erUrl: null }); continue; }
      const url = erHint ?? (await rollupFor(keys[i]).catch(() => null));
      const live = url ? await new Connection(url, "confirmed").getAccountInfo(keys[i]).catch(() => null) : null;
      // a delegated account the rollup has not loaded yet still has its last committed data on base
      out.push({ data: live?.data ?? b.data, onRollup: true, erUrl: url });
    }
    return out;
  }, [connection]);

  const fetchMarkets = useCallback(async () => {
    if (loading.current) return;
    loading.current = true;
    setStatus({ text: "Loading on-chain markets...", color: "pulse" });
    try {
      const disc = hex(await accountDisc("MarketState"));
      const live = new Map<string, Market>();
      let active: ActiveGame | null = null;

      // The match this server is writing lives on the rollup while it runs, and getProgramAccounts
      // on the base layer cannot see delegated accounts: read the server's markets and every
      // possible user market (indices 128-255) of that game from the rollup.
      try {
        const r = await fetch("/api/chain/markets", { cache: "no-store" });
        if (r.ok) active = ((await r.json()) as { game: ActiveGame | null }).game;
      } catch { /* server route unavailable: the base-layer scan below still works */ }
      if (active?.delegated) {
        const er = new Connection(active.erUrl, "confirmed");
        const keys = [
          ...active.markets.map((m) => new PublicKey(m.pubkey)),
          ...Array.from({ length: 256 - USER_MARKET_START }, (_, i) => marketPda(active!.gameId, USER_MARKET_START + i)),
        ];
        for (let i = 0; i < keys.length; i += 100) {
          const infos = await er.getMultipleAccountsInfo(keys.slice(i, i + 100)).catch(() => []);
          infos.forEach((info, j) => {
            if (!info || !info.owner.equals(PROGRAM_ID) || hex(info.data.slice(0, 8)) !== disc) return;
            const pk = keys[i + j];
            live.set(pk.toBase58(), { ...decodeMarket(info.data), pubkey: pk, onRollup: true, userYes: 0n, userNo: 0n });
          });
        }
      }

      // Base layer: undelegated markets (settled, or games recorded without a rollup).
      const all = await connection.getProgramAccounts(PROGRAM_ID, { filters: [{ memcmp: { offset: 0, bytes: Buffer.from(disc, "hex").toString("base64"), encoding: "base64" } }] });
      for (const { pubkey, account } of all) {
        if (live.has(pubkey.toBase58())) continue;
        live.set(pubkey.toBase58(), { ...decodeMarket(account.data), pubkey, onRollup: false, userYes: 0n, userNo: 0n });
      }

      // Game state and the caller's ticket for the most recent games.
      const gameIds = [...new Set([...live.values()].map((m) => m.gameId.toString()))]
        .map(BigInt).sort((a, b) => (b > a ? 1 : -1)).slice(0, GAMES_TRACKED);
      const views: Record<string, GameView> = {};
      for (const gid of gameIds) {
        const hint = active && BigInt(active.gameId) === gid && active.delegated ? active.erUrl : null;
        const keys = [gamePda(gid), ...(publicKey ? [ticketPda(gid, publicKey)] : [])];
        const [g, t] = await readLayered(keys, hint);
        views[gid.toString()] = {
          gameId: gid,
          status: g.data.length ? decodeGameState(g.data).status : null,
          erUrl: g.onRollup ? g.erUrl : null,
          ticket: t && t.data.length ? decodeTicket(t.data) : null,
          ticketOnRollup: !!t?.onRollup,
        };
      }
      for (const m of live.values()) {
        const pos = views[m.gameId.toString()]?.ticket?.positions.find((p) => p.marketIndex === m.marketIndex);
        if (pos) { m.userYes = pos.yes; m.userNo = pos.no; }
      }

      const list = [...live.values()].sort((a, b) => Number(b.gameId - a.gameId) || a.marketIndex - b.marketIndex);
      setMarkets(list);
      setGames(views);
      const onRollup = list.filter((m) => m.onRollup).length;
      setStatus(
        list.length
          ? { text: `${list.length} markets · ${onRollup} live on the MagicBlock rollup · updated ${new Date().toLocaleTimeString()}`, color: "green" }
          : { text: "No markets on-chain yet — start a game or create the first market below", color: "red" },
      );
    } catch (e) {
      setStatus({ text: "Load failed: " + errText(e), color: "red" });
      toast("Load failed: " + errText(e), "error");
    } finally {
      loading.current = false;
    }
  }, [connection, publicKey, readLayered, toast]);

  // poll every 5 s while a wallet is connected
  useEffect(() => {
    if (!publicKey) return;
    const refreshBalance = () => connection.getBalance(publicKey).then((b) => setBalance(b / LAMPORTS_PER_SOL)).catch(() => {});
    refreshBalance();
    fetchMarkets();
    const t = setInterval(() => { fetchMarkets(); refreshBalance(); }, POLL_MS);
    return () => clearInterval(t);
  }, [publicKey, connection, fetchMarkets]);

  const key = (m: Market) => `${m.gameId}-${m.marketIndex}`;
  const run = async (id: string, label: string, fn: () => Promise<string | void>) => {
    if (!publicKey) return toast("Connect a wallet first", "error");
    setBusy(id);
    try {
      const sig = await fn();
      toast(sig ? `${label}: ${sig.slice(0, 16)}...` : label, "success");
      setTimeout(fetchMarkets, 1500);
    } catch (e) {
      toast(friendly(errText(e)), "error");
    } finally {
      setBusy(null);
    }
  };

  // Suggested next (gameId, index) from loaded markets: latest game, then
  // one past its highest user market index. Indices below USER_MARKET_START
  // are reserved for the server's markets. Users can override both fields.
  const suggestedGameId = markets?.length ? markets.reduce((mx, m) => (m.gameId > mx ? m.gameId : mx), 0n) : null;
  const suggestedIndex = markets?.length && suggestedGameId !== null
    ? Math.min(255, markets.filter((m) => m.gameId === suggestedGameId).reduce((mx, m) => Math.max(mx, m.marketIndex), USER_MARKET_START - 1) + 1)
    : USER_MARKET_START;

  const createMarket = async () => {
    if (!publicKey) return toast("Connect a wallet first", "error");
    const q = newQuestion.trim();
    if (!q) return toast("Enter a YES/NO question", "error");
    if ([...q].length > 128) return toast("Question too long (max 128 chars)", "error");
    const gid = newGameId.trim() ? BigInt(newGameId.trim()) : (suggestedGameId ?? BigInt(Math.floor(Date.now() / 1000)));
    const idx = newIndex.trim() !== "" ? Number(newIndex.trim()) : suggestedIndex;
    if (!Number.isInteger(idx) || idx < USER_MARKET_START || idx > 255)
      return toast(`Market index must be ${USER_MARKET_START}–255 (lower indices are reserved for the game's own markets)`, "error");
    // A market for a game on the rollup must be delegated too, or bets (which run there) cannot reach it.
    const gameOnRollup = !!games[gid.toString()]?.erUrl;
    await run("create-market", gameOnRollup ? "Market created and moved to the rollup" : "Market created", async () => {
      const ixs = [await createMarketIx(gid, idx, q, publicKey)];
      if (gameOnRollup) ixs.push(ixDelegateMarket(publicKey, gid, idx));
      const sig = await sendTx(...ixs);
      setNewQuestion("");
      return sig;
    });
  };

  const saveEdit = (m: Market) => run(key(m) + ":edit", "Market updated", async () => {
    const q = editQuestion.trim();
    if (!q) throw new Error("Enter a YES/NO question");
    const sig = await sendTx(await updateMarketIx(m.gameId, m.marketIndex, q, publicKey!));
    setEditingKey(null);
    return sig;
  });

  const deleteMarket = (m: Market) => {
    if (!window.confirm(`Delete market "${m.question}"? This refunds its rent to you and cannot be undone.`)) return;
    return run(key(m) + ":del", "Market deleted", async () => sendTx(await deleteMarketIx(m.gameId, m.marketIndex, publicKey!)));
  };

  /** Fund a ticket for a game; on a rollup game it is delegated in the same transaction. */
  const deposit = (g: GameView) => run(`deposit-${g.gameId}`, g.erUrl ? "Deposit moved to the rollup" : "Deposit confirmed", async () => {
    const sol = parseFloat((deposits[g.gameId.toString()] ?? "").replace(",", "."));
    if (!sol || sol <= 0) throw new Error("Enter a SOL amount to deposit (e.g. 0.2)");
    const ixs = [ixOpenTicket(publicKey!, g.gameId, BigInt(Math.round(sol * LAMPORTS_PER_SOL)))];
    if (g.erUrl) ixs.push(ixDelegateTicket(publicKey!, g.gameId));
    return sendTx(...ixs);
  });

  const placeBet = (m: Market, yes: boolean) => run(key(m), `${yes ? "YES" : "NO"} bet confirmed`, async () => {
    const sol = parseFloat((amounts[key(m)] ?? "").replace(",", "."));
    if (!sol || sol <= 0) throw new Error("Enter a valid SOL amount (e.g. 0.1)");
    const lamports = BigInt(Math.round(sol * LAMPORTS_PER_SOL));
    const g = games[m.gameId.toString()];
    if (!g?.ticket) throw new Error("Deposit SOL into a ticket for this game first (panel above the markets).");
    if (g.ticket.balance < lamports) throw new Error(`Your ticket has ${fmtSol(g.ticket.balance)} SOL left.`);
    if (m.onRollup !== g.ticketOnRollup) throw new Error("This market and your ticket are on different layers; wait for the match to start or settle.");
    const layer = m.onRollup && g.erUrl ? new Connection(g.erUrl, "confirmed") : connection;
    // On the rollup, a session key signs alone (no popup, no fee); otherwise the wallet signs.
    if (session && m.onRollup) return sendAsSession(layer, session, ixPlaceBet(m.gameId, m.marketIndex, yes, lamports, publicKey!, session.keypair.publicKey));
    return sendTxOn(layer, ixPlaceBet(m.gameId, m.marketIndex, yes, lamports, publicKey!));
  });

  /** Move the ticket back to the base layer if needed, then pay it out (winnings + unspent deposit). */
  const claimTicket = (g: GameView) => run(`claim-${g.gameId}`, "Ticket paid out", async () => {
    if (!g.ticket) throw new Error("No ticket for this game");
    if (g.ticketOnRollup) {
      if (!g.erUrl) throw new Error("The rollup for this game is not reachable right now");
      toast("Moving your ticket back to Solana (MagicBlock commit)...");
      await sendTxOn(new Connection(g.erUrl, "confirmed"), ixSettleAccounts(publicKey!, g.gameId, [ticketPda(g.gameId, publicKey!)]));
      for (let n = 0; n < 60; n++) {
        const info = await connection.getAccountInfo(ticketPda(g.gameId, publicKey!));
        if (info?.owner.equals(PROGRAM_ID)) break;
        await new Promise((r) => setTimeout(r, 1000));
      }
    }
    return sendTx(ixClaimTicket(g.gameId, publicKey!, g.ticket.positions.map((p) => p.marketIndex)));
  });

  const startSession = () => run("session", `Quick bets on for ${SESSION_HOURS} h`, async () => {
    const { session: s, ix } = newSession(publicKey!);
    const sig = await sendTxWith(connection, [s.keypair], ix);
    saveSession(publicKey!, s);
    setSession(s);
    return sig;
  });

  const endSession = () => run("session", "Quick bets off", async () => {
    if (!session) return;
    const sig = await sendTxWith(connection, [session.keypair], ...(await endSessionIxs(connection, publicKey!, session)));
    forgetSession(publicKey!);
    setSession(null);
    return sig;
  });

  const list = markets ?? [];
  const volume = list.reduce((s, m) => s + m.yesPool + m.noPool, 0n);
  const open = list.filter((m) => !m.resolved).length;
  const myBets = list.filter((m) => m.userYes > 0n || m.userNo > 0n).length;
  const addr = publicKey?.toBase58();
  const gameList = Object.values(games).sort((a, b) => (b.gameId > a.gameId ? 1 : -1));

  return (
    <div className="container">
      <header className="top">
        <div>
          <Link href="/" className="logo-img" aria-label="SolSus home">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src="/logo.png" alt="SolSus" />
          </Link>
          <span className="network-badge">Solana · MagicBlock devnet</span>
        </div>
        <div style={{ textAlign: "right" }}>
          <button className={"btn" + (publicKey ? " connected" : "")} onClick={() => (publicKey ? disconnect() : connect())}>
            {publicKey ? `Disconnect${activeWalletName ? " · " + activeWalletName : ""}` : "Connect Wallet"}
          </button>
          {addr && (
            <div style={{ fontSize: 14, color: "#aaa", marginTop: 5 }}>
              {addr.slice(0, 6)}...{addr.slice(-4)}
              {balance !== null && ` · ${balance.toFixed(4)} SOL`}
            </div>
          )}
        </div>
      </header>

      <div className="statusbar">
        <div className={"dot " + status.color} />
        <span>{status.text}</span>
        <Link href="/watch" style={{ marginLeft: "auto" }}>
          Watch a match →
        </Link>
      </div>

      <div className="stats-bar">
        <Stat label="Total Markets" value={markets ? String(list.length) : "-"} />
        <Stat label="Open Markets" value={markets ? String(open) : "-"} />
        <Stat label="Total Volume" value={markets ? `${fmtSol(volume)} SOL` : "-"} />
        <Stat label="Your Active Bets" value={markets ? String(myBets) : "-"} />
      </div>

      {publicKey && (
        <div className="market-card" style={{ marginBottom: 20 }}>
          <div className="market-header">
            <span className="market-id">Your tickets</span>
            <span className={"market-status " + (session ? "open" : "resolved")}>
              {session ? `Quick bets on · until ${new Date(session.validUntil * 1000).toLocaleTimeString()}` : "Quick bets off"}
            </span>
          </div>
          <p style={{ fontSize: 13, color: "#aaa", margin: "8px 0" }}>
            Bets run on a MagicBlock ephemeral rollup while a match is live: deposit SOL into a ticket for the game
            once, then bet from it with no fees. <b>Quick bets</b> adds a MagicBlock session key so bets need no wallet
            popup ({SESSION_HOURS} h; it can only place bets from your tickets, never withdraw). After the match, claim
            the ticket to receive your winnings and whatever you did not bet.
          </p>
          <div className="bet-buttons" style={{ marginBottom: 10 }}>
            {session ? (
              <button className="btn ghost small" disabled={busy === "session"} onClick={endSession}>End quick bets</button>
            ) : (
              <button className="btn ghost small" disabled={busy === "session"} onClick={startSession}>Enable quick bets</button>
            )}
          </div>
          {!gameList.length && <div style={{ fontSize: 12, color: "#888" }}>No recent games.</div>}
          {gameList.map((g) => {
            const gid = g.gameId.toString();
            const over = g.status === "Finished" || g.status === "Cancelled";
            return (
              <div key={gid} style={{ borderTop: "1px solid #333", padding: "8px 0", display: "flex", gap: 12, alignItems: "center", flexWrap: "wrap" }}>
                <span style={{ minWidth: 220 }}>
                  Game {gid} · {g.status ?? "?"}
                  {g.erUrl ? " · on rollup" : ""}
                </span>
                {g.ticket ? (
                  <span style={{ fontSize: 13, color: "#ccc" }}>
                    {fmtSol(g.ticket.balance)} SOL unbet · {g.ticket.positions.length}/{MAX_POSITIONS} markets
                  </span>
                ) : (
                  <span style={{ fontSize: 13, color: "#777" }}>no ticket</span>
                )}
                {g.status === "Created" && !(g.ticket && g.ticketOnRollup) && (
                  <>
                    <input
                      className="bet-input"
                      style={{ maxWidth: 140, margin: 0 }}
                      type="number"
                      step="0.01"
                      min="0.01"
                      placeholder="SOL"
                      value={deposits[gid] ?? ""}
                      onChange={(e) => setDeposits((d) => ({ ...d, [gid]: e.target.value }))}
                    />
                    <button className="bet-btn yes" disabled={busy === `deposit-${gid}`} onClick={() => deposit(g)}>
                      {g.ticket ? "Top up" : "Deposit"}
                    </button>
                  </>
                )}
                {g.status === "Created" && g.ticket && g.ticketOnRollup && (
                  <span style={{ fontSize: 12, color: "#888" }}>ticket is on the rollup (top-ups open again after the match)</span>
                )}
                {over && g.ticket && (
                  <button className="claim-btn" style={{ marginTop: 0 }} disabled={busy === `claim-${gid}`} onClick={() => claimTicket(g)}>
                    {g.ticketOnRollup ? "Settle & claim" : "Claim"}
                  </button>
                )}
              </div>
            );
          })}
        </div>
      )}

      <div style={{ display: "flex", alignItems: "center", marginBottom: 20, gap: 16 }}>
        <h2 className="section-title">Live Markets</h2>
        <button className="btn ghost small" style={{ marginLeft: 0 }} onClick={fetchMarkets} disabled={!publicKey}>
          Refresh
        </button>
      </div>

      <div className="market-card" style={{ marginBottom: 20 }}>
        <div className="market-header">
          <span className="market-id">Create a YES/NO market</span>
          <span className="market-status open">Community</span>
        </div>
        <p style={{ fontSize: 13, color: "#aaa", margin: "8px 0" }}>
          Auto-generated game markets appear below automatically. You can also create your own —
          game id defaults to the latest game, index to the next free slot. You can edit or delete
          your market before the first bet lands, while it is still on the base layer.
        </p>
        <input
          className="bet-input"
          type="text"
          maxLength={128}
          placeholder="Question, e.g. Will Red be the imposter?"
          value={newQuestion}
          onChange={(e) => setNewQuestion(e.target.value)}
          disabled={!publicKey}
        />
        <div style={{ display: "flex", gap: 8, marginTop: 8, flexWrap: "wrap" }}>
          <input
            className="bet-input"
            type="number"
            min="0"
            placeholder={`Game ID${suggestedGameId !== null ? ` (latest: ${suggestedGameId})` : ""}`}
            value={newGameId}
            onChange={(e) => setNewGameId(e.target.value)}
            disabled={!publicKey}
            style={{ maxWidth: 220 }}
          />
          <input
            className="bet-input"
            type="number"
            min={USER_MARKET_START}
            max="255"
            placeholder={`Index (next free: ${suggestedIndex})`}
            value={newIndex}
            onChange={(e) => setNewIndex(e.target.value)}
            disabled={!publicKey}
            style={{ maxWidth: 200 }}
          />
          <button className="bet-btn yes" disabled={!publicKey || busy === "create-market"} onClick={createMarket}>
            {busy === "create-market" ? "Creating..." : "Create Market"}
          </button>
        </div>
        {!publicKey && <div style={{ fontSize: 12, color: "#888", marginTop: 6 }}>Connect Backpack, Solflare, Phantom or MetaMask to create a market.</div>}
      </div>

      <div className="markets-grid">
        {!list.length && (
          <div className="empty-state">
            <h3>{publicKey ? "No live markets found" : "Connect a wallet to begin"}</h3>
            <p>Live on-chain markets will appear here once a game is running — or create one above.</p>
          </div>
        )}
        {list.map((m) => {
          const tot = m.yesPool + m.noPool;
          const yPct = tot > 0n ? (Number(m.yesPool) * 100) / Number(tot) : 50;
          const hasBet = m.userYes > 0n || m.userNo > 0n;
          const g = games[m.gameId.toString()];
          const bettingOpen = !m.resolved && (g?.status ?? "Created") === "Created";
          return (
            <div key={key(m)} className={"market-card" + (m.resolved ? " resolved" : "")}>
              <div className="market-header">
                <span className="market-id">
                  Game {String(m.gameId)} · Mkt #{m.marketIndex + 1}
                  {m.onRollup ? " · rollup" : ""}
                </span>
                <span className={"market-status " + (m.resolved ? "resolved" : "open")}>
                  {m.resolved ? "Resolved" : bettingOpen ? "Open" : "Closed"}
                </span>
              </div>
              <div className="market-question">{m.question}</div>
              <div style={{ fontSize: 11, color: "#777", marginBottom: 6 }}>
                by {m.creator.toBase58().slice(0, 6)}…{m.creator.toBase58().slice(-4)}
                {publicKey && m.creator.equals(publicKey) ? " · yours" : ""}
              </div>
              {publicKey && m.creator.equals(publicKey) && !m.onRollup && !m.resolved && m.yesPool === 0n && m.noPool === 0n && (
                editingKey === key(m) ? (
                  <div style={{ marginBottom: 8 }}>
                    <input
                      className="bet-input"
                      type="text"
                      maxLength={128}
                      value={editQuestion}
                      onChange={(e) => setEditQuestion(e.target.value)}
                    />
                    <div className="bet-buttons">
                      <button className="bet-btn yes" disabled={busy === key(m) + ":edit"} onClick={() => saveEdit(m)}>Save</button>
                      <button className="bet-btn no" onClick={() => setEditingKey(null)}>Cancel</button>
                    </div>
                  </div>
                ) : (
                  <div className="bet-buttons" style={{ marginBottom: 8 }}>
                    <button className="btn ghost small" onClick={() => { setEditingKey(key(m)); setEditQuestion(m.question); }}>Edit</button>
                    <button className="btn ghost small" disabled={busy === key(m) + ":del"} onClick={() => deleteMarket(m)}>
                      {busy === key(m) + ":del" ? "Deleting..." : "Delete"}
                    </button>
                  </div>
                )
              )}
              <div className="market-pools">
                <div className="pool yes">
                  <div className="pool-label">YES Pool</div>
                  <div className="pool-amount">{fmtSol(m.yesPool)} SOL</div>
                  <div className="pool-odds">{yPct.toFixed(1)}%</div>
                </div>
                <div className="pool no">
                  <div className="pool-label">NO Pool</div>
                  <div className="pool-amount">{fmtSol(m.noPool)} SOL</div>
                  <div className="pool-odds">{(100 - yPct).toFixed(1)}%</div>
                </div>
              </div>
              {bettingOpen ? (
                <>
                  <input
                    className="bet-input"
                    type="number"
                    step="0.001"
                    min="0.001"
                    placeholder={g?.ticket ? `Amount (SOL, ${fmtSol(g.ticket.balance)} on ticket)` : "Deposit into a ticket first"}
                    value={amounts[key(m)] ?? ""}
                    onChange={(e) => setAmounts((a) => ({ ...a, [key(m)]: e.target.value }))}
                  />
                  <div className="bet-buttons">
                    <button className="bet-btn yes" disabled={busy === key(m)} onClick={() => placeBet(m, true)}>Bet YES</button>
                    <button className="bet-btn no" disabled={busy === key(m)} onClick={() => placeBet(m, false)}>Bet NO</button>
                  </div>
                </>
              ) : m.resolved ? (
                <div className={"outcome-badge " + (m.outcome ? "yes" : "no")}>Outcome: {m.outcome ? "YES" : "NO"}</div>
              ) : (
                <div style={{ fontSize: 12, color: "#888" }}>Betting closed — the match is being played.</div>
              )}
              {hasBet && (
                <div style={{ marginTop: 10, fontSize: 12, color: "#888" }}>
                  Your bets: {m.userYes > 0n && `YES ${fmtSol(m.userYes)} SOL  `}
                  {m.userNo > 0n && `NO ${fmtSol(m.userNo)} SOL`}
                </div>
              )}
            </div>
          );
        })}
      </div>

      <div className="toasts">
        {toasts.map((t) => (
          <div key={t.id} className={"toast " + t.type}>{t.msg}</div>
        ))}
      </div>
    </div>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="stat-card">
      <div className="stat-value">{value}</div>
      <div className="stat-label">{label}</div>
    </div>
  );
}
