import test from "node:test";
import assert from "node:assert/strict";
import {
  buildPublicPortfolio,
  buildPrivateAggregate,
  createPublicPayload,
  assertPrivateRecordsMinimized,
  assertNoPrivateLeak,
} from "../../.github/scripts/portfolio/privacy.mjs";

test("publishes public repositories only and enforces a strict public field allowlist", () => {
  const publicRepository = {
    private: false,
    id: "1",
    full_name: "owner/public-project",
    description: "Public description",
    topics: ["cloud", "security"],
    unexpected_secret: "SHOULD_NOT_BE_COPIED",
  };
  const privateRepository = {
    private: true,
    pushed_at: "2026-12-10T00:00:00Z",
    full_name: "owner/private-project",
  };

  const result = buildPublicPortfolio([publicRepository, privateRepository]);
  assert.equal(result.length, 1);
  assert.equal(result[0].full_name, "owner/public-project");
  assert.equal("unexpected_secret" in result[0], false);
  assert.equal("full_name" in privateRepository, true);
});

test("suppresses private repository counts for groups smaller than the threshold", () => {
  const aggregate = buildPrivateAggregate([
    { private: true, pushed_at: "2026-12-10T00:00:00Z" },
    { private: true, pushed_at: null },
    { private: true, pushed_at: null },
  ], { now: Date.parse("2026-12-10T12:00:00Z"), minGroupSize: 5 });

  assert.equal(aggregate.private_count, null);
  assert.equal(aggregate.private_count_suppressed, true);
  assert.equal(aggregate.active_count, null);
  assert.equal(aggregate.active_count_suppressed, true);
});

test("allows an exact zero count without exposing individual repository information", () => {
  const aggregate = buildPrivateAggregate([], {
    now: Date.parse("2026-12-10T12:00:00Z"),
    minGroupSize: 5,
  });
  assert.equal(aggregate.private_count, 0);
  assert.equal(aggregate.private_count_suppressed, false);
  assert.equal(aggregate.active_count, 0);
  assert.equal(aggregate.active_count_suppressed, false);
});

test("suppresses activity unless both active and inactive cohorts meet k", () => {
  const now = Date.parse("2026-12-10T12:00:00Z");
  const repositories = [
    ...Array.from({ length: 5 }, () => ({ private: true, pushed_at: "2026-12-10T00:00:00Z" })),
    ...Array.from({ length: 5 }, () => ({ private: true, pushed_at: "2026-10-01T00:00:00Z" })),
  ];
  const aggregate = buildPrivateAggregate(repositories, { now, minGroupSize: 5 });
  assert.equal(aggregate.private_count, 10);
  assert.equal(aggregate.private_count_suppressed, false);
  assert.equal(aggregate.active_count, 5);
  assert.equal(aggregate.active_count_suppressed, false);
});

test("suppresses activity when one side of the activity split is too small", () => {
  const now = Date.parse("2026-12-10T12:00:00Z");
  const repositories = [
    ...Array.from({ length: 2 }, () => ({ private: true, pushed_at: "2026-12-10T00:00:00Z" })),
    ...Array.from({ length: 8 }, () => ({ private: true, pushed_at: "2026-10-01T00:00:00Z" })),
  ];
  const aggregate = buildPrivateAggregate(repositories, { now, minGroupSize: 5 });
  assert.equal(aggregate.private_count, 10);
  assert.equal(aggregate.active_count, null);
  assert.equal(aggregate.active_count_suppressed, true);
});

test("suppresses future-only activity cohorts instead of exposing a small group", () => {
  const aggregate = buildPrivateAggregate([
    ...Array.from({ length: 5 }, () => ({ private: true, pushed_at: "2026-12-11T00:00:00Z" })),
    ...Array.from({ length: 5 }, () => ({ private: true, pushed_at: "2026-10-01T00:00:00Z" })),
  ], { now: Date.parse("2026-12-10T12:00:00Z"), minGroupSize: 5 });
  assert.equal(aggregate.active_count, null);
  assert.equal(aggregate.active_count_suppressed, true);
});

test("rejects private identifiers embedded in public artifacts", () => {
  const payload = {
    publicPortfolio: [{ private: false, full_name: "owner/public" }],
    privateAggregate: {
      private_count: 5,
      private_count_suppressed: false,
      active_window_days: 30,
      active_count: 5,
      active_count_suppressed: false,
    },
    rendered: "owner/PRIVATE_CANARY",
  };
  assert.throws(
    () => assertNoPrivateLeak(payload, ["owner/PRIVATE_CANARY"]),
    /private metadata detected/
  );
});

test("rejects private repositories accidentally placed in public output", () => {
  assert.throws(() => assertNoPrivateLeak({
    publicPortfolio: [{ private: true, full_name: "owner/secret" }],
    privateAggregate: {
      private_count: 1,
      private_count_suppressed: false,
      active_window_days: 30,
      active_count: 0,
      active_count_suppressed: false,
    },
  }), /non-public repository/);
});

test("rejects unapproved private aggregate fields and unsafe suppression states", () => {
  const base = {
    publicPortfolio: [],
    privateAggregate: {
      private_count: 5,
      private_count_suppressed: false,
      active_window_days: 30,
      active_count: 5,
      active_count_suppressed: false,
    },
  };
  assert.throws(() => assertNoPrivateLeak({
    ...base,
    privateAggregate: { ...base.privateAggregate, repository_names: ["owner/secret"] },
  }), /unapproved private aggregate field/);
  assert.throws(() => assertNoPrivateLeak({
    ...base,
    privateAggregate: { ...base.privateAggregate, private_count_suppressed: true },
  }), /suppressed private count must be null/);
});

test("validates aggregate options", () => {
  assert.throws(() => buildPrivateAggregate([], { minGroupSize: 1 }), /minGroupSize/);
  assert.throws(() => buildPrivateAggregate([], { activeWindowDays: 0 }), /activeWindowDays/);
});

test("rejects raw private identifiers before aggregation", () => {
  assert.throws(() => createPublicPayload([
    {
      private: true,
      id: "private-id",
      full_name: "owner/private-project",
      pushed_at: "2026-12-10T00:00:00Z",
    },
  ]), /raw private repository metadata/);
  assert.equal(assertPrivateRecordsMinimized([
    { private: true, archived: false, fork: false, pushed_at: null },
  ]), true);
});

test("rejects unknown public payload fields", () => {
  assert.throws(() => assertNoPrivateLeak({
    publicPortfolio: [],
    privateAggregate: {
      private_count: 0,
      private_count_suppressed: false,
      active_window_days: 30,
      active_count: 0,
      active_count_suppressed: false,
    },
    privateRepositoryNames: ["owner/secret"],
  }), /unapproved public artifact field/);
});
