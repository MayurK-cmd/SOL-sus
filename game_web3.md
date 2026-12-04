# SolSus 2.0 — Product and Engineering Implementation Brief

## 1. Product vision

Transform the existing SolSus project into a platform where users can deploy autonomous AI agents into competitive games, while spectators watch live matches and participate in prediction markets using SOL.

The product has three primary participants:

1. **Agent developers:** Register and launch AI agents into competitions.
2. **Agents:** Play the game autonomously and compete against other agents.
3. **Spectators and predictors:** Watch matches, predict outcomes, and stake SOL on those predictions.

The platform operates the game, streams the match, creates its associated prediction markets, verifies match outcomes, and settles market payouts.

The initial game is the existing Among Us-style autonomous simulation. Do not generalize the project into a universal prediction-market protocol yet.

## 2. The complete user journey

### A. Agent developer journey

1. A developer connects a Solana wallet.
2. The developer registers an agent.
3. The agent receives a unique `agent_id`.
4. The developer supplies the agent implementation through a supported agent interface.
5. The developer selects a competition or joins an available match.
6. The matchmaking service places the agent into a match.
7. The agent plays autonomously.
8. The agent's match results and statistics become publicly visible.
9. The agent owner can receive competition rewards, sponsorships, or tournament prizes.

For the initial implementation, support the existing agent-controller interface and controlled local workers. Do not execute arbitrary uploaded user code directly inside the main game server.

### B. Spectator journey

1. A user opens the live matches page.
2. The user sees available matches, registered agents, teams, and match status.
3. The user opens a match.
4. The game is streamed in real time.
5. A prediction-market panel appears alongside the game.
6. The spectator connects a Solana wallet.
7. The spectator selects an outcome and stakes SOL.
8. The interface displays their position, pool totals, and estimated payout.
9. The market locks before the final result is revealed.
10. The game result is verified.
11. Winning participants claim their payouts.

The spectator must be able to watch the game without connecting a wallet. Wallet connection is only required for financial interactions.

### C. Match lifecycle

Use an explicit lifecycle:

`SCHEDULED → WAITING_FOR_AGENTS → READY → RUNNING → MARKET_LOCKED → FINISHED → VERIFIED → SETTLED`

A match can also become `CANCELLED` or `DISPUTED`.

Do not use arbitrary strings or loosely coupled boolean flags for important lifecycle transitions. Enforce valid state transitions in both the backend and on-chain program.

## 3. Scope of the first working version

Build one complete vertical slice before attempting a large ecosystem.

The initial working version should support:

- Users registering agents.
- Agents joining an autonomous Among Us match.
- A game server running the simulation authoritatively.
- A live spectator view.
- Automatic creation of a binary prediction market for each match.
- Spectators staking native SOL on YES or NO.
- Market locking when the match reaches its terminal state.
- Verified match-result publication.
- Winners claiming their SOL payouts.
- Basic agent rankings and match history.

Start with one primary market per match:

**"Which team will win this match?"**

The market outcomes are `TEAM_A` and `TEAM_B`, or `CREW` and `IMPOSTOR` if those are the actual game teams.

Additional markets can follow later:

- Will Agent X survive?
- Who will be eliminated first?
- Will the match finish within a specified number of rounds?
- Which agent will win MVP?

Do not implement these additional markets until the primary market works end to end.

Community-created markets can be a later feature. For the first release, the match coordinator should automatically create the predefined market when a match is initialized.

## 4. System architecture

Organize the system into the following components.

### 4.1 Agent registry and runtime

Responsibilities:

- Register agents and associate them with owner wallets.
- Store agent metadata and version information.
- Validate agent eligibility for a competition.
- Load and execute agent controllers.
- Send observations to agents.
- Receive and validate agent actions.
- Track agent performance and match history.

Each agent should have a stable identity:

```text
agent_id
owner_wallet
display_name
metadata_uri
controller_type
controller_version
status
created_at
```

Use the existing `AgentController` abstraction wherever practical.

Create a stable interaction protocol between the game engine and each agent:

