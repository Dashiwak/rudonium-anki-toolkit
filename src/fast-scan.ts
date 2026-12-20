/**
 * Организует повторное сканирование, блокировки и запуск экспорта. Для новой настройки, влияющей
 * на распознавание, проверьте, когда кешированный файл снова попадёт на обработку.
 */
import type { ReviewModal } from './obsidian-navigation'
import { confirmNoteSearch } from './note-existence'
/*!
 * SPDX-License-Identifier: GPL-3.0-only
 * Rudonium Anki Toolkit, modified 2026-11-19. See NOTICE.md for component attribution and licenses.
 */
import { recordSyncChanges, syncHistoryEnabled, historyRetention, exportIssueHistory } from './sync-change-history'
import type { SyncHistoryChange } from './sync-change-history'
import { generatedRuleGuard } from './delimited-rule'
import { afterDeleteMode } from './deletion-policy'
import { registerRecordReview } from './obsidian-navigation'
import { sameEditorText } from './markdown-pipeline'
import { MarkdownView } from 'obsidian'
import type { TFile } from 'obsidian'
import { Md5 } from 'ts-md5'
import type MyPlugin from '../main'
import * as AnkiConnect from './anki'
import { findIdMarkers } from './duplicate-markers'
import { mayHaveSuspendMarker, readSuspendMarkers } from './suspend-marker'
import { applySuspendCards } from './suspend-anki'
import { createDuplicateReviewLoader } from './duplicate-review'
import { openDuplicateReview } from './duplicate-review-ui'
import { uiFor } from './interface-language'
import { hasActiveLegacyPlugin } from './plugin-identity'
import { requireSettledZipImport } from './zip-import-guard'
import { FileManager } from './files-manager'
import { settingToData } from './setting-to-data'
import { openExportPreview, openExportProgress, openExportRunReport, openExportRecovery, singleAuditDeck, auditDeckForFile,
    dismissMissingCardReview, isReportedDuplicateAddError, openExportIssueRepair, showMissingAnkiCardNotice } from './export-review-ui'
import { MarkerRepairRun, type ReportedMarker } from './sync-issue-repair-data'
import type { ExportRepairTarget, IssueNoticeQueue, ReportedCard, ExportPreviewRow, ExportProgress, ExportRunReport, ExportRecoveryRow } from './export-review-ui'
import { exportCardIssueText, exportPlanningIssue, fieldReviewIssue, isExportCardIssue, localizeExportError } from './card-export-diagnostics'
import type { ExportCardIssue } from './card-export-diagnostics'
import { isRecord, matchesExportedFields, readReviewedNoteSnapshots } from './anki-delta'
import type { ExportDeckMove } from './anki-delta'
import { checkCloudFolder, openCloudFolderCheck } from './cloud-folder-check'
import { activeMediaProfile, changedMediaNotes, hasMediaAlias, imageAliases, loadMediaIndex, reconcileMediaNotes } from './media-sync'
import { readImageOptimization } from './image-optimizer'
import { createFullMigrationBackup, ensureScheduledBackup, readBackupSettings } from './vault-backup'
import type { BackupCheck } from './vault-backup'
import { verifyStudyBindings } from './study-guard'
import { AnkiProfileError, expectedAnkiProfile, isAnkiProfileLockEnabled, requireExpectedAnkiProfile } from './anki-profile'
import { showAnkiProfileProblem } from './anki-profile-ui'
import { checkCursorEditors } from './cursor-editor-guard'
import { cursorConfiguration, staleCursorCard } from './cursor-card'
import type { CursorCardTarget } from './cursor-card'
import { compactMediaLinks, confirmMissingCachePaths } from './cache-optimization'
import type { CacheOptimizationPlan } from './cache-optimization'
import { ExportRecovery, pendingRecoveryProfileProblem, readRecoveryMarker, recoveryTag, recoveryMarkerTokens } from './export-recovery'
import type { RecoveryCleanup } from './export-recovery'
import { lookupRecoveryNotes } from './recovery-lookup'
import type { RecoveryLookupResult } from './recovery-lookup'
import { auditRead, readSyncAuditNoteInventory, syncAuditDeckKey } from './sync-audit'
import { DuplicatePreflight } from './duplicate-preflight'
import type { ExportPreviewSelection } from './export-plan'
import { sendExportBatches } from './export-batch'
import { hasPendingAnkiWrite, pendingAnkiWriteMessage, withAnkiDeadline } from './anki-transport'
import type { OneWayHistory } from './oneway-history'
import { ExportOperationJournal, operationJournalPath } from './export-operation-journal'
import { showStatusNotice } from './status-notice'
import { SkippedRunBuilder, type RemoteSkips } from './skipped-run'
import { checkedCount, completedSyncSummary, exportRecordKey, exportIssueKind, onlySkippedExportIssues, setIssuePreference, skipsIssue, skippedNotes, SyncOutcome, type SyncIssueKind } from './sync-outcome'
import { showExportOperationJournal } from './export-operation-journal-ui'
import { oneWayFieldChoice } from './export-plan'
import { forgetConfirmedAnkiDeletions, hasPendingBidirectionalWrite, pendingBidirectionalWriteMessage, previewBidirectionalSync, runBidirectionalSync } from './bidirectional-sync'
import { isSyncAuditReportPath, resolveSyncScope, scanProfileFreeSettings, syncScopeSignature } from './sync-profiles'
import { indexVaultIds } from './vault-id-index'

import { ensureScanState, indexPath, markModified, pendingEditorOwners, openOneWayHistory, prepareInitialSchema, previousPluginMessage,
    sameStat, saveOpenEdits, settingsWithoutAuditMode, states, waitForFastScanIdle, withFastScanReadLock } from './scan-state'
import type { Entry, IdEntry, ScanState } from './scan-state'
export { openOneWayHistory, prepareInitialSchema, saveBidirectionalEditors, savePluginDataInOrder, settingsWithoutAuditMode,
    waitForFastScanIdle, withFastScanReadLock } from './scan-state'
export { isSyncAuditReportPath } from './sync-profiles'

const staleRoutingMessage = 'The deck assignments or sync profile changed during export. Run the export again.'

function isList(value: unknown): value is unknown[] {
    return Array.isArray(value)
}

function isStringList(value: unknown): value is string[] {
    return isList(value) && value.every(item => typeof item === 'string')
}

