import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
  parsePortfolioYaml,
  normalizePortfolioConfig,
  loadPortfolioConfig,
} from "../../.github/scripts/portfolio/config.mjs";

const validYaml = `version: 1
selection:
  mode: hybrid
  max_featured: 8
  manual:
    pinned:
      - owner/public-app
    excluded: []
    strategic_priorities:
      owner/public-app: P0
    descriptions:
      owner/public-app: Public description
visibility:
  mode: both
  public_repositories: individual
  private_repositories: aggregate_only
  private_min_group_size: 5
activity:
  window_days: 30
  dormant_after_days: 90
  weights:
    recency: 25
    regularity: 25
    meaningful: 20
    issues_and_pull_requests: 10
    releases: 10
    ci_health: 10
charts:
  enabled: true
  activity_window_days: 90
  snapshot_retention_days: 365
`;

test("parses and normalizes a complete YAML portfolio configuration", () => {
  const config = loadPortfolioConfig(validYaml, { knownPublicRepositories: ["owner/public-app"] });
  assert.equal(config.version, 1);
  assert.equal(config.selection.mode, "hybrid");
  assert.equal(config.selection.maxFeatured, 8);
  assert.deepEqual(config.selection.manual.pinned, ["owner/public-app"]);
  assert.equal(config.visibility.mode, "both");
  assert.equal(config.visibility.privateRepositories, "aggregate_only");
  assert.equal(config.activity.weights.issuesAndPullRequests, 10);
  assert.equal(config.charts.snapshotRetentionDays, 365);
  assert.deepEqual(config.warnings, []);
});

test("applies documented defaults when configuration is missing or optional sections are omitted", () => {
  const missing = loadPortfolioConfig(null);
  assert.equal(missing.selection.maxFeatured, 6);
  assert.equal(missing.visibility.privateMinGroupSize, 5);
  assert.equal(missing.activity.windowDays, 30);
  assert.equal(missing.charts.enabled, true);

  const partial = loadPortfolioConfig("version: 1\nselection:\n  mode: hybrid");
  assert.equal(partial.selection.maxFeatured, 6);
  assert.deepEqual(partial.selection.manual.pinned, []);
});

test("detects duplicate YAML mapping keys with a path-specific error", () => {
  assert.throws(
    () => parsePortfolioYaml("selection:\n  mode: hybrid\n  mode: other"),
    /selection\.mode: duplicate mapping key/
  );
});

test("detects malformed YAML and indentation errors with line information", () => {
  assert.throws(() => parsePortfolioYaml("selection\n  mode: hybrid"), /line 1.*expected key: value/);
  assert.throws(() => parsePortfolioYaml("selection:\n   mode: hybrid"), /indentation must use multiples of two/);
});

test("rejects duplicate manual entries and unsupported configuration keys", () => {
  assert.throws(() => loadPortfolioConfig(`selection:
  manual:
    pinned:
      - owner/app
      - owner/app
`), /selection\.manual\.pinned\[1\]: duplicate entry/);
  assert.throws(() => loadPortfolioConfig("token: secret-value"), /token: unsupported configuration key/);
});

test("detects conflicting pin and exclusion entries while preserving exclusion precedence", () => {
  const config = loadPortfolioConfig(`selection:
  manual:
    pinned:
      - owner/app
    excluded:
      - owner/app
`);
  assert.equal(config.warnings.length, 1);
  assert.equal(config.warnings[0].code, "manual_pin_excluded");
});

test("warns about unknown repository references without echoing their values", () => {
  const config = loadPortfolioConfig(`selection:
  manual:
    pinned:
      - owner/not-public
`, { knownPublicRepositories: ["owner/known"] });
  assert.equal(config.warnings[0].code, "unknown_repository_reference");
  assert.equal(config.warnings[0].path, "selection.manual.pinned[0]");
  assert.equal(config.warnings[0].message.includes("owner/not-public"), false);
});

test("rejects unsupported visibility and unsafe private group sizes", () => {
  assert.throws(() => loadPortfolioConfig("visibility:\n  private_repositories: individual"), /visibility\.private_repositories/);
  assert.throws(() => loadPortfolioConfig("visibility:\n  private_min_group_size: 2"), /private_min_group_size/);
});

test("rejects invalid weights and invalid activity windows", () => {
  assert.throws(() => loadPortfolioConfig("activity:\n  weights:\n    recency: -1"), /activity\.weights\.recency/);
  assert.throws(() => loadPortfolioConfig("activity:\n  weights:\n    recency: 0\n    regularity: 0\n    meaningful: 0\n    issues_and_pull_requests: 0\n    releases: 0\n    ci_health: 0"), /at least one weight/);
  assert.throws(() => loadPortfolioConfig("activity:\n  window_days: 0"), /activity\.window_days/);
});

test("rejects unsupported YAML features instead of silently misparsing them", () => {
  assert.throws(() => parsePortfolioYaml("selection: &defaults {}"), /anchors, aliases, tags and block scalars are not supported/);
  assert.throws(() => parsePortfolioYaml("selection:\n  pinned: [one, two]"), /only empty inline arrays and maps are supported/);
});

test("unknown priority and description references do not appear in warnings", () => {
  const config = loadPortfolioConfig(`selection:
  manual:
    strategic_priorities:
      owner/private-like-name: P1
    descriptions:
      owner/another-private-like-name: Curated description
`, { knownPublicRepositories: ["owner/known"] });
  const serialized = JSON.stringify(config.warnings);
  assert.equal(serialized.includes("private-like-name"), false);
  assert.equal(config.warnings.length, 2);
});

test("repository example projects.yml parses and validates", async () => {
  const source = await readFile(new URL("../../config/projects.yml", import.meta.url), "utf8");
  const config = loadPortfolioConfig(source);
  assert.equal(config.selection.mode, "hybrid");
  assert.equal(config.visibility.privateRepositories, "aggregate_only");
  assert.equal(config.visibility.privateMinGroupSize, 5);
  assert.equal(config.activity.weights.recency, 25);
});

test("loads optional public project categories and rejects duplicates", () => {
  const config = loadPortfolioConfig("categories:\n  - cloud\n  - ai");
  assert.deepEqual(config.categories, ["cloud", "ai"]);
  assert.throws(
    () => loadPortfolioConfig("categories:\n  - cloud\n  - cloud"),
    /categories\[1\]: duplicate entry/
  );
});
