// SPDX-License-Identifier: GPL-3.0-only
/**
 * Сохраняет сведения о результате каждой операции синхронизации. При чтении учитывайте строки
 * старых версий и то, какие значения удалось подтвердить при записи.
 */
import type MyPlugin from '../main'
import type { ExportCardIssue } from './card-export-diagnostics'

/** One skipped note can have both a block diagnostic and an ID diagnostic. */
export function exportIssueHistory(path: string, issues: readonly ExportCardIssue[],
    describe: (issue: ExportCardIssue) => string): Omit<SyncHistoryChange, 'mode' | 'profile'>[] {
    const groups = new Map<string, { noteId?: number; action: 'skip' | 'unknown'; messages: Set<string> }>()
    for (const issue of issues) {
        const action = issue.code === 'unconfirmed-response' ? 'unknown' : 'skip'
        const location = (issue.source?.line ?? issue.line) + ':' + (issue.source?.startColumn ?? 0)
        const key = action + ':' + (issue.id === undefined ? location : issue.id)
        let group = groups.get(key)
        if (!group) {
            group = { noteId: issue.id, action, messages: new Set() }
            groups.set(key, group)
        }
        group.messages.add(describe(issue))
    }
    return Array.from(groups.values(), ({ noteId, action, messages }) =>
        ({ path, noteId, action, direction: 'to-anki', detail: Array.from(messages).join('\n') }))
}

const actions = ['add', 'edit', 'delete', 'move', 'tags', 'suspend', 'unsuspend', 'link', 'unlink', 'skip', 'error', 'unknown', 'normalize', 'cleanup', 'media', 'id-date', 'check'] as const
const directions = ['to-anki', 'to-obsidian', 'local', 'none'] as const

export interface SyncHistoryField {
    name: string
    before?: string
    after?: string
}

/** Receipts are created only at a verified write site. Display text in older logs
 * may be shortened, translated or formatted; it is never treated as an undo script. */
export type HistoryUndo =
    | { kind: 'fields'; model: string }
    | { kind: 'tags'; model: string; added: string[]; removed: string[] }
    | { kind: 'markdown'; before: string; after: string }

export interface SyncHistoryChange {
    undo?: HistoryUndo
    mode: 'one-way' | 'two-way'
    direction: typeof directions[number]
    action: typeof actions[number]
    path: string
    noteId?: number
    profile?: string
    title?: string
    fields?: readonly SyncHistoryField[]
    detail?: string
}

export interface SyncHistoryRow extends SyncHistoryChange {
    at: string
    operationId?: string
    undoState?: 'pending' | 'done'
    compact?: boolean
    omittedFields?: number
}

interface Snapshot {
    version: 1
    revision: number
    rows: SyncHistoryRow[]
}

export const syncHistoryLimit = 1000
export const maximumHistoryLimit = 10000
export function historyRetention(plugin: MyPlugin): number {
    const value = plugin.settings.SYNC_CHANGE_HISTORY_LIMIT
    return Number.isSafeInteger(value) && value >= 1 && value <= maximumHistoryLimit ? value : syncHistoryLimit
}
const byteBudget = 1024 * 1024
const fieldLimit = 32
const encoder = new TextEncoder()
const queues = new WeakMap<MyPlugin, Promise<unknown>>()
const failed = new WeakSet<MyPlugin>()
const batches = new WeakMap<MyPlugin, { rows: SyncHistoryRow[]; done: Promise<void> }>()

export function syncHistoryEnabled(plugin: MyPlugin): boolean {
    return plugin.settings.SYNC_CHANGE_HISTORY === true
}

export function syncHistoryWriteFailed(plugin: MyPlugin): boolean {
    return failed.has(plugin)
}

function clip(value: string, limit: number): string {
    if (value.length <= limit) return value
    const prefix = value.slice(0, limit - 1)
    return prefix.replace(/[\uD800-\uDBFF]$/u, '') + '…'
}

function snapshot(change: SyncHistoryChange, at: string): SyncHistoryRow {
    const fields = change.fields?.slice(0, fieldLimit).map(({ name, before, after }) => ({
        name: clip(name, 256),
        before: before === undefined ? undefined : clip(before, 2048),
        after: after === undefined ? undefined : clip(after, 2048),
    }))
    // Clipping is appropriate for display only. Drop the receipt if any part of
    // its identity or field payload cannot be stored verbatim.
    const complete = change.path.length <= 2048 && change.profile && change.profile.length <= 256 &&
        change.noteId && fields?.length === change.fields?.length && fields?.every((field, i) => {
            const original = change.fields![i]
            return field.name === original.name && field.before === original.before && field.after === original.after
        })
    const undo = complete && validUndo(change.undo) && (change.undo.kind !== 'fields' ||
        fields.every(field => field.before !== undefined && field.after !== undefined)) ? structuredClone(change.undo) : undefined
    return {
        undo, at, mode: change.mode, direction: change.direction, action: change.action,
        path: clip(change.path, 2048), noteId: Number.isSafeInteger(change.noteId) && change.noteId > 0 ? change.noteId : undefined,
        profile: change.profile && clip(change.profile, 256),
        title: change.title && clip(change.title, 256),
        detail: change.detail && clip(change.detail, 1024),
        fields, omittedFields: change.fields && change.fields.length > fieldLimit ? change.fields.length - fieldLimit : undefined,
    }
}

