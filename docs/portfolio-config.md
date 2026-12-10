# Portfolio Strategy Configuration

## File

The portfolio policy lives in config/projects.yml. The configuration supports project categories. The example uses only public repository references and contains no secrets.

## Supported YAML subset

The loader accepts indentation-based mappings, scalar values, block sequences, empty [] and {}, comments, quoted strings, booleans, null and numbers. Indentation must use two spaces. Duplicate keys, tabs, YAML anchors, aliases, tags, block scalars and non-empty inline arrays/maps are rejected with line/path errors. This intentionally restricted subset keeps the configuration predictable and testable without a live GitHub API.

## Defaults

- selection.mode: hybrid
- selection.max_featured: 6
- visibility.mode: both
- visibility.public_repositories: individual
- visibility.private_repositories: aggregate_only
- visibility.private_min_group_size: 5
- activity.window_days: 30
- activity.dormant_after_days: 90
- charts.enabled: true
- charts.activity_window_days: 90
- charts.snapshot_retention_days: 365

## Validation

Unknown keys and unsupported enum values fail. Duplicate list entries fail. A repository both pinned and excluded produces a warning; exclusion wins. When a public repository inventory is supplied, unknown manual references produce actionable path-specific warnings without echoing the unknown name.

Private repository identifiers must never be placed in this file. Private projects are aggregate-only.

## Normalized model

The loader maps YAML snake_case fields into the internal camelCase model used by the activity, lifecycle, privacy and selection engines. Configuration tests run with local strings and do not call GitHub.