# Security policy

SolSus runs on Solana **devnet** only. No mainnet deployment exists, and nothing here should hold
real funds.

## Reporting a vulnerability

Please report privately through GitHub: **Security → Report a vulnerability**
(<https://github.com/MayurK-cmd/SOL-sus/security/advisories/new>). Do not open a public issue for:

- ways to take SOL or tokens from a market, ticket, prize pool or vault you do not own;
- bypassing an admin, resolver or owner check in the program or the server;
- learning the Imposter before betting closes, or changing a recorded result;
- leaked keys or secrets in the repository or a deployed site.

Include the affected commit or program id, what an attacker can do, and steps or a transaction to
reproduce. We aim to acknowledge reports within a few days.

## Scope

In scope: the Anchor program in `contracts/solsus-solana`, the Next.js app and its API routes,
the multiplayer relay in `server/`, and the CI/CD workflows. Third-party services (MagicBlock,
Solana RPCs, wallets, LLM providers) should be reported to their maintainers.
