# MagicBlock in SolSus

SolSus uses four MagicBlock features. All four run in the deployed devnet program
`FVktrRU44suzeB4cc2wRua9ho3Q259nxnwBdrAdu2PeK` (ephemeral-rollups-sdk 0.18.2 with
`anchor` + `vrf`) and are exercised end to end by
`npm run test:magicblock` (`scripts/magicblock-e2e.ts`).

| Feature | Program | Client |
| --- | --- | --- |
| Ephemeral Rollups, Magic Router | `#[ephemeral]`, `delegate_game`, `record_game_tick`, `finish_game` | `src/chain/magicblock.ts`, `server/rollup-match.ts` |
| VRF | `request_match_seed` (`#[vrf]`), `callback_match_seed` (`#[vrf_callback]`) | relay, `MagicBlockProof` panel |
| Magic Actions | `commit_and_settle_game` (`#[commit]`), `settle_live_market_action` (`#[action]`) | relay, `MagicBlockProof` panel |
| Session keys | `place_live_bet`, `claim_live_bet` (optional gpl_session `SessionTokenV2`) | `src/hooks/useSessionKey.ts`, Predictions panel |

## One match, end to end

```
base layer                                   Ephemeral Rollup (devnet-as.magicblock.app)
───────────                                  ─────────────────────────────────────────────
create_live_market (60 s window)
create_game + start_game + delegate_game ──▶ GameState (game_hash[..16] = match UUID)
place_live_bet  (wallet or session key)
        … betting closes …
                                             request_match_seed ─▶ VRF oracle ─▶ callback_match_seed
                                             relay restarts the not-yet-begun match from the seed
                                             record_game_tick × kills / meetings / ejections (gasless)
                                             finish_game
                                             commit_and_settle_game
GameState committed + undelegated  ◀──────── commit intent + post-commit action
settle_live_market_action (same tx) → market resolved from the committed winner
claim_live_bet  (wallet or session key; payout always to the wallet)
```

