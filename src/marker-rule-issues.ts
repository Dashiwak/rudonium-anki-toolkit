// SPDX-License-Identifier: GPL-3.0-only
import type { MarkerRuleIssue } from './marker-rule-parser'

/** Relate an unparsed ID to its marked table/block, even when the broken header is
 * several lines above it. A row-specific diagnostic takes priority within a table. */
export function markerIssueAt(ranges: readonly [number, number][], issues: readonly MarkerRuleIssue[]) {
    const groups = new Map<number, MarkerRuleIssue[]>()
    function owner(offset: number) {
        let low = 0, high = ranges.length
        while (low < high) {
            const middle = Math.floor((low + high) / 2)
            if (ranges[middle][1] <= offset) low = middle + 1
            else high = middle
        }
        return ranges[low]?.[0] <= offset ? low : -1
    }
    for (const issue of issues) {
        const index = owner(issue.start)
        const group = groups.get(index)
        if (group) group.push(issue)
        else if (index >= 0) groups.set(index, [issue])
    }
    return (offset: number): MarkerRuleIssue | undefined => {
        const group = groups.get(owner(offset))
        if (!group || group.length === 1) return group?.[0]
        let low = 0, high = group.length
        while (low < high) {
            const middle = Math.floor((low + high) / 2)
            if (group[middle].end <= offset) low = middle + 1
            else high = middle
        }
        return group[low]?.start <= offset ? group[low] : group[0]
    }
}
