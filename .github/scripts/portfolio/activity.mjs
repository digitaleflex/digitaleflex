const DEFAULT_API = "https://api.github.com";
const PER_PAGE = 100;

export const DEFAULT_ACTIVITY_WEIGHTS = Object.freeze({
  recency: 25,
  regularity: 25,
  meaningful: 20,
  issuesAndPullRequests: 10,
  releases: 10,
  ciHealth: 10,
});

const DEFAULT_AUTOMATION_PATTERNS = [
  /\bupdate(?:d)?\s+readme\b/i,
  /\bmetrics?\s+(?:update|refresh|generated)\b/i,
  /\bgenerated\s+(?:file|documentation|content)\b/i,
  /\bautomated\s+sync\b/i,
];

function getHeader(headers, name) {
  return headers?.get?.(name) ?? null;
}

function parseNextLink(linkHeader) {
  if (!linkHeader) return null;
  for (const part of linkHeader.split(",")) {
    const match = part.match(/<([^>]+)>\s*;\s*rel="([^"]+)"/);
    if (match && match[2].split(/\s+/).includes("next")) return match[1];
  }
  return null;
}

function retryDelay(response, attempt) {
  const retryAfter = Number(getHeader(response.headers, "retry-after"));
  if (Number.isFinite(retryAfter) && retryAfter > 0) return retryAfter * 1000;

  const reset = Number(getHeader(response.headers, "x-ratelimit-reset"));
  if ((response.status === 403 || response.status === 429) && Number.isFinite(reset) && reset > 0) {
    return Math.max(1000, reset * 1000 - Date.now());
  }
  return Math.min(1000 * 2 ** attempt, 8000);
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
          "User-Agent": "digitaleflex-portfolio-activity",
        },
      });
    } catch (error) {
      if (attempt >= retries) {
        const failure = new Error("Activity signal request failed due to a network error");
        failure.code = "network_error";
        throw failure;
      }
      await sleep(Math.min(1000 * 2 ** attempt, 8000));
      continue;
    }

    if (response.ok) {
      return { data: await response.json(), link: getHeader(response.headers, "link") };
    }

    const retryable = response.status === 429
      || response.status >= 500
      || (response.status === 403 && (
        getHeader(response.headers, "x-ratelimit-remaining") === "0"
        || getHeader(response.headers, "retry-after") !== null
      ));
    if (!retryable || attempt >= retries) {
      const failure = new Error(`GitHub API ${response.status} while collecting activity`);
      failure.status = response.status;
      failure.code = response.status === 401 ? "unauthorized"
        : response.status === 403 ? "forbidden"
          : response.status === 404 ? "not_found" : "api_error";
      throw failure;
    }
    await sleep(retryDelay(response, attempt));
  }
}

async function listCollection(url, { token, fetchImpl, retries, sleep, extract }) {
  const all = [];
  let currentUrl = url;
  let fallbackPage = 1;
  const visited = new Set();

  while (currentUrl) {
    if (visited.has(currentUrl)) throw new Error("Activity pagination returned a repeated next-page URL");
    visited.add(currentUrl);

    const { data, link } = await requestJson(currentUrl, { token, fetchImpl, retries, sleep });
    const items = extract(data);
    if (!Array.isArray(items)) throw new TypeError("GitHub activity response has an unexpected shape");
    all.push(...items);

    const linkedNext = parseNextLink(link);
    if (link !== null) {
      currentUrl = linkedNext;
    } else if (items.length === PER_PAGE) {
      fallbackPage += 1;
      const next = new URL(url);
      next.searchParams.set("page", String(fallbackPage));
      currentUrl = next.toString();
    } else {
      currentUrl = null;
    }
  }
  return all;
}

function actorOf(item) {
  return item.author?.login
    ?? item.committer?.login
    ?? item.user?.login
    ?? item.actor?.login
    ?? item.merged_by?.login
    ?? item.author?.name
    ?? item.commit?.author?.name
    ?? "unknown";
}

function dateOf(item, signal) {
  if (signal === "commits") {
    return item.commit?.author?.date ?? item.commit?.committer?.date ?? null;
  }
  if (signal === "workflowRuns") return item.created_at ?? null;
  if (signal === "releases") return item.published_at ?? null;
  return item.created_at ?? item.updated_at ?? null;
}

