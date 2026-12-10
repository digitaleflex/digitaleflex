# Portfolio Activity Scoring

## Purpose

The Activity Score measures observable repository activity. It is not a strategic-priority score and must not be used as a proxy for business value, roadmap importance, or project quality.

Individual activity collection is restricted to public repositories. Private repositories remain limited to privacy-safe aggregate metrics.

## Default weights

| Component | Weight | Normalization |
|---|---:|---|
| Recency | 25% | 100 × (1 - daysSinceLastHumanEvent / windowDays), bounded to 0–100 |
| Regularity | 25% | Active calendar days divided by 20% of the configured window, bounded to 0–100 |
| Meaningful contributions | 20% | Human-authored commits; 10 commits saturate the component |
| Issues and pull requests | 10% | Human-authored issue and PR creations; 5 items saturate the component |
| Releases | 10% | Human-authored releases; 2 releases saturate the component |
| CI health | 10% | Successful completed runs divided by completed non-cancelled runs |

Weights are configurable. Unknown weight names, negative weights, non-finite weights, and an all-zero configuration are rejected.

## Missing signals and confidence

A signal that cannot be accessed is marked unavailable with a reason. It is not converted into a zero score.

The total score is the weighted average of available components only. Component weights are reduced when the underlying data source is only partially available:
- Recency and regularity use the fraction of available activity sources (commits, PRs, issues, releases).
- Issues/PRs use the fraction of those two endpoints that were accessible.
- Missing CI runs do not create a zero CI-health score; the component is marked unavailable.

Coverage is the percentage of configured weight supported by available data:
- HIGH: at least 80%
- MEDIUM: 55% to 79%
- LOW: below 55%

If no component can be calculated, the Activity Score is null, not zero.

## Automation filtering

The collector excludes GitHub actors whose account type is Bot, logins ending in [bot] or containing github-actions, explicitly ignored actors, scheduled workflow events from human-activity calculations, and generated README, metrics-refresh, generated-content, and automated-sync messages matching the default patterns.

The collector returns aggregated filteredAutomation counters by actor and reason for auditability. Workflow runs are retained for CI-health calculations even when the actor is a bot or the run was scheduled.

## Collection behavior

The collector uses configurable windows and follows GitHub pagination links. It retries rate limits, transient server errors, and network failures. Permission gaps and unavailable endpoints are represented as unavailable signals. It does not return raw commit messages or raw issue/PR bodies in the scoring result.

Signals collected: commits, pull requests, issues (excluding pull requests returned by the issues endpoint), releases, and workflow runs.

API collection failures do not become zero-valued activity. The score and confidence are returned separately with component-level availability and data coverage.