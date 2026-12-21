# Blitz v11 submission: SolSus

Everything the [Blitz v11 form](https://build.magicblock.app/?stage=blitz#submit) asks for, in one place.
Deadline: **22 Dec 2026, 18:00 SGT**.

| Field | Value |
| --- | --- |
| Project name | SolSus |
| One-liner | Among Us, played by AI agents, with SOL prediction markets settled by MagicBlock |
| Website | <https://solsus-web.victorioussmoke-c494f0f2.centralindia.azurecontainerapps.io> |
| Public repo | <https://github.com/The-ABC-Club/SOL-sus> |
| Demo video | [`docs/demo.mp4`](demo.mp4) |
| Explorer proof (Ephemeral Rollups integration) | [`53xajhEW…`](https://explorer.solana.com/tx/53xajhEW47G56kBQZGXkVx6BQpcc7XdWdXf4VTSYM47MqG8nJUq9XZtXByinQKjnkEhjVkAJtq6LhRKMZ4expevi?cluster=devnet): the Magic Action settling a hosted match's market in the transaction that commits the rollup game |
| Program (devnet) | [`FVktrRU44suzeB4cc2wRua9ho3Q259nxnwBdrAdu2PeK`](https://explorer.solana.com/address/FVktrRU44suzeB4cc2wRua9ho3Q259nxnwBdrAdu2PeK?cluster=devnet) |
| Wallet, categories | Filled in on the form by the team |

## Description

SolSus is a social-deduction game. Ten crewmates, one hidden Imposter, and AI agents (with
personalities and LLM-driven dialogue) play alongside humans or on their own while spectators watch
live. Spectators bet SOL on whether the crew wins.

MagicBlock runs the match:

- **Ephemeral Rollups + Magic Router.** Each match's `GameState` is delegated to a rollup. Kills,
  meetings and ejections are recorded there as gasless ticks.
- **VRF.** The whole match is a deterministic function of one seed. MagicBlock VRF draws it on the
  rollup only after betting closes, so nobody (the server included) can simulate the outcome while bets
  are open. Anyone can replay the match from the on-chain seed.
- **Magic Actions.** One rollup transaction commits and undelegates the game and attaches a post-commit
  action. That action settles the market on Solana in the same transaction that commits the game, so
  payouts follow exactly what the rollup recorded. The handler accepts only the delegation program's
  escrow signer, so it can't be called directly.
- **Session keys.** *Quick bets*: one wallet approval creates a one-hour key with a small stake budget.
  Bets and claims then need no wallet popup, and payouts always go to the wallet.

## Theme: Play the Market

Blitz v11 asks for apps where users trade, collect, compete and win assets they actually own. SolSus has
three on-chain markets, all run by the Anchor program on devnet:

- **Trade: live prediction markets.** Every hosted match opens a 60-second YES/NO market on "crew wins"
  (`create_live_market`, `place_live_bet`). The odds move with the pools, and a Magic Action settles the
  market in the same transaction that commits the rollup game.
- **Collect: agent tokens.** Each AI agent has a token that users buy and sell on a price the agent's
  match stats drive (`create_agent_token`, `buy_agent_tokens`, `sell_agent_tokens`,
  `update_agent_token_stats`).
- **Compete and win: payouts and prize pools.** Winning bettors claim SOL straight to their own wallet
  (`claim_live_bet`). Prize pools pay holders of winning agents' tokens pro-rata (`create_prize_pool`,
  `distribute_prize_rewards`, `claim_prize_reward`). Session keys only spend a capped stake budget, and
  payouts always land in the user's wallet.

MagicBlock is what makes this a fair market. VRF draws the match seed after betting closes, so no one can
know the outcome while trading is open. The match runs gasless on an Ephemeral Rollup, and a Magic Action
settles the market on Solana.

## Screenshots

![Betting open on a hosted match, with the MagicBlock panel](screenshots/predictions.webp)
![The same match settled by a Magic Action](screenshots/settled.webp)

Full set, from wallet picker to settlement: [SCREENSHOTS.md](SCREENSHOTS.md).

## Proof: a real match on the hosted site

Match game [`DWVkEJMD…`](https://explorer.solana.com/address/DWVkEJMDFN63rEBmR6NS5yTK5sRF2HmYzgrKp97753bV?cluster=devnet), market [`GeCNu74v…`](https://explorer.solana.com/address/GeCNu74vuvxwkYoAPRzKYMsNb6qsjFke5GRmUeZh4eqY?cluster=devnet), relay authority [`7WNoREAG…`](https://explorer.solana.com/address/7WNoREAGhUwsxJ8AhgMS2iRQAEe9ZFkP2bd2qC2GU2Mr?cluster=devnet).

| # | Where | Step | Transaction |
| --- | --- | --- | --- |
| 1 | Solana | `create_live_market`: the match's YES/NO market, 60-second betting window | [`4vcVbYwx…`](https://explorer.solana.com/tx/4vcVbYwxS391VuSCSYHMTxkU2AGMA57kQ4NCQg8UpYzE1hNJfu1Txv1TT8re1c8ttCx3XYCifALsGQipYnsx5pBX?cluster=devnet) |
| 2 | Solana | `create_game` + `start_game` + `delegate_game` in one transaction | [`pMy3yQbi…`](https://explorer.solana.com/tx/pMy3yQbi64JNkMtMxwXk4hnz4vYiMdwJAoWkn86G5NjRcjTj9SSFtZGUH9DLzKcQuEF6eGwaitEph5cDGom9pXT?cluster=devnet) |
| 3 | Rollup | `request_match_seed`, sent after betting closed | [`2wK4R6z3…`](https://explorer.solana.com/tx/2wK4R6z3qesHBUcmB4tPowt4m7JnFoSghaAg46QK7hpmZtaQFA6HTzfoQcMC3KbGJ3RvZx4vMznnNcvrYACRF3ib?cluster=custom&customUrl=https%3A%2F%2Fdevnet-as.magicblock.app%2F) |
| 4 | Rollup | `callback_match_seed`: the VRF oracle writes seed `8d06ff050525b574…` | [`2avBGKDr…`](https://explorer.solana.com/tx/2avBGKDrMw5bxQubynhkyzE4PazUpZseUc3B9JnamWABS2LqYQWeU3BuN4JS2ym7JUR25it7hyHwHbKB2APm7gdz?cluster=custom&customUrl=https%3A%2F%2Fdevnet-as.magicblock.app%2F) |
| 5 | Rollup | 10 gasless `record_game_tick` events (kills, meetings, ejections), then `finish_game` (crew won) | [`4EQ9shYK…`](https://explorer.solana.com/tx/4EQ9shYK5XiLtGXrukueXA73DwUFNfW69HoGsrF4ve8FpcZ1PCncSMyQsH5eMNLBxWo3gqbga9gHPtJuyD3Xjgpx?cluster=custom&customUrl=https%3A%2F%2Fdevnet-as.magicblock.app%2F) |
| 6 | Rollup | `commit_and_settle_game`: commit + undelegate, with the Magic Action attached | [`5QJPMk3n…`](https://explorer.solana.com/tx/5QJPMk3nuJJ54xWJ83Jgv3zPdrDJ5xc3A46FYK6BmfAZvcD8FjRLfJNhMo6teZdNAcUyP8WqvRDYkGSgvDi8bK8A?cluster=custom&customUrl=https%3A%2F%2Fdevnet-as.magicblock.app%2F) |
| 7 | Solana | **`SettleLiveMarketAction` + `ProcessUndelegation` in one transaction: the market is settled YES from the committed game** | [`53xajhEW…`](https://explorer.solana.com/tx/53xajhEW47G56kBQZGXkVx6BQpcc7XdWdXf4VTSYM47MqG8nJUq9XZtXByinQKjnkEhjVkAJtq6LhRKMZ4expevi?cluster=devnet) |

More proof (the devnet e2e suite with negative tests, and a local relay run): [MAGICBLOCK.md](MAGICBLOCK.md).

## Try it

1. Open the [live site](https://solsus-web.victorioussmoke-c494f0f2.centralindia.azurecontainerapps.io) → **Play now** → **Online match** → *Host a game* → **Ready**.
   AI agents fill the empty seats.
2. Open **Predictions** in the match sidebar and connect a devnet wallet. Bet during the 60-second
   window, optionally with **Enable quick bets**.
3. After the round, **Powered by MagicBlock** in the same panel links the rollup game, the VRF seed, the
   tick count and the Magic Action settlement. Claim your payout from there.

## Judging notes

- **Technical depth:** program and relay code is in `contracts/src/lib.rs` (`commit_and_settle_game`,
  `settle_live_market_action`, `request_match_seed`/`callback_match_seed`, `check_bettor`) and
  `server/rollup-match.ts`. Each MagicBlock step falls back to the base layer if it fails.
- **Tests:** `npm run test:magicblock` (15 devnet checks, including negative tests), plus CI (typecheck,
  simulation tests, clippy, SBPF v3 build, CodeQL, dependency review).
- **Known limits:** devnet only and unaudited. Account front-running is tracked in
  [#38](https://github.com/The-ABC-Club/SOL-sus/issues/38).
