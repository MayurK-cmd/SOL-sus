"use client";

import { PublicKey } from "@solana/web3.js";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import {
  AgentTokenState, LAMPORTS_PER_SOL,PROGRAM_ID, PrizePoolState, accountDisc, agentTokenPda, ataAddress,
  buyAgentTokensIx, claimPlatformFeeIx, claimPrizeRewardIx, createAgentTokenIx, createPrizePoolIx, createTokenRewardIx,
  decodeAgentToken, decodePrizePool, depositPrizeIx, distributePrizeRewardsIx, fetchConfigAdmin, fmtSol,
  prizePoolPda, sellAgentTokensIx, setAgentTokenPriceIx, setAgentTradingIx, tokenRewardPda,
  updateAgentTokenStatsIx,
} from "~/chain/program";
import { COLOURS } from "~/engine/constants";
import { useWallet } from "~/hooks/useWallet";

const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
type Toast = { id: number; msg: string; type: "info" | "success" | "error" };

export default function TradePage() {
  const { connection, publicKey, activeWalletName, connect, disconnect, sendTx, error } = useWallet();
  const [tokens, setTokens] = useState<AgentTokenState[] | null>(null);
  const [balances, setBalances] = useState<Record<string, bigint>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [amounts, setAmounts] = useState<Record<string, string>>({});

  // create-token form
  const [newColour, setNewColour] = useState("Red");
  const [newPersonality, setNewPersonality] = useState("balanced");
  const [newPriceSol, setNewPriceSol] = useState("0.001");

  // prize pool
  const [poolGameId, setPoolGameId] = useState("");
  const [pool, setPool] = useState<PrizePoolState | null>(null);
  const [poolExists, setPoolExists] = useState<boolean | null>(null);
  const [platformWallet, setPlatformWallet] = useState("");
  const [depositSol, setDepositSol] = useState("0.1");
  const [shares, setShares] = useState<{ colour: string; pct: string }[]>([{ colour: "Red", pct: "100" }]);
  const [claimColour, setClaimColour] = useState("");

  const toast = useCallback((msg: string, type: Toast["type"] = "info") => {
    const id = Date.now() + Math.random();
    setToasts((t) => [...t, { id, msg, type }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 6000);
  }, []);

  useEffect(() => { if (error) toast(error, "error"); }, [error, toast]);

  // Creating agent tokens and prize pools is admin-only on-chain (Config PDA); hide those forms
  // from everyone else instead of letting the transaction fail.
  const [configAdmin, setConfigAdmin] = useState<PublicKey | null | undefined>(undefined);
  useEffect(() => { fetchConfigAdmin(connection).then(setConfigAdmin).catch(() => setConfigAdmin(null)); }, [connection]);
  const isConfigAdmin = !!publicKey && !!configAdmin && configAdmin.equals(publicKey);

  const fetchTokens = useCallback(async () => {
    try {
      const disc = hex(await accountDisc("AgentTokenState"));
      const all = await connection.getProgramAccounts(PROGRAM_ID);
      const found = all
        .filter(({ account }) => account.data.length >= 8 && hex(account.data.slice(0, 8)) === disc)
        .map(({ pubkey, account }) => ({ pubkey, state: decodeAgentToken(account.data) }))
        .sort((a, b) => a.state.colour.localeCompare(b.state.colour));
      setTokens(found.map((f) => f.state));
      if (publicKey) {
        const bal: Record<string, bigint> = {};
        for (const f of found) {
          try {
            const info = await connection.getTokenAccountBalance(ataAddress(publicKey, f.state.mint));
            bal[f.state.colour] = BigInt(info.value.amount);
          } catch { bal[f.state.colour] = 0n; }
        }
        setBalances(bal);
      }
    } catch (e) {
      toast("Failed to load agent tokens: " + (e instanceof Error ? e.message : String(e)), "error");
    }
  }, [connection, publicKey, toast]);

  useEffect(() => { fetchTokens(); }, [fetchTokens]);

  const gid = () => {
    const raw = poolGameId.trim();
    if (!raw) throw new Error("Enter a game ID");
    return BigInt(raw);
  };

  const fetchPool = useCallback(async () => {
    try {
      const info = await connection.getAccountInfo(prizePoolPda(gid()));
      if (!info) { setPool(null); setPoolExists(false); return; }
      setPool(decodePrizePool(info.data)); setPoolExists(true);
    } catch { setPoolExists(false); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [connection, poolGameId]);

  const run = async (label: string, fn: () => Promise<string>) => {
    setBusy(label);
    try {
      const sig = await fn();
      toast(`Confirmed: ${sig.slice(0, 16)}...`, "success");
      setTimeout(() => { fetchTokens(); fetchPool(); }, 1500);
    } catch (e) {
      toast("Failed: " + (e instanceof Error ? e.message : String(e)), "error");
    } finally { setBusy(null); }
  };

  const needWallet = () => { if (!publicKey) { toast("Connect a wallet first (Backpack, Solflare, Phantom or MetaMask)", "error"); return true; } return false; };

  const createToken = () => {
    if (needWallet()) return;
    const price = BigInt(Math.round(parseFloat(newPriceSol || "0") * LAMPORTS_PER_SOL));
    if (!newColour.trim() || price <= 0n) return toast("Enter a colour and a price > 0 SOL", "error");
    run("create-token", async () => sendTx(await createAgentTokenIx(newColour.trim(), newPersonality.trim() || "balanced", price, publicKey!)));
  };

  const buySell = (t: AgentTokenState, buy: boolean) => {
    if (needWallet()) return;
    const amt = BigInt(amounts[t.colour] || "0");
    if (amt <= 0n) return toast("Enter a whole-token amount", "error");
    run(`${buy ? "buy" : "sell"}:${t.colour}`, async () =>
      sendTx(await (buy ? buyAgentTokensIx(t.colour, amt, publicKey!) : sellAgentTokensIx(t.colour, amt, publicKey!))));
  };

  const tokenAdmin = (t: AgentTokenState, action: "toggle" | "price" | "stats", won = false) => {
    if (needWallet()) return;
    if (action === "toggle") void run(`tog:${t.colour}`, async () => sendTx(await setAgentTradingIx(t.colour, !t.tradingEnabled, publicKey!)));
    if (action === "price") {
      const p = BigInt(Math.round(parseFloat(amounts[`${t.colour}:price`] || "0") * LAMPORTS_PER_SOL));
      if (p <= 0n) return toast("Enter new price in SOL in the token's amount box", "error");
      void run(`price:${t.colour}`, async () => sendTx(await setAgentTokenPriceIx(t.colour, p, publicKey!)));
    }
    if (action === "stats") void run(`stats:${t.colour}`, async () => sendTx(await updateAgentTokenStatsIx(t.colour, won, publicKey!)));
  };

  const poolCreate = () => {
    if (needWallet()) return;
    let pw: PublicKey;
    try { pw = new PublicKey(platformWallet.trim() || publicKey!.toBase58()); } catch { return toast("Invalid platform wallet address", "error"); }
    run("pool-create", async () => sendTx(await createPrizePoolIx(gid(), pw, publicKey!)));
  };

  const poolDeposit = () => {
    if (needWallet()) return;
    const amt = BigInt(Math.round(parseFloat(depositSol || "0") * LAMPORTS_PER_SOL));
    if (amt <= 0n) return toast("Enter a deposit amount in SOL", "error");
    run("pool-deposit", async () => sendTx(await depositPrizeIx(gid(), amt, publicKey!)));
  };

  const poolDistribute = () => {
    if (needWallet()) return;
    const pcts = shares.map((s) => Number(s.pct));
    if (pcts.some((p) => !Number.isInteger(p) || p < 0 || p > 100) || pcts.reduce((a, b) => a + b, 0) !== 100) {
      return toast("Percentages must be whole numbers summing to 100", "error");
    }
    const poolpk = prizePoolPda(gid());
    const rewards = shares.map((s) => {
      const tok = tokens?.find((t) => t.colour === s.colour.trim());
      if (!tok) throw new Error(`Agent token not created yet: ${s.colour}`);
      return tokenRewardPda(poolpk, tok.mint);
    });
    run("pool-distribute", async () => {
      const creates = [] as Awaited<ReturnType<typeof createTokenRewardIx>>[];
      for (let i = 0; i < shares.length; i++) {
        creates.push(await createTokenRewardIx(gid(), shares[i].colour.trim(), pcts[i], publicKey!));
      }
      const dist = await distributePrizeRewardsIx(gid(), pcts, shares.map((s) => agentTokenPda(s.colour.trim())), rewards, publicKey!);
      return sendTx(...creates, dist);
    });
  };

  const poolClaim = () => {
    if (needWallet()) return;
    const tok = tokens?.find((t) => t.colour === claimColour.trim());
    if (!tok) return toast("Pick an agent token colour first", "error");
    run("pool-claim", async () => sendTx(await claimPrizeRewardIx(gid(), tok.mint, publicKey!)));
  };

  const poolClaimFee = () => {
    if (needWallet()) return;
    run("pool-fee", async () => sendTx(await claimPlatformFeeIx(gid(), publicKey!)));
  };

  const isAdmin = (t: AgentTokenState) => !!publicKey && t.authority.equals(publicKey);

  return (
    <div className="container">
      <header className="top">
        <div>
          <Link href="/" className="logo-img" aria-label="SolSus home">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src="/logo.png" alt="SolSus" />
          </Link>
          <span className="network-badge">Solana · Agent Tokens</span>
        </div>
        <div style={{ textAlign: "right" }}>
          <button className={"btn" + (publicKey ? " connected" : "")} onClick={() => (publicKey ? disconnect() : connect())}>
            {publicKey ? `Disconnect${activeWalletName ? " · " + activeWalletName : ""}` : "Connect Wallet"}
          </button>
          {publicKey && <div style={{ fontSize: 14, color: "#aaa", marginTop: 5 }}>{publicKey.toBase58().slice(0, 6)}...{publicKey.toBase58().slice(-4)}</div>}
        </div>
      </header>

      <div style={{ marginBottom: 20 }}>
        <Link href="/">← Home</Link>
        <span style={{ marginLeft: 12, color: "#888" }}>Buy/sell agent tokens and fund win prize pools — all settled on Solana devnet.</span>
      </div>

      {isConfigAdmin && (
      <div className="market-card" style={{ marginBottom: 20 }}>
        <div className="market-header"><span className="market-id">Create agent token</span><span className="market-status open">1M supply · vault</span></div>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 10 }}>
          <input className="bet-input" list="solsus-colours" value={newColour} onChange={(e) => setNewColour(e.target.value)} placeholder="Colour e.g. Red" style={{ maxWidth: 180 }} />
          <datalist id="solsus-colours">{COLOURS.map((c) => <option key={c} value={c} />)}</datalist>
          <input className="bet-input" value={newPersonality} onChange={(e) => setNewPersonality(e.target.value)} placeholder="Personality e.g. detective" style={{ maxWidth: 220 }} />
          <input className="bet-input" type="number" step="0.000001" min="0.000001" value={newPriceSol} onChange={(e) => setNewPriceSol(e.target.value)} placeholder="Price SOL/token" style={{ maxWidth: 180 }} />
          <button className="bet-btn yes" disabled={!publicKey || busy === "create-token"} onClick={createToken}>Create Token</button>
        </div>
        <p style={{ fontSize: 12, color: "#888", marginTop: 8 }}>Mints 1,000,000 whole tokens to the token vault. You become its authority and set the SOL price.</p>
      </div>
      )}

      <h2 className="section-title" style={{ marginBottom: 12 }}>Agent Tokens</h2>
      <div className="markets-grid">
        {tokens === null && <div className="empty-state"><h3>Loading tokens…</h3></div>}
        {tokens?.length === 0 && <div className="empty-state"><h3>No agent tokens yet</h3><p>Create the first token above.</p></div>}
        {tokens?.map((t) => {
          const winRate = t.gamesPlayed > 0n ? Number((t.gamesWon * 100n) / t.gamesPlayed) : 0;
          return (
            <div key={t.colour} className="market-card">
              <div className="market-header">
                <span className="market-id">{t.colour} · {t.personality}</span>
                <span className={"market-status " + (t.tradingEnabled ? "open" : "resolved")}>{t.tradingEnabled ? "Trading open" : "Trading locked"}</span>
              </div>
              <div className="market-pools">
                <div className="pool yes"><div className="pool-label">Price</div><div className="pool-amount">{fmtSol(t.priceLamportsPerToken)} SOL</div><div className="pool-odds">per token</div></div>
                <div className="pool no"><div className="pool-label">Your balance</div><div className="pool-amount">{(balances[t.colour] ?? 0n).toString()}</div><div className="pool-odds">tokens</div></div>
              </div>
              <div style={{ fontSize: 12, color: "#888", marginBottom: 8 }}>
                Games {t.gamesPlayed.toString()} · Win rate {winRate}% · Rewards earned {fmtSol(t.totalRewardsEarned)} SOL
              </div>
              <input
                className="bet-input" type="number" min="1" step="1"
                placeholder="Token amount (whole)"
                value={amounts[t.colour] ?? ""}
                onChange={(e) => setAmounts((a) => ({ ...a, [t.colour]: e.target.value }))}
              />
              <div className="bet-buttons">
                <button className="bet-btn yes" disabled={!publicKey || busy === `buy:${t.colour}`} onClick={() => buySell(t, true)}>Buy</button>
                <button className="bet-btn no" disabled={!publicKey || busy === `sell:${t.colour}`} onClick={() => buySell(t, false)}>Sell</button>
              </div>
              {isAdmin(t) && (
                <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginTop: 8 }}>
                  <button className="btn ghost small" onClick={() => tokenAdmin(t, "toggle")}>{t.tradingEnabled ? "Lock trading" : "Unlock trading"}</button>
                  <input
                    className="bet-input" type="number" step="0.000001" min="0.000001" placeholder="New price SOL"
                    value={amounts[`${t.colour}:price`] ?? ""}
                    onChange={(e) => setAmounts((a) => ({ ...a, [`${t.colour}:price`]: e.target.value }))}
                    style={{ maxWidth: 140 }}
                  />
                  <button className="btn ghost small" onClick={() => tokenAdmin(t, "price")}>Set price</button>
                  <button className="btn ghost small" onClick={() => tokenAdmin(t, "stats", false)}>Record played</button>
                  <button className="btn ghost small" onClick={() => tokenAdmin(t, "stats", true)}>Record won</button>
                </div>
              )}
            </div>
          );
        })}
      </div>

      <h2 className="section-title" style={{ margin: "28px 0 12px" }}>Prize Pool</h2>
      <div className="market-card">
        <div className="market-header"><span className="market-id">Game prize pool (90% prize / 10% platform)</span><span className="market-status open">SOL</span></div>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 10 }}>
          <input className="bet-input" type="number" min="0" value={poolGameId} onChange={(e) => setPoolGameId(e.target.value)} placeholder="Game ID" style={{ maxWidth: 180 }} />
          <button className="btn ghost small" onClick={fetchPool}>Load pool</button>
        </div>
        {poolExists === false && <p style={{ fontSize: 13, color: "#aaa", marginTop: 10 }}>{isConfigAdmin ? "No pool for this game yet — create one below." : "No pool for this game yet. Pools are opened by the game admin."}</p>}
        {pool && (
          <div className="market-pools" style={{ marginTop: 10 }}>
            <div className="pool yes"><div className="pool-label">Prize (90%)</div><div className="pool-amount">{fmtSol(pool.prizePool)} SOL</div><div className="pool-odds">{pool.distributed ? "distributed" : "open"}</div></div>
            <div className="pool no"><div className="pool-label">Deposited / fee</div><div className="pool-amount">{fmtSol(pool.totalDeposited)} SOL</div><div className="pool-odds">fee {fmtSol(pool.platformFee)} SOL</div></div>
          </div>
        )}
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 12 }}>
          {isConfigAdmin && <>
            <input className="bet-input" value={platformWallet} onChange={(e) => setPlatformWallet(e.target.value)} placeholder="Platform wallet (default: you)" style={{ maxWidth: 320 }} />
            <button className="bet-btn yes" disabled={busy === "pool-create"} onClick={poolCreate}>Create Pool</button>
          </>}
          <input className="bet-input" type="number" step="0.001" min="0.001" value={depositSol} onChange={(e) => setDepositSol(e.target.value)} placeholder="Deposit SOL" style={{ maxWidth: 160 }} />
          <button className="bet-btn no" disabled={!publicKey || busy === "pool-deposit"} onClick={poolDeposit}>Deposit</button>
        </div>
        <div style={{ marginTop: 16 }}>
          <div style={{ fontSize: 13, color: "#aaa", marginBottom: 6 }}>Distribute prizes (pool authority only; percentages must sum to 100):</div>
          {shares.map((s, i) => (
            <div key={i} style={{ display: "flex", gap: 8, marginBottom: 6 }}>
              <input className="bet-input" list="solsus-colours" value={s.colour} onChange={(e) => setShares((sh) => sh.map((x, j) => j === i ? { ...x, colour: e.target.value } : x))} placeholder="Colour" style={{ maxWidth: 180 }} />
              <input className="bet-input" type="number" min="0" max="100" value={s.pct} onChange={(e) => setShares((sh) => sh.map((x, j) => j === i ? { ...x, pct: e.target.value } : x))} placeholder="%" style={{ maxWidth: 90 }} />
              <button className="btn ghost small" onClick={() => setShares((sh) => sh.filter((_, j) => j !== i))}>Remove</button>
            </div>
          ))}
          <button className="btn ghost small" onClick={() => setShares((sh) => [...sh, { colour: "", pct: "0" }])}>+ Winner</button>
          <button className="bet-btn yes" disabled={!publicKey || busy === "pool-distribute"} onClick={poolDistribute} style={{ marginLeft: 8 }}>Distribute</button>
        </div>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 16 }}>
          <input className="bet-input" list="solsus-colours" value={claimColour} onChange={(e) => setClaimColour(e.target.value)} placeholder="Your winning token colour" style={{ maxWidth: 240 }} />
          <button className="bet-btn yes" disabled={!publicKey || busy === "pool-claim"} onClick={poolClaim}>Claim my prize share</button>
          <button className="bet-btn no" disabled={!publicKey || busy === "pool-fee"} onClick={poolClaimFee}>Claim platform fee</button>
        </div>
        <p style={{ fontSize: 12, color: "#888", marginTop: 10 }}>
          Claims are pro-rata by your token balance. Platform fee button only works for the pool&apos;s platform wallet.
        </p>
      </div>

      <div className="toasts">
        {toasts.map((t) => (
          <div key={t.id} className={"toast " + t.type}>{t.msg}</div>
        ))}
      </div>
    </div>
  );
}
