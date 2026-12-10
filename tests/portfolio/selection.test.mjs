import test from "node:test";
import assert from "node:assert/strict";
import { selectFeaturedProjects } from "../../.github/scripts/portfolio/selection.mjs";

const repo = (name, overrides = {}) => ({ private: false, full_name: `owner/${name}`, ...overrides });
const activity = (activityScore, confidence = "HIGH") => ({ activityScore, confidence });

test("manual exclusion takes precedence over manual pin", () => {
  const result = selectFeaturedProjects({
    repositories: [repo("excluded"), repo("automatic")],
    activities: { "owner/excluded": activity(99), "owner/automatic": activity(90) },
    config: { maxFeatured: 2, manual: { pinned: ["owner/excluded"], excluded: ["owner/excluded"] } },
  });
  assert.equal(result.decisions.find((item) => item.repository === "owner/excluded").reason, "manual_exclusion");
  assert.deepEqual(result.selectedProjects.map((item) => item.repository), ["owner/automatic"]);
});

test("manual pins remain selected despite low activity and occupy capacity first", () => {
  const result = selectFeaturedProjects({
    repositories: [repo("pinned"), repo("auto-a"), repo("auto-b")],
    activities: {
      "owner/pinned": activity(2),
      "owner/auto-a": activity(90),
      "owner/auto-b": activity(80),
    },
    config: { maxFeatured: 2, manual: { pinned: ["owner/pinned"] } },
  });
  assert.deepEqual(result.selectedProjects.map((item) => item.repository), ["owner/pinned", "owner/auto-a"]);
  assert.equal(result.selectedProjects[0].source, "manual");
});

test("automatic ranking is deterministic and uses activity before lifecycle", () => {
  const result = selectFeaturedProjects({
    repositories: [repo("cooling"), repo("active"), repo("lower-score")],
    activities: {
      "owner/cooling": activity(80),
      "owner/active": activity(80),
      "owner/lower-score": activity(79),
    },
    lifecycles: {
      "owner/cooling": { lifecycle: "COOLING" },
      "owner/active": { lifecycle: "ACTIVE" },
    },
    config: { maxFeatured: 2 },
  });
  assert.deepEqual(result.selectedProjects.map((item) => item.repository), ["owner/active", "owner/cooling"]);
});

test("strategic priority remains separate and does not override Activity Score", () => {
  const result = selectFeaturedProjects({
    repositories: [repo("priority"), repo("activity")],
    activities: { "owner/priority": activity(50), "owner/activity": activity(90) },
    config: {
      maxFeatured: 2,
      manual: { strategicPriorities: { "owner/priority": "P0", "owner/activity": "P3" } },
    },
  });
  assert.equal(result.selectedProjects[0].repository, "owner/activity");
  assert.equal(result.selectedProjects[0].activityScore, 90);
  assert.equal(result.selectedProjects[0].strategicPriority, "P3");
});

test("private repositories are excluded without exposing their identifiers or exact count", () => {
  const result = selectFeaturedProjects({
    repositories: [repo("public"), { private: true, full_name: "owner/private-secret" }],
    activities: { "owner/public": activity(80) },
  });
  assert.equal(result.summary.privateRepositoriesExcluded, true);
  assert.equal(JSON.stringify(result).includes("private-secret"), false);
  assert.equal(result.selectedProjects.length, 1);
});

test("unknown manual references are counted without echoing their names", () => {
  const result = selectFeaturedProjects({
    repositories: [repo("known")],
    activities: { "owner/known": activity(90) },
    config: { manual: { pinned: ["owner/missing-a"], excluded: ["owner/missing-b"] } },
  });
  assert.equal(result.summary.unknownManualReferenceCount, 2);
  assert.equal(JSON.stringify(result).includes("missing-"), false);
});

test("missing config defaults to hybrid selection and six slots", () => {
  const result = selectFeaturedProjects({
    repositories: [repo("one")],
    activities: { "owner/one": activity(80) },
  });
  assert.equal(result.mode, "hybrid");
  assert.equal(result.maxFeatured, 6);
  assert.equal(result.selectedProjects.length, 1);
});

test("manual pins are never displaced when they exceed maxFeatured", () => {
  const result = selectFeaturedProjects({
    repositories: [repo("one"), repo("two"), repo("three"), repo("auto")],
    activities: {
      "owner/one": activity(10), "owner/two": activity(20),
      "owner/three": activity(30), "owner/auto": activity(100),
    },
    config: { maxFeatured: 2, manual: { pinned: ["owner/one", "owner/two", "owner/three"] } },
  });
  assert.equal(result.selectedProjects.length, 3);
  assert.equal(result.summary.capacityExceeded, true);
  assert.equal(result.summary.manualPinOverflow, 1);
  assert.equal(result.summary.automaticSelectedCount, 0);
});

test("automatic selection excludes missing and low-confidence activity", () => {
  const result = selectFeaturedProjects({
    repositories: [repo("missing"), repo("low-confidence"), repo("eligible")],
    activities: {
      "owner/low-confidence": activity(99, "LOW"),
      "owner/eligible": activity(40, "MEDIUM"),
    },
    config: { maxFeatured: 3 },
  });
  assert.deepEqual(result.selectedProjects.map((item) => item.repository), ["owner/eligible"]);
});

test("rejects invalid config and duplicate public repository identities", () => {
  assert.throws(() => selectFeaturedProjects({ repositories: [], config: { maxFeatured: -1 } }), /maxFeatured/);
  assert.throws(() => selectFeaturedProjects({ repositories: [repo("same"), repo("same")] }), /Duplicate public repository/);
});
