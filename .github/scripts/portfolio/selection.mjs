const DEFAULT_CONFIG = {
  mode: "hybrid",
  maxFeatured: 6,
  manual: { pinned: [], excluded: [], strategicPriorities: {}, descriptions: {} },
};
const LIFECYCLE_ORDER = { ACTIVE: 0, MAINTENANCE: 1, COOLING: 2, DORMANT: 3, UNKNOWN: 4, ARCHIVED: 5 };

function normalizeConfig(config = {}) {
  const normalized = { ...DEFAULT_CONFIG, ...config, manual: { ...DEFAULT_CONFIG.manual, ...(config.manual ?? {}) } };
  if (normalized.mode !== "hybrid") throw new RangeError('Only selection mode "hybrid" is supported');
  if (!Number.isInteger(normalized.maxFeatured) || normalized.maxFeatured < 0) {
    throw new RangeError("maxFeatured must be a non-negative integer");
  }
  for (const key of ["pinned", "excluded"]) {
    if (!Array.isArray(normalized.manual[key])
      || normalized.manual[key].some((value) => typeof value !== "string" || !value.trim())) {
      throw new TypeError(`manual.${key} must be an array of non-empty repository names`);
    }
  }
  for (const key of ["strategicPriorities", "descriptions"]) {
    if (!normalized.manual[key] || typeof normalized.manual[key] !== "object" || Array.isArray(normalized.manual[key])) {
      throw new TypeError(`manual.${key} must be an object keyed by public repository full_name`);
    }
  }
  return normalized;
}

function scoreOf(activity) {
  return Number.isFinite(activity?.activityScore) ? activity.activityScore : null;
}
function confidenceRank(value) {
  return value === "HIGH" ? 0 : value === "MEDIUM" ? 1 : 2;
}
function compareCandidates(a, b) {
  const score = (b.activityScore ?? -1) - (a.activityScore ?? -1);
  if (score) return score;
  const confidence = confidenceRank(a.confidence) - confidenceRank(b.confidence);
  if (confidence) return confidence;
  const lifecycle = (LIFECYCLE_ORDER[a.lifecycle] ?? 4) - (LIFECYCLE_ORDER[b.lifecycle] ?? 4);
  if (lifecycle) return lifecycle;
  return a.repository.localeCompare(b.repository);
}

export function selectFeaturedProjects({ repositories, activities = {}, lifecycles = {}, config = {} } = {}) {
  if (!Array.isArray(repositories)) throw new TypeError("repositories must be an array");
  const normalized = normalizeConfig(config);
  const publicRepositories = repositories.filter((repository) => repository?.private === false);
  const publicByName = new Map();

  for (const repository of publicRepositories) {
    if (!repository.full_name) throw new TypeError("Every public repository requires full_name");
    if (publicByName.has(repository.full_name)) throw new Error(`Duplicate public repository: ${repository.full_name}`);
    publicByName.set(repository.full_name, repository);
  }

  const pinned = new Set(normalized.manual.pinned);
  const excluded = new Set(normalized.manual.excluded);
  const unknownReferences = new Set([...pinned, ...excluded].filter((name) => !publicByName.has(name)));
  const decisions = [];
  const manualProjects = [];
  const candidates = [];

  for (const repository of publicRepositories) {
    const name = repository.full_name;
    const activity = activities instanceof Map ? activities.get(name) : activities[name];
    const lifecycle = lifecycles instanceof Map ? lifecycles.get(name) : lifecycles[name];
    const base = {
      repository: name,
      activityScore: scoreOf(activity),
      confidence: activity?.confidence ?? "LOW",
      lifecycle: lifecycle?.lifecycle ?? "UNKNOWN",
      strategicPriority: normalized.manual.strategicPriorities[name] ?? null,
      description: normalized.manual.descriptions[name] ?? null,
    };

    if (excluded.has(name)) {
      decisions.push({ ...base, selected: false, source: "manual", reason: "manual_exclusion" });
    } else if (pinned.has(name)) {
      const project = { ...base, selected: true, source: "manual", reason: "manual_pin" };
      manualProjects.push(project);
      decisions.push(project);
    } else if (base.activityScore === null || !["HIGH", "MEDIUM"].includes(base.confidence)) {
      decisions.push({ ...base, selected: false, source: "automatic", reason: "insufficient_activity_data" });
    } else {
      candidates.push(base);
    }
  }

  candidates.sort(compareCandidates);
  const automaticSlots = Math.max(0, normalized.maxFeatured - manualProjects.length);
  const selectedNames = new Set(candidates.slice(0, automaticSlots).map((item) => item.repository));

  for (const candidate of candidates) {
    const selected = selectedNames.has(candidate.repository);
    decisions.push({
      ...candidate,
      selected,
      source: "automatic",
      reason: selected ? "highest_ranked_eligible_candidate" : "feature_limit_reached",
    });
  }

  const automaticProjects = candidates.filter((item) => selectedNames.has(item.repository)).map((item) => ({
    ...item,
    selected: true,
    source: "automatic",
    reason: "highest_ranked_eligible_candidate",
  }));
  const selectedProjects = [...manualProjects, ...automaticProjects];

  return {
    mode: normalized.mode,
    maxFeatured: normalized.maxFeatured,
    selectedProjects,
    decisions: decisions.sort((a, b) => a.repository.localeCompare(b.repository)),
    summary: {
      publicRepositoryCount: publicRepositories.length,
      privateRepositoriesExcluded: repositories.some((repository) => repository?.private === true),
      selectedCount: selectedProjects.length,
      manualPinCount: manualProjects.length,
      automaticSelectedCount: automaticProjects.length,
      unknownManualReferenceCount: unknownReferences.size,
      manualPinOverflow: Math.max(0, manualProjects.length - normalized.maxFeatured),
      capacityExceeded: manualProjects.length > normalized.maxFeatured,
    },
  };
}
