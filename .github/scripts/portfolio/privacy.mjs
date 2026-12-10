const DEFAULT_MIN_GROUP_SIZE = 5;
const DAY_MS = 24 * 60 * 60 * 1000;

const PUBLIC_REPOSITORY_FIELDS = new Set([
  "private", "archived", "fork", "pushed_at", "id", "full_name", "name",
  "description", "html_url", "default_branch", "created_at", "updated_at",
  "language", "topics", "stargazers_count", "forks_count", "open_issues_count",
]);

const PRIVATE_AGGREGATE_FIELDS = new Set([
  "private_count",
  "private_count_suppressed",
  "active_window_days",
  "active_count",
  "active_count_suppressed",
]);

function validateOptions({ activeWindowDays, minGroupSize }) {
  if (!Number.isFinite(activeWindowDays) || activeWindowDays <= 0) {
    throw new RangeError("activeWindowDays must be a positive number");
  }
  if (!Number.isInteger(minGroupSize) || minGroupSize < 2) {
    throw new RangeError("minGroupSize must be an integer greater than or equal to 2");
  }
}

export function buildPublicPortfolio(repositories = []) {
  if (!Array.isArray(repositories)) throw new TypeError("Repositories must be an array");

  return repositories
    .filter((repository) => repository && repository.private === false)
    .map((repository) => {
      const safe = { private: false };
      for (const field of PUBLIC_REPOSITORY_FIELDS) {
        if (field !== "private" && Object.hasOwn(repository, field)) {
          safe[field] = repository[field];
        }
      }
      return safe;
    })
    .sort((a, b) => String(a.full_name).localeCompare(String(b.full_name)));
}

export function buildPrivateAggregate(
  repositories = [],
  { now = Date.now(), activeWindowDays = 30, minGroupSize = DEFAULT_MIN_GROUP_SIZE } = {},
) {
  if (!Array.isArray(repositories)) throw new TypeError("Repositories must be an array");
  validateOptions({ activeWindowDays, minGroupSize });
  if (!Number.isFinite(now)) throw new TypeError("now must be a valid timestamp");

  const privateRepositories = repositories.filter((repository) => repository?.private === true);
  const privateCount = privateRepositories.length;
  const cutoff = now - activeWindowDays * DAY_MS;
  const activeCount = privateRepositories.filter((repository) => {
    if (!repository.pushed_at) return false;
    const pushedAt = Date.parse(repository.pushed_at);
    return Number.isFinite(pushedAt) && pushedAt >= cutoff && pushedAt <= now;
  }).length;
  const inactiveCount = privateCount - activeCount;

  const privateCountSafe = privateCount === 0 || privateCount >= minGroupSize;
  const activitySafe = privateCount === 0
    || (activeCount >= minGroupSize && inactiveCount >= minGroupSize);

  return {
    private_count: privateCountSafe ? privateCount : null,
    private_count_suppressed: !privateCountSafe,
    active_window_days: activeWindowDays,
    active_count: activitySafe ? activeCount : null,
    active_count_suppressed: !activitySafe,
  };
}

export function assertPrivateRecordsMinimized(repositories = []) {
  if (!Array.isArray(repositories)) throw new TypeError("Repositories must be an array");
  const allowedPrivateFields = new Set(["private", "archived", "fork", "pushed_at"]);
  for (const repository of repositories.filter((item) => item?.private === true)) {
    if (Object.keys(repository).some((field) => !allowedPrivateFields.has(field))) {
      throw new Error("Privacy validation failed: raw private repository metadata reached the aggregation boundary");
    }
  }
  return true;
}

export function createPublicPayload(repositories, options = {}) {
  assertPrivateRecordsMinimized(repositories);
  return Object.freeze({
    publicPortfolio: buildPublicPortfolio(repositories),
    privateAggregate: buildPrivateAggregate(repositories, options),
  });
}

