/*!
 * SPDX-License-Identifier: GPL-3.0-only
 * Rudonium Anki Toolkit, modified 2026-11-19. See NOTICE.md for component attribution and licenses.
 */
/**
 * Строит окно аудита и его отчёт Markdown. Группы и счётчики обеих форм отчёта должны ссылаться на
 * один результат проверки.
 */
import { recordSyncChanges, syncHistoryEnabled, type SyncHistoryChange } from './sync-change-history'
import { exportCardIssueText } from './card-export-diagnostics'
import { checkedCount, recordIssueKinds, issuePrimaryLabel, issueReviewLabel, issueSettingLabel, issueKinds, setIssuePreference, skipsIssue, type SyncIssueKind } from './sync-outcome'
import { Modal } from 'obsidian'
import { addStatusIcon, showStatusNotice } from './status-notice'
import type { App, TFile } from 'obsidian'
import type MyPlugin from '../main'
import { AnkiProfileError, expectedAnkiProfile, isAnkiProfileLockEnabled, profileProblemText, requireExpectedAnkiProfile } from './anki-profile'
import { openAnkiProfileSettings } from './anki-profile-ui'
import { showSyncIssueDecision, type IssueNoticeQueue, type ExportRepairTarget } from './export-review-ui'
import { openSyncIssueRepair, type SyncIssueRepairRequest } from './sync-issue-repair'
import { readAuditMarkerExcerpt } from './sync-issue-repair-data'
import { auditRead, syncAuditDeckKey } from './sync-audit'
import type { SyncAuditAnkiProfile, SyncAuditDeckAssignment, SyncAuditResult, SyncAuditSource } from './sync-audit'
import { auditCandidateSnapshotCurrent, auditPluginSync, readSyncSourceCandidates } from './vault-sync-audit'
import type { VaultSyncAuditScope } from './vault-sync-audit'
import { openDuplicateIdReview, previewVaultExport, scanVaultFast, waitForFastScanIdle,
    withFastScanReadLock, type OnAnkiOnlySkipped } from './fast-scan'
import { openAuditAnkiNote, openAuditSource, openSyncDifferenceReview } from './sync-difference-ui'
import { openObsidianFile, ReviewModal } from './obsidian-navigation'
import { SyncAuditDeckPicker } from './sync-deck-picker'
import { resolveSyncScope, syncScopeSignature } from './sync-profiles'
import { describeDeckRoute } from './deck-routes'
import type { DeckRouteOrigin } from './deck-routes'
import { englishUi, uiFor } from './interface-language'
import type { UiText } from './interface-language'
import { openAnkiSourceRestore } from './anki-source-restore-ui'
import { openAuditRepair } from './audit-repair-ui'
import { openLostIdRecovery } from './lost-id-recovery-ui'
import { installModalLayout } from './modal-layout'
import { auditAttachmentPresence, hasAuditAttachmentSources, renderAttachmentContentChecks,
    verifyLocalAttachmentContents } from './audit-attachment-check'
import type { AuditAttachmentIssue } from './audit-attachment-check'
import { auditCardRows, auditReadSourceRows, auditCollisionFields, auditFirstFieldDuplicates, rememberCheckedDuplicates, hasOtherAuditStatuses, checkAuditNewCards, filterAuditCards } from './audit-card-status'
import type { AuditCardRow, AuditCardStatus } from './audit-card-status'
import { isDuplicateFirstFieldErrorMessage } from './anki-transport'
import { readAnkiDeckKind } from './anki-study-state'

const reportPrefix = 'Anki sync audit '
const reportFrontmatter = '---\nanki-sync-audit-report: true\n---\n'
const previewRows = 8
const moreRows = 25
const previewDetails = 6
const openAudits = new WeakMap<MyPlugin, Modal>()
const auditsFromNotice = new WeakMap<MyPlugin, object>()
const resultScopeSignatures = new WeakMap<SyncAuditResult, string>()

const cardStatuses: Record<AuditCardStatus, SyncIssueKind | readonly [string, string]> = {
    same: ['Matches', 'Совпадает'],
    'obsidian-edit': ['Changed in Obsidian', 'Правка в Obsidian'],
    'anki-edit': ['Changed in Anki', 'Правка в Anki'],
    conflict: 'collision',
    different: ['Differences', 'Есть расхождения'],
    unverified: ['Verification incomplete', 'Проверка неполна'],
    new: ['Not linked · creation not checked', 'Без связи · создание не проверено'],
    ready: ['Ready to create in Anki', 'Готова к созданию в Anki'],
    duplicate: 'duplicateFirstField',
    'duplicate-id': 'duplicateId',
    blocked: ['Creation rejected', 'Создание отклонено'],
    'missing-anki': 'obsidianOnly',
    'missing-source': 'ankiOnly',
    'untracked-anki': ['Anki note without export markers', 'Запись Anki без меток экспорта'],
    'other-deck': ['Different Anki deck', 'В другой колоде Anki'],
    'outside-scope': ['Source outside the current scope', 'Источник вне области сверки'],
    'pending-deletion': ['Deletion marker', 'Метка удаления'],
    unrecognized: 'marker',
    format: 'format',
}

function cardStatusLabel(status: AuditCardStatus, t: UiText): string {
    const label = cardStatuses[status]
    return typeof label === 'string' ? issueSettingLabel(label, t) : t(...label)
}

function auditTitle(t: UiText): string {
    return t('Obsidian–Anki Sync Audit · Deck', 'Проверка синхронизации Obsidian и Anki · Колода')
}

function attachmentIssueTitle(issue: AuditAttachmentIssue, t: UiText): string {
    switch (issue.kind) {
        case 'missing-local': return t('Missing in Obsidian', 'Не найдено в Obsidian')
        case 'missing-anki': return t('Expected name absent in Anki', 'Ожидаемого имени нет в Anki')
        case 'same-local-name': return t('Same attachment name in Obsidian', 'Одинаковые имена вложений в Obsidian')
        case 'same-anki-name': return t('Equivalent attachment names in Anki', 'Совпадающие имена вложений в Anki')
        case 'different-anki-name': return t('Attachment spelling differs in Anki', 'Написание имени в Anki отличается')
    }
}

function exportIncompleteMessage(t: UiText): string {
    return t('The full export did not confirm all changes.', 'Часть изменений при экспорте не удалось подтвердить.')
}

const auditDiagnostics: ReadonlyArray<readonly [RegExp, string]> = [
    [/^the sync profile changed/i, 'Профиль папок изменился. Запустите проверку заново.'],
    [/^the export settings changed/i, 'Настройки экспорта изменились. Запустите проверку заново.'],
    [/^the Anki profile (?:changed|could no longer)/i, 'Профиль Anki изменился или перестал отвечать. Проверьте открытый профиль и повторите аудит.'],
    [/^expected Anki profile/i, 'В Anki открыт другой профиль. Откройте нужный и повторите аудит.'],
    [/^An Anki ID is inside a table cell/i, 'ID находится в ячейке. Перенесите строку ID под таблицу.'],
    [/^confirm the expected Anki profile/i, 'Подтвердите ожидаемый профиль Anki в настройках плагина и повторите аудит.'],
    [/^set Defaults|^Defaults → Deck is empty/i, 'Укажите колоду по умолчанию в настройках и повторите аудит.'],
    [/^the (?:file|vault) changed/i, 'Файл или хранилище изменилось во время чтения. Повторите аудит.'],
    [/^the editor has unsaved changes/i, 'В редакторе есть несохранённые правки. Сохраните заметку и повторите аудит.'],
    [/^could not parse YAML/i, 'Не удалось разобрать свойства YAML. Проверьте начало файла.'],
    [/^could not parse Markdown/i, 'Не удалось разобрать Markdown. Проверьте разметку файла.'],
    [/^card-like text is inside a math block/i, 'Текст похож на карточку и находится внутри математического блока. Карточка пропущена.'],
    [/^this source has an unresolved Anki creation/i, 'Создание записи Anki не подтверждено. Откройте проверку незавершённых созданий.'],
    [/^more than one new card in this deck has the same first field/i, 'У нескольких новых карточек в этой колоде совпадает первое поле.'],
    [/^check this card in export preview/i, 'Проверьте эту карточку в предпросмотре экспорта.'],
    [/^Anki deck membership changed/i, 'Состав колоды изменился во время проверки. Обновите отчёт.'],
    [/^this exact deck name requires numeric deck search/i, 'Для точной проверки этой колоды нужен поиск по её числовому ID. Проверьте версию AnkiConnect.'],
    [/^notesInfo:/i, 'Не удалось подтвердить поля, теги или карточки части записей Anki.'],
    [/^(?:getDecks|cardsInfo|cardsToNotes|findCards):/i, 'Не удалось подтвердить состав колод или расположение части карточек Anki.'],
    [/^findNotes:/i, 'Не удалось подтвердить наличие части записей в Anki по ID.'],
    [/^Anki deck inventory|^deckNames/i, 'Не удалось получить состав колоды Anki. Проверьте AnkiConnect и повторите аудит.'],
    [/timed out|timeout|did not reply in time/i, 'AnkiConnect не ответил вовремя. Повторите проверку.'],
    [/failed to fetch|connection refused|could not connect|network error/i, 'Нет связи с Anki. Откройте Anki и проверьте AnkiConnect.'],
]

function auditDiagnostic(raw: string, t: UiText): string {
    if (t('en', 'ru') === 'en') return raw
    const message = raw.replace(/^Error:\s*/, '')
    if (/^\p{Script=Cyrillic}/u.test(message)) return message
    if (isDuplicateFirstFieldErrorMessage(message)) return 'В Anki уже есть карточка с таким первым полем.'
    return auditDiagnostics.find(([pattern]) => pattern.test(message))?.[1] ??
        'Не удалось подтвердить данные. Повторите проверку. Технические подробности доступны в консоли Obsidian.'
}

type SourceLink = Pick<SyncAuditSource, 'path' | 'line' | 'endLine' | 'markerLine' | 'excludedByProfile' | 'inExportScope'> & { id?: number }
type AuditDescription = string | readonly (string | SourceLink)[]
type IssueAction = { repair: SyncIssueRepairRequest } | { source: SourceLink; ankiId?: number; auditDeck?: string; repairId?: number } |
    { ankiId: number; restoreSource?: boolean } | { differenceId: number; differenceRows?: SyncAuditResult['differences'] } | { duplicateId: number }
type RowAction = IssueAction | { assignment: SyncAuditDeckAssignment }

interface AuditReturnRow {
    section: string
    index: number
    cards?: { search: string; filter: string }
}

interface AuditSection {
    issueKind?: SyncIssueKind
    title: string
    count: number
    describe: (index: number, limit: number) => AuditDescription
    attention: boolean
    review?: 'duplicates' | 'differences'
    differenceRows?: SyncAuditResult['differences']
    action?: (index: number) => RowAction | undefined
}

function section<T>(
    title: string,
    items: readonly T[],
    describe: (item: T, limit: number) => AuditDescription,
    attention = false,
    action?: (item: T) => RowAction | undefined,
): AuditSection {
    return { title, count: items.length, describe: (index, limit) => describe(items[index], limit), attention,
        action: action && (index => action(items[index])) }
}

function combineSections(primary: AuditSection, extra: AuditSection): AuditSection {
    if (!primary.count) return extra
    if (!extra.count) return primary
    return { ...primary, count: primary.count + extra.count,
        describe: (i, limit) => i < primary.count ? primary.describe(i, limit) : extra.describe(i - primary.count, limit),
        action: i => i < primary.count ? primary.action?.(i) : extra.action?.(i - primary.count) }
}

function sourceLocation(source: Pick<SyncAuditSource, 'path' | 'line'>, t: UiText): string {
    return source.line === undefined ? source.path : t(`${source.path}, line ${source.line}`, `${source.path}, строка ${source.line}`)
}

function linkedLocations(sources: readonly SourceLink[], limit: number, t: UiText, scoped = false): (string | SourceLink)[] {
    const parts: (string | SourceLink)[] = []
    for (const source of sources.slice(0, limit)) {
        if (parts.length) parts.push(', ')
        parts.push(source)
        if (scoped) parts.push(scopeSuffix(source, t))
    }
    if (sources.length > limit) parts.push(t(`, ${sources.length - limit} more`, `, ещё ${sources.length - limit}`))
    return parts
}

function scopeSuffix(source: Pick<SyncAuditSource, 'excludedByProfile' | 'inExportScope'>, t: UiText): string {
    if (source.excludedByProfile) return t(' · excluded by profile', ' · исключено профилем')
    if (source.inExportScope === false) return t(' · outside included folders', ' · вне выбранных папок')
    return ''
}

function scopedSourceLocation(source: SyncAuditSource, t: UiText): string {
    return sourceLocation(source, t) + scopeSuffix(source, t)
}

function describeList<T>(items: readonly T[], limit: number, describe: (item: T) => string, t: UiText): string {
    const descriptions = items.slice(0, limit).map(describe)
    if (items.length > limit) descriptions.push(t(`${items.length - limit} more`, `ещё ${items.length - limit}`))
    return descriptions.join(', ')
}

function scopeDescription(deck: string, t: UiText): string {
    return t(`Deck — ${deck}. Obsidian cards are included when their export target resolves to this exact deck and the file is in scope. Subdecks are checked separately. Duplicate IDs are checked across the vault.`,
        `Колода — ${deck}. Учитываются карточки для этой колоды из выбранных файлов. Подколоды проверяются отдельно. Повторяющиеся ID проверяются во всём хранилище.`)
}

function folderProfileLabel(profile: NonNullable<SyncAuditResult['folderProfile']>, t: UiText): string {
    return !profile.named && profile.label === 'Entire vault' ? t('Entire vault', 'Всё хранилище') : profile.label
}

function folderProfileDescription(profile: NonNullable<SyncAuditResult['folderProfile']>, t: UiText): string {
    const label = folderProfileLabel(profile, t)
    return t(`Sync Profile — ${label} · ${profile.files} ${profile.files === 1 ? 'file' : 'files'} in scope`,
        `Профиль папок — ${label} · файлов в области проверки — ${profile.files}`)
}

