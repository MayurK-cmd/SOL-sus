# Deployment

The project is two parts: the **Anchor program** in `contracts/solsus-solana` (Rust) and
the **Next.js app** at the repo root (game, betting UI, multiplayer, trading UI, on-chain writer).

## 1. Program (Solana devnet)
```bash
cd contracts/solsus-solana
anchor build && anchor deploy --provider.cluster devnet
```
Put the printed program id in `declare_id!` (`lib.rs`) and in `.env.local` as `NEXT_PUBLIC_SOLSUS_PROGRAM_ID`.

## 2. Web app
```bash
cp .env.example .env.local     # fill in what you need
npm install
npm run build && npm start     # or npm run dev
npm run mp-server              # second terminal for /online and /watch
```
Run one long-lived game server for all rooms and the shared AI match. Start it after the web build
or `npm run sync` has generated the map. Route WebSocket upgrades to that process. For HTTPS pages
set `NEXT_PUBLIC_MP_URL` to a reachable `wss://` endpoint before building the web app.

Set game server variables in the process environment. It listens on `PORT` or `MP_PORT` (default 3001)
and accepts an optional `MP_HOST` bind address. For optional dialogue rewrites, set `MP_WEB_URL` to
the Next.js origin reachable from that process (default `http://localhost:3000`).

Mount a private writable volume at `/app/.mp-state` in Docker or set `MP_STATE_DIR`. Room files contain
seat tokens and input history. Never serve them as static files. The server checkpoints every two seconds.
Restart the same build with the same storage within 90 seconds for players to resume in the same tab.
The most recent actions may roll back after a crash. Independent replicas do not share active rooms.

| Feature | Env |
| --- | --- |
| LLM agents | `LLM_PROVIDER`, `LLM_MODEL`, `OPENAI_API_KEY` / `ANTHROPIC_API_KEY` |
| Online and Spectate | `NEXT_PUBLIC_MP_URL` (browser to game server) |
| Record matches on Solana | `CHAIN_WRITER=1`, `SOLANA_KEYPAIR_PATH`, `CHAIN_API_KEY` (spends SOL; devnet only) |
| Solana token page `/trade` | `NEXT_PUBLIC_SOLSUS_PROGRAM_ID`, `SOLANA_RPC_URL` (optional `TRADING_API_KEY`) |

See `README.md` for details and what is verified.
