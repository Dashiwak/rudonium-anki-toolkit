/*!
 * SPDX-License-Identifier: GPL-3.0-only
 * Rudonium Anki Toolkit, modified 2026-11-19. See NOTICE.md for component attribution and licenses.
 */
/**
 * Формирует и применяет план изменений в двух направлениях. Прослеживайте путь от чтения обеих
 * сторон до подтверждения результата, прежде чем менять продвижение сохранённой точки
 * синхронизации.
 */
import { inspectLinkedSeparators, exportCardIssueText, formatPromptHint } from './card-export-diagnostics'
import type { ExportCardLocation } from './card-export-diagnostics'
import { currentCardExpression, hasLinkedAnswerSlot, isKnowledgeBullet, isRemNoteBullet, isKnowledgeRule, separatorRepair, type SeparatorRepair, knowledgeBulletExpression, remNoteExpression } from './card-format-presets'
import { sameEditorText, makeSpanOverlap, maskMarkdownSpans } from './markdown-pipeline'
import { MarkdownView, Notice } from 'obsidian'
import type { App, TFile } from 'obsidian'
import type MyPlugin from '../main'
import { BidirectionalChanges } from './bidirectional-change-history'
import { recordSyncChanges, syncHistoryEnabled } from './sync-change-history'
import * as AnkiConnect from './anki'
import { observeSourceFields, retainedSourceFields, sourceSuffixes, sourceSuffixMap, withSourceContext } from './bidirectional-source-fields'
import type { SourceFieldUpdates, SourceSuffixes } from './bidirectional-source-fields'
import { readNoteRowsWithRecovery } from './note-existence'
import { isRecord, parseExistingNoteSnapshot, snapshotFields, snapshotKey } from './anki-delta'
import type { NoteSnapshot } from './anki-delta'
import { verifyStudyBindings } from './study-guard'
import { AnkiProfileError, checkPinnedAnkiProfile, profileProblemText, requireExpectedAnkiProfile } from './anki-profile'
import { hasPendingAnkiWrite, hasPendingBidirectionalWrite, pendingAnkiWriteMessage, withBidirectionalWriteDeadline } from './anki-transport'
import { showAnkiProfileProblem } from './anki-profile-ui'
import { readRecoveryMarker } from './export-recovery'
import { FileManager, frontmatterTags, mergeTags } from './files-manager'
import { openOneWayHistory, pendingEditorOwners, prepareInitialSchema, saveBidirectionalEditors, settingsWithoutAuditMode, states, withFastScanReadLock } from './scan-state'
import { audioRefs, localAudioLinks, readAudioText, removedAudioNames } from './audio-field'
import { audioVerification, conflictIn, inspectAudio, localFork, preserveAudioNames, transferAudio, type AudioCard } from './audio-bidirectional'
import { imageAliases } from './media-sync'
import { sameFieldValue } from './anki-field-value'
import { confirmedFieldDigest, matchesConfirmedField, oneWayFieldDigest } from './oneway-history'
import type { OneWayHistory, OneWayReceipt, OneWayRecord } from './oneway-history'
import { createFullMigrationBackup, ensureScheduledBackup } from './vault-backup'
import { findIdMarkers } from './duplicate-markers'
import { formatLocalIdDate, idDatePatch, pageIdDatePatch, tableCellIdDatePatch } from './anki-id-marker'
import type { DuplicateMarkerSyntax } from './duplicate-markers'
import { findLinkedBullets } from './linked-bullets'
import type { LinkedBullet, LinkedBulletModel } from './linked-bullets'
import { linkedSectionBlock, maskSectionCards, readSectionCards } from './section-cards'
import { findPresetBlocks, isDeckPageSchema, isLinkedPageSchema, pageBlock, pageSourceContext, presetReaders, readPageCard } from './page-card'
import { pageContentTags } from './page-frontmatter'
import { readMarkerRecords, type MarkerRecord, type MarkerRuleIssue } from './marker-rule-parser'
import { markerIssueAt } from './marker-rule-issues'
import type { MarkerRule } from './marker-rule-settings'
import { findBidirectionalBlocks, isWritableBlockExtraName } from './bidirectional-blocks'
import type { BidirectionalBlock } from './bidirectional-blocks'
import { maskLegacyFieldSections } from './legacy-field-sections'
import type { CardPreviewCandidate } from './file'
import { cardAtOffset, containsCardOffset, readDeckDirective, portableCardExportRule } from './portable-parser'
import { previewCurrentCard } from './card-preview'
import { cursorCardOffset, cursorConfiguration } from './cursor-card'
import type { CursorCardTarget } from './cursor-card'
import { checkCursorEditors } from './cursor-editor-guard'
import { settingToData } from './setting-to-data'
import { auditRead, checkAnkiNoteExistence } from './sync-audit'
import { afterDeleteMode } from './deletion-policy'
import { explicitDeletes, cleanConfirmedDeletes, deletionSignature, sourceRemoval, localDeleteEffect, pageTrash } from './deletion-source'
import type { ExplicitDeletes, SourceRemoval } from './deletion-source'
import { describeSyncPath, resolveSyncScope, scanProfileFreeSettings, syncScopeSignature } from './sync-profiles'
import { indexVaultIds, type VaultIdLocation } from './vault-id-index'
import { applyMarkdownPatches, isEditableBlockField, isEditableMarkdownField, MarkdownFieldBoundaryError, matchesStudyImage, planExplicitBlockPatches,
    planLinkedBulletPatches, readCardTagOverride, readEditableAnkiBlockField, readEditableAnkiField,
    readGeneratedAnkiBacklink, reconcileCardTags, writeEditableAnkiBlockField, writeEditableAnkiField } from './bidirectional-markdown'
import type { MarkdownPatch } from './bidirectional-markdown'
import { BidirectionalState, matchesPendingSyncValue, mergeSyncValues, normalizeSyncTags, sameSyncExtras, syncValuesEqual } from './bidirectional-state'
import type { PairBases, SyncBacklinks, SyncChangeField, SyncChoices, SyncField, SyncRecord, SyncValue } from './bidirectional-state'
import { isBidirectionalFieldName, isGeneratedBidirectionalField, readBidirectionalFieldRules, readTemplateFieldReferences } from './bidirectional-fields'
import type { BidirectionalFieldDirection } from './bidirectional-fields'
import { cardFieldHazards, sameCardIds } from './anki-card-impact'
import { openBidirectionalPreview } from './bidirectional-ui'
import { showStatusNotice } from './status-notice'
import { showSyncIssueDecision, type IssueNoticeQueue, type ReportedCard } from './export-review-ui'
import { openSyncIssueRepair } from './sync-issue-repair'
import { MarkerRepairRun } from './sync-issue-repair-data'
import { SkippedRunBuilder, type RemoteSkips, type SkippedRun } from './skipped-run'
import { issueKinds, setIssuePreference, type SyncIssueKind, checkedCount, completedSyncSummary, deferredNotes, skipsIssue, skippedFields, skippedNotes, unconfirmedNotes, SyncOutcome } from './sync-outcome'
import { addPreviewPreference } from './bidirectional-preview-preference'
import { ankiBrowseMessage, uiDiagnostic, uiFor, type UiText } from './interface-language'
import { requireSettledZipImport } from './zip-import-guard'
import type { BidirectionalPreviewChange, BidirectionalPreviewRow, BidirectionalChoice } from './bidirectional-ui'

import { applySuspendCards, readSuspendCards, verifySuspendCards } from './suspend-anki'
import type { SuspendCard } from './suspend-anki'
import { acceptAnkiSuspension, describeSuspendSelection, mergeSuspension, SuspensionTopologyChanged } from './suspend-merge'
import { readSuspendMarkers, rewriteSuspendMarkers } from './suspend-marker'
import type { SuspendSelection } from './suspend-marker'

interface PauseUpdate {
    id: number
    source: SourceFile
    slots: SuspendCard[]
    requiresAnkiChoice?: boolean
    merge: ReturnType<typeof mergeSuspension>
    record?: SyncRecord
}

const readBatchSize = 500
const fields = ['front', 'back', 'tags'] as const
const labels = { front: 'Front', back: 'Back', tags: 'Tags' } as const
const writeTimeoutMs = 20_000
const maxCachedSources = 25_000
const maxCachedSourceLength = 64 * 1024
const maxCachedSourceChars = 8 * 1024 * 1024
export { hasPendingBidirectionalWrite }
export const pendingBidirectionalWriteMessage =
    'Anki has not answered the previous sync write. Inspect the card in Anki and open a fresh preview after it settles.'

interface Scope { skippedAnkiOnly?: RemoteSkips; currentOnly?: boolean; currentFile?: { file: TFile; path: string }; paths?: ReadonlySet<string>; force?: boolean; card?: CursorCardTarget; scheduled?: boolean }
type SourceCard = LinkedBullet | BidirectionalBlock
interface DeleteFile {
    commands?: ExplicitDeletes
    removals: SourceRemoval[]
    evidence: Map<number, string | null>
}
interface SourceFile {
    file: TFile
    path: string
    content: string
    cards: SourceCard[]
    stamp: SourceStamp
    // The full source is parsed for heading context and file directives. Only cards[] can produce operations.
    markers: ReturnType<typeof readSuspendMarkers>
    parserText?: string
    malformedMarkerRules?: boolean
    parseIds?: number[]
    readAfterCustomEdit?: (content: string) => Promise<Awaited<ReturnType<FileManager['parseMarkdown']>>>
}
type SourceStamp = readonly [mtime: number, ctime: number, size: number, revision: number]
interface LocalCard {
    deck?: string
    exportedPair?: Pick<SyncValue, 'front' | 'back'>
    sourceSuffixes?: SourceSuffixes
    sourceBodies?: Record<string, string>
    pageShared?: Readonly<Record<string, string>>
    obsidian: SyncValue
    inheritedTags: string[]
    ruleFields?: ReadonlySet<string>
    exportedExtras?: ReadonlyMap<string, { html: string; editable: boolean }>
    frozenFields?: ReadonlySet<string>
    deletionSource?: string
}
interface Link extends LocalCard {
    audio?: AudioCard
    imageUnchanged?: () => boolean
    requiresOutboundChoice?: ReadonlySet<SyncChangeField>
    initialTagBase?: readonly string[]
    clockMod?: number
    needsClockContext?: boolean
    pairBases?: PairBases
    fieldBases?: ReadonlyMap<string, string | null>
    releaseOneWayField?: boolean
    namedFieldModel?: string
    pageContextField?: string
    datePatch?: MarkdownPatch
    spacing?: SeparatorRepair
    generated?: SourceFieldUpdates
    source: SourceFile
    bullet: SourceCard
    anki: SyncValue
    model: string
    ankiBacklinks: SyncBacklinks
    record?: SyncRecord
    extraDirections?: ReadonlyMap<string, BidirectionalFieldDirection>
    outboundBlocked?: ReadonlySet<string>
    cardIds?: readonly number[]
}

interface SourceModel extends LinkedBulletModel { key: string }
interface CachedSource {
    file: TFile
    content: string
    entries: SourceCard[]
    markers: ReturnType<typeof readSuspendMarkers>
    stamp: SourceStamp
    models: readonly SourceModel[]
    cards: Map<number, LocalCard>
}
interface WarmSources { key: string; files: Map<string, CachedSource> }
const warmSources = new WeakMap<MyPlugin, WarmSources>()

function sourceStamp(file: TFile, revision: number): SourceStamp {
    const { mtime, ctime, size } = file.stat
    return [mtime, ctime, size, revision]
}

// Geometry refers to a particular attachment. A different file with the same basename
// must not inherit the masks. Recheck the resolved path and stamp at Apply as well.
function studyImages(plugin: MyPlugin, profile: string) {
    const index = states.get(plugin)?.mediaIndex
    const aliases = index?.size ? imageAliases(index, profile) : undefined
    const receipts = new Map<string, { path: string; stamp: number[]; pending: boolean }>()
    for (const record of index?.values() ?? []) {
        if ((record.image?.profile ?? record.ankiProfile) !== profile) continue
        const pending = new Set(record.pendingNotes)
        for (const path of record.notes) receipts.set(path + '\0' + record.filename.normalize('NFC'),
            { path: record.path, stamp: record.stamp, pending: pending.has(path) })
    }
    return (block: BidirectionalBlock, path: string) => {
        const source = block.back.slice(3, -2)
        const name = source.split('/').pop()!
        const media = aliases?.get(path)
        block.studyImageAlias = media?.get(source) ?? media?.get(name)
        const saved = receipts.get(path + '\0' + (block.studyImageAlias ?? name).normalize('NFC'))
        const resolve = () => plugin.app.metadataCache.getFirstLinkpathDest(source, path)
        const file = resolve()
        if (!file || saved?.pending || saved && saved.path !== file.path) return () => false
        const filePath = file.path
        const [mtime, ctime, size] = saved?.stamp ?? sourceStamp(file, 0)
        return () => {
            const current = resolve()
            return !!current && current.path === filePath && current.stat.mtime === mtime &&
                current.stat.ctime === ctime && current.stat.size === size
        }
    }
}

interface Plan {
    formatSources: Map<BidirectionalPreviewRow, { file: TFile; original: string; range: ExportCardLocation }>
    newCardSource?: TFile
    profile: string
    scopeLabel: string
    scopeSignature: string
    statePath: string
    configuration: string
    revision: number
    links: Link[]
    deletions: Map<SourceFile, DeleteFile>
    expressions: Readonly<Record<string, string>>
    directivePatterns: ReadonlyArray<RegExp | undefined>
    readers: ReturnType<typeof presetReaders>
    modelFields: Readonly<Record<string, readonly string[]>>
    markerRules?: readonly MarkerRule[]
    pageModel?: string
    pauses: PauseUpdate[]
    rows: BidirectionalPreviewRow[]
    issues: string[]
    deferredFiles: number
    scanned: number
    complete: boolean
    cursor?: CursorCardTarget
}

function configuration(plugin: MyPlugin): string {
    return JSON.stringify([scanProfileFreeSettings(settingsWithoutAuditMode(plugin.settings)), plugin.fields_dict, syncScopeSignature(plugin.settings), plugin.settings.BIDIRECTIONAL_CONFLICT_POLICY ?? 'latest'])
}

function protectedStatePath(plugin: MyPlugin): string {
    const { manifest, app } = plugin
    return `${manifest.dir ?? `${app.vault.configDir}/plugins/${manifest.id}`}/bidirectional-sync.json`
}

export async function forgetConfirmedAnkiDeletions(plugin: MyPlugin, profile: string, ids: Set<number>): Promise<void> {
    if (!ids.size) return
    const state = await BidirectionalState.open(plugin.app.vault.adapter, protectedStatePath(plugin), profile)
    await state.checkpoint(Array.from(ids).filter(id => state.get(id)).map(id => [id, undefined] as const))
}

function dirtyFiles(plugin: MyPlugin): Set<string> {
    const result = new Set<string>()
    for (const { view } of plugin.app.workspace.getLeavesOfType('markdown')) {
        if (view instanceof MarkdownView && view.file && view.getMode() === 'source' && !sameEditorText(view.getViewData(), view.data)) {
            result.add(view.file.path)
        }
    }
    return result
}

function isResponseList(value: unknown): value is unknown[] {
    return Array.isArray(value)
}

async function readNotes(ids: readonly number[], profile: string, missing?: Set<number>): Promise<Map<number, NoteSnapshot>> {
    const result = new Map<number, NoteSnapshot>()
    for (let offset = 0; offset < ids.length; offset += readBatchSize) {
        const notes = ids.slice(offset, offset + readBatchSize)
        const requested = new Set(notes)
        const raw = await readNoteRowsWithRecovery(notes,
            batch => auditRead('notesInfo', { notes: batch }, undefined, 30_000),
            batch => auditRead('findNotes', { query: 'nid:' + batch.join(',') }, undefined, 30_000),
            () => checkPinnedAnkiProfile(profile))
        if (!isResponseList(raw) || raw.length !== notes.length) {
            throw new Error('AnkiConnect returned incomplete notesInfo results. / AnkiConnect вернул неполные данные записей.')
        }
        for (const row of raw) {
            if (isRecord(row) && Object.keys(row).length === 0) continue
            if (!isRecord(row) || typeof row.noteId !== 'number' || !requested.delete(row.noteId)) throw new Error('AnkiConnect returned an unexpected or repeated note ID.')
            if (typeof row.profile === 'string' && row.profile !== profile) {
                throw new AnkiProfileError('mismatch', profile, row.profile)
            }
            const snapshot = parseExistingNoteSnapshot(row)
            if (!snapshot || !Object.keys(snapshot.fields).length ||
                Object.values(snapshot.fields).some(field => !isRecord(field) || typeof field.value !== 'string')) {
                throw new Error('AnkiConnect returned invalid note data. / AnkiConnect вернул некорректные данные записи.')
            }
            result.set(row.noteId, snapshot)
        }
        if (missing) for (const id of requested) missing.add(id)
    }
    return result
}

function rawField(snapshot: NoteSnapshot, name: string): string | undefined {
    const field = snapshot.fields[name] as { value?: unknown } | undefined
    return typeof field?.value === 'string' ? field.value : undefined
}

function explicitBlock(card: SourceCard): BidirectionalBlock | undefined {
    return 'explicitFields' in card ? card : undefined
}

function decodeField(html: string | undefined, block?: BidirectionalBlock, backlink?: string, allowEmpty = false,
    aliases?: ReadonlyMap<string, string>): string | undefined {
    if (html === undefined) return
    const text = readAudioText(html, aliases, body => block ? readEditableAnkiBlockField(body, block, backlink, allowEmpty) :
        readEditableAnkiField(body, backlink, allowEmpty))
    if (text !== undefined && aliases && !(block ? isEditableBlockField(text, block, allowEmpty) :
        !text && allowEmpty || isEditableMarkdownField(text))) return
    return text
}

function decodeAnkiNote(snapshot: NoteSnapshot, card: SourceCard, extraDirections?: ReadonlyMap<string, BidirectionalFieldDirection>,
    aliases?: ReadonlyMap<string, string>):
    { value?: SyncValue; backlinks: SyncBacklinks } | undefined {
    const block = explicitBlock(card)
    if (block?.layout) {
        const keys = Object.keys(snapshot.fields)
        if (!block.layout.names.every((name, i) => {
            const field = snapshot.fields[name] as { order?: unknown } | undefined
            return field && (field.order === undefined ? keys[i] === name : field.order === i)
        })) return
    }
    if (!block?.format?.startsWith('marker-') && !block?.layout && block?.fieldPair && !isLinkedPageSchema(snapshot.modelName, Object.keys(snapshot.fields), block.fieldPair)) return
    const frontHtml = rawField(snapshot, block?.fieldPair?.[0] ?? 'Front')
    const backHtml = block?.fieldPair?.[1] === '' ? '' : rawField(snapshot, block?.fieldPair?.[1] ?? 'Back')
    if (frontHtml === undefined || backHtml === undefined) return undefined
    const frontLink = readGeneratedAnkiBacklink(frontHtml, card.id)
    const backLink = readGeneratedAnkiBacklink(backHtml, card.id)
    const front = decodeField(frontHtml, block, frontLink, false, aliases)
    const back = block?.format === 'study-image'
        ? matchesStudyImage(backHtml, block.back, block.studyImageAlias) ? block.back : undefined
        : decodeField(backHtml, block, backLink, hasLinkedAnswerSlot(block?.format) || ('metadata' in card && card.remNoteAnswerSlot), aliases)
    const backlinks: SyncBacklinks = [frontLink ?? null, backLink ?? null]
    if (front === undefined || back === undefined) return { backlinks }
    const value: SyncValue = { front, back, tags: normalizeSyncTags(snapshot.tags) }
    if (extraDirections?.size) {
        const extra = Object.create(null) as Record<string, string>
        for (const name of extraDirections.keys()) {
            const raw = rawField(snapshot, name)
            const field = decodeField(raw, block, undefined, true, aliases)
            if (field === undefined) return { backlinks }
            extra[name] = field
        }
        value.extra = extra
    }
    return { value, backlinks }
}

function observedSourceSuffixes(link: Link): SourceSuffixes | undefined {
    const observed = Object.create(null) as SourceSuffixes
    for (const name of new Set([...Object.keys(link.sourceSuffixes ?? {}), ...Object.keys(link.generated ?? {})])) {
        if (Object.prototype.hasOwnProperty.call(link.pageShared ?? {}, name)) continue
        const suffix = link.generated?.[name]?.after ?? link.record?.sourceSuffixes?.[name]
        if (suffix !== undefined) observed[name] = suffix
    }
    return Object.keys(observed).length ? observed : undefined
}

function sameBacklinks(left: SyncBacklinks, right: SyncBacklinks): boolean {
    return left[0] === right[0] && left[1] === right[1]
}

function sourceFieldsSnapshot(snapshot: NoteSnapshot, bullet: SourceCard, generated?: SourceFieldUpdates, written = false): NoteSnapshot | undefined {
    if (!generated) return snapshot
    const fields = { ...snapshot.fields }
    const pair = explicitBlock(bullet)?.fieldPair ?? ['Front', 'Back']
    for (const [name, update] of Object.entries(generated)) {
        const raw = rawField(snapshot, name)
        const suffix = written ? update.after : update.before
        if (raw === undefined || !raw.endsWith(suffix)) return
        const body = raw.slice(0, raw.length - suffix.length)
        if (!pair.includes(name) && body !== update.body) return
        // Preserve Anki's actual field order when stripping generated File/Context suffixes.
        const field = fields[name]
        if (!isRecord(field)) return
        fields[name] = { ...field, value: body }
    }
    return { ...snapshot, fields }
}

function matchesPreview(snapshot: NoteSnapshot | undefined, link: Link, expected = link.anki, written = false): boolean {
    if (link.imageUnchanged && !link.imageUnchanged()) return false
    if (!snapshot || snapshot.modelName !== link.model || link.cardIds && !sameCardIds(snapshot.cards, link.cardIds)) return false
    const clean = sourceFieldsSnapshot(snapshot, link.bullet, link.generated, written)
    const remote = clean && decodeAnkiNote(clean, link.bullet, link.extraDirections, link.audio?.aliases)
    return !!remote?.value && syncValuesEqual(remote.value, expected) && sameBacklinks(remote.backlinks, link.ankiBacklinks)
}

// A one-way export can establish a newer baseline while an older two-way checkpoint
// still equals one side, particularly after someone deliberately restores an older value.
async function confirmedPairBases(link: Link, note: NoteSnapshot, history: () => Promise<OneWayHistory>): Promise<PairBases | undefined> {
    if (!link.exportedPair || link.record?.pending) return
    const different = (['front', 'back'] as const).filter(field => !fieldEqual(link.obsidian, link.anki, field))
    if (!different.length) return
    const prior = (await history()).get(link.bullet.id, note.modelName)
    if (!prior) return
    const pair = explicitBlock(link.bullet)?.fieldPair ?? ['Front', 'Back']
    const anchor = link.record?.pairReceipt
    const bases: PairBases = {}
    for (const field of different) {
        const name = pair[field === 'front' ? 0 : 1]
        const hash = prior.fields[name]
        const raw = rawField(note, name)
        if (!hash || raw === undefined) continue
        if (anchor?.model === note.modelName && hash === anchor[field]) continue
        const common = matchesConfirmedField(hash, raw) ? link.anki[field] :
            matchesConfirmedField(hash, link.exportedPair[field]) ? link.obsidian[field] : null
        if (link.record?.base && anchor?.model !== note.modelName) {
            // Legacy checkpoints cannot prove which of two incompatible histories is newer.
            if (common === null || common.normalize('NFC') !== link.record.base[field].normalize('NFC')) bases[field] = null
        } else bases[field] = common
    }
    return bases
}

function tagSetsEqual(left: string[], right: string[]): boolean {
    const keys = new Set(left.map(tag => tag.toLowerCase()))
    return keys.size === right.length && right.every(tag => keys.has(tag.toLowerCase()))
}

function valueFor(value: SyncValue, field: SyncField): string {
    return field === 'tags' ? value.tags.join(' · ') : value[field]
}