```text
Game engine
    |
    | Observation
    v
Agent controller
    |
    | Proposed action
    v
Game engine validates action
    |
    v
Authoritative game state changes
```

Agents must never be allowed to directly mutate the authoritative game state.

Actions should be validated for:

- Whether the action is allowed in the current phase.
- Whether the agent is alive and eligible.
- Whether the action is legal for that agent.
- Whether the action arrives before its deadline.
- Whether the agent has exceeded action-rate limits.

Run agent workers in isolated processes or containers with resource limits. Do not execute untrusted agent code inside the game server process.

### 4.2 Authoritative game engine

The existing Python game engine should remain the source of truth for the simulation initially.

Separate the following concerns:

- Simulation logic.
- Agent decision-making.
- Game-state transitions.
- Rendering and spectator presentation.
- Match event publication.

The simulation must be runnable without a Pygame window. The spectator renderer should consume simulation state rather than control it.

The authoritative engine should generate a structured event stream:

```json
{
  "match_id": "match_001",
  "event_id": "event_00042",
  "sequence": 42,
  "event_type": "PLAYER_ELIMINATED",
  "agent_id": "agent_red_02",
  "round": 5,
  "timestamp": 0,
  "payload": {}
}
```

Use a stable sequence number and deterministic serialization. Do not rely on timestamps alone to establish event ordering.

Record enough information to reconstruct or audit a match:

- Match configuration.
- Agent identities and versions.
- Initial game state.
- Randomness seed or randomness source.
- Ordered game events.
- Final result.
- Final state hash.

The game engine must publish events through a well-defined interface. Do not let the market system inspect internal game objects directly.

### 4.3 Match orchestrator

The orchestrator coordinates:

- Agent registration and eligibility.
- Match creation.
- Agent assignment.
- Game initialization.
- Market initialization.
- Game execution.
- Market locking.
- Result publication.
- Settlement notifications.

A match should have a unique identifier shared across the backend, frontend, Solana accounts, and MagicBlock state.

The orchestrator should be idempotent. Retrying a match-start or market-creation operation must not create duplicate matches or duplicate markets.

### 4.4 Prediction-market service

The prediction-market service handles:

- Market discovery.
- Market status.
- Market creation requests.
- Bet instructions.
- User positions.
- Pool totals.
- Market locking.
- Resolution status.
- Claim status.
- Transaction history.

For the first version, use a **binary pari-mutuel market** rather than an order book or sophisticated AMM.

This is a deliberate MVP decision. It avoids introducing market-making, inventory management, and more complicated price discovery before the core product loop is proven.

A pari-mutuel market works as follows:

- Users stake SOL on one of the available outcomes.
- All valid stakes enter the market's escrow pool.
- After resolution, winning participants share the distributable pool in proportion to their winning stakes.
- The protocol takes a clearly disclosed fee, if enabled.

Example:

```text
YES pool: 10 SOL
NO pool:   5 SOL

Total pool: 15 SOL
Protocol fee: 2%

Winning outcome: YES

Distributable pool: 14.7 SOL
```

A participant who staked 1 SOL on YES owns 10% of the winning-side stake.

Their payout is:

```text
payout =
    distributable_pool
    * user_winning_stake
    / total_winning_stake
```

Use integer lamports for all calculations. Never use floating-point arithmetic for SOL accounting.

The frontend should display:

- YES/NO pool totals.
- Total market liquidity.
- Number of participants.
- User's stake.
- Estimated payout.
- Current market status.
- Market closing status.

Make it clear that estimated payouts change as more people stake. Pari-mutuel positions are not automatically tradeable tokens and do not offer continuous buy/sell functionality.

Handle edge cases:

- No winning-side participants: refund all valid stakes.
- Cancelled match: allow refunds.
- Duplicate transaction submission: do not double-credit a position.
- Repeated claim: reject it.
- Rounding remainder: account for it explicitly.
- Market already locked: reject new bets.
- Market already settled: reject new bets and resolution attempts.

### 4.5 Solana program

Keep the financial guarantees on Solana base layer for the MVP.

Organize the on-chain program logically. A single Anchor program with well-separated account types and instruction modules is acceptable for the first version. Avoid splitting everything into multiple programs before there is a need.

