import test from "node:test";
import assert from "node:assert/strict";
import {
  createPublicPayload,
  assertNoPrivateLeak,
} from "../../.github/scripts/portfolio/privacy.mjs";

test("publishes public repositories and only aggregate private metrics", () => {
  const repositories = [
    { private: false, full_name: "owner/public-project", description: "Public" },
    {
      private: true,
      full_name: "owner/PRIVATE_CANARY_NAME",
      description: "PRIVATE_CANARY_DESCRIPTION",
      pushed_at: "2026-12-10T00:00:00Z",
    },
    { private: true, full_name: "owner/another-private", pushed_at: "2026-12-09T00:00:00Z" },
    { private: true, full_name: "owner/private-3", pushed_at: null },
    { private: true, full_name: "owner/private-4", pushed_at: null },
    { private: true, full_name: "owner/private-5", pushed_at: null },
  ];

  const payload = createPublicPayload(repositories, {
    now: Date.parse("2026-12-10T12:00:00Z"),
    activeWindowDays: 30,
    minGroupSize: 5,
  });

  assert.equal(payload.publicPortfolio.length, 1);
  assert.equal(payload.privateAggregate.private_count, 5);
  assert.equal(payload.privateAggregate.active_count, 2);
  assertNoPrivateLeak(payload, ["PRIVATE_CANARY_NAME", "PRIVATE_CANARY_DESCRIPTION"]);
});

test("suppresses private activity breakdown for small groups", () => {
  const payload = createPublicPayload([
    { private: true, pushed_at: "2026-12-10T00:00:00Z" },
    { private: true, pushed_at: null },
  ], { now: Date.parse("2026-12-10T12:00:00Z"), minGroupSize: 5 });

  assert.equal(payload.privateAggregate.private_count, 2);
  assert.equal(payload.privateAggregate.active_count, null);
  assert.equal(payload.privateAggregate.active_count_suppressed, true);
});

test("rejects a private record accidentally placed in the public portfolio", () => {
  assert.throws(
    () => assertNoPrivateLeak({
      publicPortfolio: [{ private: true, full_name: "owner/secret" }],
      privateAggregate: { private_count: 1 },
    }),
    /non-public repository/
  );
});
