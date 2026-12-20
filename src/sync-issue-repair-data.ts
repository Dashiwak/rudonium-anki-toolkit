/*! SPDX-License-Identifier: GPL-3.0-only */
import { MarkdownView, TFile } from 'obsidian'
import type { ReviewModal } from './obsidian-navigation'
import type MyPlugin from '../main'
import type { AnkiRestoreEdits } from './anki-source-restore'
import type { CardPreviewCandidate } from './file'
import type { SyncIssueKind } from './sync-outcome'
import { uiFor } from './interface-language'
import { pageYamlClaims } from './page-frontmatter'
import { parseAnkiIdMarker } from './anki-id-marker'
import { findIdMarkers } from './duplicate-markers'
import { indexVaultIds } from './vault-id-index'
import { explicitNotePattern, type SeparatorRepair } from './card-format-presets'
import { escapeRegex } from './constants'
import { parsePortableMarkdown } from './portable-parser'
import { editorPreviewMetadata } from './card-preview-metadata'
import { scanProfileFreeSettings } from './sync-profiles'
import { settingToData } from './setting-to-data'
import { exportCardSourceDigest, inspectLinkedSeparators, suggestSeparatorSpacing, tableMarkerTokens } from './card-export-diagnostics'
import { sameEditorText } from './markdown-pipeline'
import { DuplicatePreflight } from './duplicate-preflight'
import { invoke, updateNoteFields } from './anki'
import { findOpenNotesForUpdate, readReviewedNoteSnapshots, snapshotFields, snapshotKey } from './anki-delta'
import type { NoteSnapshot } from './anki-delta'
import { confirmNoteSearch } from './note-existence'
import { hasPendingAnkiWrite, hasPendingBidirectionalWrite, withAnkiDeadline, withAnkiWriteDeadline } from './anki-transport'
import { requireExpectedAnkiProfile } from './anki-profile'

export interface RepairLocation {
    path: string
    line?: number
    endLine?: number
    markerLine?: number
    startColumn?: number
    endColumn?: number
    digest?: string
}

export interface SyncIssueRepairRequest {
    kind: SyncIssueKind
    primary?: boolean
    conflictChoice?: {
        field: string
        obsidian: string
        anki: string
        allowedSide?: 'obsidian' | 'anki'
        choose(side: 'obsidian' | 'anki'): void
    }
    origin?: 'audit' | 'export' | 'sync'
    id?: number
    profile?: string
    deck?: string
    signal?: AbortSignal
    sources?: readonly RepairLocation[]
    ankiIds?: readonly number[]
    fields?: readonly string[]
    detail?: string
    prefer?: 'anki' | 'obsidian'
    restore?: (profile: string, onRestored: () => void, signal: AbortSignal, onDismissed: () => void, parent?: ReviewModal, edits?: AnkiRestoreEdits) => void
    onMarkerRemoved?: (path: string, id: number) => void
    checkScope?: () => void
    /** Last synchronous check, only before an actual write (never after our own modify event). */
    beforeWrite?: () => void
    withWriteLock?: (run: () => Promise<void>) => Promise<void>
}

interface RepairBlock {
    start: number
    end: number
    location: RepairLocation
    value: string
    card?: CardPreviewCandidate
    wholeCard: boolean
    standaloneMarker?: boolean
    markerRemoval?: string
    spacing?: SeparatorRepair
    remove?: boolean
}

interface FileDraft {
    path: string
    file: TFile
    original: string
    blocks: RepairBlock[]
}

interface NoteDraft {
    id: number
    original: NoteSnapshot
    fields: Map<string, string>
}

export interface RepairDraft {
    files: FileDraft[]
    notes: NoteDraft[]
    unavailable: number[]
    unverified: number[]
    missing: number[]
    profile: string
    config: string
    /** Intended full file after a previously verified write. A subsequent edit can safely start here. */
    appliedFiles: Map<string, string>
    appliedNotes: Map<number, string>
}

function settingsKey(plugin: MyPlugin): string {
    return JSON.stringify([scanProfileFreeSettings(plugin.settings), plugin.settings.ACTIVE_SYNC_FOLDER_PROFILE,
        plugin.settings.SYNC_FOLDER_PROFILES, plugin.fields_dict])
}

function moved(plugin: MyPlugin, path: string): Error {
    return new Error(path + ' · ' + uiFor(plugin.settings)('The source has changed. Reopen the issue.', 'Источник изменился. Откройте ошибку повторно.'))
}

const positiveId = (id: number) => Number.isSafeInteger(id) && id > 0