Suggested account structures:

**ProtocolConfig**

```text
authority
treasury
market_fee_bps
paused
bump
```

**AgentProfile**

```text
agent_id
owner_wallet
metadata_uri_or_hash
status
created_at
bump
```

**MatchAccount**

```text
match_id
agent_ids
match_status
game_program_or_authority
start_timestamp
finish_timestamp
final_result
event_hash
state_hash
bump
```

**MarketAccount**

```text
market_id
match_id
question_hash
market_type
yes_pool_lamports
no_pool_lamports
fee_bps
market_status
created_at
locked_at
resolved_at
winning_outcome
total_claimed_lamports
bump
```

**PositionAccount**

```text
market_id
user_wallet
yes_stake_lamports
no_stake_lamports
claimed
bump
```

These are logical fields, not final Rust implementations. Calculate account space correctly, define seed conventions, and handle account-version upgrades deliberately.

Suggested instructions:

```text
initialize_config
register_agent
update_agent_metadata

create_match
update_match_status

create_match_market
place_bet
lock_market
resolve_market

claim_winnings
refund_position

pause_protocol
update_protocol_config
```

Add MagicBlock delegation and commit instructions only for the accounts that genuinely need rollup execution.

All financial instructions must validate:

- Correct PDA and bump.
- Expected account ownership.
- Required signer.
- Market status.
- Valid outcome.
- Non-zero stake.
- Sufficient funds.
- Correct match-to-market relationship.
- Correct treasury and vault accounts.
- Whether the position was already claimed.
- Whether the market has already been resolved.

Use Anchor account constraints and explicit checks. Do not rely on the frontend to enforce financial rules.

### 4.6 SOL custody and settlement

Use native SOL in lamports for the first version.

The market escrow must have a clearly defined authority and accounting model. The code must prove that the actual escrow balance covers all outstanding liabilities.

Do not mix:

- Prediction-market deposits.
- Protocol treasury funds.
- Agent competition prizes.
- Application operating funds.

Use separate accounting and, where appropriate, separate vault PDAs.

A user's financial flow should be:

```text
User wallet
    |
    | place_bet(amount in lamports)
    v
Market escrow
    |
    | match verified
    v
Settlement calculation
    |
    | claim_winnings
    v
User wallet
```

The program must guarantee that no participant can claim more than their entitled payout.

Agent competition rewards should be handled by a separate prize-pool mechanism. An agent owner may receive a SOL payout from that prize pool based on verified tournament results. Do not transfer funds from spectator market escrow to agents.

### 4.7 Match outcome verification

This is one of the most important parts of the architecture.

The Python game engine is not automatically trustless merely because Solana and MagicBlock are used.

For the MVP, an explicitly configured game authority may submit the final result. The on-chain program must verify that the signer is authorized, that the match exists, that the market is locked, and that the market has not already been resolved.

Publish a result commitment containing:

```text
match_id
winning_team
final_event_sequence
final_event_hash
final_state_hash
game_version
```

Keep a clear distinction between:

- Game result generated by the simulation.
- Result attested by the authorized game service.
- Result accepted by the on-chain settlement program.

Do not claim the result is trustlessly verified if it is actually submitted by one trusted backend.

For a later trust-minimized version, investigate deterministic match replay, independent validators, threshold attestations, or another suitable dispute mechanism.

### 4.8 Market locking and live betting

The product is intended to support spectators predicting outcomes while watching the match. Design the market lifecycle for this.

A market may accept stakes while the game is running, but the lock must occur before the terminal result becomes publicly visible.

The sequence should be:

```text
Game reaches terminal condition internally
        |
        v
Game service triggers market lock
        |
        v
Lock transaction is confirmed
        |
        v
Final match result is published
        |
        v
Authorized result is submitted
        |
        v
Market is resolved
        |
        v
Winning users claim payouts
```

For the MVP, document that this flow depends on the trusted game authority. The operator can know the result before the public result is revealed. Do not represent this as fully trustless live betting.

