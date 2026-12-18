## What and why

<!-- What does this change, and what problem does it solve? Link the issue: "Closes #123". -->

## Depends on

<!-- PRs that must merge first, or "none". -->

## How it was tested

<!-- Commands you ran and what they showed. Tick what applies. -->

- [ ] `npm run typecheck`
- [ ] `npm test`
- [ ] `npm run build`
- [ ] Program: `cargo clippy -- -D warnings` and `cargo test` in `contracts/solsus-solana`
- [ ] Program: `cargo build-sbf` (Agave 4.x, SBPF v3)
- [ ] On devnet (say what you ran)
- [ ] Tried it in the browser (say which pages)

## On-chain impact

<!-- Delete if the program is untouched. -->

- [ ] Changes account layouts (needs a fresh deploy or a migration)
- [ ] Changes instruction data or accounts (clients and encoding tests updated)
- [ ] Changes who can call what (admin / resolver / user checks)

## Checklist

- [ ] No secrets, keypairs or `.env` files in the diff
- [ ] Docs and `.env.example` updated for new settings
