import test from "node:test";
import assert from "node:assert/strict";
import { listRepositories, normalizeRepository } from "../../.github/scripts/portfolio/discovery.mjs";

function response(body, status = 200, headers = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers(headers),
    json: async () => body,
  };
}

test("normalizes public metadata but minimizes private repository records", () => {
  const publicRepo = normalizeRepository({
    id: 1, full_name: "owner/public", private: false, name: "public",
    description: "Public description", html_url: "https://github.com/owner/public",
    topics: ["cloud"], pushed_at: "2026-12-10T00:00:00Z",
  });
  const privateRepo = normalizeRepository({
    id: 2, full_name: "owner/secret", private: true, name: "secret",
    description: "PRIVATE_CANARY_DESCRIPTION", html_url: "https://github.com/owner/secret",
    pushed_at: "2026-12-10T00:00:00Z",
  });

  assert.equal(publicRepo.full_name, "owner/public");
  assert.equal(privateRepo.private, true);
  assert.equal("full_name" in privateRepo, false);
  assert.equal("description" in privateRepo, false);
  assert.equal("id" in privateRepo, false);
});

test("discovers all pages and deduplicates repositories by stable id", async () => {
  let calls = 0;
  const fetchImpl = async (url) => {
    calls += 1;
    const page = Number(new URL(url).searchParams.get("page"));
    if (page === 1) {
      const first = Array.from({ length: 100 }, (_, index) => ({
        id: index + 1, full_name: `owner/repo-${index + 1}`, private: false,
      }));
      return response(first);
    }
    return response([
      { id: 100, full_name: "owner/repo-100-updated", private: false },
      { id: 101, full_name: "owner/repo-101", private: false },
    ]);
  };

  const result = await listRepositories({ token: "test-token", fetchImpl, sleep: async () => {} });
  assert.equal(calls, 2);
  assert.equal(result.complete, true);
  assert.equal(result.discoveredCount, 101);
  assert.equal(result.repositories.length, 101);
  assert.equal(result.repositories.find((repo) => repo.id === "100").full_name, "owner/repo-100-updated");
});

test("rejects incomplete repository records", () => {
  assert.throws(() => normalizeRepository({ id: 1 }), /stable id or full_name/);
});

test("retries transient server errors", async () => {
  let calls = 0;
  const fetchImpl = async () => {
    calls += 1;
    if (calls === 1) return response({}, 503);
    return response([]);
  };

  const result = await listRepositories({ token: "test-token", fetchImpl, sleep: async () => {} });
  assert.equal(calls, 2);
  assert.equal(result.complete, true);
  assert.equal(result.discoveredCount, 0);
});