export function repairBlockRange(text: string, location: RepairLocation, id: number | undefined, cards: readonly CardPreviewCandidate[],
    syntax: MyPlugin['settings']['Syntax']): { start: number; end: number; card?: CardPreviewCandidate; wholeCard: boolean } | undefined {
    const lines = [...text.matchAll(/[^\n]*\n|[^\n]+$/g)].map(match => ({
        start: match.index, end: match.index + match[0].replace(/[\r\n]+$/, '').length,
    }))
    const row = location.line ?? location.markerLine
    if (!row || !Number.isInteger(row)) return
    const first = lines[row - 1], last = lines[(location.endLine ?? row) - 1]
    if (!first || !last) return
    const start = first.start + (location.startColumn ?? 0), end = location.endColumn === undefined ? last.end : last.start + location.endColumn
    if (start < first.start || start > first.end || end < last.start || end > last.end || end < start) return
    const anchor = lines[(location.markerLine ?? row) - 1]
    if (!anchor) return
    const matching = cards.filter(card => (id === undefined || card.identifier === id) &&
        (card.start <= start && card.end >= end || card.start < anchor.end && card.end > anchor.start ||
         card.start >= start && card.end <= end))
    const card = matching.length === 1 ? matching[0] : undefined
    if (location.digest && location.digest !== exportCardSourceDigest(text.slice(start, end))) return
    const pinned = !!location.digest || location.startColumn !== undefined || location.endColumn !== undefined
    const explicit = explicitNotePattern(escapeRegex(syntax['Begin Note'] || 'START'), escapeRegex(syntax['End Note'] || 'END'))
    for (const match of text.matchAll(explicit)) {
        const finish = match.index + match[0].length
        if (match.index <= anchor.start && anchor.start < finish && (!pinned || (match.index === start && finish === end))) {
            return { start: match.index, end: finish, card, wholeCard: true }
        }
    }
    if (pinned) return { start, end, card, wholeCard: !!card && card.start === start && card.end === end }
    if (card && (id === undefined || card.identifier === id)) {
        // A YAML ID or separate ID line may lie outside the parsed question and answer.
        if (location.markerLine !== undefined && (anchor.end < card.start || anchor.start > card.end)) return { start, end, card, wholeCard: false }
        return { start: card.start, end: card.end, card, wholeCard: true }
    }
    return { start, end, wholeCard: false }
}

function markerReplacement(block: RepairBlock, id?: number): string | undefined {
    if (block.markerRemoval !== undefined) return block.markerRemoval
    if (block.standaloneMarker) return ''
    const token = parseAnkiIdMarker(block.value)
    if (!token || token.id !== id || token.text !== block.value.trim()) return
    if (!token.metadata || token.date === token.metadata ||
        token.comment && /^(?:\d{4}-\d{2}-\d{2} )?@page$/u.test(token.metadata)) return ''
    // Preserve annotations, whitespace and HTML delimiters around a personally annotated ID.
    return block.value.slice(0, token.idFrom).replace(/ID:[ \t]*$/u, '') + block.value.slice(token.idTo)
}

