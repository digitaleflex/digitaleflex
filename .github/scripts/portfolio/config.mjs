const DEFAULTS = Object.freeze({
  version: 1,
  selection: {
    mode: "hybrid",
    maxFeatured: 6,
    manual: { pinned: [], excluded: [], strategicPriorities: {}, descriptions: {} },
  },
  visibility: {
    mode: "both",
    publicRepositories: "individual",
    privateRepositories: "aggregate_only",
    privateMinGroupSize: 5,
  },
  activity: {
    windowDays: 30,
    dormantAfterDays: 90,
    weights: {
      recency: 25,
      regularity: 25,
      meaningful: 20,
      issuesAndPullRequests: 10,
      releases: 10,
      ciHealth: 10,
    },
  },
  charts: { enabled: true, activityWindowDays: 90, snapshotRetentionDays: 365 },
});

const TOP_LEVEL_KEYS = new Set(["version", "selection", "visibility", "activity", "categories", "charts"]);
const WEIGHT_KEYS = new Set([
  "recency", "regularity", "meaningful", "issues_and_pull_requests", "releases", "ci_health",
]);

function fail(path, message) {
  throw new Error(`Invalid portfolio config at ${path}: ${message}`);
}

function stripComment(text) {
  let quote = null;
  let escaped = false;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (escaped) { escaped = false; continue; }
    if (char === "\\" && quote === '"') { escaped = true; continue; }
    if ((char === '"' || char === "'") && (!quote || quote === char)) {
      quote = quote ? null : char;
      continue;
    }
    if (char === "#" && !quote && (index === 0 || /\s/.test(text[index - 1]))) {
      return text.slice(0, index).trimEnd();
    }
  }
  return text.trimEnd();
}

function parseScalar(raw, path, line) {
  const value = raw.trim();
  if (value === "[]") return [];
  if (value === "{}") return {};
  if (value === "true") return true;
  if (value === "false") return false;
  if (value === "null" || value === "~") return null;
  if (/^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(value)) return Number(value);
  if (value.startsWith('"')) {
    try { return JSON.parse(value); } catch { fail(`line ${line} (${path})`, "invalid double-quoted string"); }
  }
  if (value.startsWith("'")) {
    if (!value.endsWith("'") || value.length < 2) fail(`line ${line} (${path})`, "unterminated single-quoted string");
    return value.slice(1, -1).replace(/''/g, "'");
  }
  if (/^[&*!|>]/.test(value)) {
    fail(`line ${line} (${path})`, "YAML anchors, aliases, tags and block scalars are not supported");
  }
  if (/^[\[{]/.test(value)) {
    fail(`line ${line} (${path})`, "only empty inline arrays and maps are supported; use indented YAML blocks");
  }
  return value;
}

function parseKey(raw, path, line) {
  const value = raw.trim();
  if (!value) fail(`line ${line} (${path})`, "empty mapping key");
  if (value.startsWith('"')) {
    try { return JSON.parse(value); } catch { fail(`line ${line} (${path})`, "invalid quoted mapping key"); }
  }
  if (value.startsWith("'") && value.endsWith("'")) return value.slice(1, -1).replace(/''/g, "'");
  if (/\s/.test(value)) fail(`line ${line} (${path})`, "mapping keys cannot contain unquoted spaces");
  return value;
}

function parseBlock(lines, start, indent, path) {
  const sequence = lines[start].text.startsWith("- ");
  const result = sequence ? [] : {};
  let index = start;

  while (index < lines.length && lines[index].indent === indent) {
    const entry = lines[index];
    if (sequence) {
      if (!entry.text.startsWith("- ")) fail(`line ${entry.line} (${path})`, "cannot mix sequence items and mapping keys");
      const raw = entry.text.slice(2).trim();
      if (!raw) {
        const child = lines[index + 1];
        if (!child || child.indent <= indent) {
          result.push(null);
          index += 1;
        } else {
          if (child.indent !== indent + 2) fail(`line ${child.line} (${path}[${result.length}])`, "indentation must increase by two spaces");
          const [nested, next] = parseBlock(lines, index + 1, child.indent, `${path}[${result.length}]`);
          result.push(nested);
          index = next;
        }
      } else {
        result.push(parseScalar(raw, `${path}[${result.length}]`, entry.line));
        index += 1;
      }
    } else {
      if (entry.text.startsWith("- ")) fail(`line ${entry.line} (${path})`, "cannot mix mapping keys and sequence items");
      const separator = entry.text.indexOf(":");
      if (separator <= 0) fail(`line ${entry.line} (${path})`, "expected key: value");
      const key = parseKey(entry.text.slice(0, separator), path, entry.line);
      const childPath = path ? `${path}.${key}` : key;
      if (Object.hasOwn(result, key)) fail(childPath, "duplicate mapping key");
      const raw = entry.text.slice(separator + 1).trim();
      if (!raw) {
        const child = lines[index + 1];
        if (!child || child.indent <= indent) {
          result[key] = null;
          index += 1;
        } else {
          if (child.indent !== indent + 2) fail(`line ${child.line} (${childPath})`, "indentation must increase by two spaces");
          const [nested, next] = parseBlock(lines, index + 1, child.indent, childPath);
          result[key] = nested;
          index = next;
        }
      } else {
        result[key] = parseScalar(raw, childPath, entry.line);
        index += 1;
        if (index < lines.length && lines[index].indent > indent) {
          fail(`line ${lines[index].line} (${childPath})`, "unexpected nested value");
        }
      }
    }

    if (index < lines.length && lines[index].indent > indent) {
      fail(`line ${lines[index].line} (${path})`, "unexpected indentation");
    }
  }
  return [result, index];
}

export function parsePortfolioYaml(source) {
  if (typeof source !== "string") throw new TypeError("Portfolio YAML source must be a string");
  const lines = [];
  source.split(/\r?\n/).forEach((raw, offset) => {
    if (raw.includes("\t")) fail(`line ${offset + 1}`, "tabs are not allowed for indentation");
    const indent = raw.match(/^ */)[0].length;
    const text = stripComment(raw.slice(indent));
    if (!text.trim()) return;
    if (indent % 2 !== 0) fail(`line ${offset + 1}`, "indentation must use multiples of two spaces");
    lines.push({ indent, text, line: offset + 1 });
  });
  if (!lines.length) return {};
  if (lines[0].indent !== 0) fail(`line ${lines[0].line}`, "top-level values must start at column one");
  const [parsed, next] = parseBlock(lines, 0, 0, "");
  if (next !== lines.length) fail(`line ${lines[next].line}`, "unexpected trailing YAML content");
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) fail("root", "expected a YAML mapping");
  return parsed;
}

function assertObject(value, path) {
  if (!value || typeof value !== "object" || Array.isArray(value)) fail(path, "expected a mapping");
}
function assertKeys(value, allowed, path) {
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) fail(path ? `${path}.${key}` : key, "unsupported configuration key");
  }
}
function assertInteger(value, path, minimum = 0) {
  if (!Number.isInteger(value) || value < minimum) fail(path, `expected an integer >= ${minimum}`);
}
function assertStringArray(value, path) {
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string" || !item.trim())) {
    fail(path, "expected an array of non-empty strings");
  }
  const seen = new Set();
  value.forEach((item, index) => {
    if (seen.has(item)) fail(`${path}[${index}]`, "duplicate entry");
    seen.add(item);
  });
}
function assertStringMap(value, path, { priorities = false, maxLength = Infinity } = {}) {
  assertObject(value, path);
  Object.entries(value).forEach(([key, entry], index) => {
    const entryPath = `${path}[${index}]`;
    if (!key.trim() || typeof entry !== "string" || !entry.trim()) fail(entryPath, "expected a non-empty string");
    if (priorities && !["P0", "P1", "P2", "P3"].includes(entry)) fail(entryPath, "priority must be P0, P1, P2 or P3");
    if (entry.length > maxLength) fail(entryPath, `must not exceed ${maxLength} characters`);
  });
}

