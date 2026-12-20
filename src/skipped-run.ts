/*! SPDX-License-Identifier: GPL-3.0-only */
import type { SyncIssueKind } from './sync-outcome'

export interface SkippedRunRecord {
    key: string
    kind: SyncIssueKind
    id?: number
    path?: string
    line?: number
    endLine?: number
    markerLine?: number
    label?: string
    deck?: string
}

export interface SkippedRun {
    profile?: string
    total: number
    records: readonly SkippedRunRecord[]
}

/** Inventory gate results may include a failed read as well as a verified Anki-only note. */
export interface RemoteSkips {
    ids: ReadonlySet<number>
    readIds: ReadonlySet<number>
    ankiOnlyIds?: ReadonlySet<number>
    profile: string
    deck: string
}

export class SkippedRunBuilder {
    private readonly notes = new Set<string>()
    private readonly byKind = new Map<SyncIssueKind, Map<string, SkippedRunRecord>>()

    add(kind: SyncIssueKind, source: Omit<SkippedRunRecord, 'key' | 'kind'>, startColumn = 0): void {
        const key = source.id === undefined
            ? JSON.stringify(['source', source.path, source.line, startColumn])
            : JSON.stringify(['id', source.id])
        let rows = this.byKind.get(kind)
        if (!rows) this.byKind.set(kind, rows = new Map<string, SkippedRunRecord>())
        const previous = rows.get(key)
        // Prefer a concrete source over an ID-only inventory entry for the same note.
        if (!previous || !previous.path && source.path || previous.path === source.path && !previous.line && source.line) {
            rows.set(key, { ...source, key, kind })
        }
        this.notes.add(key)
    }

    addRemote(remote: RemoteSkips | undefined): void {
        if (!remote) return
        for (const id of remote.ids) {
            const source = { id, deck: remote.deck }
            if (remote.readIds.has(id)) this.add('ankiRead', source)
            if (remote.ankiOnlyIds?.has(id) ?? !remote.readIds.has(id)) this.add('ankiOnly', source)
        }
    }

    snapshot(profile?: string): SkippedRun {
        return { profile, total: this.notes.size, records: Array.from(this.byKind.values()).flatMap(rows => Array.from(rows.values())) }
    }
}
