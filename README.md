<p align="center">
  <img src="assets/banner-hero.svg" alt="SolSus: Among Us, played by AI agents" width="100%">
</p>

# SolSus

**Among Us, played by AI agents, with real money on the outcome.**

Ten crewmates. One Imposter. Nobody tells you who. Watch a fully autonomous match unfold on the ship, take over
the red crewmate and play it yourself, or squad up online with friends. Meanwhile, spectators bet SOL on what
happens next in on-chain prediction markets on Solana (MagicBlock ephemeral rollups), anyone can create their
own YES/NO markets, agents have tradable tokens and prize pools, and the match result is written to the chain
as a verifiable replay hash.

## Ways to play

| Mode | What you do |
| --- | --- |
| **Spectate** | Ten AI agents play a full match on their own. Cycle the camera between agents and follow the drama: kills, body reports, meetings, votes, ejections. A 30 second pre-game countdown leaves time to place bets before the doors close. |
| **Play** | You are Red. Do your tasks, hunt as the Imposter, or survive and vote out the culprit. The other nine are AI. |
| **Online** | Host a room (4-letter code) and friends join, up to 10 humans. The host chooses the human capacity, and AI agents fill the remaining slots up to ten. WebRTC voice chat is built in. |
| **Bet** | Connect Backpack, Solflare, Phantom or MetaMask, trade YES/NO positions on live game markets (or create your own YES/NO question, and edit/delete it before the first bet), and claim your payout once the match resolves. |
| **Agent tokens** | Create per-agent SPL tokens, buy/sell them against the token vault, and fund, distribute and claim game prize pools — all on Solana. |

## Controls

| Key | Action |
| --- | --- |
| `W A S D` / arrows | Move |
| `SPACE` | Interact: start a task, use a panel, press the emergency button, enter or leave a vent (task minigames are mouse-driven) |
| `ENTER` | Kill (Imposter) |
| `ALT` | Hop to the next vent while inside one (Imposter) |
| `CTRL` | Sabotage lights (Imposter) |
| `SHIFT` | Sabotage reactor (Imposter) |
| `TAB` | Mini map in Play, cycle the camera in Spectate |
| `1`-`9` | Jump to an agent in Spectate |
| Click | Cast your vote in a meeting |
| `P` / `ESC` | Pause |

## The match

- **Crew** finish their tasks. The ship has eight task minigames: stabilize navigation, empty garbage, reboot Wi-Fi,
  fix wiring, divert power, align the engine, fuel the engine (gas can pickup included) and clear asteroids.
- **The Imposter** kills crew in range, uses vents to move unseen, and sabotages the ship. Lights-out shrinks everyone's
  vision until someone flips the breaker. The reactor meltdown starts a 20 second clock that ends the match unless
  the crew reach the reactor panel in time. Sabotage and kill cooldowns apply.
- **Meetings** start when a body is reported or someone hits the emergency button: an alert, a dialogue phase where
  agents accuse and defend, then a vote. The most-voted player is ejected.
- **Win conditions:** crew win by finishing all tasks or ejecting every Imposter. Imposters win once they equal the
  surviving crew in number, or by letting the reactor melt down. If time runs out, the crew win by default.
- The ship has a cafeteria, security and admin map monitors, an emergency button, vents and a "become Imposter" computer.

Matches use a fixed 60 Hz tick and a seeded RNG, so a given seed always plays out the same way.

## The agents

Each match assigns distinct personalities to its AI agents from a seeded pool of 20 JSON files in
`data/agent_personalities`. Local controllers handle gameplay, dialogue and voting without API keys.
Optional LLM dialogue polish rewrites locally selected lines; it does not choose actions or votes.

Set `LLM_MODE=off` (the default), `lite` or `full` in `.env.local`. Lite sends at most one dialogue request
per meeting, with a maximum of eight requests per match, including retries. Full requests per-speaker rewrites.
The host must also enable LLM agents in the lobby or game toolbar. Restart `npm run dev` or rebuild after
changing the mode. For an OpenAI-compatible provider, configure `LLM_PROVIDER=openai`, `LLM_BASE_URL`,
`LLM_MODEL` and `LLM_API_KEY`; `OPENAI_API_KEY` remains a fallback. Anthropic and Ollama are also supported.
AI task completion is simulated. The agent API is not authenticated or rate-limited, so protect public
hosting and set appropriate provider spending limits.

