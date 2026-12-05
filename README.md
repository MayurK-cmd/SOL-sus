# MonadSus web (Next.js)

Next.js app (game, betting UI, multiplayer, trading UI, on-chain writer) at the repo root, plus the Anchor program in `contracts/`.

```bash
npm install
npm run dev        # runs `npm run sync` first, then http://localhost:3000
```

| Route | What it is |
| --- | --- |
| `/` | Landing page |
| `/watch` | Spectate an autonomous 10-agent match (TAB cycles camera, 1-9 picks an agent). 30 s pre-game trading countdown, as in `autonomous_game.py` |
| `/watch?mode=play` | You control Red: WASD/arrows to move, SPACE kills as Imposter, click to vote in meetings |
| `/bet` | Phantom wallet + live YES/NO markets, place bets, claim rewards (same PDAs/instructions as `lib.rs`) |

`npm run sync` copies the needed files from `assets` into `public/assets` and turns
`assets/Maps/map.tmx` into `public/data/map.json` (collision rects + spawns). Both outputs are git-ignored.

## Layout

- `src/engine/sim.ts` – headless port of `autonomous_game.py` (+ spawns/physics from `game.py`/`sprites.py`)
- `src/engine/agents.ts` – port of `agent_controller.py` (`SimpleAgent`)
- `src/engine/render.ts` – canvas port of the HUD / meeting / eject / game-over screens
- `src/chain/program.ts`, `src/components/Betting.tsx` – Solana betting UI
- `scripts/headless-test.ts` – `npx tsx scripts/headless-test.ts` plays 30 matches without a browser

## What is ported

- **Spectate** (`/watch`): the autonomous match from `autonomous_game.py` — pre-game trading countdown, kills, body
  reports, meetings, votes, ejection, win checks, camera controls. Seeded RNG, fixed 60 Hz tick.
- **Play** (`/watch?mode=play`): you control Red with the full `game.py` freeplay rule set:
  - the 8 task minigames (stabilize nav, empty garbage, reboot wifi, fix wires, divert power, align engine,
    fuel engine incl. gas-can pickup, clear asteroids) with the Python window layouts and trigger spots;
  - imposter kill (ENTER), vents (SPACE on a vent, ALT to hop), sabotage lights (CTRL) / reactor (SHIFT) with the
    15 s cooldown and 20 s meltdown, fixes at the breaker / reactor panel;
  - emergency button, lights-out fog, reactor alarm tint, mini map (TAB), security / admin map monitors,
    cafeteria "become imposter" computer, pause (P/ESC);
  - AI imposters sabotage now and then; AI crew repair the lights and (usually) the reactor.
- **LLM agents** (toolbar checkbox): `/api/agent` implements `openclaw_agent.py` (OpenAI / Anthropic / Ollama, same
  `LLM_PROVIDER`, `LLM_MODEL`, `*_API_KEY`, `OLLAMA_URL`, `AGENT_PERSONALITY_DIR` env vars). Dialogue and votes come from
  the model; movement stays on the built-in agent.
- **Replay export**: after a match, "Download replay" saves the `game_log_*.json` and shows the SHA-256 replay hash
  computed exactly like `EventLogger.compute_hash`.
- **Betting** (`/bet`): see above.

Set the LLM variables in `.env.local`.

## Online multiplayer + voice (`/online`)

Replaces `server.py` (asyncore/pickle relay) and `server_voice.py`/`voice.py` (UDP/PyAudio).

```bash
npm run mp-server   # ws relay on :3001 (PORT=… to change; NEXT_PUBLIC_MP_URL for the browser side)
npm run dev         # in another terminal
```

Host a room (4-letter code), friends join, host presses *Start*. The **host's browser runs the authoritative `Sim`**
(unfilled colours are AI agents); guests send inputs/actions and render 20 Hz snapshots. Up to 8 humans. If a guest
leaves, an AI takes over their colour; if the host leaves the room closes. Tasks, votes, sabotage, vents and the
emergency button all work per player; crew win when every human crew member has finished their 8 tasks.
Voice is a WebRTC audio mesh (`src/net/voice.ts`) signalled through the same relay; audio is peer-to-peer.

Caveats: it is a casual, trust-the-host mode (guests receive roles in the snapshot, so a modified client could peek);
voice uses a public STUN server only (no TURN), so some strict NATs won't connect.

## EVM agent-token trading (`/trade`)

`public/trade/ui.html` (the original token-trading page) is served (MetaMask + ethers) at `/trade/ui.html` with the contract addresses read
from `/api/trading/config`. `/api/trading/{config,current-game,game-state,agent-tokens,prize-pool/[id]}` replace
the old Flask `trading_server.py` (in-memory state; set `TRADING_API_KEY` to require `x-api-key` on `POST game-state`).

## Writing a match to Solana (`/api/chain/*`)

The toolbar checkbox *Record on Solana (next match)* makes the browser call `/api/chain/start` (register agents,
create game + markets, delegate to the ER, start), `/tick` (kills, meetings, votes, ejections) and `/end`
(`finish_game` → `commit_and_undelegate_game` → wait for base layer → `resolve_market_base` per market).
It spends SOL from `SOLANA_KEYPAIR_PATH`, so it is **off unless `CHAIN_WRITER=1`** (and uses `CHAIN_API_KEY` if set).
Active games live in server memory, so run it on a long-lived Node server, not serverless.

## Tests

`npm test` = 30 spectator + 30 freeplay headless matches, sabotage/vent checks, and multi-human checks
(`scripts/*-test.ts`).

## Verification status

Verified here: `tsc`, `next build`, the headless tests, a two-browser Playwright run (create/join room, guest input
moves the guest on the host, mirrored state, WebRTC voice reaches `connected`), the trading API routes, and
`cargo check` of the Anchor program. **Not verified** (needs a funded devnet wallet / validator): the ER delegation →
commit → undelegate → resolve sequence in `lib.rs`, and `src/server/chain.ts`, and `place_bet`
lamport custody on the ER.
