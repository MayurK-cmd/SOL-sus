# SolSus architecture

SolSus is three cooperating pieces: a **deterministic game engine** in TypeScript, a **relay** that runs
matches and drives the chain, and an **Anchor program** on Solana that MagicBlock extends with Ephemeral
Rollups, VRF, Magic Actions and session keys. This page shows how they fit and why.

- [System overview](#system-overview)
- [Match lifecycle](#match-lifecycle-one-hosted-round)
- [Prediction market states](#prediction-market-states)
- [Quick bets with session keys](#quick-bets-with-session-keys)
- [On-chain accounts](#on-chain-accounts)
- [Fairness and trust model](#fairness-and-trust-model)
- [Delivery pipeline](#delivery-pipeline)
- [Code map](#code-map)

## System overview

```mermaid
flowchart TB
  subgraph Client["Browser · Next.js app"]
    direction LR
    UI["Pages and canvas<br/>play · watch · bet · trade"]
    Wallet["Wallet picker<br/>Backpack · Solflare · Phantom · MetaMask"]
    SK["Session key<br/>sealed in IndexedDB"]
  end

  subgraph Azure["Azure Container Apps"]
    direction LR
    Web["solsus-web<br/>Next.js + API routes"]
    Relay["solsus-relay<br/>WebSocket rooms · 60 Hz sim"]
  end

  LLM["LLM provider<br/>OpenAI · Anthropic · Ollama"]

  subgraph MB["MagicBlock"]
    direction LR
    Router["Magic Router"]
    ER["Ephemeral Rollup<br/>devnet-as"]
    VRF["VRF oracle"]
    DLP["Delegation program"]
  end

  Solana[("Solana devnet<br/>SolSus program")]

  UI <-->|"snapshots · events · voice"| Relay
  UI -->|"pages · /api/agent"| Web
  Web -->|"agent dialogue"| LLM
  Relay -->|"meeting speech"| LLM
  Wallet -->|"bets · claims · tokens"| Solana
  SK -->|"popup-free bets"| Solana
  Relay -->|"open market · delegate"| Solana
  Relay -->|"locate game"| Router
  Relay -->|"seed · ticks · commit"| ER
  VRF -->|"seed callback"| ER
  ER -->|"commit + Magic Action"| DLP
  DLP -->|"settle market"| Solana
```

| Piece | Runs | Responsibility |
| --- | --- | --- |
| Engine (`src/engine`) | Browser and relay | Deterministic simulation: map, tasks, sabotage, meetings, agent strategy. The same seed always gives the same match. |
| Relay (`server/`) | `solsus-relay` | Owns rooms and seats, steps matches at 60 Hz, streams snapshots to players and spectators, checkpoints for restarts, and drives the MagicBlock lifecycle with its own authority key. |
| Web (`src/app`) | `solsus-web` | UI, wallet connection, LLM proxy (`/api/agent`), the optional solo-match writer (`/api/chain/*`), and agent-token trading APIs. |
| Program (`contracts/src/lib.rs`) | Solana devnet | Live markets, game state, VRF seed, Magic Action settlement, session-key checks, agent tokens and prize pools. |

## Match lifecycle (one hosted round)

```mermaid
sequenceDiagram
  autonumber
  actor S as Spectators
  participant R as Relay
  participant L1 as Solana
  participant ER as Ephemeral Rollup
  participant V as VRF oracle

  R->>L1: create_live_market (betting closes in 60 s)
  R->>L1: create_game + start_game + delegate_game
  R->>ER: Magic Router says which rollup holds the game
  S->>L1: place_live_bet (wallet or session key)
  Note over R,L1: the match waits until the on-chain cutoff
  R->>ER: request_match_seed
  V-->>ER: callback_match_seed (32-byte seed)
  R->>R: restart the unplayed match from the VRF seed
  loop every kill, meeting, ejection
    R->>ER: record_game_tick (no fee)
  end
  R->>ER: finish_game, then commit_and_settle_game
  ER->>L1: commit + undelegate GameState
  ER->>L1: Magic Action settle_live_market_action (same transaction)
  S->>L1: claim_live_bet (payout to the wallet)
```

Each MagicBlock step has a base-layer fallback, so an outage delays a match but never strands it:

| Step | If it fails | Fallback |
| --- | --- | --- |
| Delegate the game | Relay logs it | Match plays without a rollup game |
| VRF seed (about 45 s) | No callback | Relay keeps its locally drawn seed |
| Magic Action (about 90 s) | Market still open | Relay calls `resolve_live_market` with the same outcome (idempotent) |
| Nothing settles in 24 h | — | Everyone can claim a full refund |

## Prediction market states

```mermaid
stateDiagram-v2
  [*] --> Open: create_live_market
  Open --> Closed: clock passes closes_at
  Closed --> ResolvedYes: Magic Action, crew won
  Closed --> ResolvedNo: Magic Action, Imposter won
  Closed --> Refundable: refund_at passes unresolved
  ResolvedYes --> [*]: winners claim pro rata
  ResolvedNo --> [*]: winners claim pro rata
  Refundable --> [*]: everyone reclaims stakes
```

A winning claim pays `stake × total pool / winning pool`. A market with no winning-side stake refunds everyone.

## Quick bets with session keys

```mermaid
sequenceDiagram
  autonumber
  actor U as Player
  participant B as Browser
  participant W as Wallet
  participant G as gpl_session program
  participant P as SolSus program

  U->>B: Enable quick bets
  B->>B: generate key, seal it with a non-extractable AES-GCM key
  B->>W: approve create_session (1 h, 0.05 SOL budget)
  W->>G: SessionTokenV2 for SolSus
  loop each bet or claim (no popup)
    B->>P: place_live_bet / claim_live_bet signed by the session key
    P->>P: check_bettor: owner, discriminator, authority,<br/>target program, signer, expiry
  end
  U->>B: End session
  B->>W: sweep unused SOL back, revoke the token
```

The key can only spend its own top-up, positions always belong to the wallet, and payouts always go to
the wallet. The program reads the token itself instead of linking the GPL-licensed `session-keys` crate.

## On-chain accounts

```mermaid
erDiagram
  LIVE_MARKET ||--o{ LIVE_POSITION : stakes
  LIVE_MARKET ||--|| GAME_STATE : "settled by"
  WALLET ||--o{ LIVE_POSITION : owns
  WALLET ||--o{ SESSION_TOKEN_V2 : authorises

  LIVE_MARKET {
    pubkey authority
    bytes16 match_id
    i64 closes_at
    i64 refund_at
    u64 yes_pool
    u64 no_pool
    u8 status "0 open, 1 YES, 2 NO"
  }
  LIVE_POSITION {
    pubkey bettor
    u64 yes_amount
    u64 no_amount
    bool claimed
  }
  GAME_STATE {
    u64 game_id "first 8 bytes of the match UUID"
    bytes32 game_hash "match UUID, zero padded"
    enum status "Created, Running, Finished"
    pubkey resolver
    string winner
    u64 tick_count
    bytes32 seed "MagicBlock VRF"
    bool seed_ready
  }
  SESSION_TOKEN_V2 {
    pubkey authority
    pubkey target_program
    pubkey session_signer
    i64 valid_until
  }
```

| Account | Seeds | Lives on |
| --- | --- | --- |
| `LiveMarket` | `["live_market", authority, match_id]` | Solana |
| Position (`BetRecord`) | `["live_position", market, bettor]` | Solana |
| `GameState` | `["game", game_id]` | Rollup while the match runs, then Solana |
| `SessionTokenV2` | `["session_token_v2", program, session_signer, authority]` (session program) | Solana |

Money never lives on the rollup: stakes, positions and payouts stay on the base layer, and the rollup
holds only the match record that decides them.

## Fairness and trust model

| Question | Answer |
| --- | --- |
| Can anyone know the result while betting is open? | No. The match is a pure function of its seed, and the seed is drawn by VRF after `closes_at`. |
| Can a bet arrive after the cutoff? | No. `place_live_bet` rejects it on-chain (`MarketClosed`). |
| Can someone settle a market directly? | No. The action handler needs the delegation program's escrow signature for the market authority. Direct calls fail. |
| Who decides the winner? | The relay runs the simulation; the committed `GameState` records the winner, the tick count and the seed, so anyone can replay and check it. |
| What still trusts the server? | The relay's simulation output. The seed is verifiable; the simulation is open source and replayable from it. |
| Known gaps | Devnet only and unaudited; account front-running is tracked in [#38](https://github.com/The-ABC-Club/SOL-sus/issues/38). |

## Delivery pipeline

```mermaid
flowchart LR
  PR["Pull request"] --> CI
  subgraph CI["Required: CI passed"]
    direction TB
    App["Web app<br/>typecheck · tests · build"]
    Prog["Program<br/>clippy · tests · SBPF v3 build"]
  end
  PR --> Sec["CodeQL · dependency review<br/>npm and cargo audit"]
  CI --> Merge["Merge to master"]
  Merge --> GHCR["Container image<br/>GHCR"]
  Merge --> Gate{"Approval<br/>azure environment"}
  Gate --> Img["Build image<br/>Azure Container Registry"]
  Img --> Roll["Roll out solsus-web<br/>and solsus-relay"]
  Roll --> Smoke["Smoke test"]
  Merge -. "manual, reviewed" .-> DP["Deploy program (devnet)"]
```

Deploys authenticate to Azure with GitHub OIDC (no stored cloud secret). The relay's market authority
key is an Azure secret mounted as a file and never appears in the repository or GitHub. Details:
[CI_CD.md](CI_CD.md) and [DEPLOYMENT.md](DEPLOYMENT.md).

## Code map

| Path | What it does |
| --- | --- |
| `src/engine/sim.ts` | The simulation: movement, tasks, kills, meetings, votes, win conditions |
| `src/engine/agents.ts`, `strategy.ts`, `llm.ts` | Agent behaviour, strategy and optional LLM dialogue |
| `src/server/agent-brain.ts`, `llm-provider.ts` | Per-agent LLM meeting speech on the relay, and the shared provider client |
| `server/rooms.ts` | Rooms, seats, match loop, market gating, MagicBlock hooks |
| `server/rollup-match.ts` | Rollup lifecycle: delegate, VRF seed, ticks, commit + Magic Action |
| `server/live-markets.ts` | Base-layer live market client (create, read, resolve) |
| `src/chain/magicblock.ts` | Shared instruction builders and PDAs (browser, relay, scripts) |
| `src/hooks/useWallet.ts`, `useSessionKey.ts` | Shared wallet session, picker control, session keys |
| `src/components/MatchSidebar.tsx`, `MagicBlockProof.tsx` | Predictions panel, quick bets and the on-chain proof panel |
| `contracts/src/lib.rs` | The Anchor program |
| `scripts/magicblock-e2e.ts` | Devnet end-to-end test of every MagicBlock feature |