function ankiProfileDescription(result: SyncAuditResult, t: UiText): string {
    const profile = result.ankiProfile
    const active = profile && 'active' in profile ? profile.active : t('Unconfirmed', 'Не подтверждён')
    return t(`Active Anki profile — ${active}`, `Активный профиль Anki — ${active}`)
}

function auditModeDescription(t: UiText, exportedScope?: string): string {
    return exportedScope
        ? t(`Audit mode — After export of ${exportedScope}`, `Режим проверки — после экспорта (${exportedScope})`)
        : t('Audit mode — Read-only', 'Режим проверки — только чтение')
}

function firstSource(occurrences: readonly SyncAuditSource[], ankiId?: number, auditDeck?: string): IssueAction | undefined {
    const source = occurrences[0]
    if (source) return { source, ankiId, auditDeck }
    if (ankiId !== undefined) return { ankiId }
}

function deckRouteText(route: DeckRouteOrigin | undefined, t: UiText): string {
    return route ? ` (${describeDeckRoute(route, t)})` : ''
}

function describeDeckTarget(source: SyncAuditSource, describeLocation: (source: SyncAuditSource) => string, t: UiText): string {
    const location = describeLocation(source)
    const deck = source.assignedDeck
    if (!deck) return location
    return t(`${location} · Obsidian target — ${deck}`, `${location} · колода из Obsidian — ${deck}`) + deckRouteText(source.deckRoute, t)
}

function deckFileText(file: SyncAuditDeckAssignment['files'][number], t: UiText): string {
    const route = file.deckRoute ? ` · ${describeDeckRoute(file.deckRoute, t)}` : ''
    return t(`${file.path} · ${file.linked} linked, ${file.unlinked} unlinked`,
        `${file.path} · с привязкой — ${file.linked}, без привязки — ${file.unlinked}`) + route
}

function summaryLines(result: SyncAuditResult, t: UiText): string[] {
    const { counts, ankiInventoryComplete, vaultInventoryComplete } = result
    const incomplete = vaultInventoryComplete ? '' : t(' · check incomplete', ' · проверка неполная')
    const lines = [
        checkedCount(counts.filesScanned, 'file', t),
        t(`Duplicate Anki IDs across the vault — ${counts.duplicateIds}`, `Повторяющихся ID Anki в хранилище — ${counts.duplicateIds}`) + incomplete,
    ]
    if (result.ankiDeckKind === 'filtered') {
        lines.push(t('Filtered deck — cards currently present', 'Фильтрованная колода — карточки, которые сейчас в ней'),
            t(`Linked Obsidian IDs in the current cards — ${counts.vaultIds}`, `ID из Obsidian в этих карточках — ${counts.vaultIds}`))
    } else {
        lines.push(t(`Obsidian IDs targeting this deck — ${counts.vaultIds}`, `ID в Obsidian для этой колоды — ${counts.vaultIds}`),
            t(`Obsidian cards without an Anki link — ${counts.unlinkedNotes}`, `Карточки Obsidian без привязки к Anki — ${counts.unlinkedNotes}`))
    }
    if (ankiInventoryComplete) {
        lines.push(t(`Anki notes in this deck — ${counts.ankiNotes}`, `Записей Anki в колоде — ${counts.ankiNotes}`),
            t(`Anki cards in this deck — ${counts.ankiCards}`, `Карточек Anki в колоде — ${counts.ankiCards}`),
            t(`Matching note IDs in this deck — ${counts.matchedIds}`, `Совпадающих ID записей в колоде — ${counts.matchedIds}`),
            t(`Notes compared — ${counts.comparedIds} of ${counts.comparisonCandidates}`,
                `Сопоставлено записей — ${counts.comparedIds} из ${counts.comparisonCandidates}`))
        if (result.ankiDeckKind !== 'filtered' && counts.ankiFilteredCards) {
            lines.push(t(`Cards temporarily in filtered decks — ${counts.ankiFilteredCards}`,
                `Карточек временно в фильтрованных колодах — ${counts.ankiFilteredCards}`))
        }
    } else {
        lines.push(t('The Anki inventory for this deck is unavailable.', 'Не удалось получить содержимое колоды Anki.'))
    }
    return lines
}

function auditReadProblems(result: Pick<SyncAuditResult, 'ankiErrors'>, t: UiText) {
    const readErrors: Array<{ id: number; message: string }> = []
    const generalErrors: string[] = []
    for (const message of result.ankiErrors) {
        const match = /^notesInfo: (invalid card list|invalid fields or metadata|unavailable or ambiguous details) for note (\d+)$/u.exec(message)
        if (!match) { generalErrors.push(message); continue }
        readErrors.push({ id: Number(match[2]), message: match[1] === 'invalid card list'
            ? t('Invalid card list', 'Не удалось прочитать список карточек') : match[1] === 'invalid fields or metadata' ? t('Invalid fields or metadata', 'Не удалось прочитать поля или метаданные')
            : t('Anki did not return unique note details', 'Anki не вернула однозначные данные записи') })
    }
    return {readErrors, generalErrors}
}

function resultSections(result: SyncAuditResult, t: UiText): AuditSection[] {
    const deckKey = syncAuditDeckKey(result.deck)
    const noteLabel = (id: number) => t(`Note ID ${id}`, `ID записи ${id}`)
    const location = (source: SyncAuditSource) => sourceLocation(source, t)
    const scopedLocation = (source: SyncAuditSource) => scopedSourceLocation(source, t)
    const ankiMarked: Array<SyncAuditResult['ankiOnly'][number]> = []
    const ankiUnmarked: Array<SyncAuditResult['ankiOnly'][number]> = []
    const ankiUnknown: Array<SyncAuditResult['ankiOnly'][number]> = []
    for (const note of result.ankiOnly) {
        if (!note.metadataAvailable) ankiUnknown.push(note)
        else if (note.markers.length) ankiMarked.push(note)
        else ankiUnmarked.push(note)
    }
    const describeAnki = (note: SyncAuditResult['ankiOnly'][number]): string => {
        const details = [
            note.modelName,
            note.markers.includes('configured-tag') ? t('export tag', 'тег экспорта') : undefined,
            note.markers.includes('vault-link') ? t('vault link', 'ссылка на хранилище') : undefined,
        ].filter(Boolean)
        return [noteLabel(note.id), ...details].join(' · ')
    }
    const browseAnki = (note: SyncAuditResult['ankiOnly'][number]): IssueAction => ({ ankiId: note.id, restoreSource: true })
    const differenceSection = (title: string, notes: SyncAuditResult['differences'], kind?: SyncIssueKind, attention = true) => ({ ...section(
        title, notes, (note, limit) => {
            const details: string[] = []
            if (note.model) details.push(t(`note type ${note.model.actual} → ${note.model.expected}`,
                `тип записи ${note.model.actual} → ${note.model.expected}`))
            if (note.fields.length) details.push(t('fields — ', 'поля — ') + describeList(note.fields, limit, field =>
                field.kind === 'missing' ? t(`${field.name} (missing in Anki)`, `${field.name} (отсутствует в Anki)`) : field.name, t))
            if (note.decks.length) {
                const decks = describeList(note.decks, limit, card => t(`card ID ${card.cardId}, ${card.actual} → ${card.expected}`,
                    `ID карточки ${card.cardId}, ${card.actual} → ${card.expected}`), t)
                details.push(t('decks — ', 'колоды — ') + decks + deckRouteText(note.deckRoute, t))
            }
            if (note.missingTags.length) details.push(t('tags missing from Anki — ', 'теги отсутствуют в Anki — ') +
                describeList(note.missingTags, limit, String, t))
            if (note.extraTags.length) details.push(t('extra Anki tags — ', 'дополнительные теги Anki — ') +
                describeList(note.extraTags, limit, String, t))
            if (!note.complete) details.push(t('some data unavailable', 'часть данных недоступна'))
            return [noteLabel(note.id) + ' · ', note, ...details.map(detail => ' · ' + detail)]
        }, attention, note => kind ? { repair: {kind, id: note.id, sources: [note], fields: kind === 'collision' ? auditCollisionFields(result, note.id) : note.fields.map(field => field.name)} }
            : { differenceId: note.id, differenceRows: notes },
    ), review: 'differences' as const, differenceRows: notes })
    const modelDifferences: SyncAuditResult['differences'] = []
    const unreadableFields: SyncAuditResult['differences'] = []
    const fieldDifferences: SyncAuditResult['differences'] = []
    const collisions: SyncAuditResult['differences'] = []
    const otherDifferences: SyncAuditResult['differences'] = []
    for (const note of result.differences) {
        if (note.model) modelDifferences.push(note)
        else if (note.fields.some(field => field.kind === 'missing')) unreadableFields.push(note)
        else if (auditCollisionFields(result, note.id)) collisions.push(note)
        else if (note.fields.length) fieldDifferences.push(note)
        else otherDifferences.push(note)
    }
    const duplicates = { ...section('duplicateId', result.duplicateIds, (note, limit) =>
        [noteLabel(note.id) + ' · ', ...linkedLocations(note.occurrences, limit, t, true)], true,
        note => ({ repair: {kind: 'duplicateId' as const, id: note.id, sources: note.occurrences} })), review: 'duplicates' as const }
    const only = result.ankiInventoryComplete ? [
        section('obsidianOnly', result.obsidianOnly, (note, limit) =>
            [noteLabel(note.id) + ' · ', ...linkedLocations(note.occurrences, limit, t)], true, note => {
            const source = note.occurrences[0]
            return source ? { source: { ...source, id: note.id }, repairId: note.id } : undefined
        }),
        section('ankiOnly', ankiMarked, describeAnki, true, browseAnki),
        section(t('Anki notes without export markers', 'Записи Anki без меток экспорта'), ankiUnmarked, describeAnki, false, browseAnki),
        section(t('Anki notes with unverified export markers', 'Записи Anki с непроверенными метками экспорта'), ankiUnknown, describeAnki, false, browseAnki),
        section(t('In this Anki deck · Obsidian source unverified', 'В этой колоде Anki · источник в Obsidian не подтверждён'),
            result.unverifiedSourceIds, noteLabel,
            false, id => ({ ankiId: id })),
    ] : []
    const profileExcluded: SyncAuditResult['outsideObsidianScope'] = []
    const profileOutside: SyncAuditResult['outsideObsidianScope'] = []
    const otherDeck: SyncAuditResult['outsideObsidianScope'] = []
    const unknownDeck: SyncAuditResult['outsideObsidianScope'] = []
    const targetsOtherDeck = (source: SyncAuditSource): boolean =>
        source.inExportScope !== false && !!source.assignedDeck && syncAuditDeckKey(source.assignedDeck) !== deckKey
    for (const note of result.outsideObsidianScope) {
        const inside = note.occurrences.some(source => source.inExportScope !== false)
        if (result.folderProfile?.named && !inside) {
            if (note.occurrences.every(source => source.excludedByProfile)) profileExcluded.push(note)
            else profileOutside.push(note)
        } else if (note.occurrences.some(targetsOtherDeck)) otherDeck.push(note)
        else unknownDeck.push(note)
    }
    const describeOutsideScope = (note: SyncAuditResult['outsideObsidianScope'][number], limit: number) =>
        `${noteLabel(note.id)} · ${describeList(note.occurrences, limit, source =>
            describeDeckTarget(source, scopedLocation, t), t)}` + t(` · in Anki — ${result.deck}`, ` · в Anki — ${result.deck}`)
    const openOutsideScope = (note: SyncAuditResult['outsideObsidianScope'][number]) => firstSource(note.occurrences, note.id)
    const deckMismatches = result.ankiInventoryComplete ? [
        section(t('Obsidian targets this deck · absent from it in Anki', 'Для этой колоды в Obsidian · отсутствуют в ней в Anki'), result.outsideAnkiDeck, (note, limit) => {
            const actual = note.actualDecks.length ? describeList(note.actualDecks, limit, String, t)
                : note.deckDetailsComplete ? t('no generated cards', 'нет созданных карточек') : t('card decks unavailable', 'колоды карточек недоступны')
            const partial = note.actualDecks.length && !note.deckDetailsComplete
                ? t(' · some deck details unavailable', ' · часть сведений о колодах недоступна') : ''
            return `${noteLabel(note.id)} · ${describeList(note.occurrences, limit, source =>
                describeDeckTarget(source, location, t), t)}` + t(` · in Anki — ${actual}`, ` · в Anki — ${actual}`) + partial
        }, true, note => firstSource(note.occurrences, note.id,
            note.deckDetailsComplete && note.actualDecks.length === 1 ? note.actualDecks[0] : undefined)),
        section(t('In this Anki deck · Obsidian targets another deck', 'В этой колоде Anki · в Obsidian выбрана другая колода'), otherDeck, describeOutsideScope, true, note => {
            const occurrences = note.occurrences.filter(targetsOtherDeck)
            const targets = new Map(occurrences.map(source => [syncAuditDeckKey(source.assignedDeck!), source.assignedDeck!] as const))
            return firstSource(occurrences, note.id, targets.size === 1 ? targets.values().next().value : undefined)
        }),
        section(t('In this Anki deck · Obsidian target deck unverified', 'В этой колоде Anki · колода в Obsidian не подтверждена'),
            unknownDeck, describeOutsideScope, true, openOutsideScope),
        section(t('In this Anki deck · Obsidian source outside the selected profile', 'В этой колоде Anki · источник вне выбранного профиля папок'),
            profileOutside, describeOutsideScope, false, openOutsideScope),
        section(t('In this Anki deck · Obsidian source excluded by profile', 'В этой колоде Anki · источник исключён профилем папок'),
            profileExcluded, describeOutsideScope, false, openOutsideScope),
    ] : []
    const filteredAction = (card: SyncAuditResult['filteredCards'][number]): IssueAction => card.path
        ? { source: { path: card.path, line: card.line }, ankiId: card.id } : { ankiId: card.id }
    const {readErrors, generalErrors} = auditReadProblems(result, t)
    const readSources = readErrors.length ? auditReadSourceRows(result, new Set(readErrors.map(issue => issue.id))) : undefined
    const formatTitle = 'format'
    const readTitle = 'ankiRead'
    const sections: AuditSection[] = [
        duplicates,
        section('duplicateFirstField', auditFirstFieldDuplicates(result), (row, limit) => row.path
            ? [row.caption ? row.caption + ' · ' : '', ...linkedLocations([{path: row.path, line: row.line}, ...(row.otherSources ?? [])], limit, t)]
            : row.caption ?? '', true,
            row => ({ repair: {kind: 'duplicateFirstField', sources: row.path ? [{path: row.path, line: row.line}, ...(row.otherSources ?? [])] : []} })),
        differenceSection('collision', collisions, 'collision', false),
        differenceSection(t('Different field values', 'Разные значения полей'), fieldDifferences, undefined, false),
        combineSections(differenceSection(formatTitle, modelDifferences, 'format'),
            section(formatTitle, result.unparsedIds.filter(note => note.formatIssue), note =>
                [noteLabel(note.id) + ' · ', note, scopeSuffix(note, t) + ' · ' + exportCardIssueText(note.formatIssue!, t)], true, note => ({ repair: {kind: 'format', id: note.id, sources: [note]} }))),
        combineSections(differenceSection(readTitle, unreadableFields, 'ankiRead'),
            section(readTitle, readErrors, (issue, limit) => {
                const sources = readSources?.get(issue.id)
                const text = noteLabel(issue.id) + ' · ' + issue.message
                return sources?.length ? [text + ' · ', ...linkedLocations(sources, limit, t)] : text
            }, true, issue => ({ repair: {kind: 'ankiRead', id: issue.id, detail: issue.message} }))),
        differenceSection(t('Deck or tag differences', 'Различия колод или тегов'), otherDifferences),
        ...deckMismatches, ...only,
        section(t('Filtered cards with a different home deck', 'Фильтрованные карточки с другой исходной колодой'),
            result.filteredCards.filter(card => card.homeMismatch), card => noteLabel(card.id) +
            t(` · temporary — ${card.filteredDeck} · home differs from ${card.expectedHomeDeck}`,
                ` · временно в ${card.filteredDeck} · исходная колода отличается от ${card.expectedHomeDeck}`),
        true, filteredAction),
        section(t('Obsidian files with unlinked cards', 'Файлы Obsidian с непривязанными карточками'), result.unlinked, (note, limit) => {
            const count = t(`${note.path} · ${note.count} ${note.count === 1 ? 'card' : 'cards'}`, `${note.path} · карточек — ${note.count}`)
            if (!note.lines?.length) return count
            const lines = describeList(note.lines, limit, String, t)
            return count + t(` · ${note.lines.length === 1 ? 'line' : 'lines'} ${lines}`,
                ` · ${note.lines.length === 1 ? 'строка' : 'строки'} ${lines}`)
        }, false, note => ({ source: { path: note.path, line: note.lines?.[0] } })),
        section(t('Deletion commands in Obsidian', 'Команды удаления в Obsidian'), result.pendingDeletions, note =>
            `${noteLabel(note.id)} · ${scopedLocation(note)}`, false, note => ({ source: note })),
        section('marker', result.unparsedIds.filter(note => !note.formatIssue), note =>
            [noteLabel(note.id) + ' · ', note, scopeSuffix(note, t)], true, note => ({ repair: {kind: 'marker', id: note.id, sources: [note]} })),
        section(t('Obsidian audit errors', 'Ошибки проверки в Obsidian'), result.fileErrors, error => `${error.path} · ${auditDiagnostic(error.message, t)}`, true,
            error => /\.md$/i.test(error.path) ? { source: { path: error.path } } : undefined),
        section(t('Anki verification incomplete', 'Проверка данных Anki не завершена'), generalErrors, error => auditDiagnostic(error, t), true),
        section(t('Cards temporarily in filtered decks', 'Карточки временно в фильтрованных колодах'),
            result.filteredCards.filter(card => !card.homeMismatch), card =>
            noteLabel(card.id) + (card.homeDeck ? ` · ${card.homeDeck} → ${card.filteredDeck}`
                : t(` · temporary — ${card.filteredDeck} · home deck unverified`,
                    ` · временно в ${card.filteredDeck} · исходная колода не подтверждена`)), false, filteredAction),
        section(t('Markdown formatting warnings', 'Предупреждения о разметке Markdown'), result.markdownWarnings ?? [], warning =>
            `${sourceLocation(warning, t)} · ${auditDiagnostic(warning.message, t)}`, true, warning => ({ source: warning })),
        section(t('Other Obsidian export decks', 'Другие колоды для экспорта из Obsidian'),
            result.deckAssignments.filter(assignment => syncAuditDeckKey(assignment.deck) !== deckKey),
            assignment => t(`${assignment.deck} · ${assignment.files.length} ${assignment.files.length === 1 ? 'file' : 'files'}`,
                `${assignment.deck} · файлов — ${assignment.files.length}`),
            false, assignment => ({ assignment })),
    ]
    const groups: AuditSection[] = []
    for (const kind of [...recordIssueKinds, 'collision' as const]) {
        const records = sections.find(item => item.title === kind)
        groups.push({ ...(records ?? {count: 0, describe: () => '', attention: true}), issueKind: kind,
            title: issueSettingLabel(kind, t) })
    }
    return [...groups, ...sections.filter(item => !Object.hasOwn(issueKinds, item.title))]
}

