#!/usr/bin/env bash
# Build the on-chain program, plus MagicBlock's gpl_session (session keys) from the crate source
# cargo already fetched, for scripts/program-test.ts.
#
# Needs the Agave CLI 4.x (`sh -c "$(curl -sSfL https://release.anza.xyz/v4.4.1/install)"`): its
# cargo-build-sbf emits SBPF v3, the only version devnet accepts for new deployments. Agave 2.x
# emits v0 by default, which builds and passes LiteSVM but is rejected at deploy with
# "Detected sbpf_version required by the executable which are not enabled".
set -euo pipefail
cd "$(dirname "$0")/../contracts/solsus-solana"

major="$(cargo build-sbf --version | grep -oE '[0-9]+\.[0-9]+\.[0-9]+' | head -1 | cut -d. -f1)"
if [ "${major:-0}" -lt 4 ]; then
  echo "cargo-build-sbf $(cargo build-sbf --version | head -1) is too old: install Agave 4.x (see the top of this script)" >&2
  exit 1
fi

cargo build-sbf --manifest-path programs/solsus-solana/Cargo.toml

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
cargo build-sbf --manifest-path "$OUT/src-copy/Cargo.toml" --sbf-out-dir "$OUT"

# Refuse anything but SBPF v3 (ELF e_machine 247 = EM_BPF, e_flags 3) for the program we deploy.
read -r machine flags < <(node -e '
  const d = require("fs").readFileSync(process.argv[1]);
  console.log(d.readUInt16LE(18), d.readUInt32LE(48));
' target/deploy/solsus_solana.so)
if [ "$machine" != 247 ] || [ "$flags" != 3 ]; then
  echo "target/deploy/solsus_solana.so is not SBPF v3 (e_machine $machine, e_flags $flags)" >&2
  exit 1
fi
ls -l target/deploy/solsus_solana.so "$OUT/session_keys.so"
echo "sha256 $(shasum -a 256 target/deploy/solsus_solana.so | cut -d' ' -f1)  (SBPF v3)"
