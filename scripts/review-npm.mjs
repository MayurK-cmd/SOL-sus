// Fallback for repositories where GitHub refuses dependency comparison.
// Review the PR merge tree against its base without installing or running packages.
import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";

const { BASE_SHA, DENY_LICENSES } = process.env;
if (!/^[0-9a-f]{40}$/.test(BASE_SHA ?? "") || !DENY_LICENSES?.trim()) {
  throw new Error("Missing review base or license policy");
}
const git = (...args) => execFileSync("git", args, { encoding: "utf8" });
const paths = git("diff", "--name-only", "--no-renames", "-z", BASE_SHA, "HEAD").split("\0");
const unsupported = paths.filter(path =>
  path !== "package.json" && path !== "package-lock.json" &&
  /(?:^|\/)(?:Cargo\.(?:lock|toml)|package(?:-lock)?\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml)$/.test(path));
const infrastructure = git("diff", "-U0", BASE_SHA, "HEAD", "--", ".github", "Dockerfile");
if (unsupported.length || /^\+\s*(FROM|ARG)\s+/im.test(infrastructure)) {
  throw new Error("This PR changes dependencies outside the root npm project. Enable GitHub dependency review to proceed.");
}
await reviewActions(infrastructure);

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

// GitHub Actions added or re-pinned by the PR. Each reference must be a full commit SHA that a
// release tag of the action's repository points to (and that matches the "# vX" comment, when
// there is one), and that version must not be affected by a high or critical advisory in GitHub's
// advisory database. Local actions (./...) are part of the PR itself and reviewed with it.
async function reviewActions(diff) {
  const refs = new Map();
  for (const line of diff.split("\n")) {
    if (!line.startsWith("+") || line.startsWith("+++")) continue;
    const m = line.match(/\buses\s*:\s*["']?([^\s"'#]+)["']?\s*(?:#\s*(\S+))?/);
    if (!m || m[1].startsWith("./")) continue;
    refs.set(m[1], m[2] ?? null);
  }
  const problems = [];
  for (const [ref, comment] of refs) {
    const m = ref.match(/^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)(?:\/[^@]+)?@([0-9a-f]{40})$/);
    if (!m) {
      problems.push(`${ref}: pin actions to a full commit SHA (docker:// and tag or branch references are not reviewed)`);
      continue;
    }
    const [, owner, repo, sha] = m;
    const tags = git("ls-remote", "--tags", `https://github.com/${owner}/${repo}.git`)
      .split("\n").filter(Boolean).map(l => l.split("\t"))
      .filter(([commit]) => commit === sha)
      .map(([, name]) => name.replace(/^refs\/tags\//, "").replace(/\^\{\}$/, ""));
    if (!tags.length) {
      problems.push(`${ref}: ${sha} is not a release tag of ${owner}/${repo}`);
      continue;
    }
    if (comment && !tags.includes(comment)) {
      problems.push(`${ref}: the comment says ${comment} but the SHA is tagged ${tags.join(", ")}`);
      continue;
    }
    const version = (comment ?? tags.find(t => /^v?\d/.test(t)) ?? tags[0]).replace(/^v/, "");
    const url = `https://api.github.com/advisories?ecosystem=actions&per_page=100&affects=${encodeURIComponent(`${owner}/${repo}@${version}`)}`;
    const headers = { accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28" };
    if (process.env.GH_TOKEN) headers.authorization = `Bearer ${process.env.GH_TOKEN}`;
    const res = await fetch(url, { headers });
    if (!res.ok) throw new Error(`advisory lookup for ${owner}/${repo}@${version} failed: HTTP ${res.status}`);
    const advisories = await res.json();
    if (!Array.isArray(advisories)) throw new Error(`advisory lookup for ${owner}/${repo}@${version} returned no list`);
    for (const a of advisories) {
      if (["high", "critical"].includes(a.severity)) problems.push(`${ref} (${version}): ${a.ghsa_id} ${a.severity}`);
    }
    console.log(`Reviewed action ${owner}/${repo}@${version} (${sha.slice(0, 12)}): release tag, ${advisories.length} advisories, none high or critical.`);
  }
  if (problems.length) throw new Error("Action references failed review:\n" + problems.join("\n"));
}