function inOrder<T>(plugin: MyPlugin, run: () => Promise<T>): Promise<T> {
    const prior = queues.get(plugin)
    const current = (prior?.catch(() => {}) ?? Promise.resolve()).then(run)
    queues.set(plugin, current)
    return current.finally(() => {
        if (queues.get(plugin) === current) queues.delete(plugin)
    })
}

function historyPath(plugin: MyPlugin, slot: number): string {
    const dir = plugin.manifest.dir ?? `${plugin.app.vault.configDir}/plugins/${plugin.manifest.id}`
    return `${dir}/sync-change-history.json.${slot}`
}

function validUndo(value: unknown): value is HistoryUndo {
    if (!value || typeof value !== 'object') return false
    const data = value as HistoryUndo
    if (data.kind === 'markdown') return typeof data.before === 'string' && typeof data.after === 'string' &&
        !!data.before && !!data.after && data.before !== data.after && data.before.length <= 8192 && data.after.length <= 8192
    if ((data.kind !== 'tags' && data.kind !== 'fields') || typeof data.model !== 'string' ||
        !data.model || data.model.length > 256) return false
    if (data.kind === 'fields') return true
    const tags = (v: unknown): v is string[] => Array.isArray(v) && v.length <= 256 &&
        v.every(tag => typeof tag === 'string' && tag.length <= 256 && /^\S+$/u.test(tag))
    return tags(data.added) && tags(data.removed) && Boolean(data.added.length) !== Boolean(data.removed.length)
}

function validRow(raw: unknown): raw is SyncHistoryRow {
    if (!raw || typeof raw !== 'object') return false
    const row = raw as SyncHistoryRow
    const optional = (value: unknown) => value === undefined || typeof value === 'string'
    return typeof row.at === 'string' && Number.isFinite(Date.parse(row.at)) &&
        (row.mode === 'one-way' || row.mode === 'two-way') && actions.includes(row.action) &&
        directions.includes(row.direction) && typeof row.path === 'string' &&
        optional(row.operationId) && (row.undo === undefined || validUndo(row.undo)) &&
        (row.undoState === undefined || row.undoState === 'pending' || row.undoState === 'done') &&
        optional(row.profile) && optional(row.title) && optional(row.detail) &&
        (row.noteId === undefined || Number.isSafeInteger(row.noteId) && row.noteId > 0) &&
        (row.omittedFields === undefined || Number.isSafeInteger(row.omittedFields) && row.omittedFields > 0) &&
        (row.fields === undefined || Array.isArray(row.fields) && row.fields.length <= fieldLimit &&
            row.fields.every((field: unknown) => field !== null && typeof field === 'object' &&
                'name' in field && typeof field.name === 'string' &&
                (!('before' in field) || optional(field.before)) && (!('after' in field) || optional(field.after))))
}

async function load(plugin: MyPlugin, allowCorrupt = false): Promise<Snapshot> {
    const adapter = plugin.app.vault.adapter
    let latest: Snapshot = { version: 1, revision: 0, rows: [] }
    let found = false
    for (const slot of [0, 1]) {
        const path = historyPath(plugin, slot)
        if (!await adapter.exists(path)) continue
        found = true
        const bytes = await adapter.read(path)
        if (bytes.length > 16 * byteBudget) continue
        let candidate: Snapshot
        try { candidate = JSON.parse(bytes) as Snapshot } catch { continue }
        if (candidate?.version === 1 && Number.isSafeInteger(candidate.revision) && candidate.revision % 2 === slot &&
            candidate.revision > latest.revision && Array.isArray(candidate.rows) && candidate.rows.length <= maximumHistoryLimit &&
            candidate.rows.every(validRow)) latest = candidate
    }
    if (found && !latest.revision && !allowCorrupt) throw new Error('Cannot read the sync change history.')
    return latest
}

// Reserve one summary per requested operation. Older entries can lose their large
// before/after values without disappearing from the user's count or search results.
function trim(rows: SyncHistoryRow[], limit: number): SyncHistoryRow[] {
    const selected = rows.slice(-limit)
    const summaries = selected.map(row => {
        const { fields, undo, omittedFields, ...core } = row
        return { ...core, title: core.title && clip(core.title, 100), path: clip(core.path, 256),
            detail: undefined, compact: true }
    })
    const size = (row: SyncHistoryRow) => encoder.encode(JSON.stringify(row)).length + 1
    let available = Math.max(byteBudget, limit * 1024) - 128 - summaries.reduce((sum, row) => sum + size(row), 0)
    for (let i = selected.length - 1; i >= 0; --i) {
        const extra = size(selected[i]) - size(summaries[i])
        if (extra <= available) available -= extra
        else selected[i] = summaries[i]
    }
    return selected
}

