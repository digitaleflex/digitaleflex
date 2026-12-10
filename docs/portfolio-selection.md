# Hybrid Project Selection

## Precedence

1. Manual exclusion always wins.
2. Manual pins are always selected, even with low or missing activity data.
3. Automatic ranking fills only the remaining feature slots.

Manual pins can exceed maxFeatured. They are never silently displaced; the result reports capacityExceeded and manualPinOverflow so the configuration can be corrected.

## Automatic ranking

Eligible public repositories require an Activity Score and HIGH or MEDIUM confidence. Ranking is deterministic:

1. Activity Score descending.
2. Confidence (HIGH before MEDIUM).
3. Lifecycle (ACTIVE, MAINTENANCE, COOLING, DORMANT, UNKNOWN, ARCHIVED).
4. Repository full_name lexicographically.

Strategic Priority is carried as separate metadata and is not added to, or substituted for, Activity Score.

## Configuration

mode defaults to hybrid; maxFeatured defaults to 6; manual.pinned and manual.excluded default to empty arrays. Manual strategic priorities and curated descriptions are keyed by public repository full_name.

## Privacy

Only public repositories are considered. Private repositories are excluded without exposing their names, IDs, descriptions, activity, lifecycle, or exact count. Unknown manual references are counted without echoing their names.

## Decision reporting

Every public repository receives a decision with selected status, source (manual or automatic), reason, Activity Score, confidence, lifecycle, separate strategic priority, and curated description when configured.