function readLocalCard(content: string, bullet: SourceCard, note: CardPreviewCandidate['note'],
    fileTags: readonly string[], yamlTags: readonly string[]): LocalCard | undefined {
    const { id, front, back } = bullet
    const block = explicitBlock(bullet)
    if (block && (note.modelName !== block.model || !block.explicitFields.has('Front') || (block.fieldPair?.[1] !== '' && !block.explicitFields.has('Back')))) return
    const matches = (name: string, value: string, allowEmpty = false) => {
        const html = note.fields[name]
        const backlink = (!allowEmpty || name === (block?.fieldPair?.[1] ?? 'Back')) && typeof html === 'string' ? readGeneratedAnkiBacklink(html, id) : undefined
        return (block ? isEditableBlockField(value, block, allowEmpty) : isEditableMarkdownField(value)) &&
            decodeField(html, block, backlink, allowEmpty, localAudioLinks(value))?.normalize('NFC') === value.normalize('NFC')
    }
    if (!matches(block?.fieldPair?.[0] ?? 'Front', front)) return
    if (block?.format === 'study-image') {
        if (!block.fieldPair || !matchesStudyImage(note.fields[block.fieldPair[1]], back)) return
    } else if (block?.fieldPair?.[1] !== '' && !matches(block?.fieldPair?.[1] ?? 'Back', back, hasLinkedAnswerSlot(block?.format))) return
    const allTags = mergeTags(note.tags.flatMap(tag => tag.split(/\s+/u)), fileTags, yamlTags)
    const inheritedTags = block?.format === 'page' ? pageContentTags(allTags) : allTags
    const tags = normalizeSyncTags(reconcileCardTags(inheritedTags, readCardTagOverride(content, bullet)))
    const mapped = bullet.extra && portableCardExportRule(note)?.mappedFields
    const exportedExtras = block ? new Map(Object.entries(block.extra)
        .filter(([name]) => typeof note.fields[name] === 'string')
        .map(([name, value]) => [name, { html: note.fields[name], editable: matches(name, value, true) }] as const)) : undefined
    return { obsidian: { front, back, tags }, inheritedTags, exportedExtras, ruleFields: mapped?.length ? new Set(mapped) : undefined }
}

function fieldEqual(left: SyncValue, right: SyncValue, field: SyncField): boolean {
    return field === 'tags' ? tagSetsEqual(left.tags, right.tags)
        : left[field].normalize('NFC') === right[field].normalize('NFC')
}

function sameStoredValue(left: SyncValue, right: SyncValue): boolean {
    return left.front === right.front && left.back === right.back &&
        left.tags.length === right.tags.length && left.tags.every((tag, index) => tag === right.tags[index]) &&
        sameSyncExtras(left.extra, right.extra)
}

function activeBaseline(base: SyncValue, active: SyncValue): SyncValue {
    if (!base.extra) return base
    if (!active.extra) return { ...base, extra: undefined }
    const extra = Object.fromEntries(Object.entries(base.extra).filter(([name]) =>
        Object.prototype.hasOwnProperty.call(active.extra, name)))
    return { ...base, extra }
}

function keepFields(value: SyncValue, original: SyncValue | undefined, skipped?: readonly SyncChangeField[]): SyncValue {
    if (!skipped?.length || !original) return value
    const result = { ...value, extra: value.extra && { ...value.extra } }
    for (const field of skipped) {
        if (field === 'front' || field === 'back') result[field] = original[field]
        else if (field === 'tags') result.tags = original.tags
        else if (result.extra && original.extra?.[field.slice(6)] !== undefined) result.extra[field.slice(6)] = original.extra[field.slice(6)]
    }
    return result
}

function slotText(value: SyncValue, field: SyncChangeField): string {
    return field === 'front' || field === 'back' ? value[field] : value.extra?.[field.slice(6)] ?? ''
}

function audioSlots(link: Link): SyncChangeField[] {
    return ['front', 'back', ...Array.from(link.extraDirections?.keys() ?? [], name => `extra:${name}` as const)]
}

function selectedAudio(link: Link, target: SyncValue, skipped?: readonly SyncChangeField[]): string[] {
    return audioSlots(link).filter(slot => {
        if (skipped?.includes(slot)) return false
        const local = slotText(link.obsidian, slot), remote = slotText(link.anki, slot), next = slotText(target, slot)
        // Rewriting the text around unchanged embeds must still verify the audio
        // originally seen in the preview, including its resolved Anki filename.
        return audioChanged(local, next) || audioChanged(remote, next) ||
            (local !== next || remote !== next) && audioRefs(next).length > 0
    }).map(slot => slotText(target, slot))
}

function pendingAudio(link: Link, target: SyncValue, skipped?: readonly SyncChangeField[]): Record<string, string> | undefined {
    if (!link.audio) return
    const entries = selectedAudio(link, target, skipped).flatMap(value => audioRefs(value))
    if (entries.length) return Object.fromEntries(entries.map(({token}) => {
        const copy = link.audio!.copies.get(token)
        if (!copy) throw stalePlan()
        return [token, copy.hash]
    }))
}

function audioChanged(local: string, remote: string): boolean {
    if (!local.includes('![') && !remote.includes('![')) return false
    return JSON.stringify(audioRefs(local).map(ref => ref.token)) !== JSON.stringify(audioRefs(remote).map(ref => ref.token))
}

/** A file conflict is independent of the text timestamps. Require an explicit
 * decision and never turn a disabled direction into an implicit deletion. */
function targetFor(link: Link, choices: SyncChoices = {}): { value: SyncValue; conflicts: SyncChangeField[] } {
    const result = mergedTarget(link, choices)
    if (!link.audio) return result
    for (const field of audioSlots(link)) {
        const local = slotText(link.obsidian, field), remote = slotText(link.anki, field)
        if (!audioChanged(local, remote)) continue
        const target = slotText(result.value, field)
        const collision = conflictIn(link.audio, local)
        if (collision && !link.record?.pending && !choices[field] ||
            !link.audio.outgoing && audioChanged(remote, target) ||
            !link.audio.incoming && audioChanged(local, target)) {
            if (!result.conflicts.includes(field)) result.conflicts.push(field)
        } else if (collision && choices[field] === 'obsidian' && !link.record?.pending) {
            const next = localFork(link.audio, local)
            if (field === 'front' || field === 'back') result.value[field] = next
            else if (result.value.extra) result.value.extra[field.slice(6)] = next
        }
    }
    return result
}

function mergedTarget(link: Link, choices: SyncChoices = {}): { value: SyncValue; conflicts: SyncChangeField[] } {
    const { record, obsidian, anki } = link
    const pending = record?.pending
    const directions = link.outboundBlocked?.size ? new Map(Array.from(link.extraDirections ?? [], ([field, direction]) =>
        [field, link.outboundBlocked!.has(field) ? 'to-obsidian' : direction] as const)) : link.extraDirections
    if (pending) {
        // Resume only slots still owned by the current source. A 0.9.7 regex
        // journal can contain an extra field whose Markdown writer has been retired.
        const target = activeBaseline(pending.target, obsidian)
        if (matchesPendingSyncValue(obsidian, activeBaseline(pending.obsidian, obsidian), keepFields(target, obsidian, pending.skipped)) &&
            matchesPendingSyncValue(anki, activeBaseline(pending.anki, anki), keepFields(target, anki, pending.skipped))) {
            return { value: target, conflicts: [] }
        }
        return mergeSyncValues(undefined, obsidian, anki, choices, directions)
    }
    const merged = mergeSyncValues(record?.base, obsidian, anki, choices, directions, link.fieldBases, link.pairBases, link.initialTagBase, record?.unbasedFields)
    // A manual arrow can also reverse an ordinary baseline-derived text change.
    for (const field of ['front', 'back'] as const) {
        const choice = choices[field]
        if (choice) merged.value[field] = link[choice][field]
    }
    for (const [name, direction] of directions ?? []) {
        const choice = choices[`extra:${name}`]
        if (choice && direction === 'both' && merged.value.extra) merged.value.extra[name] = link[choice].extra![name]
    }
    for (const field of link.requiresOutboundChoice ?? []) {
        if (choices[field] !== 'obsidian' && !merged.conflicts.includes(field)) merged.conflicts.push(field)
    }
    return merged
}

/** Obsidian uses Unix milliseconds, Anki uses whole Unix seconds. Reject mixed units. */
function validFileTime(time: number): boolean {
    return Number.isFinite(time) && time >= 100_000_000_000 && time < 10_000_000_000_000
}

function validNoteTime(time: unknown): time is number {
    return typeof time === 'number' && Number.isInteger(time) && validFileTime(time * 1000)
}

function otherNoteDigest(link: Link, note: NoteSnapshot): string {
    const owned = new Set([...(explicitBlock(link.bullet)?.fieldPair ?? ['Front', 'Back']),
        ...Array.from(link.extraDirections?.keys() ?? [])])
    const other = Object.keys(note.fields).sort().filter(name => !owned.has(name)).map(name => [name, rawField(note, name)])
    return oneWayFieldDigest(JSON.stringify([note.modelName, other, [...note.tags].sort(), [...note.cards].sort((a, b) => a - b)]))
}

function addSpacingPatches(link: Link, patches: MarkdownPatch[]): void {
    for (const offset of link.spacing?.offsets ?? []) {
        const at = link.bullet.start + offset
        const adjacent = patches.find(patch => patch.start === at)
        if (adjacent) adjacent.text = ' ' + adjacent.text
        else patches.push({ start: at, end: at, text: ' ' })
    }
}

function savedCardMatchesFile(link: Link, base: SyncValue, expected: string): boolean {
    const fields: Partial<Record<'Front' | 'Back', string>> = {}
    for (const key of ['front', 'back'] as const) {
        if (!fieldEqual(base, link.obsidian, key)) fields[labels[key]] = base[key]
    }
    const extras = Object.create(null) as Record<string, string>
    for (const name of Object.keys(link.obsidian.extra ?? {})) {
        if (base.extra?.[name] === undefined) return false
        if (link.obsidian.extra![name] !== base.extra[name]) extras[name] = base.extra[name]
    }
    try {
        const text = link.source.content
        const patches = 'explicitFields' in link.bullet
            ? planExplicitBlockPatches(text, link.bullet, { ...fields, ...extras })
            : planLinkedBulletPatches(text, link.bullet, fields, undefined, extras)
        addSpacingPatches(link, patches)
        return oneWayFieldDigest(applyMarkdownPatches(text, patches)) === expected
    } catch {
        return false
    }
}

function clockReviewReason(link: Link, note: NoteSnapshot, t: UiText): string | undefined {
    const local = link.source.stamp[0], mod = note.mod
    if (!validFileTime(local) || link.source.file.stat.mtime !== local || !validNoteTime(mod)) {
        return t('A valid modification time is missing for the Obsidian file or the Anki note.',
            'Не удалось получить время изменения файла Obsidian или записи Anki.')
    }
    if (Math.floor(local / 1000) === mod) {
        return t('Both edits were saved in the same second. Anki records times in whole seconds.',
            'Обе правки сохранены в одну секунду. Anki хранит время с точностью до секунды.')
    }
    const clock = link.record?.clockContext
    const base = link.record?.base
    if (!clock || !base) {
        if (!base && !link.spacing) return
        return t('There is no confirmed edit history that identifies the later card edit.',
            'В истории сверок недостаточно данных, чтобы определить более позднюю правку карточки.')
    }
    if (local <= clock.mtime || validNoteTime(clock.mod) && mod < clock.mod) {
        return t('A modification time is inconsistent with the last confirmed sync.',
            'Время изменения расходится с данными последней подтверждённой синхронизации.')
    }
    // The older source's time bounds all its edits. Attribute the later save to this
    // card before using it for conflicts; independent fields still use their baselines.
    if (Math.floor(local / 1000) < mod) {
        if (otherNoteDigest(link, note) !== clock.other) return t('Other Anki note data changed too, so its timestamp cannot identify the later card edit.',
            'В записи Anki изменились и другие данные. По времени сохранения нельзя определить более позднюю правку карточки.')
    } else if (!savedCardMatchesFile(link, base, clock.file)) {
        return t('The Obsidian file also changed outside this card, so its timestamp cannot identify the later card edit.',
            'В файле Obsidian были и другие изменения. По времени сохранения нельзя определить более позднюю правку карточки.')
    }
}

async function fillNoteTimes(notes: ReadonlyMap<number, NoteSnapshot>, ids: readonly number[], profile: string): Promise<void> {
    // Some AnkiConnect builds provide mod only through notesModTime. Query only the
    // notes needing a clock decision. A missing optional action leaves manual review.
    const missing = ids.filter(id => notes.has(id) && !validNoteTime(notes.get(id)!.mod))
    for (let offset = 0; offset < missing.length; offset += readBatchSize) {
        const batch = missing.slice(offset, offset + readBatchSize)
        await checkPinnedAnkiProfile(profile)
        let response: unknown
        try {
            response = await auditRead('notesModTime', { notes: batch }, undefined, 5000)
        } catch {
            return
        }
        await checkPinnedAnkiProfile(profile)
        if (!isResponseList(response) || response.length !== batch.length) continue
        const requested = new Set(batch), valid = new Map<number, number>()
        for (const row of response) {
            if (!isRecord(row) || typeof row.noteId !== 'number' || !requested.delete(row.noteId)) break
            if (validNoteTime(row.mod)) valid.set(row.noteId, row.mod)
        }
        if (!requested.size) for (const [id, mod] of valid) notes.get(id)!.mod = mod
    }
}

async function recommendLatest(links: readonly Link[], rows: readonly BidirectionalPreviewRow[],
    notes: ReadonlyMap<number, NoteSnapshot>, profile: string, t: UiText): Promise<void> {
    const byId = new Map(links.map(link => [link.bullet.id, link]))
    const candidates = new Map<number, BidirectionalPreviewChange[]>()
    for (const row of rows) {
        const link = byId.get(row.id)
        if (!link || !notes.has(row.id) || link.record?.pending || row.issues?.length || row.duplicates?.length) continue
        const changes = row.changes.filter(change => change.decision === 'conflict' && change.canChooseDirection && !change.allowedSide && !audioChanged(change.obsidian, change.anki))
        if (changes.length) candidates.set(row.id, changes)
    }
    await fillNoteTimes(notes, [...candidates.keys()], profile)
    for (const [id, changes] of candidates) {
        const link = byId.get(id)!, note = notes.get(id)!
        const reason = clockReviewReason(link, note, t)
        for (const change of changes) {
            const field = change.key.slice(String(id).length + 1)
            const anchor = field === 'front' || field === 'back' ? link.pairBases?.[field] : link.fieldBases?.get(field.slice(6))
            if (link.record?.base && anchor === null) {
                change.reviewReason = t('The two sync histories disagree about the last shared value.',
                    'В истории односторонней и двусторонней синхронизации сохранены разные версии этого поля.')
            } else if (reason) change.reviewReason = reason
            else {
                link.clockMod = note.mod!
                change.recommendedSide = Math.floor(link.source.stamp[0] / 1000) > note.mod! ? 'obsidian' : 'anki'
            }
        }
    }
}

async function readPlannedNotes(items: readonly Operation[], profile: string): Promise<Map<number, NoteSnapshot>> {
    const notes = await readNotes(items.map(({link}) => link.bullet.id), profile)
    const timed = items.filter(({link}) => link.clockMod !== undefined)
    await fillNoteTimes(notes, timed.map(({link}) => link.bullet.id), profile)
    for (const {link} of timed) {
        if (notes.get(link.bullet.id)?.mod !== link.clockMod || link.source.file.stat.mtime !== link.source.stamp[0]) throw stalePlan()
    }
    return notes
}

function previewSourceChanges(id: number, generated?: SourceFieldUpdates): BidirectionalPreviewChange[] {
    const rows: BidirectionalPreviewChange[] = []
    for (const [name, update] of Object.entries(generated ?? {})) {
        if (update.before !== update.after) rows.push({ key: id + ':source:' + name, field: name,
            obsidian: update.after, anki: update.before, merged: update.after, decision: 'obsidian' })
    }
    return rows
}

// Keep the full native syntax in the expanded field diff and the undo receipt.
function noteCaption(link: Link, value = link.obsidian): string {
    const format = explicitBlock(link.bullet)?.format
    if (format === 'study-image') return value.back.slice(3, -2).split('/').pop()!
    if (format === 'study-cloze') return value.front.replace(/\{\{c\d+::([^{}]+)\}\}/gu,
        (_token, body: string) => body.split('::', 1)[0])
    return value.front
}

function previewChanges(link: Link): BidirectionalPreviewChange[] {
    const target = targetFor(link)
    link = resolvedPageContext(link, target.value.front)
    const rows = fields.flatMap((field): BidirectionalPreviewChange[] => {
        if (link.record?.pending?.skipped?.includes(field)) return []
        const base = field === 'tags' || link.pairBases?.[field] === null ? undefined :
            link.pairBases?.[field] ?? (link.record?.unbasedFields?.includes(field) ? undefined : link.record?.base?.[field])
        const sameAsLocal = fieldEqual(target.value, link.obsidian, field)
        const sameAsRemote = fieldEqual(target.value, link.anki, field)
        if (sameAsLocal && sameAsRemote) return []
        return [{
            key: `${link.bullet.id}:${field}`, field: field === 'tags' ? labels[field] :
                explicitBlock(link.bullet)?.fieldPair?.[field === 'front' ? 0 : 1] ?? labels[field],
            obsidian: valueFor(link.obsidian, field), anki: valueFor(link.anki, field),
            decision: target.conflicts.includes(field) ? 'conflict' : sameAsLocal ? 'obsidian' : sameAsRemote ? 'anki' : 'merge',
            merged: valueFor(target.value, field),
            collision: target.conflicts.includes(field) && base !== undefined && !link.record?.pending &&
                valueFor(link.obsidian, field).normalize('NFC') !== base.normalize('NFC') &&
                valueFor(link.anki, field).normalize('NFC') !== base.normalize('NFC'),
            canChooseDirection: field !== 'tags' && !link.record?.pending,
        }]
    })
    rows.push(...previewSourceChanges(link.bullet.id, link.generated))
    if (!link.extraDirections?.size) return rows
    for (const [field, direction] of link.extraDirections) {
        const key = `extra:${field}` as const
        if (link.record?.pending?.skipped?.includes(key)) continue
        const local = link.obsidian.extra![field]
        const remote = link.anki.extra![field]
        if (local.normalize('NFC') === remote.normalize('NFC')) continue
        const base = link.fieldBases?.has(field) ? link.fieldBases.get(field) :
            link.record?.unbasedFields?.includes(key) ? undefined : link.record?.base?.extra?.[field]
        const merged = target.value.extra![field]
        rows.push({ key: `${link.bullet.id}:${key}`, field, obsidian: local, anki: remote, merged,
            decision: target.conflicts.includes(key) ? 'conflict'
                : merged.normalize('NFC') === local.normalize('NFC') ? 'obsidian' : 'anki',
            collision: target.conflicts.includes(key) && direction === 'both' && typeof base === 'string' &&
                !link.record?.pending && local.normalize('NFC') !== base.normalize('NFC') && remote.normalize('NFC') !== base.normalize('NFC'),
            canSkip: !link.record?.pending,
            canChooseDirection: !link.record?.pending && direction === 'both' && !link.outboundBlocked?.has(field),
            allowedSide: direction === 'to-anki' ? 'obsidian'
                : direction === 'to-obsidian' || link.outboundBlocked?.has(field) ? 'anki' : undefined })
    }
    return rows
}

/** Generate Context from the same title that the conflict choice or incoming edit will put in Markdown. */
function resolvedPageContext(link: Link, title: string): Link {
    const field = link.pageContextField
    if (!field || !link.generated || title === link.obsidian.front) return link
    const update = link.generated[field]
    if (!update) return link
    const original = pageSourceContext(link.source.path, link.obsidian.front)
    const next = pageSourceContext(link.source.path, title)
    // File and Context may be assigned to one service field. Respect either suffix order.
    const formatted = link.sourceSuffixes?.[field] ?? update.after
    const localAfter = formatted.startsWith(original) ? next + formatted.slice(original.length) :
        formatted.endsWith(original) ? formatted.slice(0, -original.length) + next : undefined
    if (!localAfter) return link
    return { ...link, generated: { ...link.generated, [field]: { ...update, after: withSourceContext(update.after, next) } },
        sourceSuffixes: { ...link.sourceSuffixes, [field]: localAfter } }
}

async function readModelTemplateFields(modelName: string): Promise<ReadonlySet<string> | undefined> {
    try {
        const response = await auditRead('multi', { actions: [{ action: 'modelTemplates', version: 6, params: { modelName } }] },
            undefined, 5_000)
        const row = isResponseList(response) && response.length === 1 ? response[0] : undefined
        return isRecord(row) && row.error === null ? readTemplateFieldReferences(row.result) : undefined
    } catch {
        return undefined
    }
}

let cachedEmptyFieldHash: string | undefined
function emptyNamedFieldHash(): string { return cachedEmptyFieldHash ??= oneWayFieldDigest('') }