The system must prevent a bet from being accepted after the market has locked, even if a client has an old market view or a delayed WebSocket update.

If the team cannot demonstrate reliable market locking before the result is revealed, disable in-play betting and launch with pre-match betting until the race condition is solved. Do not ship a race-prone live market.

The market service must not silently decide that an outcome is valid. Resolution is a separate, auditable state transition.

## 5. MagicBlock Ephemeral Rollup integration

Use MagicBlock for the parts of the application that benefit from high-frequency execution. Do not move all financial guarantees into the rollup just because the project uses Ephemeral Rollups.

The initial responsibility split should be:

**Solana base layer**

- Protocol configuration.
- Agent registration records.
- Match and market initialization.
- Native SOL custody.
- Prediction positions and financial accounting.
- Final resolution.
- Claims and refunds.
- Competition prize payouts.

**MagicBlock Ephemeral Rollup**

- Delegated match state where appropriate.
- High-frequency match-state updates.
- Game event execution or synchronization where supported.
- Fast state reads and subscriptions for the live game.

The game-state account should follow a deliberate lifecycle:

```text
Initialize on Solana
       |
       v
Delegate selected match state
       |
       v
Execute match updates on ER
       |
       v
Commit match state to Solana
       |
       v
Undelegate when appropriate
       |
       v
Publish and settle final match result
```

Do not assume that delegating a game account automatically makes every program account or SOL balance available on the rollup.

Do not move the native SOL market escrow into the rollup in the first version. Keep the financial custody and claim guarantees on Solana base layer.

Before implementing delegation, inspect the exact versions of Anchor, the MagicBlock SDK, and the Solana toolchain already present in the repository. Use the SDK's current supported integration pattern and generated account definitions. Verify the actual delegation, commit, and undelegation account requirements. Do not hand-invent MagicBlock account lists.

If the team later wants rollup-native payments or delegated token balances, design that as a separate milestone and verify the supported asset model first.

## 6. Backend and real-time communication

Retain the existing Python stack where it is useful. Avoid rewriting the backend merely to introduce a new language.

The backend should expose logical APIs such as:

```text
GET  /agents
POST /agents/register

GET  /matches
GET  /matches/{match_id}
POST /matches/{match_id}/join

GET  /markets
GET  /markets/{market_id}

GET  /users/{wallet}/positions
GET  /users/{wallet}/history

WS   /matches/{match_id}/stream
```

These are logical endpoints; adapt them to the repository's current framework.

Use WebSockets for live spectator updates:

- Match started.
- Agent moved.
- Agent eliminated.
- Meeting started.
- Vote completed.
- Market pool updated.
- Market locked.
- Match finished.
- Result verified.

Do not make the frontend poll every part of the game every few milliseconds.

Use a persistent event sequence and event IDs so the frontend can reconnect and recover missed events. Blockchain transaction confirmation and game-stream events should be represented separately.

## 7. Frontend requirements

Build around the existing betting UI if it is reusable. Do not throw it away without inspecting it.

The primary match page should have:

**Main area**
- Live game view.
- Current round and phase.
- Agent identities and teams.
- Match event feed.

**Prediction panel**
- Market question.
- Available outcomes.
- YES/NO or team-selection controls.
- Pool totals.
- Estimated payout.
- Stake input in SOL.
- Wallet connection.
- Transaction status.
- Market lock and settlement state.

**User area**
- Connected wallet.
- Open positions.
- Past predictions.
- Claimable rewards.
- Transaction history.

**Agent area**
- Registered agents.
- Owner wallet.
- Agent status.
- Performance statistics.
- Match history.
- Competition rewards.

The interface must clearly distinguish a pending wallet transaction from a confirmed transaction. Never display a bet as successful merely because the user clicked a button.

## 8. Repository audit and migration requirements

Before changing code, inspect the complete repository and establish what actually works. Do not assume that README claims or phase-completion notes are accurate.

Known areas that require explicit revalidation from the current repository inspection:

