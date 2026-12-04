# MonadSus web (Next.js)

Browser port of the Pygame game in `../` plus the Solana betting UI from `../../ui/betting.html`.

```bash
cd game/web
npm install
npm run dev        # runs `npm run sync` first, then http://localhost:3000
```

| Route | What it is |
| --- | --- |
| `/` | Landing page |
| `/watch` | Spectate an autonomous 10-agent match (TAB cycles camera, 1-9 picks an agent). 30 s pre-game trading countdown, as in `autonomous_game.py` |
| `/watch?mode=play` | You control Red: WASD/arrows to move, SPACE kills as Imposter, click to vote in meetings |
| `/bet` | Phantom wallet + live YES/NO markets, place bets, claim rewards (same PDAs/instructions as `lib.rs`) |

`npm run sync` copies the needed files from `../../assets` into `public/assets` and turns
`assets/Maps/map.tmx` into `public/data/map.json` (collision rects + spawns). Both outputs are git-ignored.

## Layout

- `src/engine/sim.ts` – headless port of `autonomous_game.py` (+ spawns/physics from `game.py`/`sprites.py`)
- `src/engine/agents.ts` – port of `agent_controller.py` (`SimpleAgent`)
- `src/engine/render.ts` – canvas port of the HUD / meeting / eject / game-over screens
- `src/chain/program.ts`, `src/components/Betting.tsx` – port of `ui/betting.html`
- `scripts/headless-test.ts` – `npx tsx scripts/headless-test.ts` plays 30 matches without a browser

## Not ported yet

The task minigames (wiring, garbage, reactor, asteroids…), sabotage, vents, lighting, minimap, online multiplayer
(`server.py`), voice chat, LLM agents (`openclaw_agent.py`) and the EVM token-trading UI. The Python autonomous mode
has no tasks either, so matches still end by ejection or by the imposter outnumbering the crew.
