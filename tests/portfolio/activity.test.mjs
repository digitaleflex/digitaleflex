import test from "node:test";
import assert from "node:assert/strict";
import {
  collectRepositoryActivity,
  calculateActivityScore,
  DEFAULT_ACTIVITY_WEIGHTS,
} from "../../.github/scripts/portfolio/activity.mjs";

const NOW = Date.parse("2026-12-10T12:00:00Z");
const recent = (days = 0) => new Date(NOW - days * 24 * 60 * 60 * 1000).toISOString();

function signal(events = [], available = true, reason = null) {
  return { available, events, reason };
}

function completeSignals(overrides = {}) {
  return {
    commits: signal([{ date: recent(1), actor: "alice" }, { date: recent(2), actor: "bob" }]),
    pullRequests: signal([{ date: recent(2), actor: "alice" }]),
    issues: signal([{ date: recent(3), actor: "bob" }]),
    releases: signal([{ date: recent(4), actor: "alice" }]),
    workflowRuns: signal([
      { date: recent(1), actor: "alice", conclusion: "success" },
      { date: recent(2), actor: "bob", conclusion: "failure" },
    ]),
    ...overrides,
  };
}

function response(body, status = 200, headers = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers(headers),
    json: async () => body,
  };
}

test("activity scoring is deterministic and returns score separately from confidence", () => {
  const first = calculateActivityScore(completeSignals(), { now: NOW, windowDays: 30 });
  const second = calculateActivityScore(completeSignals(), { now: NOW, windowDays: 30 });
  assert.deepEqual(first, second);
  assert.equal(typeof first.activityScore, "number");
  assert.equal(first.confidence, "HIGH");
  assert.equal(first.coverage.percent, 100);
});

test("bot-only and scheduled README updates do not count as meaningful human activity", () => {
  const botSignals = completeSignals({
    commits: signal([], true),
    pullRequests: signal([], true),
    issues: signal([], true),
    releases: signal([], true),
    workflowRuns: signal([], true),
  });
  botSignals.commits.filteredAutomation = [{ reason: "bot", actor: "github-actions[bot]", count: 3 }];
  const result = calculateActivityScore(botSignals, { now: NOW, windowDays: 30 });
  assert.equal(result.activityScore, 0);
  assert.equal(result.counts.humanEvents, 0);
  assert.equal(result.counts.automationFiltered, 3);
});

test("human-active repositories receive a higher score than low-activity repositories", () => {
  const active = completeSignals({
    commits: signal(Array.from({ length: 12 }, (_, i) => ({ date: recent(i % 8), actor: "human" }))),
    pullRequests: signal(Array.from({ length: 4 }, (_, i) => ({ date: recent(i), actor: "human" }))),
    issues: signal([{ date: recent(1), actor: "human" }]),
    releases: signal([{ date: recent(2), actor: "human" }, { date: recent(4), actor: "human" }]),
  });
  const low = completeSignals({
    commits: signal([{ date: recent(29), actor: "human" }]),
    pullRequests: signal([]),
    issues: signal([]),
    releases: signal([]),
    workflowRuns: signal([]),
  });
  const activeScore = calculateActivityScore(active, { now: NOW, windowDays: 30 });
  const lowScore = calculateActivityScore(low, { now: NOW, windowDays: 30 });
  assert.ok(activeScore.activityScore > lowScore.activityScore);
});

test("missing signals are unknown, excluded from score and reduce confidence", () => {
  const result = calculateActivityScore({
    commits: signal([{ date: recent(1), actor: "human" }]),
    pullRequests: signal([], false, "forbidden"),
    issues: signal([], false, "forbidden"),
    releases: signal([], false, "not_found"),
    workflowRuns: signal([], false, "forbidden"),
  }, { now: NOW, windowDays: 30 });

  assert.equal(result.components.issuesAndPullRequests.available, false);
  assert.equal(result.components.releases.score, null);
  assert.equal(result.components.ciHealth.score, null);
  assert.equal(result.confidence, "LOW");
  assert.ok(result.activityScore > 0 && result.activityScore <= 100);
});

