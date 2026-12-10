import test from "node:test";
import assert from "node:assert/strict";
import {
  LIFECYCLE_STATES,
  DEFAULT_LIFECYCLE_THRESHOLDS,
  classifyProjectLifecycle,
  classifyPortfolio,
} from "../../.github/scripts/portfolio/lifecycle.mjs";

const repository = (overrides = {}) => ({
  private: false,
  archived: false,
  full_name: "owner/project",
  ...overrides,
});

function activity({
  score = 45,
  confidence = "HIGH",
  coverage = 100,
  windowDays = 30,
  recency = 70,
  commits = 5,
  issues = 0,
  pullRequests = 0,
  releases = 0,
  humanEvents = 5,
} = {}) {
  return {
    activityScore: score,
    confidence,
    coverage: { percent: coverage },
    windowDays,
    components: { recency: { available: true, score: recency } },
    counts: { commits, issues, pullRequests, releases, humanEvents },
  };
}

test("exposes all supported lifecycle states", () => {
  assert.deepEqual(LIFECYCLE_STATES, [
    "ACTIVE", "COOLING", "DORMANT", "MAINTENANCE", "ARCHIVED", "UNKNOWN",
  ]);
});

test("classifies archived repositories before evaluating activity", () => {
  const result = classifyProjectLifecycle(repository({ archived: true }), null);
  assert.equal(result.lifecycle, "ARCHIVED");
  assert.equal(result.reason, "repository_archived");
});

test("classifies ACTIVE at the exact active score threshold", () => {
  const result = classifyProjectLifecycle(repository(), activity({ score: 60 }));
  assert.equal(result.lifecycle, "ACTIVE");
});

test("classifies MAINTENANCE when code changes are low but upkeep continues", () => {
  const result = classifyProjectLifecycle(repository(), activity({
    score: 35,
    commits: 1,
    issues: 2,
    pullRequests: 1,
    releases: 1,
  }));
  assert.equal(result.lifecycle, "MAINTENANCE");
});

test("classifies COOLING when activity is moderate and there is no maintenance pattern", () => {
  const result = classifyProjectLifecycle(repository(), activity({
    score: 40,
    commits: 4,
    issues: 0,
    pullRequests: 0,
    releases: 0,
  }));
  assert.equal(result.lifecycle, "COOLING");
});

test("classifies DORMANT only with high confidence and a sufficiently long window", () => {
  const result = classifyProjectLifecycle(repository(), activity({
    score: 0,
    confidence: "HIGH",
    coverage: 100,
    windowDays: 90,
    recency: 0,
    commits: 0,
    issues: 0,
    pullRequests: 0,
    releases: 0,
    humanEvents: 0,
  }));
  assert.equal(result.lifecycle, "DORMANT");
});

test("does not infer DORMANT from missing commits alone", () => {
  const result = classifyProjectLifecycle(repository(), activity({
    score: 5,
    windowDays: 120,
    recency: 0,
    commits: 0,
    issues: 1,
    pullRequests: 0,
    releases: 0,
    humanEvents: 1,
  }));
  assert.equal(result.lifecycle, "MAINTENANCE");
});

test("returns UNKNOWN when data is missing or confidence is insufficient", () => {
  assert.equal(classifyProjectLifecycle(repository(), null).lifecycle, "UNKNOWN");
  assert.equal(classifyProjectLifecycle(repository(), activity({ confidence: "LOW" })).lifecycle, "UNKNOWN");
  assert.equal(classifyProjectLifecycle(repository(), activity({ coverage: 40 })).lifecycle, "UNKNOWN");
});

test("uses deterministic score and date boundaries", () => {
  const atDormantThreshold = classifyProjectLifecycle(repository(), activity({
    score: DEFAULT_LIFECYCLE_THRESHOLDS.dormantScore,
    windowDays: 120,
    recency: 0,
    commits: 0,
    humanEvents: 0,
  }));
  assert.equal(atDormantThreshold.lifecycle, "COOLING");

  const belowDormantThreshold = classifyProjectLifecycle(repository(), activity({
    score: DEFAULT_LIFECYCLE_THRESHOLDS.dormantScore - 1,
    windowDays: 90,
    recency: 0,
    commits: 0,
    humanEvents: 0,
  }));
  assert.equal(belowDormantThreshold.lifecycle, "DORMANT");
});

test("manual strategic priority is preserved but never changes lifecycle", () => {
  const active = activity({ score: 75 });
  const highPriority = classifyProjectLifecycle(repository(), active, {
    strategicPriority: "P0",
  });
  const lowPriority = classifyProjectLifecycle(repository(), active, {
    strategicPriority: "P3",
  });
  assert.equal(highPriority.lifecycle, lowPriority.lifecycle);
  assert.equal(highPriority.strategicPriority, "P0");
  assert.equal(lowPriority.strategicPriority, "P3");
});

test("allows configurable thresholds", () => {
  const result = classifyProjectLifecycle(repository(), activity({ score: 50 }), {
    thresholds: { activeScore: 50 },
  });
  assert.equal(result.lifecycle, "ACTIVE");
});

test("rejects individual lifecycle classification for private repositories", () => {
  assert.throws(
    () => classifyProjectLifecycle(repository({ private: true }), activity()),
    /restricted to public repositories/
  );
});

test("classifies every public repository and reports per-repository errors", () => {
  const results = classifyPortfolio([
    repository({ full_name: "owner/active" }),
    repository({ full_name: "owner/missing" }),
    { private: true, full_name: "owner/private" },
  ], {
    "owner/active": activity({ score: 80 }),
  });

  assert.equal(results.length, 3);
  assert.equal(results[0].lifecycle, "ACTIVE");
  assert.equal(results[0].classificationError, null);
  assert.equal(results[1].lifecycle, "UNKNOWN");
  assert.equal(results[1].reason, "activity_data_missing");
  assert.equal(results[2].lifecycle, "UNKNOWN");
  assert.equal(results[2].reason, "classification_error");
  assert.ok(results[2].classificationError);
});

test("rejects invalid threshold configurations", () => {
  assert.throws(
    () => classifyProjectLifecycle(repository(), activity(), {
      thresholds: { dormantScore: 70, activeScore: 60 },
    }),
    /dormantScore must be lower/
  );
});