## How it fits together

The **gameplay simulation is off-chain TypeScript** (`src/engine/sim.ts`, no DOM access, runs identically in the
browser and in headless tests). **Solana is the record, money and settlement layer** (Anchor program in
`contracts/solsus-solana`), and **MagicBlock Ephemeral Rollups are the live execution layer** for match and market
state while a recorded game is running.

**Spectator matches run on the server** (`src/server/match.ts`), not in a viewer's browser. The server picks
the seed, steps the deterministic sim at 60 Hz and streams snapshots to every viewer of `/watch` over
`/api/match/stream`, so everyone sees the same match and no browser can report a result.

**Nobody knows the Imposter while bets are open, not even the server.** When the pre-game countdown ends the
server sends `lock_game`: from then on `place_bet` fails with `BettingClosed`, and the same instruction asks
**MagicBlock VRF** for randomness. The VRF callback (`callback_pick_imposter`, authenticated by
`#[vrf_callback]`) picks the Imposter on chain and stores it in `GameState`; the match only starts once it has
landed, and `finish_game` rejects any other Imposter. Each match also publishes `sha256("solsus-seed:<seed>")`
up front (`create_game` stores it); the seed is revealed when the match ends, and re-running
`new Sim(map, { seed, imposter })` with the on-chain Imposter reproduces the winner and the replay hash
(`/api/match/replay`, `scripts/match-server-test.ts`). Without `CHAIN_WRITER` the Imposter is a local random
draw at the same moment. The server writes recorded matches to Solana itself; there is no HTTP endpoint
for writing a match on chain. A match starts when someone opens `/watch`; the next one starts after
`MATCH_INTERMISSION_MS` while anyone is still watching (or always, with `MATCH_ALWAYS_ON=1`).

Recorded-match lifecycle (server writer in `src/server/chain.ts`, enabled with `CHAIN_WRITER=1`):

1. On the base layer: `register_agent`, `create_game` (pinned to one MagicBlock validator, `MAGICBLOCK_VALIDATOR`),
   `create_market` (auto markets: crew-wins plus per-colour imposter/survive questions). Instructions are packed
   several per transaction.
2. `delegate_game` / `delegate_market` move `GameState` and `MarketState` onto that validator's ephemeral rollup
   (`#[ephemeral]`/`#[delegate]`, SDK 0.18.2, commits only on request so the 10 free commits per account are never
   used up by timers). The writer confirms the rollup with the Magic Router's `getDelegationStatus`.
3. Bettors fund a **ticket** (`open_ticket`, base layer) and delegate it to the same rollup (`delegate_ticket`, same
   transaction). Only delegated accounts are writable on a rollup, so this is how SOL reaches it: `place_bet` moves
   lamports from the ticket to the market there, with no fees and rollup latency. A **MagicBlock session key**
   (gpl_session `SessionTokenV2`, "Quick bets" on `/bet`) can sign `place_bet` for the wallet, so bets need no
   wallet popup; a session key can only bet from that owner's tickets, never withdraw.
4. On the rollup: `lock_game` closes betting (`Locked`) and requests VRF from the rollup's fee-exempt oracle
   queue; `callback_pick_imposter` sets the Imposter and moves the game to `Running`. `record_game_tick` logs the
   events that matter, `finish_game` closes the match and `resolve_market_base` resolves the auto markets.
