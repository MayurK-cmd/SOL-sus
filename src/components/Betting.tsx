"use client";

import { Connection, PublicKey } from "@solana/web3.js";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  BetRecord, LAMPORTS_PER_SOL, MarketState, PROGRAM_ID, accountDisc, betPda, claimIx, createMarketIx, decodeBet, decodeMarket, deleteMarketIx, fmtSol, placeBetIx, updateMarketIx, USER_MARKET_START,
} from "~/chain/program";
import { useWallet } from "~/hooks/useWallet";

const POLL_MS = 5000;
type Market = MarketState & { pubkey: PublicKey; userYes: bigint; userNo: bigint; claimed: boolean };
type Toast = { id: number; msg: string; type: "info" | "success" | "error" };

const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");

/** The connection that owns a market right now: its rollup while delegated, else the base layer. */
async function marketLayer(market: PublicKey): Promise<Connection | undefined> {
  try {
    const r = await fetch(`/api/chain/er?account=${market.toBase58()}&route=1`);
    if (!r.ok) return undefined;
    const j = (await r.json()) as { erUrl?: string | null };
    return j.erUrl ? new Connection(j.erUrl, "confirmed") : undefined;
  } catch {
    return undefined;
  }
}

export default function Betting() {
  const { connection, publicKey, activeWalletName, connect, disconnect, sendTx, sendTxOn, error } = useWallet();
  const [markets, setMarkets] = useState<Market[] | null>(null);
  const [balance, setBalance] = useState<number | null>(null);
  const [status, setStatus] = useState<{ text: string; color: "" | "green" | "red" | "pulse" }>({ text: "Connect a wallet to load live markets", color: "" });
  const [newQuestion, setNewQuestion] = useState("");
  const [newGameId, setNewGameId] = useState("");
  const [newIndex, setNewIndex] = useState("");
  const [editingKey, setEditingKey] = useState<string | null>(null);
  const [editQuestion, setEditQuestion] = useState("");
  const [amounts, setAmounts] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const loading = useRef(false);

  const toast = useCallback((msg: string, type: Toast["type"] = "info") => {
    const id = Date.now() + Math.random();
    setToasts((t) => [...t, { id, msg, type }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 5000);
  }, []);

  useEffect(() => {
    if (error) toast(error, "error");
  }, [error, toast]);

  const fetchMarkets = useCallback(async () => {
    if (loading.current) return;
    loading.current = true;
    setStatus({ text: "Loading on-chain markets...", color: "pulse" });
    try {
      const disc = hex(await accountDisc("MarketState"));
      const live: Market[] = [];
      const seen = new Set<string>();
      let layer = "base layer";

      const decorate = async (pubkey: PublicKey, data: Uint8Array): Promise<Market> => {
        const m = decodeMarket(data);
        let rec: BetRecord | null = null;
        if (publicKey) {
          try {
            const info = await connection.getAccountInfo(betPda(pubkey, publicKey));
            if (info) rec = decodeBet(info.data);
          } catch {}
        }
        return { ...m, pubkey, userYes: rec?.yesAmount ?? 0n, userNo: rec?.noAmount ?? 0n, claimed: rec?.claimed ?? false };
      };

      // The match this server is writing lives on the rollup while it runs, and getProgramAccounts
      // on the base layer cannot see delegated accounts, so ask the server for those first.
      try {
        const r = await fetch("/api/chain/markets", { cache: "no-store" });
        if (r.ok) {
          const { game } = (await r.json()) as { game: { erUrl: string; delegated: boolean; markets: { pubkey: string }[] } | null };
          if (game?.markets?.length) {
            const erConn = new Connection(game.erUrl, "confirmed");
            for (const mk of game.markets) {
              try {
                const info = await erConn.getAccountInfo(new PublicKey(mk.pubkey));
                if (!info) continue;
                live.push(await decorate(new PublicKey(mk.pubkey), info.data));
                seen.add(mk.pubkey);
              } catch {}
            }
            if (seen.size) layer = game.delegated ? "ephemeral rollup" : "base layer";
          }
        }
      } catch {
        /* server route unavailable: the base-layer scan below still works */
      }

      // Settled markets are committed back to the base layer, which is also where claims pay out.
      const all = await connection.getProgramAccounts(PROGRAM_ID);
      for (const { pubkey, account } of all) {
        if (seen.has(pubkey.toBase58())) continue;
        if (account.data.length < 8 || hex(account.data.slice(0, 8)) !== disc) continue;
        live.push(await decorate(pubkey, account.data));
      }

      live.sort((a, b) => Number(b.gameId - a.gameId) || a.marketIndex - b.marketIndex);
      setMarkets(live);
      setStatus(
        live.length
          ? { text: `${live.length} live markets · ${layer} · last updated ${new Date().toLocaleTimeString()}`, color: "green" }
          : { text: "No markets on-chain yet — start a game or create the first market below", color: "red" },
      );
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      setStatus({ text: "Load failed: " + msg, color: "red" });
      toast("Load failed: " + msg, "error");
    } finally {
      loading.current = false;
    }
  }, [connection, publicKey, toast]);

  // poll every 5 s while a wallet is connected
  useEffect(() => {
    if (!publicKey) return;
    connection.getBalance(publicKey).then((b) => setBalance(b / LAMPORTS_PER_SOL)).catch(() => {});
    fetchMarkets();
    const t = setInterval(fetchMarkets, POLL_MS);
    return () => clearInterval(t);
  }, [publicKey, connection, fetchMarkets]);

  const key = (m: Market) => `${m.gameId}-${m.marketIndex}`;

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
    const gidRaw = newGameId.trim() ? BigInt(newGameId.trim()) : (suggestedGameId ?? BigInt(Math.floor(Date.now() / 1000)));
    const idxRaw = newIndex.trim() !== "" ? Number(newIndex.trim()) : suggestedIndex;
    if (!Number.isInteger(idxRaw) || idxRaw < USER_MARKET_START || idxRaw > 255)
      return toast(`Market index must be ${USER_MARKET_START}–255 (lower indices are reserved for the game's own markets)`, "error");
    setBusy("create-market");
    try {
      toast("Creating market...");
      const sig = await sendTx(await createMarketIx(gidRaw, idxRaw, q, publicKey));
      toast(`Market created: ${sig.slice(0, 16)}...`, "success");
      setNewQuestion("");
      setTimeout(fetchMarkets, 2000);
    } catch (e) {
      toast("Create failed (index may already exist for this game): " + (e instanceof Error ? e.message : String(e)), "error");
    } finally {
      setBusy(null);
    }
  };

  const saveEdit = async (m: Market) => {
    if (!publicKey) return toast("Connect a wallet first", "error");
    const q = editQuestion.trim();
    if (!q) return toast("Enter a YES/NO question", "error");
    setBusy(key(m) + ":edit");
    try {
      const sig = await sendTx(await updateMarketIx(m.gameId, m.marketIndex, q, publicKey));
      toast(`Market updated: ${sig.slice(0, 16)}...`, "success");
      setEditingKey(null);
      setTimeout(fetchMarkets, 2000);
    } catch (e) {
      toast("Update failed: " + (e instanceof Error ? e.message : String(e)), "error");
    } finally {
      setBusy(null);
    }
  };

  const deleteMarket = async (m: Market) => {
    if (!publicKey) return toast("Connect a wallet first", "error");
    if (!window.confirm(`Delete market "${m.question}"? This refunds its rent to you and cannot be undone.`)) return;
    setBusy(key(m) + ":del");
    try {
      const sig = await sendTx(await deleteMarketIx(m.gameId, m.marketIndex, publicKey));
      toast(`Market deleted: ${sig.slice(0, 16)}...`, "success");
      setTimeout(fetchMarkets, 2000);
    } catch (e) {
      toast("Delete failed: " + (e instanceof Error ? e.message : String(e)), "error");
    } finally {
      setBusy(null);
    }
  };

  const placeBet = async (m: Market, yes: boolean) => {
    if (!publicKey) return toast("Connect a wallet first", "error");
    const sol = parseFloat((amounts[key(m)] ?? "").replace(",", "."));
    if (!sol || sol <= 0) return toast("Enter a valid SOL amount (e.g. 0.1)", "error");
    setBusy(key(m));
    try {
      toast("Sending transaction...");
      const sig = await sendTxOn((await marketLayer(m.pubkey)) ?? connection, await placeBetIx(m.gameId, m.marketIndex, yes, BigInt(Math.round(sol * LAMPORTS_PER_SOL)), publicKey));
      toast(`${yes ? "YES" : "NO"} bet confirmed: ${sig.slice(0, 16)}...`, "success");
      setTimeout(fetchMarkets, 2000);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      // SolSusError::BettingClosed = 6021 (0x1785): lock_game has run for this game
      if (/BettingClosed|0x1785|6021/.test(msg)) toast("Betting is closed for this match: the Imposter is being picked or the match has started.", "error");
      else toast("Bet failed: " + msg, "error");
    } finally {
      setBusy(null);
    }
  };

  const claim = async (m: Market) => {
    if (!publicKey) return toast("Connect a wallet first", "error");
    setBusy(key(m));
    try {
      toast("Claiming reward...");
      const sig = await sendTxOn((await marketLayer(m.pubkey)) ?? connection, await claimIx(m.gameId, m.marketIndex, publicKey));
      toast(`Reward claimed: ${sig.slice(0, 16)}...`, "success");
      setTimeout(fetchMarkets, 2000);
    } catch (e) {
      toast("Claim failed: " + (e instanceof Error ? e.message : String(e)), "error");
    } finally {
      setBusy(null);
    }
  };

  const list = markets ?? [];
  const volume = list.reduce((s, m) => s + m.yesPool + m.noPool, 0n);
  const open = list.filter((m) => !m.resolved).length;
  const myBets = list.filter((m) => m.userYes > 0n || m.userNo > 0n).length;
  const addr = publicKey?.toBase58();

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
          your market any time before the first bet lands.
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
          const canClaim = m.resolved && !m.claimed && ((m.outcome && m.userYes > 0n) || (!m.outcome && m.userNo > 0n));
          return (
            <div key={key(m)} className={"market-card" + (m.resolved ? " resolved" : "")}>
              <div className="market-header">
                <span className="market-id">
                  Game {String(m.gameId)} · Mkt #{m.marketIndex + 1}
                </span>
                <span className={"market-status " + (m.resolved ? "resolved" : "open")}>{m.resolved ? "Resolved" : "Open"}</span>
              </div>
              <div className="market-question">{m.question}</div>
              <div style={{ fontSize: 11, color: "#777", marginBottom: 6 }}>
                by {m.creator.toBase58().slice(0, 6)}…{m.creator.toBase58().slice(-4)}
                {publicKey && m.creator.equals(publicKey) ? " · yours" : ""}
              </div>
              {publicKey && m.creator.equals(publicKey) && !m.resolved && m.yesPool === 0n && m.noPool === 0n && (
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
              {!m.resolved ? (
                <>
                  <input
                    className="bet-input"
                    type="number"
                    step="0.001"
                    min="0.001"
                    placeholder="Amount (SOL)"
                    value={amounts[key(m)] ?? ""}
                    onChange={(e) => setAmounts((a) => ({ ...a, [key(m)]: e.target.value }))}
                  />
                  <div className="bet-buttons">
                    <button className="bet-btn yes" disabled={busy === key(m)} onClick={() => placeBet(m, true)}>Bet YES</button>
                    <button className="bet-btn no" disabled={busy === key(m)} onClick={() => placeBet(m, false)}>Bet NO</button>
                  </div>
                </>
              ) : (
                <>
                  <div className={"outcome-badge " + (m.outcome ? "yes" : "no")}>Outcome: {m.outcome ? "YES" : "NO"}</div>
                  {canClaim && (
                    <button className="claim-btn" disabled={busy === key(m)} onClick={() => claim(m)}>Claim Reward</button>
                  )}
                </>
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