export function assertNoPrivateLeak(payload, privateCanaries = []) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    throw new TypeError("Public payload must be an object");
  }

  const allowedPayloadFields = new Set(["publicPortfolio", "privateAggregate", "rendered"]);
  if (Object.keys(payload).some((field) => !allowedPayloadFields.has(field))) {
    throw new Error("Privacy validation failed: unapproved public artifact field");
  }
  if (payload.rendered != null && typeof payload.rendered !== "string") {
    throw new TypeError("Rendered public artifact must be a string");
  }

  const serialized = JSON.stringify(payload);
  for (const canary of privateCanaries) {
    if (canary != null && String(canary).length > 0 && serialized.includes(String(canary))) {
      throw new Error("Privacy validation failed: private metadata detected in public artifact");
    }
  }

  const publicPortfolio = payload.publicPortfolio ?? [];
  if (!Array.isArray(publicPortfolio)) {
    throw new TypeError("publicPortfolio must be an array");
  }
  for (const repository of publicPortfolio) {
    if (!repository || repository.private !== false) {
      throw new Error("Privacy validation failed: non-public repository in public portfolio");
    }
    const unexpectedFields = Object.keys(repository)
      .filter((field) => !PUBLIC_REPOSITORY_FIELDS.has(field));
    if (unexpectedFields.length > 0) {
      throw new Error("Privacy validation failed: unapproved public repository field");
    }
    for (const [field, value] of Object.entries(repository)) {
      if (field === "topics") {
        if (!Array.isArray(value) || value.some((topic) => typeof topic !== "string")) {
          throw new Error("Privacy validation failed: invalid public topics payload");
        }
      } else if (["private", "archived", "fork"].includes(field)) {
        if (typeof value !== "boolean") {
          throw new Error("Privacy validation failed: invalid public repository flag");
        }
      } else if (["stargazers_count", "forks_count", "open_issues_count"].includes(field)) {
        if (!Number.isFinite(value)) {
          throw new Error("Privacy validation failed: invalid public repository metric");
        }
      } else if (value !== null && typeof value !== "string") {
        throw new Error("Privacy validation failed: invalid public repository metadata type");
      }
    }
  }

  const aggregate = payload.privateAggregate ?? {};
  if (Object.keys(aggregate).some((key) => !PRIVATE_AGGREGATE_FIELDS.has(key))) {
    throw new Error("Privacy validation failed: unapproved private aggregate field");
  }
  if (typeof aggregate.private_count_suppressed !== "boolean"
    || typeof aggregate.active_count_suppressed !== "boolean") {
    throw new Error("Privacy validation failed: missing aggregate suppression flags");
  }
  if (aggregate.private_count_suppressed && aggregate.private_count !== null) {
    throw new Error("Privacy validation failed: suppressed private count must be null");
  }
  if (aggregate.active_count_suppressed && aggregate.active_count !== null) {
    throw new Error("Privacy validation failed: suppressed private activity must be null");
  }
  if (!aggregate.private_count_suppressed
    && (!Number.isInteger(aggregate.private_count)
      || aggregate.private_count < 0
      || (aggregate.private_count > 0 && aggregate.private_count < DEFAULT_MIN_GROUP_SIZE))) {
    throw new Error("Privacy validation failed: invalid or unsafe private count");
  }
  if (!Number.isFinite(aggregate.active_window_days) || aggregate.active_window_days <= 0) {
    throw new Error("Privacy validation failed: invalid private activity window");
  }
  if (aggregate.private_count_suppressed && !aggregate.active_count_suppressed) {
    throw new Error("Privacy validation failed: activity cannot be exposed when the group count is suppressed");
  }
  if (!aggregate.active_count_suppressed
    && (!Number.isInteger(aggregate.active_count) || aggregate.active_count < 0)) {
    throw new Error("Privacy validation failed: invalid private activity count");
  }
  if (!aggregate.private_count_suppressed && !aggregate.active_count_suppressed) {
    if (aggregate.active_count > aggregate.private_count) {
      throw new Error("Privacy validation failed: private activity exceeds private repository count");
    }
    if (aggregate.private_count === 0 && aggregate.active_count !== 0) {
      throw new Error("Privacy validation failed: activity exists without private repositories");
    }
    if (aggregate.private_count > 0
      && (aggregate.active_count < DEFAULT_MIN_GROUP_SIZE
        || aggregate.private_count - aggregate.active_count < DEFAULT_MIN_GROUP_SIZE)) {
      throw new Error("Privacy validation failed: unsafe private activity cohort");
    }
  }

  return true;
}
