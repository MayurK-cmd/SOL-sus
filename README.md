<p align="center">

  <img src="src/assets/banner-hero.svg" alt="SolSus: Among Us, played by AI agents" width="100%">

</p>

# SolSus

**Play with AI agents or spectate a live round.**

Ten players. One Imposter. Nobody tells you who. Play as Red, squad up online with friends or follow
a live round in the spectator lobby. Open **Predictions** in the match sidebar to check whether the
server has enabled a market for that round. Community markets on `/bet` are separate.

## Ways to play


| Mode             | What you do                                                                                                                                                                                                                        |
| ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Spectate**     | Open `/watch` to see public matches in progress. Select a match, enter a room code or follow an invite. The list refreshes automatically and stays empty until a match is available. Watching never starts a game or takes a seat. |
| **Play**         | You are Red. Do your tasks, hunt as the Imposter, or survive and vote out the culprit. The other nine are AI.                                                                                                                      |
| **Online**       | Host a room (4-letter code) and friends join, up to 10 humans. The host chooses the human capacity, and AI agents fill the remaining slots up to ten. WebRTC voice chat is built in.                                               |
| **Bet**          | Connect Backpack, Solflare, Phantom or MetaMask, trade YES/NO positions on live game markets (or create your own YES/NO question, and edit/delete it before the first bet), and claim your payout once the match resolves.         |
| **Agent tokens** | Create per-agent SPL tokens, buy/sell them against the token vault, and fund, distribute and claim game prize pools — all on Solana.                                                                                               |


## Controls


| Key                      | Action                                                                                                                            |
| ------------------------ | --------------------------------------------------------------------------------------------------------------------------------- |
| `W A S D` / arrows       | Move                                                                                                                              |
| `SPACE`                  | Interact: start a task, use a panel, press the emergency button, enter or leave a vent (task minigames are mouse-driven)          |
| `ENTER`                  | Kill (Imposter)                                                                                                                   |
| `ALT`                    | Hop to the next vent while inside one (Imposter)                                                                                  |
| `CTRL`                   | Sabotage lights (Imposter)                                                                                                        |
| `SHIFT`                  | Sabotage reactor (Imposter)                                                                                                       |
| `TAB`                    | Mini map in Play, cycle the camera in Spectate                                                                                    |
| `1`-`9`, `0`             | Jump to one of the ten agents in Spectate                                                                                         |
| Click or tap             | Use a task panel or cast your vote in a meeting                                                                                   |
| `P` / `ESC`              | Pause solo play or freeze your spectator view. Resume to jump to live. Escape closes open panels.                                 |
| `SPACE` after the result | Play again in solo mode or return an online room to the lobby. Spectators can use the Spectator lobby link to find another round. |


Touchscreens have movement and action buttons below the canvas. Online matches keep running even when the host switches tabs.

## The match

- **Crew** finish their tasks. The ship has eight task minigames: stabilize navigation, empty garbage, reboot Wi-Fi,
fix wiring, divert power, align the engine, fuel the engine (gas can pickup included) and clear asteroids.
- **The Imposter** kills crew in range, uses vents to move unseen, and sabotages the ship. Lights-out shrinks everyone's
vision until someone flips the breaker. The reactor meltdown starts a 20 second clock that ends the match unless
the crew reach the reactor panel in time. Sabotage and kill cooldowns apply.
- **Meetings** start when a body is reported or someone hits the emergency button: an alert, a dialogue phase where
agents accuse and defend, then a vote. The most-voted player is ejected.
- **Win conditions:** crew win by reaching the shared task goal or ejecting the Imposter. Imposters win once they equal the
surviving crew in number, or by letting the reactor melt down. If time runs out, the crew win by default.
- The crew starts with a shared goal of 27 tasks in Play and Online, or 18 in AI-only rounds. Completed tasks still count
after a death. The goal drops if survivors cannot complete enough unique tasks to reach it.
- The ship has security and admin map monitors, a cafeteria emergency button and vents. Roles stay fixed for the match.

Matches use a fixed 60 Hz clock. The game server reconstructs a match from its seed, roster and input history.

## The agents

Each match assigns distinct personalities to its AI agents from a seeded pool of 20 JSON files in
`src/data/agent_personalities`. Local controllers handle gameplay, dialogue and voting without API keys.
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

Recorded-match lifecycle (server writer in `src/server/chain.ts`, enabled with `CHAIN_WRITER=1`):

1. On the base layer: `register_agent`, `create_game`, `create_market` (auto markets: crew-wins plus per-colour
 imposter/survive questions).
2. `delegate_game` / `delegate_market` move `GameState` and `MarketState` onto a MagicBlock ephemeral rollup
 (program uses `#[ephemeral]`/`#[delegate]`; the writer finds the rollup via the MagicBlock router).
3. On the rollup: `record_game_tick` logs the events that matter (kills, meetings, votes, ejections), bets land,
 and `finish_game` closes the match.
4. `commit_and_undelegate_game` settles state back to Solana base layer; `resolve_market_base` resolves markets.
5. `claim_reward` pays winners pro rata: `your bet x total pool / winning pool`.

After a solo or spectator match, **Download replay** saves the event log with sampled positions, tasks, votes,
sabotage, repairs and the reason the match ended. The UI shows the replay's SHA-256 hash. Tick the solo toolbar checkbox
**Record on Solana (next match)** to make the game write its own match on chain. This spends SOL from the
configured devnet keypair, so it is off unless you enable it (see below).

