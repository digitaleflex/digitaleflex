const DEFAULT_MIN_GROUP_SIZE = 5;

const PUBLIC_FIELDS = [
  "id", "full_name", "name", "description", "html_url", "default_branch",
  "created_at", "updated_at", "pushed_at", "language", "topics",
  "stargazers_count", "forks_count", "open_issues_count", "archived", "fork",
];

export function buildPublicPortfolio(repositories = []) {
  return repositories
    .filter((repository) => repository && repository.private === false)
    .map((repository) => {
      const safe = { private: false };
      for (const field of PUBLIC_FIELDS) {
        if (Object.hasOwn(repository, field)) safe[field] = repository[field];
      }
      return safe;
    })
    .sort((a, b) => String(a.full_name).localeCompare(String(b.full_name)));
}

export function buildPrivateAggregate(
  repositories = [],
  { now = Date.now(), activeWindowDays = 30, minGroupSize = DEFAULT_MIN_GROUP_SIZE } = {}
) {
  const privateRepositories = repositories.filter((repository) => repository?.private === true);
  const privateCount = privateRepositories.length;
  const thresholdMet = privateCount >= minGroupSize;
  const cutoff = now - activeWindowDays * 24 * 60 * 60 * 1000;

  const activeCount = privateRepositories.filter((repository) => {
    if (!repository.pushed_at) return false;
    const pushedAt = Date.parse(repository.pushed_at);
    return Number.isFinite(pushedAt) && pushedAt >= cutoff;
  }).length;

  return {
    private_count: privateCount,
    active_window_days: activeWindowDays,
    active_count: thresholdMet ? activeCount : null,
    active_count_suppressed: !thresholdMet,
  };
}

export function createPublicPayload(repositories, options = {}) {
  const publicPortfolio = buildPublicPortfolio(repositories);
  const privateAggregate = buildPrivateAggregate(repositories, options);

  return Object.freeze({
    publicPortfolio,
    privateAggregate,
  });
}

export function assertNoPrivateLeak(payload, privateCanaries = []) {
  const serialized = JSON.stringify(payload);
  for (const canary of privateCanaries) {
    if (canary && serialized.includes(String(canary))) {
      throw new Error("Privacy validation failed: private metadata detected in public payload");
    }
  }

  const privateRecords = payload?.publicPortfolio ?? [];
  if (privateRecords.some((repository) => repository.private !== false)) {
    throw new Error("Privacy validation failed: non-public repository in public portfolio");
  }

  const allowedAggregateFields = new Set([
    "private_count", "active_window_days", "active_count", "active_count_suppressed",
  ]);
  const aggregate = payload?.privateAggregate ?? {};
  if (Object.keys(aggregate).some((key) => !allowedAggregateFields.has(key))) {
    throw new Error("Privacy validation failed: unapproved private aggregate field");
  }

  return true;
}
