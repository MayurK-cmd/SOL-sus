# Contributing

## Setup

- Node 24 (`.nvmrc`), then `npm ci`.
- For the program: Rust stable and the Agave CLI 4.x
  (`sh -c "$(curl -sSfL https://release.anza.xyz/v4.4.1/install)"`). Agave 4.x builds SBPF v3,
  the only version devnet accepts for new deployments.
- `cp .env.example .env.local` and fill in what you need (see `docs/DEPLOYMENT.md`).

## Before opening a PR

```bash
npm run sync          # assets and public/data/map.json (the tests read it)
npm run typecheck
npm test
npm run build
cd contracts/solsus-solana
cargo clippy -- -D warnings
cargo test
cargo build-sbf --manifest-path programs/solsus-solana/Cargo.toml
```

CI runs the same steps on every pull request; the **CI passed** check has to be green to merge.

## Pull requests

- One topic per PR. If it builds on another open PR, say so in the title ("— depends on #12") and
  in the description.
- Describe how you tested it. For on-chain changes, say whether account layouts or instruction
  data change: layout changes need a fresh deploy.
- Never commit keypairs, `.env*` files or API keys. Program keypairs in
  `contracts/solsus-solana/target/deploy/` are ignored for that reason.

## Program changes

- Keep the client encoders in `src/chain/` in step with the program; instruction and account
  encodings are what break silently.
- Instructions that move funds or change a game need an explicit owner, admin or resolver check
  (`GameState.resolver` for game actions).
