# Deployment

> **The live prediction flow is experimental.** Its new market instructions have
> not been tested against a Solana validator or audited. Do not use real funds until
> deployment and recovery tests, including refunds and RPC failures, have passed.
> The legacy `CHAIN_WRITER` integration is separate and should remain disabled.

The multiplayer server can optionally create one base-layer YES/NO market per live
match ("Will the crew win?") and resolve it using the server's game result. This is
a trusted server attestation, not independent verification. Configure its process:

```text
LIVE_MARKETS=1
SOLANA_RPC_URL=https://api.devnet.solana.com
SOLANA_KEYPAIR_PATH=/secure/path/match-authority.json
NEXT_PUBLIC_SOLSUS_PROGRAM_ID=<deployed-program-id>
```

Build the web app with the same `NEXT_PUBLIC_SOLSUS_PROGRAM_ID` and a
`NEXT_PUBLIC_SOLANA_RPC_URL` pointing at the same cluster. The authority pays to
create markets and submit outcomes; protect and fund its keypair. The server waits
for the on-chain 60-second betting cutoff before advancing a match. If the market
cannot be created or read, the match waits and retries. If it is not resolved before
the 24-hour refund deadline, participants can reclaim their stakes. A resolved
market with no winning-side stakes also refunds. Positions and SOL remain on the
Solana base layer; this flow does not delegate financial accounts to MagicBlock.

Keep the server clock synchronized. Room checkpoints are still subject to the
existing recovery and expiration policy; the on-chain refund deadline is the
fallback if a match cannot be recovered. Test server restarts, lost RPC responses,
stake accounting, duplicate claims, and transaction confirmation on a validator
before enabling the feature for users. Legacy market creation and betting are
disabled in the new program; existing legacy claims remain available.

The spectator lobby keeps recent match IDs in browser local storage so users can
return to claims after a match. This history is device-local and can be lost if
browser storage is cleared; it is not an on-chain position index. Preserve the
match ID and authority address for recovery until a durable index is provided.

## Migrating existing agent statistics

The old `AgentStats` layout has no owner field. After upgrading the **same** program
ID, each existing legacy agent account must be migrated before it can be updated
or re-registered. Only the current program upgrade authority can do this; it chooses
the new owner explicitly. The old account contains no ownership information, so
determine the intended owner from trusted operational records. A wrong choice cannot
be corrected by repeating the migration. The program preserves the colour, games
played and wins and funds the additional rent from the upgrade-authority wallet.
Already-migrated, wrong-program and malformed accounts are rejected.

For each colour, first inspect the dry-run output using the same RPC and program ID
as the deployment. The keypair must be the upgrade authority; an immutable program
or one whose authority is unavailable cannot run this migration.

```bash
npx tsx scripts/migrate-agent-stats.ts --rpc "$SOLANA_RPC_URL" \
  --program "$NEXT_PUBLIC_SOLSUS_PROGRAM_ID" --keypair "$UPGRADE_AUTHORITY_KEYPAIR_PATH" \
  --colour Red --owner "<verified-new-agent-owner-public-key>"
```

The command is read-only unless `--execute` is added. Review the output and pass
`--execute` only after the upgraded program is deployed. Repeat for each legacy
agent, then verify the owner and counters on-chain. This only migrates legacy
`AgentStats`; changing the program ID does not migrate accounts to a new program.
The migration has unit and encoding coverage but has not yet been tested on a
validator; test it on a local validator or devnet before relying on it.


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