async function additionalObservation(plugin: MyPlugin, snapshot: NoteSnapshot, bullet: SourceCard,
    configured: ReadonlyMap<string, BidirectionalFieldDirection> | undefined, record: SyncRecord | undefined,
    templateFields: () => Promise<ReadonlySet<string> | undefined>, localCard: LocalCard,
    priorOneWay: () => Promise<OneWayHistory>, aliases?: ReadonlyMap<string, string>): Promise<{
    directions?: Map<string, BidirectionalFieldDirection>
    fieldBases?: Map<string, string | null>
    releaseOneWayField?: boolean
    outboundBlocked?: Set<string>
    local?: Record<string, string>
    remote?: Record<string, string>
    issues?: string[]
    blocked?: boolean
}> {
    const pending = record?.pending
    const wanted = pending?.extraDirections
    if (pending && !wanted && !Object.keys(pending.target.extra ?? {}).length) return {}
    if (!bullet.extra && !pending) return {}
    const t = uiFor(plugin.settings)
    const issues: string[] = []
    const local = Object.create(null) as Record<string, string>
    const remote = Object.create(null) as Record<string, string>
    const directions = new Map<string, BidirectionalFieldDirection>()
    const outboundBlocked = new Set<string>()
    const block = explicitBlock(bullet)
    const marker = block?.format?.startsWith('marker-')
    const named = block?.format === 'page' || block?.namedFieldInsertAt !== undefined
    const schema = plugin.fields_dict?.[snapshot.modelName]
    const candidates = new Set(Object.keys(bullet.extra ?? {}))
    if (named && block) for (const name of block.pageOptionalFieldNames ?? schema ?? []) {
        if (isWritableBlockExtraName(name) && !block.fieldPair?.includes(name) &&
            Object.prototype.hasOwnProperty.call(snapshot.fields, name)) candidates.add(name)
    }
    const fieldBases = new Map<string, string | null>()
    let history: OneWayRecord | undefined
    let checkedHistory = false
    const namedHistory = async () => {
        if (!checkedHistory) {
            history = (await priorOneWay()).get(bullet.id, snapshot.modelName)
            checkedHistory = true
        }
        return history
    }
    let releaseOneWayField = false
    for (const name of candidates) {
        if (wanted && !Object.prototype.hasOwnProperty.call(wanted, name)) continue
        if (localCard.frozenFields?.has(name) || localCard.sourceSuffixes?.[name] ||
            isGeneratedBidirectionalField(plugin.settings, snapshot.modelName, name)) continue
        const present = Object.prototype.hasOwnProperty.call(bullet.extra ?? {}, name)
        const value = present ? bullet.extra![name] : ''
        const direction = configured?.get(name) ?? ((block?.layout || named || marker) && isBidirectionalFieldName(name) ? 'both' : undefined)
        if (block && !direction && !wanted) continue
        let previous: string | null | undefined = record?.namedFieldModel === snapshot.modelName ? record.base?.extra?.[name] : undefined
        const raw = rawField(snapshot, name)
        if (block?.linkedRoute && name === 'Source' && !present && !wanted && !configured?.has(name) && previous === undefined) {
            if (!(await namedHistory())?.namedFields?.includes(name)) continue
        }
        if (localCard.ruleFields?.has(name)) {
            issues.push(t(`Additional field “${name}” is managed by an export rule.`,
                `Дополнительное поле «${name}» управляется правилом экспорта.`))
            continue
        }
        if (!direction) {
            issues.push(t(`Additional field “${name}” has no editable rule for this note type.`,
                `У дополнительного поля «${name}» нет редактируемого правила для этого типа записи.`))
            continue
        }
        const field = decodeField(raw, block, undefined, true, aliases)
        const exported = localCard.exportedExtras?.get(name)
        if (present && (block ? !exported?.editable : value !== '' && !isEditableMarkdownField(value)) || field === undefined) {
            // A matching rendered wiki link or rich field can stay untouched while other fields sync.
            if (!pending && present && exported && sameFieldValue(raw, exported.html)) continue
            issues.push(block ? t(`Additional field “${name}” must be editable plain text in both apps.`,
                `Дополнительное поле «${name}» должно содержать редактируемый простой текст в обеих программах.`)
                : t(`Additional field “${name}” must be a reversible single line of text in both apps.`,
                    `Дополнительное поле «${name}» должно быть простой редактируемой строкой в обеих программах.`))
            continue
        }
        if (named && !pending && (!present || value.normalize('NFC') !== field.normalize('NFC'))) {
            // The profile-specific receipt stores the verified HTML. Compare bytes from
            // the same exporter and Anki read used by one-way sync, including line breaks.
            const prior = await namedHistory()
            const hash = prior?.fields[name]
            if (prior?.namedFields && hash) {
                const owned = prior.namedFields.includes(name)
                if (owned && !present && !field) releaseOneWayField = true
                if (hash === emptyNamedFieldHash()) previous = ''
                else if (owned) {
                    const localHtml = exported?.html
                    previous = matchesConfirmedField(hash, raw!) ? field :
                        localHtml !== undefined && matchesConfirmedField(hash, localHtml) ? value : null
                }
                if (previous !== undefined) fieldBases.set(name, previous)
            }
        }
        if (!present) {
            if (!wanted && direction === 'to-anki' && previous === undefined) continue
            if (!wanted && previous === undefined && field === '') continue
            // Old checkpoints could contain obsolete values for an omitted field. In
            // the absence of a named receipt, a remote-only value is a new local line.
            fieldBases.set(name, direction === 'to-obsidian' || previous === undefined ? '' : previous)
        }
        const base = fieldBases.has(name) ? fieldBases.get(name) : record?.base?.extra?.[name]
        const remoteOnly = direction !== 'to-anki' && typeof base === 'string' && value.normalize('NFC') === base.normalize('NFC')
        if (!remoteOnly && direction !== 'to-obsidian' && (value === '') !== (field === '')) {
            const references = await templateFields()
            if (!references || references.has(name.toLowerCase())) {
                issues.push(t(`Sending an empty or newly filled “${name}” to Anki may change generated cards; this write is blocked.`,
                    `Запись пустого или впервые заполненного поля «${name}» в Anki может изменить состав карточек. Эта запись заблокирована.`))
                if (direction === 'to-anki') continue
                outboundBlocked.add(name)
            }
        }
        local[name] = value
        remote[name] = field
        directions.set(name, direction)
    }
    const expected = wanted && Object.keys(wanted).filter(name => named || candidates.has(name) ||
        // The first import of an Anki-only field could have been interrupted before a 0.9.7 receipt existed.
        (record?.namedFieldModel !== snapshot.modelName && pending?.obsidian.extra?.[name] !== ''))
    if (pending && (!wanted || directions.size !== expected?.length || outboundBlocked.size ||
        Array.from(directions).some(([name, direction]) => wanted[name] !== direction))) {
        return { issues: [...issues, t('Restore the additional field markers and directions before resuming the unconfirmed write.',
            'Восстановите маркеры и направления дополнительных полей перед продолжением неподтверждённой записи.')], blocked: true }
    }
    return directions.size ? { directions, releaseOneWayField, fieldBases: fieldBases.size ? fieldBases : undefined, outboundBlocked: outboundBlocked.size ? outboundBlocked : undefined, local, remote, issues } : { issues }
}

/** Field order in a table is independent of the model. Select the stable internal
 * pair by model order and leave all other mapped fields attached to their own names. */
function markerSourceCard(text: string, record: MarkerRecord, schema: readonly string[]): BidirectionalBlock | undefined {
    if (!record.id || record.idStart === undefined) return
    const names = schema.filter(name => Object.hasOwn(record.fields, name))
    if (!names.length) return
    const first = names.includes('Front') ? 'Front' : names.find(name => name !== 'Back') ?? names[0]
    const second = names.find(name => name === 'Back' && name !== first) ?? names.find(name => name !== first) ?? ''
    const fields = new Map<string, import('./bidirectional-blocks').ExplicitFieldSpan>()
    const extra = Object.create(null) as Record<string, string>
    for (const name of names) {
        const key = name === first ? 'Front' : name === second ? 'Back' : name
        const field = record.fields[name]
        fields.set(key, { ...field, spaceWhenFilled: record.rule.format === 'block' && text[field.start - 1] === ':' })
        if (key !== 'Front' && key !== 'Back') extra[name] = field.value
    }
    return { start: record.start, end: record.end, line: record.line,
        endLine: record.line + (text.slice(record.start, record.end).match(/\n/g)?.length ?? 0),
        model: record.rule.model, id: record.id, idStart: record.idStart, eol: record.eol, begin: '', closing: '',
        format: record.rule.format === 'table' ? 'marker-table' : 'marker-block',
        fieldPair: [first, second], front: record.fields[first].value, back: record.fields[second]?.value ?? '',
        explicitFields: fields, extra }
}

function readSourceCards(text: string, syntax: DuplicateMarkerSyntax, expressions: Readonly<Record<string, string>>,
    pageModel: string | undefined, readers: ReturnType<typeof presetReaders>,
    markers: readonly { id: number; line: number; column: number }[], modelFields: Plan['modelFields'], cursorId?: number,
    rules?: readonly MarkerRule[], onProblem?: (problem: MarkerRuleIssue) => void): SourceCard[] {
    const marked: BidirectionalBlock[] = []
    if (rules?.length && text.includes('@')) {
        const parsed = readMarkerRecords(text, rules, modelFields)
        if (onProblem && parsed.issues.length) {
            const accepted = new Set(parsed.records.map(record => record.idStart))
            const reported = new Set<MarkerRuleIssue>()
            const issueAt = markerIssueAt(parsed.ranges, parsed.issues)
            const starts = [0, ...Array.from(text.matchAll(/\r\n?|\n/g), match => match.index + match[0].length)]
            for (const marker of markers) {
                const offset = starts[marker.line - 1] + marker.column
                if (accepted.has(offset)) continue
                const problem = issueAt(offset)
                if (problem) {
                    reported.add(problem)
                    onProblem({ ...problem, id: marker.id })
                }
            }
            for (const problem of parsed.issues) if (!reported.has(problem)) onProblem(problem)
        }
        for (const record of parsed.records) {
            const block = markerSourceCard(text, record, modelFields[record.rule.model] ?? [])
            if (block) marked.push(block)
        }
        // Reserve malformed blocks too, so no fallback reader can claim their fields.
        text = maskMarkdownSpans(text, parsed.ranges)
    }
    const page = readPageCard(text, expressions, syntax, pageModel)
    if (!page) text = maskLegacyFieldSections(text)
    const sections = text.includes('#anki-section') ? readSectionCards(text, expressions, page, syntax) : []
    if (page) {
        const card = pageBlock(page, modelFields[page.model])
        return card ? [...marked, card] : marked
    }
    text = maskSectionCards(text, sections)
    const blocks = marked.concat(findBidirectionalBlocks(text, syntax, modelFields))
    for (const section of sections) {
        const block = linkedSectionBlock(section, modelFields[section.model])
        if (block) blocks.push(block)
    }
    const inspected = findLinkedBullets(text, readers.length > 0, syntax, Object.values(expressions).some(Boolean))
    const manual = inspected.some(bullet => bullet.separatorRepair) && Object.values(expressions).some(rule =>
        rule && !isKnowledgeRule(rule) && currentCardExpression(rule) !== remNoteExpression)
    const fallback = (bullet: LinkedBullet) => bullet.requiresExportMatch || manual && bullet.separatorRepair
    const legacy = inspected.filter(fallback)
    let bullets = legacy.length ? inspected.filter(bullet => !fallback(bullet)) : inspected
    if (bullets.length && readers.some(reader => reader.format === 'knowledge')) {
        bullets = bullets.filter(bullet => {
            if (!isKnowledgeBullet(text, bullet.start)) return true
            legacy.push(bullet)
            return false
        })
    }
    if (blocks.length && bullets.length) {
        const overlaps = makeSpanOverlap(blocks.map(block => [block.start, block.end]))
        bullets = bullets.filter(card => !overlaps(card.start, card.end))
    }
    const cards: SourceCard[] = blocks.length ? [...blocks, ...bullets] : bullets
    const ambiguous = new Set<number>()
    if (readers.length && !(bullets.length === markers.length &&
        bullets.every((bullet, i) => bullet.id === markers[i].id && bullet.markerLine === markers[i].line))) {
        const claimed = makeSpanOverlap(cards.map(card => [card.start, card.end]))
        const wanted = cursorId === undefined ? markers : markers.filter(marker => marker.id === cursorId)
        for (const block of findPresetBlocks(text, readers, wanted, claimed, syntax, issue => {
            if (issue.id !== undefined) ambiguous.add(issue.id)
            onProblem?.(issue)
        })) cards.push(block)
    }
    if (legacy.length) {
        const claimed = makeSpanOverlap(cards.map(card => [card.start, card.end]))
        for (const bullet of legacy) if (!ambiguous.has(bullet.id) && !claimed(bullet.start, bullet.end)) cards.push(bullet)
    }
    return cards
}

// One-way export resolves a built-in dictionary bullet against the note's real model. A
// Knowledge regexp assigned to another model must not displace that already linked owner.
function resolveLinkedOwners(text: string, entries: SourceCard[], syntax: DuplicateMarkerSyntax,
    expressions: Readonly<Record<string, string>>, models: ReadonlyMap<number, LinkedBulletModel>): SourceCard[] {
    if (entries.some(card => 'metadata' in card && card.separatorRepair)) entries = entries.filter(card => {
        if (!('metadata' in card) || !card.separatorRepair) return true
        const model = models.get(card.id), rule = model && expressions[model.name]
        return !rule || isKnowledgeRule(rule) || currentCardExpression(rule) === remNoteExpression
    })
    const displaced = new Set(entries.filter(card => {
        const block = explicitBlock(card)
        const model = models.get(card.id)
        return block?.format === 'knowledge' && model && block.model !== model.name &&
            expressions[model.name] !== knowledgeBulletExpression
    }).map(card => card.id))
    if (!displaced.size) return entries
    const originals = new Map(findLinkedBullets(text, true, syntax)
        .filter(bullet => displaced.has(bullet.id)).map(bullet => [bullet.id, bullet]))
    return entries.map(card => originals.get(card.id) ?? card)
}

function savedSignatures(source: SourceFile, text: string, wanted: ReadonlySet<number>, plan: Plan, syntax: DuplicateMarkerSyntax) {
    const hashes = new Map<number, string>()
    let cards = source.cards
    if (text !== source.content) {
        const commands = source.parserText === undefined ? undefined : explicitDeletes(text, syntax, plan.expressions, plan.pageModel, plan.directivePatterns)
        const view = commands?.masked ?? text
        const markers = findIdMarkers(view, syntax)
        const seen = new Set<number>(), ambiguous = new Set<number>()
        for (const marker of markers) {
            if (seen.has(marker.id)) ambiguous.add(marker.id)
            seen.add(marker.id)
        }
        cards = readSourceCards(view, syntax, plan.expressions, plan.pageModel, plan.readers, markers, plan.modelFields, plan.cursor?.id, plan.markerRules)
            .filter(card => seen.has(card.id) && !ambiguous.has(card.id))
    }
    for (const card of cards) if (wanted.has(card.id)) {
        hashes.set(card.id, deletionSignature(text, source.path, sourceRemoval(text, card)))
    }
    return hashes
}

