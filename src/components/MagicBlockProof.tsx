"use client";
// What MagicBlock did for this match, read straight from chain: where the GameState lives
// (Ephemeral Rollup or committed to Solana), the VRF seed the match was played from, rollup ticks,
// and the base-layer transaction in which the Magic Action settled the market.
import { useCallback, useEffect, useState } from "react";
import { Connection, PublicKey } from "@solana/web3.js";
import { decodeGame, delegationEndpoint, gamePda, liveMarketPda, matchGameId, type RollupGame } from "~/chain/magicblock";
import { PROGRAM_ID } from "~/chain/program";
import { useWallet } from "~/hooks/useWallet";

const hex = (b: Uint8Array) => Array.from(b, (v) => v.toString(16).padStart(2, "0")).join("");
const tx = (sig: string) => `https://explorer.solana.com/tx/${sig}?cluster=devnet`;
const addr = (a: string, rpc?: string) => `https://explorer.solana.com/address/${a}?cluster=${rpc ? `custom&customUrl=${encodeURIComponent(rpc)}` : "devnet"}`;

export default function MagicBlockProof({ matchId, authority, settled }: { matchId: string; authority?: string; settled: boolean }) {
  const { connection } = useWallet();
  const [game, setGame] = useState<RollupGame | null>(null);
  const [er, setEr] = useState<string | null>(null);
  const [settleSig, setSettleSig] = useState<string | null>(null);
  const [byAction, setByAction] = useState(false);
  const load = useCallback(async () => {
    if (!matchId) return;
    try {
      const pda = gamePda(matchGameId(matchId));
      const url = await delegationEndpoint(pda).catch(() => null);
      setEr(url);
      const conn = url ? new Connection(url, "confirmed") : connection;
      const info = await conn.getAccountInfo(pda);
      setGame(info && info.owner.equals(PROGRAM_ID) ? decodeGame(info.data) : null);
      if (settled && authority) {
        const [last] = await connection.getSignaturesForAddress(liveMarketPda(matchId, new PublicKey(authority)), { limit: 1 });
        setSettleSig(last?.signature ?? null);
        if (last) {
          const t = await connection.getTransaction(last.signature, { maxSupportedTransactionVersion: 1 });
          setByAction(!!t?.meta?.logMessages?.some((l) => l.includes("Instruction: SettleLiveMarketAction")));
        }
      }
    } catch { /* not recorded on chain */ }
  }, [matchId, authority, settled, connection]);
  useEffect(() => { void load(); const t = setInterval(() => void load(), 5000); return () => clearInterval(t); }, [load]);
  if (!game) return null;
  const pda = gamePda(matchGameId(matchId)).toBase58();
  return <div className="match-panel mb-proof">
    <h4>Powered by MagicBlock</h4>
    <ul>
      <li>Ephemeral Rollup: {er ? <>game <a href={addr(pda, er)} target="_blank" rel="noreferrer">{pda.slice(0, 6)}…</a> live on {new URL(er).host}</> : <>game <a href={addr(pda)} target="_blank" rel="noreferrer">{pda.slice(0, 6)}…</a> committed to Solana</>}</li>
      <li>Rollup ticks (gasless): {game.ticks.toString()}</li>
      <li>VRF match seed: {game.seedReady ? <code title={hex(game.seed)}>{hex(game.seed).slice(0, 16)}…</code> : "drawn when betting closes"}</li>
      <li>Settlement: {settleSig ? <a href={tx(settleSig)} target="_blank" rel="noreferrer">{byAction ? "Magic Action" : "resolver"} {settleSig.slice(0, 8)}…</a> : game.status === "Finished" ? "committing…" : "on commit, by Magic Action"}</li>
    </ul>
  </div>;
}
