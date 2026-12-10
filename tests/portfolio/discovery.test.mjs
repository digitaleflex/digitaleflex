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

test("follows GitHub Link pagination and deduplicates by stable id", async () => {
  let calls = 0;
  const fetchImpl = async (url) => {
    calls += 1;
    const page = Number(new URL(url).searchParams.get("page"));
    if (page === 1) {
      const first = Array.from({ length: 100 }, (_, index) => ({
        id: index + 1, full_name: `owner/repo-${index + 1}`, private: false,
      }));
      return response(first, 200, {
        link: '<https://api.github.test/user/repos?page=2&per_page=100>; rel="next", <https://api.github.test/user/repos?page=3&per_page=100>; rel="last"',
      });
    }
    return response([
      { id: 100, full_name: "owner/repo-100-updated", private: false },
      { id: 101, full_name: "owner/repo-101", private: false },
    ], 200, {
      link: '<https://api.github.test/user/repos?page=1&per_page=100>; rel="first", <https://api.github.test/user/repos?page=1&per_page=100>; rel="prev"',
    });
  };

  const result = await listRepositories({
    token: "test-token", apiBase: "https://api.github.test", fetchImpl, sleep: async () => {},
  });
  assert.equal(calls, 2);
  assert.equal(result.complete, true);
  assert.equal(result.discoveredCount, 101);
  assert.equal(result.repositories.length, 101);
  assert.equal(result.repositories.find((repo) => repo.id === "100").full_name, "owner/repo-100-updated");
});

test("uses a safe pagination fallback when a fetch adapter omits Link headers", async () => {
  let calls = 0;
  const fetchImpl = async (url) => {
    calls += 1;
    const page = Number(new URL(url).searchParams.get("page"));
    if (page === 1) {
      return response(Array.from({ length: 100 }, (_, index) => ({
        id: index + 1, full_name: `owner/repo-${index + 1}`, private: false,
      })));
    }
    return response([]);
  };
  const result = await listRepositories({ token: "test-token", fetchImpl, sleep: async () => {} });
  assert.equal(calls, 2);
  assert.equal(result.complete, true);
  assert.equal(result.discoveredCount, 100);
});

test("reports an empty first page as a complete discovery", async () => {
  const result = await listRepositories({
    token: "test-token", fetchImpl: async () => response([]), sleep: async () => {},
  });
  assert.equal(result.complete, true);
  assert.equal(result.discoveredCount, 0);
});

test("rejects incomplete repository records", () => {
  assert.throws(() => normalizeRepository({ id: 1 }), /stable id or full_name/);
});

test("retries transient server errors and rate limits", async () => {
  let calls = 0;
  const fetchImpl = async () => {
    calls += 1;
    if (calls === 1) return response({}, 503);
    if (calls === 2) return response({}, 403, { "x-ratelimit-remaining": "0", "retry-after": "1" });
    return response([]);
  };

  const delays = [];
  const result = await listRepositories({
    token: "test-token", fetchImpl, sleep: async (ms) => delays.push(ms),
  });
  assert.equal(calls, 3);
  assert.equal(delays.length, 2);
  assert.equal(result.complete, true);
});

test("retries transient network errors", async () => {
  let calls = 0;
  const fetchImpl = async () => {
    calls += 1;
    if (calls === 1) throw new Error("temporary network failure");
    return response([]);
  };
  const result = await listRepositories({ token: "test-token", fetchImpl, sleep: async () => {} });
  assert.equal(calls, 2);
  assert.equal(result.complete, true);
});

test("supports configurable fork and archived repository inclusion", async () => {
  const fetchImpl = async () => response([
    { id: 1, full_name: "owner/normal", private: false, fork: false, archived: false },
    { id: 2, full_name: "owner/fork", private: false, fork: true, archived: false },
    { id: 3, full_name: "owner/archived", private: false, fork: false, archived: true },
  ]);
  const result = await listRepositories({
    token: "test-token", fetchImpl, includeForks: false, includeArchived: false,
  });
  assert.deepEqual(result.repositories.map((repo) => repo.full_name), ["owner/normal"]);
  assert.equal(result.discoveredCount, 3);
  assert.equal(result.includedCount, 1);
});

test("requires a token", async () => {
  await assert.rejects(() => listRepositories(), /GitHub token is required/);
});

test("discovers more than 500 repositories without a fixed page ceiling", async () => {
  let calls = 0;
  const fetchImpl = async (url) => {
    calls += 1;
    const page = Number(new URL(url).searchParams.get("page"));
    if (page <= 5) {
      return response(Array.from({ length: 100 }, (_, index) => {
        const id = (page - 1) * 100 + index + 1;
        return { id, full_name: `owner/repo-${id}`, private: false };
      }));
    }
    if (page === 6) {
      return response([{ id: 501, full_name: "owner/repo-501", private: false }]);
    }
    return response([]);
  };

  const result = await listRepositories({ token: "test-token", fetchImpl, sleep: async () => {} });
  assert.equal(calls, 6);
  assert.equal(result.complete, true);
  assert.equal(result.discoveredCount, 501);
  assert.equal(result.repositories.length, 501);
});

test("does not return partial results as complete after a later-page API failure", async () => {
  let calls = 0;
  const fetchImpl = async (url) => {
    calls += 1;
    const page = Number(new URL(url).searchParams.get("page"));
    if (page === 1) {
      return response(Array.from({ length: 100 }, (_, index) => ({
        id: index + 1, full_name: `owner/repo-${index + 1}`, private: false,
      })));
    }
    return response({ message: "forbidden" }, 403);
  };

  await assert.rejects(
    () => listRepositories({ token: "test-token", fetchImpl, retries: 0, sleep: async () => {} }),
    /GitHub API 403/
  );
  assert.equal(calls, 2);
});