/** Pin an orphan repair to its reported marker line. Never expand it to a neighbouring block. */
function orphanMarkerRange(text: string, location: RepairLocation, id: number | undefined, cards: readonly CardPreviewCandidate[],
    markers: ReturnType<typeof findIdMarkers>, syntax: MyPlugin['settings']['Syntax'], tableMarker: boolean, sourceLine?: {start:number; end:number}): Pick<RepairBlock, 'start' | 'end' | 'card' | 'wholeCard' | 'standaloneMarker' | 'markerRemoval'> | undefined {
    const line = location.markerLine ?? location.line
    if (!line || id === undefined) return
    const range = sourceLine ?? repairBlockRange(text, {path: location.path, line, startColumn: 0}, id, [], syntax)
    if (!range) return
    const raw = text.slice(range.start, range.end)
    const parsed = parseAnkiIdMarker(raw)
    if (cards.some(card => card.identifier === id && card.start < range.end && range.start < card.end)) return
    const hits = markers.filter(marker => marker.id === id && marker.line === line)
    if (hits.length > 1) return
    if (tableMarker) {
        const cells = tableMarkerTokens(raw).filter(cell => cell.id === id)
        if (cells.length === 1) return {start:range.start + cells[0].start, end:range.start + cells[0].end, wholeCard:false}
    }
    if (hits.length === 1 && parsed?.id === id && parsed.text === raw.trim()) {
        return {...range, wholeCard:false, standaloneMarker: /^[ \t]*(?:\d{4}-\d{2}-\d{2})?[ \t]*$/.test(parsed.metadata)}
    }
    if (hits.length === 1) {
        const {column, location: storage} = hits[0]
        if (storage === 'yaml') {
            const property = pageYamlClaims(text).find(p => p.id === id && p.line === line && p.column === column)
            if (!property) return
            // For a directly declared scalar, remove the owned key and value together. Keep an
            // inline YAML comment at its original indentation. Complex flow mappings stay manual.
            const scalar = /^([ \t]*)(?:rudonium-id|anki-page-ID|'(?:rudonium-id|anki-page-ID)'|"(?:rudonium-id|anki-page-ID)")[ \t]*:[ \t]*(['"]?)(\d+)\2(?:[ \t]+(#[^\r\n]*))?[ \t]*$/u.exec(raw)
            if (scalar && Number(scalar[3]) === id) return { ...range, wholeCard: false, standaloneMarker: true,
                markerRemoval: scalar[4] ? scalar[1] + scalar[4] : '' }
            return {start:property.digitsStart, end:property.digitsEnd, wholeCard:false}
        }
        // Pin inline HTML and bare IDs to the token itself, leaving prose on both sides outside the editor.
        const tail = raw.slice(column)
        const comment = /<!--[ \t]*$/.exec(raw.slice(0,column))
        const token = comment ? /^ID:[ \t]*(\d+)[^<>]*?-->/.exec(tail) : /^ID:[ \t]*(\d+)/.exec(tail)
        if (!token || Number(token[1]) !== id) return
        return {start:range.start + (comment?.index ?? column), end:range.start + column + token[0].length, wholeCard:false}
    }
    // Normalize only the proposed line in memory. Running the real index again also excludes
    // fenced examples, inactive Markdown regions, and prose that now occupies the old line.
    const damaged = /^([ \t]*)(<!--[ \t]*)?ID[ \t]*:[ \t]*(\d+)[ \t]*(-->)?[ \t]*$/i.exec(raw)
    if (!damaged || Number(damaged[3]) !== id) return
    const canonical = damaged[1] + (damaged[2] ? '<!--ID: ' + id + '-->' : 'ID: ' + id)
    if (!findIdMarkers(text.slice(0,range.start) + canonical + text.slice(range.end),syntax)
        .some(marker => marker.id === id && marker.line === line)) return
    return {...range, wholeCard:false, standaloneMarker:true}
}

/** Render plain Markdown for the reported marker without fetching or mutating any Anki note. */
export async function readAuditMarkerExcerpt(plugin: MyPlugin, location: RepairLocation, id: number): Promise<string> {
    const { vault, workspace } = plugin.app
    const file = vault.getAbstractFileByPath(location.path)
    if (!(file instanceof TFile) || file.extension !== 'md') throw moved(plugin, location.path)
    const disk = await vault.read(file)
    if (vault.getAbstractFileByPath(location.path) !== file || file.path !== location.path) throw moved(plugin, location.path)
    let edited: string | undefined
    for (const { view } of workspace.getLeavesOfType('markdown')) {
        if (!(view instanceof MarkdownView) || view.file !== file || view.getMode() !== 'source') continue
        const current = view.getViewData()
        if (sameEditorText(current, disk)) continue
        if (edited !== undefined && !sameEditorText(current, edited)) throw moved(plugin, location.path)
        edited = current
    }
    const text = edited ?? disk
    const syntax = plugin.settings.Syntax
    const line = location.markerLine ?? location.line
    const rows = text.split(/\r?\n/u)
    if (!line || line < 1 || line > rows.length) throw moved(plugin, location.path)
    const markers = findIdMarkers(text, syntax)
    let tableMarker = false
    if (rows[line - 1].trimStart().startsWith('|') && !markers.some(marker => marker.id === id && marker.line === line)) {
        const data = await settingToData(plugin.app, scanProfileFreeSettings(plugin.settings), plugin.fields_dict, [])
        const parsed = await parsePortableMarkdown(plugin.app, data, file, text, markers.map(marker => marker.id), {
            preview: true, trackRanges: true, syntax, metadata: editorPreviewMetadata(text, plugin.app.metadataCache.getCache(file.path)),
            noteTypes: new Set(Object.keys(plugin.fields_dict)),
        })
        tableMarker = parsed.tableIdWarnings?.some(marker => marker.id === id && marker.line === line) ?? false
    }
    if (!orphanMarkerRange(text, location, id, [], markers, syntax, tableMarker)) throw moved(plugin, location.path)
    return rows.slice(Math.max(0, line - 2), line + 1).join('\n')
}

async function existingRepairNotes(ids: number[]): Promise<Set<number>> {
    const rpc = (action: string, params: Record<string, unknown>) => withAnkiDeadline(() => invoke(action, params), 'Check Anki note', 12_000)
    const find = (noteId: number) => rpc('findNotes', { query: 'nid:' + noteId })
    return confirmNoteSearch(ids, await rpc('findNotes', { query: 'nid:' + ids.join(',') }), omitted => rpc('notesInfo', { notes: omitted }), find)
}

async function verifyMissing(id: number, plugin: MyPlugin): Promise<void> {
    if ((await existingRepairNotes([id])).has(id)) throw moved(plugin, 'Anki ID ' + id)
}

export async function readRepairDraft(plugin: MyPlugin, request: SyncIssueRepairRequest, signal?: AbortSignal): Promise<RepairDraft> {
    const profile = await requireExpectedAnkiProfile(plugin, request.profile || undefined, signal)
    const config = settingsKey(plugin)
    const t = uiFor(plugin.settings)
    const check = () => { if (signal?.aborted) throw new DOMException('Aborted', 'AbortError') }
    const files: FileDraft[] = []
    const ids = new Set((request.ankiIds ?? []).filter(positiveId))
    if (request.id !== undefined && !positiveId(request.id)) throw moved(plugin, 'Anki ID')
    if (request.id !== undefined && ['ankiOnly', 'ankiRead', 'collision', 'duplicateId', 'format', 'marker'].includes(request.kind)) ids.add(request.id)
    // Local marker removal never needs Anki fields. Verify the pinned profile as usual.
    if (request.primary && request.kind === 'marker') ids.clear()
    if (request.kind === 'obsidianOnly') {
        ids.clear()
        if (request.id !== undefined) await verifyMissing(request.id, plugin)
    }
    let locations = request.kind === 'ankiOnly' ? [] : [...request.sources ?? []]
    if (request.kind === 'duplicateId' && request.id !== undefined) {
        const index = await indexVaultIds(plugin, plugin.app.vault.getMarkdownFiles(), plugin.settings.Syntax, () => 0,
            { force: true, shouldStop: () => signal?.aborted === true })
        const owners = index.duplicates.get(request.id)
        if (!index.complete || index.errors.length || !owners) throw moved(plugin, 'Anki ID ' + request.id)
        locations = owners.map(owner => locations.find(s => s.path === owner.path && (s.markerLine ?? s.line) === owner.line)
            ?? { path: owner.path, line: owner.line, markerLine: owner.line })
    }
    const syntax = plugin.settings.Syntax
    const settings = scanProfileFreeSettings(plugin.settings)
    const parsedSettings = locations.length ? await settingToData(plugin.app, settings, plugin.fields_dict, []) : undefined
    for (const path of new Set(locations.map(row => row.path))) {
        check()
        const file = plugin.app.vault.getAbstractFileByPath(path)
        if (!(file instanceof TFile) || file.extension !== 'md') throw moved(plugin, path)
        const text = await plugin.app.vault.read(file)
        const markers = findIdMarkers(text, syntax)
        let cards: readonly CardPreviewCandidate[] = []
        let tableMarkers: readonly {id:number; line:number}[] = []
        if (parsedSettings) {
            if (parsedSettings.custom_regexps && request.kind === 'marker' && (await inspectLinkedSeparators(text, syntax, parsedSettings.custom_regexps,
                undefined, {signal})).some(link => link.id === request.id)) throw moved(plugin, path)
            try {
                const parsed = await parsePortableMarkdown(plugin.app, parsedSettings, file, text, markers.map(m => m.id), {
                    preview: true, trackRanges: true, syntax, metadata: editorPreviewMetadata(text, plugin.app.metadataCache.getCache(path)),
                    noteTypes: new Set(Object.keys(plugin.fields_dict)),
                })
                cards = parsed.previewCandidates ?? []
                tableMarkers = parsed.tableIdWarnings ?? []
                if (request.primary && request.kind === 'marker' && (cards.some(card => card.identifier === request.id) ||
                    markers.filter(marker => marker.id === request.id).length > 1)) {
                    throw moved(plugin, path)
                }
            } catch (error) {
                // A malformed note may be precisely why this editor was opened.
                // Keep its reported source slice editable, even when it cannot produce an export candidate.
                if (request.kind !== 'format' && (request.kind !== 'marker' || request.primary)) throw error
            }
        }
        const blocks: RepairBlock[] = []
        for (const location of locations.filter(s => s.path === path)) {
            const tableMarker = tableMarkers.some(marker => marker.id === request.id && marker.line === (location.markerLine ?? location.line))
            const range = request.kind === 'marker' ? orphanMarkerRange(text, location, request.id, cards, markers, syntax, tableMarker)
                : repairBlockRange(text, location, request.kind === 'duplicateFirstField' ? undefined : request.id, cards, syntax)
            if (!range) throw moved(plugin, path)
            if (request.id && ['obsidianOnly', 'duplicateId', 'collision'].includes(request.kind)) {
                const first = text.slice(0, range.start).split('\n').length
                const last = first + text.slice(range.start, range.end).split('\n').length - 1
                const belongs = markers.some(m => m.id === request.id &&
                    (m.line === location.markerLine || m.line >= first && m.line <= last))
                if (!belongs) throw moved(plugin, path)
            }
            if (blocks.some(b => b.start === range.start && b.end === range.end)) continue
            if (blocks.some(b => b.start < range.end && range.start < b.end)) throw moved(plugin, path)
            const value = text.slice(range.start, range.end)
            const blockId = range.card?.identifier ?? (request.kind === 'duplicateId' ? request.id : undefined)
            // A separately stored section/page ID can be outside the editable range.
            // Removing just its text would leave an orphaned ID in the source file.
            const wholeCard = range.wholeCard && (!blockId || findIdMarkers(value, syntax).some(m => m.id === blockId))
            const block: RepairBlock = { ...range, wholeCard, location, value }
            if (request.kind === 'marker') block.markerRemoval = markerReplacement(block, request.id)
            blocks.push(block)
        }
        files.push({ file, path, original: text, blocks })
    }
    if (request.kind === 'duplicateFirstField' && !ids.size) {
        const targets = files.flatMap(file => file.blocks.flatMap(block => {
            const note = block.card?.note
            if (!note) return []
            return [{ note, firstField: plugin.fields_dict[note.modelName]?.[0], source: {
                path: file.path, line: block.location.line ?? 1, deckName: note.deckName, modelName: note.modelName } }]
        }))
        const names = Object.values(plugin.fields_dict).flatMap(fields => fields.slice(0, 1))
        const findings = await new DuplicatePreflight().check(targets, names, invoke, () => signal?.aborted === true)
        for (const finding of findings.values()) for (const candidate of finding.ankiCandidates ?? []) ids.add(candidate.id)
    }
    check()
    let snapshots = new Map<number, NoteSnapshot>()
    if (ids.size) {
        try {
            snapshots = await readReviewedNoteSnapshots([...ids])
        } catch (error) {
            // Keep the real ID available for opening and retrying an unreadable note.
            // A failed read cannot establish that the note was deleted.
            if (request.kind !== 'ankiRead' && request.kind !== 'marker') throw error
        }
        for (const [id, note] of snapshots) if (!snapshotFields(note).length) snapshots.delete(id)
    }
    const notes: NoteDraft[] = []
    for (const [id, original] of snapshots) {
        const generated = new Set([settings.FILE_LINK_FIELDS?.[original.modelName], settings.CONTEXT_FIELDS?.[original.modelName]])
        const fields = snapshotFields(original).filter(([name]) => !generated.has(name) &&
            (!request.fields?.length || request.fields.includes(name)))
        notes.push({ id, original, fields: new Map(fields) })
    }
    if (parsedSettings && request.kind === 'format' && request.id !== undefined) {
        const id = request.id
        const model = snapshots.get(id)?.modelName
        const expression = model && parsedSettings.custom_regexps?.[model]
        if (expression) for (const file of files) {
            const markers = findIdMarkers(file.original, syntax)
            if (markers.filter(marker => marker.id === id).length !== 1) continue
            for (const block of file.blocks) {
                const firstLine = block.value.split(/\r?\n/u, 1)[0]
                try {
                    const spacing = await suggestSeparatorSpacing(firstLine, expression, {signal})
                    if (!spacing) continue
                    const proposed = file.original.slice(0, block.start) + spacing.after + file.original.slice(block.start + firstLine.length)
                    const parsed = await parsePortableMarkdown(plugin.app, parsedSettings, file.file, proposed, markers.map(marker => marker.id), {
                        preview: true, trackRanges: true, syntax, noteTypes: new Set(Object.keys(plugin.fields_dict)),
                        metadata: editorPreviewMetadata(proposed, plugin.app.metadataCache.getCache(file.path)),
                    })
                    const linked = parsed.previewCandidates?.filter(card => card.identifier === id) ?? []
                    if (linked.length === 1 && linked[0].note.modelName === model && linked[0].start === block.start) block.spacing = spacing
                } catch (error) {
                    if (signal?.aborted) throw error
                    // A preview which cannot be verified must not replace the original manual repair workspace.
                }
            }
        }
    }
    const missing: number[] = request.kind === 'obsidianOnly' && request.id !== undefined ? [request.id] : []
    const unavailable: number[] = []
    const unverified: number[] = []
    const omitted = [...ids].filter(id => !snapshots.has(id))
    if (omitted.length) {
        try {
            const present = await existingRepairNotes(omitted)
            for (const id of omitted) (present.has(id) ? unavailable : missing).push(id)
        } catch {
            // A failed collection lookup may still leave a verifiable local marker to repair.
            unverified.push(...omitted)
        }
    }
    await requireExpectedAnkiProfile(plugin, profile, signal)
    if (settingsKey(plugin) !== config) throw new Error(t('Settings changed. Reopen the issue.', 'Настройки изменились. Откройте ошибку повторно.'))
    return { files, notes, unavailable, unverified, missing, profile, config, appliedFiles: new Map(), appliedNotes: new Map() }
}

/** All offsets refer to one immutable read. Apply in reverse order and retain each original block's line endings. */
export function patchedRepairFile(file: FileDraft): string {
    let output = file.original
    for (const block of [...file.blocks].sort((a, b) => b.start - a.start)) {
        const before = file.original.slice(block.start, block.end)
        if (block.remove || (block.standaloneMarker && block.value === '')) {
            if (block.remove && !block.wholeCard) throw new Error('Unverified card range / Не подтверждены границы карточки')
            let end = block.end
            if (block.start === 0 || file.original[block.start - 1] === '\n') {
                if (file.original.startsWith('\r\n', end)) end += 2
                else if (file.original[end] === '\n') end++
            }
            output = output.slice(0, block.start) + output.slice(end)
            continue
        }
        if (sameEditorText(block.value, before)) continue
        const eol = (before.match(/\r?\n/) ?? file.original.match(/\r?\n/))?.[0] ?? '\n'
        const value = block.value.replace(/\r?\n/g, eol)
        output = output.slice(0, block.start) + value + output.slice(block.end)
    }
    return output
}

function verifyEditors(plugin: MyPlugin, path: string, disk: string): void {
    for (const { view } of plugin.app.workspace.getLeavesOfType('markdown')) {
        if (view instanceof MarkdownView && view.file?.path === path && view.getMode() === 'source' &&
            !sameEditorText(view.getViewData(), disk)) throw moved(plugin, path)
    }
}

/** Preserve the Anki field metadata and replace only the values edited in this draft. */
export function repairNoteSnapshot(note: NoteDraft): NoteSnapshot {
    const fields = { ...note.original.fields }
    for (const [name, value] of note.fields) {
        const prior = fields[name]
        if (!prior || typeof prior !== 'object') throw new Error('Anki · ' + name)
        fields[name] = { ...prior, value }
    }
    return { ...note.original, fields }
}

export async function saveRepairDraft(plugin: MyPlugin, request: SyncIssueRepairRequest, draft: RepairDraft, signal = request.signal): Promise<void> {
    const t = uiFor(plugin.settings)
    const checkAbort = () => {
        if (signal?.aborted) throw new DOMException('Aborted', 'AbortError')
        request.checkScope?.()
    }
    const guard = async () => {
        checkAbort()
        if (hasPendingBidirectionalWrite(plugin.app) || hasPendingAnkiWrite(plugin.app)) throw new Error(t('Wait for the pending Anki operation.', 'Дождитесь окончания операции в Anki.'))
        await requireExpectedAnkiProfile(plugin, draft.profile, signal)
        checkAbort()
        if (settingsKey(plugin) !== draft.config) throw moved(plugin, t('Settings', 'Настройки'))
    }
    const checkFile = async (item: FileDraft) => {
        if (plugin.app.vault.getAbstractFileByPath(item.path) !== item.file || item.file.path !== item.path) throw moved(plugin, item.path)
        const actual = await plugin.app.vault.read(item.file)
        verifyEditors(plugin, item.path, actual)
        const after = patchedRepairFile(item)
        if (actual !== (draft.appliedFiles.get(item.path) ?? item.original) && actual !== after) throw moved(plugin, item.path)
        return actual
    }
    // The Anki pane is reference material when repairing an orphan marker.
    const notes = (request.kind === 'marker' ? [] : draft.notes).map(item => ({ item, desired: snapshotKey(repairNoteSnapshot(item)) }))
    const checkNote = async (change: typeof notes[number]) => {
        const now = (await readReviewedNoteSnapshots([change.item.id])).get(change.item.id)
        if (!now) throw moved(plugin, 'Anki ID ' + change.item.id)
        const key = snapshotKey(now)
        if (key !== (draft.appliedNotes.get(change.item.id) ?? snapshotKey(change.item.original)) && key !== change.desired) {
            throw moved(plugin, 'Anki ID ' + change.item.id)
        }
        // A retry can change or undo a field that was saved before another side failed.
        // Derive the actual payload from this confirmed read, including such reversals.
        const fields = Object.fromEntries(snapshotFields(now).flatMap<[string, string]>(([name, value]) => {
            const desired = change.item.fields.get(name)
            return desired !== undefined && desired !== value ? [[name, desired]] : []
        }))
        return { key, action: updateNoteFields(change.item.id, fields) }
    }
    const removed = draft.files.flatMap(file => file.blocks.filter(block => block.remove))
    if (removed.length && request.kind !== 'duplicateId' && request.kind !== 'duplicateFirstField') throw moved(plugin, t('Card', 'Карточка'))
    await guard()
    if (request.kind === 'duplicateId' && request.id !== undefined) {
        const current = await indexVaultIds(plugin, plugin.app.vault.getMarkdownFiles(), plugin.settings.Syntax, () => 0,
            { force: true, shouldStop: () => signal?.aborted === true })
        const confirmed = current.duplicates.get(request.id)
        const outside = confirmed?.some(owner => !draft.files.some(file => file.path === owner.path))
        const single = confirmed ? undefined : current.first.get(request.id)
        if (!current.complete || current.errors.length || outside || (single && !draft.files.some(file => file.path === single.path))) {
            throw moved(plugin, 'Anki ID ' + request.id)
        }
        const owners = draft.files.flatMap(file => findIdMarkers(patchedRepairFile(file), plugin.settings.Syntax))
            .filter(marker => marker.id === request.id)
        if (!owners.length && removed.length) throw new Error(t('Keep the original ID on one Markdown card.',
            'Оставьте исходный ID у одной карточки Markdown.'))
        if (owners.length > 1) throw new Error(t('This ID still belongs to more than one Markdown card.',
            'Этот ID по-прежнему указан в нескольких карточках Markdown.'))
    }
    if (request.kind === 'obsidianOnly' && request.id !== undefined) await verifyMissing(request.id, plugin)
    if (request.kind === 'marker' && request.id !== undefined) {
        for (const file of draft.files) {
            if (!file.blocks.some(block => block.value.trim() && block.value !== block.markerRemoval && !sameEditorText(block.value, file.original.slice(block.start, block.end)))) continue
            const text = patchedRepairFile(file)
            const syntax = plugin.settings.Syntax
            const data = await settingToData(plugin.app, scanProfileFreeSettings(plugin.settings), plugin.fields_dict, [])
            const markers = findIdMarkers(text, syntax)
            const parsed = await parsePortableMarkdown(plugin.app, data, file.file, text, markers.map(m => m.id), {
                preview:true, trackRanges:true, syntax, metadata:editorPreviewMetadata(text, plugin.app.metadataCache.getCache(file.path)),
                noteTypes:new Set(Object.keys(plugin.fields_dict)),
            })
            if (markers.filter(marker => marker.id === request.id).length !== 1 ||
                parsed.previewCandidates?.filter(card => card.identifier === request.id).length !== 1) {
                throw new Error(t('The edited marker does not identify a card under the current rules. Restore the original rule or remove the marker.',
                    'Изменённый маркер не принадлежит карточке по текущим правилам. Восстановите прежнее правило или уберите маркер.'))
            }
        }
    }
    for (const file of draft.files) await checkFile(file)
    const changes: ReturnType<typeof updateNoteFields>[] = []
    for (const note of notes) {
        const checked = await checkNote(note)
        if (checked.key !== note.desired) changes.push(checked.action)
    }
    const checkOpen = async () => {
        if ((await findOpenNotesForUpdate(new Map([['repair', changes]]))).size) {
            throw new Error(t('Close the Anki editor for this note and try again.', 'Закройте редактор этой записи в Anki и повторите попытку.'))
        }
    }
    if (changes.length) await checkOpen()
    for (const note of notes) {
        const current = await checkNote(note)
        if (current.key === note.desired) continue
        await checkOpen()
        await guard()
        const result = await withAnkiWriteDeadline(plugin.app, () => {
            checkAbort()
            request.beforeWrite?.()
            return invoke(current.action.action, current.action.params)
        }, 'Update Anki fields')
        await guard()
        if (result !== null || (await checkNote(note)).key !== note.desired) throw moved(plugin, 'Anki ID ' + note.item.id)
        draft.appliedNotes.set(note.item.id, note.desired)
    }
    for (const item of draft.files) {
        const after = patchedRepairFile(item)
        const before = await checkFile(item)
        if (before === after) continue
        await guard()
        await plugin.app.vault.process(item.file, current => {
            checkAbort()
            if (current !== before || item.file.path !== item.path || plugin.app.vault.getAbstractFileByPath(item.path) !== item.file) throw moved(plugin, item.path)
            verifyEditors(plugin, item.path, current)
            request.beforeWrite?.()
            return after
        })
        draft.appliedFiles.set(item.path, after)
        if (request.kind === 'marker' && request.id !== undefined &&
            item.blocks.some(block => block.markerRemoval !== undefined && block.value === block.markerRemoval)) {
            request.onMarkerRemoved?.(item.path, request.id)
        }
    }
    await guard()
}

export interface ReportedMarker { path: string; id: number; line: number }

/** Remember only this command's decisions while the sync rebuilds its plan after local edits. */
export class MarkerRepairRun {
    /** A file-only action never authorizes processing other files in subsequent batches. */
    allBatches = false
    private readonly attempts = new Set<string>()
    private readonly verified = new Set<string>()
    get removed(): number { return this.verified.size }

    private key(target: Pick<ReportedMarker, 'path' | 'id'>): string { return JSON.stringify([target.path, target.id]) }
    has(target: ReportedMarker): boolean { return this.attempts.has(this.key(target)) }
    needsReview(target: ReportedMarker): boolean { return this.has(target) && !this.verified.has(this.key(target)) }

    recordRemoval(path: string, id: number): void {
        const key = this.key({path, id})
        this.attempts.add(key)
        this.verified.add(key)
    }

    confirmedSummary(t: ReturnType<typeof uiFor>): string {
        if (!this.removed) return ''
        return t(`ID markers removed in Obsidian: ${this.removed}.`, `В Obsidian убрано маркеров ID: ${this.removed}.`)
    }

    reviewSummary(t: ReturnType<typeof uiFor>): string {
        const pending = this.attempts.size - this.removed
        return pending ? t(`ID markers requiring review: ${pending}.`, `Требуют проверки маркеров ID: ${pending}.`) : ''
    }

    async apply(plugin: MyPlugin, targets: readonly ReportedMarker[], profile: string | undefined,
        checkScope: () => void, signal?: AbortSignal, ambiguous?: ReadonlySet<number>): Promise<void> {
        const groups = new Map<string, Map<number, number>>()
        for (const target of targets) {
            if (this.has(target)) continue
            if (ambiguous?.has(target.id)) {
                this.attempts.add(this.key(target))
                continue
            }
            const rows = groups.get(target.path) ?? new Map<number, number>()
            const prior = rows.get(target.id)
            rows.set(target.id, prior === undefined || prior === target.line ? target.line : 0)
            groups.set(target.path, rows)
        }
        if (!groups.size) return
        signal?.throwIfAborted()
        checkScope()
        const request: SyncIssueRepairRequest = {kind: 'marker', primary: true, profile, signal, checkScope}
        const draft = await readRepairDraft(plugin, request, signal)
        const syntax = plugin.settings.Syntax
        const data = await settingToData(plugin.app, scanProfileFreeSettings(plugin.settings), plugin.fields_dict, [])
        const guard = async () => {
            signal?.throwIfAborted()
            checkScope()
            await requireExpectedAnkiProfile(plugin, draft.profile, signal)
            if (settingsKey(plugin) !== draft.config) throw moved(plugin, uiFor(plugin.settings)('Settings', 'Настройки'))
        }
        for (const [path, rows] of groups) {
            await guard()
            const file = plugin.app.vault.getAbstractFileByPath(path)
            const confirmed: ReportedMarker[] = []
            try {
                if (!(file instanceof TFile) || file.extension !== 'md') throw moved(plugin, path)
                const original = await plugin.app.vault.read(file)
                verifyEditors(plugin, path, original)
                const markers = findIdMarkers(original, syntax)
                const parsed = await parsePortableMarkdown(plugin.app, data, file, original, markers.map(m => m.id), {
                    preview: true, trackRanges: true, syntax, metadata: editorPreviewMetadata(original, plugin.app.metadataCache.getCache(path)),
                    noteTypes: new Set(Object.keys(plugin.fields_dict)),
                })
                const owned = new Set((parsed.previewCandidates ?? []).map(card => card.identifier))
                if (data.custom_regexps) {
                    for (const link of await inspectLinkedSeparators(original, syntax, data.custom_regexps, undefined, {signal})) {
                        owned.add(link.id)
                    }
                }
                const byId = new Map<number, typeof markers>()
                for (const marker of markers) {
                    const list = byId.get(marker.id) ?? []
                    list.push(marker)
                    byId.set(marker.id, list)
                }
                const lines = [...original.matchAll(/[^\n]*\n|[^\n]+$/g)].map(match => ({
                    start: match.index, end: match.index + match[0].replace(/[\r\n]+$/, '').length,
                }))
                const blocks: RepairBlock[] = []
                for (const [id, line] of rows) {
                    const matches = byId.get(id) ?? []
                    if (!lines[line - 1] || !positiveId(id) || owned.has(id) || matches.length > 1) continue
                    const location = {path, line}
                    const table = parsed.tableIdWarnings?.some(m => m.line === line && m.id === id) ?? false
                    const range = orphanMarkerRange(original, location, id, [], matches, syntax, table, lines[line - 1])
                    if (!range) continue
                    const block = { ...range, location, value: original.slice(range.start, range.end) }
                    const value = markerReplacement(block, id)
                    if (value !== undefined && value !== block.value) {
                        blocks.push({...block, value})
                        confirmed.push({path, id, line})
                    }
                }
                if (blocks.length) {
                    draft.files = [{file, path, original, blocks}]
                    await saveRepairDraft(plugin, request, draft, signal)
                }
            } catch {
                // A stale local file remains for review. A cancelled operation or scope/profile change stops the run.
                await guard()
            } finally {
                for (const id of rows.keys()) this.attempts.add(this.key({path, id}))
                if (draft.appliedFiles.has(path)) for (const target of confirmed) this.recordRemoval(target.path, target.id)
            }
        }
    }
}
