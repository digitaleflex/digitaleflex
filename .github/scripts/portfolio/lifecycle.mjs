export const LIFECYCLE_STATES = Object.freeze([
  "ACTIVE",
  "COOLING",
  "DORMANT",
  "MAINTENANCE",
  "ARCHIVED",
  "UNKNOWN",
]);

export const DEFAULT_LIFECYCLE_THRESHOLDS = Object.freeze({
  activeScore: 60,
  dormantScore: 15,
  dormantAfterDays: 90,
  maintenanceMaxCommits: 2,
  minimumCoveragePercent: 80,
});

function resolveThresholds(overrides = {}) {
  const thresholds = { ...DEFAULT_LIFECYCLE_THRESHOLDS, ...overrides };
  for (const [name, value] of Object.entries(thresholds)) {
    if (!Number.isFinite(value) || value < 0) {
      throw new RangeError(`Lifecycle threshold ${name} must be a non-negative number`);
    }
  }
  if (thresholds.activeScore > 100 || thresholds.dormantScore > 100) {
    throw new RangeError("Lifecycle score thresholds cannot exceed 100");
  }
  if (thresholds.dormantScore >= thresholds.activeScore) {
    throw new RangeError("dormantScore must be lower than activeScore");
  }
  if (!Number.isInteger(thresholds.dormantAfterDays) || thresholds.dormantAfterDays < 1) {
    throw new RangeError("dormantAfterDays must be a positive integer");
  }
  if (!Number.isInteger(thresholds.maintenanceMaxCommits) || thresholds.maintenanceMaxCommits < 0) {
    throw new RangeError("maintenanceMaxCommits must be a non-negative integer");
  }
  if (thresholds.minimumCoveragePercent > 100) {
    throw new RangeError("minimumCoveragePercent cannot exceed 100");
  }
  return thresholds;
}

function unknown(reason, strategicPriority = null) {
  return {
    lifecycle: "UNKNOWN",
    reason,
    evidence: {},
    strategicPriority,
  };
}

export function classifyProjectLifecycle(
  repository,
  activity,
  { strategicPriority = null, thresholds: thresholdOverrides = {} } = {},
) {
  if (!repository || typeof repository !== "object" || !repository.full_name) {
    throw new TypeError("A repository with full_name is required for lifecycle classification");
  }
  if (repository.private !== false) {
    throw new Error("Individual lifecycle classification is restricted to public repositories");
  }

  const thresholds = resolveThresholds(thresholdOverrides);
  if (repository.archived === true) {
    return {
      lifecycle: "ARCHIVED",
      reason: "repository_archived",
      evidence: { archived: true },
      strategicPriority,
    };
  }

  if (!activity || typeof activity !== "object") {
    return unknown("activity_data_missing", strategicPriority);
  }

  const score = activity.activityScore;
  const confidence = activity.confidence;
  const coverage = activity.coverage?.percent;
  const windowDays = activity.windowDays;
  const recency = activity.components?.recency;

  if (!Number.isFinite(score) || score < 0 || score > 100) {
    return unknown("activity_score_unavailable", strategicPriority);
  }
  if (!["HIGH", "MEDIUM"].includes(confidence)
    || !Number.isFinite(coverage)
    || coverage < thresholds.minimumCoveragePercent
    || !Number.isFinite(windowDays)
    || windowDays <= 0
    || recency?.available !== true
    || !Number.isFinite(recency.score)) {
    return unknown("insufficient_activity_evidence", strategicPriority);
  }

  const counts = activity.counts ?? {};
  const commits = Number.isFinite(counts.commits) ? counts.commits : null;
  const issues = Number.isFinite(counts.issues) ? counts.issues : null;
  const pullRequests = Number.isFinite(counts.pullRequests) ? counts.pullRequests : null;
  const releases = Number.isFinite(counts.releases) ? counts.releases : null;
  const humanEvents = Number.isFinite(counts.humanEvents) ? counts.humanEvents : null;

  if ([commits, issues, pullRequests, releases, humanEvents].some((value) => value === null)) {
    return unknown("activity_counts_incomplete", strategicPriority);
  }

  const daysSinceHumanActivity = windowDays * (1 - recency.score / 100);
  const evidence = {
    activityScore: score,
    confidence,
    coveragePercent: coverage,
    windowDays,
    daysSinceHumanActivity: Math.round(daysSinceHumanActivity * 10) / 10,
    humanEvents,
    commits,
    issues,
    pullRequests,
    releases,
  };

  if (score >= thresholds.activeScore) {
    return { lifecycle: "ACTIVE", reason: "activity_score_above_active_threshold", evidence, strategicPriority };
  }

  const maintenanceSignals = issues + pullRequests + releases;
  if (commits <= thresholds.maintenanceMaxCommits && maintenanceSignals > 0) {
    return { lifecycle: "MAINTENANCE", reason: "low_commit_volume_with_maintenance_activity", evidence, strategicPriority };
  }

  if (score < thresholds.dormantScore
    && confidence === "HIGH"
    && coverage >= 80
    && windowDays >= thresholds.dormantAfterDays
    && daysSinceHumanActivity >= thresholds.dormantAfterDays) {
    return { lifecycle: "DORMANT", reason: "sustained_absence_of_human_activity", evidence, strategicPriority };
  }

  return { lifecycle: "COOLING", reason: "activity_below_active_threshold", evidence, strategicPriority };
}

export function classifyPortfolio(
  repositories,
  activityByRepository = {},
  { strategicPriorities = {}, thresholds = {} } = {},
) {
  if (!Array.isArray(repositories)) throw new TypeError("Repositories must be an array");
  if (repositories.some((repository) => repository?.private !== false)) {
    throw new Error("Portfolio lifecycle classification accepts public repositories only");
  }

  return repositories.map((repository) => {
    const key = repository?.full_name;
    try {
      const activity = activityByRepository instanceof Map
        ? activityByRepository.get(key)
        : activityByRepository[key];
      const strategicPriority = strategicPriorities instanceof Map
        ? strategicPriorities.get(key) ?? null
        : strategicPriorities[key] ?? null;
      return {
        repository: key ?? null,
        ...classifyProjectLifecycle(repository, activity, { strategicPriority, thresholds }),
        classificationError: null,
      };
    } catch (error) {
      return {
        repository: key ?? null,
        lifecycle: "UNKNOWN",
        reason: "classification_error",
        evidence: {},
        strategicPriority: null,
        classificationError: {
          name: error.name,
          message: error.message,
        },
      };
    }
  });
}