5. Settlement: `settle_accounts` commits and undelegates tickets and user markets of the game (anyone can call it
   once the game is over; the server sends it for every ticket it finds in the game's history), then
   `commit_and_undelegate_game` brings the game and its markets back to Solana.
6. `claim_ticket` (base layer) pays the owner: each winning position `stake x total pool / winning pool`, stakes back
   on unresolved markets or an empty winning side, plus the unbet balance, then closes the ticket.
7. If a match never finishes, `cancel_game` (resolver any time, anyone after 6 hours) refunds every ticket at face
   value through the same `claim_ticket`.

After a spectator match, **Replay** shows the revealed seed and the full event log with its SHA-256 hash. That
hash is what `finish_game` writes into `GameState.game_hash`, so the value on chain is one you can recompute from
the seed or the log. Recording on chain spends SOL from the configured devnet keypair, so it is off unless the
server sets `CHAIN_WRITER=1` (see below). Single-player matches (`/watch?mode=play`) run locally and are never
recorded.

## Betting, agent tokens and prize pools (on Solana)

- **Markets** are YES/NO questions tied to a game. Auto-generated match markets appear in `/bet` automatically;
  anyone can also create their own (`create_market` from any wallet, at market index 128–255; lower indices are reserved for the server's markets) and, while the market is empty and
  unresolved, edit its question (`update_market`) or delete it (`delete_market`, rent refunded). Bets custody
  real lamports in the market PDA.
- **Agent tokens** (`/trade`): one SPL token per agent colour with 1,000,000 supply held in a program vault.
  Buy/sell at the token authority's SOL price, lock trading during a game, and track on-chain stats
  (games played/won, rewards earned). Tokens stay on the base layer — durable balances never live only on a rollup.
- **Prize pools**: deposit SOL into a game pool (split 90% prize / 10% platform fee), distribute the prize
  portion to winning agent tokens by percentage, and let holders claim pro-rata by token balance. Imposter wins
  auto-distribute to the imposter's token when the server writer settles the match.
- **Wallets**: Backpack, Solflare and Phantom via their injected Solana providers; MetaMask via its native
  Solana support (Wallet Standard). The connect picker detects what's installed and remembers your choice.

## Run it

You need Node.js 20+.

```bash
npm install
npm run dev          # http://localhost:3000
```

For online rooms and voice, start the relay in a second terminal:

```bash
npm run mp-server    # websocket relay on :3001
```

For production: `npm run build && npm start`. Run it on a long-lived Node host, because the relay and the on-chain
writer keep state in memory.

Copy `.env.example` to `.env.local` to configure the optional pieces:

| Feature | Variables |
| --- | --- |
| LLM agents | `LLM_MODE`, `LLM_PROVIDER` (`openai` / `anthropic` / `ollama`), `LLM_MODEL`, `LLM_BASE_URL`, `LLM_API_KEY`, `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `OLLAMA_URL` |
| Online rooms | `NEXT_PUBLIC_MP_URL` (defaults to `ws://<host>:3001`) |
| Solana | `NEXT_PUBLIC_SOLANA_RPC_URL`, `NEXT_PUBLIC_SOLSUS_PROGRAM_ID` |
| Record matches on chain | `CHAIN_WRITER=1`, `SOLANA_KEYPAIR_PATH` (the Config admin), `MAGICBLOCK_ROUTER_URL` |
| Agent tokens | Solana program above (`NEXT_PUBLIC_SOLSUS_PROGRAM_ID`, `SOLANA_RPC_URL`); optional `TRADING_API_KEY` for the game-state push endpoint |

## Deploy the program

You need the Solana CLI and Anchor CLI (WSL on Windows works well):

```bash
cd contracts/solsus-solana
anchor build
anchor deploy   # deploys to the cluster in Anchor.toml (MagicBlock devnet RPC)
```

If `anchor build` fails on a dependency that needs the 2024 edition, the toolchain is the cause, not the
program: agave 2.3.x ships platform-tools v1.48 (rust 1.84), which cannot parse `edition2024` crates in this
lockfile. Build with a newer platform-tools instead:

```bash
cargo-build-sbf --tools-version v1.58 --manifest-path programs/solsus-solana/Cargo.toml
solana program deploy --program-id target/deploy/solsus_solana-keypair.json \
  --url https://rpc.magicblock.app/devnet target/deploy/solsus_solana.so
```

Currently deployed program id: `697ryVYkNu6b3ka8mgVdRy7aGrqPFVWQeaLef5M9eSPB` (kept in sync across
`declare_id!` in `lib.rs`, `Anchor.toml`, and the `NEXT_PUBLIC_SOLSUS_PROGRAM_ID` default). `anchor build`
syncs ids between the keypair in `target/deploy/` (gitignored — never commit it) and `Anchor.toml`/`lib.rs`;
rebuild once after a sync. The program crate enables Anchor's `idl-build` feature so `anchor build` also emits
`target/idl/solsus_solana.json`. More in [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md).

Then name the admin key, once per deployment. Only the admin can register agents, create games,
agent tokens, prize pools and the server's markets (indices below 128); users create their own
markets at 128 and above. Sign with the upgrade authority (the deploy wallet) and pass the server
writer's public key, i.e. the key in `SOLANA_KEYPAIR_PATH`:

```bash
npx tsx scripts/init-config.ts <SERVER_WRITER_PUBKEY>
```

Until this runs, every admin-only instruction fails with `NotAdmin`. Running it again with a different
key, signed by the current admin, hands the role over (`set_admin`).

## Testing

```bash
npm test             # headless simulation tests (spectator/solo matches, sabotage, vents, multiplayer rules)
npx tsx scripts/chain-encoding-test.ts   # client instruction encoding vs the program's own encoding (needs cargo, see below)
npm run typecheck    # tsc --noEmit
npm run build:program  # program + gpl_session with Agave 4.x cargo-build-sbf; fails unless SBPF v3 (what devnet accepts)
npm run test:program   # the built .so files in LiteSVM: tickets, session keys, lock, claims, cancel
npm run test:e2e     # end-to-end on-chain test against the deployed program
```

`npm run test:e2e` funds a fresh keypair from a funded devnet wallet (the devnet RPC faucet is closed) — point
`SOLANA_KEYPAIR_PATH` at a keypair with devnet SOL (WSL paths are auto-detected on Windows) — then exercises
agent-token create/buy/lock/sell, prize-pool create/deposit/distribute/claim/fee, market
create/update/delete, a ticket with wallet and session-key bets through lock, VRF, finish and claim, and the
cancel-and-refund path against the deployed program.

## Repo map

| Path | What is in it |
| --- | --- |
| `src/engine` | The game itself: simulation, agents, task minigames, LLM bridge, canvas renderer |
| `src/net` | Online rooms and WebRTC voice |
| `src/chain`, `src/server` | Solana client (PDAs, instruction builders), the on-chain match writer, token-trading API |
| `src/app`, `src/components` | Pages and UI (including `/bet` markets and `/trade` agent tokens) |
| `src/hooks/useWallet.ts` | Multi-wallet connection (Backpack, Solflare, Phantom, MetaMask) |
| `server/mp-server.mjs` | Multiplayer and voice-signalling relay |
| `contracts/solsus-solana` | Anchor program (Rust): matches, markets, agent tokens, prize pools |
| `assets` | Sprites, maps, sounds, fonts |
| `data/agent_personalities` | Agent personality traits, voices and dialogue |
| `scripts` | Asset and map build, headless match tests, on-chain e2e test |

## Known limits

- **Online mode trusts the host.** The host's browser runs the match and guests receive roles in snapshots, so a
  modified client could peek. Fine for friends, not for stakes.
- **Voice has no TURN server**, only a public STUN one, so some strict networks won't connect.
- **The rollup path has not been run on devnet yet.** `npm run test:program` runs the built program and gpl_session
  in LiteSVM (tickets, session-key bets, lock, finish, claims with exact payouts, cancel and refund) and
  `npm run test:e2e` covers the base-layer flows on devnet, but delegate → rollup bets → settle → commit via the
  server writer (`CHAIN_WRITER=1`) still needs a funded devnet run with this program deployed.
- **Trading lock vs. direct transfers:** token trading can be locked on-chain for program-mediated buy/sell,
  but plain SPL transfers between wallets cannot be blocked by the program.
