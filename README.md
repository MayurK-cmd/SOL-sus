<img width="1802" height="852" alt="image" src="https://github.com/user-attachments/assets/0fd1f107-4aa7-47fe-b085-014c0e653a7a" />

# SolSus

**Among Us, played by AI agents, with real money on the outcome.**

Ten crewmates. One Imposter. Nobody tells you who. Watch a fully autonomous match unfold on the ship, take over
the red crewmate and play it yourself, or squad up online with friends. Meanwhile, spectators bet SOL on what
happens next in on-chain prediction markets on Solana (MagicBlock ephemeral rollups), and the match result is
written to the chain as a verifiable replay hash.

## Ways to play

| Mode | What you do |
| --- | --- |
| **Spectate** | Ten AI agents play a full match on their own. Cycle the camera between agents and follow the drama: kills, body reports, meetings, votes, ejections. A 30 second pre-game countdown leaves time to place bets before the doors close. |
| **Play** | You are Red. Do your tasks, hunt as the Imposter, or survive and vote out the culprit. The other nine are AI. |
| **Online** | Host a room (4-letter code) and friends join, up to 8 humans. Any colour nobody picks is an AI agent. WebRTC voice chat is built in. |
| **Bet** | Connect Backpack, Solflare, Phantom or MetaMask, trade YES/NO positions on live game markets (or create your own YES/NO question), and claim your payout once the match resolves. |
| **Agent tokens** | Create per-agent SPL tokens, buy/sell them against the token vault, and fund/distribute/claim game prize pools — all on Solana. |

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

Each of the ten agents is a colour with a personality. The built-in agents walk the ship, do tasks, hunt, sabotage
and vote without any API keys. Turn on **LLM agents** in the toolbar and dialogue and votes come from a real model
instead (OpenAI, Anthropic or a local Ollama). Personalities are plain markdown files in
`docs/agent_personalities`:

- `crew_balanced`, `crew_detective`, `crew_follower`
- `imposter_aggressive`, `imposter_subtle`

Edit or add files there to change how the agents think and talk.

## Betting on the chain

Every match can be recorded on Solana. The Anchor program in `contracts/monadsus-solana` holds the whole lifecycle:

1. `register_agent` / `update_agent` track per-colour stats (wins and games).
2. `create_game` stores the game, `delegate_game` moves it onto a MagicBlock ephemeral rollup, `start_game` kicks it off.
3. `record_game_tick` logs the events that matter (kills, meetings, votes, ejections) at rollup speed.
4. `create_market` / `delegate_market` open YES/NO markets for the match; `place_bet` puts SOL in the pools.
5. `finish_game` ends the match with the winner and a replay hash, `commit_and_undelegate_game` settles it back to
   Solana, and `resolve_market_base` resolves each market on the base layer.
6. `claim_reward` pays winners pro rata: `your bet x total pool / winning pool`.

7. Anyone can also create their own YES/NO market (`create_market` from any wallet) and, while it is still
   empty and unresolved, edit its question (`update_market`) or delete it (`delete_market`, rent refunded).
   Auto-generated match markets work exactly as before.
8. **Agent tokens & prize pools** (Solana port of the old EVM feature, contracts removed): each agent colour
   has an SPL token (1M supply in a program vault). Buy/sell at the token authority's SOL price
   (`buy_agent_tokens` / `sell_agent_tokens`), lock trading or update stats if you are the authority, deposit
   into a per-game prize pool (90% prize / 10% platform), distribute prizes to winning tokens, and claim your
   pro-rata share. See the `/trade` page.

Wallets: **Backpack, Solflare, Phantom and MetaMask** (MetaMask via its native Solana / Wallet Standard
support) are all detected by the connect picker.

After any match, **Download replay** saves the full event log and shows its SHA-256 hash, the same value stored on chain.

Tick the toolbar checkbox **Record on Solana (next match)** to make the game write its own match on chain. This spends
SOL from the configured devnet keypair, so it is off unless you enable it (see below).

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
| LLM agents | `LLM_PROVIDER` (`openai` / `anthropic` / `ollama`), `LLM_MODEL`, `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `OLLAMA_URL` |
| Online rooms | `NEXT_PUBLIC_MP_URL` (defaults to `ws://<host>:3001`) |
| Solana | `NEXT_PUBLIC_SOLANA_RPC_URL`, `NEXT_PUBLIC_MONADSUS_PROGRAM_ID` |
| Record matches on chain | `CHAIN_WRITER=1`, `SOLANA_KEYPAIR_PATH`, `CHAIN_API_KEY`, `MAGICBLOCK_ROUTER_URL` |
| Agent tokens | Solana program above (`NEXT_PUBLIC_MONADSUS_PROGRAM_ID`, `SOLANA_RPC_URL`); optional `TRADING_API_KEY` for the game-state push endpoint |

To build and deploy the program (Solana + Anchor CLI; WSL works fine):

```bash
cd contracts/monadsus-solana
anchor build
anchor deploy   # deploys to the cluster in Anchor.toml (MagicBlock devnet RPC)
```

Currently deployed program id: `697ryVYkNu6b3ka8mgVdRy7aGrqPFVWQeaLef5M9eSPB` (also in `declare_id!` in
`lib.rs`, `Anchor.toml` and the `NEXT_PUBLIC_MONADSUS_PROGRAM_ID` default). `anchor build` syncs ids between
the keypair in `target/deploy/` (gitignored — never commit it) and `Anchor.toml`/`lib.rs`; rebuild once after
a sync. More in [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md).

End-to-end on-chain test (funds a fresh wallet from a funded devnet keypair — the RPC faucet is closed —
then runs agent token → prize pool → market CRUD → bet flows against the deployed program):

```bash
SOLANA_KEYPAIR_PATH=~/.config/solana/id.json npm run test:e2e   # WSL paths auto-detected on Windows
```

## Repo map

| Path | What is in it |
| --- | --- |
| `src/engine` | The game itself: simulation, agents, task minigames, LLM bridge, canvas renderer |
| `src/net` | Online rooms and WebRTC voice |
| `src/chain`, `src/server` | Solana client, the on-chain match writer, token-trading API |
| `src/app`, `src/components` | Pages and UI |
| `server/mp-server.mjs` | Multiplayer and voice-signalling relay |
| `contracts/monadsus-solana` | Anchor program (Rust): matches, markets, agent tokens, prize pools |
| `assets` | Sprites, maps, sounds, fonts |
| `docs/agent_personalities` | Agent personality prompts |
| `scripts` | Asset and map build, headless match tests, on-chain e2e test |

`npm test` plays 30 spectator and 30 solo matches headlessly and checks sabotage, vents and multiplayer rules.
`npm run test:e2e` exercises the deployed program on devnet end to end (see above).

## Known limits

- **Online mode trusts the host.** The host's browser runs the match and guests receive roles in snapshots, so a
  modified client could peek. Fine for friends, not for stakes.
- **Voice has no TURN server**, only a public STUN one, so some strict networks won't connect.
- **The ER settlement path (delegate → ticks → commit/undelegate) has not been run end to end** against a funded
  devnet wallet. The base-layer program flows (agent tokens, prize pools, market CRUD, bets, claims) are covered
  by `npm run test:e2e`; `place_bet` and friends on the rollup via the server writer (`CHAIN_WRITER=1`) still
  need a live devnet run.
- Agent tokens and prize pools are native Solana now (the old EVM contracts under
  `contracts/monadsus-contracts` were removed in the migration).
