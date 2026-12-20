// Fallback for repositories where GitHub refuses dependency comparison.
// Review the PR merge tree against its base without installing or running packages.
import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { isSafeCargoRelocation } from "./cargo-relocation.mjs";

const { BASE_SHA, DENY_LICENSES } = process.env;
if (!/^[0-9a-f]{40}$/.test(BASE_SHA ?? "") || !DENY_LICENSES?.trim()) {
  throw new Error("Missing review base or license policy");
}
const git = (...args) => execFileSync("git", args, { encoding: "utf8" });
const paths = git("diff", "--name-only", "--no-renames", "-z", BASE_SHA, "HEAD").split("\0");
let unsupported = paths.filter(path =>
  path !== "package.json" && path !== "package-lock.json" &&
  /(?:^|\/)(?:Cargo\.(?:lock|toml)|package(?:-lock)?\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml)$/.test(path));
// Recognize this workspace relocation only when every dependency declaration
// and every locked package remains unchanged. The sole allowed addition is the
// existing serde_json package as a dev dependency for instruction-encoding tests.
const cargoMove = ["contracts/Cargo.toml", "contracts/Cargo.lock", "contracts/src/Cargo.toml", "contracts/solsus-solana/Cargo.toml", "contracts/solsus-solana/Cargo.lock", "contracts/solsus-solana/programs/solsus-solana/Cargo.toml"];
if (unsupported.length === cargoMove.length && cargoMove.every(p => unsupported.includes(p))) {
  const base = p => git("show", `${BASE_SHA}:${p}`).replaceAll("\r\n", "\n");
  const head = p => readFileSync(p, "utf8").replaceAll("\r\n", "\n");
  if (isSafeCargoRelocation({ oldWorkspace: base(cargoMove[0]), newWorkspace: head(cargoMove[3]),
      oldProgram: base(cargoMove[2]), newProgram: head(cargoMove[5]),
      oldLock: base(cargoMove[1]), newLock: head(cargoMove[4]) })) {
    console.log("Verified Cargo workspace relocation and existing serde_json test dependency.");
    unsupported = [];
  }
}
const infrastructure = git("diff", "-U0", BASE_SHA, "HEAD", "--", ".github", "Dockerfile");
if (unsupported.length || /^\+.*\buses\s*:|^\+\s*(FROM|ARG)\s+/im.test(infrastructure)) {
  throw new Error("This PR changes dependencies outside the root npm project. Enable GitHub dependency review to proceed.");
}

const before = JSON.parse(git("show", BASE_SHA + ":package-lock.json")).packages;
const after = JSON.parse(readFileSync("package-lock.json", "utf8")).packages;
const denied = new Set(DENY_LICENSES.split(",").map(s => s.trim()));
const changed = new Set();
const blocked = [];
for (const [path, pkg] of Object.entries(after)) {
  if (!path) continue;
  const old = before[path];
  if (old && ["name", "version", "integrity", "resolved", "license", "dev", "optional"]
    .every(key => old[key] === pkg[key])) continue;
  changed.add(path);
  if (!pkg.license) console.warn("No license recorded for", path);
  else if (pkg.license.split(/[\s()]+/).some(id => denied.has(id))) {
    blocked.push(path + " has a denied license: " + pkg.license);
  }
}

// npm audit exits 1 for findings as well as operational errors. Require a valid
// report before applying the PR policy to the changed package locations.
const result = spawnSync("npm audit --package-lock-only --json --audit-level=high", {
  encoding: "utf8", shell: true,
});
if (result.error || ![0, 1].includes(result.status)) throw result.error ?? new Error(result.stderr);
const report = JSON.parse(result.stdout);
if (report.error || report.auditReportVersion !== 2 || !report.vulnerabilities || !report.metadata?.vulnerabilities) {
  throw new Error("npm audit did not return a complete report");
}
for (const finding of Object.values(report.vulnerabilities)) {
  if (!["high", "critical"].includes(finding.severity)) continue;
  if (!finding.nodes?.length) throw new Error("Cannot attribute an npm audit finding");
  for (const path of finding.nodes) {
    if (changed.has(path)) blocked.push(path + " fails the " + finding.severity + " advisory policy");
  }
}
if (blocked.length) throw new Error(blocked.join("\n"));
console.log("Reviewed " + changed.size + " added or changed npm entries against the license and advisory policies.");