async function buildPlan(plugin: MyPlugin, scope: Scope, currentRevision: () => number,
    pathRevision: (path: string) => number, expected?: ReadonlyMap<string, string>, pinnedProfile?: string, deferred = new Map<string, string>(),
): Promise<Plan> {
    const startRevision = currentRevision()
    const config = configuration(plugin)
    const { app } = plugin
    const { vault } = app
    const target = scope.card
    const t = uiFor(plugin.settings)
    const changedCard = () => new Error(t('The selected card, its sync settings or its location changed. Open the card preview again.',
        'Изменились выбранная карточка, её положение или настройки. Откройте предпросмотр карточки снова.'))
    if (target) {
        if (!target.id || target.configuration !== cursorConfiguration(plugin)) throw changedCard()
        checkCursorEditors(plugin, target)
    }
    const folderScope = resolveSyncScope(plugin)
    const current = scope.currentFile?.file
    if (scope.currentFile && (current?.path !== scope.currentFile.path || !folderScope.allFiles.includes(scope.currentFile.file))) {
        throw new Error(t('The selected Markdown file was moved or removed. Run the command again.',
            'Выбранный Markdown-файл перемещён или удалён. Повторите команду.'))
    }
    const selected = current || scope.paths || target
        ? new Set(folderScope.files.filter(file =>
            (!current || file === current) && (!scope.paths || scope.paths.has(file.path)) &&
            (!target || file.path === target.path),
        ).map(file => file.path))
        : folderScope.paths
    if (current && !selected.has(current.path)) {
        if (folderScope.excludes(current.path)) throw new Error(`The current note is excluded by "${folderScope.label}".`)
        throw new Error(`The current note is outside the selected scan area (${folderScope.label}).`)
    }
    if ((target || scope.paths?.size) && !selected.size) {
        throw new Error(`The selected files are outside "${folderScope.label}" or no longer exist.`)
    }
    const editorFile = target ? null : current ?? app.workspace.getActiveFile?.()
    const newCardSource = editorFile && selected.has(editorFile.path) ? editorFile : undefined
    const profile = await requireExpectedAnkiProfile(plugin, pinnedProfile ?? target?.profile)
    await verifyStudyBindings(plugin, profile)
    const statePath = protectedStatePath(plugin)
    const state = await BidirectionalState.open(vault.adapter, statePath, profile)
    let history: Promise<OneWayHistory> | undefined
    const priorOneWay = () => history ??= openOneWayHistory(plugin, profile)
    const extraRules = new Map<string, Map<string, BidirectionalFieldDirection>>()
    for (const { model, field, direction } of readBidirectionalFieldRules(plugin.settings.BIDIRECTIONAL_FIELDS)) {
        const fields = extraRules.get(model) ?? new Map<string, BidirectionalFieldDirection>()
        fields.set(field, direction)
        extraRules.set(model, fields)
    }
    const modelTemplates = new Map<string, Promise<ReadonlySet<string> | undefined>>()
    const templateFieldsFor = (model: string): Promise<ReadonlySet<string> | undefined> => {
        let read = modelTemplates.get(model)
        if (!read) {
            read = readModelTemplateFields(model)
            modelTemplates.set(model, read)
        }
        return read
    }
    const data = await settingToData(app, plugin.settings, plugin.fields_dict, [])
    const directivePatterns = [data.DECK_REGEXP, data.TAG_REGEXP, data.FROZEN_REGEXP]
    const readers = presetReaders(data.custom_regexps, data.fields_dict)
    const studyEnabled = readers.some(reader => reader.study)
    const verifiedAudio = audioVerification()
    const checkImage = readers.some(reader => reader.format === 'study-image') ? studyImages(plugin, profile) : undefined
    const cacheKey = !data.add_context && !scope.force ? JSON.stringify([config, profile, vault.getName()]) : undefined
    const previousSources = warmSources.get(plugin)
    const cachedFiles = cacheKey !== undefined && previousSources?.key === cacheKey ? previousSources.files : undefined
    const cachedSource = (file: TFile, path: string, stamp: SourceStamp): CachedSource | undefined => {
        const cached = cachedFiles?.get(path)
        return cached?.file === file && stamp.every((part, index) => part === cached.stamp[index]) ? cached : undefined
    }
    const sources: SourceFile[] = []
    const unmatchedMarkers: VaultIdLocation[] = []
    const issues: string[] = []
    const rows: BidirectionalPreviewRow[] = []
    const formatSources: Plan['formatSources'] = new Map()
    const deletions = new Map<SourceFile, DeleteFile>()
    const dirty = dirtyFiles(plugin)
    // A manual action must see saved edits even when a sync provider preserved the timestamps and size.
    const manualPath = scope.scheduled ? undefined : target?.path ?? newCardSource?.path
    const index = await indexVaultIds(plugin, folderScope.allFiles, plugin.settings.Syntax, pathRevision, {
        force: scope.force,
        needsContent: (path, file) => selected.has(path) && !dirty.has(path) &&
            (expected?.has(path) || path === manualPath || scope.paths?.has(path) || !cachedSource(file, path, sourceStamp(file, pathRevision(path)))),
        onFile: (file, path, markers, content) => {
            if (!selected.has(path) || deferred.has(path)) return
            const saved = expected?.get(path)
            if (saved !== undefined && (content === undefined || !sameEditorText(content, saved))) {
                deferred.set(path, path + ': ' + t('The saved file differs from the editor. Wait for saving to finish and retry.',
                    'Сохранённый файл отличается от текста в редакторе. Дождитесь сохранения и повторите синхронизацию.'))
                return
            }
            if (dirty.has(path)) {
                deferred.set(path, path + ': ' + t('Save the open note before syncing it.', 'Сохраните открытую заметку и повторите синхронизацию.'))
                return
            }
            const stamp = sourceStamp(file, pathRevision(path))
            const previous = cachedSource(file, path, stamp)
            const cached = content === undefined || previous?.content === content ? previous : undefined
            const text = content ?? cached?.content
            if (text === undefined) throw new Error('the file changed during the preview')
            if (!cached && readRecoveryMarker(text)) {
                issues.push(`${path}: use Review Pending Anki Creations before syncing this note.`)
                return
            }
            const offset = target ? cursorCardOffset(target, path, text) : undefined
            let suspendMarkers: ReturnType<typeof readSuspendMarkers>
            try {
                suspendMarkers = cached?.markers ?? readSuspendMarkers(text, plugin.settings.Syntax)
            } catch (error) {
                issues.push(path + ': ' + (error instanceof Error ? error.message : String(error)))
                return
            }
            let commands: ExplicitDeletes | undefined
            try {
                commands = explicitDeletes(text, plugin.settings.Syntax, data.custom_regexps, data.page_model, directivePatterns)
                // A DELETE-only source may bypass the regular parser. Apply the same deck check before queuing it.
                if (commands && data.DECK_REGEXP) readDeckDirective(text, data.DECK_REGEXP)
            }
            catch (error) { issues.push(path + ': ' + String(error)); return }
            const parserText = commands?.masked ?? text
            const source: SourceFile = { path, file, content: text, cards: [], stamp, markers: suspendMarkers,
                parserText: commands ? parserText : undefined }
            if (commands && !target) deletions.set(source, { commands, removals: [], evidence: new Map() })
            let cards = cached?.entries
            const malformedOwners = new Set<number>()
            if (!cards) {
                try {
                    cards = readSourceCards(parserText, plugin.settings.Syntax, data.custom_regexps, data.page_model,
                        readers, markers, data.fields_dict, target?.id, data.markdown_rules, problem => {
                            source.malformedMarkerRules = true
                            if (offset !== undefined && (offset < problem.start || offset >= problem.end)) return
                            const reason = t(problem.message, problem.russianMessage)
                            if (problem.id !== undefined) {
                                malformedOwners.add(problem.id)
                                rows.push({ path, id: problem.id, line: problem.line, endLine: problem.line, changes: [],
                                    issues: [reason], recoverable: true, issueKind: 'format' })
                            } else {
                                issues.push(t('Markdown format (code 5)', 'Формат Markdown (код 5)') + ' · ' + path + ':' + problem.line + ' · ' + reason)
                            }
                        })
                } catch (error) {
                    issues.push(path + ': ' + (error instanceof Error ? error.message : String(error)))
                    return
                }
            }
            if (target && offset !== undefined) {
                const matches = cards.filter(card => containsCardOffset(card, text, offset))
                if (matches.length !== 1 || matches[0].id !== target.id) {
                    throw new Error(t('The card at this position has no verified two-way field mapping.',
                        'Для карточки в этой позиции не подтверждено сопоставление полей двусторонней синхронизации.'))
                }
                sources.push({ ...source, cards: matches, parseIds: markers.map(marker => marker.id) })
                return
            }
            const supportedIds = new Set([...cards.map(card => card.id), ...(commands?.directives.map(d => d.id) ?? [])])
            for (const marker of markers) if (!supportedIds.has(marker.id) && !malformedOwners.has(marker.id)) unmatchedMarkers.push(marker)
            if (cards.length) { source.cards = cards; sources.push(source) }
        },
    })
    // A buffered owner may appear in an unsaved split even though its on-disk file has no ID.
    for (const owner of expected || scope.scheduled || deferred.size ? pendingEditorOwners(plugin, new Set(deferred.keys())) : []) {
        const first = index.first.get(owner.id)
        if (!first || first.path === owner.path) continue
        const group = index.duplicates.get(owner.id) ?? [first]
        if (!group.some(location => location.path === owner.path)) group.push(owner)
        index.duplicates.set(owner.id, group)
    }
    issues.push(...deferred.values())
    const scannedIds = new Set([...sources.flatMap(source => source.cards.map(card => card.id)),
        ...Array.from(deletions.values()).flatMap(group => group.commands!.directives.map(d => d.id))])
    const noteIds = Array.from(scannedIds)
    // Count linked records rejected by the Markdown parser once, without fetching them from Anki.
    for (const { id } of rows) if (Number.isSafeInteger(id) && id > 0) scannedIds.add(id)
    for (const { path, id, line } of unmatchedMarkers) {
        scannedIds.add(id)
        const duplicates = index.duplicates.get(id)
        const message = duplicates
            ? t(`Duplicate Anki ID ${id}. Keep this ID in one source.`, `Дубликат ID Anki ${id}. Оставьте его в одном источнике.`)
            : t(`Could not match Anki ID ${id} to editable card fields. Check the card boundaries and rule.`,
                `Не удалось сопоставить ID Anki ${id} с полями карточки. Проверьте границы карточки и правило.`)
        rows.push({ path, id, line: line - 1, markerLine: line, changes: [], issues: [message], duplicates,
            recoverable: true, issueKind: duplicates ? 'duplicateId' : 'marker' })
    }
    for (const { path, message } of index.errors) issues.push(`${path}: ${message}`)
    if (noteIds.length) await requireExpectedAnkiProfile(plugin, profile)
    const deletionMode = afterDeleteMode(plugin.settings)
    const trashPages = plugin.settings.TRASH_DELETED_PAGES === true
    const missing = new Set<number>()
    const snapshots = await readNotes(noteIds, profile, missing)
    const descriptions = {
        'trash-page': t('Move page to trash', 'Переместить страницу в корзину'),
        'remove-block': t('Remove source block', 'Удалить исходный блок'),
        'strike-block': t('Strike through the entire card', 'Зачеркнуть всю карточку'),
        'hide-block': t('Hide the card in an HTML comment', 'Скрыть карточку в HTML-комментарии'),
        'mark-block': t('Keep source and mark it as deleted', 'Сохранить текст и отметить удаление'),
        'keep-private-page': t('Keep the page and ID to protect private notes after the answer', 'Сохранить страницу и ID для защиты личных заметок после ответа'),
        'clear-command': t('Clear the command and keep the source and ID', 'Убрать команду, сохранить текст и ID'),
        'clear-command-and-id': t('Clear standalone command and ID', 'Убрать отдельную команду и её ID'),
    }
    for (const [source, group] of deletions) {
        for (const directive of group.commands!.directives) {
            const { id } = directive
            const owner = index.first.get(id)
            const snap = snapshots.get(id)
            const row = { path: source.path, id, markerLine: owner?.line, changes: [] }
            if (!index.complete || owner?.path !== source.path || index.duplicates.has(id) || state.get(id)?.pending ||
                !snap && !missing.has(id)) {
                rows.push({ ...row, issues: [t('Could not verify this deletion command.', 'Не удалось проверить команду удаления.')] })
                continue
            }
            group.evidence.set(id, snap ? snapshotKey(snap) : null)
            const effect = localDeleteEffect(directive, deletionMode, trashPages)
            const local = descriptions[effect]
            rows.push({ ...row, changes: [{ key: String(id) + ':delete', field: t('Delete Anki note', 'Удалить запись Anki'),
                obsidian: local, anki: snap ? snap.modelName : t('Already absent', 'Уже отсутствует'), decision: 'obsidian' }] })
        }
        if (!group.evidence.size) deletions.delete(source)
    }
    const suspendInputs = new Map<number, readonly number[]>()
    const numbered = new Set<number>()
    for (const source of sources) for (const { id } of source.cards) {
        const snapshot = snapshots.get(id)
        if (!snapshot?.cards.length || index.duplicates.has(id)) continue
        suspendInputs.set(id, snapshot.cards)
        const base = state.get(id)?.suspension
        if (Array.isArray(source.markers.get(id)?.selection) || base?.cards.some(([, number]) => number !== null)) numbered.add(id)
    }
    const statuses = await readSuspendCards(profile, suspendInputs, numbered)
    const pauses: PauseUpdate[] = []
    const models = new Map<number, SourceModel>()
    const schemas = new Map<string, SourceModel>()
    const markedModels = new Set(data.markdown_rules?.map(rule => rule.model))
    for (const [id, snapshot] of snapshots) {
        const names = Object.keys(snapshot.fields)
        if ((!names.includes('Front') || !names.includes('Back')) && (!names.includes('Question') || !names.includes('Answer')) &&
            !isDeckPageSchema(snapshot.modelName, names) && !markedModels.has(snapshot.modelName)) continue
        const key = JSON.stringify([snapshot.modelName, names])
        let model = schemas.get(key)
        if (!model) {
            model = { key, name: snapshot.modelName, fieldNames: new Set(names) }
            schemas.set(key, model)
        }
        models.set(id, model)
    }
    const manager = new FileManager(app, data, [], {}, [])
    manager.diagnosticSyntax = plugin.settings.Syntax
    const nextFiles = new Map<string, CachedSource>()
    let cachedChars = 0
    const links: Link[] = []
    const idDate = plugin.settings.Defaults['Add Date to Anki IDs'] ? formatLocalIdDate(new Date()) : undefined
    for (const source of sources) {
        const { file, path, content, stamp } = source
        const view = source.parserText ?? content
        const originalIds = new Set(source.cards.map(card => card.id))
        const malformed = (await inspectLinkedSeparators(view, plugin.settings.Syntax, data.custom_regexps, id => snapshots.get(id)?.modelName,
            {shouldStop: () => currentRevision() !== startRevision})).filter(link => originalIds.has(link.id) && !index.duplicates.has(link.id))
        const malformedIds = new Set(malformed.map(link => link.id))
        for (const {id, issue} of malformed) {
            const row: BidirectionalPreviewRow = {path, id, line: issue.line, endLine: issue.source.endLine, markerLine: issue.markerLine,
                changes: [], issues: [exportCardIssueText(issue, t)], issueHint: formatPromptHint(issue, t), recoverable: true, issueKind: 'format'}
            rows.push(row)
            formatSources.set(row, {file, original: content, range: issue.source})
        }
        const cards = source.cards = resolveLinkedOwners(view, source.cards.filter(card => !malformedIds.has(card.id)),
            plugin.settings.Syntax, data.custom_regexps, models)
        const firstRow = rows.length
        const firstLink = links.length
        const firstPause = pauses.length
        try {
            const ids = cards.map(card => card.id)
            const sourceModels = cacheKey !== undefined && content.length <= maxCachedSourceLength
                ? ids.map(id => models.get(id)) : undefined
            const cached = cachedFiles?.get(path)
            const reused = !malformed.length && !target && cached?.file === file && cached.content === content && sourceModels &&
                sourceModels.length === cached.models.length &&
                sourceModels.every((model, index) => model?.key === cached.models[index]?.key) ? cached : undefined
            const parsed = reused ? undefined : await manager.parseMarkdown(file, source.parserText ?? content, source.parseIds ?? ids, true, models,
                cards.filter((card): card is LinkedBullet => 'metadata' in card && !card.requiresExportMatch),
                false, undefined, !!target, undefined, { shouldStop: () => currentRevision() !== startRevision })
            if (target && parsed && !malformedIds.has(target.id)) {
                const atCursor = cardAtOffset(parsed, content, cursorCardOffset(target, path, content))
                const edits = parsed.notes_to_edit.filter(edit => edit.identifier === target.id)
                if (!atCursor || atCursor.identifier !== target.id || atCursor.note.modelName !== target.model ||
                    atCursor.note.deckName !== target.deck || edits.length !== 1 || edits[0].note !== atCursor.note) throw changedCard()
            }
            if (cards.some(needsReparse)) {
                source.readAfterCustomEdit = async text => {
                    const readRevision = currentRevision()
                    const view = source.parserText === undefined ? text :
                        explicitDeletes(text, plugin.settings.Syntax, data.custom_regexps, data.page_model, directivePatterns)?.masked ?? text
                    const markers = findIdMarkers(view, plugin.settings.Syntax)
                    const located = readSourceCards(view, plugin.settings.Syntax, data.custom_regexps, data.page_model, readers, markers, data.fields_dict, undefined, data.markdown_rules)
                    const entries = resolveLinkedOwners(view, located, plugin.settings.Syntax, data.custom_regexps, models)
                    if (studyEnabled && text !== source.content) {
                        // Applying multiple field choices can create a second valid rule even if
                        // each proposed change separately matched only the original note type.
                        const next = new Map(entries.map(entry => [entry.id, explicitBlock(entry)]))
                        for (const previous of source.cards) {
                            const block = explicitBlock(previous)
                            if (!block?.layout) continue
                            const owner = next.get(block.id)
                            if (!owner || owner.model !== block.model || owner.format !== block.format) throw new Error(t(
                                'The edit changes the matching Markdown rule. Check the separators for ID ' + block.id,
                                'После правки меняется правило Markdown. Проверьте разделители у ID ' + block.id))
                        }
                    }
                    return manager.parseMarkdown(file, view, markers.map(marker => marker.id), true, models,
                        entries.filter((entry): entry is LinkedBullet => 'metadata' in entry && !entry.requiresExportMatch),
                        false, undefined, false, undefined, { shouldStop: () => currentRevision() !== readRevision })
                }
            }
            const parsedById = new Map<number, { note: CardPreviewCandidate['note']; range?: [number, number] } | null>()
            parsed?.notes_to_edit.forEach(({ identifier, note }, i) => {
                if (identifier != null) parsedById.set(identifier, parsedById.has(identifier) ? null : { note, range: parsed.auditNoteRanges?.[i] })
            })
            const fileTags = parsed?.global_tags.split(/\s+/u) ?? []
            const yamlTags = parsed ? frontmatterTags(content) : []
            const localCards = reused?.cards ?? new Map<number, LocalCard>()
            for (const card of cards) {
                // Aliases are profile-specific. Never retain one in the shared parse cache.
                const bullet = 'explicitFields' in card && card.format === 'study-image' ? { ...card } : card
                const { id } = bullet
                const block = explicitBlock(bullet)
                if ('metadata' in bullet) {
                    const model = models.get(id)?.name
                    bullet.remNoteAnswerSlot = !!model && currentCardExpression(data.custom_regexps[model] ?? '') === remNoteExpression &&
                        isRemNoteBullet(content, bullet.start)
                }
                const conflict = index.duplicates.get(id)
                const markerLine = (conflict?.find(location => location.path === path) ?? index.first.get(id))?.line
                const candidate = parsedById.get(id)
                const deck = candidate?.note.deckName ?? localCards.get(id)?.deck ?? target?.deck
                const row: BidirectionalPreviewRow = { id, path, deck, markerLine, changes: [], endLine: block?.endLine,
                    line: block?.line ?? (markerLine === undefined ? undefined : markerLine - 1) }
                if (conflict) {
                    rows.push({ ...row, issues: [`Duplicate Anki ID ${id}. Keep this ID in one source.`], duplicates: conflict, issueKind: 'duplicateId', recoverable: true })
                    continue
                }
                const snapshot = snapshots.get(id)
                if (target && snapshot && snapshot.modelName !== target.model) throw changedCard()
                const record = state.get(id)
                const sourceModel = candidate?.note.modelName ?? snapshot?.modelName
                const fileField = sourceModel && data.file_link_fields?.[sourceModel]
                const contextField = sourceModel && data.context_fields?.[sourceModel]
                const suffixes = candidate ? sourceSuffixes(candidate.note.fields, id, path, vault.getName(),
                    data.add_file_link ? fileField : undefined, data.add_context ? contextField : undefined) : localCards.get(id)?.sourceSuffixes
                const sourceBodies = candidate && suffixes ? Object.fromEntries(Object.entries(suffixes).map(([name, suffix]) =>
                    [name, candidate.note.fields[name].slice(0, -suffix.length)])) : localCards.get(id)?.sourceBodies
                const retained = snapshot && retainedSourceFields(name => rawField(snapshot, name),
                    name => sourceBodies?.[name] ?? candidate?.note.fields[name], suffixes, id, path, vault.getName(),
                    fileField, contextField, data.add_file_link, data.add_context)
                const targets = retained ? { ...suffixes, ...retained.targets } : suffixes
                const saved = record?.pending?.sourceSuffixes ?? record?.sourceSuffixes
                let generated = snapshot && targets ? observeSourceFields(snapshot.fields, targets,
                    retained && !record?.pending ? { ...retained.observed, ...saved } : saved, id, vault.getName(), sourceBodies,
                    previousPath => previousPath === path || !!record?.deletionSource && record.deletionSource ===
                        deletionSignature(content, previousPath, sourceRemoval(content, bullet)),
                    record?.pending?.targetSourceSuffixes, name => sourceBodies?.[name] === '' &&
                        (!record?.pending || record.pending.sourceSuffixes && !Object.prototype.hasOwnProperty.call(record.pending.sourceSuffixes, name)) &&
                        !(block?.fieldPair ?? ['Front', 'Back']).includes(name) &&
                        !Object.prototype.hasOwnProperty.call(bullet.extra ?? {}, name)) : undefined
                if (snapshot && targets && !generated) {
                    rows.push({ ...row, issues: [t('The generated source field in Anki changed. Review its link or heading context.',
                        'Служебное поле в Anki изменилось. Проверьте ссылку на файл или контекст заголовка.')] })
                    continue
                }
                const sharedNames = parsed?.pageCard?.sharedFields?.values
                const pageShared = candidate ? sharedNames && Object.fromEntries(Array.from(sharedNames.keys(),
                    name => [name, candidate.note.fields[name]])) : localCards.get(id)?.pageShared
                if (snapshot && pageShared) {
                    generated ??= Object.create(null) as SourceFieldUpdates
                    for (const [name, after] of Object.entries(pageShared)) {
                        const before = rawField(snapshot, name)
                        if (before === undefined || typeof after !== 'string') throw new Error(
                            'Refresh the note type to verify its shared field. / Обновите тип записи для проверки общего поля: ' + name)
                        if ((before === '') !== (after === '')) {
                            const refs = await templateFieldsFor(snapshot.modelName)
                            if (!refs || refs.has(name.toLowerCase())) throw new Error(t(
                                `Changing shared field “${name}” can affect the generated Anki cards. Review its question template first.`,
                                `Значение общего поля «${name}» может повлиять на состав карточек Anki. Проверьте лицевую сторону шаблона.`))
                        }
                        generated[name] = { before, after, body: '' }
                    }
                }
                if (generated && Object.entries(generated).some(([name, update]) => update.before !== update.after &&
                    cardFieldHazards(name, update.body + update.before, update.body + update.after).length)) {
                    rows.push({ ...row, issues: [t('Updating this source field could change the generated Anki cards.',
                        'Обновление служебного поля может изменить состав учебных карточек Anki.')] })
                    continue
                }
                const imageUnchanged = block?.format === 'study-image' ? checkImage?.(block, path) : undefined
                const clean = snapshot && sourceFieldsSnapshot(snapshot, bullet, generated)
                let audio: AudioCard | undefined
                if (clean && block?.format !== 'study-image') {
                    const pair = block?.fieldPair ?? ['Front', 'Back']
                    const watched = new Set<string>([...pair, ...Object.keys(bullet.extra ?? {})])
                    if (block?.namedFieldInsertAt !== undefined || block?.format === 'page') {
                        for (const name of block.pageOptionalFieldNames ?? data.fields_dict[clean.modelName] ?? []) {
                            if (isWritableBlockExtraName(name) && !isGeneratedBidirectionalField(plugin.settings, clean.modelName, name)) watched.add(name)
                        }
                    }
                    const raw = Array.from(watched, name => rawField(clean, name) ?? '')
                    if (raw.some(value => value.includes('[sound:')) || bullet.front.includes('![') || bullet.back.includes('![') ||
                        Object.values(bullet.extra ?? {}).some(value => value.includes('!['))) {
                        try {
                            audio = await inspectAudio(plugin, profile, path, bullet, raw, record, verifiedAudio)
                        } catch (error) {
                            if (error instanceof AnkiProfileError) throw error
                            rows.push({ ...row, caption: bullet.front, issues: [uiDiagnostic(error, t)] })
                            continue
                        }
                    }
                }
                const remote = clean && decodeAnkiNote(clean, bullet, undefined, audio?.aliases)
                const expectedLinks = record?.pending?.ankiBacklinks
                // Older pending records kept the formatter's backlink in a separate guard.
                // Validate it against the original Anki bytes before upgrading its representation.
                const checkedLinks = expectedLinks && generated && !record?.pending?.sourceSuffixes && snapshot
                    ? decodeAnkiNote(snapshot, bullet)?.backlinks : remote?.backlinks
                if (expectedLinks && checkedLinks && !sameBacklinks(checkedLinks, expectedLinks)) {
                    const fix = expectedLinks.some(link => link !== null)
                        ? 'Restore the original generated Obsidian link in Anki, then preview again.'
                        : 'Review the new generated Obsidian link in Anki and restore its previous state before retrying.'
                    rows.push({ ...row, issues: [`A previous write is still pending. ${fix}`] })
                    continue
                }
                let local = localCards.get(id)
                const range = candidate?.range
                const needsRule = 'metadata' in bullet && bullet.requiresExportMatch
                // A legacy source may only be edited when the independent forward parser claimed this exact
                // row and ID. Some older expressions include the preceding newline or skip the bullet prefix.
                const sameExport = !needsRule || candidate && range && !!data.custom_regexps[candidate.note.modelName] &&
                    range[0] >= bullet.start - (content[bullet.start - 2] === '\r' ? 2 : content[bullet.start - 1] === '\n' ? 1 : 0) &&
                    range[0] <= bullet.start + (/^ {0,3}[-+*][ \t]+/u.exec(content.slice(bullet.start, bullet.end))?.[0].length ?? 0) &&
                    range[1] === bullet.end
                const blockIsParsed = !block || range && range[0] >= block.start - block.eol.length &&
                    (block.format?.startsWith('marker-') ? range[0] === block.start : range[0] < content.indexOf('\n', block.start)) && range[1] > block.idStart &&
                    range[1] <= block.end + block.eol.length
                const capturedNames = block && (block.format || block.namedFieldInsertAt !== undefined) ? data.fields_dict[block.model] : undefined
                const mapping = block?.format === 'custom' && block.layout && plugin.settings.REGEXP_WIZARD_FIELDS?.[block.model]
                const mappedFrontAndBack = block?.format?.startsWith('marker-') ? block.fieldPair?.filter(Boolean).every(name => capturedNames?.includes(name)) : block?.layout ? block.layout.names.every((name, i) =>
                    capturedNames?.[i] === name && (!mapping || mapping[i] === name)) : block?.fieldPair ? isLinkedPageSchema(block.model, capturedNames, block.fieldPair) :
                    !block?.format || capturedNames?.[0] === 'Front' && capturedNames[1] === 'Back'
                if (remote?.value && markerLine !== undefined && candidate && sameExport && blockIsParsed && mappedFrontAndBack &&
                    candidate.note.modelName === snapshot?.modelName && (!block || block.model === snapshot.modelName)) {
                    const fields = suffixes ? { ...candidate.note.fields } : candidate.note.fields
                    for (const [name, suffix] of Object.entries(suffixes ?? {})) fields[name] = fields[name].slice(0, -suffix.length)
                    local = readLocalCard(content, bullet, suffixes ? { ...candidate.note, fields } : candidate.note, fileTags, yamlTags)
                    if (local) {
                        const pair = block?.fieldPair ?? ['Front', 'Back']
                        local.deck = candidate.note.deckName
                        local.exportedPair = { front: candidate.note.fields[pair[0]], back: candidate.note.fields[pair[1]] ?? '' }
                        local.frozenFields = parsed?.namedSyncFrozenFields?.(candidate.note.modelName)
                        local.pageShared = pageShared
                    }
                    if (local && suffixes) { local.sourceSuffixes = suffixes; local.sourceBodies = sourceBodies }
                    if (local) localCards.set(id, local)
                }
                if (snapshot && (block?.format === 'study-image' || block?.format === 'study-cloze')) {
                    // Keep the pairing between cN and the review history. Moving a mask or
                    // editing a word is safe. Re-grouping or re-numbering needs a reviewed export.
                    const image = block.format === 'study-image'
                    const pair = block.fieldPair!
                    const changedImage = image && (!imageUnchanged?.() || !matchesStudyImage(rawField(snapshot, pair[1]), block.back, block.studyImageAlias) ||
                        record?.base && record.base.back.normalize('NFC') !== block.back.normalize('NFC'))
                    const problem = changedImage ? t('The source image differs. Verify the attachment before syncing its masks.',
                        'Изображение изменилось. Сверьте вложение перед синхронизацией масок.') :
                        remote?.value && local && cardFieldHazards(pair[0], remote.value.front, local.obsidian.front).length ?
                            t('The numbering or grouping of deletions changed. Review the affected cards before exporting.',
                                'Изменились номера или группы пропусков. Проверьте связанные карточки перед экспортом.') :
                        (!remote?.value || !local) && mappedFrontAndBack && blockIsParsed && candidate?.note.modelName === snapshot.modelName ?
                            image ? t('Review the masks and the source image. Unsupported shapes or links cannot be rewritten safely.',
                                'Проверьте маски и исходное изображение. Неизвестные фигуры или ссылки нельзя безопасно перезаписать.') :
                            t('Review the numbered deletions and formatting. Complex markup requires manual editing.',
                                'Проверьте номера пропусков и форматирование. Сложную разметку нужно исправить вручную.') : undefined
                    if (problem) {
                        rows.push({ ...row, issues: [problem], issueKind: 'format' })
                        continue
                    }
                }
                const slots = statuses.get(id)
                const pauseIssues: string[] = []
                let pauseChange: BidirectionalPreviewChange | undefined
                const marker = source.markers.get(id)?.selection ?? null
                if (slots && (marker || record?.suspension || slots.some(slot => slot.suspended)) && markerLine !== undefined && (local || candidate && sameExport && blockIsParsed && candidate.note.modelName === snapshot?.modelName)) {
                    const label = (selection: SuspendSelection | null) => selection === null ? t('All active', 'Все активны') :
                        selection === 'all' ? t('All paused', 'Все на паузе') :
                            t('Paused: ', 'На паузе: ') + selection.map(n => '#' + n).join(', ')
                    try {
                        const merge = mergeSuspension(slots, marker, record?.suspension)
                        if (merge.changed) {
                            pauses.push({ id, source, slots, merge, record })
                            if (merge.localChange || merge.remoteChange) {
                                pauseChange = { key: id + ':suspension', field: t('Review status', 'Статус повторений'),
                                    decision: merge.localChange && merge.remoteChange ? 'merge' : merge.remoteChange ? 'obsidian' : 'anki',
                                    obsidian: label(marker), anki: label(describeSuspendSelection(slots, merge.remote)), merged: label(merge.nextMarker) }
                            }
                        }
                    } catch (error) {
                        if (error instanceof SuspensionTopologyChanged && record?.suspension) {
                            const merge = acceptAnkiSuspension(slots, marker)
                            pauses.push({ id, source, slots, merge, record, requiresAnkiChoice: true })
                            const pairs = (cards: readonly (readonly [number, number | null])[]) =>
                                cards.map(([cardId, number]) => (number === null ? '' : '#' + number + ' · ') + 'ID ' + cardId).join(', ')
                            pauseChange = { key: id + ':suspension', field: t('Changed card identities', 'Изменились учебные карточки'),
                                decision: 'conflict', allowedSide: 'anki',
                                obsidian: label(marker) + '\n' + pairs(record.suspension.cards.map(([cid, n]) => [cid, n])),
                                anki: label(merge.nextMarker) + '\n' + pairs(slots.map(slot => [slot.cardId, slot.number])) }
                            pauseIssues.push(t('Check the card IDs. Choose Anki to use its current suspension status and remember the new cards.',
                                'Проверьте ID учебных карточек. Выберите Anki, чтобы перенести её текущие паузы и запомнить новые карточки.'))
                        } else pauseIssues.push(uiDiagnostic(error, t))
                    }
                } else if (snapshot && (marker || record?.suspension)) {
                    pauseIssues.push(t('Could not verify the cards belonging to this suspension marker.',
                        'Не удалось подтвердить учебные карточки для этой метки паузы.'))
                }
                if (pauseChange) row.changes = [pauseChange]
                const linkedHere = markerLine !== undefined && index.complete && index.first.get(id)?.path === path
                const removal = linkedHere && (local && snapshot || !snapshot && record?.deletionSource && missing.has(id)) ?
                    sourceRemoval(content, bullet) : undefined
                const effect = !target && removal && localDeleteEffect({ card: removal, detached: false }, deletionMode, trashPages)
                const signature = removal && (local?.deletionSource ?? deletionSignature(content, path, removal))
                if (local && signature) local.deletionSource = signature
                if (!snapshot && missing.has(id) && index.complete && index.first.get(id)?.path === path &&
                    removal && effect &&
                    record?.base && !record.pending && record.deletionSource === signature) {
                    const group: DeleteFile = deletions.get(source) ?? { evidence: new Map(), removals: [] }
                    deletions.set(source, group)
                    group.removals.push(removal)
                    group.evidence.set(id, null)
                    rows.push({ ...row, changes: [{ key: String(id) + ':deletion', field: t('Deleted in Anki', 'Удалено в Anki'),
                        obsidian: removal.page ? t('Page', 'Страница') : t('Card block', 'Блок карточки'),
                        anki: effect === 'clear-command' ? t('Keep text and ID', 'Оставить текст и ID') : descriptions[effect], decision: 'anki' }] })
                    continue
                }
                if (!snapshot || !remote?.value || !local || markerLine === undefined) {
                    const readPair = block?.fieldPair ?? ['Front', 'Back']
                    const schema = snapshot && data.fields_dict[snapshot.modelName]
                    const expectedModel = candidate?.note.modelName ?? block?.model
                    const absentField = snapshot && schema && mappedFrontAndBack && (!expectedModel || expectedModel === snapshot.modelName)
                        ? readPair.find(name => schema.includes(name) && rawField(snapshot, name) === undefined) : undefined
                    let problem = !snapshot ? t('This ID was not found or could not be read in the active Anki profile.',
                        'Не удалось найти или прочитать этот ID в активном профиле Anki.') :
                        !mappedFrontAndBack || block?.layout && !remote || candidate && candidate.note.modelName !== snapshot.modelName ?
                            t('The field order differs between the Markdown rule and the Anki note type. Compare them in the rule settings.',
                                'Порядок полей в правиле Markdown отличается от типа записи Anki. Сверьте их в настройках правила.') :
                        !local && (!candidate || !sameExport || !blockIsParsed) ?
                            t('The Markdown rule could not identify this linked card. Check its boundaries and ID.',
                                'Правило Markdown не распознало эту карточку. Проверьте границы и ID.') :
                        t('The question or answer contains formatting that cannot be transferred safely. Plain text and simple bold spans are supported.',
                            'В вопросе или ответе есть разметка, которую нельзя перенести без потерь. Поддерживаются обычный текст и простое полужирное выделение.')
                    if (absentField !== undefined) problem = t(`Anki did not return field “${absentField}” of note ${id}.`,
                        `Anki не вернула поле «${absentField}» записи ${id}.`)
                    if (!snapshot && missing.has(id)) {
                        if (!record?.base) problem = t(
                            'Anki reports this note missing. No previous confirmed sync of this ID in the active profile is recorded. Its Markdown source is kept.',
                            'Anki сообщает, что запись отсутствует. Предыдущая успешная сверка этого ID в активном профиле не зафиксирована. Исходный текст сохранён.')
                        else if (signature && record.deletionSource === signature && !record.pending) problem = t(
                            'Anki previously confirmed this note in this profile. The current response reports it missing. Its Markdown text and ID are kept.',
                            'Ранее Anki подтвердила эту запись в данном профиле. Сейчас Anki сообщает, что она отсутствует. Текст Markdown и ID сохранены.')
                        else problem = t(
                            'Anki reports this note missing. Its current Markdown source could not be verified against the previous sync. The source is kept.',
                            'Anki сообщает, что запись отсутствует. Подтвердить текущий блок Markdown по предыдущей сверке не удалось. Исходный текст сохранён.')
                    }
                    const issues = [problem]
                    if (record?.pending) issues.push('A previous sync of this card is pending verification.')
                    rows.push({ ...row, issues: [...issues, ...pauseIssues],
                        issueKind: absentField !== undefined ? 'ankiRead' : missing.has(id) ? 'obsidianOnly' : !blockIsParsed || markerLine === undefined ? 'marker' : 'format',
                        recoverable: !pauseChange && !pauseIssues.length && !record?.pending && markerLine !== undefined && (snapshot !== undefined || missing.has(id)) })
                    continue
                }
                const extra = block || bullet.extra || record?.pending?.extraDirections || record?.pending?.target.extra
                    ? await additionalObservation(plugin, snapshot, bullet, extraRules.get(snapshot.modelName),
                        record, () => templateFieldsFor(snapshot.modelName), local, priorOneWay, audio?.aliases)
                    : undefined
                if (extra?.blocked) {
                    rows.push({ ...row, issues: [...(extra.issues ?? []), ...pauseIssues] })
                    continue
                }
                const obsidian = extra?.local ? { ...local.obsidian, extra: extra.local } : local.obsidian
                const anki = extra?.remote ? { ...remote.value, extra: extra.remote } : remote.value
                let extraIssues = extra?.issues?.length || pauseIssues.length ? [...(extra?.issues ?? []), ...pauseIssues] : undefined
                const namedFieldModel = (block?.format?.startsWith('marker-') || block?.format === 'page' || block?.namedFieldInsertAt !== undefined) &&
                    (extra?.directions?.size || record?.namedFieldModel === snapshot.modelName) ? snapshot.modelName : undefined
                const baseline = record?.base && activeBaseline(record.base, obsidian)
                const metadataChanged = generated && (Object.values(generated).some(field => field.before !== field.after) ||
                    Object.entries(generated).some(([name, update]) => !Object.prototype.hasOwnProperty.call(pageShared ?? {}, name) && record?.sourceSuffixes?.[name] !== update.after))
                let datePatch: MarkdownPatch | undefined
                if (idDate && block?.format === 'marker-table') {
                    datePatch = tableCellIdDatePatch(content.slice(block.start, block.end), id, idDate, block.start)
                } else if (idDate) {
                    const start = block ? block.idStart : content.lastIndexOf('\n', bullet.end - 1) + 1
                    const next = content.indexOf('\n', start)
                    const line = content.slice(start, next < 0 ? undefined : next).replace(/\r$/u, '')
                    datePatch = block?.idLocation === 'yaml' ? pageIdDatePatch(content, id, idDate) :
                        idDatePatch(line, id, idDate, start)
                }
                const spacing = 'metadata' in bullet ? bullet.separatorRepair :
                    (block?.format === 'knowledge' || block?.format === 'remnote') && separatorRepair(
                        content.slice(bullet.start, content.indexOf('\n', bullet.start)).replace(/\r$/u, ''), true) || undefined
                const needsClockContext = !record?.clockContext && validFileTime(source.stamp[0])
                if (!needsClockContext && !spacing && !datePatch && !metadataChanged && !extra?.releaseOneWayField && namedFieldModel === record?.namedFieldModel && (!signature || signature === record?.deletionSource) && baseline && !record?.pending && sameStoredValue(baseline, obsidian) && sameStoredValue(baseline, anki)) {
                    if (extraIssues || pauseChange) rows.push({ ...row, issues: extraIssues })
                    continue
                }
                const link: Link = { source, bullet, ...local, audio, imageUnchanged, needsClockContext, datePatch, spacing, generated, obsidian, anki, deletionSource: signature,
                    pageContextField: (block?.format === 'page' || block?.format === 'section') && data.add_context ? data.context_fields?.[snapshot.modelName] : undefined,
                    record, namedFieldModel, fieldBases: extra?.fieldBases, releaseOneWayField: extra?.releaseOneWayField, model: snapshot.modelName, ankiBacklinks: remote.backlinks, extraDirections: extra?.directions,
                    outboundBlocked: extra?.outboundBlocked, cardIds: block || needsRule || generated || extra?.directions?.size ? snapshot.cards : undefined }
                if (audio) {
                    row.caption = noteCaption(link)
                    let disabled = false
                    for (const field of audioSlots(link)) {
                        const localText = slotText(obsidian, field), remoteText = slotText(anki, field)
                        if (!audioChanged(localText, remoteText)) continue
                        const direction = field.startsWith('extra:') ? link.extraDirections?.get(field.slice(6)) : 'both'
                        const outbound = audio.outgoing && direction !== 'to-obsidian' && !link.outboundBlocked?.has(field.slice(6))
                        const inbound = audio.incoming && direction !== 'to-anki'
                        if (!outbound && !inbound) disabled = true
                    }
                    if (disabled) {
                        rows.push({ ...row, issues: [t('Audio transfer is disabled for this field.', 'Передача аудио для этого поля отключена.')] })
                        continue
                    }
                }
                link.pairBases = await confirmedPairBases(link, snapshot, priorOneWay)
                if (!record?.base && !record?.pending && plugin.settings.BIDIRECTIONAL_CONFLICT_POLICY !== 'skip' &&
                    !fieldEqual(obsidian, anki, 'tags')) {
                    // Previously confirmed shared tags have a baseline. Other side-only tags
                    // are additions; preserve them without holding up the linked text fields.
                    link.initialTagBase = (await priorOneWay()).get(id, snapshot.modelName)?.matchedTags ?? []
                }
                const fieldChanges = previewChanges(link)
                if (audio) for (const change of fieldChanges) {
                    if (audio.remoteNames.size) change.audioRemoteNames = audio.remoteNames
                    if (!audioChanged(change.obsidian, change.anki)) continue
                    const conflict = conflictIn(audio, change.obsidian)
                    if (conflict) {
                        // An occupied basename may actually belong to an unrelated
                        // note. Offer playback only for the current field's tags.
                        if (audioRefs(change.anki).some(ref => ref.name === conflict.remoteName)) {
                            change.audioConflict = { localPath: conflict.localPath, remoteName: conflict.remoteName }
                        }
                        change.reviewReason = t('Different audio files have the same name. The original copies will be kept.',
                            'Содержимое одноимённых аудиофайлов различается. Обе исходные копии сохранятся.')
                        change.collision = true
                    }
                    if (!audio.outgoing || !audio.incoming) {
                        change.allowedSide = audio.outgoing ? 'obsidian' : 'anki'
                        change.canChooseDirection = false
                    }
                    change.canSkip = !link.record?.pending
                }
                if (datePatch) fieldChanges.push({ key: id + ':id-date', field: t('ID date in Markdown', 'Дата ID в Markdown'),
                    decision: 'merge', obsidian: content.slice(datePatch.start, datePatch.end), anki: '', merged: datePatch.text })
                if (block && needsReparse(block)) {
                    let problem: string | undefined
                    for (const change of fieldChanges) {
                        if (change.decision !== 'anki' && change.decision !== 'conflict' && !change.canChooseDirection) continue
                        const slot = change.key.slice(String(id).length + 1)
                        const name = slot === 'front' ? 'Front' : slot === 'back' ? 'Back' :
                            slot.startsWith('extra:') ? slot.slice(6) : undefined
                        if (!name) continue
                        try {
                            const [patch] = planExplicitBlockPatches(content, block, { [name]: change.anki })
                            const end = block.answerBoundary ?? block.end
                            if (studyEnabled && block.layout && !block.layout.multiline &&
                                (block.studyPair || block.format?.startsWith('study-') || block.format === 'custom')) {
                                const next = content.slice(block.start, patch.start) + patch.text + content.slice(patch.end, end)
                                const markers = findIdMarkers(next, plugin.settings.Syntax)
                                const [owner] = findPresetBlocks(next, readers, markers, undefined, plugin.settings.Syntax)
                                if (markers.length !== 1 || owner?.id !== id || owner.model !== block.model || owner.format !== block.format)
                                    throw new MarkdownFieldBoundaryError(t('The edit makes the Markdown rule ambiguous. Check the separators.',
                                        'После правки правило Markdown становится неоднозначным. Проверьте разделители.'))
                            }
                            change.markdown = () => ({
                                before: content.slice(block.start, end),
                                after: content.slice(block.start, patch.start) + patch.text + content.slice(patch.end, end),
                            })
                        } catch (error) {
                            // The Anki text is losslessly decoded, but its separator would split the
                            // Markdown field. Only an explicitly selected, verified forward write is possible.
                            const pairField = slot === 'front' || slot === 'back' ? slot : undefined
                            const remoteName = pairField && block.fieldPair?.[pairField === 'front' ? 0 : 1]
                            if (error instanceof MarkdownFieldBoundaryError && block.format === 'custom' && pairField &&
                                remoteName && !record?.pending && !generated?.[remoteName] && change.obsidian && change.anki &&
                                block.layout?.separators.some(separator => change.anki.includes(separator)) &&
                                !cardFieldHazards(remoteName, change.anki, change.obsidian).length) {
                                link.requiresOutboundChoice = new Set([...(link.requiresOutboundChoice ?? []), pairField])
                                change.decision = 'conflict'
                                change.allowedSide = 'obsidian'
                                change.canChooseDirection = false
                                extraIssues = [...(extraIssues ?? []), t(
                                    `${remoteName}: the Anki text contains the Markdown field separator. Choose Obsidian → Anki or skip.`,
                                    `${remoteName}: в тексте Anki есть разделитель полей Markdown. Выберите Obsidian → Anki или пропустите.`)]
                                continue
                            }
                            problem = error instanceof Error ? error.message : String(error)
                            break
                        }
                    }
                    if (problem) { rows.push({ ...row, issues: [...(extraIssues ?? []), problem] }); continue }
                }
                links.push(link)
                const changes = [...row.changes, ...fieldChanges]
                if (changes.length || extraIssues) rows.push({ ...row, changes, issues: link.record?.pending
                    ? ['A previous sync of this card is pending verification.', ...(extraIssues ?? [])] : extraIssues })
            }
            if (!target && !source.parserText && !source.malformedMarkerRules && sourceModels?.every((model): model is SourceModel => model !== undefined) && localCards.size === cards.length &&
                nextFiles.size < maxCachedSources && cachedChars + content.length <= maxCachedSourceChars) {
                if (!malformed.length) nextFiles.set(path, { file, content, entries: cards, markers: source.markers, stamp, models: sourceModels, cards: localCards })
                cachedChars += content.length
            }
        } catch (error) {
            issues.push(`${path}: ${String(error)}`)
            deletions.delete(source)
            rows.length = firstRow
            links.length = firstLink
            pauses.length = firstPause
        }
    }
    if (deletions.size) {
        const label = t('Deleted from Anki', 'Удалено из Anki')
        for (const [source, group] of deletions) {
            if ((deletionMode === 'keep' || deletionMode === 'remove') && !source.content.includes('RUDONIUM-ARCHIVE')) continue
            try {
                cleanConfirmedDeletes(source.content, group.commands, new Set(group.evidence.keys()),
                    deletionMode, trashPages, group.removals, label)
            } catch (error) {
                deletions.delete(source)
                const message = uiDiagnostic(error, t)
                issues.push(source.path + ': ' + message)
                for (const row of rows) {
                    if (row.path === source.path && group.evidence.has(row.id)) {
                        row.changes = []
                        row.issues = [...(row.issues ?? []), message]
                    }
                }
            }
        }
    }
    if (index.complete && plugin.settings.BIDIRECTIONAL_CONFLICT_POLICY !== 'skip') {
        await recommendLatest(links, rows, snapshots, profile, t)
    }
    await requireExpectedAnkiProfile(plugin, profile)
    if (currentRevision() !== startRevision || configuration(plugin) !== config) {
        throw new Error('Files or settings changed during the preview. Run it again.')
    }
    if (!target && cacheKey !== undefined && index.complete) {
        // Scanning the current note must not evict unrelated notes. Their stamps and Anki models
        // are rechecked on use. Freshly verified entries have priority within both size limits.
        if (cachedFiles && selected !== folderScope.paths) {
            for (const [path, entry] of cachedFiles) {
                if (nextFiles.size >= maxCachedSources || cachedChars >= maxCachedSourceChars) break
                if (selected.has(path) || !folderScope.paths.has(path) || entry.file.path !== path ||
                    cachedChars + entry.content.length > maxCachedSourceChars) continue
                nextFiles.set(path, entry)
                cachedChars += entry.content.length
            }
        }
        warmSources.set(plugin, { key: cacheKey, files: nextFiles })
    } else if (!target) warmSources.delete(plugin)
    if (!index.complete) issues.push('The vault check was incomplete. Resolve the file errors before applying a plan.')
    const scopeLabel = target ? t(`Card at cursor · ID ${target.id}`, `Карточка под курсором · ID ${target.id}`) :
        current ? current.path : folderScope.profileId ? folderScope.label : t('Entire vault', 'Всё хранилище')
    return { profile, scopeLabel, scopeSignature: folderScope.signature, statePath, newCardSource, configuration: config, revision: startRevision,
        links, pauses, deletions, readers, directivePatterns, expressions: data.custom_regexps, markerRules: data.markdown_rules, modelFields: data.fields_dict, pageModel: data.page_model,
        rows, formatSources, issues, deferredFiles: deferred.size, scanned: scannedIds.size, complete: index.complete, cursor: target }
}

