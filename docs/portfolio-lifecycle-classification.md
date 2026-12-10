# Project Lifecycle Classification

Lifecycle classification describes the operational state of a public repository. It is separate from strategic priority.

| State | Meaning |
|---|---|
| ACTIVE | Activity Score meets or exceeds the active threshold with sufficient evidence. |
| COOLING | Activity is below the active threshold, but evidence is insufficient to call the repository dormant or maintenance-only. |
| DORMANT | Human activity is below the dormant threshold across a sufficiently long, high-confidence observation window. |
| MAINTENANCE | Low commit volume exists alongside human issue, pull-request, or release activity. |
| ARCHIVED | GitHub marks the repository as archived. |
| UNKNOWN | Activity data is missing, low-confidence, or below the required coverage. |

## Default thresholds

- ACTIVE: Activity Score >= 60.
- DORMANT: Activity Score < 15, HIGH confidence, at least 80% coverage, observation window >= 90 days, and estimated time since the last human activity >= 90 days.
- MAINTENANCE: no more than 2 human commits and at least one human issue, pull request, or release signal, provided ACTIVE has not already matched.
- Otherwise: COOLING.

All thresholds are configurable. Boundary comparisons are deterministic.

## Safety rules

- Archived status takes precedence over activity evidence.
- Missing data or LOW confidence produces UNKNOWN.
- Lack of commits alone cannot produce DORMANT; the classifier considers human activity across commits, issues, pull requests, and releases.
- CI runs alone do not count as human maintenance activity.
- Individual lifecycle classification is restricted to public repositories. Private repositories remain aggregate-only.
- Manual strategic priority is passed through as separate metadata and never changes lifecycle state.

## Batch behavior

`classifyPortfolio` returns one result per input public repository. Missing activity produces UNKNOWN. A malformed public repository produces UNKNOWN with an explicit classificationError object rather than silently disappearing. Private repositories are rejected at the batch boundary; their individual lifecycle and identity must not enter public portfolio output.