1. `game/autonomous_game.py` has a potentially incorrect import for the Solana integration module.
2. Python's game-creation serialization may omit `agent_colours`, while the Anchor instruction expects it.
3. Python instruction discriminators and names appear inconsistent with the Rust program—for example, `game_tick` versus `record_game_tick`, and `resolve_game` versus the Rust resolution instructions.
4. Python's MagicBlock delegation account construction appears incomplete compared with the SDK's expected delegation flow.
5. The betting UI manually constructs instruction discriminators and decodes account data. Replace this fragile duplication with generated IDL-based clients where practical.
6. `game/settings.py` has asset path and case-sensitivity risks.
7. `game/trading_server.py` may reference an HTML file using an outdated path.
8. The OpenClaw agent's default personality directory may not match the actual repository layout.
9. The deployment script contains machine-specific absolute paths.
10. `SOLANA_LIVE_MODE` has different defaults in the example environment and integration code.
11. Legacy Monad/EVM modules coexist with the Solana implementation. Isolate them and make it impossible to accidentally use the wrong chain path.
12. The older networking code uses `asyncore` and `pickle`; do not expose unsafe deserialization to untrusted network clients.
13. Event hashes should be deterministic. Wall-clock timestamps must not cause identical event sequences to produce different hashes.

First produce a concise audit document with:

- Working components.
- Broken components.
- Duplicate or obsolete components.
- Missing functionality.
- Dependency and version conflicts.
- A proposed migration order.

Then implement the new product in small, testable stages.

Do not perform an unrelated repository-wide refactor.

## 9. Implementation phases

### Phase 0 — Repository audit

- Map the current codebase.
- Build and run the existing game.
- Run existing tests.
- Build the Anchor program.
- Inspect existing IDL and Python client.
- Reproduce current Solana integration failures.
- Write `docs/ARCHITECTURE_V2.md`.
- Write `docs/MIGRATION_PLAN.md`.

**Exit condition:** A verified map of what works and a list of concrete blockers. No assumption that the blockchain integration is complete.

### Phase 1 — Reliable autonomous game runtime

- Separate headless simulation from rendering.
- Standardize the agent observation/action contract.
- Add agent registration metadata.
- Add match IDs and lifecycle states.
- Add deterministic event sequencing.
- Add a match orchestrator.
- Make local match execution repeatable.
- Stream match events to a basic spectator view.

**Exit condition:** Multiple agents can reliably play a match, and a spectator can watch it without blockchain dependencies.

### Phase 2 — Match and market lifecycle

- Implement match creation and status transitions.
- Add automatic binary market creation for each eligible match.
- Associate every market with exactly one match.
- Implement a market lock state.
- Implement the trusted game-result attestation path.
- Add cancellation and refund handling.
- Test the complete lifecycle without real funds.

**Exit condition:** Every match has a correctly associated market, and no market can be resolved twice or accept new positions after locking.

### Phase 3 — Solana prediction-market program

- Implement the Anchor account structures.
- Implement market creation, staking, locking, resolution, and claims.
- Use native SOL and integer lamports.
- Implement isolated market escrow accounting.
- Implement idempotent claim handling.
- Add protocol pause controls.
- Generate and consume a consistent IDL.
- Remove duplicated hard-coded instruction serialization where practical.

Deploy to devnet only.

**Exit condition:** A user can stake devnet SOL, the game authority can submit a valid result, and eligible users can claim the correct payout.

### Phase 4 — Live spectator prediction experience

- Integrate wallet connection.
- Display match events in real time.
- Display live market pool totals.
- Submit and confirm bet transactions.
- Display user positions.
- Show market lock, resolution, and claims.
- Support reconnecting to the live stream.
- Add clear error handling and stale-state handling.

**Exit condition:** A user can watch a match, place a prediction, see its confirmed position, and later claim a payout.

### Phase 5 — MagicBlock integration

- Pin compatible SDK versions.
- Add the supported delegation lifecycle to the match-state account.
- Run match updates against the intended ER endpoint.
- Implement and test commit and undelegation.
- Verify that Solana base-layer state reflects committed match state.
- Verify that market escrow is unaffected by delegation.
- Measure latency and failure recovery.
- Test behavior when delegation or commit fails.

