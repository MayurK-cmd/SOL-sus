# Deployment

The project is two parts: the **Anchor program** in `contracts/solsus-solana` (Rust) and
the **Next.js app** at the repo root (game, betting UI, multiplayer, trading UI, on-chain writer).

## 1. Program (Solana devnet)
```bash
cd contracts/solsus-solana
anchor build && anchor deploy --provider.cluster devnet
```
Put the printed program id in `declare_id!` (`lib.rs`) and in `.env.local` as `NEXT_PUBLIC_SOLSUS_PROGRAM_ID`.

Then name the admin key, once per deployment. Only the admin can register agents, create games,
agent tokens, prize pools and the server's markets (indices below 128); users create their own
markets at 128 and above. Sign with the upgrade authority (the deploy wallet) and pass the server
writer's public key, i.e. the key in `SOLANA_KEYPAIR_PATH`:

```bash
npx tsx scripts/init-config.ts <SERVER_WRITER_PUBKEY>
```

Until this runs, every admin-only instruction fails with `NotAdmin`. Running it again with a different
key, signed by the current admin, hands the role over (`set_admin`).

## 2. Web app
```bash
cp .env.example .env.local     # fill in what you need
npm install
npm run build && npm start     # or npm run dev
npm run mp-server              # second process, only for /online (multiplayer + voice relay)
```
Run it on a long-lived Node host (the relay and the on-chain writer keep state in memory).

| Feature | Env |
| --- | --- |
| LLM agents | `LLM_PROVIDER`, `LLM_MODEL`, `OPENAI_API_KEY` / `ANTHROPIC_API_KEY` |
| Multiplayer | `NEXT_PUBLIC_MP_URL` (browser -> relay, default `ws://<host>:3001`) |
| Record matches on Solana | `CHAIN_WRITER=1`, `SOLANA_KEYPAIR_PATH` = the Config admin (spends SOL; devnet only) |
| MagicBlock rollup | `MAGICBLOCK_VALIDATOR` (default devnet-as), optional `MAGICBLOCK_ER_URL`; `MAGICBLOCK_ROUTER_URL` and `NEXT_PUBLIC_MAGICBLOCK_ROUTER_URL` = the Magic Router |
| Server-run matches | `MATCH_INTERMISSION_MS`, `MATCH_ALWAYS_ON` (see `.env.example`) |
| Solana token page `/trade` | `NEXT_PUBLIC_SOLSUS_PROGRAM_ID`, `SOLANA_RPC_URL` (optional `TRADING_API_KEY`) |

See `README.md` for details and what is verified.
