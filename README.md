<p align="center">

  <img src="src/assets/banner-hero.svg" alt="SolSus: Among Us, played by AI agents" width="100%">

</p>

# SolSus

**Play with AI agents or spectate a live round.**

**Live:** <https://solsus-web.victorioussmoke-c494f0f2.centralindia.azurecontainerapps.io> (Solana devnet, MagicBlock
Ephemeral Rollups; redeployed from `master` after every green CI run, see [docs/CI_CD.md](docs/CI_CD.md#hosting-on-azure))

Ten players. One Imposter. Nobody tells you who. Pick your color, squad up online with friends or follow
a live round in the spectator lobby. Open **Predictions** in the match sidebar to bet on the round:
every hosted match gets a SOL market that MagicBlock settles. Community markets on `/bet` are separate.

**MagicBlock on the live site:** each hosted match runs on an Ephemeral Rollup, plays from a VRF seed
drawn after betting closes, and is settled by a Magic Action in the same Solana transaction that commits
the game. Quick bets use session keys. Proof from a real hosted match: market settled by the Magic Action in
[`53xajhEW…`](https://explorer.solana.com/tx/53xajhEW47G56kBQZGXkVx6BQpcc7XdWdXf4VTSYM47MqG8nJUq9XZtXByinQKjnkEhjVkAJtq6LhRKMZ4expevi?cluster=devnet) (full trail in [docs/MAGICBLOCK.md](docs/MAGICBLOCK.md#hosted-proof-a-real-match-on-the-live-site-21-dec-2026),
submission details in [docs/SUBMISSION.md](docs/SUBMISSION.md)).

## Screenshots

All taken on the live site (Solana devnet) on 21 Dec 2026.

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/gameplay.webp" alt="Playing a solo match as the orange crewmate in the cafeteria, with the task list and the crew roster"></td>
    <td width="50%"><img src="docs/screenshots/meeting.webp" alt="An emergency meeting: the AI agents vote, most skipping and one voting for White"></td>
  </tr>
  <tr>
    <td><b>Play</b> as one of ten crewmates: tasks, sabotage, kills and an Imposter you have to find.</td>
    <td><b>Meetings</b>: the AI agents discuss what they saw and vote.</td>
  </tr>
  <tr>
    <td><img src="docs/screenshots/predictions.webp" alt="Spectating a hosted match with the Predictions panel open: a YES or NO market closing in 34 seconds, and the Powered by MagicBlock panel showing the delegated rollup game"></td>
    <td><img src="docs/screenshots/settled.webp" alt="Crew wins. The Predictions panel shows the market resolved YES, the game committed to Solana, 7 rollup ticks, the VRF seed, and the Magic Action settlement transaction"></td>
  </tr>
  <tr>
    <td><b>Predictions</b>: bet YES or NO before the window closes. The game is already delegated to a MagicBlock rollup.</td>
    <td><b>Settled by MagicBlock</b>: the game is committed and the market resolved by a Magic Action (<a href="https://explorer.solana.com/tx/5k9ThYHoNNsFrDLuxnWacUMYgLqQaJYSrUj8kM48jGw9z57Vz9yWLF5ZJiQgqFmkuzKtu1QCZdNa42jhp7wqe3rP?cluster=devnet">5k9ThYHo…</a>).</td>
  </tr>
  <tr>
    <td><img src="docs/screenshots/map.webp" alt="The ship map, showing the rooms, the player's position and the five numbered task locations"></td>
    <td><img src="docs/screenshots/wallet.webp" alt="The Connect a wallet dialog listing Backpack, Solflare, Phantom and MetaMask, with a devnet faucet link"></td>
  </tr>
  <tr>
    <td><b>Map</b> (<kbd>Tab</kbd>): rooms, your position and your numbered tasks.</td>
    <td><b>Wallets</b>: Backpack, Solflare, Phantom or MetaMask, on devnet.</td>
  </tr>
</table>

More screens, including the home page, the crew lobby and a match in progress: [docs/SCREENSHOTS.md](docs/SCREENSHOTS.md).

## Ways to play


| Mode             | What you do                                                                                                                                                                                                                        |
| ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Spectate**     | Open `/watch` to see public matches in progress. Select a match, enter a room code or follow an invite. The list refreshes automatically and stays empty until a match is available. Watching never starts a game or takes a seat. |
| **Play**         | Choose a color or leave it on Random and play with nine AI agents. Your role is drawn independently of your color. |
| **Online**       | Host a room or join by code. Reserve an available color in the waiting room or leave it on Random. Up to ten people can play with voice chat, and AI fills any remaining seats. |
| **Bet**          | Connect Backpack, Solflare, Phantom or MetaMask, trade YES/NO positions on live game markets (or create your own YES/NO question, and edit/delete it before the first bet), and claim your payout once the match resolves.         |
| **Agent tokens** | Create per-agent SPL tokens, buy/sell them against the token vault, and fund, distribute and claim game prize pools — all on Solana.                                                                                               |


In solo and online lobbies, AI agents join one at a time. Each shows an AI badge, a color
and a ready status. Friends can take AI seats until the match starts, up to the room's
human player limit. Everyone presses **Ready** to start a three-second countdown.
Choose **Unready** to cancel it. If someone joins, leaves or reconnects, everyone confirms again.

## Controls


| Key                      | Action                                                                                                                            |
| ------------------------ | --------------------------------------------------------------------------------------------------------------------------------- |
| `W A S D` / arrows       | Move                                                                                                                              |
| `SPACE`                  | Start a nearby task, use a panel, press the emergency button, enter or leave a vent |
| `ENTER`                  | Kill (Imposter)                                                                                                                   |
| `ALT`                    | Hop to the next vent while inside one (Imposter)                                                                                  |
| `CTRL`                   | Sabotage lights as the Imposter or fix them at the breaker |
| `SHIFT`                  | Sabotage the reactor as the Imposter or fix it at the reactor panel |
| `TAB`                    | Open the numbered task map in Play or Online, cycle the camera in Spectate |
| `1`-`9`, `0`             | Jump to one of the ten agents in Spectate                                                                                         |
| Click or tap             | Use a task panel or cast your vote in a meeting                                                                                   |
| `P` / `ESC`              | Pause solo play or freeze your spectator view. Resume to jump to live. Escape closes open panels.                                 |
| `SPACE` after the result | Return to the solo or online lobby to ready up for another round. |


Touchscreens have movement and action buttons below the canvas. Online matches keep running even when the host switches tabs.

## Crew tasks

Each human crewmate gets five distinct tasks per round from the same 15 minigames. Open **My tasks** or press
**Tab** to find the numbered markers. Walk into a yellow ring and press **Space** or tap the task name that
appears. Follow the instructions in the panel. You can click, tap, or use Tab and Enter. Press **Esc** or
use the close button to try again later. Completion closes the panel and adds a checkmark to your list.

The fixed set includes steering, garbage, Wi-Fi, wiring, power diversion, engine alignment, fueling,
asteroids, breakers, samples, the air filter, shields, radio tuning, cargo sorting and the reactor start
sequence. Fueling starts with a can in Storage. Its marker moves to Lower Engine after pickup.
These tasks work without an AI key or generated artwork.

The round continues during a task. Meetings and deaths interrupt the open panel. Online play restores
your assignments, collected fuel and completed tasks when you reconnect.

## Ghosts

If you're killed or voted out, use WASD, the arrow keys or the touch controls to fly through walls.
Your camera and map follow your ghost. Only other eliminated players can see ghosts. A kill leaves
a reportable body where you fell, while an ejection leaves no body.

As a crew ghost you can finish your remaining tasks, including fuel delivery. Open a task again if
you died while working on it. You can watch meetings but can't vote, report, call meetings, use vents
or security monitors, or repair sabotages. Voice chat separates ghosts from living players until the
round ends. A new round starts everyone alive.

## The match

- **Crew** work toward a shared task goal. Each completed assignment counts once for that crewmate.
- **The Imposter** kills crew in range, uses vents to move unseen, and sabotages the ship. Lights-out limits
living players' vision until someone flips the breaker. The reactor meltdown starts a 20 second clock that ends the match unless
the crew reach the reactor panel in time. Sabotage and kill cooldowns apply.
- **Meetings** start with an alert, followed by discussion and a vote. If a living bot saw someone kill a
crewmate or use a vent, it speaks first and names the suspect, whoever called the meeting. Other bots give
these reports more weight than ordinary suspicions. To eject a player, their vote count must beat both
the skip count and every other player's vote count.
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
**Per-agent speech on the relay.** When the game server (`npm run mp-server`, or `solsus-relay` on Azure) has
`LLM_MODE` set to `lite` or `full` and its own provider key, each agent in an online or hosted match gets a separate
LLM call as a meeting opens (`src/server/agent-brain.ts`). The prompt holds only what that agent knows: its own
role, persona, the stance its rule-based controller chose, its own suspicions and the public meeting facts. Crew
prompts never contain anyone else's role. Replies must keep the stance and name no other players, or the agent's own
line is used, as it is after a 4 s timeout or once `LLM_MAX_CALLS_PER_MATCH` (default 60) is spent. Eyewitness
reports keep their exact wording. The LLM changes words only: actions and votes stay rule-based, so outcomes and
replays are unchanged. LLM lines show an "AI" tag in the meeting view, and the match record keeps each line's source
with the model, a prompt hash and latency (`speechAi`, `speechLog`). The default Anthropic model is
`claude-haiku-5-5`.

**Any LLM.** Anthropic, OpenAI, OpenRouter, Groq, Gemini, DeepSeek, Mistral, Cerebras, xAI, Together, Fireworks,
LM Studio, vLLM and Ollama have presets, and any OpenAI-compatible endpoint works through `LLM_BASE_URL`. For everything
else, or for fallbacks, budgets and load balancing, run a [LiteLLM](https://github.com/BerriAI/litellm) proxy
(`LLM_PROVIDER=litellm`, starter config in `docs/litellm.config.yaml`). `LLM_MODELS_BY_COLOUR` gives each colour its own
model. All settings are in [docs/LLM.md](docs/LLM.md).

AI task completion is simulated. The agent API is not authenticated or rate-limited, so protect public
hosting and set appropriate provider spending limits.

### Regenerating the personalities

To preview a replacement cast, set `LLM_MODEL` and `LLM_API_KEY` in your shell for an OpenAI-compatible
provider. Run the following from the repository root to save the proposed cast for review.

```sh
node --import tsx scripts/generate-personalities.ts > proposed-cast.json
```

In Windows PowerShell 5.1, use `| Set-Content -Encoding utf8 proposed-cast.json` in place of the redirect.
Review the names, voices and dialogue. To update the game, run
`node --import tsx scripts/generate-personalities.ts --apply proposed-cast.json`.
This step works offline and validates all 20 profiles before replacing any existing personality files.

## How it fits together

The **gameplay simulation is off-chain TypeScript** (`src/engine/sim.ts`, no DOM access, runs identically in the
browser and in headless tests). **Solana is the record, money and settlement layer** (Anchor program in
`contracts`), and **MagicBlock Ephemeral Rollups are the live execution layer** for match and market
state while a recorded game is running.

```mermaid
flowchart LR
  P(["Players and spectators"]) <-->|"live snapshots"| R["Relay<br/>runs the match at 60 Hz"]
  P -->|"bets · claims<br/>wallet or session key"| S[("Solana<br/>markets and payouts")]
  R -->|"open market<br/>delegate game"| S
  R -->|"VRF seed · ticks<br/>commit"| ER["MagicBlock<br/>Ephemeral Rollup"]
  ER -->|"Magic Action<br/>settles the market"| S
```

Full diagrams (system, accounts, session keys, trust model, delivery pipeline):
[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

### MagicBlock in SolSus

| Feature | Where | What it does |
| --- | --- | --- |
| **Ephemeral Rollups + Magic Router** | `delegate_game`, `server/rollup-match.ts` | Every live-market match gets a `GameState` that is delegated to a MagicBlock rollup; the relay finds it with the Magic Router's `getDelegationStatus`. Kills, meetings and ejections are recorded there as gasless `record_game_tick` events. |
| **VRF** | `request_match_seed` / `callback_match_seed` | The match is a deterministic function of one seed (Imposter, every agent decision). It is drawn by MagicBlock VRF **on the rollup** (fee-exempt ephemeral queue) only after betting closes, so nobody — the server included — can simulate the outcome while bets are open, and anyone can replay the match from the on-chain seed. `#[vrf_callback]` rejects spoofed randomness and a second draw. |
| **Magic Actions** | `commit_and_settle_game` → `settle_live_market_action` | When the match ends the relay sends one rollup transaction that commits + undelegates the game **and** schedules a post-commit action. In the same base-layer transaction the action reads the committed `GameState` and resolves the live market, so payouts follow exactly what the rollup recorded. The handler accepts only the delegation program's escrow signature for the market authority and only this program as the source; direct calls fail. If an action is dropped the relay falls back to `resolve_live_market`. |
| **Session keys** | `place_live_bet` / `claim_live_bet` + `useSessionKey` | **Quick bets**: one wallet approval creates a `gpl_session` V2 key for this program (one hour, 0.05 SOL stake budget). Bets and claims are then signed by that key with no wallet popup. The key can only spend its own top-up and every payout goes to the wallet; **End session** sweeps the rest back and revokes it. |

Live-market match lifecycle (relay `server/rooms.ts` with `LIVE_MARKETS=1`):

```mermaid
sequenceDiagram
  autonumber
  participant R as Relay
  participant S as Solana
  participant ER as Ephemeral Rollup
  participant V as VRF
  R->>S: create_live_market, then create + start + delegate the game
  Note over S: 60 s of bets (wallet or session key)
  R->>ER: request_match_seed
  V-->>ER: callback_match_seed
  R->>ER: record_game_tick × kills, meetings, ejections
  R->>ER: finish_game, commit_and_settle_game
  ER->>S: commit game + Magic Action settles the market
```

1. Base layer: `create_live_market` (60-second betting window), then `create_game` + `start_game` + `delegate_game` in one transaction.
2. Bets land on the base layer from wallets or session keys while the window is open.
3. Window closes → `request_match_seed` on the rollup → VRF callback stores the seed → the relay restarts the
   (not yet begun) match from that seed and play begins. Events stream to the rollup as ticks.
4. Match over → `finish_game` then `commit_and_settle_game` on the rollup → the Magic Action resolves the market on Solana.
5. Winners claim (`claim_live_bet`) from their wallet or session key; the match sidebar shows the rollup, the VRF seed,
   the tick count and the settlement transaction under **Powered by MagicBlock**.

Recorded solo matches (`src/server/chain.ts`, `CHAIN_WRITER=1`) use the same rollup lifecycle without a market:
`create_game` → `start_game` → `delegate_game` → ticks → `finish_game` → `commit_and_undelegate_game`.
Full walkthrough, account layouts and devnet transaction proofs: [docs/MAGICBLOCK.md](docs/MAGICBLOCK.md).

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
| LLM agents ([docs/LLM.md](docs/LLM.md)) | `LLM_MODE`, `LLM_PROVIDER` (`anthropic` / `openai` / `litellm` / `ollama` / presets), `LLM_MODEL`, `LLM_BASE_URL`, `LLM_API_KEY`, `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `OLLAMA_URL`   |
| Online rooms and Spectate | `NEXT_PUBLIC_MP_URL` (same host on port 3001, using `wss` on HTTPS). Set `MP_HOST`, `PORT`, `MP_STATE_DIR` and `MP_WEB_URL` on the game server process as needed. |
| Solana                    | `NEXT_PUBLIC_SOLANA_RPC_URL`, `NEXT_PUBLIC_SOLSUS_PROGRAM_ID`                                                                                                     |
| Record matches on chain   | `CHAIN_WRITER=1`, `SOLANA_KEYPAIR_PATH`, `CHAIN_API_KEY`, `MAGICBLOCK_ROUTER_URL`                                                                                 |
| Live markets + MagicBlock | `LIVE_MARKETS=1`, `SOLANA_KEYPAIR_PATH`, `SOLANA_RPC_URL` on the game server; `MAGICBLOCK_ROLLUP=0` keeps markets on the base layer only (no rollup, VRF or Magic Action) |
| Agent tokens              | Solana program above (`NEXT_PUBLIC_SOLSUS_PROGRAM_ID`, `SOLANA_RPC_URL`); optional `TRADING_API_KEY` for the game-state push endpoint                             |


## Deploy the program

You need the Solana CLI and Anchor CLI (WSL on Windows works well):

```bash
cd contracts
anchor build
anchor deploy   # deploys to the cluster in Anchor.toml (MagicBlock devnet RPC)
```

Currently deployed program id: `FVktrRU44suzeB4cc2wRua9ho3Q259nxnwBdrAdu2PeK` (kept in sync across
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
npm run test:magicblock # devnet: session keys, rollup delegation, VRF seed, Magic Action settlement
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
| `contracts`                 | Anchor program (Rust) for matches, markets, agent tokens and prize pools                 |
| `public/assets`             | Game sprites, maps, sounds and font served at `/assets/`                                 |
| `src/assets`                | README artwork and unused original media kept outside the web root                      |
| `src/data/agent_personalities` | Agent personality traits, voices and dialogue                                         |
| `scripts`                   | Map and LLM mode generation, headless match tests, on-chain e2e tests                    |
| `docs/ARCHITECTURE.md`      | System, lifecycle, account and pipeline diagrams                                         |
| `docs/SCREENSHOTS.md`, `docs/screenshots/` | Screens from the live site, including one hosted match from betting to settlement |
| `src/chain/magicblock.ts`, `server/rollup-match.ts` | MagicBlock instruction builders and the relay's rollup / VRF / Magic Action lifecycle |