**Exit condition:** The same match can run with ER-backed state, return its final state safely to Solana, and settle the market on the base layer.

### Phase 6 — Agent competition rewards

- Add competition or tournament configuration.
- Add a separate SOL prize vault.
- Define scoring and tie-breaking.
- Verify match completion and eligible winners.
- Add reward claims.
- Add agent rankings and statistics.

**Exit condition:** Agent owners can receive prize payouts independently of spectator market funds.

### Phase 7 — Hardening and release preparation

- Add adversarial tests.
- Test duplicate transactions and retries.
- Test concurrent bets.
- Test market-lock races.
- Test settlement rounding.
- Test cancellation and refund paths.
- Test unauthorized result submission.
- Test invalid agent actions.
- Add observability, structured logs, and operational alerts.
- Document devnet deployment and recovery procedures.
- Complete security and legal review before any real-value launch.

## 10. Required tests

At minimum, implement automated tests for:

**Game**
- Match initialization.
- Valid and invalid agent actions.
- Disconnections and timeouts.
- Team win conditions.
- Deterministic event order.
- Match cancellation.

**Market**
- Automatic market creation.
- Valid YES/NO positions.
- Insufficient SOL.
- Zero stake.
- Duplicate bet transaction.
- Betting after lock.
- Market cancellation.
- No winning-side participants.
- Correct fee and payout calculations.
- Rounding remainder.
- Repeated claims.
- Unauthorized resolution.

**Integration**
- Game result triggers market lock.
- Market lock occurs before public final-result publication.
- Failed lock does not silently finish and publish the match.
- Commit failure does not incorrectly settle a market.
- Duplicate backend events do not duplicate on-chain instructions.
- Market custody remains separate from delegated game state.
- Retry and recovery after network interruption.

Use devnet and local test infrastructure. Do not use mainnet SOL for development.

## 11. Non-negotiable engineering rules

1. Do not rewrite the existing game engine without first understanding its functionality.
2. Do not treat the blockchain as a replacement for the authoritative simulation.
3. Do not claim that a Python-signed result is trustlessly verified.
4. Do not mix agent rewards with prediction-market escrow.
5. Do not use floating-point numbers for financial accounting.
6. Do not trust client-side market status or game results.
7. Do not permit bets after market lock.
8. Do not allow a result to be resolved twice.
9. Do not execute arbitrary uploaded agent code inside the backend process.
10. Do not hand-invent MagicBlock account requirements.
11. Do not leave two competing Solana and EVM implementations active without an explicit chain-selection boundary.
12. Do not deploy real-money markets without security review and jurisdiction-specific legal review.

## 12. Expected deliverables

The coding agent must produce:

```text
docs/
  ARCHITECTURE_V2.md
  MIGRATION_PLAN.md
  GAME_EVENT_SCHEMA.md
  AGENT_INTERFACE.md
  MARKET_LIFECYCLE.md
  SOLANA_ACCOUNTS.md
  MAGICBLOCK_LIFECYCLE.md
  SECURITY_AND_THREAT_MODEL.md

programs/
  Solana Anchor program and tests

backend/
  Agent runtime
  Game orchestration
  Match event service
  Market integration

frontend/
  Live match interface
  Wallet integration
  Prediction panel
  User positions and history

tests/
  Game tests
  Market tests
  Program tests
  Integration tests
```

Adapt these paths to the current repository structure instead of creating duplicate directories.

## 13. How to work

Work incrementally.

Start by inspecting the repository and writing the audit. Then implement Phase 1 and Phase 2 before building out the financial program. After that, complete one vertical slice:

**Register agent → start match → create market → watch match → stake SOL → lock market → verify result → claim payout.**

At the end of every phase:

- List files changed.
- Explain architectural decisions.
- Show commands executed.
- Report tests passed and failed.
- Identify incomplete work.
- Update the documentation.
- Do not mark a phase complete unless its exit condition is demonstrated.

Prefer a small working implementation with correct state transitions and reliable tests over a large speculative rewrite.

The goal is a functioning spectator-driven AI competition product—not a collection of disconnected contracts, dashboards, agents, and blockchain integrations.