interface Operation { link: Link; target: SyncValue; remoteTarget: SyncValue; skipped?: SyncChangeField[]; patches: MarkdownPatch[]; requests: AnkiConnect.AnkiConnectRequest[] }

function needsReparse(card: SourceCard): boolean {
    if ('metadata' in card) return !!card.requiresExportMatch
    return !!card.layout || !!card.format?.startsWith('marker-') || card.format === 'page' || card.namedFieldInsertAt !== undefined
}

/** Re-run the production parser over the proposed edit. Other rules in the file may also match the new text. */
async function verifyCustomEdit(source: SourceFile, operations: readonly Operation[]): Promise<void> {
    if (!source.readAfterCustomEdit || !operations.some(op => op.patches.length && needsReparse(op.link.bullet))) return
    const changed = operations.filter(op => op.patches.length)
    const after = applyMarkdownPatches(source.content, changed.flatMap(op => op.patches))
    const beforeScan = await source.readAfterCustomEdit(source.content)
    const afterScan = await source.readAfterCustomEdit(after)
    const fail = (): never => { throw new Error(source.path +
        ': The proposed Markdown changes the card structure or destination. Review it manually. / После правки меняются поля, границы или колода карточки. Проверьте текст вручную.') }
    const original = beforeScan.notes_to_edit
    if (JSON.stringify(beforeScan.all_notes_to_add) !== JSON.stringify(afterScan.all_notes_to_add) ||
        beforeScan.global_tags !== afterScan.global_tags || original.length !== afterScan.notes_to_edit.length) fail()
    const wanted = new Map(changed.map(op => [op.link.bullet.id, op]))
    const seen = new Set<number>()
    for (let i = 0; i < original.length; i++) {
        const { identifier, note } = original[i]
        const next = afterScan.notes_to_edit[i]
        if (next.identifier !== identifier || note.modelName !== next.note.modelName || note.deckName !== next.note.deckName) fail()
        const op = wanted.get(identifier)
        if (!op) {
            if (JSON.stringify(note.fields) !== JSON.stringify(next.note.fields) || JSON.stringify(note.tags) !== JSON.stringify(next.note.tags)) fail()
            continue
        }
        if (seen.has(identifier)) fail()
        seen.add(identifier)
        const block = explicitBlock(op.link.bullet)
        const names = block?.fieldPair ?? ['Front', 'Back']
        const changes = new Map<string, string>()
        if (!fieldEqual(op.link.obsidian, op.target, 'front')) changes.set(names[0], op.target.front)
        if (!fieldEqual(op.link.obsidian, op.target, 'back')) changes.set(names[1], op.target.back)
        for (const [name, value] of Object.entries(op.target.extra ?? {})) {
            if (op.link.obsidian.extra?.[name] !== value) changes.set(name, value)
        }
        for (const name of changes.keys()) if (!Object.prototype.hasOwnProperty.call(next.note.fields, name)) fail()
        for (const name of new Set([...Object.keys(note.fields), ...Object.keys(next.note.fields)])) {
            const beforeValue = note.fields[name]
            if (beforeValue === undefined && !changes.has(name)) fail()
            const newValue = next.note.fields[name]
            if (typeof newValue !== 'string') fail()
            const value = changes.get(name)
            const suffix = op.link.sourceSuffixes?.[name]
            if (suffix && !newValue.endsWith(suffix)) fail()
            const body = suffix ? newValue.slice(0, -suffix.length) : newValue
            if (value === undefined) {
                if (body !== (op.link.sourceBodies?.[name] ?? beforeValue)) fail()
            } else {
                if (decodeField(body, block, readGeneratedAnkiBacklink(body, identifier), !names.includes(name) || name === names[1] && hasLinkedAnswerSlot(block?.format), localAudioLinks(value))?.normalize('NFC') !== value.normalize('NFC')) fail()
            }
        }
        if (fieldEqual(op.link.obsidian, op.target, 'tags') && JSON.stringify(note.tags) !== JSON.stringify(next.note.tags)) fail()
    }
    if (seen.size !== wanted.size) fail()
}

async function selectedBrowseIds(ids: ReadonlySet<number>): Promise<Set<number>> {
    if (!ids.size) return new Set()
    try {
        const selected = await auditRead('guiSelectedNotes', {}, undefined, 10_000)
        if (!isResponseList(selected) || !selected.every((id): id is number => typeof id === 'number' && Number.isSafeInteger(id) && id > 0)) {
            throw new Error('Anki returned an invalid browser selection. Retry syncing. / Anki вернула некорректное выделение в обзоре. Повторите синхронизацию.')
        }
        return new Set(selected.filter(id => ids.has(id)))
    } catch (error) {
        if (!/unsupported action|unknown action|unexpected action|not supported/i.test(String(error))) throw error
    }
    return new Set()
}

async function checkBrowse(ids: ReadonlySet<number>, front?: string): Promise<void> {
    const selected = await selectedBrowseIds(ids)
    const first = selected.values().next()
    if (!first.done) throw new Error(ankiBrowseMessage(first.value, front))
}

async function writeToAnki(app: App, request: AnkiConnect.AnkiConnectRequest): Promise<void> {
    if (hasPendingBidirectionalWrite(app)) throw new Error(pendingBidirectionalWriteMessage)
    if (hasPendingAnkiWrite(app)) throw new Error(pendingAnkiWriteMessage)
    const result = await withBidirectionalWriteDeadline(app, () => AnkiConnect.invoke(request.action, request.params), 'AnkiConnect', writeTimeoutMs)
    if (request.action === 'multi') {
        const actions = request.params.actions
        if (!isResponseList(result) || result.length !== actions.length) throw new Error('Anki did not confirm every update in the batch.')
        for (let i = 0; i < result.length; i++) {
            const reply = result[i]
            if (!isRecord(reply) || reply.error !== null || reply.result !== null) {
                const action = actions[i]
                const target = action.action === 'updateNoteFields' ? `Anki ID ${action.params.note.id}` : action.action
                const reason = isRecord(reply) && typeof reply.error === 'string' ? reply.error : 'unconfirmed field update'
                throw new Error(`${target}: ${reason}`)
            }
        }
    }
}

function canBatchFields(group: readonly Operation[]): boolean {
    return group.length >= 8 && group.every(item => !item.link.audio && !item.patches.length && !item.link.pageShared && !item.link.extraDirections?.size &&
        item.requests.length === 1 && item.requests[0].action === 'updateNoteFields')
}

async function readHistoryNotes(plugin: MyPlugin, profile: string, ids: number[]) {
    await requireExpectedAnkiProfile(plugin, profile)
    const saved = await readNotes(ids, profile)
    await requireExpectedAnkiProfile(plugin, profile)
    return saved
}

async function writeFieldPackets(plugin: MyPlugin, plan: Plan, group: readonly Operation[], beforeWrite: () => void,
    afterVerify: (packet: readonly Operation[], saved: ReadonlyMap<number, NoteSnapshot>) => void, defer: (item: Operation) => void,
    history?: BidirectionalChanges): Promise<void> {
    let offset = 0
    while (offset < group.length) {
        const packet: Operation[] = []
        let bytes = 0
        while (offset < group.length && packet.length < 64) {
            const item = group[offset]
            const bound = JSON.stringify(item.requests[0]).length * 3
            if (packet.length && bytes + bound > 1024 * 1024) break
            packet.push(item)
            bytes += bound
            offset++
        }
        const ids = packet.map(item => item.link.bullet.id)
        const live = await readPlannedNotes(packet, plan.profile)
        for (const {link} of packet) if (!matchesPreview(live.get(link.bullet.id), link)) throw stalePlan()
        const selected = await selectedBrowseIds(new Set(ids))
        const ready = selected.size ? packet.filter(item => {
            if (!selected.has(item.link.bullet.id)) return true
            defer(item)
            return false
        }) : packet
        if (!ready.length) continue
        const sources = new Set(ready.map(item => item.link.source))
        for (const source of sources) if (await plugin.app.vault.read(source.file) !== source.content) throw stalePlan()
        await requireExpectedAnkiProfile(plugin, plan.profile)
        const dirty = dirtyFiles(plugin)
        for (const source of sources) if (source.file.path !== source.path || dirty.has(source.path)) throw stalePlan()
        if (configuration(plugin) !== plan.configuration) throw stalePlan()
        beforeWrite()
        const write = () => writeToAnki(plugin.app, {action: 'multi', version: 6,
            params: {actions: ready.map(item => item.requests[0])}})
        if (history) {
            const changes = ready.map(({ link, requests }) => ({ path: link.source.path, id: link.bullet.id,
                title: noteCaption(link), before: live.get(link.bullet.id)!, request: requests[0] }))
            await history.remoteWrite(changes, write, () => readHistoryNotes(plugin, plan.profile, changes.map(row => row.id)),
                () => hasPendingBidirectionalWrite(plugin.app))
        } else await write()
        const saved = await verifyAnkiTargets(plugin, ready, plan.profile)
        afterVerify(ready, saved)
    }
}

function expectedAfterRequest(value: SyncValue, target: SyncValue, action: string): SyncValue {
    if (action === 'updateNoteFields') return { ...value, front: target.front, back: target.back, extra: target.extra }
    if (action === 'addTags') return { ...value, tags: normalizeSyncTags([...value.tags, ...target.tags]) }
    return { ...value, tags: target.tags }
}