test("repositories without CI runs are not assigned a zero CI score", () => {
  const result = calculateActivityScore(completeSignals({
    workflowRuns: signal([], true),
  }), { now: NOW, windowDays: 30 });
  assert.equal(result.components.ciHealth.available, false);
  assert.equal(result.components.ciHealth.reason, "no_workflow_runs_in_window");
  assert.equal(result.confidence, "HIGH");
});

test("activity windows and scoring weights are configurable", () => {
  const signals = completeSignals();
  const defaultScore = calculateActivityScore(signals, { now: NOW, windowDays: 30 });
  const shortWindow = calculateActivityScore(signals, {
    now: NOW,
    windowDays: 7,
    weights: { recency: 50, regularity: 10, meaningful: 20, issuesAndPullRequests: 10, releases: 5, ciHealth: 5 },
  });
  assert.notEqual(defaultScore.activityScore, shortWindow.activityScore);
  assert.equal(DEFAULT_ACTIVITY_WEIGHTS.recency, 25);
});

test("activity collection refuses individual private repository analysis", async () => {
  await assert.rejects(() => collectRepositoryActivity({
    token: "token",
    repository: { full_name: "owner/private", private: true },
  }), /restricted to public repositories/);
});

test("collects paginated public activity signals and filters bot actors", async () => {
  const requests = [];
  const fetchImpl = async (url) => {
    requests.push(url);
    const parsed = new URL(url);
    if (parsed.pathname.endsWith("/commits")) {
      return response([{
        author: { login: "alice", type: "User" },
        commit: { author: { date: recent(1) }, message: "Implement feature" },
      }, {
        author: { login: "github-actions[bot]", type: "Bot" },
        commit: { author: { date: recent(1) }, message: "Update README" },
      }]);
    }
    if (parsed.pathname.endsWith("/pulls")) return response([{ user: { login: "alice", type: "User" }, updated_at: recent(2) }]);
    if (parsed.pathname.endsWith("/issues")) return response([{ user: { login: "bob", type: "User" }, updated_at: recent(3) }]);
    if (parsed.pathname.endsWith("/releases")) return response([{ author: { login: "alice", type: "User" }, published_at: recent(4) }]);
    if (parsed.pathname.endsWith("/actions/runs")) {
      return response({ workflow_runs: [{ actor: { login: "alice", type: "User" }, created_at: recent(1), conclusion: "success" }] });
    }
    return response([], 404);
  };

  const result = await collectRepositoryActivity({
    token: "token",
    repository: { full_name: "owner/public", private: false },
    apiBase: "https://api.github.test",
    now: NOW,
    fetchImpl,
    sleep: async () => {},
  });

  assert.equal(result.signals.commits.events.length, 1);
  assert.equal(result.signals.commits.filteredAutomation[0].actor, "github-actions[bot]");
  assert.equal(result.signals.pullRequests.events.length, 1);
  assert.equal(result.signals.issues.events.length, 1);
  assert.equal(result.signals.releases.events.length, 1);
  assert.equal(result.signals.workflowRuns.events.length, 1);
  assert.equal(requests.length, 5);
});

test("permission gaps are represented as unavailable signals, not zero activity", async () => {
  const fetchImpl = async () => response({ message: "forbidden" }, 403);
  const result = await collectRepositoryActivity({
    token: "token",
    repository: { full_name: "owner/public", private: false },
    apiBase: "https://api.github.test",
    now: NOW,
    fetchImpl,
    retries: 0,
    sleep: async () => {},
  });
  assert.equal(result.signals.commits.available, false);
  assert.equal(result.signals.commits.reason, "forbidden");
  const score = calculateActivityScore(result.signals, { now: NOW, windowDays: 30 });
  assert.equal(score.activityScore, null);
  assert.equal(score.confidence, "LOW");
});

