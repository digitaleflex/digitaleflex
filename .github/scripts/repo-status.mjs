// Updates the public portfolio section of README.md.
// Private repository records are reduced to privacy-safe aggregates before publication.
import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { listRepositories } from "./portfolio/discovery.mjs";
import { createPublicPayload, assertNoPrivateLeak } from "./portfolio/privacy.mjs";

const API = process.env.GITHUB_API_URL || "https://api.github.com";
const TOKEN = process.env.GH_TOKEN;
const MAX = Number(process.env.MAX_REPOS || 20);
const README = process.env.README_PATH || "README.md";
const START = "<!-- REPO-STATUS:START -->";
const END = "<!-- REPO-STATUS:END -->";
const DAY = 24 * 3600 * 1000;

if (!TOKEN) throw new Error("GH_TOKEN is missing: add a REPO_STATUS_TOKEN secret (PAT with repository read access).");
if (!Number.isInteger(MAX) || MAX < 1) throw new Error("MAX_REPOS must be a positive integer.");

async function gh(path) {
  const res = await fetch(API + path, {
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${TOKEN}`,
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "profile-repo-status",
    },
  });
  if (!res.ok) throw new Error(`GitHub API ${res.status} on ${path.split("?")[0]}`);
  return res.json();
}

async function latestPublicRun(repository) {
  try {
    const data = await gh(
      `/repos/${repository.full_name}/actions/runs?per_page=1&branch=${encodeURIComponent(repository.default_branch || "")}`
    );
    return data.workflow_runs[0];
  } catch {
    return undefined;
  }
}

function ci(run) {
  if (!run) return "none";
  if (run.status !== "completed") return "running";
  if (["success", "neutral", "skipped"].includes(run.conclusion)) return "passing";
  if (run.conclusion === "cancelled") return "cancelled";
  return "failing";
}

function safePrivateCount(value, suppressed) {
  return suppressed ? "suppressed (<5)" : String(value);
}

function safePrivateActivity(value, suppressed) {
  return suppressed ? "suppressed (small cohort)" : String(value);
}

function isWithinDays(timestamp, days, now = Date.now()) {
  if (!timestamp) return false;
  const pushedAt = Date.parse(timestamp);
  const age = now - pushedAt;
  return Number.isFinite(pushedAt) && age >= 0 && age < days * DAY;
}

async function main() {
  const discovery = await listRepositories({
    token: TOKEN,
    apiBase: API,
    includeForks: true,
    includeArchived: false,
  });
  if (!discovery.complete) {
    throw new Error("Repository discovery is incomplete; refusing to publish README metrics.");
  }

  const { publicPortfolio, privateAggregate } = createPublicPayload(discovery.repositories);
  const repositories = [...publicPortfolio].sort(
    (a, b) => new Date(b.pushed_at || 0) - new Date(a.pushed_at || 0)
  );
  const shown = repositories.slice(0, MAX);
  const runs = await Promise.all(shown.map(latestPublicRun));

  const publicCount = repositories.length;
  const active24 = repositories.filter((repository) => isWithinDays(repository.pushed_at, 1)).length;
  const active7 = repositories.filter((repository) => isWithinDays(repository.pushed_at, 7)).length;
  const failing = runs.filter((run) => ci(run) === "failing").length;

  const body = [
    "| Public repos | Private repos | Public active 24h | Public active 7d | Private active 30d | Public CI failing |",
    "|:---:|:---:|:---:|:---:|:---:|:---:|",
    `| **${publicCount}** | ${safePrivateCount(privateAggregate.private_count, privateAggregate.private_count_suppressed)} | ${active24} | ${active7} | ${safePrivateActivity(privateAggregate.active_count, privateAggregate.active_count_suppressed)} | ${failing} |`,
  ].join("\n");

  const readme = await readFile(README, "utf8");
  const start = readme.indexOf(START);
  const end = readme.indexOf(END);
  if (start === -1 || end === -1 || end < start) {
    throw new Error(`Markers ${START} / ${END} not found in ${README}`);
  }

  const state = shown
    .map((repository, index) => [
      repository.id,
      repository.pushed_at,
      repository.open_issues_count,
      ci(runs[index]),
    ].join(":"))
    .join("|");
  const fingerprint = createHash("sha1")
    .update(JSON.stringify({ publicCount, privateAggregate, active24, active7, state }))
    .digest("hex")
    .slice(0, 12);

  const current = readme.slice(start + START.length, end);
  if (current.includes(`fingerprint:${fingerprint}`) && process.env.FORCE !== "1") {
    console.log("No change in public portfolio state — README untouched.");
    return;
  }

  const stamp = `<sub>⏱️ Auto-updated ${new Date().toISOString().replace("T", " ").slice(0, 16)} UTC · times in UTC</sub>`;
  const updated = readme.slice(0, start + START.length)
    + `\n<!-- fingerprint:${fingerprint} -->\n${body}\n${stamp}\n`
    + readme.slice(end);

  // Validate both the structured payload and the exact text that will be committed.
  assertNoPrivateLeak({
    publicPortfolio,
    privateAggregate,
    rendered: updated,
  });
  await writeFile(README, updated);
  console.log(`README updated: ${publicCount} public repositories; private details remain aggregated.`);
}

main().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
