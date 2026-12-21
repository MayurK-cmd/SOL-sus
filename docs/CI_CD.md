# CI/CD

Everything runs on GitHub Actions. Third-party actions are pinned to commit SHAs (Dependabot keeps
them current) and every workflow starts from a read-only token.

## Workflows

| Workflow | Runs on | What it does | Blocks merge |
| --- | --- | --- | --- |
| `ci.yml` | PRs, `master`, merge queue | Web checks run `npm ci`, generate the map and LLM mode, then run `tsc`, simulation tests and `next build`. Program checks run `clippy -D warnings`, `cargo test`, `cargo build-sbf` (Agave 4.4.1) and an SBPF v3 check, then publish a `.so` artifact with SHA-256. | yes (`CI passed`) |
| `codeql.yml` | PRs, `master`, weekly | CodeQL `security-extended` for TypeScript and for the workflows | recommended |
| `dependency-review.yml` | PRs | fails on a new dependency with a high-severity advisory or an incompatible licence | recommended |
| `audit.yml` | weekly, lockfile changes | `npm audit` (fails on critical) and `cargo audit` of the program | no (scheduled) |
| `container.yml` | `master`, `v*` tags, Docker-related PRs | builds the web image; pushes `ghcr.io/<owner>/sol-sus` (`latest`, `sha-…`, semver) with SBOM and provenance | — |
| `release-program.yml` | `program-v*` tags | builds the program and publishes a GitHub release with the `.so` and its SHA-256 | — |
| `deploy-program.yml` | manual | reviewed upgrade of the devnet program (see below) | — |
| `deploy-azure.yml` | after green CI on `master`, manual | builds the image in Azure Container Registry and rolls it out to the web and relay Container Apps (see below) | — |

Dependabot (`.github/dependabot.yml`) opens grouped weekly PRs for npm, cargo and actions. Anchor,
`ephemeral-rollups-sdk` and `session-keys` are excluded on purpose: they define the program's ABI
and are bumped by hand together with the encoding tests.

## Dependency review

The workflow uses GitHub's dependency comparison when available. If that API returns HTTP 403,
the job reports a warning and compares the root npm lockfile to the PR base. It checks changed
entries against the same licence denylist and blocks high or critical findings from `npm audit`.
Missing licence metadata produces a warning. An unavailable audit report fails the job.

This fallback covers the root npm project only. Changes to Cargo manifests, other package
lockfiles, action references or Docker base images require GitHub dependency review. If the API
stays unavailable, check the repository's Dependency graph setting and workflow access.

## Why the SBPF v3 check

Devnet only accepts new deployments of SBPF v3 programs (`e_machine` 247, `e_flags` 3). Older
`cargo-build-sbf` releases (Agave 2.x) emit v0 by default: the binary builds, passes LiteSVM tests
and then fails at deploy with `Detected sbpf_version required by the executable which are not
enabled`. CI builds with the same toolchain as `scripts/build_and_deploy.sh` (Agave 4.4.1) and fails
if the header is anything else.

## One-time setup (repository owner)

1. **Branch protection** for `master` (Settings → Branches): require a pull request, require the
   status checks `CI passed`, `Analyze (javascript-typescript)` and `Review new dependencies`, and
   require branches to be up to date.
2. **Code security** (Settings → Code security): enable the Dependency graph (dependency review
   needs it), Dependabot alerts and Dependabot security updates.
3. **Workflow permissions** (Settings → Actions → General): "Read repository contents" as the
   default, and require approval for workflows from first-time contributors.
4. **Devnet deploys**: create the environment `devnet` (Settings → Environments) with required
   reviewers and the deployment branch restricted to `master`. Add:
   - secret `DEVNET_UPGRADE_AUTHORITY_KEYPAIR`: JSON keypair of the program's upgrade authority
     (it also pays, so keep it funded with devnet SOL);
   - variable `SOLSUS_PROGRAM_ID`: the deployed program id.
5. **Container image**: optional repository variables `NEXT_PUBLIC_SOLANA_RPC_URL`,
   `NEXT_PUBLIC_SOLSUS_PROGRAM_ID` and `NEXT_PUBLIC_MP_URL` are baked into the browser bundle.
   After the first push, set the `sol-sus` package's visibility under the owner's Packages.

## Deploying the program to devnet

Actions → **Deploy program (devnet)** → Run workflow. Leave **dry-run** on first: it builds, checks
the SBPF version, that `declare_id!` equals `SOLSUS_PROGRAM_ID`, that the secret is the on-chain
upgrade authority and that it can pay for the upload buffer. Run again with dry-run off to upgrade;
the `devnet` environment's reviewers approve the job before it starts. If the upload fails, the job
closes its buffers so the rent comes back.

The default RPC is MagicBlock's devnet endpoint (`https://rpc.magicblock.app/devnet`): the public
`api.devnet.solana.com` rate-limits the few hundred write transactions a deploy sends.

## Running the containers

```bash
docker run -p 3000:3000 --env-file .env.local ghcr.io/<owner>/sol-sus                      # web app
docker run -p 3001:3001 -e PORT=3001 -v solsus-games:/app/.mp-state ghcr.io/<owner>/sol-sus node server/mp-server.mjs  # Online and Spectate
```

Server-only settings (`CHAIN_WRITER`, `SOLANA_KEYPAIR`, LLM keys, …) are read at run time; mount a
keypair file or pass `SOLANA_KEYPAIR` as a secret, never bake it into an image (`.dockerignore`
excludes keypair files).

## Hosting on Azure

The app runs on Azure Container Apps as two apps from one image: `solsus-web` (Next.js, port 3000)
and `solsus-relay` (`node server/mp-server.mjs`, port 3001, WebSockets). The relay keeps rooms in
memory, so it runs exactly one replica. The browser bundle has the relay's `wss://` address baked in
at build time, which is why images are built per environment rather than pulled from GHCR.

`deploy-azure.yml` signs in with GitHub OIDC (`azure/login`), so no Azure secret is stored in
GitHub. The Entra app it signs in as trusts only `repo:<owner>/SOL-sus:environment:azure` and has
Contributor on the app's resource group only. The workflow is skipped until `AZURE_CLIENT_ID` is set.

One-time setup (Azure CLI, logged in):

```bash
GITHUB_REPO=<owner>/SOL-sus ./scripts/azure-provision.sh
```

The script creates the resource group, a Basic registry, the Container Apps environment, both apps
and the OIDC identity, then prints the `gh variable set` commands for `AZURE_CLIENT_ID`,
`AZURE_TENANT_ID`, `AZURE_SUBSCRIPTION_ID`, `AZURE_RESOURCE_GROUP` and `AZURE_ACR_NAME`. Create an
`azure` environment in the repository (add required reviewers there to gate production deploys).
Optional variables: `SOLANA_RPC_URL`, `SOLSUS_PROGRAM_ID`, `AZURE_WEB_APP`, `AZURE_RELAY_APP`.

Server-side settings such as `CHAIN_WRITER`, `LIVE_MARKETS`, a Solana keypair or LLM keys are not
set by the workflow, so the hosted app runs without on-chain writes until you add them. Store a
keypair as a Container App secret mounted as a volume (`az containerapp secret set`, then a
`secretRef` volume in the app's YAML) and point `SOLANA_KEYPAIR_PATH` at the mounted file; set LLM
keys with `az containerapp secret set` and `--set-env-vars NAME=secretref:<secret>`.