function isCount(value: unknown): value is number {
    return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

function isExportReport(value: unknown): value is ExportRunReport {
    return isRecord(value) && typeof value.scope === 'string' && typeof value.finishedAt === 'string' &&
        typeof value.outcome === 'string' && ['completed', 'stopped', 'failed', 'blocked-profile'].includes(value.outcome) &&
        [value.total, value.confirmed, value.pending].every(isCount) &&
        [value.recoveredCreations, value.submittedRequests, value.answeredRequests].every(n => n === undefined || isCount(n)) &&
        [value.ankiProfile, value.profileSignature].every(s => s === undefined || typeof s === 'string') &&
        [value.cardImpact, value.messages, value.warnings].every(rows => rows === undefined || isStringList(rows)) &&
        isList(value.files) && value.files.every(file => isRecord(file) && typeof file.path === 'string' &&
            typeof file.retryable === 'boolean' && isStringList(file.errors) &&
            (file.deck === undefined || typeof file.deck === 'string') &&
            (file.cardIssues === undefined || isList(file.cardIssues) && file.cardIssues.every(isExportCardIssue)))
}

function routingSettingsKey(settings: MyPlugin['settings']): string {
    return JSON.stringify([settings.Defaults.Deck, settings.Syntax?.['Target Deck Line'],
        settings.FOLDER_DECKS, settings.FOLDER_DEFAULT_DECKS, settings.MARKDOWN_RULES])
}

interface Candidate {
    file: TFile
    path: string
    stamp: Entry
    revision: number | undefined
}

const commandsRegistered = new WeakSet<MyPlugin>()
// Previous entries can mark a linked note with malformed separators or a padded delimiter as unchanged.
const indexVersion = 16
const idIndexVersion = 5
const filesPerBatch = 512
const idsPerQuery = 500
const checkpointInterval = 8
const sourceBufferBytes = 64 * 1024 * 1024
const cachePreviews = new WeakMap<CacheOptimizationPlan, {
    plugin: MyPlugin; profile?: string; vaultRevision: number; cacheRevision: number; paths: readonly string[]; skipped: number;
}>()

export type OnAnkiOnlySkipped = (ids: ReadonlySet<number>, deck: string, profile: string,
    readIds: ReadonlySet<number>, skipReadType: boolean, ankiOnlyIds?: ReadonlySet<number>) => void
type AnkiOnlyCheck = (scheduled: boolean, onSkipped: OnAnkiOnlySkipped) => Promise<boolean>
const ankiOnlyChecks = new WeakMap<MyPlugin, AnkiOnlyCheck>()

export function registerFastScan(plugin: MyPlugin, openAudit?: (deck?: string, repair?: ExportRepairTarget) => void,
    refreshInitialSchema?: () => Promise<unknown>, checkAnkiOnly?: AnkiOnlyCheck): void {
    if (checkAnkiOnly) ankiOnlyChecks.set(plugin, checkAnkiOnly)
    const state = ensureScanState(plugin)
    if (openAudit) state.openAudit = openAudit
    if (refreshInitialSchema) state.refreshInitialSchema = refreshInitialSchema
    if (commandsRegistered.has(plugin)) return
    commandsRegistered.add(plugin)
    registerRecordReview(plugin)
    plugin.register(() => dismissMissingCardReview(plugin.app))
    const t = uiFor(plugin.settings)
    plugin.addCommand({
        id: 'anki-scan-vault-full',
        name: t('Scan Vault (full)', 'Полностью перепроверить и экспортировать хранилище'),
        callback: () => { void scanVaultFast(plugin, true) },
    })
    plugin.addCommand({
        id: 'anki-scan-current-note',
        name: t('Sync Current File with Anki', 'Синхронизировать текущий файл с Anki'),
        callback: async () => { await scanVaultFast(plugin, false, true) },
    })
    plugin.addCommand({
        id: 'anki-review-duplicate-ids',
        name: t('Review Duplicate Anki IDs', 'Проверить дубликаты ID Anki'),
        callback: () => openDuplicateIdReview(plugin),
    })
    plugin.addCommand({
        id: 'anki-preview-export',
        name: t('Preview Export to Anki', 'Предпросмотр экспорта в Anki'),
        callback: () => { void previewVaultExport(plugin) },
    })
    plugin.addCommand({
        id: 'anki-check-cloud-folder',
        name: t('Check Folder after Cloud Sync', 'Проверить папку после облачной синхронизации'),
        callback: () => {
            const text = uiFor(plugin.settings)
            openCloudFolderCheck(plugin.app, (folder, signal, progress) =>
                withFastScanReadLock(plugin, async (_revision, pathRevision) => {
                    if (!state.loaded) await loadIndex(plugin, state)
                    return checkCloudFolder(plugin.app, folder, {
                        expectedHash: path => {
                            const hash = state.entries.get(path)?.[3]
                            return typeof hash === 'string' && plugin.file_hashes[path] === hash ? hash : undefined
                        },
                        include: path => !isSyncAuditReportPath(path), pathRevision, t: text,
                    }, signal, progress)
                }), undefined, text)
        },
    })
    plugin.addCommand({
        id: 'anki-last-export-report',
        name: t('Show Last Anki Export', 'Показать последний отчёт об экспорте'),
        callback: () => showLastExport(plugin),
    })
    plugin.addCommand({
        id: 'anki-export-operation-journal',
        name: t('Open Anki Export Journal', 'Открыть журнал экспорта Anki'),
        callback: () => openExportJournal(plugin),
    })
    plugin.addCommand({
        id: 'anki-recover-creations',
        name: t('Review Pending Anki Creations', 'Проверить незавершённое создание записей Anki'),
        callback: () => showPendingCreations(plugin),
    })
}

export function openDuplicateIdReview(plugin: MyPlugin, initialId?: number, parent?: ReviewModal): void {
    registerFastScan(plugin)
    const state = states.get(plugin)!
    const { app } = plugin
    openDuplicateReview(app, {
        scopeLabel: uiFor(plugin.settings)('Entire vault', 'Всё хранилище'),
        t: uiFor(plugin.settings),
        initialId, parent,
        load: createDuplicateReviewLoader(app, {
            listFiles: () => app.vault.getMarkdownFiles().filter(file => !isSyncAuditReportPath(file.path)),
            getSyntax: () => plugin.settings.Syntax,
            revision: path => state.pathRevisions.get(path),
        }),
    })
}

function lastReportPath(plugin: MyPlugin): string {
    const index = indexPath(plugin)
    return `${index.slice(0, index.lastIndexOf('/') + 1)}last-export-report.json`
}

function reportRetry(plugin: MyPlugin, paths: ReadonlySet<string>, profileSignature?: string, ankiProfile?: string): void {
    const t = uiFor(plugin.settings)
    if (profileSignature) {
        try {
            if (syncScopeSignature(plugin.settings) !== profileSignature) {
                showStatusNotice(t('Select the sync profile used for this export before retrying its files.',
                    'Для повтора выберите профиль папок, использованный при экспорте.'), t, 'warning')
                return
            }
        } catch (error) {
            showStatusNotice(localizeExportError(String(error), t), t, 'error')
            return
        }
    }
    void scanVaultFast(plugin, false, false, paths, new Map(), undefined, undefined, ankiProfile)
}

export async function showLastExport(plugin: MyPlugin): Promise<void> {
    const t = uiFor(plugin.settings)
    const path = lastReportPath(plugin)
    const { adapter } = plugin.app.vault
    try {
        if (!await adapter.exists(path)) {
            showStatusNotice(t('Export to Anki: no export report has been saved yet.', 'Отчётов об экспорте в Anki пока нет.'), t, 'info')
            return
        }
        const report: unknown = JSON.parse(await adapter.read(path))
        if (!isExportReport(report)) throw new Error('invalid report format')
        openExportRunReport(plugin.app, report, paths => {
            if (report.ankiProfile) reportRetry(plugin, paths, report.profileSignature, report.ankiProfile)
        }, t, states.get(plugin)?.openAudit, plugin.settings.Syntax)
    } catch (error) {
        showStatusNotice(t(`Export to Anki: could not read the last export report. ${String(error)}`,
            `Не удалось открыть последний отчёт об экспорте в Anki. ${localizeExportError(String(error), t)}`), t, 'error')
    }
}

export async function openExportJournal(plugin: MyPlugin, deck?: string): Promise<void> {
    await waitForFastScanIdle(plugin)
    showExportOperationJournal(plugin, {
        deck,
        preview: () => { void previewVaultExport(plugin) },
        recover: () => { void showPendingCreations(plugin) },
    })
}

export async function showPendingCreations(plugin: MyPlugin): Promise<void> {
    const { app } = plugin
    const t = uiFor(plugin.settings)
    try {
        const { rows, cleanup, activeProfile, cleanupError } = await withFastScanReadLock(plugin, async () => {
            const recovery = await exportRecovery(plugin, states.get(plugin)!)
            const records = recovery.records()
            const tokens = new Set(records.flatMap(entry => entry.token ? [entry.token] : []))
            const locations = new Map<string, { path: string; clean?: string }[]>()
            const files = tokens.size ? app.vault.getMarkdownFiles() : []
            for (let offset = 0; offset < files.length; offset += 8) {
                await Promise.all(files.slice(offset, offset + 8).map(async file => {
                    try {
                        const text = await app.vault.read(file)
                        for (const token of recoveryMarkerTokens(text)) {
                            if (!tokens.has(token)) continue
                            const paths = locations.get(token) ?? []
                            const location: { path: string; clean?: string } = { path: file.path }
                            paths.push(location)
                            locations.set(token, paths)
                            try { location.clean = readRecoveryMarker(text)?.clean } catch { /* неоднозначный маркер */ }
                        }
                    } catch {
                        return
                    }
                }))
            }
            let activeProfile: string | undefined
            let lookupError: string | undefined
            try {
                activeProfile = await requireExpectedAnkiProfile(plugin)
            } catch (error) {
                lookupError = error instanceof Error ? error.message : String(error)
            }
            const cleanupError = lookupError
            const cleanup = activeProfile ? [...recovery.cleanupRecords(activeProfile)] : []
            const requested = activeProfile ? records.filter(entry => entry.ankiProfile === activeProfile).flatMap(entry =>
                entry.slots.flatMap((slot, index) => {
                    const tag = slot === 'unknown' ? recoveryTag(entry, index) : undefined
                    return tag ? [{ tag }] : []
                })) : []
            let matches: ReadonlyMap<string, RecoveryLookupResult> | undefined
            if (requested.length && activeProfile) {
                const pinned = activeProfile
                try {
                    matches = await lookupRecoveryNotes(requested, () => requireExpectedAnkiProfile(plugin, pinned))
                } catch (error) {
                    lookupError = error instanceof Error ? error.message : String(error)
                }
            }
            const rows = records.map((entry): ExportRecoveryRow => {
                const sources = entry.token ? locations.get(entry.token) ?? [] : []
                const source = sources.length === 1 ? sources[0] : undefined
                const currentPath = source?.path ?? (sources.length === 0 && !entry.token &&
                    app.vault.getAbstractFileByPath(entry.path) ? entry.path : undefined
                )
                const exactSource = source?.clean !== undefined && Md5.hashStr(source.clean) === entry.sourceHash
                const lines = exactSource ? source?.clean?.split(/\r?\n/) : undefined
                const error = sources.length > 1 ? `The same recovery marker appears in ${sources.map(item => item.path).join(', ')}.` :
                    !currentPath ? 'The current Markdown source could not be identified. Check the previous path and known Anki IDs.' :
                    source && !exactSource ? 'The Markdown source changed. Compare it with the Anki candidate before linking.' : undefined
                const profileError = pendingRecoveryProfileProblem(entry, activeProfile)
                const cardPreviews = entry.tagVersion === 1 ? entry.slots.map((slot, index) => {
                    const tag = recoveryTag(entry, index)
                    const match = tag ? matches?.get(tag) : undefined
                    const line = exactSource ? entry.slotLines?.[index] ?? undefined : undefined
                    const text = line !== undefined ? lines?.[line - 1]?.trim() : undefined
                    const preceding = line !== undefined && line > 1 ? lines?.[line - 2] : undefined
                    const prompt = text && (/^[-*+]\s+(.*?)\s+::\s+/.exec(text)?.[1] ??
                        (/^(?:A|Back):\s+/i.test(text) ? /^\s*(?:Q|Front):\s+(.+)/i.exec(preceding ?? '')?.[1] : undefined) ?? text)
                    return { line, prompt: prompt?.slice(0, 240), candidates: slot === 'unknown' ? match?.candidates : undefined,
                        state: typeof slot === 'number' ? t(`Confirmed Anki ID ${slot}`, `Подтверждён ID Anki ${slot}`) :
                            slot === null ? t('The creation did not complete.', 'Создание записи не завершилось.') :
                                match?.state === 'found' ? t('One candidate found. Recheck and Recover verifies the link.',
                                    'Найдена одна запись. Повторная проверка подтвердит связь.') :
                                    match?.state === 'missing' ? t('No Anki record has this recovery tag yet. The creation stays pending.',
                                        'В Anki пока нет записи с этой меткой восстановления.') :
                                        localizeExportError(match?.detail ?? (profileError || lookupError || t('Anki has not confirmed this creation.',
                                            'Anki не подтвердила создание записи.')), t) }
                }) : undefined
                return { path: entry.formerPath ?? entry.path, currentPath, slots: entry.slots,
                    cursorToken: entry.cursorOffset !== undefined && exactSource && currentPath === entry.path && !entry.formerPath ? entry.token : undefined,
                    ankiProfile: entry.ankiProfile, cardPreviews,
                    error: [error, profileError, !activeProfile || entry.ankiProfile === activeProfile ? lookupError : undefined]
                        .filter(Boolean).join(' ') || undefined }
            })
            return { rows, cleanup, activeProfile, cleanupError }
        })
        openExportRecovery(app, rows, (paths, profile) => {
            const row = rows.find(row => paths.size === 1 && row.currentPath && paths.has(row.currentPath) &&
                row.ankiProfile === profile && row.cursorToken && !row.error)
            if (row?.currentPath && row.cursorToken) {
                void scanVaultFast(plugin, false, false, paths, new Map(), {
                    cursorRecovery: { path: row.currentPath, token: row.cursorToken }, omittedPreviewPaths: paths,
                }, undefined, profile)
                return
            }
            if (plugin.settings.BIDIRECTIONAL_SYNC === true) {
                showStatusNotice(t('Turn off Bidirectional Sync to recheck an unfinished one-way export.',
                    'Отключите двустороннюю синхронизацию, чтобы перепроверить незавершённый односторонний экспорт.'), t, 'warning')
                return
            }
            reportRetry(plugin, paths, undefined, profile)
        }, { cleanup: activeProfile ? () => cleanRecoveryTags(plugin, activeProfile, cleanup) : undefined,
            cleanupCount: cleanup.length, cleanupProfile: activeProfile, cleanupError }, t)
    } catch (error) {
        showStatusNotice(t(`Export to Anki: could not open pending creations. ${String(error)}`,
            `Не удалось открыть список незавершённых записей Anki. ${localizeExportError(String(error), t)}`), t, 'error')
    }
}

async function confirmedCleanupTags(rows: readonly RecoveryCleanup[], checkProfile: () => Promise<string>):
    Promise<Map<number, ReadonlySet<string>>> {
    await checkProfile()
    const notes = [...new Set(rows.map(row => row.noteId))]
    const response = await auditRead('notesInfo', { notes })
    await checkProfile()
    if (!isList(response)) throw new Error('Anki did not return valid notes for recovery tag cleanup.')
    const allowed = new Set(notes)
    const tags = new Map<number, ReadonlySet<string>>()
    for (const row of response) {
        if (!isRecord(row) || typeof row.noteId !== 'number' || !allowed.has(row.noteId) || tags.has(row.noteId) ||
            !isStringList(row.tags)) {
            throw new Error('Anki did not confirm the exact recovery tag owners.')
        }
        tags.set(row.noteId, new Set(row.tags.map(tag => tag.toLowerCase())))
    }
    return tags
}

function cleanRecoveryTags(plugin: MyPlugin, profile: string, reviewed: readonly RecoveryCleanup[]): Promise<number> {
    return withFastScanReadLock(plugin, async () => {
        if (hasPendingBidirectionalWrite(plugin.app)) throw new Error(pendingBidirectionalWriteMessage)
        if (hasPendingAnkiWrite(plugin.app)) throw new Error(pendingAnkiWriteMessage)
        const recovery = await exportRecovery(plugin, states.get(plugin)!)
        const expected = await requireExpectedAnkiProfile(plugin, profile)
        const key = (item: RecoveryCleanup) => item.noteId + ':' + item.tag
        const allowed = new Set(reviewed.map(key))
        const pending = recovery.cleanupRecords(expected).filter(item => allowed.has(key(item)))
        const checkProfile = () => requireExpectedAnkiProfile(plugin, expected)
        let cleaned = 0
        const t = uiFor(plugin.settings)
        const result = () => t(`Tags confirmed absent: ${cleaned}. Unconfirmed: ${pending.length - cleaned}.`,
            `Подтверждено отсутствие тегов: ${cleaned}. Без подтверждения: ${pending.length - cleaned}.`)
        try {
            for (let offset = 0; offset < pending.length; offset += 100) {
                const batch = pending.slice(offset, offset + 100)
                let tags = await confirmedCleanupTags(batch, checkProfile)
                const remove = batch.filter(item => tags.get(item.noteId)?.has(item.tag))
                if (remove.length) {
                    await sendExportBatches(remove.map(item => AnkiConnect.removeTags([item.noteId], item.tag)),
                        actions => AnkiConnect.invoke('multi', { actions }), undefined, async () => {
                            await checkProfile()
                            return undefined
                        }, { scope: plugin.app })
                    tags = await confirmedCleanupTags(batch, checkProfile)
                }
                const confirmed = batch.filter(item => tags.has(item.noteId) && !tags.get(item.noteId)!.has(item.tag))
                cleaned += confirmed.length
                await recovery.confirmCleanup(confirmed, expected)
            }
        } catch (error) {
            const reason = error instanceof Error ? error.message : String(error)
            throw new Error(result() + ' ' + localizeExportError(reason, t))
        }
        if (cleaned < pending.length) throw new Error(result())
        return cleaned
    })
}

async function exportRecovery(plugin: MyPlugin, state: ScanState): Promise<ExportRecovery> {
    if (!state.recovery) {
        const index = indexPath(plugin)
        state.recovery = await ExportRecovery.open(plugin.app.vault.adapter,
            `${index.slice(0, index.lastIndexOf('/') + 1)}pending-new-notes.json`)
    }
    return state.recovery
}

async function loadIndex(plugin: MyPlugin, state: ScanState): Promise<void> {
    const { adapter } = plugin.app.vault
    const path = indexPath(plugin)
    try {
        if (await adapter.exists(path)) {
            const saved: unknown = JSON.parse(await adapter.read(path))
            if (!isRecord(saved)) throw new Error('Invalid scan index.')
            if (typeof saved.version === 'number' && Number.isInteger(saved.version) && saved.version >= 6 && saved.version <= indexVersion) loadMediaIndex(state.mediaIndex, saved.media)
            if (typeof saved.context === 'string' && isList(saved.entries)) {
                if (saved.version === indexVersion) {
                    for (const pair of saved.entries) {
                        if (!isList(pair)) continue
                        const [file, entry] = pair
                        if (
                            typeof file === 'string' &&
                            isList(entry) &&
                            (entry.length === 4 || entry.length === 5 && entry[4] === true) &&
                            entry.slice(0, 3).every(Number.isFinite) &&
                            typeof entry[3] === 'string'
                        ) {
                            state.entries.set(file, entry as Entry)
                        }
                    }
                    const savedIds = saved.idIndexVersion === idIndexVersion && isList(saved.idsByPath)
                        ? saved.idsByPath : []
                    for (const pair of savedIds) {
                        if (!isList(pair)) continue
                        const [file, entry] = pair
                        if (typeof file === 'string' && isList(entry) && entry.length === 4 &&
                            entry.slice(0, 3).every(Number.isFinite) && isList(entry[3]) &&
                            entry[3].every(id => typeof id === 'number' && Number.isSafeInteger(id) && id > 0)) {
                            updateIdOwners(state, file, entry as IdEntry)
                        }
                    }
                    state.context = saved.context
                }
            }
        }
    } catch (error) {
        state.entries.clear()
        clearIdOwners(state)
        console.warn('[Export to Anki] Rebuilding unreadable scan index', error)
    }
    state.loaded = true
}

export async function cachedImageAliases(plugin: MyPlugin, pinnedProfile?: string | null): Promise<ReadonlyMap<string, ReadonlyMap<string, string>>> {
    const state = states.get(plugin)!
    if (!state.loaded) await loadIndex(plugin, state)
    if (!Array.from(state.mediaIndex.values()).some(hasMediaAlias)) return new Map()
    const profile = pinnedProfile === undefined ? await activeMediaProfile() : pinnedProfile
    return profile ? imageAliases(state.mediaIndex, profile) : new Map()
}

function serializeIndex(state: Pick<ScanState, 'context' | 'entries' | 'idsByPath' | 'mediaIndex'>): string {
    return JSON.stringify({
        version: indexVersion,
        idIndexVersion,
        context: state.context,
        entries: Array.from(state.entries),
        idsByPath: Array.from(state.idsByPath),
        media: Array.from(state.mediaIndex.values()),
    })
}

async function flush(plugin: MyPlugin, state: ScanState): Promise<void> {
    if (state.saveData) {
        state.cacheRevision++
        await plugin.saveAllData()
        state.saveData = false
    }
    if (state.saveIndex) {
        state.cacheRevision++
        await plugin.app.vault.adapter.write(indexPath(plugin), serializeIndex(state))
        state.saveIndex = false
    }
}

function* cachedMarkdownPaths(plugin: MyPlugin, state: ScanState): Iterable<string> {
    yield* Object.keys(plugin.file_hashes)
    yield* state.entries.keys()
    yield* state.idsByPath.keys()
    for (const record of state.mediaIndex.values()) {
        const pending = new Set(record.pendingNotes)
        for (const path of record.notes) if (!pending.has(path)) yield path
    }
}

function makeCacheOptimization(plugin: MyPlugin, state: ScanState, paths: readonly string[], skipped: number) {
    const removed = new Set(paths)
    const cachedHashes = plugin.file_hashes
    const hashes = { ...cachedHashes }
    Object.setPrototypeOf(hashes, null)
    const entries = new Map(state.entries)
    const idsByPath = new Map(state.idsByPath)
    const media = compactMediaLinks(state.mediaIndex, removed)
    let hashCount = 0
    for (const path of removed) {
        if (Object.prototype.hasOwnProperty.call(hashes, path)) {
            delete hashes[path]
            hashCount++
        }
        entries.delete(path)
        idsByPath.delete(path)
    }
    const serializedBefore = serializeIndex(state)
    const serializedAfter = serializeIndex({ context: state.context, entries, idsByPath, mediaIndex: media.index })
    const bytes = (index: string, fileHashes: Record<string, string>) => {
        const encoder = new TextEncoder()
        return encoder.encode(index).length + encoder.encode(JSON.stringify(fileHashes)).length
    }
    const plan: CacheOptimizationPlan = {
        paths,
        summary: {
            markdownPaths: removed.size, hashes: hashCount, fileEntries: state.entries.size - entries.size,
            idEntries: state.idsByPath.size - idsByPath.size, mediaLinks: media.links, skipped,
            bytesBefore: bytes(serializedBefore, cachedHashes), bytesAfter: bytes(serializedAfter, hashes),
        },
    }
    return { plan, hashes, entries, mediaIndex: media.index, serializedAfter }
}

function staleCachePreview(plugin: MyPlugin): Error {
    return new Error(uiFor(plugin.settings)('The vault, cache or setup profile changed. Recheck before optimizing.',
        'Хранилище, кеш или профиль настройки изменились. Повторите проверку перед оптимизацией.'))
}

export function previewCacheOptimization(plugin: MyPlugin): Promise<CacheOptimizationPlan> {
    const profile = plugin.settings.ACTIVE_SETUP_PROFILE
    return withFastScanReadLock(plugin, async currentRevision => {
        const state = states.get(plugin)!
        if (!state.loaded) await loadIndex(plugin, state)
        const vaultRevision = currentRevision()
        const { missing, skipped } = await confirmMissingCachePaths(plugin.app.vault, cachedMarkdownPaths(plugin, state))
        if (currentRevision() !== vaultRevision || plugin.settings.ACTIVE_SETUP_PROFILE !== profile) throw staleCachePreview(plugin)
        const plan = makeCacheOptimization(plugin, state, missing, skipped).plan
        cachePreviews.set(plan, { plugin, profile, vaultRevision, cacheRevision: state.cacheRevision, paths: [...missing], skipped })
        return plan
    })
}

export function applyCacheOptimization(plugin: MyPlugin, preview: CacheOptimizationPlan): Promise<CacheOptimizationPlan> {
    return withFastScanReadLock(plugin, async currentRevision => {
        const saved = cachePreviews.get(preview)
        const state = states.get(plugin)!
        if (!saved || saved.plugin !== plugin) throw staleCachePreview(plugin)
        const ensureCurrent = () => {
            if (saved.profile !== plugin.settings.ACTIVE_SETUP_PROFILE || saved.vaultRevision !== currentRevision() ||
                saved.cacheRevision !== state.cacheRevision) throw staleCachePreview(plugin)
        }
        ensureCurrent()
        const { missing } = await confirmMissingCachePaths(plugin.app.vault, saved.paths)
        ensureCurrent()
        if (missing.length !== saved.paths.length) throw staleCachePreview(plugin)
        const next = makeCacheOptimization(plugin, state, missing, saved.skipped)
        if (!missing.length) return next.plan

        const changesIndex = next.plan.summary.fileEntries + next.plan.summary.idEntries + next.plan.summary.mediaLinks > 0
        await persistCacheMaintenance(plugin, state, {
            index: changesIndex ? next.serializedAfter : undefined,
            hashes: next.plan.summary.hashes ? next.hashes : undefined,
        }, ensureCurrent)
        state.entries = next.entries
        state.mediaIndex = next.mediaIndex
        for (const removed of missing) {
            updateIdOwners(state, removed)
            state.modified.delete(removed)
            state.pathRevisions.delete(removed)
            state.editorModified.delete(removed)
        }
        state.cacheRevision++
        cachePreviews.delete(preview)
        return next.plan
    })
}

// A failed adapter write can already have replaced part of its file. Keep the
// live index intact until both writes finish, and restore any attempted writes.
async function persistCacheMaintenance(plugin: MyPlugin, state: ScanState, patch: {
    index?: string; hashes?: MyPlugin['file_hashes']; media?: MyPlugin['added_media']
}, ensureCurrent: () => void): Promise<void> {
    const { adapter } = plugin.app.vault
    const path = indexPath(plugin)
    const previousIndex = patch.index !== undefined && await adapter.exists(path) ? await adapter.read(path) : undefined
    const previousHashes = plugin.file_hashes, previousMedia = plugin.added_media
    let attemptedIndex = false, attemptedData = false
    ensureCurrent()
    try {
        if (patch.index !== undefined) {
            attemptedIndex = true
            await adapter.write(path, patch.index)
            ensureCurrent()
        }
        if (patch.hashes || patch.media) {
            attemptedData = true
            if (patch.hashes) plugin.file_hashes = patch.hashes
            if (patch.media) plugin.added_media = patch.media
            await plugin.saveAllData()
            ensureCurrent()
        }
    } catch (error) {
        let restored = true
        if (attemptedData) {
            if (patch.hashes && plugin.file_hashes === patch.hashes) plugin.file_hashes = previousHashes
            if (patch.media && plugin.added_media === patch.media) plugin.added_media = previousMedia
            try { await plugin.saveAllData() } catch { state.saveData = true; restored = false }
        }
        if (attemptedIndex) {
            try {
                if (previousIndex !== undefined) await adapter.write(path, previousIndex)
                else if (await adapter.exists(path)) await adapter.remove(path)
            } catch { state.saveIndex = true; restored = false }
        }
        state.cacheRevision++
        if (!restored) throw new Error(uiFor(plugin.settings)('Could not save or restore the cache files. Check write access before retrying.',
            'Не удалось сохранить или восстановить файлы кеша. Проверьте права на запись и повторите попытку.'))
        throw error
    }
}

export function clearFastScanCache(plugin: MyPlugin, kind: 'files' | 'media'): Promise<void> {
    const t = uiFor(plugin.settings)
    registerFastScan(plugin)
    const state = states.get(plugin)!
    const profile = plugin.settings.ACTIVE_SETUP_PROFILE
    const ensureCurrent = () => {
        if (plugin.settings.ACTIVE_SETUP_PROFILE !== profile)
            throw new Error(t('The setup profile changed. Reopen settings and retry the cache reset.',
                'Профиль настройки изменился. Откройте настройки заново и повторите очистку кеша.'))
    }
    const previous = state.resetting ?? state.running
    if (state.running && !state.resetting) {
        showStatusNotice(t('Export to Anki: the cache will be cleared after the current scan.',
            'Кеш будет очищен после завершения текущей проверки.'), t, 'info')
    }

    const reset = (async () => {
        await previous
        ensureCurrent()
        if (!state.loaded) await loadIndex(plugin, state)
        if (kind === 'files') {
            const index = serializeIndex({ context: null, entries: new Map(), idsByPath: new Map(), mediaIndex: state.mediaIndex })
            await persistCacheMaintenance(plugin, state, { index, hashes: {} }, ensureCurrent)
            state.entries.clear()
            clearIdOwners(state)
            state.pathRevisions.clear()
            state.cacheEpoch = ++state.revision
            state.modified.clear()
            state.editorModified.clear()
            state.context = null
        } else {
            const index = state.saveIndex ? serializeIndex(state) : undefined
            await persistCacheMaintenance(plugin, state, { media: [], index }, ensureCurrent)
            for (const { path } of state.mediaIndex.values()) markModified(state, path)
        }
        state.saveIndex = false
        state.saveData = false
        state.cacheRevision++
        showStatusNotice(kind === 'files' ? t('File Hash Cache cleared successfully!', 'Кеш проверки файлов очищен.') :
            t('Media Cache cleared successfully!', 'Кеш вложений очищен.'), t, 'success')
    })()
    // The caller receives the failure. The queue only tracks when work finishes.
    const finished = reset.catch(() => {})
    state.resetting = finished
    return reset.finally(() => {
        if (state.resetting === finished) state.resetting = null
    })
}

function clearIdOwners(state: ScanState): void {
    state.idsByPath.clear()
    state.idOwners.clear()
    state.duplicateIds.clear()
}

function updateIdOwners(state: ScanState, path: string, next?: IdEntry): void {
    const previous = state.idsByPath.get(path)
    const before = previous?.[3] ?? []
    const after = next?.[3] ?? []
    if (before.length === after.length && before.every((id, index) => id === after[index])) {
        if (next) state.idsByPath.set(path, next)
        else state.idsByPath.delete(path)
        return
    }
    const counts = new Map<number, number>()
    for (const id of after) counts.set(id, (counts.get(id) ?? 0) + 1)
    const touched = new Set(before)
    for (const id of counts.keys()) touched.add(id)
    for (const id of touched) {
        const owners = state.idOwners.get(id) ?? new Map<string, number>()
        const count = counts.get(id)
        if (count) owners.set(path, count)
        else owners.delete(path)
        if (owners.size) state.idOwners.set(id, owners)
        else state.idOwners.delete(id)
        if (owners.size > 1 || (owners.values().next().value ?? 0) > 1) state.duplicateIds.add(id)
        else state.duplicateIds.delete(id)
    }
    if (next) state.idsByPath.set(path, next)
    else state.idsByPath.delete(path)
}

async function indexNoteIds(plugin: MyPlugin, state: ScanState, files: readonly TFile[],
    candidates: ReadonlySet<string>, rescan: ReadonlySet<string>, pending: Set<string>, expected: ReadonlyMap<string, string>,
    errors: string[], shouldStop?: () => boolean): Promise<{ preloaded: Map<string, string>; duplicates: Map<number, string>;
        conflictingPaths: Map<string, Set<number>>; reads: number; complete: boolean }> {
    const refresh: TFile[] = []
    let knownPaths = 0
    for (const file of files) {
        const path = file.path
        const entry = state.idsByPath.get(path)
        if (entry) knownPaths++
        if (!entry || pending.has(path) || state.modified.has(path) || rescan.has(path) || !sameStat(file, entry)) {
            refresh.push(file)
        }
    }
    if (knownPaths < state.idsByPath.size) {
        const scope = new Set<string>()
        for (const { path } of files) if (state.idsByPath.has(path)) scope.add(path)
        for (const path of state.idsByPath.keys()) {
            if (!scope.has(path)) {
                updateIdOwners(state, path)
                state.saveIndex = true
            }
        }
    }
    const preloaded = new Map<string, string>()
    let buffered = 0
    let reads = 0
    let complete = true
    const bufferLimit = shouldStop ? sourceBufferBytes : sourceBufferBytes / 4
    for (let offset = 0; offset < refresh.length; offset += 8) {
        if (shouldStop?.()) break
        const group = refresh.slice(offset, offset + 8)
        reads += group.length
        await Promise.all(group.map(async file => {
            const candidate = snapshot(file, state)
            const { path, stamp } = candidate
            try {
                const text = await plugin.app.vault.read(file)
                if (!stillCurrent(candidate, state)) throw new Error('file changed during ID check')
                const editorText = expected.get(path)
                if (editorText !== undefined && !sameEditorText(text, editorText)) {
                    pending.add(path)
                    errors.push(path + ': editor changes have not reached the file yet. Run the scan again after saving.')
                }
                updateIdOwners(state, path, [stamp[0], stamp[1], stamp[2], findIdMarkers(text, plugin.settings.Syntax).map(marker => marker.id)])
                state.saveIndex = true
                const cost = 2 * text.length + 128
                if (candidates.has(path) && buffered + cost <= bufferLimit) {
                    preloaded.set(path, text)
                    buffered += cost
                }
            } catch (error) {
                complete = false
                pending.add(path)
                errors.push(`${path}: ${String(error)}`)
            }
        }))
    }
    const duplicates = new Map<number, string>()
    const conflictingPaths = new Map<string, Set<number>>()
    for (const id of state.duplicateIds) {
        const owners = state.idOwners.get(id)!
        const distinct = Array.from(owners.keys()).sort()
        const locations = distinct.length === 1 ? `${distinct[0]} (${owners.get(distinct[0])} occurrences)` : distinct.join(' and ')
        duplicates.set(id, `Duplicate Anki note ID ${id} in ${locations}. Keep the ID in one source.`)
        for (const path of distinct) {
            const ids = conflictingPaths.get(path) ?? new Set<number>()
            ids.add(id)
            conflictingPaths.set(path, ids)
        }
    }
    return { preloaded, duplicates, conflictingPaths, reads, complete }
}

async function duplicateNoticeLocations(plugin: MyPlugin, state: ScanState | undefined, id: number) {
    const index = await indexVaultIds(plugin, plugin.app.vault.getMarkdownFiles(), plugin.settings.Syntax,
        path => Math.max(state?.cacheEpoch ?? 0, state?.pathRevisions.get(path) ?? 0), {})
    return index.duplicates.get(id) ?? []
}

async function indexProfileNoteIds(plugin: MyPlugin, state: ScanState, files: readonly TFile[],
    selected: ReadonlySet<string>, contentPaths: ReadonlySet<string>, force: boolean, shouldStop?: () => boolean,
    recordSelectedIds = false, card?: CursorCardTarget) {
    const preloaded = new Map<string, string>()
    let buffered = 0
    const revision = state.scopeRevision
    const result = await indexVaultIds(plugin, files, plugin.settings.Syntax,
        path => Math.max(state.cacheEpoch, state.pathRevisions.get(path) ?? 0), {
            force, shouldStop, needsContent: path => contentPaths.has(path),
            onFile: (file, path, markers, content) => {
                if (recordSelectedIds && selected.has(path)) {
                    const indexed = state.idsByPath.get(path)
                    if (!indexed || !sameStat(file, indexed) || state.modified.has(path)) {
                        const { mtime, ctime, size } = file.stat
                        updateIdOwners(state, path, [mtime, ctime, size, markers.map(marker => marker.id)])
                        state.saveIndex = true
                    }
                }
                if (content === undefined || !contentPaths.has(path)) return
                const bytes = 2 * content.length + 128
                if (buffered + bytes > sourceBufferBytes) return
                preloaded.set(path, content)
                buffered += bytes
            },
        })
    const duplicates = new Map<number, string>()
    const conflictingPaths = new Map<string, Set<number>>()
    for (const [id, locations] of result.duplicates) {
        if (card && id !== card.id) continue
        const affected = new Set(locations.filter(location => selected.has(location.path)).map(location => location.path))
        if (!affected.size) continue
        const description = locations.map(item => `${item.path} · line ${item.line}`).join(' and ')
        duplicates.set(id, `Duplicate Anki note ID ${id} in ${description}. Keep the ID in one source.`)
        for (const path of affected) {
            const ids = conflictingPaths.get(path) ?? new Set<number>()
            ids.add(id)
            conflictingPaths.set(path, ids)
        }
    }
    const errors = result.errors.map(item => `${item.path}: ${item.message}`)
    if (state.scopeRevision !== revision) errors.push('The vault changed while checking Anki IDs. Run the scan again.')
    return {
        preloaded, duplicates, conflictingPaths, reads: result.reads, revision, errors,
        complete: result.complete && state.scopeRevision === revision,
    }
}

function snapshot(file: TFile, state: ScanState): Candidate {
    const { mtime, ctime, size } = file.stat
    return {
        file,
        path: file.path,
        stamp: [mtime, ctime, size, null],
        revision: state.modified.get(file.path),
    }
}

function stillCurrent(candidate: Candidate, state: ScanState): boolean {
    const { file, path, stamp, revision } = candidate
    return file.path === path && revision === state.modified.get(path) && sameStat(file, stamp)
}

function remember(candidate: Candidate, hash: string, state: ScanState): void {
    if (!stillCurrent(candidate, state)) return
    candidate.stamp[3] = hash
    state.entries.set(candidate.path, candidate.stamp)
    state.modified.delete(candidate.path)
    state.editorModified.delete(candidate.path)
    state.saveIndex = true
}

function setHash(plugin: MyPlugin, state: ScanState, path: string, hash: string | undefined): void {
    const old = Object.prototype.hasOwnProperty.call(plugin.file_hashes, path)
        ? plugin.file_hashes[path]
        : undefined
    if (hash === old) return
    if (hash === undefined) {
        delete plugin.file_hashes[path]
    } else {
        Object.defineProperty(plugin.file_hashes, path, {
            value: hash, writable: true, enumerable: true, configurable: true,
        })
    }
    state.saveData = true
}

async function findExistingIds(ids: ReadonlySet<number>, onQuery?: () => void): Promise<number[]> {
    const requested = Array.from(ids)
    const found: number[] = []
    for (let offset = 0; offset < requested.length; offset += idsPerQuery) {
        const batch = requested.slice(offset, offset + idsPerQuery)
        const read = (action: string, params: Record<string, unknown>) => {
            onQuery?.()
            return withAnkiDeadline(() => AnkiConnect.invoke(action, params), 'Anki ID search')
        }
        const result = await read('findNotes', { query: `nid:${batch.join(',')}` })
        const confirmed = await confirmNoteSearch(batch, result,
            notes => read('notesInfo', { notes }), id => read('findNotes', { query: 'nid:' + id }))
        found.push(...confirmed)
    }
    return found
}

export interface AuditedExportPreview {
    deck: string
    ankiProfile: string
    paths: ReadonlySet<string>
    ids: ReadonlySet<number>
    scopeSignature: string
}

async function checkAuditPreviewScope(plugin: MyPlugin, scope: AuditedExportPreview, signal?: AbortSignal): Promise<void> {
    if (scope.scopeSignature !== syncScopeSignature(plugin.settings)) {
        throw new Error('The sync profile changed. Start the audit again.')
    }
    await requireExpectedAnkiProfile(plugin, scope.ankiProfile, signal)
    const current = await readSyncAuditNoteInventory(scope.deck, signal)
    await requireExpectedAnkiProfile(plugin, scope.ankiProfile, signal)
    if (!current || Array.from(scope.ids).some(id => !current.has(id))) {
        throw new Error('The audited deck changed. Start the audit again.')
    }
}

export async function previewVaultExport(plugin: MyPlugin, auditScope?: AuditedExportPreview,
    requestedPaths?: ReadonlySet<string>, card?: CursorCardTarget): Promise<void> {
    const t = uiFor(plugin.settings)
    if (card) {
        if (cursorConfiguration(plugin) !== card.configuration) throw staleCursorCard()
        requestedPaths = new Set([card.path])
    }
    if (plugin.settings.BIDIRECTIONAL_SYNC === true && !(card && card.id === undefined)) {
        if (auditScope) showStatusNotice(t('Use the bidirectional preview to resolve these differences.',
            'Откройте двусторонний предпросмотр для разрешения этих расхождений.'), t, 'info')
        else if (card) await runBidirectionalSync(plugin, { paths: requestedPaths, card })
        else return previewBidirectionalSync(plugin, requestedPaths ? { paths: requestedPaths } : undefined)
        return
    }
    if (hasPendingBidirectionalWrite(plugin.app)) {
        showStatusNotice(t(pendingBidirectionalWriteMessage, 'Дождитесь завершения предыдущей операции двусторонней синхронизации.'), t, 'info')
        return
    }
    const previewInputs = () => [scanProfileFreeSettings(settingsWithoutAuditMode(plugin.settings)),
        plugin.fields_dict, syncScopeSignature(plugin.settings)] as const
    const getConfiguration = () => JSON.stringify(previewInputs())
    try {
        if (!await prepareInitialSchema(plugin)) return
        const result = await withFastScanReadLock(plugin, async currentRevision => {
            const state = states.get(plugin)!
            if (!state.loaded) await loadIndex(plugin, state)
            const revision = currentRevision()
            if (card) {
                if (cursorConfiguration(plugin) !== card.configuration) throw staleCursorCard()
                checkCursorEditors(plugin, card)
            }
            const { app } = plugin
            const { files: allSelectedFiles, allFiles, paths: allSelectedPaths, label: scopeLabel, profileId } = resolveSyncScope(plugin)
            if (auditScope) await checkAuditPreviewScope(plugin, auditScope)
            const scope = allSelectedFiles.filter(file => (!auditScope || auditScope.paths.has(file.path)) &&
                (!requestedPaths || requestedPaths.has(file.path)))
            const paths = auditScope || requestedPaths ? new Set(scope.map(file => file.path)) : allSelectedPaths
            if (requestedPaths && !scope.length) throw new Error(`The selected files are outside ${scopeLabel} or no longer exist.`)
            const ankiProfile = await requireExpectedAnkiProfile(plugin, card?.profile ?? auditScope?.ankiProfile)
            await verifyStudyBindings(plugin, ankiProfile)
            const history = await openOneWayHistory(plugin, ankiProfile)
            const expected = new Map<string, string>()
            const errors: string[] = []
            const pending = new Set<string>()
            for (const { view } of app.workspace.getLeavesOfType('markdown')) {
                if (!(view instanceof MarkdownView) || view.getMode() !== 'source' || !view.file || !paths.has(view.file.path)) continue
                const path = view.file.path
                const text = view.getViewData()
                if (!sameEditorText(text, view.data) && !pending.has(path)) {
                    pending.add(path)
                    errors.push(`${path}: save the current edits before previewing this file.`)
                }
                expected.set(path, text)
            }
            const local: ScanState = { ...state, idsByPath: new Map(), idOwners: new Map(), duplicateIds: new Set() }
            const inputs = structuredClone(previewInputs())
            const configuration = JSON.stringify(inputs)
            const [settings, fields] = inputs
            const profileOwnership = profileId || card
                ? await indexProfileNoteIds(plugin, state, allFiles, paths, paths, false, undefined, false, card)
                : undefined
            if (profileOwnership && !profileOwnership.complete) {
                throw new Error(profileOwnership.errors[0] ?? 'Could not verify duplicate Anki IDs.')
            }
            const ownership = profileOwnership ?? await indexNoteIds(plugin, local, allSelectedFiles, paths, paths, new Set(), new Map(), errors)
            const data = await settingToData(app, settings, fields, [])
            const rows = new Map<string, ExportPreviewRow>()
            const sourceHashes = new Map<string, string>()
            const decksByPath = new Map<string, string>()
            const emptyRow = (path: string): ExportPreviewRow => ({ path, added: 0, updated: 0, moved: 0, deleted: 0 })
            const checkFields = generatedRuleGuard(settings, fields, modelName => auditRead('modelFieldNames', { modelName }), t)
            const duplicatePreflight = new DuplicatePreflight()
            for (let offset = 0; offset < scope.length; offset += filesPerBatch) {
                const batch = scope.slice(offset, offset + filesPerBatch).filter(file => !pending.has(file.path))
                const manager = new FileManager(app, data, batch, {}, [...plugin.added_media])
                manager.cursorCard = card
                manager.deletedArchiveLabel = t('Deleted from Anki', 'Удалено из Anki')
                manager.afterDeleteMode = afterDeleteMode(settings)
                manager.trashDeletedPages = settings.TRASH_DELETED_PAGES === true
                manager.duplicatePreflight = duplicatePreflight
                manager.ankiProfile = ankiProfile
                manager.diagnosticSyntax = settings.Syntax
                manager.oneWayHistory = history
                manager.audioToAnki = settings.AUDIO_TO_ANKI !== false
                manager.mediaIndex = state.mediaIndex
                manager.imageOptimization = readImageOptimization(settings.IMAGE_OPTIMIZATION)
                manager.getRecovery = () => exportRecovery(plugin, state)
                manager.stopAfterPacket = () => currentRevision() !== revision
                await manager.initialiseFiles(findExistingIds, expected, {
                    textByPath: ownership.preloaded, fullExport: paths, duplicates: ownership.duplicates,
                    conflictingPaths: ownership.conflictingPaths,
                })
                const badFields = await checkFields(manager.ownFiles)
                if (badFields.size) {
                    for (const [path, error] of badFields) errors.push(path + ': ' + error)
                    manager.ownFiles = manager.ownFiles.filter(file => !badFields.has(file.path))
                    manager.files = manager.files.filter(file => !badFields.has(file.path))
                }
                for (const note of manager.ownFiles) decksByPath.set(note.path, note.target_deck)
                for (const full of await manager.describeExportPlan()) {
                    const auditOperations = auditScope && full.operations?.filter(operation =>
                        (operation.kind === 'field' || operation.kind === 'tags') && operation.id !== undefined &&
                        auditScope.ids.has(operation.id) && operation.deck !== undefined &&
                        syncAuditDeckKey(operation.deck) === syncAuditDeckKey(auditScope.deck))
                    const auditConflict = auditScope && syncAuditDeckKey(decksByPath.get(full.path) ?? '') === syncAuditDeckKey(auditScope.deck)
                        ? full.fieldConflicts?.filter(field => auditScope.ids.has(field.id)) : undefined
                    const requiresMedia = auditScope && full.operations?.some(operation => operation.kind === 'media')
                    if (auditScope && !auditOperations?.length && !auditConflict?.length) continue
                    const row: ExportPreviewRow = auditScope ? { ...emptyRow(full.path), deck: auditScope.deck,
                        updated: requiresMedia ? 0 : new Set(auditOperations?.map(operation => operation.id)).size,
                        operations: requiresMedia ? [] : auditOperations || [],
                        fieldConflicts: requiresMedia ? [] : auditConflict,
                        errors: requiresMedia ? [t('Review this file and its attachments in the general export preview.',
                            'Проверьте этот файл и его вложения в общем предпросмотре экспорта.')] : undefined,
                    } : full
                    rows.set(row.path, row)
                    const hash = manager.sourceHashes.get(row.path)
                    if (hash !== undefined) sourceHashes.set(row.path, hash)
                }
                for (const [path, cardIssues] of manager.cardIssues) {
                    rows.set(path, { ...(rows.get(path) ?? emptyRow(path)), cardIssues })
                }
                errors.push(...manager.scanErrors, ...manager.retryMessages, ...manager.blockedUpdates.values())
            }
            if (currentRevision() !== revision || configuration !== getConfiguration()) {
                throw new Error('The vault or settings changed during the preview. Run the preview again.')
            }
            await requireExpectedAnkiProfile(plugin, ankiProfile)
            if (currentRevision() !== revision || configuration !== getConfiguration()) {
                throw new Error('The vault or settings changed during the preview. Run the preview again.')
            }
            for (const error of new Set(errors)) {
                const boundary = error.indexOf(': ')
                const prefix = boundary < 0 ? '' : error.slice(0, boundary)
                const path = paths.has(prefix) ? prefix : 'Export'
                const row = rows.get(path) ?? emptyRow(path)
                rows.set(path, { ...row, errors: [...(row.errors ?? []), error] })
            }
            const previewRows = Array.from(rows.values())
            for (const row of previewRows) if (row.errors?.length || row.cardIssues?.length) row.deck = decksByPath.get(row.path)
            return { rows: previewRows, paths, sourceHashes,
                revision, currentRevision, configuration, scopeLabel,
                namedScope: !!profileId, ankiProfile }
        })
        const confirmedDeckMoves = new Map(result.rows.filter(row => row.deckMoves?.length)
            .map(row => [row.path, row.deckMoves!] as const))
        const scopeDescription = card ? t(`${card.path} · One card`, `${card.path} · Одна карточка`) :
            auditScope?.deck ?? (requestedPaths ? t(`${result.paths.size} selected files`, `Выбранных файлов: ${result.paths.size}`) :
                result.namedScope ? result.scopeLabel : t(result.scopeLabel, 'Всё хранилище'))
        openExportPreview(plugin.app, result.rows, selected => {
            try {
                if (result.currentRevision() === result.revision && result.configuration === getConfiguration()) {
                    const confirmedFields = selected.conflicts
                    const selectedPaths = new Set<string>()
                    const omittedPaths = new Set<string>(card ? [card.path] : [])
                    const confirmedDeletions = new Map<string, ReadonlySet<number>>()
                    for (const row of result.rows) {
                        if (!result.paths.has(row.path)) continue
                        const keys = selected.paths.get(row.path)
                        if (!keys?.size && !row.fieldConflicts?.some(field => confirmedFields.has(oneWayFieldChoice(field)))) continue
                        selectedPaths.add(row.path)
                        if (row.operations?.some(operation => !keys?.has(operation.key))) omittedPaths.add(row.path)
                        const ids = row.operations?.flatMap(operation => operation.kind === 'delete' &&
                            operation.id !== undefined && keys?.has(operation.key) ? [operation.id] : []) ?? []
                        if (ids.length) confirmedDeletions.set(row.path, new Set(ids))
                    }
                    if (!selectedPaths.size) return
                    void scanVaultFast(plugin, false, false, selectedPaths, confirmedDeletions,
                        { expectedPreviewHashes: result.sourceHashes, previewSelection: selected, omittedPreviewPaths: omittedPaths,
                            auditedPreview: auditScope, cursorCard: card },
                        confirmedDeckMoves, result.ankiProfile, confirmedFields)
                    return
                }
            } catch {
                // Failed revalidation also requires a fresh preview.
            }
            showStatusNotice(t('Files or settings changed. Run the export preview again.',
                'Файлы или настройки изменились. Запустите предпросмотр экспорта заново.'), t, 'warning')
        }, t(`${scopeDescription} · Anki profile: ${result.ankiProfile}`,
            `${scopeDescription} · профиль Anki: ${result.ankiProfile}`), t,
            states.get(plugin)?.openAudit, plugin.settings.Syntax, result.ankiProfile)
    } catch (error) {
        if (error instanceof AnkiProfileError) showAnkiProfileProblem(plugin, error)
        else showStatusNotice(t(`Export preview stopped. ${String(error)}`,
            `Предпросмотр экспорта остановлен. ${localizeExportError(String(error), t)}`), t, 'error')
    }
}

function reportedMarkers(cards: readonly ReportedCard[]): ReportedMarker[] {
    return cards.flatMap(({path, issue}) => exportIssueKind(issue) === 'marker' && issue.id !== undefined
        ? [{path, id: issue.id, line: issue.line}] : [])
}

interface ExportControl {
    markerRepair?: MarkerRepairRun
    skippedAnkiOnly?: RemoteSkips & { skipReadType: boolean }
    reviewedTypes?: Set<SyncIssueKind>
    reviewedIssues?: Set<string>
    reviewedCards?: Set<string>
    confirmedChanges?: { notes: SyncOutcome; markdown: boolean; media: { Anki: Set<string>; Obsidian: Set<string> } }
    signal?: AbortSignal
    onProgress?: (progress: ExportProgress) => void
    onStopped?: (progress: ExportProgress) => void
    scopeSignature?: string
    onProfileBlocked?: (error: AnkiProfileError) => void
    expectedPreviewHashes?: ReadonlyMap<string, string>
    previewSelection?: ExportPreviewSelection
    omittedPreviewPaths?: ReadonlySet<string>
    auditedPreview?: AuditedExportPreview
    cursorCard?: CursorCardTarget
    cursorRecovery?: { path: string; token: string }
}

export type ExportScanOutcome = ExportRunReport['outcome'] | 'busy'

export async function scanVaultFast(plugin: MyPlugin, scan: boolean | 'scheduled' = false, currentOnly = false,
    onlyPaths?: ReadonlySet<string>, confirmedDeletions?: ReadonlyMap<string, ReadonlySet<number>>,
    control?: ExportControl, confirmedDeckMoves?: ReadonlyMap<string, readonly ExportDeckMove[]>,
    previewProfile?: string, confirmedFields?: ReadonlySet<string>): Promise<ExportScanOutcome> {
    const t = uiFor(plugin.settings)
    const force = scan === true
    // Capture the command target before waiting for locks, profile checks or the state index.
    const current = currentOnly ? plugin.app.workspace.getActiveFile() : null
    const currentPath = current?.path
    if (currentOnly && (!current || !/\.md$/i.test(current.path))) {
        showStatusNotice(t('Open a Markdown file to sync it with Anki.', 'Откройте Markdown-файл для синхронизации с Anki.'), t, 'info')
        return 'failed'
    }
    if (hasActiveLegacyPlugin(plugin.app)) {
        showStatusNotice(previousPluginMessage(plugin.app, t), t, 'warning')
        return 'stopped'
    }
    try { await requireSettledZipImport(plugin) }
    catch (error) { showStatusNotice(String(error), t, 'warning'); return 'stopped' }
    const blockedBeforeWrite = (error: AnkiProfileError) => {
        if (control?.onProfileBlocked) control.onProfileBlocked(error)
        else showAnkiProfileProblem(plugin, error, 'before-write')
        return 'blocked-profile' as const
    }
    if (previewProfile !== undefined && isAnkiProfileLockEnabled(plugin) && previewProfile !== expectedAnkiProfile(plugin)) {
        return blockedBeforeWrite(new AnkiProfileError('changed', previewProfile, expectedAnkiProfile(plugin)))
    }
    const cursor = control?.cursorCard
    const cursorRecovery = control?.cursorRecovery
    if (cursorRecovery && (!previewProfile || onlyPaths?.size !== 1 || !onlyPaths.has(cursorRecovery.path))) return 'stopped'
    if (cursor && (cursorConfiguration(plugin) !== cursor.configuration || !control?.previewSelection ||
        onlyPaths?.size !== 1 || !onlyPaths.has(cursor.path) || previewProfile !== cursor.profile)) {
        showStatusNotice(staleCursorCard().message, t, 'warning')
        return 'stopped'
    }
    // A note absent from this vault can only be identified by a current deck
    // inventory. Run it only when requested and for a whole-vault command.
    let skippedAnkiOnly = control?.skippedAnkiOnly
    const checkRemote = ankiOnlyChecks.get(plugin)
    if (checkRemote && !currentOnly && !onlyPaths && !control && !skipsIssue(plugin.settings, 'ankiOnly')) {
        try {
            if (!await checkRemote(scan === 'scheduled', (ids, deck, profile, readIds, skipReadType, ankiOnlyIds) => {
                skippedAnkiOnly = { ids, deck, profile, readIds, skipReadType, ankiOnlyIds }
            })) return 'stopped'
        } catch (error) {
            if (error instanceof AnkiProfileError) return blockedBeforeWrite(error)
            showStatusNotice(localizeExportError(String(error), t), t, 'error')
            return 'failed'
        }
    }
    if (plugin.settings.BIDIRECTIONAL_SYNC === true && !(cursor && cursor.id === undefined) && !cursorRecovery) {
        // A retry belongs to its one-way export and profile. Switching modes must not turn it into an import.
        if (control || previewProfile !== undefined) {
            showStatusNotice(t('This action belongs to a one-way export. Switch to one-way mode and retry, or start a new bidirectional sync.',
                'Это действие относится к одностороннему экспорту. Переключитесь на односторонний режим и повторите или запустите новую двустороннюю синхронизацию.'), t, 'warning')
            return 'stopped'
        }
        return runBidirectionalSync(plugin, { currentFile: current && currentPath ? { file: current, path: currentPath } : undefined,
            paths: onlyPaths, force, skippedAnkiOnly, scheduled: scan === 'scheduled' })
    }
    previewProfile ??= skippedAnkiOnly?.profile
    try {
        if (!await prepareInitialSchema(plugin)) return 'failed'
    } catch (error) {
        if (error instanceof AnkiProfileError) return blockedBeforeWrite(error)
        throw error
    }
    if (hasPendingBidirectionalWrite(plugin.app)) {
        showStatusNotice(t(pendingBidirectionalWriteMessage, 'Дождитесь завершения предыдущей операции двусторонней синхронизации.'), t, 'info')
        return 'busy'
    }
    if (hasPendingAnkiWrite(plugin.app)) {
        showStatusNotice(t(pendingAnkiWriteMessage, 'AnkiConnect ещё обрабатывает предыдущую запись. Проверьте Anki и повторите после завершения операции.'), t, 'info')
        return 'busy'
    }
    registerFastScan(plugin)
    const state = states.get(plugin)!
    if (state.running || state.resetting) {
        showStatusNotice(t('Export to Anki: a scan or cache reset is already running.', 'Уже идёт экспорт в Anki или сброс кеша.'), t, 'info')
        return 'busy'
    }
    dismissMissingCardReview(plugin.app)
    let finishScan!: () => void
    state.running = new Promise<void>(resolve => { finishScan = resolve })

    const expectedPreviewHashes = control?.expectedPreviewHashes
    const applyingPreview = expectedPreviewHashes !== undefined
    const counts = { files: 0, reads: 0, exportFiles: 0, idLookups: 0,
        cachedIds: 0, cachedIdRequests: 0, deferred: 0 }
    const errors: string[] = []
    const cardIssuesByPath = new Map<string, readonly ExportCardIssue[]>()
    const decksByPath = new Map<string, string>()
    const detectedDuplicates = new Set<number>()
    const reviewedIssues = control?.reviewedIssues ?? new Set<string>()
    const reviewedTypes = control?.reviewedTypes ?? new Set<SyncIssueKind>()
    if (skippedAnkiOnly?.skipReadType) reviewedTypes.add('ankiRead')
    const reviewedCards = control?.reviewedCards ?? new Set<string>()
    let markerRepair = control?.markerRepair
    const recordMarker = (path: string, id: number) => (markerRepair ??= new MarkerRepairRun()).recordRemoval(path, id)
    const noticeQueue: IssueNoticeQueue = {}
    let cancellationMessage: string | undefined
    let restartFromCurrentSources = false
    let reviewStopped = false
    const confirmedMediaLinks = new Map<string, ReadonlySet<string>>()
    const cardImpactResults: string[] = []
    const idDateWarnings = new Set<string>()
    const attemptedPaths = new Set<string>()
    const confirmedPaths = new Set<string>()
    let deferredSources = new Set<string>()
    let scope: string = t('Entire vault', 'Всё хранилище')
    let profileSignature: string | undefined
    let reportRun = false
    let failed = false
    let blockedProfile: AnkiProfileError | undefined
    const profileLockEnabled = isAnkiProfileLockEnabled(plugin)
    const intendedProfile = previewProfile ?? expectedAnkiProfile(plugin)
    let ankiProfile: string | undefined
    let history: OneWayHistory | undefined
    const logMode = plugin.settings.BIDIRECTIONAL_SYNC === true ? 'two-way' : 'one-way'
    const verifiedAudio = new Map<string, Set<string>>()
    const changeLog: SyncHistoryChange[] = []
    let loggedChanges = false
    const appendChange = (row: Omit<SyncHistoryChange, 'mode' | 'profile'>) => {
        changeLog.push({ ...row, mode: logMode, profile: ankiProfile ?? intendedProfile })
        const limit = historyRetention(plugin)
        if (changeLog.length > limit * 2) changeLog.splice(0, changeLog.length - limit)
    }
    const flushChanges = async () => {
        if (changeLog.length) await recordSyncChanges(plugin, changeLog.splice(0))
    }
    let operationJournal: ExportOperationJournal | undefined
    let submittedRequests = 0
    let answeredRequests = 0
    // A repair may restart the scan after an earlier batch was already confirmed.
    const confirmedChanges = control?.confirmedChanges ?? {
        notes: new SyncOutcome(), markdown: false, media: { Anki: new Set<string>(), Obsidian: new Set<string>() },
    }
    const changeSummary = () => {
        const lines = [confirmedChanges.notes.message(t)]
        if (confirmedChanges.markdown && !lines[0]) lines.push(t('Markdown updated in Obsidian.', 'Обновлён Markdown в Obsidian.'))
        if (markerRepair?.removed) lines.push(markerRepair.confirmedSummary(t))
        for (const destination of ['Anki', 'Obsidian'] as const) {
            const count = confirmedChanges.media[destination].size
            if (count) lines.push(t(`Attachments updated in ${destination}: ${count}.`, `Обновлено вложений в ${destination}: ${count}.`))
        }
        return lines.filter(Boolean).join('\n')
    }
    let recoveredCreations = 0
    let outcome: ExportRunReport['outcome'] = 'completed'
    let stopRequested = false
    let timer: number | undefined
    let progressView: ReturnType<typeof openExportProgress> | undefined
    let progress: ExportProgress = { total: 0, confirmed: 0, pending: 0, stage: t('Checking changed files', 'Проверяем изменённые файлы') }
    let deletionBackup: Promise<string> | undefined
    let backup: Promise<BackupCheck> | undefined
    const beforeMutation = readBackupSettings(plugin.settings.VAULT_BACKUP).enabled
        ? () => backup ? backup.then(result => ({ ...result, created: false })) : (backup = ensureScheduledBackup(plugin, ankiProfile))
        : undefined
    const shouldStop = () => stopRequested || control?.signal?.aborted === true
    let completedMessage = ''
    let showIssues = false
    const showProgress = (stage: string) => {
        const confirmed = confirmedPaths.size
        progress = { stage, total: attemptedPaths.size, confirmed, pending: attemptedPaths.size - confirmed }
        control?.onProgress?.(progress)
        progressView?.update(progress)
    }
    const accept = (candidate: Candidate, hash: string, hasSuspension: boolean) => {
        if (hasSuspension) candidate.stamp[4] = true
        remember(candidate, hash, state)
        if (state.entries.get(candidate.path) === candidate.stamp) confirmedPaths.add(candidate.path)
    }
    const checkpoint = async () => {
        if (history) await history.flush()
        await operationJournal?.confirmFiles(confirmedPaths)
        if (reconcileMediaNotes(state.mediaIndex, confirmedMediaLinks, ankiProfile)) state.saveIndex = true
        confirmedMediaLinks.clear()
        if (state.saveData || state.saveIndex) await flush(plugin, state)
    }
    try {
        if (!state.loaded) await loadIndex(plugin, state)
        if (control?.auditedPreview) await checkAuditPreviewScope(plugin, control.auditedPreview, control.signal)

        const vault = plugin.app.vault
        const selection = resolveSyncScope(plugin)
        const { allFiles, files: scopeFiles, label, profileId, signature } = selection
        if (control?.scopeSignature !== undefined && control.scopeSignature !== signature) {
            throw new Error('The sync profile changed. Start the audit again.')
        }
        profileSignature = signature
        if (current && (current.path !== currentPath || !allFiles.includes(current))) {
            showStatusNotice(t('The selected Markdown file was moved or removed. Run the command again.',
                'Выбранный Markdown-файл перемещён или удалён. Повторите команду.'), t, 'warning')
            return 'stopped'
        }
        if (current && !selection.contains(current.path)) {
            const reason = selection.excludes(current.path) ? 'is excluded by' : 'is outside'
            showStatusNotice(t(`Export to Anki: the current note ${reason} "${label}".`,
                `Текущая заметка не входит в область экспорта «${label}».`), t, 'warning')
            return 'failed'
        }
        const files = current ? [current] : onlyPaths ? scopeFiles.filter(file => onlyPaths.has(file.path)) : scopeFiles
        const folderLabel = profileId ? label : t('Entire vault', 'Всё хранилище')
        scope = cursor ? t(`One card · ${cursor.path}`, `Одна карточка · ${cursor.path}`) :
            current ? profileId ? `${label} · ${current.path}` : current.path :
            onlyPaths ? t(`${files.length} selected files · ${folderLabel}`, `Выбрано файлов: ${files.length} · ${folderLabel}`) : folderLabel
        if (onlyPaths?.size && !files.length) {
            showStatusNotice(t(`Export to Anki: the selected files are outside "${label}" or no longer exist.`,
                `Выбранные файлы вне области «${label}» или были удалены.`), t, 'warning')
            return 'failed'
        }
        if (!profileLockEnabled && files.length) {
            if (shouldStop()) return 'stopped'
            ankiProfile = await requireExpectedAnkiProfile(plugin, previewProfile, control?.signal)
        }
        counts.files = files.length
        const { pending, expected } = await saveOpenEdits(plugin, state,
            path => current ? path === current.path : selection.contains(path) && (!onlyPaths || onlyPaths.has(path)),
            errors, !currentOnly && !force && !applyingPreview && !cursorRecovery, applyingPreview || !!cursorRecovery)
        deferredSources = pending
        counts.deferred += pending.size
        for (const path of pending) attemptedPaths.add(path)

        const activeFile = plugin.app.workspace.getActiveFile?.()
        if (activeFile && !force && !currentOnly && !onlyPaths && selection.contains(activeFile.path) &&
            !isSyncAuditReportPath(activeFile.path) && !pending.has(activeFile.path) && !state.modified.has(activeFile.path)) {
            const path = activeFile.path
            const entry = state.entries.get(path)
            if (entry && sameStat(activeFile, entry)) {
                counts.reads++
                const saved = await vault.read(activeFile)
                if (activeFile.path !== path || !sameStat(activeFile, entry) || Md5.hashStr(saved) !== entry[3]) {
                    markModified(state, path)
                    if (activeFile.path !== path) markModified(state, activeFile.path)
                }
            }
        }

        const { ['Add Date to Anki IDs']: addDateToIds, ...exportDefaults } = plugin.settings.Defaults
        const { VAULT_BACKUP: backupSettings, REQUIRE_ANKI_PROFILE: lockSetting, EXPECTED_ANKI_PROFILE: savedProfile,
            BIDIRECTIONAL_FIELDS: additionalBidirectionalFields,
            ...scanSettings } = scanProfileFreeSettings(settingsWithoutAuditMode(plugin.settings))
        const exportSettings = { ...scanSettings, Defaults: addDateToIds ? { ...exportDefaults, ['Add Date to Anki IDs']: true } : exportDefaults }
        const settings: MyPlugin['settings'] = structuredClone(exportSettings)
        const fields = structuredClone(plugin.fields_dict)
        const context = !profileLockEnabled && !files.length && state.context !== null ? state.context
            : JSON.stringify(['authored-fields-v2', vault.getName(), settings, fields, ankiProfile ?? intendedProfile])
        const routingKey = routingSettingsKey(plugin.settings)
        const initialMarkdownRules = plugin.settings.MARKDOWN_RULES
        const initialFolderDecks = plugin.settings.FOLDER_DECKS
        const initialForcedDefaults = plugin.settings.FOLDER_DEFAULT_DECKS
        const initialDeckDirective = plugin.settings.Syntax?.['Target Deck Line']
        const initialSuspendDirective = plugin.settings.Syntax?.['Suspend Line']
        const initialSuspendAliases = plugin.settings.Syntax?.['Suspend Line Aliases']
        const initialActiveFolderProfile = plugin.settings.ACTIVE_SYNC_FOLDER_PROFILE
        let staleRouting = false
        const routingChanged = () => staleRouting ||= (cursor !== undefined && cursorConfiguration(plugin) !== cursor.configuration) || plugin.settings.Defaults.Deck !== exportDefaults.Deck ||
            plugin.settings.MARKDOWN_RULES !== initialMarkdownRules || plugin.settings.FOLDER_DECKS !== initialFolderDecks || plugin.settings.FOLDER_DEFAULT_DECKS !== initialForcedDefaults ||
            plugin.settings.Syntax?.['Target Deck Line'] !== initialDeckDirective ||
            plugin.settings.Syntax?.['Suspend Line'] !== initialSuspendDirective ||
            plugin.settings.Syntax?.['Suspend Line Aliases'] !== initialSuspendAliases ||
            plugin.settings.ACTIVE_SYNC_FOLDER_PROFILE !== initialActiveFolderProfile
        const requireCurrentRouting = () => {
            if (routingChanged() || routingSettingsKey(plugin.settings) !== routingKey || syncScopeSignature(plugin.settings) !== signature) {
                staleRouting = true
                throw new Error(staleRoutingMessage)
            }
        }
        const reprocess = state.context !== context
        const candidates: Candidate[] = []
        const fullExport = new Set<string>()
        const verifyOnly = new Set<string>()
        const suspendOnly = new Set<string>()
        const warmSources: Array<{ path: string; file: TFile; ids: IdEntry }> = []
        const warmIds = new Set<number>()
        const queueVerification = (file: TFile) => {
            const candidate = snapshot(file, state)
            verifyOnly.add(candidate.path)
            fullExport.add(candidate.path)
            attemptedPaths.add(candidate.path)
            candidates.push(candidate)
        }
        const mediaChanges = currentOnly || onlyPaths ? undefined :
            changedMediaNotes(plugin.app, state.mediaIndex, state.pathRevisions, state.mediaRevisions,
                plugin.settings.IMAGE_OPTIMIZATION?.enabled === true && plugin.settings.IMAGE_OPTIMIZATION.checkChanges === true)
        for (const file of files) {
            const path = file.path
            if (isSyncAuditReportPath(path)) {
                counts.files--
                continue
            }
            if (pending.has(path)) continue
            const entry = reprocess ? undefined : state.entries.get(path)
            if (
                !force && !currentOnly && !onlyPaths && !applyingPreview && !mediaChanges?.has(path) && entry && !state.modified.has(path) && sameStat(file, entry) &&
                plugin.file_hashes[path] === entry[3]
            ) {
                if (entry[4] === true) {
                    suspendOnly.add(path)
                    fullExport.add(path)
                    candidates.push(snapshot(file, state))
                    attemptedPaths.add(path)
                }
                const ids = state.idsByPath.get(path)
                if (!ids || !sameStat(file, ids)) {
                    if (suspendOnly.has(path)) suspendOnly.delete(path)
                    else queueVerification(file)
                }
                else if (ids[3].length) {
                    warmSources.push({ path, file, ids })
                    for (const id of ids[3]) warmIds.add(id)
                }
                continue
            }

            if (force || currentOnly || onlyPaths || mediaChanges?.has(path) || !entry || !sameStat(file, entry)) fullExport.add(path)
            candidates.push(snapshot(file, state))
            attemptedPaths.add(path)
        }
        const selectedRevision = state.scopeRevision
        if (warmIds.size && !shouldStop()) {
            ankiProfile ??= await requireExpectedAnkiProfile(plugin, previewProfile, control?.signal)
            history = await openOneWayHistory(plugin, ankiProfile)
            const ids = [...warmIds]
            const reread = new Set<number>()
            counts.cachedIds = ids.length
            // A linked note may have been edited in Anki while the Markdown bytes stayed unchanged.
            // Compare the confirmed field hashes in batches before trusting the file cache.
            for (let offset = 0; offset < ids.length && !shouldStop(); offset += 500) {
                const batch = ids.slice(offset, offset + 500)
                await requireExpectedAnkiProfile(plugin, ankiProfile, control?.signal)
                const notes = await readReviewedNoteSnapshots(batch)
                counts.cachedIdRequests++
                for (const id of batch) {
                    const note = notes.get(id)
                    if (!note || !matchesExportedFields(note, history.get(id, note.modelName))) reread.add(id)
                }
            }
            if (shouldStop()) return 'stopped'
            await requireExpectedAnkiProfile(plugin, ankiProfile, control?.signal)
            requireCurrentRouting()
            for (const { path, file, ids: entry } of warmSources) {
                if (file.path === path && !state.modified.has(path) && state.idsByPath.get(path) === entry &&
                    sameStat(file, entry) && entry[3].some(id => reread.has(id))) {
                    fullExport.add(path)
                    suspendOnly.delete(path)
                    if (!attemptedPaths.has(path)) candidates.push(snapshot(file, state))
                    attemptedPaths.add(path)
                }
            }
        }
        if (selectedRevision !== state.scopeRevision) {
            for (const file of files) {
                if (attemptedPaths.has(file.path) || !state.modified.has(file.path) || isSyncAuditReportPath(file.path)) continue
                candidates.push(snapshot(file, state))
                fullExport.add(file.path)
                attemptedPaths.add(file.path)
            }
        }
        if (shouldStop()) return 'stopped'
        if (candidates.length) {
            ankiProfile ??= await requireExpectedAnkiProfile(plugin, previewProfile, control?.signal)
            await verifyStudyBindings(plugin, ankiProfile, control?.signal)
            history ??= await openOneWayHistory(plugin, ankiProfile)
            operationJournal = new ExportOperationJournal(vault.adapter, operationJournalPath(plugin), ankiProfile)
            requireCurrentRouting()
        }
        if (reprocess) {
            state.entries.clear()
            clearIdOwners(state)
            plugin.file_hashes = {}
            Object.setPrototypeOf(plugin.file_hashes, null)
            state.saveData = true
            state.context = context
            state.saveIndex = true
        } else for (const { path } of candidates) {
            if (verifyOnly.has(path) || suspendOnly.has(path)) continue
            const entry = state.entries.get(path)
            if (state.entries.delete(path)) state.saveIndex = true
            if (currentOnly || !entry || entry[3] !== plugin.file_hashes[path]) setHash(plugin, state, path, undefined)
        }

        if (!currentOnly && !onlyPaths && (state.entries.size > counts.files - candidates.length || state.modified.size > candidates.length)) {
            const live = new Set(allFiles.map(file => file.path))
            for (const path of state.entries.keys()) {
                if (live.has(path)) continue
                state.entries.delete(path)
                state.saveIndex = true
                setHash(plugin, state, path, undefined)
            }
            for (const path of state.modified.keys()) {
                if (!live.has(path)) {
                    state.modified.delete(path)
                    state.editorModified.delete(path)
                }
            }
        }

        const paths = new Set(candidates.map(candidate => candidate.path))
        const selectedPaths = current || onlyPaths ? new Set(files.map(file => file.path)) : selection.paths
        const reportedConflicts = new Map<string, Set<number>>()
        const inspectOwnership = async (sources: readonly TFile[], contentPaths: ReadonlySet<string>, fresh: boolean) => {
            const checked = await indexProfileNoteIds(plugin, state, sources, selectedPaths, contentPaths, fresh, shouldStop, true, cursor)
            counts.reads += checked.reads
            errors.push(...checked.errors)
            for (const id of checked.duplicates.keys()) detectedDuplicates.add(id)
            for (const [path, ids] of checked.conflictingPaths) {
                attemptedPaths.add(path)
                const previous = reportedConflicts.get(path) ?? new Set<number>()
                for (const id of ids) if (!previous.has(id)) {
                    errors.push(`${path}: ${checked.duplicates.get(id)}`)
                    previous.add(id)
                }
                reportedConflicts.set(path, previous)
            }
            return checked
        }
        const verifyWholeVault = !!profileId || !!cursor
        const profileOwnership = verifyWholeVault ? await inspectOwnership(allFiles, paths, force) : undefined
        if (profileOwnership && !profileOwnership.complete && !shouldStop()) {
            throw new Error('Could not verify Anki ID ownership across the vault. Resolve the listed file errors and run the scan again.')
        }

        if (candidates.length === 0) {
            reportRun = attemptedPaths.size > 0 || errors.length > 0
            if (state.saveData || state.saveIndex) await flush(plugin, state)
            if (errors.length || skippedAnkiOnly?.ids.size) showIssues = true
            else if (!shouldStop()) {
                const outside = activeFile && !selection.contains(activeFile.path)
                if (outside) showStatusNotice(t(`The active note is outside the export scope “${label}”.`,
                    `Активная заметка вне области экспорта «${label}».`), t, 'warning')
                else completedMessage = completedSyncSummary(changeSummary(), t)
            }
            if (syncHistoryEnabled(plugin) && !reportRun && !shouldStop()) appendChange({
                action: 'check', direction: 'none', path: currentPath ?? scope,
                detail: [checkedCount(counts.files, 'file', t), completedSyncSummary(changeSummary(), t)].join(' '),
            })
            return shouldStop() ? 'stopped' : errors.length || reportRun ? 'failed' : 'completed'
        }
        reportRun = true
        if (typeof document !== 'undefined' && (!control || applyingPreview)) {
            timer = window.setTimeout(() => {
                progressView = openExportProgress(plugin.app, progress, () => { stopRequested = true; dismissMissingCardReview(plugin.app) }, t)
            }, 400)
        }
        showProgress(t('Checking duplicate Anki IDs', 'Проверяем дубликаты ID Anki'))

        const inspectWholeVaultOwnership = async (sources: readonly TFile[], contentPaths: ReadonlySet<string>,
            rescan: ReadonlySet<string>) => {
            const revision = state.scopeRevision
            const checked = await indexNoteIds(plugin, state, sources, contentPaths, rescan, pending, expected, errors, shouldStop)
            counts.reads += checked.reads
            return { ...checked, revision, complete: checked.complete && state.scopeRevision === revision }
        }
        let ownership = profileOwnership ?? await inspectWholeVaultOwnership(scopeFiles, paths,
            current ? new Set([current.path]) : force || onlyPaths ? paths : new Set())
        const includeEditorOwners = () => {
            for (const editor of pendingEditorOwners(plugin, pending)) {
                const owners = state.idOwners.get(editor.id)
                if (!owners || ![...owners.keys()].some(path => path !== editor.path)) continue
                const paths = [...new Set([editor.path, ...owners.keys()])].sort()
                ownership.duplicates.set(editor.id, `Duplicate Anki note ID ${editor.id} in ${paths.join(' and ')}. Keep the ID in one source.`)
                for (const path of paths) {
                    const ids = ownership.conflictingPaths.get(path) ?? new Set<number>()
                    ids.add(editor.id)
                    ownership.conflictingPaths.set(path, ids)
                }
            }
        }
        includeEditorOwners()
        if (!ownership.complete && !shouldStop()) throw new Error('Could not verify Anki ID ownership across the vault. Resolve the listed file errors and run the scan again.')
        let ownershipRevision = ownership.revision
        const ownershipChanged = () => state.scopeRevision !== ownershipRevision
        if (shouldStop()) {
            await checkpoint()
            return 'stopped'
        }
        for (const { path } of candidates) {
            for (const id of ownership.conflictingPaths.get(path) ?? []) detectedDuplicates.add(id)
        }

        settings.Defaults['Add Date to Anki IDs'] = addDateToIds ?? false
        const data = await settingToData(plugin.app, settings, fields, [])
        const checkFields = generatedRuleGuard(settings, fields, modelName =>
            auditRead('modelFieldNames', { modelName }, control?.signal), t)
        const duplicatePreflight = new DuplicatePreflight()
        for (let offset = 0; offset < candidates.length; offset += filesPerBatch) {
            if (shouldStop()) break
            if (routingChanged()) {
                errors.push(staleRoutingMessage)
                break
            }
            if (offset && offset % (filesPerBatch * checkpointInterval) === 0) await checkpoint()
            if (shouldStop()) break
            const range = `${offset + 1}–${Math.min(offset + filesPerBatch, candidates.length)}`
            showProgress(t(`Exporting files ${range} of ${candidates.length}`, `Экспортируем файлы ${range} из ${candidates.length}`))
            if (shouldStop()) break
            const group = candidates.slice(offset, offset + filesPerBatch)
            const batch = group.filter(candidate => !pending.has(candidate.path))
            if (!batch.length) {
                for (const { path } of group) ownership.preloaded.delete(path)
                continue
            }
            if (ownershipChanged()) {
                const live = resolveSyncScope(plugin)
                if (live.signature !== signature) throw new Error('The sync profile changed. Run the export again.')
                const batchPaths = new Set(batch.map(candidate => candidate.path))
                const checked = verifyWholeVault ? await inspectOwnership(live.allFiles, batchPaths, false)
                    : await inspectWholeVaultOwnership(live.files, batchPaths, new Set())
                if (shouldStop()) break
                if (!checked.complete) throw new Error('Anki IDs could not be verified after files changed. Run the export again.')
                ownership = checked
                includeEditorOwners()
                ownershipRevision = checked.revision
                for (const path of batchPaths) {
                    for (const id of checked.conflictingPaths.get(path) ?? []) detectedDuplicates.add(id)
                }
            }
            const byPath = new Map(batch.map(candidate => [candidate.path, candidate]))
            const manager = new FileManager(
                plugin.app, data, batch.map(candidate => candidate.file),
                plugin.file_hashes, plugin.added_media,
            )
            manager.audioToAnki = settings.AUDIO_TO_ANKI !== false
            manager.mediaIndex = state.mediaIndex
            manager.onAudioVerified = (notes, filename) => {
                for (const note of notes) {
                    const files = verifiedAudio.get(note) ?? new Set<string>()
                    files.add(filename)
                    verifiedAudio.set(note, files)
                }
            }
            manager.onMediaChanged = (destination, path) => confirmedChanges.media[destination].add(path)
            manager.onConfirmedNote = (action, id) => confirmedChanges.notes.record(action, id, action === 'cleanup' || action === 'link' ? 'Obsidian' : 'Anki')
            manager.duplicatePreflight = duplicatePreflight
            manager.imageOptimization = readImageOptimization(settings.IMAGE_OPTIMIZATION)
            manager.getRecovery = () => exportRecovery(plugin, state)
            manager.confirmedDeletions = confirmedDeletions
            manager.confirmedDeckMoves = confirmedDeckMoves
            manager.confirmedFields = confirmedFields
            manager.cursorCard = cursor
            manager.cursorRecovery = cursorRecovery
            manager.suspendOnly = suspendOnly
            manager.applySuspension = (expectedCards, targets, guard, verified, unconfirmed) => applySuspendCards(plugin, ankiProfile!, expectedCards, targets, async () => {
                if (!ownership.complete) throw new Error('Cannot verify the current Markdown owners of the Anki IDs. Save the pending files and retry.')
                await guard()
            }, manager.onWriteRequest, verified, unconfirmed)
            manager.previewSelection = control?.previewSelection
            manager.oneWayHistory = history
            if (syncHistoryEnabled(plugin)) manager.onSyncChange = row => {
                loggedChanges = true
                appendChange(row)
            }
            manager.operationJournal = operationJournal
            manager.deletedArchiveLabel = t('Deleted from Anki', 'Удалено из Anki')
            manager.afterDeleteMode = afterDeleteMode(settings)
            manager.trashDeletedPages = settings.TRASH_DELETED_PAGES === true
            manager.forgetConfirmedDeletions = ids => forgetConfirmedAnkiDeletions(plugin, ankiProfile!, ids)
            manager.beforeDeletion = async () => { await (deletionBackup ??= createFullMigrationBackup(plugin)) }
            manager.deletionOwnership = async owners => {
                const files = plugin.app.vault.getMarkdownFiles().filter(file => !isSyncAuditReportPath(file.path))
                const index = await indexVaultIds(plugin, files, settings.Syntax,
                    path => Math.max(state.cacheEpoch, state.pathRevisions.get(path) ?? 0))
                if (!index.complete || Array.from(owners).some(([path, ids]) =>
                    ids.some(id => index.duplicates.has(id) || index.first.get(id)?.path !== path))) {
                    throw new Error('Could not confirm unique ownership of the deletion IDs across the vault.')
                }
                manager.deletionGuard?.()
            }
            manager.deletionGuard = () => {
                if (!ownership.complete || ownershipChanged() || routingChanged() || shouldStop() ||
                    manager.afterDeleteMode !== afterDeleteMode(plugin.settings) ||
                    manager.trashDeletedPages !== (plugin.settings.TRASH_DELETED_PAGES === true) ||
                    plugin.app.workspace.getLeavesOfType('markdown').some(({ view }) => view instanceof MarkdownView &&
                        view.getMode() === 'source' && !sameEditorText(view.getViewData(), view.data))) {
                    throw new Error('Save open notes and preview the deletion again.')
                }
            }
            manager.beforeMutation = beforeMutation
            manager.ankiProfile = ankiProfile
            manager.diagnosticSyntax = settings.Syntax
            manager.planningIssuePolicy = message => {
                const issue = exportPlanningIssue(message)
                if (!issue) return
                return { id: issue.id, code: issue.code,
                    stop: typeof document === 'undefined' && !applyingPreview && !skipsIssue(plugin.settings, issue.kind) }
            }
            manager.checkIssuesBeforeMedia = !applyingPreview &&
                (!skipsIssue(plugin.settings, 'ankiRead') ||
                    !skipsIssue(plugin.settings, 'format'))
            manager.checkAnkiProfile = async confirmCommitted => {
                const profile = await requireExpectedAnkiProfile(plugin, ankiProfile, confirmCommitted ? undefined : control?.signal)
                if (!confirmCommitted) {
                    requireCurrentRouting()
                    if (cursor) checkCursorEditors(plugin, cursor)
                }
                return profile
            }
            manager.recoveryRevision = () => state.scopeRevision
            manager.recoveryIdMarkers = text => findIdMarkers(text, settings.Syntax)
            manager.onWriteRequest = answered => {
                if (answered) answeredRequests++
                else submittedRequests++
            }
            let initialisationFailed = false
            const lookupsBefore = counts.idLookups
            manager.stopAfterPacket = shouldStop
            try {
                await manager.initialiseFiles(contents => findExistingIds(contents, () => { counts.idLookups++ }),
                    expected, { textByPath: ownership.preloaded, fullExport, duplicates: ownership.duplicates,
                    conflictingPaths: ownership.conflictingPaths, expectedPreviewHashes })
            } catch (error) {
                errors.push(String(error))
                initialisationFailed = true
            } finally {
                counts.reads += manager.readCount
                for (const { path } of group) ownership.preloaded.delete(path)
            }
            errors.push(...manager.scanErrors)
            if (manager.staleSuspensionSources.size) {
                // A cloud client can replace a file without advancing its timestamp. Defer that
                // source and rebuild ownership before planning the unaffected files in this group.
                for (const path of manager.staleSuspensionSources) {
                    pending.add(path)
                    counts.deferred++
                    markModified(state, path)
                    state.entries.delete(path)
                    updateIdOwners(state, path)
                    setHash(plugin, state, path, undefined)
                }
                state.saveIndex = true
                offset -= filesPerBatch
                continue
            }
            for (const warning of manager.idDateWarnings) {
                if (idDateWarnings.size < 200) idDateWarnings.add(`${warning.path}:${warning.line} · ${t(warning.message, warning.russianMessage)}`)
            }
            if (!initialisationFailed && (batch.some(({ path }) => verifyOnly.has(path)) ||
                manager.checkedHashes.size && counts.idLookups !== lookupsBefore)) {
                await requireExpectedAnkiProfile(plugin, ankiProfile, control?.signal)
            }
            for (const [path, issues] of manager.cardIssues) cardIssuesByPath.set(path, issues)

            // The parser, duplicate check and linked-note planner discover issues at different stages.
            // Ask before the first write that depends on each stage, using the same decisions for this run.
            if (typeof document !== 'undefined') manager.reviewBeforeWrite = async () => {
                if (shouldStop()) return false
                const cards: ReportedCard[] = []
                for (const [path, issues] of manager.cardIssues) for (const issue of issues) {
                    cards.push({path, issue, deck: decksByPath.get(path)})
                }
                const checkMarkerScope = () => {
                    if (shouldStop()) throw new DOMException('Aborted', 'AbortError')
                    requireCurrentRouting()
                }
                const applyMarkers = async (signal?: AbortSignal, onlyPath?: string) => {
                    markerRepair ??= new MarkerRepairRun()
                    if (onlyPath === undefined) markerRepair.allBatches = true
                    const targets = reportedMarkers(cards).filter(target => (onlyPath === undefined || target.path === onlyPath) &&
                        !control?.omittedPreviewPaths?.has(target.path) &&
                        (!cursor || target.id === cursor.id && target.path === cursor.path))
                    await markerRepair.apply(plugin, targets, ankiProfile ?? intendedProfile, checkMarkerScope, signal, new Set(ownership.duplicates.keys()))
                }
                if (markerRepair?.allBatches) {
                    const before = markerRepair.removed
                    await applyMarkers(control?.signal)
                    if (before !== markerRepair.removed) {
                        restartFromCurrentSources = reviewStopped = stopRequested = true
                        return false
                    }
                }
                const questions: ReportedCard[] = []
                for (const card of cards) {
                    const { path, issue } = card
                    const kind = exportIssueKind(issue)
                    if (!kind || skipsIssue(plugin.settings, kind)) continue
                    if (kind === 'marker' && issue.id !== undefined && markerRepair?.has({path, id: issue.id, line: issue.line}) ||
                        reviewedTypes.has(kind) || reviewedCards.has(exportRecordKey(card)) ||
                        (kind === 'ankiRead' && issue.id !== undefined && skippedAnkiOnly?.readIds.has(issue.id))) reviewedIssues.add(path + ': ' + issue.message)
                    else questions.push(card)
                }
                if (!questions.length) return true
                if (timer !== undefined) window.clearTimeout(timer)
                progressView?.close()
                progressView = undefined
                const abort = () => dismissMissingCardReview(plugin.app)
                control?.signal?.addEventListener('abort', abort, { once: true })
                try {
                    const proceed = scan !== 'scheduled' && await showMissingAnkiCardNotice(plugin.app, questions, t,
                        undefined, plugin.settings.Syntax, { summary: false, queue: noticeQueue,
                            onCancelByClose: message => { cancellationMessage = message },
                            pausedAudit: async (card, signal) => {
                                const profile = ankiProfile ?? await requireExpectedAnkiProfile(plugin, intendedProfile, signal)
                                const kind = exportIssueKind(card.issue)
                                // Only this read-only audit may use the scan's existing lock while the
                                // writer waits for the user's decision. Drain any read before resuming.
                                let open = true
                                let reading: Promise<unknown> | undefined
                                const read: typeof withFastScanReadLock = async (owner, inspect) => {
                                    signal.throwIfAborted()
                                    if (owner !== plugin || !open || shouldStop() || reading) throw new Error(
                                        t('The audit is no longer available for this sync.', 'Аудит этого запуска сейчас недоступен.'))
                                    const task = inspect(() => state.revision,
                                        path => Math.max(state.cacheEpoch, state.pathRevisions.get(path) ?? 0), () => state.metadataRevision)
                                    reading = task
                                    try { return await task } finally { reading = undefined }
                                }
                                try {
                                    return await plugin.openPausedSyncAudit(card.issue.deck ?? card.deck, signal,
                                        { profile, scopeSignature: signature, read, issue: kind && { kind, id: card.issue.id,
                                            path: card.path, line: card.issue.source?.line ?? card.issue.line, detail: exportCardIssueText(card.issue, t) } })
                                } finally { open = false; await reading?.catch(() => undefined) }
                            },
                            duplicateLocations: id => duplicateNoticeLocations(plugin, state, id), skipType: kind => { reviewedTypes.add(kind) },
                            repairMarkers: applyMarkers,
                            repair: (card, signal, primary) => openExportIssueRepair(plugin, card, ankiProfile ?? intendedProfile, signal,
                                async action => { requireCurrentRouting(); await action() }, primary, recordMarker),
                            onFixed: () => { restartFromCurrentSources = true },
                            onSkip: (card, scope) => {
                                if (scope !== 'type') reviewedCards.add(exportRecordKey(card))
                                reviewedIssues.add(card.path + ': ' + card.issue.message)
                            },
                            persist: kind => setIssuePreference(plugin.settings, kind, true, () => plugin.saveAllData()) })
                    if (!proceed || shouldStop()) {
                        reviewStopped = true
                        stopRequested = true
                        return false
                    }
                    await requireExpectedAnkiProfile(plugin, ankiProfile, control?.signal)
                    requireCurrentRouting()
                    if (ownershipChanged()) {
                        // An open note may auto-save while the user is deciding. Rebuild the
                        // plan and retain this run's skip choices before resuming the writer.
                        restartFromCurrentSources = true
                        reviewStopped = true
                        stopRequested = true
                        return false
                    }
                    return true
                } finally { control?.signal?.removeEventListener('abort', abort) }
            }
            if (!initialisationFailed && await manager.reviewBeforeWrite?.() === false) break
            for (const [path, hash] of manager.checkedHashes) {
                const candidate = byPath.get(path)
                if (!candidate || !stillCurrent(candidate, state) || control?.omittedPreviewPaths?.has(path)) continue
                if (verifyOnly.has(path)) {
                    confirmedPaths.add(path)
                    continue
                }
                setHash(plugin, state, path, hash)
                accept(candidate, hash, manager.suspensionHints.has(path))
                const media = manager.mediaByNote.get(path)
                if (media) confirmedMediaLinks.set(path, media)
            }
            if (initialisationFailed) { failed = true; break }

            errors.push(...manager.retryMessages)
            const badFields = await checkFields(manager.ownFiles)
            const ready = manager.ownFiles.flatMap((note, index) => {
                const schemaError = badFields.get(note.path)
                if (schemaError) {
                    errors.push(note.path + ': ' + schemaError)
                    setHash(plugin, state, note.path, undefined)
                    return []
                }
                const candidate = byPath.get(note.path)
                if (!candidate || !stillCurrent(candidate, state)) {
                    counts.deferred++
                    return []
                }
                decksByPath.set(note.path, note.target_deck)
                if (verifyOnly.has(candidate.path)) {
                    if (!manager.retryPaths.has(candidate.path)) confirmedPaths.add(candidate.path)
                    return []
                }
                return [{ note, file: manager.files[index], candidate }]
            })
            if (ready.length === 0) continue
            if (typeof vault.process !== 'function') {
                errors.push('Update desktop Obsidian to use the Vault.process API.')
                failed = true
                break
            }
            manager.ownFiles = ready.map(item => item.note)
            manager.files = ready.map(item => item.file)
            const editorChanged = new Set<string>()
            manager.onMarkdownWriteVerified = (path, pendingMarker, written) => {
                if (!pendingMarker) confirmedChanges.markdown = true
                const candidate = byPath.get(path)
                if (!candidate) return
                for (const { view } of plugin.app.workspace.getLeavesOfType('markdown')) {
                    if (view instanceof MarkdownView && view.file?.path === path && view.getMode() === 'source' &&
                        !sameEditorText(view.getViewData(), view.data) && !sameEditorText(view.getViewData(), written)) {
                        editorChanged.add(path)
                        return
                    }
                }
                if (pendingMarker) Object.assign(candidate, snapshot(candidate.file, state))
                if (state.lastScopePath === path && state.precedingScopeRevision <= ownershipRevision) {
                    ownershipRevision = state.scopeRevision
                }
            }
            manager.isStillCurrent = path => {
                const candidate = byPath.get(path)
                return !ownershipChanged() && !routingChanged() && !!candidate && !editorChanged.has(path) && stillCurrent(candidate, state)
            }
            manager.stopAfterPacket = () => shouldStop() || ownershipChanged() || routingChanged()

            for (const { candidate } of ready) if (!suspendOnly.has(candidate.path)) setHash(plugin, state, candidate.path, undefined)
            const priorReads = manager.readCount
            try {
                const revision = state.revision
                const submitted = await manager.requests_1()
                if (manager.planningStopped || reviewStopped) {
                    errors.push(...manager.retryMessages)
                    failed = manager.planningStopped
                    break
                }
                if (history && !manager.profileBlocked && manager.oneWayReceipts.length) {
                    await requireExpectedAnkiProfile(plugin, ankiProfile)
                    history.apply(manager.oneWayReceipts)
                    operationJournal?.confirmReceipts(manager.verifiedWriteReceipts)
                    if (operationJournal && manager.verifiedCreationLinks.length) {
                        const present = new Set(manager.verifiedWriteReceipts.map(receipt => receipt.id))
                        await operationJournal.confirmCreationLinks(manager.verifiedCreationLinks.filter(link => present.has(link.noteId)))
                    }
                }
                counts.exportFiles += submitted.size
                if (!manager.profileBlocked) for (const impact of manager.cardImpactResults) {
                    const ids = (values: readonly number[]) => values.join(', ') || t('none', 'нет')
                    cardImpactResults.push(t(
                        `Anki ID ${impact.noteId} · kept: ${ids(impact.kept)} · new: ${ids(impact.added)} · no longer present: ${ids(impact.missing)}`,
                        `ID записи ${impact.noteId} · сохранены: ${ids(impact.kept)} · новые: ${ids(impact.added)} · больше нет: ${ids(impact.missing)}`))
                }
                for (const path of manager.mediaConfirmed) {
                    state.mediaRevisions.set(path, Math.min(revision, state.pathRevisions.get(path) ?? 0))
                    state.saveIndex = true
                }
            } catch (error) {
                errors.push(String(error))
                if (error instanceof AnkiProfileError) blockedProfile = error
                failed = true
                break
            } finally {
                await flushChanges()
                counts.reads += manager.readCount - priorReads
                recoveredCreations += manager.recoveredCreations
                for (const [path, issues] of manager.cardIssues) cardIssuesByPath.set(path, issues)
            }
            errors.push(...manager.retryMessages)
            if (ownershipChanged()) errors.push('The vault changed while checking Anki ID ownership. Retry the pending files against the current sources.')
            if (routingChanged() && !errors.includes(staleRoutingMessage)) errors.push(staleRoutingMessage)
            if (manager.profileBlocked) {
                blockedProfile = manager.profileBlocked
                errors.push(blockedProfile.message)
            }

            const media = Array.from(manager.added_media_set)
            if (media.length !== plugin.added_media.length) {
                plugin.added_media = media
                state.saveData = true
            }
            if (manager.importErrors.length > 0) {
                errors.push(...manager.importErrors)
                if (blockedProfile) break
                continue
            }

            const hashes: Record<string, string> = cursor || cursorRecovery ? {} : manager.getHashes()
            for (const { note, file, candidate } of ready) {
                const blocked = manager.blockedUpdates.get(candidate.path)
                if (blocked) {
                    errors.push(blocked)
                    continue
                }
                if (manager.retryPaths.has(candidate.path)) continue
                let verified = candidate
                if (note.file !== note.original_file) {
                    if (file.path !== candidate.path) {
                        counts.deferred++
                        continue
                    }
                    verified = snapshot(file, state)
                    counts.reads++
                    try {
                        if (await vault.read(file) !== note.file) {
                            counts.deferred++
                            continue
                        }
                    } catch (error) {
                        errors.push(`${candidate.path}: ${String(error)}`)
                        continue
                    }
                }
                if (!stillCurrent(verified, state)) {
                    counts.deferred++
                    continue
                }
                if (note.file !== note.original_file) {
                    const { stamp } = verified
                    updateIdOwners(state, candidate.path, [stamp[0], stamp[1], stamp[2], findIdMarkers(note.file, settings.Syntax).map(marker => marker.id)])
                }
                if ((cursor || cursorRecovery) && candidate.path === (cursor?.path ?? cursorRecovery?.path) && !manager.retryPaths.has(candidate.path)) {
                    confirmedPaths.add(candidate.path)
                    continue
                }
                if (control?.omittedPreviewPaths?.has(candidate.path) || manager.previewSuppressed.has(candidate.path)) {
                    if (control?.previewSelection) confirmedPaths.add(candidate.path)
                    continue
                }
                const hash = hashes[candidate.path]
                if (typeof hash !== 'string') continue
                setHash(plugin, state, candidate.path, hash)
                const marked = note.file === note.original_file ? manager.suspensionHints.has(candidate.path) :
                    mayHaveSuspendMarker(note.file, settings.Syntax) && readSuspendMarkers(note.file, settings.Syntax).size > 0
                accept(verified, hash, marked)
                const media = manager.mediaByNote.get(candidate.path)
                if (media) confirmedMediaLinks.set(candidate.path, media)
            }
            if (manager.writeUncertain) {
                errors.push(manager.writeUncertain)
                failed = true
                break
            }
            if (blockedProfile) break
        }
        await checkpoint()
        if (!blockedProfile && (!reviewStopped || scan === 'scheduled')) {
            if (errors.length > 0 || counts.deferred > 0 || detectedDuplicates.size || skippedAnkiOnly?.ids.size) showIssues = true
            else if (!shouldStop()) completedMessage = completedSyncSummary(changeSummary(), t)
        }
    } catch (error) {
        failed = true
        reportRun = true
        errors.push(String(error))
        if (error instanceof AnkiProfileError) blockedProfile = error
        else if (!shouldStop()) {
            console.error('[Export to Anki] Scan failed', error)
            showIssues = true
        }
    } finally {
        if (timer !== undefined) window.clearTimeout(timer)
        progressView?.close()
        noticeQueue.notice?.hide()
        const stopped = shouldStop()
        const pending = [...attemptedPaths].filter(path => !confirmedPaths.has(path))
        if (stopped && attemptedPaths.size) reportRun = true
        const permittedSkips = counts.deferred === 0 && onlySkippedExportIssues(plugin.settings, errors, cardIssuesByPath, pending, reviewedIssues, isReportedDuplicateAddError)
        outcome = blockedProfile ? 'blocked-profile' : stopped ? 'stopped' :
            failed || (errors.length > 0 || pending.length > 0) && !permittedSkips ? 'failed' : 'completed'
        let reportSaved = false
        try {
            if (reportRun) {
                await operationJournal?.confirmFiles(confirmedPaths).catch(error => {
                    console.warn('[Rudonium Anki Toolkit] Could not save operation results', error)
                })
                const issues = exportIssues(errors, attemptedPaths)
                const files = pending.map(path => {
                    const messages = issues.get(path) ?? [stopped ? 'Not confirmed before the export stopped.' : 'This file was not confirmed.']
                    const cardIssues = cardIssuesByPath.get(path)
                    const needsRecovery = cardIssues?.some(issue => issue.code === 'unconfirmed-response') ||
                        messages.some(message => /pending Anki note creation|pending (?:Markdown marker|export journal)/i.test(message))
                    const nextStep = needsRecovery || cursorRecovery ? 'Open Review Pending Anki Creations to check this source.' :
                        cursor ? t('Open this card’s preview and select Sync this card to retry.', 'Для повтора откройте предпросмотр этой карточки и нажмите «Синхронизировать эту карточку».') :
                        applyingPreview && !messages.some(message => /open Preview Export again/i.test(message))
                            ? 'Open Preview Export again before exporting this file.' : undefined
                    return {
                        path, deck: decksByPath.get(path), retryable: !needsRecovery && !applyingPreview && !cursorRecovery,
                        errors: nextStep ? [...messages, nextStep] : messages,
                        cardIssues,
                    }
                })
                const report: ExportRunReport = {
                    finishedAt: new Date().toISOString(), scope, profileSignature,
                    ankiProfile: ankiProfile ?? intendedProfile, submittedRequests, answeredRequests, recoveredCreations,
                    outcome,
                    total: attemptedPaths.size, confirmed: confirmedPaths.size, pending: files.length, files,
                    cardImpact: cardImpactResults.length ? cardImpactResults : undefined,
                    warnings: idDateWarnings.size ? [...idDateWarnings] : undefined,
                    messages: Array.from(new Set(errors.filter(message => !attemptedPaths.has(message.split(': ', 1)[0])))),
                }
                if (syncHistoryEnabled(plugin)) {
                    for (const file of files) {
                        const issues = file.cardIssues ?? []
                        const describe = (issue: ExportCardIssue) =>
                            t('Line ', 'Строка ') + issue.line + ' · ' + exportCardIssueText(issue, t)
                        for (const row of exportIssueHistory(file.path, issues, describe)) appendChange(row)
                        const cardMessages = new Set(issues.map(issue => issue.message))
                        const other = file.errors.filter(message => !cardMessages.has(message))
                        if (other.length) appendChange({ action: 'error', direction: 'to-anki',
                            path: file.path, detail: other.join('\n') })
                    }
                    const message = report.messages?.join('\n')
                    if (message || (!files.length && (outcome !== 'completed' || !loggedChanges))) {
                        appendChange({ action: outcome === 'completed' ? 'check' : 'error', direction: 'none',
                            path: currentPath ?? scope, detail: message || (outcome === 'completed'
                                ? completedSyncSummary(changeSummary(), t) : t('Export interrupted.', 'Экспорт прерван.')) })
                    }
                }
                await plugin.app.vault.adapter.write(lastReportPath(plugin), JSON.stringify(report))
                reportSaved = true
            }
        } catch (error) {
            console.warn('[Export to Anki] Could not save the export report', error)
        }
        if (reportRun || stopped) showProgress(stopped || blockedProfile ? t('Stopped', 'Остановлено')
            : outcome === 'failed' ? t('Finished with errors', 'Завершено с ошибками') : t('Completed', 'Завершено'))
        await flushChanges()
        state.running = null
        finishScan()
        if (verifiedAudio.size && ankiProfile && !blockedProfile && !restartFromCurrentSources &&
            !control?.onStopped && !control?.signal?.aborted && !cancellationMessage && !cursor &&
            scan !== 'scheduled' && (stopped || failed && !showIssues)) {
            const paths = pending.filter(path => verifiedAudio.has(path))
            if (paths.length) plugin.offerAudioResume?.(paths, ankiProfile, paths.flatMap(path => [...verifiedAudio.get(path)!]))
        }
        if (markerRepair && (!restartFromCurrentSources || blockedProfile || control?.signal?.aborted || applyingPreview || cursor)) {
            // When the reviewed preview must be reopened, it starts a separate confirmation cycle.
            const separate = blockedProfile || ((applyingPreview || cursor) && restartFromCurrentSources)
            const detail = [separate && markerRepair.confirmedSummary(t), markerRepair.reviewSummary(t)].filter(Boolean).join('\n')
            if (detail) showStatusNotice(detail, t, 'info')
        }
        if (completedMessage && !showIssues) {
            if (outcome === 'completed') showStatusNotice(completedMessage, t, idDateWarnings.size ? 'warning' : 'success',
                { resultFor: plugin })
            else if (outcome === 'failed') showStatusNotice(t('Some files could not be confirmed. See the last export report.',
                'Для части файлов результат не подтверждён. Откройте последний отчёт об экспорте.'), t, 'error', { resultFor: plugin })
        }
        if (showIssues && !stopped && !blockedProfile && (!reviewStopped || scan === 'scheduled')) {
            showExportIssues(plugin, errors, counts.deferred, changeSummary(), detectedDuplicates, attemptedPaths,
                cardIssuesByPath, decksByPath, !failed && !stopped, reviewedIssues, outcome,
                ankiProfile ?? skippedAnkiOnly?.profile, profileSignature, skippedAnkiOnly, deferredSources, confirmedPaths.size, { confirmedChanges, markerRepair, skippedAnkiOnly, reviewedCards, reviewedTypes })
        }
        if (idDateWarnings.size && !stopped) showStatusNotice(t(
            `Anki IDs were preserved. Review date warnings in Show Last Anki Export (${idDateWarnings.size}).`,
            `Связи по ID Anki сохранены. Предупреждения о датах доступны в последнем отчёте экспорта (${idDateWarnings.size}).`), t, 'warning', { duration: 10000 })
        if (blockedProfile) {
            if (control?.onProfileBlocked) control.onProfileBlocked(blockedProfile)
            else showAnkiProfileProblem(plugin, blockedProfile, submittedRequests ? 'in-progress' : 'before-write',
                submittedRequests ? t(`${submittedRequests} Anki write requests sent, ${answeredRequests} received a response. See Show Last Anki Export for file results.`,
                    `Запросов на запись в Anki: ${submittedRequests}. Ответов: ${answeredRequests}. Откройте отчёт о последнем экспорте, чтобы проверить результат каждого файла.`) : undefined)
        } else if (stopped && !restartFromCurrentSources) {
            if (control?.onStopped) control.onStopped(progress)
            if (cancellationMessage) {
                // The user just saw the issue. Keep its full diagnostics in the saved report.
                const warning = submittedRequests > answeredRequests
                    ? t('Some Anki writes are unconfirmed. Check the last export report.',
                        'Часть записей в Anki не подтверждена. Проверьте отчёт об экспорте.')
                    : idDateWarnings.values().next().value
                const reportError = reportRun && !reportSaved
                    ? t('The export report could not be saved.', 'Не удалось сохранить отчёт об экспорте.') : ''
                const lines = [cancellationMessage, changeSummary(), warning, reportError]
                showStatusNotice(lines.filter(Boolean).join('\n'), t, warning || reportError ? 'warning' : 'info')
            } else if (!control?.onStopped) {
                const result = t(`Export stopped. Files confirmed: ${progress.confirmed} of ${progress.total} selected.`,
                    `Экспорт остановлен. Подтверждено файлов: ${progress.confirmed} из ${progress.total} отобранных.`)
                const detail = errors[0] ?? idDateWarnings.values().next().value
                const reportHint = reportSaved ? t('Details are in the last export report.', 'Подробности — в последнем отчёте об экспорте.') :
                    reportRun ? t('The export report could not be saved.', 'Не удалось сохранить отчёт об экспорте.') : ''
                const stoppedMessage = [result, detail && localizeExportError(detail, t), reportHint].filter(Boolean).join(' ')
                showStatusNotice([stoppedMessage, changeSummary()].filter(Boolean).join('\n'),
                    t, detail ? 'warning' : 'info', { resultFor: plugin })
            }
        }
    }
    if (restartFromCurrentSources && !blockedProfile && !control?.signal?.aborted) {
        const paths = currentPath ? new Set([currentPath]) : onlyPaths ?? (markerRepair ? attemptedPaths : undefined)
        if (applyingPreview || cursor) {
            // The repair changed the bytes used to authorize the old field/deck/deletion choices.
            await previewVaultExport(plugin, undefined, paths, cursor)
            return 'stopped'
        }
        // Re-read local ownership and remote fields before any writes. Keep the scope, profile
        // and explicit skips for this command, including across repaired batches.
        return scanVaultFast(plugin, scan, false, paths, undefined,
            { ...control, scopeSignature: profileSignature, markerRepair, reviewedTypes, reviewedIssues, reviewedCards, skippedAnkiOnly, confirmedChanges },
            undefined, ankiProfile ?? previewProfile)
    }
    return outcome
}

function exportIssues(errors: readonly string[], paths: ReadonlySet<string>): Map<string, string[]> {
    const issues = new Map<string, string[]>()
    for (const message of new Set(errors)) {
        const boundary = message.indexOf(': ')
        if (boundary < 0) continue
        const path = message.slice(0, boundary)
        if (!paths.has(path)) continue
        const list = issues.get(path) ?? []
        list.push(message.slice(boundary + 2))
        issues.set(path, list)
    }
    return issues
}

function showExportIssues(plugin: MyPlugin, errors: readonly string[], deferred: number, summary: string,
    duplicates: ReadonlySet<number>, attemptedPaths: ReadonlySet<string>, cardIssues: ReadonlyMap<string, readonly ExportCardIssue[]>,
    decksByPath: ReadonlyMap<string, string>, allowSkip: boolean, reviewed: ReadonlySet<string>,
    outcome: ExportRunReport['outcome'], profile?: string, scopeSignature?: string,
    skippedAnkiOnly?: ExportControl['skippedAnkiOnly'], deferredSources: ReadonlySet<string> = new Set(), confirmedFiles = 0,
    resume: Pick<ExportControl, 'markerRepair' | 'confirmedChanges' | 'skippedAnkiOnly' | 'reviewedCards' | 'reviewedTypes'> = {}): void {
    const messages = Array.from(new Set(errors))
    const t = uiFor(plugin.settings)
    const state = states.get(plugin)
    const openAudit = state?.openAudit
    const audit = openAudit ? (deck?: string) => { void waitForFastScanIdle(plugin).then(() => openAudit(deck)) } : undefined
    const hasDom = typeof document !== 'undefined'
    const review: ReportedCard[] = []
    const grouped = new Map<string, ExportCardIssue[]>()
    const run = new SkippedRunBuilder()
    const groupedDuplicates = new Set<number>()
    run.addRemote(skippedAnkiOnly)
    const recoverable = new Set<string>()
    const handled = new Set<string>()
    const rejectedPaths = new Set<string>()
    const unconfirmedCreations = new Set<string>()
    for (const [path, issues] of cardIssues) for (const issue of issues) {
        const card = { path, issue, deck: decksByPath.get(path) }
        const message = `${path}: ${issue.message}`
        if (issue.code === 'unconfirmed-response') unconfirmedCreations.add(message)
        if (issue.code === 'duplicate-first-field') rejectedPaths.add(path)
        const kind = exportIssueKind(issue)
        if (!kind) continue
        recoverable.add(message)
        if (reviewed.has(message) || skipsIssue(plugin.settings, kind)) {
            const rows = grouped.get(path) ?? []
            rows.push(issue)
            grouped.set(path, rows)
            run.add(kind, { id: issue.id, path, line: issue.source?.line ?? issue.line,
                markerLine: issue.id === undefined ? undefined : issue.markerLine ?? issue.line, endLine: issue.source?.endLine,
                deck: issue.deck ?? card.deck }, issue.source?.startColumn)
            if (kind === 'duplicateId' && issue.id !== undefined) groupedDuplicates.add(issue.id)
        } else if (allowSkip && hasDom) review.push(card)
        else continue
        handled.add(message)
        handled.add(issue.message)
    }
    const pathOf = (message: string): string | undefined => {
        const boundary = message.indexOf(': ')
        const path = boundary < 0 ? undefined : message.slice(0, boundary)
        return path !== undefined && attemptedPaths.has(path) ? path : undefined
    }
    const duplicateOf = (message: string): number | undefined => {
        const path = pathOf(message)
        const detail = path ? message.slice(path.length + 2) : message
        const match = /^Duplicate Anki note ID (\d+) in .+\. Keep the ID in one source\.$/.exec(detail)
        const id = match ? Number(match[1]) : undefined
        return id !== undefined && duplicates.has(id) ? id : undefined
    }
    const isRepeatedRejection = (message: string) => {
        const path = pathOf(message)
        return path !== undefined && rejectedPaths.has(path) && isReportedDuplicateAddError(message)
    }
    const deckFor = (path: string) => auditDeckForFile({ cardIssues: cardIssues.get(path), deck: decksByPath.get(path) })
    const deckForMessages = (items: readonly string[]) => singleAuditDeck(items.map(message => {
        const path = pathOf(message)
        if (path !== undefined) return deckFor(path)
        const id = duplicateOf(message)
        if (id === undefined) return undefined
        return singleAuditDeck(Array.from(state?.idOwners.get(id)?.keys() ?? [], deckFor))
    }))

    if (allowSkip && skipsIssue(plugin.settings, 'duplicateId')) for (const id of duplicates) {
        groupedDuplicates.add(id)
        const owner = state?.idOwners.get(id)?.keys().next().value
        run.add('duplicateId', { id, path: owner, deck: owner && deckFor(owner) })
    }
    const remaining = messages.filter(message => {
        if (handled.has(message) || isRepeatedRejection(message)) return false
        const id = duplicateOf(message)
        return id === undefined || !groupedDuplicates.has(id)
    })
    let duplicate: number | undefined
    for (const id of duplicates) if (!groupedDuplicates.has(id)) { duplicate = id; break }
    const skippedRun = run.snapshot(profile)
    const groupSummary = skippedRun.total ? skippedNotes(skippedRun.total, t, true) : ''
    let groupAudit: (() => void) | undefined
    if (groupSummary) {
        const decks = new Set<string | undefined>(skippedAnkiOnly?.ids.size ? [skippedAnkiOnly.deck] : [])
        const routedIds = new Set<number>()
        for (const [path, issues] of grouped) for (const issue of issues) {
            decks.add(issue.deck ?? decksByPath.get(path))
            if (issue.code === 'duplicate-id' && issue.id !== undefined) routedIds.add(issue.id)
        }
        for (const id of groupedDuplicates) {
            if (routedIds.has(id)) continue
            const owners = state?.idOwners.get(id)
            if (owners?.size) for (const path of owners.keys()) decks.add(deckFor(path))
            else decks.add(undefined)
        }
        const targets = [...decks]
        groupAudit = profile && scopeSignature !== undefined
            ? () => { void plugin.openCompletedSyncAudit({ decks: targets, profile, scopeSignature }) }
            : audit && (() => audit(singleAuditDeck(targets)))
    }
    if (remaining.length || deferred) console.warn('[Export to Anki] Unconfirmed export results', { errors: remaining, deferred })
    if (review.length) {
        // Unknown writes, connection errors and unrelated file failures stay
        // visible even when there is also an actionable per-note notice.
        const other = remaining.find(message => unconfirmedCreations.has(message)) ?? remaining[0]
        const extra = other ? localizeExportError(other, t).slice(0, 340) : ''
        const reviewedAfterWrite = new Set(reviewed)
        let markerRepair = resume.markerRepair
        void showMissingAnkiCardNotice(plugin.app, review, t, audit, plugin.settings.Syntax, {
            summary: false,
            onSkip: card => { reviewedAfterWrite.add(card.path + ': ' + card.issue.message) },
            duplicateLocations: id => duplicateNoticeLocations(plugin, state, id),
            persist: kind => withFastScanReadLock(plugin, () =>
                setIssuePreference(plugin.settings, kind, true, () => plugin.saveAllData())),
            repairMarkers: async (signal, onlyPath) => {
                const run = markerRepair ??= new MarkerRepairRun()
                if (onlyPath === undefined) run.allBatches = true
                await withFastScanReadLock(plugin, () => run.apply(plugin, reportedMarkers(review).filter(target =>
                    attemptedPaths.has(target.path) && (onlyPath === undefined || target.path === onlyPath)), profile, () => {
                    if (scopeSignature !== undefined && syncScopeSignature(plugin.settings) !== scopeSignature) throw new Error(staleRoutingMessage)
                }, signal, duplicates))
            },
            repair: (card, signal, primary) => openExportIssueRepair(plugin, card, profile, signal, action => withFastScanReadLock(plugin, async () => {
                if (scopeSignature !== undefined && syncScopeSignature(plugin.settings) !== scopeSignature) throw new Error(staleRoutingMessage)
                await action()
            }), primary, (path, id) => (markerRepair ??= new MarkerRepairRun()).recordRemoval(path, id)),
            onFixed: card => { void scanVaultFast(plugin, false, false, markerRepair ? attemptedPaths : new Set([card.path]), undefined,
                { ...resume, scopeSignature, markerRepair, reviewedIssues: reviewedAfterWrite }, undefined, profile) },
            detail: [summary, groupSummary, extra, deferred ? t('Some files changed during export.', 'Часть файлов изменилась во время экспорта.') : ''].filter(Boolean).join('\n'),
        }).then(finished => {
            if (finished) showExportIssues(plugin, errors, deferred, summary, duplicates, attemptedPaths,
                cardIssues, decksByPath, allowSkip, reviewedAfterWrite, outcome, profile, scopeSignature,
                skippedAnkiOnly, deferredSources, confirmedFiles, resume)
        }).catch(error => showStatusNotice(localizeExportError(String(error), t), t, 'error'))
        return
    }
    if (!remaining.length && !deferred && duplicate === undefined) {
        if (groupSummary) {
            const result = outcome === 'completed' ? completedSyncSummary(summary, t) :
                [t('Sync incomplete.', 'Синхронизация не завершена.'), summary].filter(Boolean).join('\n')
            showStatusNotice(result + '\n' + groupSummary, t, 'warning', { resultFor: plugin, audit: groupAudit,
                skippedRun, skippedRunComplete: outcome === 'completed' })
        }
        return
    }
    if (duplicate === undefined && remaining.length && remaining.every(message => /(?:^|\.md: )Anki Browse: ID \d+/iu.test(message))) {
        const message = remaining[0].replace(/^.+?\.md: /iu, '')
        const detail = localizeExportError(message, t) + (remaining.length > 1
            ? t(` Other entries in the export report: ${remaining.length - 1}.`, ` Других записей в отчёте: ${remaining.length - 1}.`) : '')
        showStatusNotice([summary, detail, groupSummary].filter(Boolean).join('\n'), t, 'warning', { resultFor: plugin, audit: groupAudit, skippedRun })
        return
    }
    const firstError = remaining.find(message => unconfirmedCreations.has(message)) ??
        remaining.find(message => !recoverable.has(message) && duplicateOf(message) === undefined) ??
        remaining.find(message => duplicateOf(message) === undefined)
    const first = firstError ?? remaining[0]
    let detail = first === undefined
        ? t('Files changed during the scan. Run it again after editing.', 'Файлы изменились во время проверки. Повторите её после редактирования.')
        : localizeExportError(first, t).slice(0, 340)
    if (duplicate !== undefined) {
        const duplicateText = duplicates.size === 1
            ? t(`Duplicate Anki ID ${duplicate} skipped.`, `Пропущен дубликат ID Anki ${duplicate}.`)
            : t(`${duplicates.size} duplicate Anki IDs skipped.`, `Пропущено дубликатов ID Anki: ${duplicates.size}.`)
        detail = firstError === undefined ? duplicateText : `${detail}\n${duplicateText}`
    }
    if (remaining.some(message => message !== first) || first !== undefined && deferred) {
        detail += `\n${t('Details are in the last export report.', 'Подробности — в отчёте о последнем экспорте.')}`
    }
    const firstPath = first && pathOf(first)
    const reviewPath = firstPath && first && fieldReviewIssue(first.slice(firstPath.length + 2)) ? firstPath : undefined
    const auditAction = groupAudit ?? (duplicate !== undefined && audit ? () => audit(deckForMessages(remaining)) : undefined)
    const localDelay = confirmedFiles > 0 && remaining.length > 0 && remaining.every(message => {
        const path = pathOf(message)
        return path !== undefined && deferredSources.has(path) &&
            /editor|unsaved|Markdown changed without a file event/i.test(message.slice(path.length + 2))
    })
    const heading = localDelay ? t(`Files confirmed: ${confirmedFiles}. Files deferred: ${deferredSources.size}.`,
        `Подтверждено файлов: ${confirmedFiles}. Отложено файлов: ${deferredSources.size}.`) : t('Export to Anki', 'Экспорт в Anki')
    showStatusNotice([heading, summary, detail, groupSummary].filter(Boolean).join('\n'), t,
        outcome === 'failed' && !localDelay ? 'error' : 'warning', {
            resultFor: plugin, audit: auditAction, skippedRun,
            duplicates: duplicate === undefined ? undefined : () => openDuplicateIdReview(plugin, duplicate),
            fields: reviewPath ? () => { void waitForFastScanIdle(plugin).then(() => previewVaultExport(plugin, undefined, new Set([reviewPath]))) } : undefined,
        })
}