## Betting, agent tokens and prize pools (on Solana)

- **Markets** are YES/NO questions tied to a game. Auto-generated match markets appear in `/bet` automatically;
anyone can also create their own (`create_market` from any wallet) and, while the market is empty and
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

For online rooms, voice and shared Spectate, start the game server in a second terminal once
`npm run dev` has generated `public/data/map.json`. To generate the map separately, run `npm run sync`.

```bash
npm run mp-server    # WebSocket game server on :3001
```

Run `npm run build && npm start` for production and keep the game server running separately. Solo Play works
without that second process. Share `/watch?room=CODE` to invite spectators. A disconnected player can recover
the same seat for 90 seconds by reconnecting or refreshing in the same tab. Leaving explicitly releases the seat.
Another connected player takes over hosting when the host drops. A bot takes over an expired seat during play.

Online rooms are private by default. Before starting, the host can select **List this match for spectators**.
Public links point to one match and expire at the end of the round. Room invites can follow later rounds.
The directory omits room codes and player names. Spectators join muted and can select **Unmute** for audio.

To run a single public AI round, start the game server with `npm run mp-server -- --ai-match`.
This starts a 30-second countdown even with no viewers. The server runs the round through to the result.
It does not start another round automatically. The default command starts with an empty directory unless
it recovers a recent match from a checkpoint.

Copy `.env.example` to `.env.local` to configure the optional pieces:


| Feature                   | Variables                                                                                                                                                         |
| ------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| LLM agents                | `LLM_MODE`, `LLM_PROVIDER` (`openai` / `anthropic` / `ollama`), `LLM_MODEL`, `LLM_BASE_URL`, `LLM_API_KEY`, `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `OLLAMA_URL`   |
| Online rooms and Spectate | `NEXT_PUBLIC_MP_URL` (same host on port 3001, using `wss` on HTTPS). Set `MP_HOST`, `PORT`, `MP_STATE_DIR` and `MP_WEB_URL` on the game server process as needed. |
| Solana                    | `NEXT_PUBLIC_SOLANA_RPC_URL`, `NEXT_PUBLIC_SOLSUS_PROGRAM_ID`                                                                                                     |
| Record matches on chain   | `CHAIN_WRITER=1`, `SOLANA_KEYPAIR_PATH`, `CHAIN_API_KEY`, `MAGICBLOCK_ROUTER_URL`                                                                                 |
| Agent tokens              | Solana program above (`NEXT_PUBLIC_SOLSUS_PROGRAM_ID`, `SOLANA_RPC_URL`); optional `TRADING_API_KEY` for the game-state push endpoint                             |


## Deploy the program

You need the Solana CLI and Anchor CLI (WSL on Windows works well):

```bash
cd contracts/solsus-solana
anchor build
anchor deploy   # deploys to the cluster in Anchor.toml (MagicBlock devnet RPC)
```

Currently deployed program id: `697ryVYkNu6b3ka8mgVdRy7aGrqPFVWQeaLef5M9eSPB` (kept in sync across
`declare_id!` in `lib.rs`, `Anchor.toml`, and the `NEXT_PUBLIC_SOLSUS_PROGRAM_ID` default). `anchor build`
syncs ids between the keypair in `target/deploy/` (gitignored — never commit it) and `Anchor.toml`/`lib.rs`;
rebuild once after a sync. The program crate enables Anchor's `idl-build` feature so `anchor build` also emits
`target/idl/solsus_solana.json`. More in [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md).

## Testing

```bash
npm test             # headless simulation tests (spectator/solo matches, sabotage, vents, multiplayer rules)
npm run test:mechanics # match, AI, minigame and replay regressions
npm run test:online  # local WebSocket room, spectators, disconnect and restart
npm run typecheck    # tsc --noEmit
npm run test:e2e     # end-to-end on-chain test against the deployed program
```

`npm run test:e2e` funds a fresh keypair from a funded devnet wallet (the devnet RPC faucet is closed) — point
`SOLANA_KEYPAIR_PATH` at a keypair with devnet SOL (WSL paths are auto-detected on Windows) — then exercises
agent-token create/buy/lock/sell, prize-pool create/deposit/distribute/claim/fee, and market
create/update/bet/delete against the deployed program.

## Repo map


| Path                        | What is in it                                                                            |
| --------------------------- | ---------------------------------------------------------------------------------------- |
| `src/engine`                | The game itself: simulation, agents, task minigames, LLM bridge, canvas renderer         |
| `src/net`                   | Online rooms and WebRTC voice                                                            |
| `src/chain`, `src/server`   | Solana client (PDAs, instruction builders), the on-chain match writer, token-trading API |
| `src/app`, `src/components` | Pages and UI (including `/bet` markets and `/trade` agent tokens)                        |
| `src/hooks/useWallet.ts`    | Multi-wallet connection (Backpack, Solflare, Phantom, MetaMask)                          |
| `server/`                   | Match simulation, WebSocket rooms, spectator feeds, recovery and voice signalling        |
| `contracts/solsus-solana`   | Anchor program (Rust): matches, markets, agent tokens, prize pools                       |
| `public/assets`             | Game sprites, maps, sounds and font served at `/assets/`                                 |
| `src/assets`                | README artwork and unused original media kept outside the web root                      |
| `src/data/agent_personalities` | Agent personality traits, voices and dialogue                                         |
| `scripts`                   | Map and LLM mode generation, headless match tests, on-chain e2e test                     |