function includePausedIssue(sections: AuditSection[], issue: NonNullable<PausedAuditTarget['issue']>, t: UiText): void {
    const index = sections.findIndex(item => item.issueKind === issue.kind)
    if (index < 0 || !issue.id && !issue.path) return
    const group = sections[index]
    for (let i = 0; i < group.count; i++) {
        const action = group.action?.(i)
        if (!action) continue
        if (issue.id !== undefined) {
            const id = 'repair' in action ? action.repair.id : 'ankiId' in action ? action.ankiId
                : 'source' in action ? action.repairId ?? action.source.id : undefined
            if (id === issue.id) return
        } else if (issue.path) {
            const locations = 'repair' in action ? action.repair.sources : 'source' in action ? [action.source] : []
            if (locations?.some(row => row.path === issue.path && row.line === issue.line)) return
        }
    }
    const report = section(group.title, [issue], row => {
        const note = row.id === undefined ? '' : ' · ' + t('Note ID ', 'ID записи ') + row.id
        const parts: (string | SourceLink)[] = [t('Reported by this sync', 'Обнаружено при синхронизации') + note]
        if (row.path) parts.push(' · ', {path: row.path, line: row.line, ...(row.kind === 'marker' && {id: row.id, markerLine: row.line})})
        if (row.detail) parts.push(' · ' + row.detail)
        return parts
    }, issue.kind !== 'collision')
    sections[index] = {...combineSections(group, report), issueKind: issue.kind}
}

function auditIncomplete(result: SyncAuditResult): boolean {
    return !!(result.ankiProfile && 'problem' in result.ankiProfile) ||
        !result.ankiInventoryComplete || !result.vaultInventoryComplete || result.ankiErrors.length > 0
}

function resultNotes(result: SyncAuditResult, t: UiText): string[] {
    const notes: string[] = []
    const profile = result.ankiProfile
    if (profile && 'problem' in profile) {
        const target = profile.expected
            ? t(`Expected Anki profile “${profile.expected}” could not be confirmed.`, `Не удалось подтвердить ожидаемый профиль Anki «${profile.expected}».`)
            : t('The active Anki profile could not be confirmed.', 'Не удалось подтвердить активный профиль Anki.')
        notes.push(`${target} ${auditDiagnostic(profile.problem, t)}`)
    } else if (profile && 'active' in profile && profile.expected && profile.active !== profile.expected) {
        notes.push(t(`Expected Anki profile “${profile.expected}”. This read-only report checked “${profile.active}”.`,
            `Ожидаемый профиль Anki — «${profile.expected}». В режиме чтения проверен профиль «${profile.active}».`))
    }
    if (result.ankiDeckExists === false) notes.push(t(`Anki returned no deck named “${result.deck}”.`, `В Anki не найдена колода «${result.deck}».`))
    if (!result.ankiInventoryComplete) {
        notes.push(t('Deck membership could not be confirmed. Missing-note lists are hidden until the Anki inventory can be read.',
            'Не удалось подтвердить состав колоды. Списки отсутствующих записей появятся, когда плагин сможет прочитать данные Anki.'))
    } else if (result.ankiErrors.length || !result.vaultInventoryComplete) {
        notes.push(t('The audit is incomplete. Results cover the data that could be read.',
            'Проверка неполная. Отчёт содержит данные, которые удалось прочитать.'))
    }
    if (result.ankiInventoryComplete && !result.vaultInventoryComplete) {
        notes.push(t('Some Obsidian files could not be checked. Anki notes with unverified sources are listed separately.',
            'Часть файлов Obsidian не удалось проверить. Записи Anki с неподтверждёнными источниками вынесены в отдельный список.'))
    }
    return notes
}

function auditDescriptionText(value: AuditDescription, t: UiText): string {
    return typeof value === 'string' ? value : value.map(part => typeof part === 'string' ? part : sourceLocation(part, t)).join('')
}

const auditPlural = new Intl.PluralRules('ru')

function issueCountLabel(count: number, t: UiText): string {
    const form = auditPlural.select(count)
    const russian = form === 'one' ? `Найдена ${count} ошибка` : form === 'few' ? `Найдены ${count} ошибки` : `Найдено ${count} ошибок`
    return t(`${count} sync ${count === 1 ? 'issue' : 'issues'} found`, russian)
}