export function normalizePortfolioConfig(raw = {}, { knownPublicRepositories = null } = {}) {
  assertObject(raw, "root");
  assertKeys(raw, TOP_LEVEL_KEYS, "");
  const warnings = [];

  if (raw.version !== undefined && raw.version !== DEFAULTS.version) {
    fail("version", "only configuration version 1 is supported");
  }

  const selection = raw.selection ?? {};
  assertObject(selection, "selection");
  assertKeys(selection, new Set(["mode", "max_featured", "manual"]), "selection");
  const manual = selection.manual ?? {};
  assertObject(manual, "selection.manual");
  assertKeys(manual, new Set(["pinned", "excluded", "strategic_priorities", "descriptions"]), "selection.manual");

  const pinned = manual.pinned ?? [];
  const excluded = manual.excluded ?? [];
  assertStringArray(pinned, "selection.manual.pinned");
  assertStringArray(excluded, "selection.manual.excluded");
  const pinnedSet = new Set(pinned);
  excluded.forEach((name, index) => {
    if (pinnedSet.has(name)) {
      warnings.push({
        path: `selection.manual.excluded[${index}]`,
        code: "manual_pin_excluded",
        message: "This repository is both pinned and excluded; exclusion takes precedence.",
      });
    }
  });

  const strategicPriorities = manual.strategic_priorities ?? {};
  const descriptions = manual.descriptions ?? {};
  assertStringMap(strategicPriorities, "selection.manual.strategic_priorities", { priorities: true });
  assertStringMap(descriptions, "selection.manual.descriptions", { maxLength: 280 });

  const visibility = raw.visibility ?? {};
  assertObject(visibility, "visibility");
  assertKeys(visibility, new Set(["mode", "public_repositories", "private_repositories", "private_min_group_size"]), "visibility");
  const visibilityMode = visibility.mode ?? DEFAULTS.visibility.mode;
  const publicRepositories = visibility.public_repositories ?? DEFAULTS.visibility.publicRepositories;
  const privateRepositories = visibility.private_repositories ?? DEFAULTS.visibility.privateRepositories;
  const privateMinGroupSize = visibility.private_min_group_size ?? DEFAULTS.visibility.privateMinGroupSize;
  if (visibilityMode !== "both") fail("visibility.mode", 'expected "both"');
  if (publicRepositories !== "individual") fail("visibility.public_repositories", 'expected "individual"');
  if (privateRepositories !== "aggregate_only") fail("visibility.private_repositories", 'expected "aggregate_only"');
  assertInteger(privateMinGroupSize, "visibility.private_min_group_size", 5);

  const activity = raw.activity ?? {};
  assertObject(activity, "activity");
  assertKeys(activity, new Set(["window_days", "dormant_after_days", "weights"]), "activity");
  const weights = activity.weights ?? {};
  assertObject(weights, "activity.weights");
  assertKeys(weights, WEIGHT_KEYS, "activity.weights");
  const normalizedWeights = {
    recency: weights.recency ?? DEFAULTS.activity.weights.recency,
    regularity: weights.regularity ?? DEFAULTS.activity.weights.regularity,
    meaningful: weights.meaningful ?? DEFAULTS.activity.weights.meaningful,
    issuesAndPullRequests: weights.issues_and_pull_requests ?? DEFAULTS.activity.weights.issuesAndPullRequests,
    releases: weights.releases ?? DEFAULTS.activity.weights.releases,
    ciHealth: weights.ci_health ?? DEFAULTS.activity.weights.ciHealth,
  };
  for (const [key, value] of Object.entries(normalizedWeights)) {
    if (!Number.isFinite(value) || value < 0) fail(`activity.weights.${key}`, "expected a non-negative number");
  }
  if (Object.values(normalizedWeights).every((value) => value === 0)) {
    fail("activity.weights", "at least one weight must be greater than zero");
  }

  const categories = raw.categories ?? [];
  assertStringArray(categories, "categories");

  const charts = raw.charts ?? {};
  assertObject(charts, "charts");
  assertKeys(charts, new Set(["enabled", "activity_window_days", "snapshot_retention_days"]), "charts");
  const chartEnabled = charts.enabled ?? DEFAULTS.charts.enabled;
  if (typeof chartEnabled !== "boolean") fail("charts.enabled", "expected a boolean");

  const normalized = {
    version: DEFAULTS.version,
    selection: {
      mode: selection.mode ?? DEFAULTS.selection.mode,
      maxFeatured: selection.max_featured ?? DEFAULTS.selection.maxFeatured,
      manual: {
        pinned: [...pinned],
        excluded: [...excluded],
        strategicPriorities: { ...strategicPriorities },
        descriptions: { ...descriptions },
      },
    },
    visibility: {
      mode: visibilityMode,
      publicRepositories,
      privateRepositories,
      privateMinGroupSize,
    },
    activity: {
      windowDays: activity.window_days ?? DEFAULTS.activity.windowDays,
      dormantAfterDays: activity.dormant_after_days ?? DEFAULTS.activity.dormantAfterDays,
      weights: normalizedWeights,
    },
    categories: [...categories],
    charts: {
      enabled: chartEnabled,
      activityWindowDays: charts.activity_window_days ?? DEFAULTS.charts.activityWindowDays,
      snapshotRetentionDays: charts.snapshot_retention_days ?? DEFAULTS.charts.snapshotRetentionDays,
    },
    warnings,
  };

  if (normalized.selection.mode !== "hybrid") fail("selection.mode", 'expected "hybrid"');
  assertInteger(normalized.selection.maxFeatured, "selection.max_featured", 0);
  assertInteger(normalized.activity.windowDays, "activity.window_days", 1);
  assertInteger(normalized.activity.dormantAfterDays, "activity.dormant_after_days", 1);
  assertInteger(normalized.charts.activityWindowDays, "charts.activity_window_days", 1);
  assertInteger(normalized.charts.snapshotRetentionDays, "charts.snapshot_retention_days", 1);

  if (knownPublicRepositories) {
    const known = new Set(knownPublicRepositories);
    for (const [key, entries] of [["pinned", pinned], ["excluded", excluded]]) {
      entries.forEach((name, index) => {
        if (!known.has(name)) {
          warnings.push({
            path: `selection.manual.${key}[${index}]`,
            code: "unknown_repository_reference",
            message: "This reference does not match a discovered public repository.",
          });
        }
      });
    }
    Object.keys(strategicPriorities).forEach((name, index) => {
      if (!known.has(name)) warnings.push({
        path: `selection.manual.strategic_priorities[${index}]`,
        code: "unknown_repository_reference",
        message: "This reference does not match a discovered public repository.",
      });
    });
    Object.keys(descriptions).forEach((name, index) => {
      if (!known.has(name)) warnings.push({
        path: `selection.manual.descriptions[${index}]`,
        code: "unknown_repository_reference",
        message: "This reference does not match a discovered public repository.",
      });
    });
  }

  return normalized;
}

export function loadPortfolioConfig(source, options = {}) {
  if (source == null || source.trim?.() === "") return normalizePortfolioConfig({}, options);
  return normalizePortfolioConfig(parsePortfolioYaml(source), options);
}