test("retries rate limits and paginates commit events", async () => {
  let commitCalls = 0;
  const fetchImpl = async (url) => {
    const parsed = new URL(url);
    if (parsed.pathname.endsWith("/commits")) {
      commitCalls += 1;
      if (commitCalls === 1) return response({}, 429, { "retry-after": "1" });
      if (commitCalls === 2) return response([{
        author: { login: "alice", type: "User" },
        commit: { author: { date: recent(1) }, message: "First page" },
      }], 200, {
        link: '<https://api.github.test/repos/owner/public/commits?page=2&per_page=100>; rel="next"',
      });
      return response([{
        author: { login: "bob", type: "User" },
        commit: { author: { date: recent(2) }, message: "Second page" },
      }]);
    }
    if (parsed.pathname.endsWith("/pulls")) return response([]);
    if (parsed.pathname.endsWith("/issues")) return response([]);
    if (parsed.pathname.endsWith("/releases")) return response([]);
    if (parsed.pathname.endsWith("/actions/runs")) return response({ workflow_runs: [] });
    return response([], 404);
  };

  const result = await collectRepositoryActivity({
    token: "token",
    repository: { full_name: "owner/public", private: false },
    apiBase: "https://api.github.test",
    now: NOW,
    fetchImpl,
    sleep: async () => {},
  });
  assert.equal(commitCalls, 3);
  assert.equal(result.signals.commits.events.length, 2);
});

test("workflow automation is excluded from human activity but retained for CI health", () => {
  const signals = completeSignals({
    commits: signal([]),
    pullRequests: signal([]),
    issues: signal([]),
    releases: signal([]),
    workflowRuns: {
      available: true,
      events: [
        { date: recent(1), actor: "github-actions[bot]", conclusion: "success", automationReason: "bot" },
        { date: recent(2), actor: "github-actions[bot]", conclusion: "failure", automationReason: "bot" },
      ],
      filteredAutomation: [{ reason: "bot", actor: "github-actions[bot]", count: 2 }],
    },
  });
  const result = calculateActivityScore(signals, { now: NOW, windowDays: 30 });
  assert.equal(result.counts.humanEvents, 0);
  assert.equal(result.components.ciHealth.score, 50);
  assert.equal(result.counts.automationFiltered, 2);
});

test("issue collection excludes pull requests returned by the issues endpoint", async () => {
  const fetchImpl = async (url) => {
    const parsed = new URL(url);
    if (parsed.pathname.endsWith("/commits")) return response([]);
    if (parsed.pathname.endsWith("/pulls")) return response([]);
    if (parsed.pathname.endsWith("/issues")) return response([
      { user: { login: "alice", type: "User" }, created_at: recent(1) },
      { user: { login: "bob", type: "User" }, created_at: recent(1), pull_request: { url: "https://api.github.test/pulls/1" } },
    ]);
    if (parsed.pathname.endsWith("/releases")) return response([]);
    if (parsed.pathname.endsWith("/actions/runs")) return response({ workflow_runs: [] });
    return response([], 404);
  };
  const result = await collectRepositoryActivity({
    token: "token",
    repository: { full_name: "owner/public", private: false },
    apiBase: "https://api.github.test",
    now: NOW,
    fetchImpl,
    sleep: async () => {},
  });
  assert.equal(result.signals.issues.events.length, 1);
});

test("rejects unknown activity weight names", () => {
  assert.throws(
    () => calculateActivityScore(completeSignals(), { now: NOW, weights: { unknown: 5 } }),
    /Unknown activity weight/
  );
});

test("honors GitHub rate-limit reset timestamps", async () => {
  let commitCalls = 0;
  const delays = [];
  const resetAt = Math.ceil(Date.now() / 1000) + 4;
  const fetchImpl = async (url) => {
    const parsed = new URL(url);
    if (parsed.pathname.endsWith("/commits")) {
      commitCalls += 1;
      if (commitCalls === 1) {
        return response({}, 403, {
          "x-ratelimit-remaining": "0",
          "x-ratelimit-reset": String(resetAt),
        });
      }
      return response([]);
    }
    if (parsed.pathname.endsWith("/pulls")) return response([]);
    if (parsed.pathname.endsWith("/issues")) return response([]);
    if (parsed.pathname.endsWith("/releases")) return response([]);
    if (parsed.pathname.endsWith("/actions/runs")) return response({ workflow_runs: [] });
    return response([], 404);
  };
  await collectRepositoryActivity({
    token: "token",
    repository: { full_name: "owner/public", private: false },
    apiBase: "https://api.github.test",
    now: NOW,
    fetchImpl,
    sleep: async (ms) => delays.push(ms),
  });
  assert.equal(commitCalls, 2);
  assert.ok(delays[0] >= 1000);
});