async function verifyAnkiTargets(plugin: MyPlugin, group: readonly Operation[], profile: string,
    observed?: ReadonlyMap<number, NoteSnapshot>): Promise<ReadonlyMap<number, NoteSnapshot>> {
    const saved = observed ?? await readNotes(group.map(item => item.link.bullet.id), profile)
    await requireExpectedAnkiProfile(plugin, profile)
    for (const { link, remoteTarget: target, requests } of group) {
        const id = link.bullet.id
        const note = saved.get(id)
        const clean = note && sourceFieldsSnapshot(note, link.bullet, link.generated, true)
        const remote = clean && decodeAnkiNote(clean, link.bullet, link.extraDirections, link.audio?.aliases)
        if (!note || !remote?.value || note.modelName !== link.model || !syncValuesEqual(remote.value, target) ||
            link.cardIds && !sameCardIds(note.cards, link.cardIds)) {
            if (requests.some(request => request.action === 'updateNoteFields')) await checkBrowse(new Set([id]), noteCaption(link))
            throw new Error(`Could not verify saved values for Anki ID ${id}.`)
        }
        if (!sameBacklinks(remote.backlinks, link.ankiBacklinks)) {
            throw new Error(`Could not verify the generated Obsidian link for Anki ID ${id}.`)
        }
    }
    return saved
}

function confirmedFieldReceipt(item: Operation, note: NoteSnapshot | undefined): OneWayReceipt | undefined {
    const { link, target } = item
    if (!note) return
    const eligible = link.namedFieldModel ? Array.from(link.extraDirections?.keys() ?? []) : []
    const shared = link.pageShared && Object.keys(link.pageShared)
    const present: string[] = []
    const values = Object.create(null) as Record<string, string>
    const pair = explicitBlock(link.bullet)?.fieldPair ?? ['Front', 'Back']
    for (const [index, name] of pair.entries()) {
        if (item.skipped?.includes(index === 0 ? 'front' : 'back')) continue
        const value = rawField(note, name)
        if (value !== undefined) values[name] = value
    }
    for (const name of eligible) {
        if (item.skipped?.includes(`extra:${name}`)) continue
        const value = rawField(note, name)
        if (value === undefined) continue
        const labeled = Object.prototype.hasOwnProperty.call(link.bullet.extra ?? {}, name) || !!target.extra?.[name]
        if (labeled) present.push(name)
        values[name] = labeled ? value : ''
    }
    for (const name of shared ?? []) {
        const value = rawField(note, name)
        if (value !== undefined) values[name] = value
    }
    return { id: link.bullet.id, modelName: note.modelName, fields: values,
        ...(eligible.length || shared?.length ? { namedLayout: { eligible, present, shared } } : {}) }
}

function needsUpdate(link: Link, target: SyncValue): boolean {
    return !!link.spacing || !!link.needsClockContext || !!link.releaseOneWayField || link.namedFieldModel !== link.record?.namedFieldModel || !!link.datePatch || !!link.generated && Object.entries(link.generated).some(([name, field]) =>
        field.before !== field.after || !Object.prototype.hasOwnProperty.call(link.pageShared ?? {}, name) && link.record?.sourceSuffixes?.[name] !== field.after) || !!link.deletionSource && link.deletionSource !== link.record?.deletionSource || !!link.record?.pending || !link.record?.base || !syncValuesEqual(activeBaseline(link.record.base, target), target) ||
        !syncValuesEqual(link.obsidian, target) || !syncValuesEqual(link.anki, target)
}

function selectedForLink(link: Link, choices: ReadonlyMap<string, BidirectionalChoice>): SyncChoices {
    const id = link.bullet.id
    const selected: SyncChoices = {}
    for (const field of fields) {
        const choice = choices.get(`${id}:${field}`)
        if (choice && choice !== 'skip') selected[field] = choice
    }
    for (const field of link.extraDirections?.keys() ?? []) {
        const key = `extra:${field}` as const
        const choice = choices.get(`${id}:${key}`)
        if (choice && choice !== 'skip') selected[key] = choice
    }
    return selected
}

function operationsFor(plan: Pick<Plan, 'links'>, choices: ReadonlyMap<string, BidirectionalChoice>): Operation[] {
    return plan.links.flatMap((link): Operation[] => {
        const id = link.bullet.id
        const block = explicitBlock(link.bullet)
        const skipped = link.record?.pending?.skipped ?? [...fields, ...Array.from(link.extraDirections?.keys() ?? [], name => `extra:${name}` as const)]
            .filter(field => choices.get(`${id}:${field}`) === 'skip')
        const { value, conflicts } = targetFor(link, selectedForLink(link, choices))
        if (conflicts.some(field => !skipped.includes(field)) || !needsUpdate(link, value)) return []
        const target = keepFields(value, link.obsidian, skipped)
        const remoteTarget = keepFields(value, link.anki, skipped)
        if (skipped.length && !link.record?.pending && !previewChanges(link).some(change =>
            choices.get(change.key) !== 'skip')) return []
        link = resolvedPageContext(link, target.front)
        if (block?.format === 'study-image' || block?.format === 'study-cloze') {
            if (block.format === 'study-image' && (!fieldEqual(target, link.obsidian, 'back') || !fieldEqual(remoteTarget, link.anki, 'back')) ||
                cardFieldHazards(block.fieldPair![0], link.anki.front, remoteTarget.front).length ||
                cardFieldHazards(block.fieldPair![0], link.obsidian.front, target.front).length) throw stalePlan()
        }
        const localFields: Partial<Record<'Front' | 'Back', string>> = {}
        const remoteFields: Record<string, string> = {}
        for (const field of ['front', 'back'] as const) {
            if (!fieldEqual(link.obsidian, target, field)) localFields[labels[field]] = target[field]
            const remoteName = block?.fieldPair?.[field === 'front' ? 0 : 1] ?? labels[field]
            if (!fieldEqual(link.anki, remoteTarget, field)) remoteFields[remoteName] =
                preserveAudioNames(link.audio, block ? writeEditableAnkiBlockField(target[field], block,
                    field === 'back' && hasLinkedAnswerSlot(block.format)) : writeEditableAnkiField(target[field])) +
                (link.ankiBacklinks[field === 'front' ? 0 : 1] ?? '')
        }
        for (const [name, update] of Object.entries(link.generated ?? {})) {
            if (update.before !== update.after && cardFieldHazards(name, update.body + update.before, update.body + update.after).length) throw stalePlan()
            if (Object.prototype.hasOwnProperty.call(remoteFields, name)) remoteFields[name] += update.after
            else if (update.before !== update.after) remoteFields[name] = update.body + update.after
        }
        const localExtras = Object.create(null) as Record<string, string>
        for (const field of link.extraDirections?.keys() ?? []) {
            const value = target.extra![field]
            if (link.obsidian.extra![field].normalize('NFC') !== value.normalize('NFC')) localExtras[field] = value
            const before = link.anki.extra![field]
            if (before.normalize('NFC') !== remoteTarget.extra![field].normalize('NFC')) {
                if (link.outboundBlocked?.has(field) || cardFieldHazards(field, before, value).length) throw stalePlan()
                remoteFields[field] = preserveAudioNames(link.audio,
                    block ? writeEditableAnkiBlockField(value, block, true) : writeEditableAnkiField(value, true))
            }
        }
        const tags = fieldEqual(link.obsidian, target, 'tags') ? undefined
            : { inherited: link.inheritedTags, effective: target.tags }
        const patches = 'explicitFields' in link.bullet
            ? planExplicitBlockPatches(link.source.content, link.bullet, { ...localFields, ...localExtras }, tags)
            : planLinkedBulletPatches(link.source.content, link.bullet, localFields, tags, localExtras)
        addSpacingPatches(link, patches)
        if (link.datePatch) patches.push(link.datePatch)
        const requests: AnkiConnect.AnkiConnectRequest[] = []
        if (Object.keys(remoteFields).length) requests.push(AnkiConnect.updateNoteFields(id, remoteFields))
        const prior = new Set(link.anki.tags.map(tag => tag.toLowerCase()))
        const next = new Set(remoteTarget.tags.map(tag => tag.toLowerCase()))
        const added = remoteTarget.tags.filter(tag => !prior.has(tag.toLowerCase()))
        const removed = link.anki.tags.filter(tag => !next.has(tag.toLowerCase()))
        if (added.length) requests.push(AnkiConnect.addTags([id], added.join(' ')))
        if (removed.length) requests.push(AnkiConnect.removeTags([id], removed.join(' ')))
        return [{ link, target, remoteTarget, skipped: skipped.length ? skipped : undefined, patches, requests }]
    })
}

/** Read the same prepared targets as Apply. Request descriptors are local data.
 * The UI caches directions per row and invalidates only the edited note. */
function previewRows(plan: Plan, skipped: ReadonlyMap<number, SyncIssueKind>): BidirectionalPreviewRow[] {
    const links = new Map(plan.links.map(link => [link.bullet.id, link]))
    const pauses = new Map(plan.pauses.map(pause => [pause.id, pause]))
    const deletions = new Set<number>()
    for (const group of plan.deletions.values()) for (const id of group.evidence.keys()) deletions.add(id)
    return plan.rows.map(row => {
        const link = links.get(row.id), pause = pauses.get(row.id)
        const deletion = deletions.has(row.id)
        return { ...row, foldIssue: skipped.has(row.id), caption: link ? noteCaption(link) : row.caption,
            impact: (choices: ReadonlyMap<string, BidirectionalChoice>) => {
                const item = link && operationsFor({ links: [link] }, choices)[0]
                const selected = pause && (!pause.requiresAnkiChoice || choices.get(row.id + ':suspension') === 'anki') ? pause.merge : undefined
                // Only user-visible edits count here. Remembering a baseline or normalising
                // spaces alone must not increase the number of notes being synced.
                const outbound = !!item?.requests.length
                const inbound = !!item && (!!item.link.datePatch || !syncValuesEqual(item.link.obsidian, item.target))
                return {
                    anki: outbound || !!selected?.remoteChange, obsidian: inbound || !!selected?.localChange,
                    deletion, text: outbound || inbound, pause: !!(selected?.remoteChange || selected?.localChange),
                    // A manual title choice also changes the generated Context, including a
                    // possible shared File suffix. Use the exact values prepared for Apply.
                    generated: link?.pageContextField ? previewSourceChanges(row.id, item?.link.generated) : undefined,
                }
            },
        }
    })
}

function stalePlan(): Error { return new Error('A file, Anki record, or the sync state changed. Preview the sync again.') }

// Only a single, pinned format repair can survive unrelated vault activity. The sync plan
// itself is never reused after repair. saveRepairDraft still verifies the live editors,
// exact original file, Anki snapshot, profile and settings before performing any write.
async function verifyFormatOwner(plugin: MyPlugin, plan: Plan, row: BidirectionalPreviewRow,
    revision: () => number, pathRevision: (path: string) => number, signal: AbortSignal): Promise<void> {
    const target = plan.formatSources.get(row)
    if (!target?.range.digest || !row.markerLine) throw stalePlan()
    const start = revision()
    const vault = plugin.app.vault
    const current = await indexVaultIds(plugin, vault.getMarkdownFiles(), plugin.settings.Syntax, pathRevision, {
        needsContent: path => path === row.path,
        shouldStop: () => signal.aborted || revision() !== start,
    })
    const owner = current.first.get(row.id)
    signal.throwIfAborted()
    if (!current.complete || current.duplicates.has(row.id) || owner?.path !== row.path || owner.line !== row.markerLine ||
        pendingEditorOwners(plugin, new Set()).some(item => item.id === row.id) ||
        vault.getAbstractFileByPath(row.path) !== target.file || target.file.path !== row.path ||
        await vault.read(target.file) !== target.original || revision() !== start || configuration(plugin) !== plan.configuration) {
        throw stalePlan()
    }
}

function recordLocalChanges(history: BidirectionalChanges, { link, patches, target }: Operation): void {
    if (!patches.length) return
    const common = { path: link.source.path, noteId: link.bullet.id, title: noteCaption(link, target), direction: 'to-obsidian' } as const
    const names = explicitBlock(link.bullet)?.fieldPair ?? ['Front', 'Back']
    const fields = []
    for (const key of ['front', 'back'] as const) {
        if (!fieldEqual(link.obsidian, target, key)) fields.push({ name: names[key === 'front' ? 0 : 1],
            before: link.obsidian[key], after: target[key] })
    }
    for (const name of link.extraDirections?.keys() ?? []) {
        const before = link.obsidian.extra?.[name], after = target.extra?.[name]
        if (before?.normalize('NFC') !== after?.normalize('NFC')) fields.push({ name, before, after })
    }
    // One Markdown write may change fields, tags and an ID date together. Keep
    // one reversible operation for this note, so undo never splits a block write.
    let action: 'edit' | 'tags' | 'id-date' | 'normalize' = 'edit'
    if (!fieldEqual(link.obsidian, target, 'tags')) {
        if (!fields.length) action = 'tags'
        fields.push({ name: 'Tags', before: link.obsidian.tags.join(' '), after: target.tags.join(' ') })
    }
    const date = link.datePatch
    if (date) {
        if (!fields.length) action = 'id-date'
        fields.push({ name: 'ID', before: link.source.content.slice(date.start, date.end), after: date.text })
    }
    if (link.spacing) {
        if (!fields.length) action = 'normalize'
        const start = link.bullet.start, end = start + link.spacing.before.length
        const linePatches = patches.filter(patch => patch.start >= start && patch.end <= end)
            .map(patch => ({ start: patch.start - start, end: patch.end - start, text: patch.text }))
        const after = applyMarkdownPatches(link.spacing.before, linePatches).split(/[\r\n]/u, 1)[0]
        fields.push({ name: 'Markdown', before: link.spacing.before, after })
    }
    const text = link.source.content
    const marker = explicitBlock(link.bullet)?.idStart ?? link.bullet.start
    const start = Math.min(link.bullet.start, marker, ...patches.map(p => p.start))
    const last = Math.max(link.bullet.end, marker, ...patches.map(p => p.end))
    // Include a trailing external ID line in full, including any metadata. Each
    // receipt contains only this card, keeping adjacent cards independently undoable.
    const lineEnd = text.indexOf('\n', last)
    const end = lineEnd < 0 ? text.length : lineEnd
    const before = text.slice(start, end)
    const undo = before.length <= 8192 ? { kind: 'markdown' as const, before, after: applyMarkdownPatches(before,
        patches.map(p => ({ start: p.start - start, end: p.end - start, text: p.text }))) } : undefined
    history.add({ ...common, action, direction: action === 'normalize' || action === 'id-date' ? 'local' : 'to-obsidian',
        fields, undo })
}

interface PauseApplyContext {
    history?: BidirectionalChanges
    outputs: Map<SourceFile, string>
    backupChecked: boolean
    guard: () => void
    onWrite(path?: string): void
}

function suspensionHistoryText(selection: SuspendSelection | null | undefined): string {
    return selection === 'all' ? selection : selection?.join(', ') ?? ''
}

async function applyPauseUpdates(plugin: MyPlugin, plan: Plan, state: BidirectionalState,
    pauses: readonly PauseUpdate[], context: PauseApplyContext): Promise<void> {
    const { vault } = plugin.app
    const { guard } = context
    const sources = new Map<SourceFile, PauseUpdate[]>()
    const expected = new Map<number, SuspendCard[]>()
    const targets = new Map<number, ReadonlySet<number>>()
    for (const update of pauses) {
        const { id, source, slots, merge } = update
        if (plan.cursor && (source.path !== plan.cursor.path || id !== plan.cursor.id)) throw stalePlan()
        if (JSON.stringify(state.get(id)?.suspension) !== JSON.stringify(update.record?.suspension)) throw stalePlan()
        const group = sources.get(source)
        if (group) group.push(update)
        else sources.set(source, [update])
        expected.set(id, slots)
        targets.set(id, merge.target)
    }
    const clean = (source: SourceFile, dirty: Set<string>) => {
        if (source.file.path !== source.path || dirty.has(source.path)) throw stalePlan()
    }
    const assertSources = async (checked: Iterable<SourceFile> = sources.keys()) => {
        guard()
        const dirty = dirtyFiles(plugin)
        for (const source of checked) {
            clean(source, dirty)
            if (await vault.read(source.file) !== (context.outputs.get(source) ?? source.content)) throw stalePlan()
        }
        guard()
    }
    await assertSources()
    if (!context.backupChecked && pauses.some(p => p.merge.localChange || p.merge.remoteChange)) {
        await ensureScheduledBackup(plugin, plan.profile)
    }
    const owners = new Map(pauses.map(update => [update.id, update.source]))
    const cardOwners = context.history && new Map(pauses.flatMap(p => p.slots.map(slot => [slot.cardId, p] as const)))
    await applySuspendCards(plugin, plan.profile, expected, targets,
        noteIds => assertSources(new Set(noteIds.map(id => owners.get(id)!))),
        answered => { if (!answered) context.onWrite() }, cardOwners && ((action, cards) => {
            const groups = new Map<PauseUpdate, number[]>()
            for (const card of cards) {
                const owner = cardOwners.get(card)!
                const group = groups.get(owner) ?? []
                if (!group.length) groups.set(owner, group)
                group.push(card)
            }
            for (const [owner, ids] of groups) context.history!.add({ path: owner.source.path, noteId: owner.id,
                direction: 'to-anki', action, fields: ids.map(id => ({ name: String(id),
                    before: action === 'suspend' ? 'active' : 'suspended', after: action === 'suspend' ? 'suspended' : 'active' })) })
        }), cardOwners && ((action, cards) => {
            for (const owner of new Set(cards.map(card => cardOwners.get(card)!))) {
                context.history!.add({ path: owner.source.path, noteId: owner.id, direction: 'to-anki', action: 'unknown', detail: action })
            }
        }))
    const changedHashes = new Map<number, string | undefined>()
    let nextProfileCheck = 0
    let filesSinceCheck = 0
    for (const [source, group] of sources) {
        const localChanges = new Map(group.filter(p => p.merge.localChange).map(p => [p.id, p.merge.nextMarker] as const))
        if (!localChanges.size) continue
        guard()
        clean(source, dirtyFiles(plugin))
        const before = context.outputs.get(source) ?? source.content
        const output = rewriteSuspendMarkers(before, localChanges, plugin.settings.Syntax)
        if (Date.now() >= nextProfileCheck || filesSinceCheck >= readBatchSize) {
            await requireExpectedAnkiProfile(plugin, plan.profile)
            nextProfileCheck = Date.now() + 1_000
            filesSinceCheck = 0
        }
        filesSinceCheck++
        context.onWrite(source.path)
        await vault.process(source.file, text => {
            guard()
            clean(source, dirtyFiles(plugin))
            if (text !== before) throw stalePlan()
            return output
        })
        guard()
        if (await vault.read(source.file) !== output) throw stalePlan()
        context.outputs.set(source, output)
        if (context.history) for (const p of group) {
            if (!p.merge.localChange) continue
            const before = source.markers.get(p.id)?.selection
            const after = p.merge.nextMarker
            context.history.add({ path: source.path, noteId: p.id, direction: 'to-obsidian', action: after ? 'suspend' : 'unsuspend',
                fields: [{ name: 'SUSPEND', before: suspensionHistoryText(before), after: suspensionHistoryText(after) }] })
        }
        const ids = new Set(localChanges.keys())
        const oldHashes = savedSignatures(source, before, ids, plan, plugin.settings.Syntax)
        const nextHashes = savedSignatures(source, output, ids, plan, plugin.settings.Syntax)
        for (const id of ids) {
            const record = state.get(id)
            changedHashes.set(id, record?.base && !record.pending && record.deletionSource &&
                record.deletionSource === oldHashes.get(id) ? nextHashes.get(id) : undefined)
        }
    }
    if (pauses.some(p => p.merge.localChange)) await verifySuspendCards(plan.profile, expected, targets)
    await assertSources()
    await requireExpectedAnkiProfile(plugin, plan.profile)
    const updates = pauses.map(p => {
        const record = { ...state.get(p.id), suspension: p.merge.next }
        if (changedHashes.has(p.id)) record.deletionSource = changedHashes.get(p.id)
        return [p.id, Object.values(record).some(value => value !== undefined) ? record : undefined] as const
    })
    await state.checkpoint(updates)
}

function rowDetail(row: BidirectionalPreviewRow, t: UiText): string | undefined {
    const conflict = row.changes.find(change => change.decision === 'conflict' && !change.recommendedSide)
    if (row.issues?.length) return row.issues[0]
    if (conflict) {
        const action = t('Choose a sync direction in the preview.', 'Выберите направление синхронизации в предпросмотре.')
        return conflict.field + ' — ' + [conflict.reviewReason, action].filter(Boolean).join(' ')
    }
    if (row.changes.some(change => change.key === row.id + ':delete' || change.key === row.id + ':deletion')) {
        return t('Review the deletion in the sync preview.', 'Проверьте удаление в предпросмотре синхронизации.')
    }
}

function skippedSyncResult(plugin: MyPlugin, plan: Plan, choices: ReadonlyMap<string, BidirectionalChoice>,
    skippedNotesById: ReadonlyMap<number, SyncIssueKind>, t: UiText, skippedAnkiOnly?: Scope['skippedAnkiOnly']) {
    const run = new SkippedRunBuilder()
    run.addRemote(skippedAnkiOnly)
    if (!skippedNotesById.size && !skippedAnkiOnly?.ids.size && ![...choices.values()].includes('skip')) {
        return { detail: '', audit: undefined, skippedRun: undefined }
    }
    const decks = new Set<string | undefined>()
    if (skippedAnkiOnly?.ids.size) decks.add(skippedAnkiOnly.deck)
    let fieldCount = 0, otherCount = 0
    for (const row of plan.rows) {
        const kind = skippedNotesById.get(row.id)
        if (kind) {
            const deck = row.deck ?? plan.cursor?.deck
            decks.add(deck)
            run.add(kind, { id: row.id, deck, path: row.path,
                line: row.endLine === undefined ? row.markerLine : row.line,
                endLine: row.endLine, markerLine: row.markerLine })
            continue
        }
        for (const change of row.changes) if (choices.get(change.key) === 'skip') {
            if (/^\d+:(?:front$|back$|extra:)/u.test(change.key)) fieldCount++
            else otherCount++
        }
    }
    const skippedRun = run.snapshot(plan.profile)
    const detail = [
        skippedRun.total && skippedNotes(skippedRun.total, t, skippedRun.records.every(record => record.kind !== 'collision')),
        fieldCount && skippedFields(fieldCount, t),
        otherCount && t(`Other changes skipped: ${otherCount}.`, `Других изменений пропущено: ${otherCount}.`),
    ].filter(Boolean).join('\n')
    const context = { decks: [...decks], profile: plan.profile, scopeSignature: plan.scopeSignature }
    return { detail, skippedRun, audit: skippedRun.total ? () => { void Promise.resolve(plugin.openCompletedSyncAudit(context)).catch(error => showStatusNotice(uiDiagnostic(error, t), t, 'error')) } : undefined }
}