function markdownText(value: string): string {
    return value.replace(/[\r\n]+/g, ' ').replace(/[\\`*_{}[\]()<>#+!|]/g, '\\$&')
}

export function formatSyncAuditMarkdown(result: SyncAuditResult, exportIncomplete = false, exportedScope?: string, t: UiText = englishUi): string {
    const startedAt = new Date(result.startedAt).toLocaleString(t('en-GB', 'ru-RU'))
    const lines = [
        reportFrontmatter,
        `# ${auditTitle(t)}`,
        '',
        t('Vault — ', 'Хранилище — ') + markdownText(result.vaultName),
        markdownText(auditModeDescription(t, exportedScope)),
        ...(result.folderProfile ? [markdownText(folderProfileDescription(result.folderProfile, t))] : []),
        markdownText(ankiProfileDescription(result, t)),
        t(`Anki check started — ${startedAt}`, `Начало проверки Anki — ${startedAt}`),
        '',
        markdownText(scopeDescription(result.deck, t)),
        '',
        ...(exportIncomplete ? ['> ' + exportIncompleteMessage(t)] : []),
        ...resultNotes(result, t).map(note => '> ' + markdownText(note)),
        '',
        ...summaryLines(result, t).map(line => '- ' + markdownText(line)),
    ]
    for (const item of resultSections(result, t)) {
        lines.push('', `## ${item.title} · ${item.count}`, '')
        for (let index = 0; index < item.count; index++) {
            const value = item.describe(index, Infinity)
            const text = auditDescriptionText(value, t)
            lines.push('- ' + markdownText(text))
            const action = item.action?.(index)
            if (action && 'assignment' in action) {
                for (const file of action.assignment.files) lines.push('  - ' + markdownText(deckFileText(file, t)))
            }
        }
    }
    return lines.join('\n') + '\n'
}

function localReportStamp(date: Date): string {
    const pad = (part: number) => String(part).padStart(2, '0')
    const day = [date.getFullYear(), pad(date.getMonth() + 1), pad(date.getDate())].join('-')
    const time = [date.getHours(), date.getMinutes(), date.getSeconds()].map(pad).join('-')
    return `${day} ${time}`
}

async function saveReport(app: App, result: SyncAuditResult, exportIncomplete: boolean, exportedScope: string | undefined, t: UiText): Promise<TFile> {
    const stem = reportPrefix + localReportStamp(new Date())
    const markdown = formatSyncAuditMarkdown(result, exportIncomplete, exportedScope, t)
    for (let suffix = 1; ; suffix++) {
        const path = `${stem}${suffix === 1 ? '' : ` (${suffix})`}.md`
        if (app.vault.getAbstractFileByPath(path)) continue
        try {
            return await app.vault.create(path, markdown)
        } catch (error) {
            if (!app.vault.getAbstractFileByPath(path)) throw error
        }
    }
}

const phaseLabels = {
    vault: ['Reading Markdown in Obsidian', 'Чтение Markdown в Obsidian'],
    ids: ['Reading Anki inventory', 'Чтение списка записей Anki'],
    details: ['Reading Anki fields and tags', 'Чтение полей и тегов Anki'],
    decks: ['Checking card decks', 'Проверка колод карточек'],
} as const

export interface CompletedSyncAuditContext {
    decks: readonly (string | undefined)[]
    profile: string
    scopeSignature: string
}

type AuditTarget = Pick<CompletedSyncAuditContext, 'profile' | 'scopeSignature'>

export type PausedAuditDecision = 'continue' | 'recheck' | 'stop' | 'back'
export interface PausedAuditTarget extends AuditTarget {
    read?: typeof withFastScanReadLock
    issue?: { kind: SyncIssueKind; id?: number; path?: string; line?: number; detail?: string }
}

interface PausedAudit {
    target?: PausedAuditTarget
    complete: (decision: PausedAuditDecision) => void
}

interface AuditOpening {
    paused?: PausedAudit
    target?: AuditTarget
    repair?: ExportRepairTarget
    snapshot?: SyncAuditResult
    chooseMode?: boolean
    exportIncomplete?: boolean
    exportedScope?: string
}

interface AuditPlan {
    deck: string
    folderScope: NonNullable<SyncAuditResult['folderProfile']>
    scopeSignature: string
    expectedProfile?: string
    profileLocked: boolean
    bidirectional: boolean
}

interface AuditRun {
    deck?: string
    scopeSignature?: string
    pendingExport?: AuditPlan & { runProfile?: string }
    afterExport?: AuditPlan & { profile: string }
}

class SyncAuditModal extends ReviewModal {
    private readonly plugin: MyPlugin
    private readonly auditScope: VaultSyncAuditScope
    private readonly t: UiText
    private snapshot?: SyncAuditResult
    private renderedSnapshot?: SyncAuditResult
    private readonly target?: AuditTarget
    private readonly paused?: PausedAudit
    private leaving: PausedAuditDecision = 'back'
    private repaired = false
    private readonly chooseMode: boolean
    private repair?: ExportRepairTarget
    private choice?: AuditPlan
    private exportIncomplete: boolean
    private exportedScope?: string
    private readonly abort = new AbortController()
    private closed = false
    private running = false
    private requestExportStop?: () => void
    private issueSearch = ''
    private returnRow?: AuditReturnRow
    private returnFocus?: HTMLElement

    constructor(plugin: MyPlugin, auditScope: VaultSyncAuditScope, opening: AuditOpening) {
        super(plugin.app)
        this.plugin = plugin
        this.auditScope = auditScope
        this.t = uiFor(plugin.settings)
        this.snapshot = opening.snapshot
        this.paused = opening.paused
        this.repair = opening.repair
        this.target = opening.target
        this.chooseMode = opening.chooseMode === true
        this.exportIncomplete = opening.exportIncomplete === true
        this.exportedScope = opening.exportedScope
    }

    protected get guardTabClose(): boolean {
        return this.requestExportStop !== undefined
    }

    onOpen(): void {
        if (this.resumingReview) return
        this.titleEl.setText(auditTitle(this.t))
        this.modalEl.classList.add('rudonium-modal-50rem', 'rudonium-audit-window')
        installModalLayout(this, this.t)
        const snapshot = this.snapshot
        this.snapshot = undefined
        if (snapshot) this.showResult(snapshot)
        else if (this.chooseMode) this.showModeChoice()
        else void this.run()
    }

    close(): void {
        if (this.requestExportStop) this.requestExportStop()
        else super.close()
    }

    closeForReplacement(): void { super.close() }

    protected releaseReview(): void {
        this.closed = true
        this.renderedSnapshot = undefined
        this.choice = undefined
        this.abort.abort()
        if (openAudits.get(this.plugin) === this) openAudits.delete(this.plugin)
        this.contentEl.empty()
        if (!this.running) this.paused?.complete(this.repaired && this.leaving === 'back' ? 'recheck' : this.leaving)
    }

    private readDeck(): string {
        const deck = typeof this.auditScope === 'object' ? this.auditScope.deck : this.plugin.settings.Defaults.Deck
        if (typeof deck !== 'string' || !deck.trim()) throw new Error(this.t('Choose a deck in Defaults → Deck and retry.',
            'Укажите колоду по умолчанию в настройках и повторите проверку.'))
        return deck
    }

    private readPlan(): AuditPlan {
        const deck = this.readDeck()
        const folderScope = resolveSyncScope(this.plugin)
        return {
            deck,
            folderScope: { label: folderScope.label, files: folderScope.paths.size, named: !!folderScope.profileId },
            scopeSignature: folderScope.signature,
            expectedProfile: expectedAnkiProfile(this.plugin),
            profileLocked: isAnkiProfileLockEnabled(this.plugin),
            bidirectional: this.plugin.settings.BIDIRECTIONAL_SYNC === true,
        }
    }

    private showAlert(text: string): void {
        const alert = this.contentEl.createEl('p', { text, attr: { role: 'alert' } })
        alert.classList.add('rudonium-text-error')
    }

    private exitButton(container: HTMLElement, label: string): HTMLButtonElement {
        container.classList.add('rudonium-dialog-footer')
        if (this.paused) {
            const t = this.t
            const stop = container.createEl('button', {text: t('Stop sync', 'Остановить синхронизацию'), attr: {type: 'button'}})
            stop.onclick = () => { this.leaving = 'stop'; this.close() }
            const next = container.createEl('button', {text: t('Continue sync', 'Продолжить синхронизацию'), cls: 'mod-cta',
                attr: {type: 'button'}})
            next.onclick = () => { this.leaving = this.repaired ? 'recheck' : 'continue'; this.close() }
            this.modalEl.querySelector?.('.modal-close-button')?.setAttribute('aria-label',
                t('Return to the sync issue', 'Вернуться к плашке ошибки'))
            return next
        }
        const button = container.createEl('button', { text: label, attr: { type: 'button', 'data-rudonium-close-action': 'true' } })
        button.onclick = () => this.close()
        this.modalEl.querySelector?.('.modal-close-button')?.setAttribute('aria-label', label)
        return button
    }

    private addProfileSettingsButton(container: HTMLElement): void {
        container.createEl('button', { text: this.t('Open Profile Settings', 'Открыть настройки профиля') }).onclick = () => {
            this.close()
            openAnkiProfileSettings(this.plugin)
        }
    }

    private showModeChoice(reason?: string): void {
        if (this.closed) return
        const t = this.t
        this.choice = undefined
        this.titleEl.setText(auditTitle(t))
        this.contentEl.empty()
        if (reason) this.showAlert(reason)
        let plan: AuditPlan
        try {
            plan = this.readPlan()
        } catch (error) {
            this.showAlert(error instanceof Error ? error.message : String(error))
            const buttons = this.contentEl.createDiv({ cls: 'modal-button-container' })
            buttons.createEl('button', { text: t('Retry', 'Повторить'), cls: 'mod-cta' }).onclick = () => this.showModeChoice()
            this.exitButton(buttons, t('Close', 'Закрыть'))
            return
        }
        this.choice = plan
        this.contentEl.createEl('h3', { text: t('Audit Scope', 'Что будет проверено') })
        this.contentEl.createEl('p', { text: scopeDescription(plan.deck, t) }).classList.add('rudonium-wrap-anywhere')
        this.contentEl.createEl('h3', { text: t('Export Scope', 'Что будет экспортировано') })
        this.contentEl.createEl('p', { text: folderProfileDescription(plan.folderScope, t) }).classList.add('rudonium-wrap-anywhere')
        this.contentEl.createEl('p', {
            text: t('If you choose export, it runs for this folder scope before the audit and may update other decks targeted by those files. Explicit DELETE commands can remove notes in Anki.',
                'Если выбрать экспорт, он обработает файлы выбранного профиля до начала проверки. Эти файлы могут обновить другие колоды. Явные команды DELETE могут удалить записи в Anki.'),
        })
        const expected = plan.expectedProfile ?? t('Unconfigured', 'Не выбран')
        const profileHint = plan.profileLocked
            ? t(`Expected Anki profile — ${expected}`, `Ожидаемый профиль Anki — ${expected}`)
            : t('Anki profile — currently open in Anki', 'Профиль Anki — открытый в Anki')
        this.contentEl.createEl('p', { text: profileHint }).classList.add('rudonium-wrap-anywhere')
        const missingBinding = plan.profileLocked && !plan.expectedProfile
        if (plan.bidirectional) this.contentEl.createEl('p', { text: t('Export from this screen is unavailable while Bidirectional Sync is enabled.',
            'При включённой двусторонней синхронизации в этом окне доступна проверка без записи.') })
        else if (missingBinding) this.contentEl.createEl('p', { text: t('Open Profile Settings to enable export.',
            'Выберите профиль Anki, чтобы использовать экспорт.') })
        const read = t('Check Deck Without Writing', 'Проверить без записи')
        const write = t('Export Folder Profile, Then Audit Deck', 'Экспортировать и проверить колоду')
        const label = this.contentEl.createEl('label', { text: t('Audit mode ', 'Режим проверки ') })
        const mode = label.createEl('select')
        mode.createEl('option', { value: 'audit', text: read })
        const withExport = mode.createEl('option', { value: 'export', text: write })
        withExport.disabled = plan.bidirectional || missingBinding
        mode.value = 'audit'
        if (missingBinding) this.addProfileSettingsButton(this.contentEl)
        const buttons = this.contentEl.createDiv({ cls: 'modal-button-container' })
        const start = buttons.createEl('button', { text: read, cls: 'mod-cta' })
        const writes = () => mode.value === 'export' && !withExport.disabled
        mode.onchange = () => start.setText(writes() ? write : read)
        start.onclick = () => {
            if (this.choice === plan) this.confirmPlan(plan, writes())
        }
        this.exitButton(buttons, t('Cancel', 'Отмена'))
        start.focus()
    }

    private confirmPlan(plan: AuditPlan, write: boolean, runProfile?: string): void {
        if (this.closed || this.running) return
        let current: AuditPlan
        try {
            current = this.readPlan()
        } catch (error) {
            this.showModeChoice(error instanceof Error ? error.message : String(error))
            return
        }
        if (current.deck !== plan.deck || current.scopeSignature !== plan.scopeSignature ||
            current.folderScope.files !== plan.folderScope.files || current.expectedProfile !== plan.expectedProfile ||
            current.profileLocked !== plan.profileLocked || current.bidirectional !== plan.bidirectional ||
            (write && ((current.profileLocked && !current.expectedProfile) || current.bidirectional))) {
            this.showModeChoice(this.t('The audit deck, export scope or sync settings changed. Review the current scopes and choose again.',
                'Колода, область экспорта или настройки синхронизации изменились. Сверьте их и выберите действие заново.'))
            return
        }
        this.choice = undefined
        this.exportIncomplete = false
        void this.run({ deck: current.deck, scopeSignature: current.scopeSignature,
            pendingExport: write ? { ...current, runProfile } : undefined })
    }

    private showExportWarning(container: HTMLElement): void {
        container.createEl('p', { text: exportIncompleteMessage(this.t), cls: 'mod-warning' })
    }

    private showProfileBlocked(plan: AuditPlan, problem?: AnkiProfileError, runProfile?: string): void {
        const t = this.t
        this.contentEl.empty()
        const heading = t('The export stopped because the Anki profile could not be verified.',
            'Экспорт остановлен, потому что профиль Anki не удалось подтвердить.')
        const advice = problem ? t(problem.message, profileProblemText(problem, t)) : heading
        this.showAlert(advice)
        if (problem?.reason === 'mismatch' && problem.expected && problem.actual) {
            this.contentEl.createEl('p', {
                text: t(`Expected — ${problem.expected} · Active — ${problem.actual}`,
                    `Ожидаемый профиль — ${problem.expected} · Активный профиль — ${problem.actual}`),
            }).classList.add('rudonium-wrap-anywhere')
        }
        this.showExportWarning(this.contentEl)
        const buttons = this.contentEl.createDiv({ cls: 'modal-button-container' })
        buttons.classList.add('rudonium-wrap-controls')
        buttons.createEl('button', { text: t('Check Again and Export', 'Проверить профиль и экспортировать') }).onclick = () =>
            this.confirmPlan(plan, true, runProfile)
        buttons.createEl('button', { text: t('Run Read-Only Audit', 'Проверить без записи'), cls: 'mod-cta' }).onclick = () => { void this.run({ deck: plan.deck }) }
        this.addProfileSettingsButton(buttons)
        this.exitButton(buttons, t('Close', 'Закрыть'))
    }

    private async run(options: AuditRun = {}): Promise<void> {
        if (this.closed || this.running) return
        const t = this.t
        this.running = true
        this.renderedSnapshot = undefined
        this.contentEl.empty()
        let { deck, pendingExport, afterExport } = options
        this.exportedScope = afterExport && folderProfileLabel(afterExport.folderScope, t)
        const scopeHint = this.contentEl.createEl('p')
        const status = this.contentEl.createEl('p', { text: t('Starting audit…', 'Начинаю проверку…') })
        status.setAttribute('role', 'status')
        const progress = this.contentEl.createEl('progress')
        progress.setAttribute('aria-label', t('Audit progress', 'Ход проверки'))
        const commands = this.contentEl.createDiv({ cls: 'modal-button-container' })
        const stopLabel = t('Stop after the current batch', 'Остановить после текущего пакета')
        const cancelLabel = t('Cancel check', 'Отменить проверку')
        const stop = this.exitButton(commands, pendingExport ? stopLabel : cancelLabel)
        let confirmed = 0
        let requested = false
        if (pendingExport) this.requestExportStop = () => {
            if (requested) return
            requested = true
            stop.disabled = true
            status.setText(t('Stopping after the current batch…', 'Остановка после текущего пакета…'))
            this.abort.abort()
        }
        const finishStoppedExport = (outcome: 'completed' | 'stopped' | 'failed') => {
            const label = outcome === 'completed' ? t('Export finished.', 'Экспорт завершён.')
                : outcome === 'failed' ? t('Export failed.', 'Экспорт завершился с ошибкой.') : t('Export stopped.', 'Экспорт остановлен.')
            const message = label + ' ' + t(`Confirmed files: ${confirmed}.`, `Подтверждено файлов: ${confirmed}.`)
            const kind = outcome === 'completed' ? 'success' : outcome === 'failed' ? 'error' : 'warning'
            if (this.closed) { showStatusNotice(message, t, kind); return }
            this.contentEl.empty()
            const receipt = this.contentEl.createDiv({ cls: 'rudonium-status-row', attr: { role: 'status' } })
            addStatusIcon(receipt, kind)
            receipt.createSpan({ text: message })
            this.exitButton(this.contentEl.createDiv({ cls: 'modal-button-container' }), t('Close', 'Закрыть')).focus()
        }

        try {
            deck ??= this.readDeck()
            this.titleEl.setText(`${auditTitle(t)} · ${deck}`)
            scopeHint.setText(scopeDescription(deck, t))
            const scopeSignature = this.target?.scopeSignature ?? options.scopeSignature ?? afterExport?.scopeSignature ?? this.repair?.scopeSignature ?? syncScopeSignature(this.plugin.settings)
            if (pendingExport) {
                const plan = pendingExport
                pendingExport = undefined
                this.exportIncomplete = true
                const hint = this.contentEl.createEl('p', { text: folderProfileDescription(plan.folderScope, t) +
                    t('. Export is running before this deck is checked. Closing stops it after the current batch.',
                        '. Идёт экспорт перед проверкой колоды. Если закрыть окно, он остановится после текущей группы файлов.') })
                this.contentEl.insertBefore(hint, commands)
                let profile = plan.runProfile ?? plan.expectedProfile
                if (profile === undefined) {
                    try {
                        profile = await requireExpectedAnkiProfile(this.plugin, undefined, this.abort.signal)
                    } catch (error) {
                        if (requested) { finishStoppedExport('stopped'); return }
                        if (this.closed) return
                        if (!(error instanceof AnkiProfileError)) throw error
                        this.showProfileBlocked(plan, error)
                        return
                    }
                }
                if (requested) { finishStoppedExport('stopped'); return }
                if (this.closed) return
                let profileProblem: AnkiProfileError | undefined
                const outcome = await scanVaultFast(this.plugin, true, false, undefined, undefined, {
                    signal: this.abort.signal,
                    scopeSignature,
                    onProfileBlocked: error => { profileProblem = error },
                    onStopped: update => { confirmed = update.confirmed },
                    onProgress: update => {
                        confirmed = update.confirmed
                        if (this.closed || requested) return
                        status.setText(t(`Export to Anki · ${update.stage}`, `Экспорт в Anki · ${update.stage}`))
                        if (update.total > 0) {
                            progress.max = update.total
                            progress.value = Math.min(update.confirmed, update.total)
                        }
                    },
                }, undefined, profile)
                this.requestExportStop = undefined
                if (requested || this.closed || outcome === 'stopped') {
                    finishStoppedExport(outcome === 'completed' || outcome === 'failed' ? outcome : 'stopped')
                    return
                }
                if (outcome === 'busy') {
                    pendingExport = { ...plan, runProfile: profile }
                    this.exportIncomplete = false
                    throw new Error(t('An export or cache reset is already running. Retry when it finishes.',
                        'Уже выполняется экспорт или сброс кэша. Повторите попытку после завершения.'))
                }
                if (outcome === 'blocked-profile') {
                    this.showProfileBlocked(plan, profileProblem, profile)
                    return
                }
                afterExport = { ...plan, profile }
                this.exportedScope = folderProfileLabel(plan.folderScope, t)
                this.exportIncomplete = outcome !== 'completed'
                hint.remove()
                progress.removeAttribute('value')
                status.setText(t('Starting audit…', 'Начинаю проверку…'))
            }
            if (!this.paused) stop.setText(cancelLabel)
            if (!this.paused) this.modalEl.querySelector?.('.modal-close-button')?.setAttribute('aria-label', cancelLabel)
            const result = await auditPluginSync(this.plugin, update => {
                if (this.closed) return
                const hasTotal = update.total > 0
                const phase = phaseLabels[update.phase]
                status.setText(t(phase[0], phase[1]) +
                    (hasTotal ? t(` · ${update.completed} of ${update.total}`, ` · ${update.completed} из ${update.total}`) : '…'))
                if (hasTotal) {
                    progress.max = update.total
                    progress.value = Math.min(update.completed, update.total)
                } else {
                    progress.removeAttribute('value')
                }
            }, this.abort.signal, { deck }, scopeSignature, this.target ?? (this.repair?.profile ? { profile: this.repair.profile } : afterExport && { profile: afterExport.profile }), this.paused?.target?.read)
            resultScopeSignatures.set(result, scopeSignature)
            if (this.closed) return
            const target = this.repair
            this.repair = undefined
            if (target) {
                const group = result.obsidianOnly.find(group => group.id === target.id)
                if (this.canRepair(result) && group?.occurrences.length === 1 && group.occurrences[0].path === target.path) {
                    this.showResult(result)
                    this.reviewRepairs({ ...result, obsidianOnly: [group] }, target.id)
                    return
                }
            }
            this.showResult(result)
            if (target) this.showAlert(t(`Could not confirm missing ID ${target.id} at ${target.path}. Check the current results.`,
                `Не удалось подтвердить отсутствие ID ${target.id} для файла ${target.path}. Проверьте текущие результаты.`))
        } catch (error) {
            if (requested) { finishStoppedExport(error instanceof Error && error.name === 'AbortError' ? 'stopped' : 'failed'); return }
            if (this.closed) return
            this.contentEl.empty()
            console.warn('[Export to Anki] Ошибка аудита', error)
            this.showAlert(t('The audit stopped. ', 'Проверка остановлена. ') + auditDiagnostic(error instanceof Error ? error.message : String(error), t))
            if (this.exportIncomplete) this.showExportWarning(this.contentEl)
            const buttons = this.contentEl.createDiv({ cls: 'modal-button-container' })
            buttons.classList.add('rudonium-wrap-controls')
            buttons.createEl('button', { text: t('Retry', 'Повторить'), cls: 'mod-cta' }).onclick = () => {
                if (pendingExport) this.confirmPlan(pendingExport, true, pendingExport.runProfile)
                else void this.run({ deck, afterExport })
            }
            if (afterExport || this.exportIncomplete) {
                buttons.createEl('button', { text: t('Run Read-Only Audit', 'Проверить без записи') }).onclick = () => { void this.run({ deck }) }
            }
            this.exitButton(buttons, t('Close', 'Закрыть'))
        } finally {
            this.requestExportStop = undefined
            this.running = false
            if (this.closed) this.paused?.complete(this.repaired && this.leaving === 'back' ? 'recheck' : this.leaving)
        }
    }

    private async recheckFrom(deck: string, row?: AuditReturnRow, repaired = false): Promise<void> {
        if (this.closed || this.running) return
        if (repaired) this.repaired = true
        this.returnRow = row
        try {
            await this.run({ deck })
            if (!this.closed) this.returnFocus?.focus()
        } finally {
            this.returnRow = undefined
            this.returnFocus = undefined
        }
    }

    private reviewDifferences(result: SyncAuditResult, initialId?: number, notes = result.differences,
        row?: AuditReturnRow, trigger?: HTMLButtonElement): void {
        openSyncDifferenceReview(this.app, notes, () => { void this.recheckFrom(result.deck, row) }, initialId,
            () => { if (!this.closed) trigger?.focus() }, result.ankiProfile, this.t, this.plugin.settings.Syntax, this)
    }

    private reviewDuplicate(id: number): void {
        openDuplicateIdReview(this.plugin, id, this)
    }

    private canRepair(result: SyncAuditResult): boolean {
        const profile = result.ankiProfile
        return !this.paused && result.obsidianOnly.length > 0 && result.ankiInventoryComplete && result.vaultInventoryComplete &&
            !!profile && 'active' in profile && (!profile.expected || profile.active === profile.expected)
    }

    private reviewRepairs(result: SyncAuditResult, id?: number, trigger?: HTMLElement): void {
        if (!this.canRepair(result)) return
        openAuditRepair(this.plugin, result, () => { if (!this.closed) void this.recheckFrom(result.deck, undefined, true) }, id,
            () => {
                if (this.closed) return
                if (trigger) trigger.focus()
                else { this.titleEl.setAttribute('tabindex', '-1'); this.titleEl.focus() }
            }, this)
    }

    private async openSource(source: SourceLink, trigger: HTMLElement): Promise<void> {
        try {
            await openAuditSource(this.app, source, { modal: this, isClosed: () => this.closed,
                returnAction: { label: this.t('Return to audit', 'Вернуться к аудиту'), trigger } }, this.t, this.plugin.settings.Syntax)
        } catch (error) {
            showStatusNotice(error instanceof Error ? error.message : String(error), this.t, 'error')
        }
    }

    private sourceLink(container: HTMLElement, source: SourceLink, compact = false): void {
        const full = sourceLocation(source, this.t)
        const split = compact ? source.path.lastIndexOf('/') + 1 : 0
        const part = split ? container.createSpan({cls: 'rudonium-audit-short-path'}) : container
        const link = part.createEl('a', { cls: 'rudonium-audit-source-link',
            text: split ? sourceLocation({...source, path: source.path.slice(split)}, this.t) : full,
            attr: { href: '#', 'aria-label': full } })
        if (split) part.createSpan({cls: 'rudonium-audit-source-folder', text: source.path.slice(0, split)})
        let opening = false
        link.onclick = async event => {
            event.preventDefault()
            if (opening || this.closed) return
            opening = true
            try { await this.openSource(source, link) }
            finally { opening = false }
        }
    }

    private markerPreview(actions: HTMLElement, row: HTMLElement, source: SourceLink, id: number): void {
        const show = this.t('View marker', 'Посмотреть маркер')
        const hide = this.t('Hide marker', 'Скрыть маркер')
        const button = actions.createEl('button', {text: show, attr: {'aria-expanded': 'false'}})
        const excerpt = row.createEl('pre', {cls: 'rudonium-audit-marker-excerpt', attr: {role: 'status'}})
        excerpt.hidden = true
        button.onclick = async () => {
            if (button.disabled || this.closed) return
            const opening = excerpt.hidden
            excerpt.hidden = !opening
            button.setAttribute('aria-expanded', String(opening))
            button.setText(opening ? hide : show)
            if (!opening) return
            button.disabled = true
            excerpt.setText(this.t('Reading Markdown…', 'Читаю Markdown…'))
            try {
                excerpt.setText(await readAuditMarkerExcerpt(this.plugin, source, id))
            } catch {
                excerpt.setText(this.t('Could not confirm the marker at this location. Recheck the file.',
                    'Не удалось подтвердить маркер в этом месте. Проверьте файл повторно.'))
            } finally { button.disabled = false }
        }
    }

    private sourceButton(container: HTMLElement, source: SourceLink): void {
        const t = this.t
        const button = container.createEl('button', {
            text: t('Open in Obsidian', 'Открыть в Obsidian'),
            attr: { 'aria-description': sourceLocation(source, t) },
        })
        button.onclick = async () => {
            button.disabled = true
            try {
                await this.openSource(source, button)
            } finally {
                button.disabled = false
            }
        }
    }

    private ankiButton(container: HTMLElement, id: number, auditProfile: SyncAuditAnkiProfile | undefined): void {
        const t = this.t
        const label = t('Open in Anki', 'Открыть в Anki')
        const button = container.createEl('button', {
            text: label,
            attr: { 'aria-label': t(`Open Anki note ${id}`, `Открыть запись Anki ${id}`) },
        })
        button.onclick = async () => {
            button.disabled = true
            button.setText(t('Opening Anki…', 'Открываю Anki…'))
            try {
                await openAuditAnkiNote(id, auditProfile, t)
            } catch (error) {
                showStatusNotice(error instanceof Error ? error.message : String(error), this.t, 'error')
            } finally {
                button.setText(label)
                button.disabled = false
            }
        }
    }

    private repairButton(container: HTMLElement, result: SyncAuditResult, request: SyncIssueRepairRequest, row?: AuditReturnRow): void {
        const profile = result.ankiProfile
        if (this.paused || !profile || !('active' in profile) || (profile.expected && profile.active !== profile.expected)) return
        const signature = resultScopeSignatures.get(result)
        const verify = async () => {
            await requireExpectedAnkiProfile(this.plugin, profile.active)
            if (signature !== syncScopeSignature(this.plugin.settings)) {
                throw new Error(this.t('The folder profile changed. Check this deck again.', 'Профиль папок изменился. Проверьте колоду повторно.'))
            }
        }
        const button = container.createEl('button', {text: request.primary
            ? issuePrimaryLabel(request.kind, this.t) : issueReviewLabel(request.kind, this.t), cls: 'mod-cta'})
        button.onclick = () => {
            if (button.disabled) return
            button.disabled = true
            const run = async () => {
                await verify()
                if (this.closed) return
                const id = request.id
                const answer = await openSyncIssueRepair(this.plugin, {...request, origin: 'audit', profile: profile.active, signal: this.abort.signal, deck: result.deck,
                    withWriteLock: action => withFastScanReadLock(this.plugin, async () => { await verify(); await action() }),
                    restore: request.kind === 'ankiOnly' && id !== undefined && result.vaultInventoryComplete && result.ankiInventoryComplete
                        ? (targetProfile, restored, repairSignal, dismissed, parent, edits) => openAnkiSourceRestore(this.plugin, id, targetProfile, result.deck, restored, undefined, repairSignal, dismissed, parent, edits) : undefined }, this)
                if (answer === 'fixed') await this.recheckFrom(result.deck, row, true)
            }
            void run().catch(error => showStatusNotice(error instanceof Error ? error.message : String(error), this.t, 'error')).finally(() => {
                button.disabled = false
                if (!this.closed && button.isConnected) button.focus()
            })
        }
    }

    private addIssueAction(container: HTMLElement, result: SyncAuditResult, action: IssueAction, row?: AuditReturnRow): void {
        if ('repair' in action) {
            this.repairButton(container, result, action.repair, row)
            return
        }
        if ('source' in action) {
            if (action.repairId === undefined) this.sourceButton(container, action.source)
            if (action.ankiId !== undefined) this.ankiButton(container, action.ankiId, result.ankiProfile)
            if (action.auditDeck !== undefined) this.checkDeckButton(container, action.auditDeck)
            if (action.repairId !== undefined && this.canRepair(result)) {
                this.repairButton(container, result, {kind: 'obsidianOnly', id: action.repairId, sources: [action.source]}, row)
            }
        } else if ('ankiId' in action) {
            this.ankiButton(container, action.ankiId, result.ankiProfile)
            const profile = result.ankiProfile
            if (action.restoreSource && result.vaultInventoryComplete && result.ankiInventoryComplete && profile && 'active' in profile) {
                this.repairButton(container, result, {kind: 'ankiOnly', id: action.ankiId}, row)
            }
        } else {
            const t = this.t
            if ('duplicateId' in action && this.paused) return
            const compare = 'differenceId' in action
            const noteId = compare ? action.differenceId : action.duplicateId
            const text = compare ? t('Compare Fields', 'Сравнить поля') : t('Review Duplicate', 'Посмотреть повторение')
            const button = container.createEl('button', {
                text,
                attr: { 'aria-description': t(`Review note ${noteId}`, `Посмотреть запись ${noteId}`) },
            })
            button.onclick = () => {
                if ('differenceId' in action) this.reviewDifferences(result, action.differenceId, action.differenceRows, row, button)
                else this.reviewDuplicate(action.duplicateId)
            }
        }
    }

    private checkDeckButton(container: HTMLElement, deck: string): void {
        if (this.paused) return
        container.createEl('button', { text: this.t('Check This Deck', 'Проверить эту колоду'), attr: { 'aria-description': deck } }).onclick = () => {
            this.close()
            showAuditModal(this.plugin, { deck }, { target: this.target })
        }
    }

    private addRowAction(row: HTMLElement, result: SyncAuditResult, action: RowAction, section: string, index: number): void {
        if ('assignment' in action) {
            const t = this.t
            const { deck, files } = action.assignment
            this.checkDeckButton(row, deck)
            const details = row.createEl('details')
            details.createEl('summary', { text: t('Source Files', 'Исходные файлы') })
            const list = details.createEl('ul')
            let shown = 0
            const more = details.createEl('button')
            const appendFiles = (count: number) => {
                const end = Math.min(files.length, shown + count)
                for (; shown < end; shown++) {
                    const file = files[shown]
                    const item = list.createEl('li', { text: deckFileText(file, t) })
                    this.sourceButton(item, file)
                }
                more.hidden = shown === files.length
                if (!more.hidden) {
                    const count = Math.min(moreRows, files.length - shown)
                    more.setText(t(`Show ${count} more files`, `Показать ещё файлы (+${count})`))
                }
            }
            more.onclick = () => appendFiles(moreRows)
            details.ontoggle = () => {
                if (details.open && !shown) appendFiles(previewRows)
            }
        } else {
            const buttons = row.createDiv()
            buttons.classList.add('rudonium-sync-audit-buttons')
            this.addIssueAction(buttons, result, action, {section, index})
        }
    }

    private showSection(result: SyncAuditResult, item: AuditSection, open: boolean, parent: HTMLElement, matches?: readonly number[]): void {
        const t = this.t
        const count = matches?.length ?? item.count
        const restoreIndex = this.returnRow?.section === item.title ? this.returnRow.index : undefined
        const restorePosition = matches && restoreIndex !== undefined ? matches.indexOf(restoreIndex) : restoreIndex
        const category = auditPlural.select(count)
        const caption = item.issueKind ? t(`${count} ${count === 1 ? 'record' : 'records'}`,
            `${count} ${category === 'one' ? 'запись' : category === 'few' ? 'записи' : 'записей'}`) : String(count)
        const details = parent.createEl('details', {cls: 'rudonium-audit-section'})
        const heading = details.createEl('summary', {text: item.title})
        heading.createSpan({text: caption, cls: 'rudonium-audit-count'})
        if (restoreIndex !== undefined) this.returnFocus = heading
        details.open = open || restoreIndex !== undefined
        details.classList.add('rudonium-sync-audit-details')
        const renderRows = () => {
            if (!details.open) return
            details.ontoggle = null
            if (item.review === 'duplicates' && !this.paused && !matches) {
                details.createEl('button', { text: t('Review Duplicates', 'Посмотреть повторения') }).onclick = () => this.reviewDuplicate(result.duplicateIds[0].id)
            } else if (item.review === 'differences' && !matches) {
                const review = details.createEl('button', { text: t('Review Differences', 'Посмотреть различия') })
                review.onclick = () => this.reviewDifferences(result, undefined, item.differenceRows, { section: item.title, index: -1 }, review)
            }
            const preview = details.createEl(item.issueKind ? 'ol' : 'ul')
            let shown = 0
            const appendRows = (batch: number) => {
                const end = Math.min(shown + batch, count)
                for (; shown < end; shown++) {
                    const index = matches?.[shown] ?? shown
                    const row = preview.createEl('li', { cls: item.attention ? 'sync-audit-issue-row' : undefined })
                    row.classList.add('rudonium-sync-audit-row')
                    let value = item.describe(index, previewDetails)
                    if (matches && !auditDescriptionText(value, t).toLowerCase().includes(this.issueSearch.trim().toLowerCase())) {
                        value = item.describe(index, Infinity)
                    }
                    const action = item.action?.(index)
                    const marker = item.issueKind === 'marker' && typeof value !== 'string'
                        ? value.find((part): part is SourceLink => typeof part !== 'string' && part.id !== undefined) : undefined
                    if (marker && marker.id !== undefined && action && 'repair' in action) {
                        const body = row.createDiv({cls: 'rudonium-audit-marker-row'})
                        const description = body.createDiv({cls: 'rudonium-audit-marker-source'})
                        this.sourceLink(description, marker, true)
                        description.createSpan({cls: 'rudonium-audit-marker-id', text: 'ID ' + marker.id + scopeSuffix(marker, this.t)})
                        const actions = body.createDiv({cls: 'rudonium-audit-marker-actions'})
                        this.repairButton(actions, result, {...action.repair, primary: true}, {section: item.title, index})
                        this.markerPreview(actions, row, marker, marker.id)
                    } else {
                        const description = row.createSpan({ cls: 'rudonium-wrap-anywhere' })
                        if (typeof value === 'string') description.setText(value)
                        else for (const part of value) {
                            if (typeof part !== 'string') this.sourceLink(description, part, !!item.issueKind)
                            else if (part) description.createSpan({ text: part })
                        }
                        if (action) this.addRowAction(row, result, action, item.title, index)
                        if (marker && marker.id !== undefined) this.markerPreview(row, row, marker, marker.id)
                    }
                    if (restoreIndex === index) {
                        row.setAttribute('tabindex', '-1')
                        this.returnFocus = row.querySelector?.('button') ?? row
                    }
                }
            }
            appendRows(restorePosition !== undefined && restorePosition >= 0 ? Math.max(previewRows, Math.min(restorePosition + 1, count)) : previewRows)
            if (count > shown) {
                const status = details.createEl('p', { attr: { role: 'status' } })
                const more = details.createEl('button')
                const showCount = () => {
                    status.setText(t(`Showing ${shown} of ${count}.`, `Показано ${shown} из ${count}.`))
                    more.hidden = shown === count
                    if (!more.hidden) {
                        const next = Math.min(moreRows, count - shown)
                        more.setText(t(`Show ${next} more`, `Показать ещё ${next}`))
                    }
                }
                more.onclick = () => { appendRows(moreRows); showCount() }
                showCount()
            }
        }
        if (details.open) renderRows()
        else details.ontoggle = renderRows
    }

    private showAttachmentAudit(result: SyncAuditResult, parent: HTMLElement): void {
        if (!hasAuditAttachmentSources(result)) return
        const t = this.t
        const panel = parent.createEl('details')
        panel.createEl('summary', { text: t('Attachments', 'Вложения') })
        panel.createEl('p', { text: t('Check attachment references from the Markdown files in this report. Anki returns only filenames.',
            'Проверьте ссылки на вложения из файлов Markdown в этом отчёте. В Anki запрашиваются только имена файлов.') })
        const check = panel.createEl('button', { text: t('Check Attachment Names', 'Проверить имена вложений') })
        const feedback = panel.createEl('p', { attr: { role: 'status' } })
        const rows = panel.createDiv()
        renderAttachmentContentChecks(panel, this.app, result, t, this.abort.signal)
        const active = () => !this.closed && this.renderedSnapshot === result && panel.isConnected
        check.onclick = async () => {
            check.disabled = true
            rows.empty()
            feedback.setText(t('Checking attachment names…', 'Проверяю имена вложений…'))
            try {
                const report = await auditAttachmentPresence(this.app, result, this.abort.signal)
                if (!active()) return
                const count = report.issues.length
                feedback.setText(t(`Attachment findings: ${count}. Anki · `, `Замечаний по вложениям: ${count}. Anki · `) + checkedCount(report.namesChecked, 'name', t))
                if (report.remoteProblem) {
                    rows.createEl('p', { text: t('Anki attachment names could not be verified. Check the profile and AnkiConnect, then try again.',
                        'Не удалось проверить имена вложений в Anki. Проверьте профиль и AnkiConnect, затем повторите.') })
                        .classList.add('rudonium-text-error')
                    console.warn('[Rudonium Anki Toolkit] Не удалось проверить вложения Anki', report.remoteProblem)
                }
                if (!result.vaultInventoryComplete || !result.ankiInventoryComplete) {
                    rows.createEl('p', { text: t('The deck audit was incomplete. Only available sources were checked.',
                        'Аудит колоды неполный. Проверены только доступные источники.') })
                }
                if (!count) return
                const list = rows.createEl('ul')
                const more = rows.createEl('button', { text: t('Show More', 'Показать ещё') })
                let shown = 0
                const render = () => {
                    const end = Math.min(shown + moreRows, count)
                    for (; shown < end; shown++) {
                        const issue = report.issues[shown]
                        const item = list.createEl('li')
                        item.createEl('p', { text: `${attachmentIssueTitle(issue, t)} · ${issue.name}` })
                        const locations = issue.locations ?? issue.sources
                        if (locations.length) item.createEl('p', { text: describeList(locations, previewDetails, String, t) })
                        const [path] = issue.sources
                        if (path) this.sourceButton(item, { path })
                        if (issue.kind === 'same-local-name' && issue.locations?.length) {
                            const locations = issue.locations
                            const verify = item.createEl('button', { text: t('Compare Contents', 'Сравнить содержимое') })
                            const verification = item.createEl('p', { attr: { role: 'status' } })
                            verify.onclick = async () => {
                                verify.disabled = true
                                verification.setText(t('Reading local copies…', 'Читаю локальные копии…'))
                                try {
                                    const identical = await verifyLocalAttachmentContents(this.app, locations, this.abort.signal)
                                    if (active()) verification.setText(identical
                                        ? t('Local copies are identical.', 'Локальные копии совпадают.')
                                        : t('Local copies contain different data.', 'Содержимое локальных копий различается.'))
                                } catch (error) {
                                    if (active()) {
                                        console.warn('[Rudonium Anki Toolkit] Не удалось сравнить локальные вложения', error)
                                        verification.setText(t('Comparison unavailable. Check whether the files changed or exceed 32 MiB in total.',
                                            'Сравнение недоступно. Проверьте, изменились ли файлы и не превышает ли их общий размер 32 МиБ.'))
                                    }
                                } finally { verify.disabled = false }
                            }
                        }
                    }
                    more.hidden = shown === count
                }
                more.onclick = render
                render()
            } catch (error) {
                if (active()) {
                    console.warn('[Rudonium Anki Toolkit] Ошибка проверки вложений', error)
                    feedback.setText(t('Attachment verification could not finish.', 'Не удалось завершить проверку вложений.'))
                }
            } finally { check.disabled = false }
        }
    }

    private addScopedPreview(container: HTMLElement, result: SyncAuditResult): void {
        if (this.paused) return
        const profile = result.ankiProfile
        const scopeSignature = resultScopeSignatures.get(result)
        if (this.plugin.settings.BIDIRECTIONAL_SYNC || result.ankiDeckKind !== 'ordinary' || auditIncomplete(result) ||
            !scopeSignature || !profile || !('active' in profile) || profile.expected && profile.active !== profile.expected) return
        const excluded = new Set([...result.duplicateIds, ...result.outsideObsidianScope, ...result.outsideAnkiDeck,
            ...result.filteredCards].map(item => item.id))
        const candidates = result.differences.filter(item => item.complete && !item.model && !item.decks.length &&
            !excluded.has(item.id) && !!(item.fields.length || item.missingTags.length || item.extraTags.length))
        if (!candidates.length) return
        const t = this.t
        container.createEl('button', { text: t('Preview Field Changes', 'Просмотреть изменения полей') }).onclick = () => {
            if (syncScopeSignature(this.plugin.settings) !== scopeSignature) {
                showStatusNotice(t('The folder profile changed. Recheck the deck before preparing changes.',
                    'Профиль папок изменился. Проверьте колоду заново перед предпросмотром изменений.'), t, 'warning')
                return
            }
            this.close()
            void previewVaultExport(this.plugin, { deck: result.deck, ankiProfile: profile.active, scopeSignature,
                paths: new Set(candidates.map(item => item.path)), ids: new Set(candidates.map(item => item.id)) })
        }
    }

    private showCardStatuses(result: SyncAuditResult, parent: HTMLElement = this.contentEl): void {
        const t = this.t
        const details = parent.createEl('details', { cls: 'rupos-audit-card-statuses' })
        const title = t('Card Statuses', 'Состояния карточек')
        const heading = details.createEl('summary', { text: title })
        const restore = this.returnRow?.cards ? this.returnRow : undefined
        const active = () => !this.closed && this.renderedSnapshot === result && details.isConnected !== false
        const open = () => {
            if (!details.open || !active()) return
            details.ontoggle = null
            const rows = auditCardRows(result)
            const controls = details.createDiv({ cls: 'modal-button-container' })
            controls.classList.add('rudonium-wrap-controls')
            const search = controls.createEl('input', { attr: { type: 'search',
                'aria-label': t('Search by card, file, or ID', 'Поиск по карточке, файлу или ID'),
                placeholder: t('Card, file, or ID', 'Карточка, файл или ID') } })
            const filter = controls.createEl('select', { attr: { 'aria-label': t('Card status', 'Состояние карточки') } })
            const refreshFilter = (selected: string) => {
                const counts = new Map<AuditCardStatus, number>()
                for (const row of rows) counts.set(row.status, (counts.get(row.status) ?? 0) + 1)
                filter.empty()
                filter.createEl('option', { text: t('All statuses', 'Все состояния'), value: '' })
                for (const value of Object.keys(cardStatuses) as AuditCardStatus[]) {
                    const count = counts.get(value)
                    if (count) filter.createEl('option', { text: `${cardStatusLabel(value, t)} · ${count}`, value })
                }
                filter.value = counts.has(selected as AuditCardStatus) ? selected : ''
            }
            refreshFilter(restore?.cards?.filter ?? '')
            const counter = details.createEl('p', { attr: { role: 'status' } })
            const list = details.createEl('ul')
            const pageButtons = details.createDiv({ cls: 'modal-button-container' })
            pageButtons.classList.add('rudonium-wrap-controls')
            const previous = pageButtons.createEl('button', { text: t('Previous Page', 'Предыдущая страница') })
            const next = pageButtons.createEl('button', { text: t('Next Page', 'Следующая страница') })
            const check = pageButtons.createEl('button', { text: t('Check New Cards on This Page', 'Проверить новые карточки на странице') })
            details.createEl('small', { text: t('Read-only check of the current deck and note fields in Anki. Attachment verification is separate.',
                'Проверка колоды и полей записи в Anki без записи. Проверка вложений выполняется отдельно.') })
            const feedback = details.createEl('p', { attr: { role: 'status' } })
            if (restore?.cards) {
                search.value = restore.cards.search
                this.returnFocus = heading
            }
            let page = restore ? Math.floor(restore.index / moreRows) : 0
            let checking = false
            let viewRevision = 0
            let matched: readonly AuditCardRow[] | undefined
            let current: readonly AuditCardRow[] = []
            const timerWindow = search.ownerDocument.defaultView ?? window
            let timer: number | undefined
            const differenceIds = new Set(result.differences.map(item => item.id))
            const duplicateIds = new Set(result.duplicateIds.map(item => item.id))
            const render = () => {
                if (!active() || timer !== undefined) return
                matched ??= filterAuditCards(rows, filter.value as AuditCardStatus | '', search.value)
                const last = Math.max(0, Math.ceil(matched.length / moreRows) - 1)
                page = Math.min(page, last)
                const start = page * moreRows
                current = matched.slice(start, start + moreRows)
                counter.setText(matched.length
                    ? t(`Showing ${start + 1}–${start + current.length} of ${matched.length}`,
                        `Показано ${start + 1}–${start + current.length} из ${matched.length}`)
                    : t('No cards match the search.', 'Таких карточек нет.'))
                previous.disabled = page === 0
                next.disabled = page >= last
                check.disabled = checking || !current.some(row => row.status === 'new' && row.candidate)
                list.empty()
                for (const [offset, row] of current.entries()) {
                    const at: AuditReturnRow = { section: title, index: start + offset, cards: { search: search.value, filter: filter.value } }
                    const item = list.createEl('li')
                    const label = [cardStatusLabel(row.status, t), row.caption].filter(Boolean).join(' · ')
                    const noteId = row.id === undefined ? '' : ` · Anki ID ${row.id}`
                    const caption = item.createEl('p', { text: row.path ? label + ' · ' : label + noteId })
                    if (row.path) {
                        this.sourceLink(caption, { ...row, path: row.path }, true)
                        if (noteId) caption.createSpan({ text: noteId })
                    }
                    if (row.message) item.createEl('p', { text: auditDiagnostic(row.message, t) })
                    const { id, path } = row
                    if (row.status === 'duplicate' && path) {
                        const group = auditFirstFieldDuplicates(result).find(item => item.path === path && item.line === row.line ||
                            item.otherSources?.some(source => source.path === path && source.line === row.line))
                        const sources = group?.path ? [{path: group.path, line: group.line}, ...(group.otherSources ?? [])] : [{path, line:row.line}]
                        this.repairButton(item, result, {kind:'duplicateFirstField', sources}, at)
                    } else if (id !== undefined && path && (row.status === 'unrecognized' || row.status === 'format')) {
                        const source = result.unparsedIds.find(s => s.id === id && s.path === path && s.line === row.line)
                        const kind = row.status === 'unrecognized' ? 'marker' : 'format'
                        const location = source ?? {path, line:row.line}
                        this.repairButton(item, result, {kind, id, sources: [location], primary: kind === 'marker'}, at)
                        if (kind === 'marker') this.markerPreview(item, item, location, id)
                    } else if (id !== undefined && row.status === 'missing-anki' && path) {
                        this.addIssueAction(item, result, { source: { ...row, path }, repairId: id }, at)
                    } else if (id !== undefined && row.status === 'missing-source') {
                        this.addIssueAction(item, result, { ankiId: id, restoreSource: true }, at)
                    } else {
                        if (id !== undefined) {
                            this.ankiButton(item, id, result.ankiProfile)
                            if (duplicateIds.has(id)) this.repairButton(item, result, {kind:'duplicateId', id,
                                sources: result.duplicateIds.find(note => note.id === id)?.occurrences}, at)
                            else if (differenceIds.has(id)) this.addIssueAction(item, result, { differenceId: id }, at)
                        }
                    }
                    if (restore?.index === at.index) {
                        item.setAttribute('tabindex', '-1')
                        this.returnFocus = item.querySelector('button') ?? item
                    }
                }
            }
            const setPage = (index: number) => {
                viewRevision++
                page = index
                feedback.setText('')
                render()
            }
            const reset = () => {
                timerWindow.clearTimeout(timer)
                timer = undefined
                matched = undefined
                setPage(0)
            }
            search.oninput = () => {
                viewRevision++
                feedback.setText('')
                timerWindow.clearTimeout(timer)
                previous.disabled = next.disabled = check.disabled = true
                timer = timerWindow.setTimeout(reset, 120)
            }
            filter.onchange = reset
            previous.onclick = () => setPage(page - 1)
            next.onclick = () => setPage(page + 1)
            check.onclick = async () => {
                const profile = result.ankiProfile
                if (check.disabled || !active() || !profile || !('active' in profile)) return
                const candidates = current
                const checkedView = viewRevision
                const verify = async () => {
                    if (!active() || !auditCandidateSnapshotCurrent(result)) return false
                    const sameProfile = await requireExpectedAnkiProfile(this.plugin, profile.active, this.abort.signal) === profile.active
                    const ordinary = sameProfile && await readAnkiDeckKind(result.deck, (action, params) =>
                        auditRead(action, params ?? {}, this.abort.signal, 12_000)) === 'ordinary'
                    return ordinary && active() && auditCandidateSnapshotCurrent(result)
                }
                checking = true
                check.disabled = true
                feedback.setText(t('Checking in Anki…', 'Проверяю в Anki…'))
                try {
                    const count = await (this.paused?.target?.read ?? withFastScanReadLock)(this.plugin, () => checkAuditNewCards(candidates, notes =>
                        auditRead('canAddNotesWithErrorDetail', { notes }, this.abort.signal, 12_000), verify))
                    if (count && rememberCheckedDuplicates(result, candidates)) {
                        if (details.open) this.returnRow = { section: title, index: page * moreRows,
                            cards: { search: search.value, filter: filter.value } }
                        try {
                            this.showResult(result)
                            if (this.returnRow) this.returnFocus?.focus()
                        } finally {
                            this.returnRow = undefined
                            this.returnFocus = undefined
                        }
                        return
                    }
                    if (count) {
                        refreshFilter(filter.value)
                        matched = undefined
                    }
                    if (active() && checkedView === viewRevision) feedback.setText(count ? checkedCount(count, 'card', t) + ' ' + t('No writes.', 'Записи в Anki не изменялись.')
                        : t('Could not confirm readiness. Recheck the current deck and files.', 'Не удалось подтвердить готовность. Перепроверьте колоду и файлы.'))
                } catch (error) {
                    if (active()) {
                        console.warn('[Rudonium Anki Toolkit] Не удалось проверить готовность карточек', error)
                        if (checkedView === viewRevision) feedback.setText(t('Readiness check unavailable. Recheck the current deck and profile.',
                            'Проверка готовности недоступна. Перепроверьте колоду и профиль Anki.'))
                    }
                } finally {
                    checking = false
                    render()
                }
            }
            render()
        }
        if (restore) { details.open = true; open() }
        else details.ontoggle = open
    }

    private showIssueGroups(result: SyncAuditResult, sections: AuditSection[]): void {
        if (!sections.length) return
        const t = this.t
        const label = t('Search issues by file or ID', 'Поиск по ошибкам: файл или ID')
        const search = this.contentEl.createEl('input', {cls: 'rudonium-audit-issue-search',
            attr: {type: 'search', placeholder: label, 'aria-label': label}})
        search.value = this.issueSearch
        const groups = this.contentEl.createDiv({cls: 'rudonium-audit-groups', attr: {'aria-label': t('Sync issues', 'Ошибки синхронизации')}})
        const initial = sections.find(item => item.issueKind === this.paused?.target?.issue?.kind) ?? sections[0]
        const index = new Map<AuditSection, string[]>()
        const render = () => {
            this.issueSearch = search.value
            const query = this.issueSearch.trim().toLowerCase()
            groups.empty()
            let visible = 0
            for (const item of sections) {
                let matches: number[] | undefined
                if (query) {
                    let keys = index.get(item)
                    if (!keys) {
                        // Include locations beyond the truncated row preview. Build once, only when searched.
                        keys = Array.from({length: item.count}, (_, i) => auditDescriptionText(item.describe(i, Infinity), t).toLowerCase())
                        index.set(item, keys)
                    }
                    matches = []
                    for (let i = 0; i < keys.length; i++) if (keys[i].includes(query)) matches.push(i)
                    if (!matches.length) continue
                }
                this.showSection(result, item, !!query || (!this.returnRow && item === initial), groups, matches)
                visible++
            }
            if (!visible) groups.createEl('p', {text: t('No issues match this search.', 'По этому запросу ошибок не найдено.'), attr: {role: 'status'}})
        }
        search.oninput = render
        render()
    }

    private showResult(result: SyncAuditResult): void {
        this.renderedSnapshot = result
        this.contentEl.empty()
        const t = this.t
        this.titleEl.setText(t('Sync audit', 'Аудит синхронизации'))
        const profile = result.ankiProfile
        const partial = auditIncomplete(result)
        const sections = resultSections(result, t)
        if (this.paused?.target?.issue && !this.repaired) includePausedIssue(sections, this.paused.target.issue, t)
        const codes = sections.filter(item => item.issueKind && item.issueKind !== 'collision')
        const conflict = sections.find(item => item.issueKind === 'collision' && item.count)
        const count = codes.reduce((total, item) => total + item.count, 0)
        const extra = sections.filter(item => !item.issueKind && item.count)
        const warnings = resultNotes(result, t)
        const profileMismatch = profile && 'active' in profile && profile.expected && profile.active !== profile.expected
        const attention = this.exportIncomplete || partial || count > 0 || result.ankiDeckExists === false || profileMismatch || extra.some(item => item.attention)
        const context = this.contentEl.createDiv({cls: 'rudonium-audit-context'})
        const meta = [t('Deck ', 'Колода ') + result.deck,
            profile && 'active' in profile ? t('Anki profile ', 'Профиль Anki ') + profile.active : undefined,
            result.folderProfile && folderProfileLabel(result.folderProfile, t)]
        context.createSpan({text: meta.filter(Boolean).join(' · ')})
        if (this.paused) context.createSpan({cls: 'rudonium-audit-paused', text: t('Sync paused', 'Синхронизация приостановлена')})
        const header = this.contentEl.createDiv({cls: 'rudonium-audit-summary', attr: {role: 'status', tabindex: '-1'}})
        this.returnFocus = header
        addStatusIcon(header, attention ? 'warning' : 'success')
        const summary = header.createDiv({cls: 'rudonium-audit-overview'})
        const headline = summary.createDiv({cls: 'rudonium-audit-headline'})
        headline.createEl('strong', {text: count ? issueCountLabel(count, t) : partial ? t('Audit incomplete', 'Проверка неполная') :
            attention ? t('Review the additional findings', 'Есть замечания в других результатах') :
                t('No sync errors found', 'Ошибок синхронизации не найдено')})
        headline.createSpan({text: checkedCount(result.counts.filesScanned, 'file', t), cls: 'rudonium-audit-meta'})
        for (const item of codes) {
            if (item.count) continue
            const unverified = (item.issueKind === 'duplicateId' || item.issueKind === 'marker' ? !result.vaultInventoryComplete : partial) ||
                (item.issueKind === 'duplicateFirstField' && result.counts.unlinkedNotes > 0)
            if (unverified) {
                const row = summary.createDiv({cls: 'rudonium-audit-unverified'})
                row.createSpan({text: item.title})
                row.createSpan({cls: 'rudonium-audit-verdict', text: t('Unverified', 'Не проверено')})
            }
        }
        if (this.exportIncomplete) this.showExportWarning(summary)
        if (partial) summary.createDiv({text: t('Some records could not be verified.', 'Часть записей не удалось проверить.')})
        if (t('en', 'ru') === 'ru' && (result.fileErrors.length || result.ankiErrors.length)) {
            console.warn('[Rudonium Anki Toolkit] Подробности аудита', { obsidian: result.fileErrors, anki: result.ankiErrors })
        }
        if (conflict) this.showSection(result, conflict, this.paused?.target?.issue?.kind === 'collision', this.contentEl)
        this.showIssueGroups(result, codes.filter(item => item.count))
        const other = this.contentEl.createEl('details', {cls: 'rudonium-audit-more'})
        other.createEl('summary', {text: t('Additional results and checks', 'Другие результаты и проверки')})
        other.open = !!this.returnRow?.cards || extra.some(item => item.title === this.returnRow?.section)
        for (const note of warnings) other.createEl('p', {text: note})
        for (const item of extra) this.showSection(result, item, false, other)
        if (result.counts.unlinkedNotes > 0 && result.ankiDeckKind !== 'filtered' && !this.paused) {
            const hint = other.createDiv()
            const count = result.counts.unlinkedNotes
            hint.createEl('p', { text: t(`Cards without an ID in this deck: ${count}. Some may already exist in Anki.`,
                `Карточек без ID в этой колоде — ${count}. Некоторые из них могут уже быть в Anki.`) })
            hint.createEl('button', { text: t('Check cards without an ID', 'Проверить карточки без ID') }).onclick = () => {
                const scopeSignature = resultScopeSignatures.get(result)
                if (!scopeSignature || scopeSignature !== syncScopeSignature(this.plugin.settings)) {
                    showStatusNotice(t('The folder profile changed. Recheck this deck.', 'Профиль папок изменился. Проверьте колоду повторно.'), t, 'warning')
                    return
                }
                const scope = { deck: result.deck, scopeSignature,
                    profile: profile && 'active' in profile ? profile.active : profile?.expected }
                openLostIdRecovery(this.plugin, scope, changed => {
                    if (changed) showAuditModal(this.plugin, { deck: result.deck }, { target: this.target })
                    else showAuditModal(this.plugin, { deck: result.deck }, { snapshot: result,
                        exportIncomplete: this.exportIncomplete, exportedScope: this.exportedScope })
                }, () => this.close())
            }
        }
        const navigation = other.createDiv({cls: 'rudonium-sync-audit-buttons'})
        this.addScopedPreview(navigation, result)
        if (!this.paused && this.canRepair(result)) {
            const find = navigation.createEl('button', { text: t('Find Anki Notes by First Field', 'Найти записи в Anki по первому полю') })
            find.onclick = () => this.reviewRepairs(result, undefined, find)
        }
        if (hasOtherAuditStatuses(result) || this.returnRow?.cards) this.showCardStatuses(result, other)
        this.showAttachmentAudit(result, other)
        const auditDetails = other.createEl('details')
        auditDetails.createEl('summary', { text: t('Audit Details', 'Подробности проверки') })
        auditDetails.createEl('p', { text: auditModeDescription(t, this.exportedScope) })
        auditDetails.createEl('p', { text: ankiProfileDescription(result, t) })
        auditDetails.createEl('p', { text: result.vaultName })
        auditDetails.createEl('p', { text: scopeDescription(result.deck, t) })
        const totals = auditDetails.createEl('ul')
        for (const line of summaryLines(result, t)) totals.createEl('li', { text: line })

        const commands = this.paused ? other : this.contentEl
        const feedback = commands.createDiv()
        feedback.setAttribute('role', 'status')
        const buttons = commands.createDiv({ cls: 'rudonium-sync-audit-buttons' })
        buttons.createEl('button', { text: t('Recheck', 'Проверить повторно') }).onclick = () => {
            if (this.running) return
            this.exportIncomplete = false
            void this.run({ deck: result.deck })
        }
        const save = buttons.createEl('button', { text: t('Save Markdown Report', 'Сохранить отчёт Markdown') })
        if (this.paused) {
            save.disabled = true
            feedback.setText(t('Reopen the audit after sync to save a report in this vault.',
                'После синхронизации откройте аудит снова, чтобы сохранить отчёт в этом хранилище.'))
        }
        save.onclick = async () => {
            if (save.disabled) return
            save.disabled = true
            feedback.setText(t('Saving report…', 'Сохраняю отчёт…'))
            try {
                const file = await saveReport(this.app, result, this.exportIncomplete, this.exportedScope, t)
                if (this.closed) {
                    showStatusNotice(t(`Report saved to ${file.path}`, `Отчёт сохранён в ${file.path}`), t, 'success')
                    return
                }
                feedback.setText(t('Report saved. ', 'Отчёт сохранён. '))
                const open = feedback.createEl('a', { text: file.path, attr: { href: '#' } })
                open.onclick = async event => {
                    event.preventDefault()
                    try {
                        await openObsidianFile(this.app, file.path, { modal: this, isClosed: () => this.closed })
                    } catch (error) {
                        console.warn('[Export to Anki] Ошибка открытия отчёта', error)
                        showStatusNotice(t(`Could not open the report. ${String(error)}`, 'Не удалось открыть отчёт. Проверьте, что файл доступен.'), t, 'error')
                    }
                }
            } catch (error) {
                console.warn('[Export to Anki] Ошибка сохранения отчёта', error)
                const message = t(`Could not save the report. ${String(error)}`, 'Не удалось сохранить отчёт. Проверьте доступ к хранилищу.')
                if (this.closed) showStatusNotice(message, t, 'error')
                else feedback.setText(message)
            } finally {
                save.disabled = false
            }
        }
        if (this.paused) this.contentEl.createEl('p', {cls: 'rudonium-audit-meta', text: this.repaired
            ? t('Continuing will recheck the corrected record.', 'При продолжении запись будет проверена повторно.')
            : t('Continuing skips this record for the current run. Close this window to return to the available actions.',
                'При продолжении эта запись будет пропущена в текущем запуске. Чтобы вернуться к выбору действия, закройте окно.')})
        this.exitButton(this.contentEl.createDiv({ cls: 'modal-button-container' }), t('Close', 'Закрыть'))
    }
}

function showAuditModal(plugin: MyPlugin, scope: VaultSyncAuditScope, opening: AuditOpening = {}): void {
    const existing = openAudits.get(plugin)
    if (existing) {
        if (existing instanceof ReviewModal && existing.dock) void plugin.app.workspace.revealLeaf(existing.dock.leaf)
        return
    }
    const modal = new SyncAuditModal(plugin, scope, opening)
    openAudits.set(plugin, modal)
    modal.open()
}

/** Optional vault-sync gate. A deck can also contain unrelated native Anki
 * notes. Only notes with evidence of a vault link or configured export tag
 * need a decision. An unavailable inventory must never authorise a write.
 */
export async function checkAnkiOnlyBeforeSync(plugin: MyPlugin, scheduled: boolean, onSkipped?: OnAnkiOnlySkipped): Promise<boolean> {
    const profile = await requireExpectedAnkiProfile(plugin)
    const signature = syncScopeSignature(plugin.settings)
    const t = uiFor(plugin.settings)
    const skipped = {ankiOnly: new Set<number>(), ankiRead: new Set<number>()}
    const skipTypes = new Set<SyncIssueKind>()
    for (;;) {
        const result = await readSyncSourceCandidates(plugin)
        const verify = async () => {
            await requireExpectedAnkiProfile(plugin, profile)
            if (syncScopeSignature(plugin.settings) !== signature || plugin.settings.Defaults.Deck.trim() !== result.deck.trim()) {
                throw new Error(t('The export folder profile or deck changed. Run the audit again.',
                    'Профиль папок или колода экспорта изменились. Повторите аудит.'))
            }
        }
        await verify()
        // A bad answer for a known note does not invalidate the verified membership of the deck.
        const {readErrors, generalErrors} = auditReadProblems(result, t)
        if (!result.ankiInventoryComplete || !result.vaultInventoryComplete || generalErrors.length) {
            if (!scheduled) {
                const cause = generalErrors.length ? auditDiagnostic(generalErrors[0], t) : result.localReadError ??
                    t('The source files or the deck could not be verified.', 'Не удалось подтвердить состав файлов или колоды.')
                showStatusNotice(t('Sync stopped before writing.', 'Синхронизация остановлена до записи.') + ' ' + cause,
                    t, 'warning')
            }
            return false
        }
        const problems: Array<{id: number; kind: 'ankiRead' | 'ankiOnly'; detail?: string}> = []
        const readIds = new Set<number>()
        for (const issue of readErrors) if (!readIds.has(issue.id)) {
            readIds.add(issue.id)
            problems.push({id: issue.id, kind: 'ankiRead', detail: issue.message})
        }
        for (const note of result.ankiOnly) if (note.metadataAvailable && note.markers.length) {
            problems.push({id: note.id, kind: 'ankiOnly'})
        }
        const journal = async (rows: typeof problems, action: 'skip' | 'error') => {
            if (!rows.length || !syncHistoryEnabled(plugin)) return
            const mode: SyncHistoryChange['mode'] = plugin.settings.BIDIRECTIONAL_SYNC ? 'two-way' : 'one-way'
            await recordSyncChanges(plugin, rows.map(({id, kind, detail}) => ({
                profile, mode, action, direction: 'none', path: '', noteId: id, issueKind: kind,
                detail: [result.deck, detail ?? t(issueKinds[kind][0], issueKinds[kind][1])].join(' · '),
            })))
        }
        let recheck = false
        const queue: IssueNoticeQueue = {}
        try {
            for (const problem of problems) {
                const {id, kind, detail} = problem
                if (skipsIssue(plugin.settings, kind) || skipTypes.has(kind) || skipped[kind].has(id)) continue
                if (scheduled) { await journal([problem], 'error'); return false }
                const decision = await showSyncIssueDecision(plugin.app, {path: '', deck: result.deck,
                    issue: {code: kind === 'ankiOnly' ? 'anki-only' : 'anki-note-read', id, line: 1, message: detail ?? ''}}, t, {
                    repair: (signal, primary) => openSyncIssueRepair(plugin, {kind, id, profile, signal, primary, deck: result.deck, detail,
                        origin: plugin.settings.BIDIRECTIONAL_SYNC ? 'sync' : 'export',
                        withWriteLock: action => withFastScanReadLock(plugin, async () => { await verify(); await action() }),
                        restore: kind === 'ankiOnly' ? (p, restored, repairSignal, dismissed, parent, edits) =>
                            openAnkiSourceRestore(plugin, id, p, result.deck, restored, undefined, repairSignal, dismissed, parent, edits) : undefined}),
                    audit: signal => openPausedSyncAudit(plugin, result.deck, signal, {profile, scopeSignature: signature,
                        issue: {kind, id, detail}}), persist: type => withFastScanReadLock(plugin, async () => {
                        await verify()
                        await setIssuePreference(plugin.settings, type, true, () => plugin.saveAllData())
                    }),
                }, queue)
                if (decision === 'cancel') { await journal([problem], 'error'); return false }
                await verify()
                if (decision === 'fixed') { recheck = true; break }
                if (decision === 'skip-type' || decision === 'always') skipTypes.add(kind)
                else skipped[kind].add(id)
            }
        } finally { queue.notice?.hide() }
        if (!recheck) {
            await journal(problems, 'skip')
            onSkipped?.(new Set(problems.map(note => note.id)), result.deck, profile, readIds, skipTypes.has('ankiRead'),
                new Set(problems.filter(note => note.kind === 'ankiOnly').map(note => note.id)))
            return true
        }
    }
}

export function openSyncAudit(plugin: MyPlugin, scope: VaultSyncAuditScope = 'default-deck'): void {
    showAuditModal(plugin, scope)
}

async function afterNoticeScan(plugin: MyPlugin, open: () => void, target?: AuditTarget): Promise<void> {
    const request = {}
    auditsFromNotice.set(plugin, request)
    const previous = openAudits.get(plugin)
    if (previous instanceof SyncAuditModal) previous.closeForReplacement()
    else previous?.close()
    const t = uiFor(plugin.settings)
    try {
        await waitForFastScanIdle(plugin)
        if (auditsFromNotice.get(plugin) !== request) return
        if (target) {
            await requireExpectedAnkiProfile(plugin, target.profile)
            await waitForFastScanIdle(plugin)
            if (auditsFromNotice.get(plugin) !== request) return
            if (syncScopeSignature(plugin.settings) !== target.scopeSignature) {
                showStatusNotice(t('Select the folder profile used for this sync and run the audit again.',
                    'Выберите профиль папок, с которым прошла синхронизация, и снова запустите аудит.'), t, 'warning')
                return
            }
        }
        open()
    } catch (error) {
        if (auditsFromNotice.get(plugin) === request)
            showStatusNotice(error instanceof AnkiProfileError ? profileProblemText(error, t) : auditDiagnostic(String(error), t), t, 'error')
    } finally {
        if (auditsFromNotice.get(plugin) === request) auditsFromNotice.delete(plugin)
    }
}

function configuredAuditDeck(plugin: MyPlugin): string | undefined {
    const deck = plugin.settings.Defaults.Deck?.trim()
    if (deck) return deck
    const t = uiFor(plugin.settings)
    showStatusNotice(t('Choose a default deck in Quick Start, then run the audit again.',
        'Выберите колоду по умолчанию в «Быстром старте» и повторите аудит.'), t, 'warning')
}

export function openAuditForExportIssue(plugin: MyPlugin, deck?: string, repair?: ExportRepairTarget): Promise<void> {
    return afterNoticeScan(plugin, () => {
        const name = (repair && deck?.trim()) || configuredAuditDeck(plugin)
        if (name) showAuditModal(plugin, { deck: name }, { repair })
    })
}

/** Show a read-only audit while its caller holds the current issue decision open. */
export function openPausedSyncAudit(plugin: MyPlugin, deck: string | undefined, signal: AbortSignal,
    target?: PausedAuditTarget): Promise<PausedAuditDecision> {
    if (signal.aborted) return Promise.resolve('stop')
    const name = configuredAuditDeck(plugin)
    if (!name) return Promise.resolve('back')
    // An issue in a routed deck cannot be counted as a finding in this audit.
    const context = target?.issue && (!deck?.trim() || syncAuditDeckKey(deck) !== syncAuditDeckKey(name))
        ? { ...target, issue: undefined } : target
    // Keep an enclosing “export then audit” window alive; it must receive the export's real outcome.
    const previous = openAudits.get(plugin)
    return new Promise(resolve => {
        const complete = (decision: PausedAuditDecision) => {
            signal.removeEventListener('abort', dismiss)
            if (previous && !openAudits.has(plugin) && previous.containerEl?.isConnected) openAudits.set(plugin, previous)
            resolve(signal.aborted ? 'stop' : decision)
        }
        const modal = new SyncAuditModal(plugin, { deck: name }, { target: context, paused: { target: context, complete } })
        const dismiss = () => modal.close()
        signal.addEventListener('abort', dismiss, {once: true})
        openAudits.set(plugin, modal)
        modal.open()
    })
}

export function openCompletedSyncAudit(plugin: MyPlugin, context: CompletedSyncAuditContext): Promise<void> {
    return afterNoticeScan(plugin, () => {
        const deck = configuredAuditDeck(plugin)
        if (deck) showAuditModal(plugin, { deck }, { target: context })
    }, context)
}

export function startSyncAudit(plugin: MyPlugin, scope: VaultSyncAuditScope = 'default-deck'): void {
    showAuditModal(plugin, scope, { chooseMode: true })
}

export function openSyncAuditDeckPicker(plugin: MyPlugin, obsidianDecks: readonly string[] = [], startNewAudit = true, repair?: ExportRepairTarget): void {
    const defaultDeck = plugin.settings.Defaults.Deck
    const localDecks = defaultDeck?.trim() ? [defaultDeck, ...obsidianDecks] : obsidianDecks
    showDeckPicker(plugin, localDecks, deck => {
        if (startNewAudit) startSyncAudit(plugin, { deck })
        else showAuditModal(plugin, { deck }, { repair })
    })
}

function showDeckPicker(plugin: MyPlugin, decks: readonly string[], choose: (deck: string) => void,
    selection?: 'affected' | 'unknown'): void {
    if (openAudits.has(plugin)) return
    const dismiss = () => { if (openAudits.get(plugin) === modal) openAudits.delete(plugin) }
    const modal = new SyncAuditDeckPicker(plugin.app, choose, decks, dismiss, uiFor(plugin.settings), selection)
    openAudits.set(plugin, modal)
    modal.open()
}