What a spectator sees for one hosted match, from betting open to settled by the Magic Action
([more screens](SCREENSHOTS.md#a-hosted-match-betting-to-settlement)):

<table>
  <tr>
    <td width="50%"><img src="screenshots/predictions.webp" alt="Betting open: the game is delegated to a rollup and the market closes in 34 seconds"></td>
    <td width="50%"><img src="screenshots/settled.webp" alt="Settled: game committed to Solana, 7 rollup ticks, VRF seed, market resolved YES by a Magic Action"></td>
  </tr>
  <tr>
    <td>Betting open, game already on the rollup</td>
    <td>Committed, resolved YES by a <a href="https://explorer.solana.com/tx/5k9ThYHoNNsFrDLuxnWacUMYgLqQaJYSrUj8kM48jGw9z57Vz9yWLF5ZJiQgqFmkuzKtu1QCZdNa42jhp7wqe3rP?cluster=devnet">Magic Action</a></td>
  </tr>
</table>

## Ephemeral Rollups

`delegate_game` hands the match `GameState` to the delegation program; the relay asks the
Magic Router (`getDelegationStatus` on `devnet-router.magicblock.app`) which rollup holds it.
The game's id is the first 8 bytes of the match UUID, so any client can find it without
help from the relay. Ticks and `finish_game` cost nothing on the rollup. Money never lives
on the rollup: markets, positions and payouts stay on the base layer.

## VRF: provably fair, replayable matches

A match is a deterministic function of one `u32` seed: the Imposter, every agent's choices
and every outcome follow from it. If that seed were known while bets were open, anyone
(including the server) could simulate the result. So the seed is drawn only after the
cutoff:

1. `request_match_seed` (resolver only, game Running, no seed yet) asks the oracle queue.
   On the rollup it uses the fee-exempt ephemeral queue `5hBR571xnXppuCPveTrctfTU7tJLSN94nq7kv7FRK5Tc`;
   the default base queue is also accepted. Any other queue fails with `WrongOracleQueue`.
2. The oracle calls `callback_match_seed`, which `#[vrf_callback]` restricts to the VRF
   program identity. It stores the 32-byte seed, sets `seed_ready` and emits `MatchSeedDrawn`.
   A second draw fails with `SeedAlreadyDrawn`.
3. The relay replaces the match's local seed with the first four bytes (little-endian) and
   starts play. The sidebar shows the on-chain seed, so anyone can replay the match from it.

If the callback does not arrive within about 45 seconds, the relay keeps its local seed and
logs the fallback.

## Magic Actions: settlement that follows the rollup

`commit_and_settle_game(match_id)` runs on the rollup when the match is over. It checks that
the game is Finished, belongs to `match_id` and is resolved by the caller, then builds one
commit intent with `MagicIntentBundleBuilder`:

- `commit_and_undelegate([game_state])`, and
- a post-commit `CallHandler` to `settle_live_market_action { match_id }` with accounts
  `[market (w), game_state (r)]` and the resolver as escrow authority.

The delegation program executes the action on the base layer in the same transaction that
commits the game. It invokes the handler with
`[market, game_state, source_program, escrow_auth, escrow]`. The handler accepts the call only if:

- `source_program` is this program and `escrow` is a signer at the resolver's
  ephemeral-balance PDA (`["balance", escrow_auth, 255]` under the delegation program).
  Only the delegation program can produce that signature, so direct calls fail;
- the market PDA is `["live_market", escrow_auth, match_id]`;
- the committed game matches the match, is resolved by the same authority and is Finished.

Then it resolves the market from `winner == "CREW"` and emits `LiveMarketSettled`.
Settlement is idempotent, so a relay retry or a fallback `resolve_live_market` with the
same outcome is harmless. If the market is not settled within 90 seconds the relay resolves
it directly.

## Session keys: quick bets

Predictions has **Enable quick bets**. One wallet approval sends `create_session` to the
session-keys program (`KeyspM2ssCJbqUhQ4k7sveSiY4WjnYsrXkC8oDbwde5`), which creates a
`SessionTokenV2` scoped to this program for one hour and moves a 0.05 SOL stake budget to a
key generated in the tab. Bets and claims are then signed by that key with no wallet popup.

The program decodes the token itself rather than linking the GPL-licensed `session-keys`
crate: it must be owned by the session program, carry the `SessionTokenV2` discriminator,
name the bettor as authority, the signing key as session signer and this program as target,
and be unexpired. The session key
can only stake its own lamports, a position is always the wallet's, and `claim_live_bet` pays
the wallet, never the key. **End session** sweeps the key's balance back and revokes the
token. The key never leaves the browser. So a reload never strands its budget, it is kept in
IndexedDB sealed with AES-GCM under a non-extractable `CryptoKey`; an expired session offers
**Return it to my wallet** for any unused SOL.

## Hosted proof: a real match on the live site (21 Dec 2026)

A one-player room on the [hosted app](https://solsus-web.victorioussmoke-c494f0f2.centralindia.azurecontainerapps.io), with nine AI agents. The hosted relay ran the whole
MagicBlock lifecycle on its own, as authority [`7WNoREAG…`](https://explorer.solana.com/address/7WNoREAGhUwsxJ8AhgMS2iRQAEe9ZFkP2bd2qC2GU2Mr?cluster=devnet). Program [`FVktrRU4…`](https://explorer.solana.com/address/FVktrRU44suzeB4cc2wRua9ho3Q259nxnwBdrAdu2PeK?cluster=devnet); match game
[`DWVkEJMD…`](https://explorer.solana.com/address/DWVkEJMDFN63rEBmR6NS5yTK5sRF2HmYzgrKp97753bV?cluster=devnet); market [`GeCNu74v…`](https://explorer.solana.com/address/GeCNu74vuvxwkYoAPRzKYMsNb6qsjFke5GRmUeZh4eqY?cluster=devnet) (settled YES).

| # | Where | Step | Transaction |
| --- | --- | --- | --- |
| 1 | Solana | `create_live_market`: the match's YES/NO market, 60-second betting window | [`4vcVbYwx…`](https://explorer.solana.com/tx/4vcVbYwxS391VuSCSYHMTxkU2AGMA57kQ4NCQg8UpYzE1hNJfu1Txv1TT8re1c8ttCx3XYCifALsGQipYnsx5pBX?cluster=devnet) |
| 2 | Solana | `create_game` + `start_game` + `delegate_game` in one transaction | [`pMy3yQbi…`](https://explorer.solana.com/tx/pMy3yQbi64JNkMtMxwXk4hnz4vYiMdwJAoWkn86G5NjRcjTj9SSFtZGUH9DLzKcQuEF6eGwaitEph5cDGom9pXT?cluster=devnet) |
| 3 | Rollup | `request_match_seed`, sent after betting closed | [`2wK4R6z3…`](https://explorer.solana.com/tx/2wK4R6z3qesHBUcmB4tPowt4m7JnFoSghaAg46QK7hpmZtaQFA6HTzfoQcMC3KbGJ3RvZx4vMznnNcvrYACRF3ib?cluster=custom&customUrl=https%3A%2F%2Fdevnet-as.magicblock.app%2F) |
| 4 | Rollup | `callback_match_seed`: the VRF oracle writes seed `8d06ff050525b574…` | [`2avBGKDr…`](https://explorer.solana.com/tx/2avBGKDrMw5bxQubynhkyzE4PazUpZseUc3B9JnamWABS2LqYQWeU3BuN4JS2ym7JUR25it7hyHwHbKB2APm7gdz?cluster=custom&customUrl=https%3A%2F%2Fdevnet-as.magicblock.app%2F) |
| 5 | Rollup | 10 gasless `record_game_tick` events (kills, meetings, ejections), then `finish_game` (crew won) | [`4EQ9shYK…`](https://explorer.solana.com/tx/4EQ9shYK5XiLtGXrukueXA73DwUFNfW69HoGsrF4ve8FpcZ1PCncSMyQsH5eMNLBxWo3gqbga9gHPtJuyD3Xjgpx?cluster=custom&customUrl=https%3A%2F%2Fdevnet-as.magicblock.app%2F) |
| 6 | Rollup | `commit_and_settle_game`: commit + undelegate, with the Magic Action attached | [`5QJPMk3n…`](https://explorer.solana.com/tx/5QJPMk3nuJJ54xWJ83Jgv3zPdrDJ5xc3A46FYK6BmfAZvcD8FjRLfJNhMo6teZdNAcUyP8WqvRDYkGSgvDi8bK8A?cluster=custom&customUrl=https%3A%2F%2Fdevnet-as.magicblock.app%2F) |
| 7 | Solana | **`SettleLiveMarketAction` + `ProcessUndelegation` in one transaction: the market is settled YES from the committed game** | [`53xajhEW…`](https://explorer.solana.com/tx/53xajhEW47G56kBQZGXkVx6BQpcc7XdWdXf4VTSYM47MqG8nJUq9XZtXByinQKjnkEhjVkAJtq6LhRKMZ4expevi?cluster=devnet) |

Rollup transactions open in Solana Explorer through the custom RPC `devnet-as.magicblock.app`.
The rollup may prune old history. The base-layer transactions (1, 2, 7) stay on Solana devnet, and the
committed game still holds the seed, the tick count and the winner.

## Devnet proof (`npm run test:magicblock`, 15 checks)

| Step | Transaction |
| --- | --- |
| VRF request on the rollup | `2bpRiv266BzjcZ2JgVGGkUyWFRUjpD9vKuwWwSj1gkLdponLMM8p7cjkBphtnt9mMwR33oBMRf2PCgvPgPzHrAsZ` (devnet-as) |
| Commit + Magic Action scheduled on the rollup | `Q7BSGjAkjzPQQej4NRMHxbTfr4VjBtaVthNF1egCmPxprtesYbi9hi6SBK1syZmfucMhXVLCXfEtAKHydGAXrC7` (devnet-as) |
| Market settled by the action on Solana | [`3T5aPPYA…`](https://explorer.solana.com/tx/3T5aPPYAntseq6xa65F44MaqqgvbgFJ5nzfipdXVJ1hM7G5uc7gTw7KTs5r3GzMK4ovodvSiNgvwxY9rCBPU5vxH?cluster=devnet) |
| Relay, live AI match `d913419d…`: VRF seed replaced the local one, 7 rollup ticks, crew won, market settled by the action | [`SVdNxHSU…`](https://explorer.solana.com/tx/SVdNxHSUm2NPUL6hHJyH8PzcUP6EecgQ4QVCJN42mh1aP56AH4iUZs62uNC3xFeTBFyhhsVF3zApq6uQagxZg5E?cluster=devnet) |

The test also checks that a session key cannot bet for another wallet, that late bets and a
second VRF draw fail, that a direct call to the action handler fails, that the session-key
claim pays the wallet exactly (7,000,000 lamports), and that revoking closes the token.

Run it with a funded devnet keypair (about 0.05 SOL per run):

```bash
SOLANA_KEYPAIR_PATH=~/.config/solana/id.json npm run test:magicblock
```