async function applyPlan(plugin: MyPlugin, plan: Plan, choices: ReadonlyMap<string, BidirectionalChoice>,
    skippedNotice: string, permitCompletion: boolean, onPartial?: () => void, mode: 'preview' | 'manual' | 'background' = 'preview',
    onReview?: () => void, markerSummary = ''): Promise<string> {
    const t = uiFor(plugin.settings)
    const changes = syncHistoryEnabled(plugin) ? new BidirectionalChanges(plugin, plan.profile) : undefined
    const resumeAudio = new Map<string, Set<string>>()
    return withFastScanReadLock(plugin, async (currentRevision, pathRevision) => {
        await requireSettledZipImport(plugin)
        if (hasPendingBidirectionalWrite(plugin.app)) throw new Error(pendingBidirectionalWriteMessage)
        if (hasPendingAnkiWrite(plugin.app)) throw new Error(pendingAnkiWriteMessage)
        if (plugin.syncStopped || !plan.complete || plugin.settings.BIDIRECTIONAL_SYNC !== true) throw stalePlan()
        if (plan.cursor) {
            if (cursorConfiguration(plugin) !== plan.cursor.configuration || plan.links.some(link =>
                link.source.path !== plan.cursor!.path || link.bullet.id !== plan.cursor!.id)) throw stalePlan()
            checkCursorEditors(plugin, plan.cursor)
        }
        await requireExpectedAnkiProfile(plugin, plan.profile)
        await verifyStudyBindings(plugin, plan.profile)
        if (configuration(plugin) !== plan.configuration || currentRevision() !== plan.revision) throw stalePlan()
        const { vault } = plugin.app
        const outcomeCounts = new SyncOutcome()
        const errors: string[] = []
        const skippedChoices = [...choices].filter(([, choice]) => choice === 'skip')
        const summaryWithSkips = (changes: string, confirmed: boolean) => {
            const applied = [changes, markerSummary].filter(Boolean).join('\n')
            return [confirmed && permitCompletion && skippedNotice ? completedSyncSummary(applied, t) : applied, skippedNotice]
                .filter(Boolean).join('\n')
        }
        if (changes && skippedChoices.length) for (const row of plan.rows) {
            const skipped = row.changes.filter(change => choices.get(change.key) === 'skip')
            if (skipped.length) changes.add({ issueKind: skipped.some(field => field.collision) ? 'collision' : undefined, path: row.path, noteId: row.id, firstField: row.caption, direction: 'none', action: 'skip',
                detail: (mode === 'preview' ? t('Skipped in the preview: ', 'Пропущено в предпросмотре: ') :
                    t('Skipped conflicting fields: ', 'Пропущены поля с конфликтом: ')) + skipped.map(change => change.field).join(', ') })
        }
        if (changes && mode === 'preview') for (const row of plan.rows) {
            const conflict = row.changes.some(change => change.decision === 'conflict' && !choices.has(change.key))
            if (!conflict && !row.issues?.length && !row.duplicates?.length) continue
            changes.add({ issueKind: row.issueKind ?? (row.duplicates?.length ? 'duplicateId' : row.changes.some(field => field.collision) ? 'collision' : undefined),
                path: row.path, noteId: row.id, firstField: row.caption, direction: 'none', action: 'skip',
                detail: rowDetail(row, t) || (row.duplicates?.length ? t('Duplicate ID.', 'Повторяющийся ID.')
                    : t('Conflict left unresolved.', 'Конфликт остался нерешённым.')) })
        }
        if (skippedChoices.length && !plan.deletions.size && !plan.links.some(link => link.record?.pending) &&
            plan.rows.every(row => row.changes.every(change => choices.get(change.key) === 'skip'))) return summaryWithSkips('', true)
        const planned = operationsFor(plan, choices)
        let browseNotice = ''
        const defer = (item: Operation) => {
            const message = uiDiagnostic(ankiBrowseMessage(item.link.bullet.id, noteCaption(item.link)), t)
            changes?.add({ path: item.link.source.path, noteId: item.link.bullet.id, title: noteCaption(item.link),
                action: 'skip', direction: 'to-anki', detail: message })
            if (mode === 'preview') errors.push(message)
            if (mode === 'manual' && !browseNotice) browseNotice = message
            onReview?.()
        }
        const selected = await selectedBrowseIds(new Set(planned.filter(item =>
            item.requests.some(request => request.action === 'updateNoteFields')).map(item => item.link.bullet.id)))
        const operations = selected.size ? planned.filter(item => {
            if (!selected.has(item.link.bullet.id)) return true
            defer(item)
            return false
        }) : planned
        const chosenPauses = plan.pauses.filter(p => !p.requiresAnkiChoice || choices.get(p.id + ':suspension') === 'anki')
        if (!operations.length && !chosenPauses.length && !plan.deletions.size) {
            if (errors.length) onPartial?.()
            if (browseNotice) return summaryWithSkips(browseNotice, false)
            if ((skippedNotice || markerSummary) && !errors.length) return summaryWithSkips('', true)
            return errors[0] ?? (mode === 'background'
                ? t('No changes applied.', 'Изменения не применялись.')
                : t('There are no changes with a confirmed choice.', 'Нет изменений с подтверждённым вариантом.'))
        }
        const state = await BidirectionalState.open(vault.adapter, plan.statePath, plan.profile)
        const snapshot = await readPlannedNotes(operations, plan.profile)
        await requireExpectedAnkiProfile(plugin, plan.profile)
        const bySource = new Map<SourceFile, Operation[]>()
        const dirty = dirtyFiles(plugin)
        const pending: [number, SyncRecord][] = []
        for (const item of operations) {
            const { link, target } = item
            const id = link.bullet.id
            if (!matchesPreview(snapshot.get(id), link) ||
                JSON.stringify(state.get(id)) !== JSON.stringify(link.record) || dirty.has(link.source.file.path)) throw stalePlan()
            const group = bySource.get(link.source) ?? []
            if (group.length === 0) bySource.set(link.source, group)
            group.push(item)
            if (item.patches.length || item.requests.length) pending.push([id, {
                ...link.record, pending: { obsidian: link.obsidian, anki: link.anki, target, skipped: item.skipped, ankiBacklinks: link.ankiBacklinks,
                    audioHashes: pendingAudio(link, target, item.skipped),
                    sourceSuffixes: link.generated && sourceSuffixMap(link.generated, 'before'),
                    targetSourceSuffixes: link.pageContextField && !fieldEqual(link.obsidian, target, 'front') ? observedSourceSuffixes(link) : undefined,
                    extraDirections: link.extraDirections && Object.fromEntries(link.extraDirections) },
            }])
        }
        if (currentRevision() !== plan.revision || configuration(plugin) !== plan.configuration) throw stalePlan()

        const ankiWrites = new Set(operations.filter(item => item.requests.length).map(item => item.link.bullet.id))
        for (const [source, items] of bySource) {
            if (source.readAfterCustomEdit) await verifyCustomEdit(source, items)
        }
        if (pending.length) {
            if (ankiWrites.size) await requireExpectedAnkiProfile(plugin, plan.profile)
            await ensureScheduledBackup(plugin, plan.profile)
            await requireExpectedAnkiProfile(plugin, plan.profile)
            if (currentRevision() !== plan.revision || configuration(plugin) !== plan.configuration) throw stalePlan()
            await state.checkpoint(pending)
        }
        const fieldOutputs = new Map<SourceFile, string>()
        const failedSources = new Set<SourceFile>()
        const confirmed: [number, SyncRecord][] = []
        const fieldReceipts: OneWayReceipt[] = []
        let profileProblem: AnkiProfileError | undefined
        let dispatchedWrite = false
        let revision = plan.revision
        let ownWritePath: string | undefined
        const checkRevision = () => {
            if (plugin.syncStopped) throw stalePlan()
            if (plan.cursor) checkCursorEditors(plugin, plan.cursor)
            const current = currentRevision()
            if (current === revision) return
            if (!ownWritePath || current !== revision + 1 || pathRevision(ownWritePath) !== current) throw stalePlan()
            revision = current
            ownWritePath = undefined
        }
        const fileHashes = new Map<SourceFile, string>()
        const confirm = (item: Operation, sourceHash: string | undefined, note?: NoteSnapshot) => {
            const { link, target } = item
            if (item.requests.some(request => request.action === 'updateNoteFields')) outcomeCounts.record('edit', link.bullet.id, 'Anki')
            if (link.datePatch || !syncValuesEqual({ ...link.obsidian, tags: target.tags }, target)) outcomeCounts.record('edit', link.bullet.id, 'Obsidian')
            if (item.requests.some(request => request.action === 'addTags' || request.action === 'removeTags')) outcomeCounts.record('tags', link.bullet.id, 'Anki')
            if (!fieldEqual(link.obsidian, target, 'tags')) outcomeCounts.record('tags', link.bullet.id, 'Obsidian')
            const receipt = confirmedFieldReceipt(item, note)
            if (receipt) fieldReceipts.push(receipt)
            const prior = item.link.namedFieldModel === item.link.record?.namedFieldModel ? item.link.record?.base?.extra : undefined
            const agreed = keepFields(item.target, link.record?.base, item.skipped)
            const base = prior ? { ...agreed, extra: { ...prior, ...agreed.extra } } : agreed
            const unbasedFields = item.skipped?.filter(field => !link.record?.base || link.record.unbasedFields?.includes(field) ||
                field.startsWith('extra:') && link.record.base.extra?.[field.slice(6)] === undefined)
            if (prior && item.link.pageShared) for (const name of Object.keys(item.link.pageShared)) delete base.extra![name]
            const [frontName, backName] = explicitBlock(item.link.bullet)?.fieldPair ?? ['Front', 'Back']
            const hash = (field: 'front' | 'back', name: string) => {
                const value = receipt?.fields?.[name]
                return value === undefined ? link.record?.pairReceipt?.[field] : confirmedFieldDigest(value)
            }
            const front = hash('front', frontName), back = hash('back', backName)
            const pairReceipt = front !== undefined && back !== undefined
                ? { model: item.link.model, front, back } : undefined
            const source = item.link.source
            let clockContext: SyncRecord['clockContext']
            if (!item.skipped && note && validFileTime(source.file.stat.mtime)) {
                let file = fileHashes.get(source)
                if (!file) {
                    file = oneWayFieldDigest(fieldOutputs.get(source) ?? source.content)
                    fileHashes.set(source, file)
                }
                clockContext = { file, other: otherNoteDigest(item.link, note), mtime: source.file.stat.mtime, mod: validNoteTime(note.mod) ? note.mod : undefined }
            }
            confirmed.push([item.link.bullet.id, { ...item.link.record, pending: undefined, base, unbasedFields: unbasedFields?.length ? unbasedFields : undefined, pairReceipt, clockContext, namedFieldModel: item.link.namedFieldModel,
                sourceSuffixes: observedSourceSuffixes(link), deletionSource: item.skipped ? undefined : sourceHash }])
        }
        if (!chosenPauses.length && !plan.deletions.size && canBatchFields(operations)) {
            try {
                await writeFieldPackets(plugin, plan, operations, () => { checkRevision(); dispatchedWrite = true }, (packet, saved) => {
                    checkRevision()
                    for (const item of packet) confirm(item, item.link.deletionSource, saved.get(item.link.bullet.id))
                }, defer, changes)
            } catch (error) {
                changes?.add({ action: 'error', direction: 'none', path: '', detail: uiDiagnostic(error, t) })
                errors.push(uiDiagnostic(error, t))
                if (error instanceof AnkiProfileError) profileProblem = error
            }
            bySource.clear()
        }
        for (const [source, group] of bySource) {
            try {
                checkRevision()
                if (source.file.path !== source.path || dirtyFiles(plugin).has(source.path) ||
                    await vault.read(source.file) !== source.content) throw stalePlan()
                const requests = group.flatMap(item => item.requests)
                const patches = group.flatMap(item => item.patches)
                let verified: ReadonlyMap<number, NoteSnapshot> = snapshot
                if (requests.length || patches.length) {
                    await requireExpectedAnkiProfile(plugin, plan.profile)
                    if (configuration(plugin) !== plan.configuration) throw stalePlan()
                    const current = await readPlannedNotes(group, plan.profile)
                    for (const { link } of group) {
                        if (!matchesPreview(current.get(link.bullet.id), link)) throw stalePlan()
                    }
                    for (const item of group) {
                        const { link, target, skipped } = item
                        if (!link.audio) continue
                        const changed = selectedAudio(link, target, skipped)
                        if (!changed.length) continue
                        const discarded = audioSlots(link).flatMap(slot => {
                            if (skipped?.includes(slot)) return []
                            const current = [slotText(link.obsidian, slot), slotText(link.anki, slot)]
                            return current.filter(value => audioChanged(value, slotText(target, slot)))
                        })
                        await transferAudio(plugin, plan.profile, link.audio, changed, discarded, {
                            check: () => {
                                checkRevision()
                                if (configuration(plugin) !== plan.configuration || source.file.path !== source.path ||
                                    dirtyFiles(plugin).has(source.path)) throw stalePlan()
                            },
                            writing: path => { ownWritePath = path; dispatchedWrite = true },
                            recorded: (direction, audioPath, title) => {
                                const names = resumeAudio.get(source.path) ?? new Set<string>()
                                names.add(title)
                                resumeAudio.set(source.path, names)
                                changes?.add({ action: 'media', direction, path: source.path, noteId: link.bullet.id,
                                    firstField: noteCaption(link), audioPath, title })
                            },
                        })
                    }
                    for (const item of group) {
                        if (!item.requests.length) continue
                        const { link, remoteTarget: target } = item
                        const id = link.bullet.id
                        let expected = link.anki
                        let fieldsWritten = false
                        for (const request of item.requests) {
                            const live = await readNotes([id], plan.profile)
                            if (!matchesPreview(live.get(id), link, expected, fieldsWritten)) throw stalePlan()
                            if (request.action === 'updateNoteFields') await checkBrowse(new Set([id]), noteCaption(link))
                            if (await vault.read(source.file) !== source.content) throw stalePlan()
                            if (request.action === 'updateNoteFields' && (link.extraDirections?.size || link.pageShared)) {
                                const changedPresence = Array.from(link.extraDirections?.keys() ?? []).filter(field =>
                                    Object.prototype.hasOwnProperty.call(request.params.note.fields, field) &&
                                    (expected.extra![field] === '') !== (target.extra![field] === ''))
                                for (const field of Object.keys(link.pageShared ?? {})) {
                                    const update = link.generated?.[field]
                                    if (update && Object.prototype.hasOwnProperty.call(request.params.note.fields, field) &&
                                        (update.before === '') !== (update.after === '')) changedPresence.push(field)
                                }
                                if (changedPresence.length) {
                                    const references = await readModelTemplateFields(link.model)
                                    if (!references || changedPresence.some(field => references.has(field.toLowerCase()))) throw stalePlan()
                                }
                            }
                            await requireExpectedAnkiProfile(plugin, plan.profile)
                            checkRevision()
                            if (source.file.path !== source.path || dirtyFiles(plugin).has(source.path) ||
                                configuration(plugin) !== plan.configuration) throw stalePlan()
                            dispatchedWrite = true
                            const write = () => writeToAnki(plugin.app, request)
                            if (changes) {
                                await changes.remoteWrite([{ id, path: source.path, title: noteCaption(link),
                                    before: live.get(id)!, request }], write, () => readHistoryNotes(plugin, plan.profile, [id]),
                                    () => hasPendingBidirectionalWrite(plugin.app))
                            } else await write()
                            expected = expectedAfterRequest(expected, target, request.action)
                            if (request.action === 'updateNoteFields') fieldsWritten = true
                        }
                    }
                    const output = patches.length ? applyMarkdownPatches(source.content, patches) : undefined
                    // A pure Markdown import has done only synchronous checks since the
                    // per-file notesInfo above. Reuse it here, then read Anki again after Vault.process.
                    verified = await verifyAnkiTargets(plugin, group, plan.profile, requests.length || group.some(item => item.link.audio) ? undefined : current)
                    checkRevision()
                    if (output !== undefined) {
                        ownWritePath = source.path
                        dispatchedWrite = true
                        await vault.process(source.file, text => {
                            checkRevision()
                            if (configuration(plugin) !== plan.configuration || text !== source.content ||
                                source.file.path !== source.path || dirtyFiles(plugin).has(source.path)) throw stalePlan()
                            return output
                        })
                        checkRevision()
                        if (await vault.read(source.file) !== output) throw stalePlan()
                        fieldOutputs.set(source, output)
                        if (changes) for (const item of group) recordLocalChanges(changes, item)
                        verified = await verifyAnkiTargets(plugin, group, plan.profile)
                    }
                } else {
                    const resuming = group.filter(({ link }) => link.record?.pending?.ankiBacklinks !== undefined)
                    if (resuming.length) {
                        verified = await verifyAnkiTargets(plugin, resuming, plan.profile)
                        checkRevision()
                    }
                }
                const savedText = fieldOutputs.get(source)
                const hashes = savedText === undefined ? undefined : savedSignatures(source, savedText,
                    new Set(group.filter(item => item.link.deletionSource).map(item => item.link.bullet.id)), plan, plugin.settings.Syntax)
                for (const item of group) {
                    const id = item.link.bullet.id
                    confirm(item, hashes ? hashes.get(id) : item.link.deletionSource, verified.get(id) ?? snapshot.get(id))
                }
                resumeAudio.delete(source.path)
            } catch (error) {
                failedSources.add(source)
                changes?.add({ direction: 'none', action: 'error', path: source.path,
                    noteId: group.length === 1 ? group[0].link.bullet.id : undefined, detail: uiDiagnostic(error, t) })
                errors.push(`${source.path}: ${uiDiagnostic(error, t)}`)
                if (error instanceof AnkiProfileError) {
                    profileProblem = error
                    break
                }
                if (error instanceof DOMException && error.name === 'TimeoutError') break
            }
        }
        if (fieldReceipts.length) {
            const history = await openOneWayHistory(plugin, plan.profile)
            history.apply(fieldReceipts)
            await history.flush()
        }
        if (confirmed.length) await state.checkpoint(confirmed)
        if (!profileProblem && !hasPendingAnkiWrite(plugin.app) && !hasPendingBidirectionalWrite(plugin.app)) {
            const pauses = chosenPauses.filter(p => !failedSources.has(p.source))
            if (pauses.length) {
                try {
                    const guard = () => {
                        checkRevision()
                        if (configuration(plugin) !== plan.configuration) throw stalePlan()
                    }
                    await applyPauseUpdates(plugin, plan, state, pauses, {
                        history: changes,
                        outputs: fieldOutputs,
                        backupChecked: pending.length > 0,
                        guard,
                        onWrite(path) {
                            if (path !== undefined) ownWritePath = path
                            dispatchedWrite = true
                        },
                    })
                    for (const pause of pauses) {
                        if (pause.merge.remoteChange) {
                            const paused = pause.slots.some(slot => !slot.suspended && pause.merge.target.has(slot.cardId))
                            const resumed = pause.slots.some(slot => slot.suspended && !pause.merge.target.has(slot.cardId))
                            const action = paused && resumed ? 'status' : paused ? 'suspend' : 'resume'
                            outcomeCounts.record(action, pause.id, 'Anki')
                        }
                        if (pause.merge.localChange) outcomeCounts.record('status', pause.id, 'Obsidian')
                    }
                } catch (error) {
                    changes?.add({ action: 'error', direction: 'none', path: pauses.length === 1 ? pauses[0].source.path : '',
                        noteId: pauses.length === 1 ? pauses[0].id : undefined, detail: uiDiagnostic(error, t) })
                    errors.push(uiDiagnostic(error, t))
                    if (error instanceof AnkiProfileError) profileProblem = error
                }
            }
        }
        if (plan.deletions.size && !profileProblem) {
            let deletionPath = ''
            try {
                const deletionIds = new Set([...plan.deletions.values()].flatMap(group => [...group.evidence.keys()]))
                const deletionPaths = new Set([...plan.deletions.keys()].map(source => source.path))
                const dirtyCopies = new Map<string, { text: string; base: string; touches: boolean }>()
                const unsafeEditor = () => plugin.app.workspace.getLeavesOfType('markdown').some(({ view }) => {
                    if (!(view instanceof MarkdownView) || !view.file || view.getMode() !== 'source') return false
                    const text = view.getViewData(), base = view.data
                    if (sameEditorText(text, base)) return false
                    if (deletionPaths.has(view.file.path)) return true
                    const prior = dirtyCopies.get(view.file.path)
                    if (prior && prior.text === text && prior.base === base) return prior.touches
                    const touches = [text, base].some(value => findIdMarkers(value, plugin.settings.Syntax)
                        .some(marker => deletionIds.has(marker.id)))
                    dirtyCopies.set(view.file.path, { text, base, touches })
                    return touches
                })
                const guard = () => {
                    checkRevision()
                    if (unsafeEditor() || configuration(plugin) !== plan.configuration) throw stalePlan()
                }
                guard()
                await requireExpectedAnkiProfile(plugin, plan.profile)
                if ([...plan.deletions.values()].some(group => !!group.commands || group.removals.some(card =>
                    !['clear-command','keep-private-page'].includes(localDeleteEffect({ card, detached: false }, afterDeleteMode(plugin.settings), plugin.settings.TRASH_DELETED_PAGES === true))))) {
                    await createFullMigrationBackup(plugin)
                }
                for (const [source, group] of plan.deletions) {
                    deletionPath = source.path
                    const ids = Array.from(group.evidence.keys())
                    const expectedText = fieldOutputs.get(source) ?? source.content
                    const commands = group.commands && explicitDeletes(expectedText, plugin.settings.Syntax, plan.expressions, plan.pageModel, plan.directivePatterns)
                    if (group.commands && !commands) throw stalePlan()
                    if (commands && group.commands && expectedText !== source.content) {
                        for (const previous of group.commands.directives) {
                            const current = commands.directives.find(d => d.id === previous.id)
                            if (!current || Boolean(current.card) !== Boolean(previous.card) ||
                                source.content.slice(previous.card?.start ?? previous.start, previous.card?.end ?? previous.markerEnd) !==
                                expectedText.slice(current.card?.start ?? current.start, current.card?.end ?? current.markerEnd)) throw stalePlan()
                        }
                    }
                    const ranges = group.removals.map(range => {
                        if (expectedText === source.content) return range
                        const original = source.content.slice(range.start, range.end)
                        const start = expectedText.indexOf(original)
                        if (start < 0 || expectedText.indexOf(original, start + 1) >= 0) throw stalePlan()
                        return { ...range, start, end: start + original.length }
                    })
                    const localRemovalRows = changes ? new Map<number, { before: string; after?: string }>() : undefined
                    const result = cleanConfirmedDeletes(expectedText, commands, new Set(ids),
                        afterDeleteMode(plugin.settings), plugin.settings.TRASH_DELETED_PAGES === true, ranges,
                        t('Deleted from Anki', 'Удалено из Anki'), localRemovalRows)
                    const movePage = result.trash ? await pageTrash(plugin.app) : undefined
                    const verifyLocal = async () => {
                        guard()
                        if (source.path !== source.file.path || vault.getAbstractFileByPath(source.path) !== source.file ||
                            await vault.read(source.file) !== expectedText || group.removals.some(r =>
                                state.get(r.id)?.pending || state.get(r.id)?.deletionSource !== deletionSignature(source.content, source.path, r))) throw stalePlan()
                        guard()
                    }
                    await verifyLocal()
                    await requireExpectedAnkiProfile(plugin, plan.profile)
                    const active = ids.filter(id => group.evidence.get(id) !== null)
                    let deletedNotes: Map<number, NoteSnapshot> | undefined
                    if (active.length) {
                        const notes = await readNotes(active, plan.profile)
                        if (active.some(id => !notes.has(id) || snapshotKey(notes.get(id)!) !== group.evidence.get(id))) throw stalePlan()
                        await checkBrowse(new Set(active))
                        await requireExpectedAnkiProfile(plugin, plan.profile)
                        await verifyLocal()
                        await requireExpectedAnkiProfile(plugin, plan.profile)
                        guard()
                        dispatchedWrite = true
                        if (changes) deletedNotes = notes
                        try {
                            await writeToAnki(plugin.app, { action: 'deleteNotes', version: 6, params: { notes: active } })
                        } catch (error) {
                            if (changes) for (const id of active) changes.add({ path: source.path, noteId: id,
                                direction: 'to-anki', action: 'unknown', detail: 'deleteNotes' })
                            throw error
                        }
                    }
                    const problems: string[] = []
                    let presence: Map<number, boolean>
                    try {
                        presence = await checkAnkiNoteExistence(ids, problems)
                        await requireExpectedAnkiProfile(plugin, plan.profile)
                    } catch (error) {
                        if (changes && deletedNotes) for (const id of deletedNotes.keys()) changes.add({ path: source.path,
                            noteId: id, direction: 'to-anki', action: 'unknown', detail: 'deleteNotes' })
                        throw error
                    }
                    if (changes && deletedNotes) for (const [id, note] of deletedNotes) {
                        if (presence.get(id) !== false || problems.length) {
                            changes.add({ path: source.path, noteId: id, direction: 'to-anki', action: 'unknown', detail: 'deleteNotes' })
                            continue
                        }
                        changes.add({ path: source.path, noteId: id, direction: 'to-anki', action: 'delete',
                            fields: snapshotFields(note).map(([name, before]) => ({ name, before })) })
                    }
                    if (!problems.length) for (const id of active) {
                        if (presence.get(id) === false) outcomeCounts.record('delete', id, 'Anki')
                    }
                    if (problems.length || ids.some(id => presence.get(id) !== false)) throw stalePlan()
                    await verifyLocal()
                    await requireExpectedAnkiProfile(plugin, plan.profile)
                    guard()
                    const explicitIds = new Set(commands?.directives.map(d => d.id).filter(id => group.evidence.has(id)))
                    if (explicitIds.size) {
                        await state.checkpoint([...explicitIds].filter(id => state.get(id)).map(id => [id, undefined] as const))
                        await verifyLocal()
                        await requireExpectedAnkiProfile(plugin, plan.profile)
                        guard()
                    }
                    ownWritePath = source.path
                    if (movePage) {
                        if (ids.length !== 1 || plugin.settings.TRASH_DELETED_PAGES !== true) throw stalePlan()
                        await movePage(source.file)
                        if (vault.getAbstractFileByPath(source.path)) throw stalePlan()
                    } else if (result.text !== expectedText) {
                        await vault.process(source.file, text => {
                            guard()
                            if (text !== expectedText || source.file.path !== source.path) throw stalePlan()
                            return result.text
                        })
                        if (await vault.read(source.file) !== result.text) throw stalePlan()
                    }
                    checkRevision()
                    if (changes && localRemovalRows) for (const [id, field] of localRemovalRows) {
                        changes.add({ path: source.path, noteId: id, direction: 'to-obsidian', action: field.after === undefined ? 'delete' : 'edit',
                            fields: [{ name: 'Markdown', ...field }] })
                    }
                    await state.checkpoint(ids.filter(id => !explicitIds.has(id)).map(id => [id, undefined] as const))
                    for (const id of ids) if (group.evidence.get(id) === null) outcomeCounts.record('cleanup', id, 'Obsidian')
                }
            } catch (error) {
                changes?.add({ action: 'error', direction: 'none', path: deletionPath, detail: uiDiagnostic(error, t) })
                errors.push(uiDiagnostic(error, t))
                if (error instanceof AnkiProfileError) profileProblem = error
            }
        }
        const confirmedIds = new Set(confirmed.map(([id]) => id))
        let resolved = 0
        for (const row of plan.rows) {
            if (!confirmedIds.has(row.id)) continue
            const fields = row.changes.filter(change => change.collision && change.recommendedSide &&
                choices.get(change.key) === change.recommendedSide)
            resolved += fields.length
            if (fields.length && changes) changes.add({ path: row.path, noteId: row.id, direction: 'none', action: 'check',
                issueKind: 'collision', detail: t('Applied the later edit', 'Применена более поздняя правка') + ' · ' +
                    fields.map(change => change.field).join(', ') })
        }
        const resolution = resolved ? t(...issueKinds.collision) + ' · ' + t(
            `Used the later edit for ${resolved} ${resolved === 1 ? 'field' : 'fields'}.`,
            `Применена более поздняя правка. Полей: ${resolved}.`) : ''
        const summary = [summaryWithSkips(outcomeCounts.message(t), !errors.length && !browseNotice && !profileProblem), resolution, browseNotice].filter(Boolean).join('\n')
        if (profileProblem) {
            showAnkiProfileProblem(plugin, profileProblem, dispatchedWrite ? 'in-progress' : 'before-write', summary)
        }
        if (!errors.length) return summary || (mode === 'preview' ? t('No changes.', 'Изменений нет.') : '')
        onPartial?.()
        const retry = mode === 'preview' ? t('Open a fresh preview to review the pending files.',
            'Откройте новый предпросмотр, чтобы проверить оставшиеся файлы.') : ''
        const uncertain = operations.filter(item => (item.patches.length || item.requests.length) && !confirmedIds.has(item.link.bullet.id)).length
        const remaining = uncertain ? unconfirmedNotes(uncertain, t) : ''
        return [summary, remaining, errors[0], retry].filter(Boolean).join('\n')
    }).catch(error => {
        changes?.add({ direction: 'none', action: 'error', path: plan.cursor?.path ?? '', detail: uiDiagnostic(error, t) })
        throw error
    }).finally(async () => {
        await changes?.flush()
        if (!plugin.syncStopped && mode !== 'background' && resumeAudio.size) {
            const names = new Set(Array.from(resumeAudio.values()).flatMap(items => [...items]))
            plugin.offerAudioResume?.([...resumeAudio.keys()], plan.profile, [...names])
        }
    })
}