async function saveRows(plugin: MyPlugin, previous: Snapshot, rows: SyncHistoryRow[]): Promise<Snapshot> {
    const next: Snapshot = { version: 1, revision: previous.revision + 1, rows: trim(rows, historyRetention(plugin)) }
    await plugin.app.vault.adapter.write(historyPath(plugin, next.revision % 2), JSON.stringify(next))
    return next
}

export function setHistoryRetention(plugin: MyPlugin, limit: number): Promise<void> {
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > maximumHistoryLimit) throw new RangeError('Invalid history limit')
    batches.delete(plugin)
    return inOrder(plugin, async () => {
        const old = plugin.settings.SYNC_CHANGE_HISTORY_LIMIT
        const previous = await load(plugin)
        const currentLimit = historyRetention(plugin)
        // A previous trim may have failed after its smaller setting reached disk.
        // Finish that trim before a larger limit can expose the discarded rows.
        if (limit > currentLimit && previous.rows.length > currentLimit) {
            await saveRows(plugin, previous, previous.rows.slice(-currentLimit))
        }
        plugin.settings.SYNC_CHANGE_HISTORY_LIMIT = limit
        try { await plugin.saveAllData() } catch (error) {
            plugin.settings.SYNC_CHANGE_HISTORY_LIMIT = old
            throw error
        }
        if (limit <= currentLimit && previous.rows.length > limit) await saveRows(plugin, previous, previous.rows)
    })
}

/** Serialize undo with reads, appends, resizing and clearing. The caller writes
 * a durable intent immediately before changing Anki/Markdown. On retry it can
 * distinguish an interrupted acknowledgement from an unrelated earlier edit. */
export function undoHistoryOperation(plugin: MyPlugin, id: string, apply: (row: SyncHistoryRow,
    markPending: () => Promise<void>) => Promise<void>): Promise<void> {
    batches.delete(plugin)
    return inOrder(plugin, async () => {
        let previous = await load(plugin)
        const row = previous.rows.slice(-historyRetention(plugin)).find(entry => entry.operationId === id)
        if (!row?.undo || row.undoState === 'done') throw new Error('Undo unavailable / Отмена недоступна')
        const mark = async (state: 'pending' | 'done') => {
            const updated = previous.rows.map(entry => entry.operationId === id ? { ...entry, undoState: state } : entry)
            previous = await saveRows(plugin, previous, updated)
        }
        await apply(row, async () => {
            if (row.undoState !== 'pending') await mark('pending')
        })
        await mark('done')
    })
}

export function recordSyncChanges(plugin: MyPlugin, changes: readonly SyncHistoryChange[]): Promise<void> {
    if (!syncHistoryEnabled(plugin) || !changes.length) return Promise.resolve()
    const at = new Date().toISOString()
    const limit = historyRetention(plugin)
    const rows = changes.slice(-limit).map(change => snapshot(change, at))
    const pending = batches.get(plugin)
    if (pending) {
        pending.rows = pending.rows.slice(Math.max(0, pending.rows.length + rows.length - limit)).concat(rows)
        return pending.done
    }
    const batch = { rows, done: Promise.resolve() }
    batches.set(plugin, batch)
    batch.done = inOrder(plugin, async () => {
        if (batches.get(plugin) === batch) batches.delete(plugin)
        if (!syncHistoryEnabled(plugin)) return
        const previous = await load(plugin)
        const additions = batch.rows.map((row, i) => ({ ...row, operationId: `${row.at}/${previous.revision + 1}/${i}` }))
        await saveRows(plugin, previous, previous.rows.concat(additions))
    }).catch(() => { failed.add(plugin) })
    return batch.done
}

export function readSyncChanges(plugin: MyPlugin): Promise<SyncHistoryRow[]> {
    batches.delete(plugin)
    return inOrder(plugin, async () => (await load(plugin)).rows.slice(-historyRetention(plugin)).reverse())
}

export function clearSyncChanges(plugin: MyPlugin): Promise<void> {
    batches.delete(plugin)
    return inOrder(plugin, async () => {
        const adapter = plugin.app.vault.adapter
        // If deletion fails halfway, the last committed revision must still win.
        const newestSlot = (await load(plugin, true)).revision % 2
        for (const slot of [1 - newestSlot, newestSlot]) {
            const path = historyPath(plugin, slot)
            if (await adapter.exists(path)) await adapter.remove(path)
        }
        failed.delete(plugin)
    })
}
