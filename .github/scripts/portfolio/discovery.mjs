const DEFAULT_API = "https://api.github.com";
const PER_PAGE = 100;

function parseNextPage(linkHeader) {
  if (!linkHeader) return null;
  const next = linkHeader.split(",").find((part) => /rel="next"/.test(part));
  if (!next) return null;
  const match = next.match(/[?&]page=(\d+)/);
  return match ? Number(match[1]) : null;
}

function retryDelay(response, attempt) {
  const retryAfter = Number(response.headers.get("retry-after"));
  if (Number.isFinite(retryAfter) && retryAfter > 0) return retryAfter * 1000;
  const reset = Number(response.headers.get("x-ratelimit-reset"));
  if (response.status === 403 && Number.isFinite(reset) && reset > 0) {
    return Math.max(1000, reset * 1000 - Date.now());
  }
  return Math.min(1000 * 2 ** attempt, 8000);
}

async function requestJson(url, { token, fetchImpl, retries, sleep }) {
  for (let attempt = 0; ; attempt += 1) {
    const response = await fetchImpl(url, {
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: `Bearer ${token}`,
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": "digitaleflex-portfolio-intelligence",
      },
    });

    if (response.ok) return response.json();

    const retryable = response.status === 429
      || response.status >= 500
      || (response.status === 403 && (
        response.headers.get("x-ratelimit-remaining") === "0"
        || response.headers.has("retry-after")
      ));

    if (!retryable || attempt >= retries) {
      throw new Error(`GitHub API ${response.status} for repository discovery`);
    }

    await sleep(retryDelay(response, attempt));
  }
}

export function normalizeRepository(repository) {
  if (!repository || repository.id == null || !repository.full_name) {
    throw new TypeError("Repository is missing its stable id or full_name");
  }

  const isPrivate = Boolean(repository.private);
  const base = {
    private: isPrivate,
    archived: Boolean(repository.archived),
    fork: Boolean(repository.fork),
    pushed_at: repository.pushed_at ?? null,
  };

  // Private metadata is deliberately minimized at the discovery boundary.
  if (isPrivate) return base;

  return {
    ...base,
    id: String(repository.id),
    full_name: repository.full_name,
    name: repository.name ?? repository.full_name.split("/").at(-1),
    description: repository.description ?? null,
    html_url: repository.html_url ?? null,
    default_branch: repository.default_branch ?? null,
    created_at: repository.created_at ?? null,
    updated_at: repository.updated_at ?? null,
    language: repository.language ?? null,
    topics: Array.isArray(repository.topics) ? repository.topics : [],
    stargazers_count: Number(repository.stargazers_count ?? 0),
    forks_count: Number(repository.forks_count ?? 0),
    open_issues_count: Number(repository.open_issues_count ?? 0),
  };
}

export async function listRepositories({
  token,
  apiBase = DEFAULT_API,
  fetchImpl = fetch,
  retries = 3,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
} = {}) {
  if (!token) throw new Error("A GitHub token is required for repository discovery");

  const repositoriesById = new Map();
  let page = 1;
  let complete = false;

  while (page !== null) {
    const url = new URL(`${apiBase.replace(/\/$/, "")}/user/repos`);
    url.search = new URLSearchParams({
      affiliation: "owner",
      visibility: "all",
      sort: "pushed",
      per_page: String(PER_PAGE),
      page: String(page),
    }).toString();

    const batch = await requestJson(url.toString(), { token, fetchImpl, retries, sleep });
    if (!Array.isArray(batch)) throw new TypeError("GitHub repository response must be an array");

    for (const repository of batch) {
      if (repository?.id == null) continue;
      repositoriesById.set(String(repository.id), repository);
    }

    const nextPage = parseNextPage(
      // The response wrapper is intentionally not exposed by requestJson; use
      // the page length as a safe fallback for GitHub's standard pagination.
      null
    );
    page = batch.length === PER_PAGE ? page + 1 : null;
    if (page === null) complete = true;
  }

  return {
    repositories: [...repositoriesById.values()].map(normalizeRepository),
    complete,
    discoveredCount: repositoriesById.size,
  };
}