export async function previewBidirectionalSync(plugin: MyPlugin, scope: Scope = {}): Promise<void> {
    await runBidirectionalSync(plugin, scope, true)
}

export async function runBidirectionalSync(plugin: MyPlugin, scope: Scope = {}, previewRequested = false):
    Promise<'completed' | 'stopped' | 'failed' | 'blocked-profile'> {
    const queue: IssueNoticeQueue = {}
    try {
        return await runSyncAttempt(plugin, scope, previewRequested, new Set(), new Map(), queue, scope.skippedAnkiOnly?.profile)
    } finally { queue.notice?.hide() }
}

async function runSyncAttempt(plugin: MyPlugin, scope: Scope, previewRequested: boolean,
    skipTypes: Set<SyncIssueKind>, skipOnce: Map<string, SyncIssueKind>, queue: IssueNoticeQueue, pinnedProfile?: string, markerRepair?: MarkerRepairRun):
    Promise<'completed' | 'stopped' | 'failed' | 'blocked-profile'> {
    const t = uiFor(plugin.settings)
    const withMarkerResult = (message: string) => [message, markerRepair?.confirmedSummary(t)].filter(Boolean).join('\n')
    if (plugin.settings.BIDIRECTIONAL_SYNC !== true) {
        showStatusNotice(withMarkerResult(t('Enable bidirectional sync in the Rudonium settings.',
            'Включите двустороннюю синхронизацию в настройках Rudonium.')), t, 'info')
        return 'stopped'
    }
    let progress: Notice | undefined
    let preparing = true
    const logStartupFailure = async (detail: string) => {
        if (!previewRequested && syncHistoryEnabled(plugin)) await recordSyncChanges(plugin, [{
            mode: 'two-way', action: 'error', direction: 'none', path: scope.currentFile?.path ?? scope.card?.path ?? '', detail,
        }])
    }
    const progressTimer = scope.scheduled ? undefined : window.setTimeout(() => {
        progress = showStatusNotice(t('Checking linked notes in Obsidian and Anki…', 'Проверяю связанные записи в Obsidian и Anki…'), t, 'info', { duration: 0 })
    }, 500)
    try {
        if (scope.currentOnly && !scope.currentFile) {
            const file = plugin.app.workspace.getActiveFile()
            if (!file || !/\.md$/i.test(file.path)) throw new Error(t('Open a Markdown file to sync it with Anki.',
                'Откройте Markdown-файл для синхронизации с Anki.'))
            scope = { ...scope, currentFile: { file, path: file.path } }
        }
        if (!await prepareInitialSchema(plugin, logStartupFailure)) return 'failed'
        const plan = await withFastScanReadLock(plugin, async (revision, pathRevision) => {
            const deferred = new Map<string, string>()
            const expected = !scope.scheduled && !scope.card && !previewRequested
                ? await saveBidirectionalEditors(plugin, path =>
                    (!scope.currentFile || path === scope.currentFile.path) && (!scope.paths || scope.paths.has(path)) &&
                    describeSyncPath(plugin, path).included, deferred)
                : undefined
            return buildPlan(plugin, scope, revision, pathRevision, expected, pinnedProfile, deferred)
        })
        preparing = false
        const pending = hasPendingBidirectionalWrite(plugin.app) ? pendingBidirectionalWriteMessage :
            hasPendingAnkiWrite(plugin.app) ? pendingAnkiWriteMessage : undefined
        // An unattended run must not remove an audio reference. A manual run can
        // ask for confirmation even if the regular preview is turned off.
        const audioReview = new Set(plan.rows.filter(row => row.changes.some(change => {
            if (change.decision === 'conflict') return audioChanged(change.obsidian, change.anki)
            const next = change.decision === 'merge' ? (change.merged ?? '') :
                change.decision === 'anki' ? change.anki : change.obsidian
            return removedAudioNames(change.obsidian, next).length || removedAudioNames(change.anki, next).length
        })).map(row => row.id))
        const automatic = !previewRequested && plugin.settings.BIDIRECTIONAL_PREVIEW !== true &&
            (!!scope.scheduled || !audioReview.size)
        let applicable = plan
        const held = new Set<number>()
        const pendingLinks = new Set(plan.links.filter(link => link.record?.pending).map(link => link.bullet.id))
        const skipped = new Map<number, SyncIssueKind>()
        const automaticChoices = new Map<string, BidirectionalChoice>()
        const codes = { ankiOnly: 'anki-only', obsidianOnly: 'missing-id', duplicateFirstField: 'duplicate-first-field',
            duplicateId: 'duplicate-id', format: 'unrecognized-block', marker: 'unmatched-id',
            ankiRead: 'anki-note-read', collision: 'bidi-collision' } as const
        for (const row of plan.rows) {
            for (const change of row.changes) if (change.collision) change.skipByDefault = skipsIssue(plugin.settings, 'collision')
            const kind = row.recoverable ? row.issueKind ?? 'format' : undefined
            if (kind && skipsIssue(plugin.settings, kind)) skipped.set(row.id, kind)
        }
        if (automatic && plan.complete && !pending) {
            const review = async (row: BidirectionalPreviewRow, kind: SyncIssueKind, change?: BidirectionalPreviewChange) => {
                const key = JSON.stringify([plan.profile, row.id])
                if (skipOnce.has(key)) return 'skip'
                if (skipTypes.has(kind) || skipsIssue(plugin.settings, kind)) return 'skip-type'
                const line = (row.endLine !== undefined ? row.line : row.markerLine) ?? 1
                const fields = change ? [change.field] : undefined
                const message = change?.reviewReason ?? rowDetail(row, t) ?? t(issueKinds[kind][0], issueKinds[kind][1])
                let cancellationMessage: string | undefined
                const stopped = async () => {
                    if (syncHistoryEnabled(plugin)) await recordSyncChanges(plugin, [{ profile: plan.profile, mode: 'two-way',
                        path: row.path, noteId: row.id, firstField: row.caption, direction: 'none', action: 'error', issueKind: kind, detail: message }])
                    if (cancellationMessage) showStatusNotice(withMarkerResult(cancellationMessage), t, 'info')
                    else if (markerRepair?.removed) showStatusNotice(withMarkerResult(t('Sync stopped.', 'Синхронизация остановлена.')), t, 'info', { resultFor: plugin })
                    return 'cancel' as const
                }
                if (scope.scheduled || !plan.complete || pending) return stopped()
                if (progressTimer !== undefined) window.clearTimeout(progressTimer)
                progress?.hide()
                const formatSource = plan.formatSources.get(row)?.range
                const card: ReportedCard = { path: row.path, deck: row.deck, locations: row.duplicates,
                    issue: { code: codes[kind], line, markerLine: row.markerLine, source: formatSource, id: row.id, fields, message } }
                const sources = row.duplicates?.length ? row.duplicates.map(loc => ({
                    path: loc.path, line: loc.line, markerLine: loc.line,
                })) : [{ path: row.path, line, endLine: row.endLine, markerLine: row.markerLine, ...formatSource }]
                let chosenSide: 'obsidian' | 'anki' | undefined
                let beforeFormatWrite: (() => void) | undefined
                const decision = await showSyncIssueDecision(plugin.app, card, t, {
                    onCancelByClose: text => { cancellationMessage = text },
                    syntax: plugin.settings.Syntax,
                    repairMarkers: kind === 'marker' && row.markerLine ? async (signal, onlyPath) => {
                        const targets = plan.rows.flatMap(item => item.recoverable && item.issueKind === 'marker' && item.markerLine &&
                            (onlyPath === undefined || item.path === onlyPath)
                            ? [{path: item.path, id: item.id, line: item.markerLine}] : [])
                        const run = markerRepair ??= new MarkerRepairRun()
                        await withFastScanReadLock(plugin, async revision => {
                            if (revision() !== plan.revision) throw stalePlan()
                            await run.apply(plugin, targets, plan.profile, () => {
                                if (configuration(plugin) !== plan.configuration || syncScopeSignature(plugin.settings) !== plan.scopeSignature) throw stalePlan()
                            }, signal)
                        })
                        for (const target of targets) if (run.needsReview(target)) skipOnce.set(JSON.stringify([plan.profile, target.id]), 'marker')
                    } : undefined,
                    repair: (signal, primary) => openSyncIssueRepair(plugin, { signal, primary, origin: 'sync', kind, id: row.id, profile: plan.profile,
                        onMarkerRemoved: (path, id) => (markerRepair ??= new MarkerRepairRun()).recordRemoval(path, id),
                        conflictChoice: primary && change ? { field: change.field, obsidian: change.obsidian, anki: change.anki,
                            allowedSide: change.allowedSide, choose: side => { chosenSide = side } } : undefined,
                        deck: row.deck, fields, sources, detail: message, prefer: change?.recommendedSide,
                        beforeWrite: () => beforeFormatWrite?.(),
                        withWriteLock: commit => withFastScanReadLock(plugin, async (revision, pathRevision) => {
                            await requireExpectedAnkiProfile(plugin, plan.profile)
                            if (configuration(plugin) !== plan.configuration) throw stalePlan()
                            if (revision() !== plan.revision) {
                                if (kind !== 'format') throw stalePlan()
                                await verifyFormatOwner(plugin, plan, row, revision, pathRevision, signal)
                            }
                            if (formatSource) {
                                const verified = revision()
                                beforeFormatWrite = () => {
                                    if (revision() !== verified || configuration(plugin) !== plan.configuration) throw stalePlan()
                                }
                            }
                            await commit()
                        }) }),
                    audit: signal => plugin.openPausedSyncAudit(row.deck, signal, { profile: plan.profile, scopeSignature: plan.scopeSignature,
                        issue: {kind, id: row.id, path: row.path, line, detail: message} }),
                    persist: type => withFastScanReadLock(plugin, () => setIssuePreference(plugin.settings, type, true, () => plugin.saveAllData())),
                }, queue)
                if (decision === 'cancel') return stopped()
                if (decision === 'fixed' && change && chosenSide) {
                    automaticChoices.set(change.key, chosenSide)
                    return 'chosen'
                }
                if (decision === 'skip-type' || decision === 'always') skipTypes.add(kind)
                if (decision === 'skip') skipOnce.set(key, kind)
                if (decision !== 'fixed' && await withFastScanReadLock(plugin, async revision => revision() !== plan.revision)) return 'recheck'
                return decision
            }
            for (const row of plan.rows) {
                if (audioReview.has(row.id)) { held.add(row.id); continue }
                const previousSkip = skipOnce.get(JSON.stringify([plan.profile, row.id]))
                if (previousSkip === 'marker' && (!row.recoverable || row.issueKind !== 'marker')) {
                    skipOnce.delete(JSON.stringify([plan.profile, row.id]))
                } else if (previousSkip) {
                    held.add(row.id)
                    skipped.set(row.id, previousSkip)
                    continue
                }
                if (row.issues?.length || row.duplicates?.length) {
                    held.add(row.id)
                    if (row.recoverable && !skipped.has(row.id)) {
                        const decision = await review(row, row.issueKind ?? 'format')
                        if (decision === 'cancel') return 'stopped'
                        if (decision === 'fixed' || decision === 'recheck') return runSyncAttempt(plugin, scope, previewRequested, skipTypes, skipOnce, queue, plan.profile, markerRepair)
                        skipped.set(row.id, row.issueKind ?? 'format')
                    }
                    continue
                }
                for (const change of row.changes) {
                    if (change.decision !== 'conflict') continue
                    if (change.collision && !pendingLinks.has(row.id) &&
                        (change.skipByDefault || skipTypes.has('collision') || !change.recommendedSide)) {
                        const decision = await review(row, 'collision', change)
                        if (decision === 'chosen') continue
                        if (decision === 'cancel') return 'stopped'
                        if (decision === 'fixed' || decision === 'recheck') return runSyncAttempt(plugin, scope, previewRequested, skipTypes, skipOnce, queue, plan.profile, markerRepair)
                        if (decision === 'skip') {
                            held.add(row.id)
                            skipped.set(row.id, 'collision')
                            break
                        }
                        automaticChoices.set(change.key, 'skip')
                    } else if (change.recommendedSide) {
                        automaticChoices.set(change.key, change.recommendedSide)
                    } else if (!change.collision && !pendingLinks.has(row.id) &&
                        !change.allowedSide && /^\d+:(?:front$|back$|tags$|extra:)/u.test(change.key)) {
                        // During first reconciliation a missing clock cannot establish a winner.
                        // Leave this field pending while independently resolved fields can sync.
                        automaticChoices.set(change.key, 'skip')
                    } else held.add(row.id)
                }
            }
            for (const group of plan.deletions.values()) for (const id of group.evidence.keys()) held.add(id)
            if (held.size) applicable = { ...plan, deletions: new Map(),
                links: plan.links.filter(link => !held.has(link.bullet.id)),
                pauses: plan.pauses.filter(pause => !held.has(pause.id)) }
        }
        const canApply = applicable.complete && !pending && (applicable.deletions.size > 0 ||
            applicable.pauses.some(p => !p.requiresAnkiChoice) || applicable.links.some(link => {
                const target = targetFor(link, selectedForLink(link, automaticChoices))
                return target.conflicts.every(field => automaticChoices.get(link.bullet.id + ':' + field) === 'skip') && needsUpdate(link, target.value)
            }))
        if (automatic) {
            if (syncHistoryEnabled(plugin)) {
                const checks = new BidirectionalChanges(plugin, plan.profile)
                for (const row of plan.rows) {
                    if (!held.has(row.id)) continue
                    checks.add({ issueKind: row.issueKind ?? (row.duplicates?.length ? 'duplicateId' : row.changes.some(field => field.collision) ? 'collision' : undefined),
                        path: row.path, noteId: row.id, firstField: row.caption, direction: 'none', action: 'skip',
                        detail: rowDetail(row, t) || (row.duplicates?.length ? t('Duplicate ID.', 'Повторяющийся ID.')
                            : t('Needs confirmation in the preview.', 'Требуется подтверждение в предпросмотре.')) })
                }
                if (pending || !plan.complete || plan.issues.length) checks.add({ path: scope.currentFile?.path ?? '', direction: 'none',
                    action: 'error', detail: pending || plan.issues.join(' ') })
                else if (!scope.scheduled && !canApply && !held.size) checks.add({ path: scope.currentFile?.path ?? '',
                    direction: 'none', action: 'check', detail: checkedCount(plan.scanned, 'note', t) + ' ' + completedSyncSummary(markerRepair?.confirmedSummary(t) ?? '', t) })
                await checks.flush()
            }
            if (pending) {
                showStatusNotice(withMarkerResult(t('Anki is still processing the previous write. Wait for it to finish before syncing again.',
                    'Anki ещё обрабатывает предыдущую запись. Дождитесь завершения и повторите синхронизацию.')), t, 'info')
                return 'stopped'
            }
            if (!plan.complete) {
                const detail = plan.issues[0] ? uiDiagnostic(plan.issues[0], t) : ''
                showStatusNotice(withMarkerResult(t('Could not check all vault IDs. ', 'Не удалось проверить все ID хранилища. ') + detail), t, 'error')
                return 'failed'
            }
            let partial = false
            let browseHeld = false
            const skips = skippedSyncResult(plugin, plan, automaticChoices, skipped, t, scope.skippedAnkiOnly)
            const completion = !plan.issues.length && held.size === skipped.size
            const markerSummary = markerRepair?.confirmedSummary(t) ?? ''
            const result = canApply ? await applyPlan(plugin, applicable, automaticChoices, skips.detail, completion,
                () => { partial = true }, scope.scheduled ? 'background' : 'manual', () => { browseHeld = true }, markerSummary) :
                [markerSummary || (completion && skips.detail && completedSyncSummary('', t)), skips.detail].filter(Boolean).join('\n')
            if (!scope.scheduled) {
                const firstHeld = plan.rows.find(row => held.has(row.id) && !skipped.has(row.id) && rowDetail(row, t))
                const problem = plan.issues[0] ?? (firstHeld && rowDetail(firstHeld, t))
                const detail = problem ? uiDiagnostic(problem, t) : ''
                const deferred = held.size > skipped.size ? deferredNotes(held.size - skipped.size, t) : ''
                const lines = [result || (!detail && completedSyncSummary('', t)), deferred, detail, markerRepair?.reviewSummary(t)].filter(Boolean)
                const kind = partial || plan.issues.length > plan.deferredFiles || (plan.deferredFiles && !plan.scanned) ? 'error' : skips.detail || detail || deferred || browseHeld ? 'warning' : 'success'
                showStatusNotice(lines.join('\n'), t, kind, { resultFor: plugin, audit: skips.audit,
                    skippedRun: skips.skippedRun, skippedRunComplete: completion && !partial && !browseHeld })
            } else if (result && partial) {
                showStatusNotice(result, t, 'error', { resultFor: plugin, audit: skips.audit, skippedRun: skips.skippedRun })
            }
            return partial || (!canApply && plan.deferredFiles && !plan.scanned) ? 'failed' : 'completed'
        }
        const source = plan.newCardSource
        const view = source && plan.complete && !pending ? plugin.app.workspace.getActiveViewOfType?.(MarkdownView) : null
        const previewNewCard = source && view?.file === source && view.getMode() === 'source' ? async () => {
            if (view.file !== source || view.getMode() !== 'source' ||
                plugin.app.vault.getAbstractFileByPath(source.path) !== source) throw stalePlan()
            await previewCurrentCard(plugin, view.editor, source, view.data, undefined, plan.profile)
        } : undefined
        let resultAudit: (() => void) | undefined
        let resultSkips: SkippedRun | undefined
        let completedWithSkips = false
        let needsReview = false
        openBidirectionalPreview(plugin.app, {
            showResult: (message, kind, audit) => { showStatusNotice(message, t, kind, { resultFor: plugin, audit,
                skippedRun: resultSkips, skippedRunComplete: kind !== 'error' && completedWithSkips }) },
            resultNeedsReview: () => needsReview, auditSkippedResult: () => resultAudit, syntax: plugin.settings.Syntax,
            mountPreference: container => addPreviewPreference(container, plugin, 'preview'),
            previewNewCard, profile: plan.profile, scopeLabel: plan.scopeLabel, scanned: plan.scanned, rows: previewRows(plan, skipped),
            issues: pending ? [pending, ...plan.issues] : plan.issues, canApply, foldRecoverable: skipped.size > 0 },
            plan.complete && !pending ? async (choices, onPartial) => {
                try {
                    const skips = skippedSyncResult(plugin, plan, choices, skipped, t, scope.skippedAnkiOnly)
                    resultAudit = skips.audit
                    resultSkips = skips.skippedRun
                    const completion = !plan.issues.length && !plan.rows.some(row => !skipped.has(row.id) &&
                        (row.issues?.length || row.changes.some(change => change.decision === 'conflict' && !choices.has(change.key))))
                    completedWithSkips = completion
                    needsReview = !completion || Boolean(skips.detail)
                    return await applyPlan(plugin, plan, choices, skips.detail, completion, onPartial, 'preview', () => { needsReview = true; completedWithSkips = false }, markerRepair?.confirmedSummary(t))
                } catch (error) {
                    if (error instanceof AnkiProfileError) showAnkiProfileProblem(plugin, error, 'before-write')
                    throw error
                }
            } : undefined, t)
        return 'stopped'
    } catch (error) {
        if (preparing) await logStartupFailure(error instanceof AnkiProfileError ? profileProblemText(error, t) : uiDiagnostic(error, t))
        if (error instanceof AnkiProfileError) {
            showAnkiProfileProblem(plugin, error, undefined, markerRepair?.confirmedSummary(t))
            return 'blocked-profile'
        }
        const reason = uiDiagnostic(error, t)
        showStatusNotice(withMarkerResult(t(`Bidirectional sync stopped. ${reason}`, `Двусторонняя синхронизация остановлена. ${reason}`)), t, 'error')
        return 'failed'
    } finally {
        if (progressTimer !== undefined) window.clearTimeout(progressTimer)
        progress?.hide()
    }
}
