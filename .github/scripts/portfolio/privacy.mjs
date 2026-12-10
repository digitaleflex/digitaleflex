const DEFAULT_MIN_GROUP_SIZE = 5;

export function buildPublicPortfolio(repositories = []) {
  return repositories
    .filter((repository) => repository && repository.private === false)
    .map((repository) => ({ ...repository }))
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

  return true;
}