function messageOf(item, signal) {
  if (signal === "commits") return item.commit?.message ?? "";
  return item.title ?? item.name ?? "";
}

function isBot(item, actor) {
  const login = String(actor).toLowerCase();
  return item.author?.type === "Bot"
    || item.committer?.type === "Bot"
    || item.user?.type === "Bot"
    || item.actor?.type === "Bot"
    || login.endsWith("[bot]")
    || login.includes("github-actions");
}

function isAutomation(item, signal, actor, { ignoredActors, automationPatterns }) {
  const login = String(actor).toLowerCase();
  if (isBot(item, actor)) return "bot";
  if (ignoredActors.has(login)) return "ignored_actor";
  if (signal === "workflowRuns" && ["schedule", "workflow_run"].includes(item.event)) {
    return "scheduled_workflow";
  }
  const message = messageOf(item, signal);
  if (automationPatterns.some((pattern) => pattern.test(message))) return "generated_or_sync";
  return null;
}

function toSafeEvents(items, signal, { since, now, ignoredActors, automationPatterns }) {
  const events = [];
  const filtered = new Map();
  for (const item of items) {
    const date = dateOf(item, signal);
    const timestamp = Date.parse(date ?? "");
    if (!Number.isFinite(timestamp) || timestamp < since || timestamp > now) continue;
    const actor = actorOf(item);
    const reason = isAutomation(item, signal, actor, { ignoredActors, automationPatterns });
    if (reason) {
      const key = `${reason}:${actor}`;
      filtered.set(key, (filtered.get(key) ?? 0) + 1);
      if (signal === "workflowRuns") {
        events.push({
          date: new Date(timestamp).toISOString(),
          actor,
          conclusion: item.conclusion ?? null,
          automationReason: reason,
        });
      }
      continue;
    }
    events.push({
      date: new Date(timestamp).toISOString(),
      actor,
      ...(signal === "workflowRuns" ? { conclusion: item.conclusion ?? null } : {}),
    });
  }
  return {
    available: true,
    events,
    filteredAutomation: [...filtered].map(([key, count]) => {
      const [reason, actor] = key.split(":");
      return { reason, actor, count };
    }),
  };
}

function collectionUrl(apiBase, fullName, path, params) {
  const url = new URL(`/repos/${fullName}/${path}`, apiBase);
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, String(value));
  return url.toString();
}

export async function collectRepositoryActivity({
  token,
  repository,
  apiBase = DEFAULT_API,
  windowDays = 30,
  now = Date.now(),
  fetchImpl = fetch,
  retries = 3,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  ignoredActors = [],
  automationPatterns = DEFAULT_AUTOMATION_PATTERNS,
} = {}) {
  if (!token) throw new Error("A GitHub token is required for activity collection");
  if (!repository?.full_name) throw new TypeError("A repository full_name is required");
  if (repository.private !== false) {
    throw new Error("Individual activity collection is restricted to public repositories");
  }
  if (!Number.isFinite(windowDays) || windowDays <= 0) {
    throw new RangeError("windowDays must be a positive number");
  }
  if (!Number.isFinite(now)) throw new TypeError("now must be a valid timestamp");

  const since = now - windowDays * 24 * 60 * 60 * 1000;
  const sinceIso = new Date(since).toISOString();
  const actors = new Set(ignoredActors.map((actor) => String(actor).toLowerCase()));
  const options = { token, fetchImpl, retries, sleep };
  const definitions = [
    ["commits", collectionUrl(apiBase, repository.full_name, "commits", {
      since: sinceIso, per_page: PER_PAGE, page: 1,
    }), (data) => data],
    ["pullRequests", collectionUrl(apiBase, repository.full_name, "pulls", {
      state: "all", sort: "updated", direction: "desc", per_page: PER_PAGE, page: 1,
    }), (data) => data],
    ["issues", collectionUrl(apiBase, repository.full_name, "issues", {
      state: "all", since: sinceIso, per_page: PER_PAGE, page: 1,
    }), (data) => data],
    ["releases", collectionUrl(apiBase, repository.full_name, "releases", {
      per_page: PER_PAGE, page: 1,
    }), (data) => data],
    ["workflowRuns", collectionUrl(apiBase, repository.full_name, "actions/runs", {
      created: `>=${sinceIso.slice(0, 10)}`, per_page: PER_PAGE, page: 1,
    }), (data) => data.workflow_runs],
  ];

  const results = await Promise.all(definitions.map(async ([name, url, extract]) => {
    try {
      const items = await listCollection(url, { ...options, extract });
      const filteredItems = items.filter((item) => {
        if (name === "issues") return !item.pull_request
          && Date.parse(item.created_at ?? item.updated_at ?? "") >= since;
        if (name === "pullRequests") {
          return Date.parse(item.created_at ?? item.updated_at ?? "") >= since;
        }
        if (name === "releases") return Date.parse(item.published_at ?? "") >= since;
        return true;
      });
      return [name, toSafeEvents(filteredItems, name, {
        since, now, ignoredActors: actors, automationPatterns,
      })];
    } catch (error) {
      return [name, {
        available: false,
        events: [],
        reason: error.code ?? "unavailable",
        status: error.status ?? null,
      }];
    }
  }));

  return {
    repository: repository.full_name,
    windowDays,
    collectedAt: new Date(now).toISOString(),
    signals: Object.fromEntries(results),
  };
}

