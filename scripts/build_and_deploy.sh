#!/usr/bin/env bash
set -e

export PATH="$HOME/.local/share/solana/install/active_release/bin:$HOME/.cargo/bin:$PATH"
source "$HOME/.cargo/env" 2>/dev/null || true

SOLANA=solana
KEYGEN=solana-keygen

echo "=== Solana CLI ===" && $SOLANA --version
echo "=== Anchor CLI ===" && anchor --version
echo "=== Keypair ===" && $SOLANA address
echo "=== Balance ===" && $SOLANA balance

cd "$(dirname "$0")/../contracts/solsus-solana"

echo ""
echo "=== Building with cargo build-sbf (uses installed platform-tools) ==="
# Skip anchor build (needs v1.57 download) — cargo build-sbf uses whatever
# version Solana CLI shipped (v1.58 on agave 4.4.1).
cargo build-sbf --manifest-path programs/solsus-solana/Cargo.toml 2>&1
echo "BUILD EXIT: $?"

echo ""
echo "=== .so artifact ==="
ls -lh target/deploy/solsus_solana.so 2>/dev/null || { echo "No .so found in target/deploy/"; ls target/sbf-solana-solana/release/*.so 2>/dev/null | head -3; }

echo ""
echo "=== Deploying ==="
PROGRAM_KEYPAIR=target/deploy/solsus_solana-keypair.json
SO_PATH=$(find target -name "solsus_solana.so" 2>/dev/null | head -1)
echo "Using .so: $SO_PATH"

$SOLANA program deploy \
  --program-id "$PROGRAM_KEYPAIR" \
  --url https://rpc.magicblock.app/devnet \
  "$SO_PATH"
echo "DEPLOY EXIT: $?"
