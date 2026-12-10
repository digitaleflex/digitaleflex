const DEFAULT_API = "https://api.github.com";
const PER_PAGE = 100;
const DAY_MS = 24 * 60 * 60 * 1000;

function header(headers, name) {
  return headers?.get?.(name) ?? null;
}

function retryDelay(response, attempt) {
  const retryAfter = Number(header(response.headers, "retry-after"));
  if (Number.isFinite(retryAfter) && retryAfter > 0) return retryAfter * 1000;

  const reset = Number(header(response.headers, "x-ratelimit-reset"));
  if (response.status === 403 && Number.isFinite(reset) && reset > 0) {
    return Math.max(1000, reset * 1000 - Date.now());
  }
  return Math.min(1000 * 2 ** attempt, 8000);
}

function isRetryable(response) {
  return response.status === 429
    || response.status >= 500
    || (response.status === 403 && (
      header(response.headers, "x-ratelimit-remaining") === "0"
      || header(response.headers, "retry-after") !== null
    ));
}

function nextLink(linkHeader) {
  if (!linkHeader) return null;
  for (const part of linkHeader.split(",")) {
    const match = part.match(/<([^>]+)>\s*;\s*rel="([^"]+)"/);
    if (match && match[2].split(/\s+/).includes("next")) return match[1];
  }
  return null;
}

async function requestJson(url, { token, fetchImpl, retries, sleep }) {
  for (let attempt = 0; ; attempt += 1) {
    let response;
    try {
      response = await fetchImpl(url, {
        headers: {
          Accept: "application/vnd.github+json",
          Authorization: `Bearer ${token}`,
          "X-GitHub-Api-Version": "2022-11-28",
          "User-Agent": "digitaleflex-portfolio-intelligence",
        },
      });
    } catch (error) {
      if (attempt >= retries) {
        throw new Error("GitHub repository discovery failed due to a network error", { cause: error });
      }
      await sleep(Math.min(1000 * 2 ** attempt, 8000));
      continue;
    }

    if (response.ok) {
      return { data: await response.json(), link: header(response.headers, "link") };
    }

    if (!isRetryable(response) || attempt >= retries) {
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
  includeForks = true,
  includeArchived = true,
} = {}) {
  if (!token) throw new Error("A GitHub token is required for repository discovery");

  const repositoriesById = new Map();
  const baseUrl = `${apiBase.replace(/\/$/, "")}/user/repos`;
  const initialUrl = new URL(baseUrl);
  initialUrl.search = new URLSearchParams({
    visibility: "all",
    sort: "pushed",
    per_page: String(PER_PAGE),
    page: "1",
  }).toString();

  let currentUrl = initialUrl.toString();
  let fallbackPage = 1;
  let complete = false;
  const visited = new Set();

  while (currentUrl) {
    if (visited.has(currentUrl)) {
      throw new Error("GitHub pagination returned a repeated next-page URL");
    }
    visited.add(currentUrl);

    const { data, link } = await requestJson(currentUrl, { token, fetchImpl, retries, sleep });
    if (!Array.isArray(data)) {
      throw new TypeError("GitHub repository response must be an array");
    }

    for (const repository of data) {
      if (repository?.id == null) continue;
      repositoriesById.set(String(repository.id), repository);
    }

    const linkedNext = nextLink(link);
    if (link !== null) {
      currentUrl = linkedNext;
      complete = currentUrl === null;
    } else if (data.length === PER_PAGE) {
      // Compatibility fallback for fetch adapters that do not expose Link headers.
      fallbackPage += 1;
      const nextUrl = new URL(baseUrl);
      nextUrl.search = new URLSearchParams({
        visibility: "all",
        sort: "pushed",
        per_page: String(PER_PAGE),
        page: String(fallbackPage),
      }).toString();
      currentUrl = nextUrl.toString();
    } else {
      currentUrl = null;
      complete = true;
    }
  }

  const normalized = [...repositoriesById.values()]
    .map(normalizeRepository)
    .filter((repository) => includeForks || !repository.fork)
    .filter((repository) => includeArchived || !repository.archived);

  return {
    repositories: normalized,
    complete,
    discoveredCount: repositoriesById.size,
    includedCount: normalized.length,
  };
}