function normalizeWeights(weights = {}) {
  const unknownWeights = Object.keys(weights).filter((name) => !Object.hasOwn(DEFAULT_ACTIVITY_WEIGHTS, name));
  if (unknownWeights.length > 0) {
    throw new RangeError(`Unknown activity weight(s): ${unknownWeights.join(", ")}`);
  }
  const normalized = { ...DEFAULT_ACTIVITY_WEIGHTS, ...weights };
  for (const [name, value] of Object.entries(normalized)) {
    if (!Number.isFinite(value) || value < 0) {
      throw new RangeError(`Activity weight ${name} must be a non-negative number`);
    }
  }
  if (Object.values(normalized).reduce((sum, value) => sum + value, 0) <= 0) {
    throw new RangeError("At least one activity weight must be greater than zero");
  }
  return normalized;
}

function humanEvents(signal) {
  return signal?.available === true && Array.isArray(signal.events) ? signal.events : [];
}

function countScore(count, saturation) {
  return Math.min(100, (count / saturation) * 100);
}

export function calculateActivityScore(
  signals,
  {
    windowDays = 30,
    now = Date.now(),
    weights: configuredWeights = {},
  } = {},
) {
  if (!signals || typeof signals !== "object") throw new TypeError("Activity signals are required");
  if (!Number.isFinite(windowDays) || windowDays <= 0) throw new RangeError("windowDays must be positive");
  if (!Number.isFinite(now)) throw new TypeError("now must be a valid timestamp");

  const weights = normalizeWeights(configuredWeights);
  const since = now - windowDays * 24 * 60 * 60 * 1000;
  const activitySignals = ["commits", "pullRequests", "issues", "releases"];
  const automationFilteredCount = [...activitySignals, "workflowRuns"].reduce(
    (sum, name) => sum + (signals[name]?.filteredAutomation ?? []).reduce((n, item) => n + item.count, 0),
    0,
  );

  const allHumanEvents = activitySignals.flatMap((name) => humanEvents(signals[name]))
    .filter((event) => {
      const timestamp = Date.parse(event.date ?? "");
      return Number.isFinite(timestamp) && timestamp >= since && timestamp <= now;
    });
  const availableActivitySources = activitySignals.filter((name) => signals[name]?.available === true);
  const activityAvailable = availableActivitySources.length > 0;
  const activitySourceCoverage = availableActivitySources.length / activitySignals.length;

  const components = {};
  const addComponent = (name, available, score, reason = null, effectiveWeight = weights[name]) => {
    components[name] = available
      ? { available: true, score: Math.round(Math.max(0, Math.min(100, score))), weight: effectiveWeight }
      : { available: false, score: null, weight: weights[name], reason: reason ?? "signal_unavailable" };
  };

  if (activityAvailable) {
    const timestamps = allHumanEvents.map((event) => Date.parse(event.date));
    const lastActivity = timestamps.length ? Math.max(...timestamps) : null;
    const daysSinceActivity = lastActivity == null ? null : (now - lastActivity) / (24 * 60 * 60 * 1000);
    const recencyScore = daysSinceActivity == null
      ? 0
      : Math.max(0, 100 * (1 - daysSinceActivity / windowDays));
    const activeDays = new Set(timestamps.map((timestamp) => new Date(timestamp).toISOString().slice(0, 10))).size;
    const expectedActiveDays = Math.max(1, windowDays * 0.2);
    addComponent("recency", true, recencyScore, null, weights.recency * activitySourceCoverage);
    addComponent("regularity", true, countScore(activeDays, expectedActiveDays), null,
      weights.regularity * activitySourceCoverage);
  } else {
    addComponent("recency", false, null, "no_activity_sources_available");
    addComponent("regularity", false, null, "no_activity_sources_available");
  }

  const commits = humanEvents(signals.commits);
  addComponent("meaningful", signals.commits?.available === true,
    countScore(commits.length, 10), signals.commits?.reason);

  const availableIssuePrSources = [signals.issues, signals.pullRequests]
    .filter((signal) => signal?.available === true).length;
  const issuePrAvailable = availableIssuePrSources > 0;
  const issuePrCount = humanEvents(signals.issues).length + humanEvents(signals.pullRequests).length;
  addComponent("issuesAndPullRequests", issuePrAvailable,
    countScore(issuePrCount, 5), signals.issues?.reason ?? signals.pullRequests?.reason,
    weights.issuesAndPullRequests * (availableIssuePrSources / 2));

  const releasesAvailable = signals.releases?.available === true;
  addComponent("releases", releasesAvailable,
    countScore(humanEvents(signals.releases).length, 2), signals.releases?.reason);

  const workflowRuns = humanEvents(signals.workflowRuns);
  const ciAvailable = signals.workflowRuns?.available === true && workflowRuns.length > 0;
  if (ciAvailable) {
    const completed = workflowRuns.filter((run) => run.conclusion && run.conclusion !== "cancelled");
    const successful = completed.filter((run) => ["success", "neutral", "skipped"].includes(run.conclusion));
    addComponent("ciHealth", completed.length > 0, completed.length ? (successful.length / completed.length) * 100 : null,
      "no_completed_workflow_runs");
  } else {
    addComponent("ciHealth", false, null,
      signals.workflowRuns?.available === true ? "no_workflow_runs_in_window" : signals.workflowRuns?.reason);
  }

  const availableComponents = Object.entries(components).filter(([, component]) => component.available);
  const totalWeight = Object.values(weights).reduce((sum, value) => sum + value, 0);
  const availableWeight = availableComponents.reduce((sum, [, component]) => sum + component.weight, 0);
  const weightedScore = availableWeight > 0
    ? availableComponents.reduce((sum, [, component]) => sum + component.score * component.weight, 0) / availableWeight
    : null;
  const coveragePercent = Math.round((availableWeight / totalWeight) * 100);
  const confidence = coveragePercent >= 80 ? "HIGH" : coveragePercent >= 55 ? "MEDIUM" : "LOW";

  return {
    activityScore: weightedScore == null ? null : Math.round(weightedScore),
    confidence,
    coverage: {
      percent: coveragePercent,
      availableComponents: availableComponents.map(([name]) => name),
      missingComponents: Object.entries(components).filter(([, component]) => !component.available)
        .map(([name, component]) => ({ name, reason: component.reason })),
      availableSignals: Object.entries(signals).filter(([, signal]) => signal?.available === true)
        .map(([name]) => name),
      unavailableSignals: Object.entries(signals).filter(([, signal]) => signal?.available !== true)
        .map(([name, signal]) => ({ name, reason: signal?.reason ?? "not_collected" })),
    },
    components,
    counts: {
      humanEvents: allHumanEvents.length,
      commits: commits.length,
      issues: humanEvents(signals.issues).length,
      pullRequests: humanEvents(signals.pullRequests).length,
      releases: humanEvents(signals.releases).length,
      workflowRuns: workflowRuns.length,
      automationFiltered: automationFilteredCount,
    },
    windowDays,
  };
}
