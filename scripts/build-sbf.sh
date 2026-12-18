#!/usr/bin/env bash
# Build the on-chain program, plus MagicBlock's gpl_session (session keys) from the crate source
# cargo already fetched, for scripts/program-test.ts. Anchor 1.x needs Rust >= 1.89, so this pins
# Solana platform-tools v1.52 (cargo build-sbf downloads it into ~/.cache/solana on first use).
set -euo pipefail
cd "$(dirname "$0")/../contracts/solsus-solana"
TOOLS="${SBF_TOOLS_VERSION:-v1.52}"

cargo build-sbf --tools-version "$TOOLS" --manifest-path programs/solsus-solana/Cargo.toml

SESSION_SRC="$(cargo metadata --format-version 1 | node -e '
  const m = JSON.parse(require("fs").readFileSync(0, "utf8"));
  const p = m.packages.find((p) => p.name === "session-keys");
  if (!p) process.exit(1);
  console.log(require("path").dirname(p.manifest_path));
')"
OUT="target/gpl-session"
rm -rf "$OUT/src-copy" && mkdir -p "$OUT" && cp -R "$SESSION_SRC" "$OUT/src-copy"
# its own workspace, so cargo does not treat the copy as part of ours
grep -q '^\[workspace\]' "$OUT/src-copy/Cargo.toml" || printf '\n[workspace]\n' >> "$OUT/src-copy/Cargo.toml"
chmod -R u+w "$OUT/src-copy"
cargo build-sbf --tools-version "$TOOLS" --manifest-path "$OUT/src-copy/Cargo.toml" --sbf-out-dir "$OUT"
ls -l target/deploy/solsus_solana.so "$OUT/session_keys.so"
