/*!
 * SPDX-License-Identifier: GPL-3.0-only
 * Rudonium Anki Toolkit, modified 2026-11-19. See NOTICE.md for component attribution and licenses.
 */
/**
 * Показывает предлагаемые изменения и замечания по конкретным записям. Кнопки должны передавать
 * исходный путь и ID именно той строки, которую пользователь открыл.
 */
import { Modal, Notice, setIcon, TFile } from 'obsidian'
import type { App } from 'obsidian'
import type { ExportDeckMove, ExportFieldPreview, OneWayFieldConflict } from './anki-delta'
import { oneWayFieldChoice } from './export-plan'
import { describeDeckRoute } from './deck-routes'
import { openAuditAnkiNote, openAuditSource } from './sync-difference-ui'
import { exportCardIssueText, exportCardSourceDigest, isDuplicateFirstFieldErrorMessage, localizeExportError, formatPromptHint } from './card-export-diagnostics'
import type { ExportCardIssue } from './card-export-diagnostics'
import { findIdMarkers } from './duplicate-markers'
import type { DuplicateMarkerSyntax } from './duplicate-markers'
import { issueTitle, issueExplanation, issuePrimaryLabel, issueReviewLabel, issueSettingLabel, exportIssueKind, exportRecordKey, skippedExportNotes, type SyncIssueKind } from './sync-outcome'
import { englishUi, uiFor } from './interface-language'
import type { UiText } from './interface-language'
import { openObsidianFile, ReviewModal } from './obsidian-navigation'
import type { NavigationOrigin } from './obsidian-navigation'
import type MyPlugin from '../main'
import { openSyncIssueRepair, type SyncIssueRepairResult } from './sync-issue-repair'
import type { RepairLocation } from './sync-issue-repair-data'
import { installModalLayout } from './modal-layout'
import { confirmDialog } from './dialog-confirmation'
import { addStatusIcon, showStatusNotice, updateNoticeStack, type StatusKind } from './status-notice'
import { renderReviewedCardImpact } from './anki-card-impact-ui'
import { describeExportRule } from './export-rules'
import type { ExportRuleOutcome } from './export-rules'
import type { ExportPreviewOperation, ExportPreviewSelection } from './export-plan'

export interface OptimizedImagePreview {
    filename: string
    originalBytes: number
    optimizedBytes: number
    originalWidth: number
    originalHeight: number
    width: number
    height: number
    copyPath?: string
    replacePath?: string
    references?: { total: number; sample: string[] }
}

export interface ExportPreviewRow {
    path: string
    exportRules?: readonly ExportRuleOutcome[]
    deck?: string
    added: number
    updated: number
    deleted: number
    deletionIds?: readonly number[]
    moved: number
    deckMoves?: readonly ExportDeckMove[]
    media?: number
    optimizedImages?: readonly OptimizedImagePreview[]
    errors?: readonly string[]
    cardIssues?: readonly ExportCardIssue[]
    fieldConflicts?: readonly OneWayFieldConflict[]
    keptAnkiFields?: readonly ExportFieldPreview[]
    plannedFieldUpdates?: readonly ExportFieldPreview[]
    operations?: readonly ExportPreviewOperation[]
}

export interface ExportProgress {
    total: number
    confirmed: number
    pending: number
    stage: string
}

export interface ExportReportFile {
    path: string
    deck?: string
    errors: readonly string[]
    retryable: boolean
    cardIssues?: readonly ExportCardIssue[]
}

export interface ExportRunReport {
    finishedAt: string
    scope: string
    profileSignature?: string
    ankiProfile?: string
    submittedRequests?: number
    answeredRequests?: number
    recoveredCreations?: number
    outcome: 'completed' | 'stopped' | 'failed' | 'blocked-profile'
    total: number
    confirmed: number
    pending: number
    files: readonly ExportReportFile[]
    cardImpact?: readonly string[]
    messages?: readonly string[]
    warnings?: readonly string[]
}

export interface ExportRecoveryRow {
    cursorToken?: string
    path: string
    currentPath?: string
    ankiProfile?: string
    slots: readonly (number | null | 'unknown')[]
    candidateIds?: readonly number[]
    cardPreviews?: readonly ExportRecoveryCardPreview[]
    error?: string
}

export interface ExportRecoveryCardPreview {
    line?: number
    prompt?: string
    state: string
    candidates?: readonly number[]
}

interface ExportRecoveryActions {
    cleanup?: () => Promise<number>
    cleanupCount?: number
    cleanupProfile?: string
    cleanupError?: string
}

const rowsPerPage = 40
const activeReview = new WeakMap<App, Modal>()

function fileLabel(parent: HTMLElement, path: string, openFile: () => void, t: UiText): void {
    const line = parent.createDiv()
    line.classList.add('rudonium-export-review-line')
    const label = line.createEl('strong', { text: path })
    label.classList.add('rudonium-wrap-anywhere')
    line.createEl('button', {
        text: t('Open in Obsidian', 'Открыть в Obsidian'),
        attr: { 'aria-label': t(`Open ${path} in Obsidian`, `Открыть ${path} в Obsidian`) },
    }).onclick = openFile
}

function showErrors(parent: HTMLElement, errors: readonly string[], t: UiText): void {
    if (!errors.length) return
    const list = parent.createEl('ul')
    for (const text of new Set(errors.map(error => localizeExportError(error, t)))) {
        const row = list.createEl('li', { text })
        row.classList.add('rudonium-export-error-item')
    }
}

function hasMissingAnkiId(issues: readonly ExportCardIssue[] | undefined): boolean {
    return issues?.some(issue => issue.code === 'missing-id') ?? false
}

function reportIssueTitle(issue: ExportCardIssue, t: UiText): string | undefined {
    // An orphan ID can also be damaged or embedded in a table. Only a parser mismatch is a format issue.
    if (issue.code === 'unrecognized-block' ||
        issue.code === 'unmatched-id' && issue.message.startsWith('No card matched the Markdown near Anki ID')) {
        return t('Unrecognized card format', 'Формат карточки не распознан')
    }
    const kind = exportIssueKind(issue)
    return kind && issueTitle(kind, t)
}

export function isReportedDuplicateAddError(error: string): boolean {
    const match = /(?:^|: )Import action \d+ \/ multi\[\d+\] \/ addNote\[\d+\]: ([^\r\n]+)$/.exec(error)
    return match !== null && isDuplicateFirstFieldErrorMessage(match[1])
}

async function openExportCardSource(app: App, path: string, issue: ExportCardIssue, t: UiText,
    syntax?: DuplicateMarkerSyntax, origin?: NavigationOrigin): Promise<void> {
    const { source, id } = issue
    if (source?.digest && (id === undefined || issue.markerLine !== undefined)) {
        await openObsidianFile(app, path, origin, editor => {
            const { startColumn, endColumn, digest } = source
            const changed = () => new Error(t('The card has moved or changed. Export again to refresh its location.',
                'Карточка переместилась или изменилась. Повторите экспорт, чтобы обновить её расположение.'))
            // Use one live buffer for both the marker and the reviewed block, even before autosave.
            let shift = 0
            if (id !== undefined && issue.markerLine !== undefined) {
                const matches = findIdMarkers(editor.getValue(), syntax).filter(marker => marker.id === id)
                if (matches.length !== 1 || issue.markerLine < source.line || issue.markerLine > source.endLine) throw changed()
                shift = matches[0].line - issue.markerLine
            }
            const line = source.line + shift, endLine = source.endLine + shift
            if (line < 1 || line > endLine || endLine > editor.lineCount() || startColumn > editor.getLine(line - 1).length ||
                endColumn > editor.getLine(endLine - 1).length || line === endLine && startColumn > endColumn) throw changed()
            const lines = Array.from({ length: endLine - line + 1 }, (_value, index) => {
                const row = line + index
                return editor.getLine(row - 1).slice(row === line ? startColumn : 0, row === endLine ? endColumn : undefined)
            })
            if (exportCardSourceDigest(lines.join('\n')) !== digest) throw changed()
            const from = { line: line - 1, ch: startColumn }
            const to = { line: endLine - 1, ch: endColumn }
            editor.setSelection(from, to)
            editor.scrollIntoView({ from, to }, true)
        })
        return
    }
    // Re-read the live editor when navigating a missing note. Another card may
    // now occupy the original line after a paste, edit, or external file sync.
    if (issue.code === 'missing-id' && id !== undefined) {
        await openObsidianFile(app, path, origin, editor => {
            const matches = findIdMarkers(editor.getValue(), syntax).filter(marker => marker.id === id)
            if (matches.length !== 1) throw new Error(t(
                `Cannot locate a unique marker for note ID ${id} in this file. Run the audit again.`,
                `Не удалось однозначно найти в этом файле маркер записи с ID ${id}. Повторите аудит.`))
            const marker = matches[0]
            const line = marker.line - 1
            const from = { line, ch: marker.column }
            const text = editor.getLine(line)
            const end = text.indexOf(String(id), marker.column)
            const to = { line, ch: end >= 0 ? end + String(id).length : text.length }
            editor.setSelection(from, to)
            editor.scrollIntoView({ from, to }, true)
        })
        return
    }
    if (!source || id === undefined) {
        await openAuditSource(app, { path, line: issue.line, markerLine: issue.markerLine, id }, origin, t, syntax)
        return
    }
    const file = app.vault.getAbstractFileByPath(path)
    if (!(file instanceof TFile)) throw new Error(t('The Markdown file was moved or removed. Recheck to update this location.',
        'Файл Markdown перемещён или отсутствует. Повторите проверку, чтобы найти его.'))
    const matches = findIdMarkers(await app.vault.read(file), syntax).filter(marker => marker.id === id)
    const marker = matches.length === 1 ? matches[0] : undefined
    const anchor = issue.markerLine ?? issue.line
    const lineShift = marker ? marker.line - anchor : 0
    const columnShift = marker && source.markerColumn !== undefined ? marker.column - source.markerColumn : 0
    await openAuditSource(app, { path, id, line: source.line + lineShift, endLine: source.endLine + lineShift,
        markerLine: anchor + lineShift, startColumn: source.startColumn + (source.line === anchor ? columnShift : 0),
        endColumn: source.endColumn + (source.endLine === anchor ? columnShift : 0) }, origin, t, syntax)
}

class CardIssueNotice extends Notice {
    awaitingDecision = false
    closeMenu?: () => void
    dismissed = false
    private retained?: HTMLElement

    get surface(): HTMLElement { return this.retained ?? this.containerEl }

    replaceIssue(fragment: DocumentFragment): void {
        if (this.retained) this.retained.replaceChildren(fragment)
        else this.setMessage(fragment)
    }

    setCovered(covered: boolean): void {
        if (this.dismissed) return
        if (covered) this.closeMenu?.()
        this.surface.hidden = covered
        this.surface.inert = covered
    }

    hide(): void {
        if (this.dismissed || (this.awaitingDecision && this.retained)) return
        this.closeMenu?.()
        if (this.awaitingDecision) {
            // Obsidian may evict a native notice at any time. Move the live controls once,
            // keeping both their handlers and the pending decision outside its notice stack.
            const doc = this.containerEl.ownerDocument
            const focus = doc.activeElement
            this.retained = doc.body.createDiv({ cls: ['notice', 'rudonium-native-notice', 'rudonium-native-issue', 'rudonium-retained-issue'] })
            this.retained.hidden = this.containerEl.hidden
            this.retained.inert = this.containerEl.inert
            const restoreFocus = focus && 'focus' in focus && typeof focus.focus === 'function' && this.messageEl.contains(focus)
            this.retained.append(...Array.from(this.messageEl.childNodes))
            super.hide()
            if (restoreFocus && !this.retained.hidden) (focus as HTMLElement).focus()
            return
        }
        this.dismissed = true
        this.closeMenu = undefined
        if (this.retained) this.retained.remove()
        else super.hide()
    }

}

/** The same native notice displays the next decision, including across export batches. */
export interface IssueNoticeQueue {
    notice?: CardIssueNotice
    lastSkip?: ReviewLocation
    skippedByUser?: number
    restoreFocus?: boolean
}

interface ReviewLocation { path: string; position: string; id?: number }

function reviewLocation(card: ReportedCard, t: UiText): ReviewLocation {
    const { issue } = card
    if (!card.path || issue.code === 'anki-only') {
        return { path: '', position: issue.id === undefined ? t('Anki note', 'запись Anki') : 'ID ' + issue.id, id: issue.id }
    }
    const line = issue.source?.line ?? issue.line
    const column = issue.source?.startColumn
    const position = t(`line ${line}`, `строка ${line}`) + (column ? t(`, column ${column + 1}`, `, столбец ${column + 1}`) : '')
    return { path: card.path, position, id: issue.id }
}

function showSkipFeedback(el: HTMLElement, previous: ReviewLocation, next: ReviewLocation | undefined, count: number, t: UiText): void {
    const heading = el.createDiv({ cls: 'rudonium-skip-heading' })
    setIcon(heading.createSpan({ attr: { 'aria-hidden': 'true' } }), 'check')
    heading.createEl('strong', { text: t(`Skipped: ${count}`, `Пропущено: ${count}`) })
    const sameFile = Boolean(previous.path && previous.path === next?.path)
    const name = (item: ReviewLocation) => item.path.split('/').pop() ?? ''
    const equalNames = Boolean(next && name(previous) === name(next))
    // Keep the full transition for assistive technology without repeating the source above the heading.
    const row = el.createDiv({ cls: 'rudonium-sr-only' })
    if (sameFile) row.createSpan({ text: t('Same file', 'Тот же файл') })
    const part = (item: ReviewLocation, current: boolean) => {
        const namePart = !sameFile && item.path ? (equalNames ? item.path : name(item)) + ', ' : ''
        const distinguishId = item.id !== undefined && sameFile && next?.position === previous.position && previous.id !== next.id
        const title = current ? t('Current', 'Сейчас') : t('Skipped', 'Пропущена')
        row.createSpan({ cls: current ? 'rudonium-skip-current' : 'rudonium-skip-previous',
            text: title + ': ' + namePart + item.position + (distinguishId ? ' · ID ' + item.id : '') })
    }
    part(previous, false)
    if (next) {
        row.createSpan({ text: '→', attr: { 'aria-hidden': 'true' } })
        part(next, true)
    }
}

const activeMissing = new WeakMap<App, () => void>()

export function dismissMissingCardReview(app: App): void {
    activeMissing.get(app)?.()
}

interface NoticeLocation { path: string; line: number }

let nextSkipMenu = 0

function issueDescription(issue: ExportCardIssue, t: UiText): string {
    if (issue.code === 'unrecognized-block') return formatPromptHint(issue, t)
    if (issue.code === 'anki-only') return t('No Markdown block for this note was found in the checked files.',
        'В проверенных файлах не найден блок Markdown для этой записи.')
    if (issue.code === 'duplicate-first-field' && issue.otherSource) return t(
        'These cards have the same first field. Compare their contents.',
        'У этих карточек совпадает первое поле. Сравните их содержимое.')
    if (issue.code === 'duplicate-id') return t('Multiple blocks refer to the same Anki note.',
        'Несколько блоков ссылаются на одну запись Anki.')
    if (issue.code === 'bidi-collision' && issue.fields?.length === 1) {
        const field = issue.fields[0]
        return t(`The field “${field}” changed in both Obsidian and Anki.`,
            `Поле «${field}» изменилось в Obsidian и в Anki.`)
    }
    return exportCardIssueText(issue, t)
}

interface IssueMenuItem {
    label: string
    disabled?: boolean
    activate: (event: MouseEvent) => void | Promise<void>
}

function attachIssueMenu(split: HTMLElement, more: string, primary: boolean,
    blocked: () => boolean, entries: readonly IssueMenuItem[]): () => void {
    const menuId = `rudonium-issue-menu-${++nextSkipMenu}`
    const arrow = split.createEl('button', { text: '▾', cls: primary ? 'mod-cta' : undefined, attr: { type: 'button', 'aria-label': more,
        'aria-expanded': 'false', 'aria-haspopup': 'menu', 'aria-controls': menuId } })
    const menu = split.createDiv({ cls: 'rudonium-skip-menu', attr: { id: menuId, role: 'menu', 'aria-label': more } })
    const rows = entries.map(({ label, disabled, activate }) => {
        const row = menu.createEl('button', { text: label, attr: { type: 'button', role: 'menuitem', tabindex: '-1' } })
        row.disabled = !!disabled
        row.onclick = async event => {
            event.stopPropagation()
            if (menu.hidden || row.disabled || blocked()) return
            toggle(false)
            arrow.focus()
            await activate(event)
            if (!blocked() && arrow.isConnected) arrow.focus()
        }
        return row
    })
    const enabled = rows.filter(row => !row.disabled)
    menu.hidden = true
    // The top layer keeps the flyout visible above Obsidian's scrolling notice stack.
    const popup = menu as HTMLElement & { showPopover?: () => void; hidePopover?: () => void }
    const view = menu.ownerDocument.defaultView
    const nativePopup = typeof popup.showPopover === 'function' && typeof popup.hidePopover === 'function'
    if (nativePopup) menu.setAttribute('popover', 'manual')
    const position = () => {
        if (!view || menu.hidden || !nativePopup) return
        const anchor = arrow.getBoundingClientRect()
        const bounds = menu.getBoundingClientRect()
        const margin = 8, gap = 4
        const x = Math.max(margin, Math.min(anchor.right - bounds.width, view.innerWidth - bounds.width - margin))
        const preferredY = anchor.bottom + gap + bounds.height <= view.innerHeight - margin
            ? anchor.bottom + gap : anchor.top - gap - bounds.height
        const y = Math.max(margin, Math.min(preferredY, view.innerHeight - bounds.height - margin))
        menu.style.setProperty('--rudonium-menu-x', `${x}px`)
        menu.style.setProperty('--rudonium-menu-y', `${y}px`)
    }
    const outside = (event: PointerEvent) => {
        if (!event.composedPath().includes(split)) toggle(false)
    }
    const toggle = (open: boolean, last = false) => {
        if (open !== !menu.hidden) {
            menu.hidden = !open
            arrow.setAttribute('aria-expanded', String(open))
            if (open) {
                if (nativePopup) popup.showPopover()
                position()
                menu.ownerDocument.addEventListener?.('pointerdown', outside, true)
                view?.addEventListener?.('resize', position)
                menu.ownerDocument.addEventListener?.('scroll', position, true)
            } else {
                if (nativePopup) popup.hidePopover()
                menu.ownerDocument.removeEventListener?.('pointerdown', outside, true)
                view?.removeEventListener?.('resize', position)
                menu.ownerDocument.removeEventListener?.('scroll', position, true)
            }
        }
        if (open) enabled[last ? enabled.length - 1 : 0]?.focus()
    }
    arrow.onclick = event => { event.stopPropagation(); if (!blocked()) toggle(menu.hidden) }
    arrow.onkeydown = event => {
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault(); event.stopPropagation()
            if (!blocked()) toggle(true, event.key === 'ArrowUp')
        }
    }
    split.addEventListener('focusout', event => {
        const next = event.relatedTarget
        if (!next || !('nodeType' in next) || !split.contains(next as Node)) toggle(false)
    })
    menu.onkeydown = event => {
        if (event.key === 'Escape') {
            event.preventDefault(); event.stopPropagation(); toggle(false); arrow.focus()
        } else if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
            event.preventDefault(); event.stopPropagation()
            const index = enabled.indexOf(event.target as HTMLButtonElement)
            const next = event.key === 'Home' ? 0 : event.key === 'End' ? enabled.length - 1
                : (index + (event.key === 'ArrowDown' ? 1 : -1) + enabled.length) % enabled.length
            enabled[next]?.focus()
        }
    }
    return () => toggle(false)
}

function renderDecisionNotice(app: App, card: ReportedCard, t: UiText, kind: SyncIssueKind, options: IssueActions,
    signal: AbortSignal, repair: (primary: boolean) => Promise<void>, repairMarkers: (onlyPath?: string) => Promise<void>, auditIssue: () => Promise<void>, finish: (choice: IssueDecision) => void,
    queue?: IssueNoticeQueue): CardIssueNotice {
    const { issue } = card
    const fragment = createFragment()
    const body = fragment.createDiv({ cls: 'rudonium-issue-notice' })
    const lastSkip = queue?.lastSkip
    const header = body.createDiv({ cls: 'rudonium-issue-header', attr: { tabindex: '-1' } })
    addStatusIcon(header, kind === 'collision' ? 'info' : 'warning')
    const heading = header.createDiv({ cls: 'rudonium-issue-heading',
        attr: { role: 'heading', 'aria-level': '2', 'aria-description': issueExplanation(kind, t) } })
    heading.createEl('strong', { text: issue.code === 'unrecognized-block'
        ? t('Card format not recognized', 'Формат карточки не распознан') : issueTitle(kind, t) })
    const stopLabel = t('Stop sync', 'Остановить синхронизацию')
    const stop = header.createEl('button', { cls: 'rudonium-issue-stop',
        attr: { type: 'button', 'aria-label': stopLabel, title: stopLabel } })
    setIcon(stop, 'x')
    const description = issueDescription(issue, t)
    if (description) body.createDiv({ cls: 'rudonium-issue-description', text: description })
    if (options.detail && options.detail !== issue.message && options.detail !== description) body.createEl('small', { text: options.detail })
    const places = body.createDiv({ cls: 'rudonium-issue-locations' })

    const skipped = queue?.skippedByUser ?? 1
    const sourceRow = () => {
        if (!lastSkip) return places
        const row = places.createDiv({ cls: 'rudonium-skip-with-source' })
        const feedback = row.createDiv({ cls: 'rudonium-skip-feedback',
            attr: { role: 'status', 'aria-live': 'polite', 'aria-atomic': 'true' } })
        showSkipFeedback(feedback, lastSkip, reviewLocation(card, t), skipped, t)
        return row
    }
    const drawLocations = (locations: readonly NoticeLocation[]) => {
        places.empty()
        const first = sourceRow()
        const seen = new Set<string>()
        for (const location of locations) {
            const key = JSON.stringify([location.path, location.line])
            if (!location.path || seen.has(key)) continue
            seen.add(key)
            const label = t(`${location.path} · line ${location.line}`, `${location.path} · строка ${location.line}`)
            const parent = seen.size === 1 ? first : places
            const button = parent.createEl('button', { cls: 'rudonium-issue-location',
                attr: { type: 'button', 'aria-label': t('Open in Obsidian', 'Открыть в Obsidian') + ' · ' + label } })
            const icon = button.createSpan({ cls: 'rudonium-location-icon', attr: { 'aria-hidden': 'true' } })
            setIcon(icon, 'file-text')
            const compact = parent !== places
            const basename = location.path.split('/').pop()
            const ambiguous = locations.length > 1 || (lastSkip && lastSkip.path !== location.path && lastSkip.path.split('/').pop() === basename)
            button.createSpan({ cls: 'rudonium-location-path', text: compact && !ambiguous && basename ? basename : location.path })
            button.createSpan({ cls: 'rudonium-location-line', text: t(`line ${location.line}`, `строка ${location.line}`) })
            setIcon(button.createSpan({ cls: 'rudonium-location-arrow', attr: { 'aria-hidden': 'true' } }), 'chevron-right')
            button.onclick = event => {
                event.stopPropagation()
                if (signal.aborted || notice.dismissed) return
                const open = kind === 'duplicateId' && issue.id !== undefined
                    ? openObsidianFile(app, location.path, undefined, editor => {
                        const matches = findIdMarkers(editor.getValue(), options.syntax).filter(marker => marker.id === issue.id)
                        const marker = matches.find(item => item.line === location.line) ?? (matches.length === 1 ? matches[0] : undefined)
                        if (!marker) throw new Error(t('The source has changed. Check this issue again.',
                            'Расположение карточки изменилось. Повторите проверку.'))
                        const from = { line: marker.line - 1, ch: marker.column }
                        editor.setCursor(from)
                        editor.scrollIntoView({ from, to: from }, true)
                    })
                    : location.path === card.path && location.line === (issue.source?.line ?? issue.line)
                        ? openExportCardSource(app, location.path, issue, t, options.syntax)
                        : openAuditSource(app, location, undefined, t, options.syntax)
                void open.catch(error => { if (!notice.dismissed) status.setText(localizeExportError(String(error), t)) })
            }
        }
    }
    const status = body.createEl('small', { attr: { role: 'status', 'aria-live': 'polite' } })
    if (kind === 'ankiOnly' && issue.id !== undefined) {
        const id = String(issue.id)
        const idRow = sourceRow().createDiv({ cls: 'rudonium-id-row' })
        idRow.createSpan({ text: t('Anki note ID', 'ID записи Anki') })
        idRow.createEl('code', { text: id })
        const copy = idRow.createEl('button', { text: t('Copy ID', 'Скопировать ID'), attr: { type: 'button' } })
        copy.onclick = async event => {
            event.stopPropagation()
            if (signal.aborted || notice.dismissed) return
            try {
                await navigator.clipboard.writeText(id)
                status.setText(t('ID copied.', 'ID скопирован.'))
            } catch {
                status.setText(t('Could not copy the ID. Select the number to copy it.', 'Не удалось скопировать ID. Выделите номер и скопируйте его.'))
            }
        }
    } else {
        const initial = card.locations?.length ? card.locations : [
            { path: card.path, line: issue.source?.line ?? issue.line },
            ...(issue.otherSource ? [issue.otherSource] : []),
        ]
        drawLocations(initial)
        if (kind === 'duplicateId' && !card.locations?.length && options.duplicateLocations) {
            void options.duplicateLocations().then(found => {
                if (!signal.aborted && !notice.dismissed && found.length) drawLocations(found)
            }).catch(() => { if (!signal.aborted && !notice.dismissed) status.setText(t(
                'Some source locations could not be read. Compare the ID links to check them again.',
                'Не удалось прочитать все расположения. Чтобы повторить проверку, откройте сравнение связей ID.')) })
        }
    }

    const actions = body.createDiv({ cls: 'rudonium-notice-actions' })
    const previous = queue?.notice
    const notice = previous && !previous.dismissed ? previous : new CardIssueNotice(fragment, 0)
    if (notice === previous) notice.replaceIssue(fragment)
    if (queue) queue.notice = notice
    notice.setCovered(false)
    if (lastSkip && queue) {
        const doc = header.ownerDocument
        if (queue.restoreFocus && (!doc.activeElement || doc.activeElement === doc.body)) header.focus({ preventScroll: true })
        queue.lastSkip = undefined
        queue.restoreFocus = false
    }
    let acting = false
    notice.containerEl?.classList.add('rudonium-native-notice', 'rudonium-native-issue')
    updateNoticeStack(notice.containerEl)
    notice.messageEl?.classList.add('rudonium-notice-message')
    const invoke = (run: () => void | Promise<void>) => async (event: MouseEvent) => {
        event.stopPropagation()
        if (signal.aborted || notice.dismissed || acting) return
        acting = true
        try { await run() }
        catch (error) {
            const message = localizeExportError(String(error), t)
            if (notice.dismissed) showStatusNotice(message, t, 'error')
            else status.setText(message)
        } finally { acting = false }
    }
    // A native dismiss may be temporary. This explicit action terminates the current run.
    stop.onclick = invoke(() => {
        finish('cancel')
        const message = t('Sync cancelled.', 'Синхронизация отменена.')
        if (options.onCancelByClose) options.onCancelByClose(message)
        else showStatusNotice(message, t, 'info')
    })
    const modalAction = (button: HTMLButtonElement, open: () => Promise<void>) => {
        button.onclick = invoke(async () => {
            try { await open() }
            finally { if (!notice.dismissed && !notice.surface.hidden) button.focus() }
        })
    }
    const fixes = actions.createDiv({ cls: 'rudonium-split-skip' })
    const fix = fixes.createEl('button', { cls: 'mod-cta', text: options.primaryLabel ?? issuePrimaryLabel(kind, t), attr: { type: 'button' } })
    modalAction(fix, () => repair(true))
    const blocked = () => acting || signal.aborted || notice.dismissed
    const closeFix = attachIssueMenu(fixes, t('More repair options', 'Другие варианты исправления'), true, blocked, [
        { label: issueReviewLabel(kind, t), activate: invoke(() => repair(false)) },
        ...(kind === 'marker' && issue.id !== undefined && issue.line > 0 && options.repairMarkers ? [{
            label: t('Remove all unlinked ID markers in this file', 'Убрать все непривязанные маркеры ID в этом файле'),
            activate: invoke(() => repairMarkers(card.path)),
        }, {
            label: t('Remove all unlinked ID markers in this sync', 'Убрать все непривязанные маркеры ID в этой синхронизации'),
            activate: invoke(() => repairMarkers()),
        }] : []),
    ])
    const audit = actions.createEl('button', { text: t('Audit', 'Аудит'),
        attr: { type: 'button', 'aria-label': t('Run audit', 'Провести аудит') } })
    audit.disabled = !options.audit
    modalAction(audit, auditIssue)
    const split = actions.createDiv({ cls: 'rudonium-split-skip' })
    split.createEl('button', { text: t('Skip', 'Пропустить'),
        attr: { type: 'button', 'aria-label': t('Skip this record', 'Пропустить эту запись') } })
        .onclick = invoke(() => finish('skip'))
    const more = t('More skip options', 'Другие варианты пропуска')
    const closeSkip = attachIssueMenu(split, more, false, blocked, [
        { label: kind === 'collision' ? t('Skip conflicts for this run', 'Пропускать конфликты до конца запуска') : t('Skip errors of this type for this run', 'Пропускать такие ошибки до конца запуска'),
            activate: invoke(() => finish('skip-type')) },
        { label: kind === 'collision' ? t('Always skip conflicting fields', 'Всегда пропускать спорные поля') : t('Always skip errors of this type', 'Всегда пропускать такие ошибки'),
            disabled: !options.persist, activate: invoke(savePreference) },
        { label: t('Stop sync', 'Остановить синхронизацию'), activate: invoke(() => finish('cancel')) },
    ])
    notice.closeMenu = () => { closeFix(); closeSkip() }

    async function savePreference(): Promise<void> {
        if (!options.persist) return
        notice.setCovered(true)
        const where = kind === 'collision'
            ? t('Settings → Rudonium Anki Toolkit → Sync → Bidirectional sync → Conflicting edits',
                'Настройки → Rudonium Anki Toolkit → Синхронизация → Двусторонняя синхронизация → При конфликте правок')
            : t('Settings → Rudonium Anki Toolkit → Sync → Error handling → ',
                'Настройки → Rudonium Anki Toolkit → Синхронизация → Обработка ошибок → ') + issueSettingLabel(kind, t)
        const reversal = kind === 'collision' ? t('Choose “Ask” or “Apply the newer edit”.',
            'Выберите «Спрашивать» или «Применять более позднюю правку».') : t('Turn off the switch for ', 'Выключите переключатель «') + issueSettingLabel(kind, t) + t('.', '».')
        try {
            const accepted = await confirmDialog(app, t, {
                title: kind === 'collision' ? t('Always skip conflicting fields?', 'Всегда пропускать спорные поля?') : t('Always skip errors of this type?', 'Всегда пропускать такие ошибки?'),
                message: t('Yes saves this rule for the current and future runs. You can change it later under ',
                    'При выборе «Да» правило сохранится для текущего и следующих запусков. Вернуть прежнее поведение можно здесь: ') + where + '. ' + reversal,
                accept: t('Yes', 'Да'), cancel: t('No', 'Нет'), signal,
            })
            if (accepted && !signal.aborted) {
                await options.persist(kind)
                if (!signal.aborted) {
                    showStatusNotice(t('Skip rule saved. You can change it under ', 'Правило пропуска сохранено. Его можно изменить в разделе ') + where, t, 'info')
                    finish('always')
                }
            }
        } finally {
            notice.setCovered(false)
        }
    }
    return notice
}

function cardIssueLocation(path: string, issue: ExportCardIssue, t: UiText): string {
    const line = t(`${path} · line ${issue.line}`, `${path} · строка ${issue.line}`)
    const column = issue.source?.startColumn
    return issue.code === 'duplicate-first-field' && column !== undefined && column > 0
        ? line + t(`, column ${column + 1}`, `, столбец ${column + 1}`) : line
}

export interface ReportedCard { path: string; issue: ExportCardIssue; deck?: string; locations?: readonly NoticeLocation[] }

export interface ExportRepairTarget {
    id: number
    path: string
    profile?: string
    scopeSignature?: string
}

export function openExportIssueRepair(plugin: MyPlugin, card: ReportedCard, profile?: string, signal?: AbortSignal,
    withWriteLock?: (action: () => Promise<void>) => Promise<void>, primary = false, onMarkerRemoved?: (path: string, id: number) => void): Promise<SyncIssueRepairResult> {
    const { issue } = card
    const kind = exportIssueKind(issue)
    if (!kind) return Promise.resolve('cancel')
    const sources: RepairLocation[] = card.path ? [{ path: card.path, ...issue.source, line: issue.source?.line ?? issue.line, markerLine: issue.id === undefined ? undefined : issue.markerLine ?? issue.line }] : []
    if (issue.otherSource) sources.push({ path: issue.otherSource.path, line: issue.otherSource.line,
        markerLine: issue.otherSource.line })
    return openSyncIssueRepair(plugin, { origin: 'export', kind, primary, id: issue.id, profile, withWriteLock, onMarkerRemoved, signal, deck: issue.deck ?? card.deck, sources,
        ankiIds: issue.ankiCandidates?.map(row => row.id), fields: issue.fields,
        detail: exportCardIssueText(issue, uiFor(plugin.settings)) })
}

type IssueDecision = 'fixed' | 'skip' | 'skip-type' | 'always' | 'cancel'
interface IssueActions {
    /** A running sync shows this once, after it finishes its own cleanup. */
    onCancelByClose?: (message: string) => void
    syntax?: DuplicateMarkerSyntax
    duplicateLocations?: () => Promise<readonly NoticeLocation[]>
    primaryLabel?: string
    repairMarkers?: (signal: AbortSignal, onlyPath?: string) => Promise<void>
    repair: (signal: AbortSignal, primary?: boolean) => Promise<SyncIssueRepairResult>
    audit?: (signal: AbortSignal) => void | Promise<'continue' | 'stop' | 'back' | 'recheck'>
    persist?: (kind: SyncIssueKind) => Promise<void>
    detail?: string
}

/** Exactly one active decision per vault. Dismissing a notice never authorizes a write. */
export function showSyncIssueDecision(app: App, card: ReportedCard, t: UiText,
    actions: IssueActions, queue?: IssueNoticeQueue): Promise<IssueDecision> {
    dismissMissingCardReview(app)
    const kind = exportIssueKind(card.issue)
    if (!kind) return Promise.resolve('cancel')
    return new Promise(resolve => {
        let notice: CardIssueNotice
        const controller = new AbortController()
        let editing = false
        let cancelled = false
        let done = false
        const finish = (decision: IssueDecision) => {
            if (done) return
            done = true
            if (activeMissing.get(app) === cancel) activeMissing.delete(app)
            controller.abort()
            notice.awaitingDecision = false
            if (queue && decision === 'skip') {
                queue.restoreFocus = notice.surface.contains(notice.surface.ownerDocument.activeElement)
                queue.lastSkip = reviewLocation(card, t)
                queue.skippedByUser = (queue.skippedByUser ?? 0) + 1
                const fragment = createFragment()
                const status = fragment.createDiv({ cls: 'rudonium-skip-feedback',
                    attr: { role: 'status', 'aria-live': 'polite', 'aria-atomic': 'true' } })
                notice.closeMenu?.()
                notice.closeMenu = undefined
                notice.replaceIssue(fragment)
                notice.setCovered(false)
                showSkipFeedback(status, queue.lastSkip, undefined, queue.skippedByUser, t)
            } else if (queue && (decision === 'skip-type' || decision === 'always')) notice.setCovered(true)
            else notice.hide()
            resolve(decision)
        }
        const cancel = () => {
            cancelled = true
            controller.abort()
            if (!editing) finish('cancel')
            else {
                // Keep the scan lock until the editor finishes its guarded writes.
                notice.awaitingDecision = false
                notice.hide()
            }
        }
        activeMissing.set(app, cancel)
        const visit = async (action: () => Promise<SyncIssueRepairResult>) => {
            editing = true
            notice.setCovered(true)
            try {
                const result = await action()
                if (cancelled) finish('cancel')
                else if (result !== 'back') finish(result)
            } finally {
                editing = false
                if (cancelled) finish('cancel')
                if (!done) notice.setCovered(false)
            }
        }
        notice = renderDecisionNotice(app, card, t, kind, actions, controller.signal,
            primary => visit(() => actions.repair(controller.signal, primary)),
            onlyPath => visit(async () => {
                if (!actions.repairMarkers) return 'back'
                await actions.repairMarkers(controller.signal, onlyPath)
                return 'fixed'
            }),
            () => visit(async () => {
                const result = await actions.audit?.(controller.signal)
                if (result === 'continue') return 'skip'
                if (result === 'recheck') return 'fixed'
                return result === 'back' ? 'back' : 'cancel'
            }), finish, queue)
        notice.awaitingDecision = true
    })
}

export async function showMissingAnkiCardNotice(app: App, cards: readonly ReportedCard[], t: UiText,
    audit?: (deck?: string) => void, syntax?: DuplicateMarkerSyntax,
    options: { repair?: (card: ReportedCard, signal: AbortSignal, primary?: boolean) => Promise<SyncIssueRepairResult>;
        onCancelByClose?: IssueActions['onCancelByClose'];
        repairMarkers?: IssueActions['repairMarkers'];
        pausedAudit?: (card: ReportedCard, signal: AbortSignal) => Promise<'continue' | 'stop' | 'back' | 'recheck'>;
        persist?: (kind: SyncIssueKind) => Promise<void>; detail?: string; summary?: boolean;
        duplicateLocations?: (id: number) => Promise<readonly NoticeLocation[]>;
        queue?: IssueNoticeQueue;
        skipType?: (kind: SyncIssueKind) => void; onFixed?: (card: ReportedCard) => void;
        onSkip?: (card: ReportedCard, scope?: 'record' | 'type') => void } = {}): Promise<boolean> {
    const skippedTypes = new Set<SyncIssueKind>()
    const skippedRecords = new Set<string>()
    const skipped = new Map<string, ExportCardIssue[]>()
    const queue: IssueNoticeQueue = options.queue ?? {}
    try {
        for (const card of cards) {
            const kind = exportIssueKind(card.issue)
            if (!kind) return false
            const key = exportRecordKey(card)
            if (!skippedTypes.has(kind) && !skippedRecords.has(key)) {
                const decision = await showSyncIssueDecision(app, card, t, {
                    onCancelByClose: options.onCancelByClose,
                    repairMarkers: options.repairMarkers,
                    primaryLabel: options.repair ? undefined : t('Open in Obsidian', 'Открыть в Obsidian'),
                    repair: options.repair ? (signal, primary) => options.repair!(card, signal, primary) : async () => {
                        try { await openExportCardSource(app, card.path, card.issue, t, syntax) }
                        catch (error) { showStatusNotice(localizeExportError(String(error), t), t, 'error') }
                        return 'cancel'
                    },
                    audit: options.pausedAudit ? signal => options.pausedAudit!(card, signal) :
                        audit && (() => audit(card.issue.deck ?? card.deck)),
                    persist: options.persist, detail: options.detail, syntax,
                    duplicateLocations: options.duplicateLocations && card.issue.id !== undefined
                        ? () => options.duplicateLocations!(card.issue.id!) : undefined,
                }, queue)
                if (decision === 'cancel') return false
                if (decision === 'fixed') { options.onFixed?.(card); return false }
                if (decision === 'skip') skippedRecords.add(key)
                if (decision === 'skip-type' || decision === 'always') {
                    skippedTypes.add(kind)
                    options.skipType?.(kind)
                }
            }
            options.onSkip?.(card, skippedTypes.has(kind) ? 'type' : 'record')
            const rows = skipped.get(card.path) ?? []
            rows.push(card.issue)
            skipped.set(card.path, rows)
        }
    } finally {
        if (!options.queue) queue.notice?.hide()
    }
    if (cards.length && options.summary !== false) {
        showStatusNotice([skippedExportNotes(new Set(), skipped, 0, t), options.detail].filter(Boolean).join('\n'), t, 'warning')
    }
    return true
}

export function singleAuditDeck(decks: readonly (string | undefined)[]): string | undefined {
    const first = decks[0]?.trim()
    return first && decks.every(deck => deck?.trim() === first) ? first : undefined
}

export function auditDeckForFile(file: { deck?: string; cardIssues?: readonly ExportCardIssue[] }): string | undefined {
    const issues = file.cardIssues ?? []
    return issues.length ? singleAuditDeck(issues.map(issue => issue.deck ?? file.deck)) : file.deck
}

function formatImageSize(bytes: number, t: UiText): string {
    if (bytes < 1000) return `${bytes} ${t('B', 'Б')}`
    const unit = bytes >= 1000000 ? 1000000 : 1000
    const count = (bytes / unit).toLocaleString(t('', 'ru') || undefined, { maximumFractionDigits: 1 })
    return `${count} ${unit === 1000 ? t('KB', 'КБ') : t('MB', 'МБ')}`
}

function showRows(container: HTMLElement, length: number, renderRow: (row: HTMLElement, index: number) => void, t: UiText): void {
    if (!length) return
    const list = container.createEl('ul')
    let displayed = 0
    const more = length > rowsPerPage ? container.createEl('button') : undefined
    const next = () => {
        const end = Math.min(length, displayed + rowsPerPage)
        for (; displayed < end; displayed++) {
            const row = list.createEl('li')
            row.classList.add('rudonium-export-list-item')
            renderRow(row, displayed)
        }
        if (more) {
            const remaining = Math.min(rowsPerPage, length - displayed)
            if (remaining) more.setText(t(`Show ${remaining} More`, `Показать ещё ${remaining}`))
            else more.remove()
        }
    }
    if (more) more.onclick = next
    next()
}

function showFieldStatus(parent: HTMLElement, notes: readonly ExportFieldPreview[] | undefined, title: string, t: UiText): void {
    if (!notes?.length) return
    const section = parent.createDiv({ attr: { role: 'group', 'aria-label': title } })
    section.createEl('strong', { text: title }).classList.add('rudonium-text-muted')
    showRows(section, notes.length, (item, index) => {
        const { id, fields } = notes[index]
        item.textContent = `Anki ID ${id} · ${fields.join(', ')}`
        item.classList.add('rudonium-wrap-anywhere')
    }, t)
}

function reviewHeadline(body: HTMLElement, state: StatusKind, title: string, count: string): HTMLElement {
    body.classList.add('rudonium-audit-window')
    const summary = body.createDiv({ cls: 'rudonium-audit-summary', attr: { role: 'status' } })
    addStatusIcon(summary, state)
    const overview = summary.createDiv({ cls: 'rudonium-audit-overview' })
    const headline = overview.createDiv({ cls: 'rudonium-audit-headline' })
    headline.createEl('strong', { text: title })
    return headline.createSpan({ cls: 'rudonium-audit-meta', text: count })
}

type Review =
    { rows: readonly ExportPreviewRow[]; apply: (selected: ExportPreviewSelection) => void; scopeLabel?: string; ankiProfile?: string } |
    { skipped: readonly ReportedCard[] } |
    { report: ExportRunReport; retry: (paths: ReadonlySet<string>) => void } |
    { recovery: readonly ExportRecoveryRow[]; recheck: (paths: ReadonlySet<string>, profile: string) => void;
        actions?: ExportRecoveryActions }

class ExportReviewModal extends ReviewModal {
    private readonly review: Review
    private closed = false
    private navigating = false
    private reviewCommands?: HTMLElement
    private exit?: HTMLButtonElement

    constructor(app: App, review: Review, private readonly t: UiText, private readonly openAudit?: (deck?: string) => void,
        private readonly sourceSyntax?: DuplicateMarkerSyntax) {
        super(app)
        this.review = review
    }

    onOpen(): void {
        this.modalEl.classList.add('rudonium-modal-52rem')
        installModalLayout(this, this.t)
        const review = this.review
        if ('rows' in review) this.showPreview(review.rows, review.apply, review.scopeLabel)
        else if ('skipped' in review) this.showSkipped(review.skipped)
        else if ('report' in review) this.showReport(review.report, review.retry)
        else this.showRecovery(review.recovery, review.recheck, review.actions)
        const exit = this.reviewCommands ?? this.footer()
        exit.classList.add('rudonium-dialog-footer')
        const label = 'rows' in review ? this.t('Cancel', 'Отмена') : this.t('Close', 'Закрыть')
        this.exit = exit.createEl('button', { text: label, attr: { type: 'button', 'data-rudonium-close-action': 'true' } })
        this.exit.onclick = () => this.close()
    }

    protected releaseReview(): void {
        this.closed = true
        if (activeReview.get(this.app) === this) activeReview.delete(this.app)
        this.contentEl.empty()
    }

    private async openFile(path: string, line?: number, issue?: ExportCardIssue): Promise<void> {
        if (this.navigating) return
        this.navigating = true
        try {
            const origin = { modal: this, isClosed: () => this.closed }
            if (issue) await openExportCardSource(this.app, path, issue, this.t, this.sourceSyntax, origin)
            else await openAuditSource(this.app, { path, line }, origin, this.t)
        } catch (error) {
            if (!this.closed) showStatusNotice(localizeExportError(String(error), this.t), this.t, 'error')
        } finally {
            this.navigating = false
        }
    }

    private footer(): HTMLElement {
        const footer = this.contentEl.createDiv({ cls: 'modal-button-container' })
        footer.classList.add('rudonium-wrap-controls')
        return footer
    }

    private addAuditButton(parent: HTMLElement, deck?: string): void {
        const openAudit = this.openAudit
        if (!openAudit) return
        parent.createEl('button', { text: this.t('Run Audit', 'Провести аудит') }).onclick = () => {
            this.close()
            openAudit(deck)
        }
    }

    private showFileIssues(parent: HTMLElement, path: string, errors: readonly string[], issues: readonly ExportCardIssue[] = []): void {
        if (issues.length) {
            if (hasMissingAnkiId(issues)) {
                const help = parent.createEl('details')
                help.createEl('summary', { text: this.t('How to restore the link', 'Как восстановить связь') })
                help.createEl('p', { cls: 'setting-item-description', text: this.t(
                    'Check the open Anki profile. If the note was deleted, use Undo in Anki if available, or restore it from a backup made before the deletion. Then retry this file.',
                    'Проверьте открытый профиль Anki. Если запись удалена, отмените удаление в Anki, если это ещё возможно, или восстановите её из копии, сделанной до удаления. Затем повторите экспорт файла.') })
                if (this.openAudit) help.createEl('p', { cls: 'setting-item-description', text: this.t(
                    'Retrying checks the same ID again. If you find the same note under a different ID, compare the fields before replacing the stale ID in the existing Obsidian block.',
                    'Повтор снова проверит тот же ID. Если в Anki найдётся та же запись с другим ID, сравните поля перед заменой старого ID в существующем блоке Obsidian.') })
            }
            const list = parent.createEl('ul', { attr: { 'aria-label': this.t('Card issues', 'Проблемы карточек') } })
            for (const issue of issues) {
                const item = list.createEl('li')
                const message = exportCardIssueText(issue, this.t)
                const duplicate = issue.code === 'duplicate-first-field'
                const label = duplicate ? this.t('Show Note', 'Показать запись') : this.t(`Open line ${issue.line}`, `Открыть строку ${issue.line}`)
                const line = item.createDiv({ cls: 'rudonium-report-issue' })
                const heading = reportIssueTitle(issue, this.t)
                if (heading) {
                    line.createSpan({ text: heading })
                    if (issue.id !== undefined) line.createSpan({ cls: 'rudonium-audit-meta', text: 'ID ' + issue.id })
                } else line.createEl('p', { text: message, cls: 'rudonium-export-review-message' })
                line.createEl('button', { text: label }).onclick = () => {
                    void this.openFile(path, issue.line, issue)
                }
                if (heading && message !== heading) {
                    const details = item.createEl('details')
                    details.createEl('summary', { text: this.t('Details', 'Подробности') })
                    details.createEl('p', { text: message })
                }
                this.showDuplicateEvidence(item, issue)
            }
        }
        const shown = new Set(issues.map(issue => issue.message))
        const duplicate = issues.some(issue => issue.code === 'duplicate-first-field')
        const prefix = `${path}: `
        showErrors(parent, errors.filter(error => !shown.has(error) && !shown.has(error.slice(prefix.length)) &&
            !(duplicate && isReportedDuplicateAddError(error))), this.t)
    }

    private showDuplicateEvidence(parent: HTMLElement, issue: ExportCardIssue): void {
        const { t, review } = this
        const candidate = issue.otherSource
        if (candidate) parent.createEl('button', { text: t('Show Other Obsidian Note', 'Показать вторую запись в Obsidian') }).onclick =
            () => this.openFile(candidate.path, candidate.line)
        const profile = 'rows' in review ? review.ankiProfile : 'report' in review ? review.report.ankiProfile : undefined
        for (const note of issue.ankiCandidates ?? []) {
            const details = parent.createEl('details')
            details.createEl('summary', { text: [`Anki ID ${note.id}`, note.modelName, ...note.decks].filter(Boolean).join(' · ') })
            for (const field of note.fieldChanges) {
                details.createEl('strong', { text: field.name })
                details.createEl('p', { text: t('In Anki', 'В Anki') })
                details.createEl('pre', { text: field.anki ?? t('(Unavailable)', '(Нет данных)') }).classList.add('rudonium-pre-wrap')
                details.createEl('p', { text: t('In Obsidian', 'В Obsidian') })
                details.createEl('pre', { text: field.source ?? t('(Unavailable)', '(Нет данных)') }).classList.add('rudonium-pre-wrap')
            }
            if (profile) details.createEl('button', { text: t('Open in Anki', 'Открыть в Anki') }).onclick = async () => {
                try { await openAuditAnkiNote(note.id, { active: profile }, t) }
                catch (error) { if (!this.closed) showStatusNotice(localizeExportError(String(error), t), t, 'error') }
            }
        }
    }

    private showSkipped(cards: readonly ReportedCard[]): void {
        const { t } = this
        this.titleEl.setText(t('Skipped Cards', 'Пропущенные карточки'))
        this.contentEl.classList.add('rudonium-export-review')
        reviewHeadline(this.contentEl, 'warning', t('Matching first fields', 'Совпало первое поле'),
            t(`Skipped: ${cards.length}`, `Пропущено ${cards.length}`))
        this.contentEl.createDiv({ cls: 'rudonium-audit-note', text: t(
            'Compare each card with the matching note in Anki or in this export.',
            'Сравните карточки с найденными записями в Anki или в этом экспорте.') })
        showRows(this.contentEl.createDiv({ cls: 'rudonium-export-groups' }), cards.length, (item, index) => {
            const { path, issue, deck } = cards[index]
            const head = item.createDiv({ cls: 'rudonium-export-review-line' })
            head.createEl('strong', { text: cardIssueLocation(path, issue, t) }).classList.add('rudonium-wrap-anywhere')
            head.createEl('button', { text: t('Show Note', 'Показать запись') }).onclick = () => this.openFile(path, issue.line, issue)
            this.showDuplicateEvidence(item, issue)
            this.addAuditButton(item, issue.deck ?? deck)
        }, t)
    }

    private showPreview(allRows: readonly ExportPreviewRow[], apply: (selected: ExportPreviewSelection) => void, scopeLabel?: string): void {
        const { t } = this
        this.titleEl.setText(t('Preview Anki Export', 'Предпросмотр экспорта в Anki'))
        this.contentEl.classList.add('rudonium-export-review', 'rudonium-report')
        const profile = 'rows' in this.review && this.review.ankiProfile
        const context = [profile && t('Anki profile · ', 'Профиль Anki · ') + profile, scopeLabel].filter(Boolean).join(' · ')
        if (context) this.contentEl.createDiv({ cls: 'rudonium-audit-context', text: context })
        const repairs = allRows.filter(row => row.operations?.some(op => op.kind === 'spacing'))
        const rows = allRows.flatMap(row => {
            if (!row.operations?.some(op => op.kind === 'spacing')) return [row]
            const operations = row.operations.filter(op => op.kind !== 'spacing')
            return operations.length || row.fieldConflicts?.length || row.keptAnkiFields?.length ||
                row.errors?.length || row.cardIssues?.length || row.exportRules?.length ? [{ ...row, operations }] : []
        })
        const changed = rows.filter(row => row.operations?.length).length
        const errors = rows.some(row => row.errors?.length || row.cardIssues?.length)
        const fieldConflicts = rows.some(row => row.fieldConflicts?.length)
        const repairOnly = repairs.length > 0 && !changed && !errors && !fieldConflicts
        const selected = new Set<string>()
        const planned = new Map(rows.filter(row => row.operations?.length)
            .map(row => [row.path, new Set(row.operations?.filter(operation => !operation.cardImpact && !operation.requiresExplicitSelection)
                .map(operation => operation.key))] as const))
        let operationCount = Array.from(planned.values()).reduce((total, keys) => total + keys.size, 0)
        const deletions = rows.reduce((sum, row) => sum + (row.operations?.filter(op => op.kind === 'delete').length ?? 0), 0)
        const attention = rows.filter(row => row.errors?.length || row.cardIssues?.length || row.fieldConflicts?.length).length
        const headline = changed ? t(`Files with changes: ${changed}`, `Файлов с изменениями · ${changed}`) :
            repairOnly ? t(`Format Markdown in ${repairs.length} file(s)`, `Файлов для форматирования Markdown · ${repairs.length}`) :
                attention ? t('Needs review', 'Требует проверки') : t('No changes to export', 'Изменений для экспорта нет')
        const counts = reviewHeadline(this.contentEl, attention || deletions ? 'warning' : changed || repairOnly ? 'info' : 'success', headline, '')
        let exportButton: HTMLButtonElement | undefined
        const updateButton = () => {
            counts.setText([
                (changed || fieldConflicts) && t(`Selected operations: ${operationCount + selected.size}`, `Выбрано операций ${operationCount + selected.size}`),
                attention && t(`Files to review: ${attention}`, `Файлов для проверки ${attention}`),
                deletions && t(`Proposed deletions: ${deletions}`, `Предложено удалений ${deletions}`),
            ].filter(Boolean).join(' · '))
            if (exportButton) exportButton.disabled = !repairOnly && operationCount === 0 && selected.size === 0
        }
        updateButton()
        const kinds = {
            field: t('Update field', 'Обновить поле'),
            tags: t('Update tags', 'Обновить теги'),
            deck: t('Move cards', 'Переместить карточки'),
            create: t('Create note', 'Создать запись'),
            delete: t('Delete Anki note', 'Удалить запись Anki'),
            spacing: t('Fix Markdown separator spacing', 'Исправить пробелы вокруг разделителя'),
            'id-date': t('Date the Markdown ID', 'Поставить дату рядом с ID'),
            suspend: t('Suspend all cards', 'Приостановить все карточки'),
            media: t('Update attachments', 'Обновить вложения'),
        }
        const localEffects = {
            'strike-block': t('Strike through the entire card in Markdown', 'Зачеркнуть всю карточку в Markdown'),
            'hide-block': t('Hide the card in an HTML comment', 'Скрыть карточку в HTML-комментарии'),
            'mark-block': t('Keep the source and mark it as deleted from Anki', 'Сохранить текст и отметить удаление из Anki'),
            'remove-block': t('Remove the Markdown card block', 'Удалить блок карточки из Markdown'),
            'trash-page': t('Move the entire Markdown file to trash', 'Переместить весь файл Markdown в корзину'),
            'keep-private-page': t('Keep the page and ID to protect private notes after the answer', 'Сохранить страницу и ID для защиты личных заметок после ответа'),
            'clear-command': t('Clear the deletion marker and keep the source and ID', 'Убрать метку удаления, сохранить текст и ID'),
            'clear-command-and-id': t('Clear the standalone command and ID', 'Убрать отдельную команду и её ID'),
        }
        if (changed) this.contentEl.createDiv({ cls: 'rudonium-audit-note', text: t(
            'Anki will be checked again before export.', 'Перед экспортом плагин повторно проверит Anki.') })
        if (fieldConflicts) this.contentEl.createDiv({ cls: 'rudonium-audit-note', text: t(
            'Compare differing fields and select only the values to take from Obsidian.',
            'Сравните поля и отметьте значения, которые нужно перенести из Obsidian.') })
        if (errors && !changed) this.contentEl.createDiv({ cls: 'rudonium-audit-note', text: t(
            'Resolve the issues below and review the export again.', 'Исправьте ошибки и повторите предпросмотр.') })
        if (rows.some(row => row.added)) {
            this.contentEl.createDiv({ cls: 'rudonium-audit-note', text: t(
                'Anki checks the first field across the collection. Restore the original ID in Markdown if the card already exists.',
                'Anki проверяет первое поле по всей коллекции. Если карточка уже есть, восстановите её ID в Markdown.') })
        }
        showRows(this.contentEl.createDiv({ cls: 'rudonium-export-groups' }), rows.length, (entry, index) => {
            const row = rows[index]
            const changes = [
                [row.added, t(`Add ${row.added}`, `Добавить ${row.added}`)],
                [row.updated, t(`Update ${row.updated}`, `Обновить ${row.updated}`)],
                [row.moved, t(`Move ${row.moved}`, `Переместить ${row.moved}`)],
                [row.deleted, t(`Delete ${row.deleted}`, `Удалить ${row.deleted}`)],
                [row.media ?? 0, t(`Upload ${row.media ?? 0} media`, `Загрузить вложения (${row.media ?? 0})`)],
            ] as const
            const detail = changes.filter(([count]) => count > 0).map(([, label]) => label)
            const operations = row.operations ?? []
            const requiresChoice = operations.some(op => op.cardImpact || op.requiresExplicitSelection || op.kind === 'delete')
            const needsReview = !!(row.errors?.length || row.cardIssues?.length || row.fieldConflicts?.length)
            if (needsReview) detail.push(t('Needs review', 'Требует проверки'))
            if (requiresChoice) detail.push(t('Check selection', 'Проверьте выбор'))
            // Keep destructive operations and any required confirmations visible when several files are involved.
            const group = rows.length > 1 && row.path ? entry.createEl('details', { cls: 'rudonium-report-file' }) : undefined
            if (group) {
                group.open = requiresChoice || needsReview
                const header = group.createEl('summary')
                header.createEl('strong', { text: row.path, cls: 'rudonium-report-path' })
                if (detail.length) header.createSpan({ text: detail.join(' · '), cls: 'rudonium-audit-meta' })
            }
            const item = group ? group.createDiv({ cls: 'rudonium-export-file' }) : entry
            if (group) item.createEl('button', { text: t('Open in Obsidian', 'Открыть в Obsidian'), cls: 'rudonium-report-source',
                attr: { type: 'button', 'aria-label': t('Open in Obsidian · ', 'Открыть в Obsidian · ') + row.path } }).onclick =
                () => { void this.openFile(row.path) }
            else {
                if (row.path) fileLabel(item, row.path, () => { void this.openFile(row.path) }, t)
                if (detail.length) item.createDiv({ cls: 'rudonium-audit-note', text: detail.join(' · ') })
            }
            for (const rule of row.exportRules ?? []) item.createDiv({ cls: 'rudonium-audit-note', text: describeExportRule(rule, t) })
            const choices = planned.get(row.path)
            if (choices) showRows(item, operations.length, (operationEl, operationIndex) => {
                const operation = operations[operationIndex]
                operationEl.classList.add('rudonium-export-operation')
                if (operation.kind === 'delete') operationEl.classList.add('is-deletion')
                const numbers = operation.suspendSelection !== 'all' && operation.suspendSelection?.join(', ')
                const action = numbers ? t(`Suspend card numbers ${numbers}`, `Приостановить карточки № ${numbers}`) : kinds[operation.kind]
                const deletion = operation.deletion
                const remote = deletion?.alreadyAbsent ? t('Already absent from Anki', 'Запись уже отсутствует в Anki') : action
                const title = [remote, deletion && localEffects[deletion.local], operation.id ? `Anki ID ${operation.id}` : '',
                    operation.modelName, operation.deck, operation.kind === 'field' ? operation.values[0]?.name : ''].filter(Boolean).join(' · ')
                const label = operationEl.createEl('label')
                const checkbox = label.createEl('input', { attr: { type: 'checkbox', 'aria-label': title } })
                label.createSpan({ text: ` ${title}` })
                checkbox.checked = choices.has(operation.key)
                checkbox.onchange = () => {
                    if (checkbox.checked && !choices.has(operation.key)) {
                        choices.add(operation.key)
                        operationCount++
                    } else if (!checkbox.checked && choices.delete(operation.key)) operationCount--
                    updateButton()
                }
                if (!operation.values.length && !operation.cardImpact && !operation.requiresExplicitSelection && !operation.line) return
                const breakdown = operationEl.createEl('details', { cls: 'rudonium-export-values' })
                breakdown.createEl('summary', { text: t('Review details', 'Посмотреть изменения') })
                if (operation.cardImpact) {
                    renderReviewedCardImpact(operationEl, operation.cardImpact, t)
                }
                if (operation.requiresExplicitSelection) {
                    operationEl.createEl('p', { text: t('Approve a new attachment name for these cards.',
                        'Подтвердите новое имя вложения для этих карточек.') })
                }
                for (const value of operation.values) {
                    const name = value.name === 'Tags' && operation.kind !== 'field' ? t('Tags', 'Теги') :
                        operation.kind === 'suspend' ? t('Card IDs', 'ID карточек') : value.name
                    breakdown.createEl('strong', { text: name })
                    if (value.before !== undefined) {
                        breakdown.createEl('p', { text: t('Before', 'До') })
                        breakdown.createEl('pre', { text: value.before || t('(Empty)', '(Пусто)') }).classList.add('rudonium-pre-wrap')
                    }
                    if (value.after !== undefined) {
                        breakdown.createEl('p', { text: t('After', 'После') })
                        breakdown.createEl('pre', { text: value.after || t('(Empty)', '(Пусто)') }).classList.add('rudonium-pre-wrap')
                    }
                }
                const line = operation.line
                if (line !== undefined) {
                    breakdown.createEl('button', { text: t(`Open line ${line}`, `Открыть строку ${line}`) }).onclick =
                        () => this.openFile(row.path, line)
                }
            }, t)
            showFieldStatus(item, row.keptAnkiFields, t('Changes in Anki kept', 'Сохранить правки из Anki'), t)
            if (row.optimizedImages?.length) {
                const images = item.createEl('ul', { attr: { 'aria-label': t('Planned image optimization', 'Оптимизация изображений при экспорте') } })
                for (const image of row.optimizedImages) {
                    const sizes = `${formatImageSize(image.originalBytes, t)} → ${formatImageSize(image.optimizedBytes, t)}`
                    const dimensions = `${image.originalWidth} × ${image.originalHeight} → ${image.width} × ${image.height} ${t('px', 'пкс')}`
                    const entry = images.createEl('li', { text: `${image.filename} · ${dimensions} · ${sizes}` })
                    if (image.copyPath) entry.createEl('p', { text: t(`Save copy in Obsidian · ${image.copyPath}`, `Сохранить копию в Obsidian · ${image.copyPath}`) })
                    if (image.replacePath) entry.createEl('p', { text: t(`Replace original in Obsidian · ${image.replacePath}`, `Заменить оригинал в Obsidian · ${image.replacePath}`) })
                    if (image.references) {
                        const { total, sample } = image.references
                        const extra = total > sample.length ? t(` · ${total - sample.length} more`, ` · и ещё ${total - sample.length}`) : ''
                        entry.createEl('p', { text: t(`Referenced by ${total} notes`, `Заметок со ссылкой · ${total}`) + ` · ${sample.join(' · ')}${extra}` })
                    }
                }
            }
            if (row.deckMoves?.length) {
                const moves = item.createEl('ul', { attr: { 'aria-label': t('Planned deck moves', 'Перемещения между колодами') } })
                for (const move of row.deckMoves) {
                    const reason = move.reason ? describeDeckRoute(move.reason, t) : ''
                    const count = t(`${move.count} ${move.count === 1 ? 'card' : 'cards'}`, `Карточек · ${move.count}`)
                    moves.createEl('li', { text: `${move.from} → ${move.to} · ${count}${reason ? ` · ${reason}` : ''}` })
                }
            }
            if (row.deletionIds?.length) {
                const sample = row.deletionIds.slice(0, 8).join(', ')
                const remaining = row.deletionIds.length - 8
                item.createEl('p', { text: t(`Delete Anki IDs ${sample}${remaining > 0 ? ` and ${remaining} more` : ''}`,
                    `Удалить записи Anki с ID ${sample}${remaining > 0 ? ` и ещё ${remaining}` : ''}`) })
            }
            for (const field of row.fieldConflicts ?? []) {
                const choice = oneWayFieldChoice(field)
                const details = item.createEl('details')
                details.createEl('summary', { text: `Anki ID ${field.id} · ${field.name} · ${t('Review differing values', 'Сравнить значения')}` })
                    .classList.add('rudonium-export-conflict')
                details.createEl('p', { text: field.kind === 'untracked' ? t('No confirmed previous value is available.',
                    'Подтверждённое предыдущее значение недоступно.') :
                    t('Obsidian and Anki both changed this field.', 'Это поле изменилось и в Obsidian, и в Anki.') })
                details.createEl('strong', { text: t('In Anki', 'В Anki') })
                details.createEl('pre', { text: field.actual || t('(Empty)', '(Пусто)') }).classList.add('rudonium-pre-wrap')
                details.createEl('strong', { text: t('In Obsidian', 'В Obsidian') })
                details.createEl('pre', { text: field.source || t('(Empty)', '(Пусто)') }).classList.add('rudonium-pre-wrap')
                if (field.cardImpact) renderReviewedCardImpact(details, field.cardImpact, t)
                const label = details.createEl('label')
                const checkbox = label.createEl('input', { attr: { type: 'checkbox',
                    'aria-label': t(`Use Obsidian for ${field.name} in Anki ID ${field.id}`, `Взять поле ${field.name} из Obsidian для Anki ID ${field.id}`) } })
                label.createSpan({ text: t(' Use Obsidian for this field', ' Взять значение из Obsidian') })
                checkbox.checked = selected.has(choice)
                checkbox.onchange = () => {
                    if (checkbox.checked) selected.add(choice)
                    else selected.delete(choice)
                    updateButton()
                }
            }
            this.showFileIssues(item, row.path, row.errors ?? [], row.cardIssues)
            if (row.errors?.length || row.cardIssues?.length) this.addAuditButton(item, auditDeckForFile(row))
        }, t)
        const footer = this.reviewCommands = this.footer()
        if (changed > 0 || fieldConflicts || repairOnly) {
            const label = t('Export Changes', 'Экспортировать изменения')
            exportButton = footer.createEl('button', { text: label, cls: 'mod-cta', attr: { type: 'button' } })
            updateButton()
            exportButton.onclick = () => {
                if (this.closed || exportButton?.disabled) return
                const mediaAliasSources = new Set(rows.flatMap(row => (row.operations ?? [])
                    .filter(operation => planned.get(row.path)?.has(operation.key))
                    .flatMap(operation => operation.mediaAliasSources ?? [])))
                for (const row of repairs) {
                    const keys = planned.get(row.path) ?? new Set<string>()
                    const selectedIds = new Set(row.operations?.filter(op => keys.has(op.key)).map(op => op.id))
                    for (const field of row.fieldConflicts ?? []) if (selected.has(oneWayFieldChoice(field))) selectedIds.add(field.id)
                    for (const op of row.operations ?? []) {
                        if (op.kind === 'spacing' && (repairOnly || selectedIds.has(op.id))) keys.add(op.key)
                    }
                    if (keys.size) planned.set(row.path, keys)
                }
                this.close()
                apply({ paths: planned, conflicts: selected, mediaAliasSources })
            }
        }
    }

    private showReport(report: ExportRunReport, retry: (paths: ReadonlySet<string>) => void): void {
        const { t, contentEl: body } = this
        this.titleEl.setText(t('Last Anki Export', 'Отчёт о последнем экспорте'))
        body.classList.add('rudonium-report')
        const date = new Date(report.finishedAt).toLocaleString(t('', 'ru') || undefined)
        const profile = report.ankiProfile ? t('Anki profile · ', 'Профиль Anki · ') + report.ankiProfile : ''
        body.createDiv({ cls: 'rudonium-audit-context', text: [profile, report.scope, date].filter(Boolean).join(' · ') })
        const needsReview = !!(report.pending || report.files.length || report.messages?.length || report.warnings?.length)
        const outcomes = {
            completed: needsReview ? t('Needs review', 'Требует проверки') : t('Export completed', 'Экспорт завершён'),
            stopped: t('Stopped before the next batch', 'Остановлен перед следующим пакетом'),
            failed: t('Finished with errors', 'Завершён с ошибками'),
            'blocked-profile': t('Stopped by the Anki profile check', 'Остановлен проверкой профиля Anki'),
        }
        reviewHeadline(body, report.outcome === 'failed' ? 'error' : report.outcome !== 'completed' || needsReview ? 'warning' : 'success',
            outcomes[report.outcome], exportCounts(report, t))
        if (report.recoveredCreations) body.createDiv({ cls: 'rudonium-audit-note', text: t(
            `Recovered existing Anki IDs · ${report.recoveredCreations}`, `Восстановлено существующих Anki ID · ${report.recoveredCreations}`) })
        if (report.outcome === 'blocked-profile' && report.submittedRequests) {
            body.createDiv({ cls: 'rudonium-audit-note', text: t(
                `${report.submittedRequests} Anki write requests sent · ${report.answeredRequests ?? 0} received a response`,
                `Запросов на запись в Anki · ${report.submittedRequests}. Ответов · ${report.answeredRequests ?? 0}.`) })
        }
        if (report.cardImpact?.length) {
            const details = body.createEl('details', { cls: 'rudonium-audit-more' })
            details.createEl('summary', { text: t('Verified study card changes', 'Проверенные изменения учебных карточек') })
            showRows(details, report.cardImpact.length, (item, index) => { item.setText(report.cardImpact![index]) }, t)
        }
        if (report.warnings?.length) {
            const warnings = body.createEl('details', { cls: 'rudonium-audit-more' })
            warnings.createEl('summary', { text: t(`Warnings · ${report.warnings.length}`, `Предупреждения · ${report.warnings.length}`) })
            const list = warnings.createEl('ul')
            for (const warning of report.warnings) list.createEl('li', { text: warning }).classList.add('rudonium-text-warning')
        }
        showErrors(body, report.messages ?? [], t)
        if (!report.files.length) {
            if (report.messages?.length) this.addAuditButton(body)
            return
        }
        if (!report.ankiProfile) {
            body.createDiv({ cls: 'rudonium-audit-note', text: t('Start a new scan after setting the expected Anki profile to retry this operation.',
                'Настройте ожидаемый профиль Anki и запустите новую проверку.') })
        }

        const canRetry = (file: ExportReportFile) => Boolean(report.ankiProfile) && file.retryable
        const hasIssues = (file: ExportReportFile) => !!(file.errors.length || file.cardIssues?.length)
        const submitPaths = (paths: ReadonlySet<string>) => {
            if (this.closed || !paths.size) return
            this.close()
            retry(new Set(paths))
        }
        // Only pending files occur in this list. Filtering must not turn a bulk retry into a single-file command.
        if (report.files.length === 1) {
            const file = report.files[0]
            const row = body.createDiv({ cls: 'rudonium-report-single' })
            this.reportFile(row, file, true)
            const footer = this.reviewCommands = this.footer()
            if (hasIssues(file)) this.addAuditButton(footer, auditDeckForFile(file))
            if (canRetry(file)) footer.createEl('button', { text: t('Retry export', 'Повторить экспорт'), cls: 'mod-cta',
                attr: { type: 'button', title: file.path, 'aria-label': t('Retry export for ', 'Повторить экспорт файла ') + file.path },
            }).onclick = () => submitPaths(new Set([file.path]))
            return
        }

        const findLabel = t('Find a file, error or ID', 'Найти файл, ошибку или ID')
        const search = body.createEl('input', { cls: 'rudonium-report-search', attr: { type: 'search', 'aria-label': findLabel, placeholder: findLabel } })
        const toolbar = body.createDiv({ cls: 'rudonium-report-tools' })
        const status = toolbar.createSpan({ cls: 'rudonium-audit-meta', attr: { role: 'status' } })
        const allowSelection = report.files.some(canRetry)
        const tools = allowSelection ? toolbar.createDiv({ cls: 'rudonium-audit-actions' }) : undefined
        const select = tools?.createEl('button', { text: t('Select Matching Files', 'Выбрать найденные'), attr: { type: 'button' } })
        const clear = tools?.createEl('button', { text: t('Clear Selection', 'Снять выделение'), attr: { type: 'button' } })
        const submit = tools?.createEl('button', { text: t('Retry Selected Files', 'Повторить выбранные'), cls: 'mod-cta', attr: { type: 'button' } })
        const list = body.createDiv({ cls: 'rudonium-report-files' })
        const selected = new Set<string>()
        const searchable = report.files.map(file => ({
            file,
            text: [file.path, ...file.errors.flatMap(error => [error, localizeExportError(error, t)]),
                ...(file.cardIssues?.flatMap(issue => [issue.message, issue.id, reportIssueTitle(issue, t), exportCardIssueText(issue, t)]) ?? [])]
                .join('\n').toLowerCase(),
        }))
        let matches = report.files
        const update = () => {
            status.setText(t(`${matches.length} of ${report.files.length} files shown`, `Показано ${matches.length} из ${report.files.length}`) +
                (allowSelection ? t(` · ${selected.size} selected`, ` · Выбрано ${selected.size}`) : ''))
            if (submit && clear) submit.disabled = clear.disabled = selected.size === 0
            if (select) select.disabled = !matches.some(file => canRetry(file) && !selected.has(file.path))
        }
        const render = () => {
            list.empty()
            const query = search.value?.trim().toLowerCase()
            matches = query ? searchable.filter(entry => entry.text.includes(query)).map(entry => entry.file) : report.files
            if (!matches.length) list.createEl('p', { text: t('No files match this search.', 'По этому запросу файлы не найдены.') })
            showRows(list, matches.length, (row, index) => {
                const file = matches[index]
                if (canRetry(file)) {
                    const input = row.createEl('input', { attr: { type: 'checkbox', 'aria-label': t(`Retry ${file.path}`, `Повторить для ${file.path}`) } })
                    input.checked = selected.has(file.path)
                    input.onchange = () => {
                        if (input.checked) selected.add(file.path)
                        else selected.delete(file.path)
                        update()
                    }
                }
                const fileBody = this.reportFile(row, file, false, matches.length === 1)
                if (hasIssues(file)) this.addAuditButton(fileBody, auditDeckForFile(file))
            }, t)
            update()
        }
        search.oninput = render
        if (select) select.onclick = () => {
            for (const file of matches) if (canRetry(file)) selected.add(file.path)
            render()
        }
        if (clear) clear.onclick = () => { selected.clear(); render() }
        if (submit) submit.onclick = () => submitPaths(selected)
        render()
    }

    private reportFile(row: HTMLElement, file: ExportReportFile, single: boolean, expand = false): HTMLElement {
        const { t } = this
        const split = file.path.lastIndexOf('/') + 1
        const details = single ? undefined : row.createEl('details', { cls: 'rudonium-report-file' })
        if (details) details.open = expand
        const head = details ? details.createEl('summary') : row.createDiv({ cls: 'rudonium-report-heading' })
        const caption = head.createSpan({ cls: 'rudonium-report-path' })
        const open = t('Open in Obsidian', 'Открыть в Obsidian')
        const fileName = file.path.slice(split)
        const source = (parent: HTMLElement, text: string) => {
            parent.createEl('button', { text, cls: 'rudonium-report-source', attr: { type: 'button', title: file.path,
                'aria-label': open + ' · ' + file.path } }).onclick = () => { void this.openFile(file.path) }
        }
        if (single) source(caption, fileName)
        else caption.createEl('strong', { text: fileName })
        if (split) caption.createSpan({ cls: 'rudonium-audit-meta', text: file.path.slice(0, split) })
        const body = (details ?? row).createDiv({ cls: 'rudonium-report-body' })
        if (!single) {
            head.createSpan({ cls: 'rudonium-audit-verdict', text: file.cardIssues?.length
                ? t('Needs review', 'Нужна проверка') : t('Unconfirmed', 'Не подтверждён') })
            source(body, open)
        }
        this.showFileIssues(body, file.path, file.errors, file.cardIssues)
        return body
    }

    private showRecovery(rows: readonly ExportRecoveryRow[], recheck: (paths: ReadonlySet<string>, profile: string) => void,
        actions?: ExportRecoveryActions): void {
        const { t } = this
        this.titleEl.setText(t('Recover Pending Anki Exports', 'Восстановление незавершённых экспортов'))
        this.contentEl.classList.add('rudonium-export-review')
        const sharedProfile = rows[0]?.ankiProfile && rows.every(row => row.ankiProfile === rows[0].ankiProfile) ? rows[0].ankiProfile : undefined
        if (sharedProfile) this.contentEl.createDiv({ cls: 'rudonium-audit-context', text: t('Anki profile · ', 'Профиль Anki · ') + sharedProfile })
        const available = rows.filter(row => row.currentPath && row.ankiProfile).length
        reviewHeadline(this.contentEl, rows.length || actions?.cleanupError ? 'warning' : 'success',
            rows.length ? t(`Unfinished operations: ${rows.length}`, `Незавершённых операций · ${rows.length}`) :
                t('No unfinished card creation was found.', 'Незавершённых созданий карточек нет.'),
            rows.length ? t(`Available to recheck: ${available}`, `Можно перепроверить · ${available}`) : '')
        if (rows.length) this.contentEl.createDiv({ cls: 'rudonium-audit-note', text: t(
            'Compare the candidate notes with the Markdown before recovering their IDs.',
            'Перед восстановлением ID сравните найденные записи с исходным текстом Markdown.') })
        let cleaning = false
        const recheckButtons: HTMLButtonElement[] = []
        showRows(this.contentEl.createDiv({ cls: 'rudonium-export-groups' }), rows.length, (item, index) => {
            const row = rows[index]
            const profile = row.ankiProfile
            const path = row.currentPath
            if (path) {
                fileLabel(item, path, () => { void this.openFile(path) }, t)
                if (path !== row.path) item.createDiv({ cls: 'rudonium-audit-note', text: t(`Previous location · ${row.path}`, `Предыдущий путь · ${row.path}`) })
                if (profile) {
                    const actions = item.createDiv({ cls: 'rudonium-audit-actions rudonium-recheck' })
                    actions.createSpan({ cls: 'rudonium-audit-meta', text: t('Files to recheck: 1. Verified links will be recovered.',
                        'Проверка восстановит подтверждённые связи этого файла.') })
                    const button = actions.createEl('button', { text: t('Recheck and Recover', 'Перепроверить'), attr: { type: 'button' } })
                    button.disabled = cleaning
                    recheckButtons.push(button)
                    button.onclick = () => {
                        if (this.closed || cleaning) return
                        this.close()
                        recheck(new Set([path]), profile)
                    }
                }
            } else {
                item.createEl('strong', { text: row.path }).classList.add('rudonium-wrap-anywhere')
                item.createEl('p', { text: t('The current source could not be confirmed.', 'Не удалось подтвердить исходный файл.') })
            }
            if (!sharedProfile) item.createDiv({ cls: 'rudonium-audit-note', text: row.ankiProfile ? t(`Anki profile: ${row.ankiProfile}`, `Профиль Anki · ${row.ankiProfile}`) :
                t('Anki profile could not be confirmed for this older operation.', 'Профиль Anki для этой операции не подтверждён.') })
            const ids = row.slots.filter((slot): slot is number => typeof slot === 'number' && Number.isSafeInteger(slot) && slot > 0)
            if (ids.length) this.showRecoveryIds(item, ids, profile, t('Confirmed Anki IDs', 'Подтверждённые Anki ID'))
            const cards = row.cardPreviews ?? []
            const candidateLabel = t('Candidate Anki IDs', 'Возможные Anki ID')
            if (cards.length) {
                showRows(item, cards.length, (entry, position) => {
                    const card = cards[position]
                    const line = card.line && Number.isSafeInteger(card.line) && card.line > 0 ? card.line : undefined
                    if (card.prompt || line) {
                        const label = entry.createEl('strong', {
                            text: [line ? t(`Line ${line}`, `Строка ${line}`) : '', card.prompt].filter(Boolean).join(' · '),
                        })
                        label.classList.add('rudonium-wrap-anywhere')
                    }
                    entry.createEl('p', { text: card.state })
                    if (path && line) entry.createEl('button', { text: t(`Open line ${line} in Obsidian`, `Открыть строку ${line} в Obsidian`) }).onclick = () => {
                        void this.openFile(path, line)
                    }
                    if (card.candidates?.length) this.showRecoveryIds(entry, card.candidates, profile, candidateLabel)
                }, t)
            }
            const shownCandidates = new Set(cards.flatMap(card => card.candidates ?? []))
            const otherCandidates = row.candidateIds?.filter(id => !shownCandidates.has(id))
            if (otherCandidates?.length) this.showRecoveryIds(item, otherCandidates, profile, candidateLabel)
            const unknown = row.slots.filter(slot => slot === 'unknown').length
            if (unknown && !cards.length) item.createEl('p', { text: t(
                `${unknown} creation responses could not be verified. Review Anki before adding another record.`,
                `Неподтверждённых ответов о создании · ${unknown}. Проверьте Anki, прежде чем добавлять ещё одну запись.`) })
            showErrors(item, row.error ? [row.error] : [], t)
        }, t)
        const cleanup = actions?.cleanup
        if (actions?.cleanupError) showErrors(this.contentEl, [actions.cleanupError], t)
        if (!cleanup) return
        const scope = actions?.cleanupCount !== undefined ? t(`Profile: ${actions.cleanupProfile}. Recovery tags to check: ${actions.cleanupCount}.`,
            `Профиль: ${actions.cleanupProfile}. Тегов восстановления для проверки: ${actions.cleanupCount}.`) : ''
        const cleanupPanel = this.contentEl.createDiv({ cls: 'rudonium-export-cleanup' })
        const status = cleanupPanel.createDiv({
            text: [scope, t('Clean tags after the Anki IDs are saved in Obsidian.', 'Удалите служебные теги после сохранения Anki ID в Obsidian.')].filter(Boolean).join(' '),
            attr: { role: 'status' },
        })
        if (actions?.cleanupCount === 0) return
        const button = cleanupPanel.createEl('button', { text: t('Clean Recovery Tags', 'Очистить теги восстановления'), attr: { type: 'button' } })
        button.onclick = async () => {
            if (this.closed || cleaning || button.disabled) return
            cleaning = button.disabled = true
            for (const recheck of recheckButtons) recheck.disabled = true
            this.exit?.setText(t('Hide', 'Скрыть'))
            status.setText(t('Checking saved Anki IDs and cleaning tags. You can hide this window.',
                'Проверяем сохранённые Anki ID и очищаем теги. Можно скрыть окно, очистка продолжится.'))
            status.classList.remove('rudonium-text-error')
            try {
                const count = await cleanup()
                const message = count === 0 ? t('No recovery tags are ready to clean.', 'Тегов, готовых к очистке, нет.') :
                    t(`Finished cleanup for ${count} recovery ${count === 1 ? 'tag' : 'tags'}.`, `Очищено тегов восстановления · ${count}.`)
                if (this.closed) showStatusNotice(message, t, count ? 'success' : 'info')
                else status.setText(message)
            } catch (error) {
                button.disabled = false
                const message = localizeExportError(error instanceof Error ? error.message : String(error), t)
                if (this.closed) showStatusNotice(message, t, 'error')
                else {
                    status.setText(message)
                    status.classList.add('rudonium-text-error')
                }
            } finally {
                cleaning = false
                for (const recheck of recheckButtons) recheck.disabled = false
                this.exit?.setText(t('Close', 'Закрыть'))
            }
        }
    }

    private showRecoveryIds(parent: HTMLElement, candidates: readonly number[], profile: string | undefined, label: string): void {
        const { t } = this
        const ids = Array.from(new Set(candidates.filter(id => Number.isSafeInteger(id) && id > 0)))
        if (!ids.length) return
        const heading = parent.createEl('details')
        heading.createEl('summary', { text: `${label} · ${ids.length}` })
        let shown = false
        const showIds = () => {
            if (!heading.open || shown) return
            shown = true
            showRows(heading, ids.length, (line, position) => {
                const id = ids[position]
                if (!profile) {
                    line.createSpan({ text: String(id) })
                    return
                }
                const button = line.createEl('button', { text: t(`Open ${id} in Anki`, `Открыть ${id} в Anki`) })
                button.onclick = async () => {
                    button.disabled = true
                    try {
                        await openAuditAnkiNote(id, { active: profile }, t)
                    } catch (error) {
                        showStatusNotice(localizeExportError(error instanceof Error ? error.message : String(error), t), t, 'error')
                    } finally {
                        button.disabled = false
                    }
                }
            }, t)
        }
        heading.ontoggle = showIds
        heading.open = ids.length === 1
        showIds()
    }
}

function openReview(app: App, review: Review, t: UiText, openAudit?: (deck?: string) => void, sourceSyntax?: DuplicateMarkerSyntax): void {
    activeReview.get(app)?.close()
    const modal = new ExportReviewModal(app, review, t, openAudit, sourceSyntax)
    activeReview.set(app, modal)
    modal.open()
}

export function openExportPreview(app: App, rows: readonly ExportPreviewRow[],
    apply: (selected: ExportPreviewSelection) => void, scopeLabel?: string, t: UiText = englishUi,
    openAudit?: (deck?: string) => void, sourceSyntax?: DuplicateMarkerSyntax, ankiProfile?: string): void {
    openReview(app, { rows, apply, scopeLabel, ankiProfile }, t, openAudit, sourceSyntax)
}

export function openExportRunReport(app: App, report: ExportRunReport, retry: (paths: ReadonlySet<string>) => void,
    t: UiText = englishUi, openAudit?: (deck?: string) => void, sourceSyntax?: DuplicateMarkerSyntax): void {
    openReview(app, { report, retry }, t, openAudit, sourceSyntax)
}

export function openExportRecovery(app: App, rows: readonly ExportRecoveryRow[],
    recheck: (paths: ReadonlySet<string>, profile: string) => void, actions?: ExportRecoveryActions, t: UiText = englishUi): void {
    openReview(app, { recovery: rows, recheck, actions }, t)
}

function exportCounts({ total, confirmed, pending }: Pick<ExportProgress, 'total' | 'confirmed' | 'pending'>, t: UiText): string {
    return t(`${total} files selected · ${confirmed} confirmed · ${pending} pending`,
        `Файлов ${total} · Подтверждено ${confirmed} · Осталось ${pending}`)
}

const exportFilePlural = new Intl.PluralRules('ru')

class ExportProgressModal extends Modal {
    private progress: ExportProgress
    private readonly requestStop: () => void
    private stage?: HTMLElement
    private counts?: HTMLElement
    private pending?: HTMLElement
    private percentage?: HTMLElement
    private bar?: HTMLProgressElement
    private stop?: HTMLButtonElement
    private stopping = false

    constructor(app: App, progress: ExportProgress, requestStop: () => void, private readonly t: UiText) {
        super(app)
        this.progress = progress
        this.requestStop = requestStop
    }

    onOpen(): void {
        const { t } = this
        installModalLayout(this, t)
        this.modalEl.classList.add('rudonium-export-progress')
        this.titleEl.setText(t('Export cards', 'Экспорт карточек'))
        const summary = this.contentEl.createDiv({ cls: 'rudonium-progress-summary' })
        this.stage = summary.createEl('strong', { cls: 'rudonium-progress-stage', attr: { role: 'status' } })
        this.percentage = summary.createSpan({ attr: { 'aria-hidden': 'true' } })
        this.bar = this.contentEl.createEl('progress', { cls: 'rudonium-progress-track', attr: { 'aria-label': t('Confirmed files', 'Подтверждённые файлы') } })
        const counters = this.contentEl.createDiv({ cls: 'rudonium-progress-summary rudonium-progress-counts' })
        this.counts = counters.createSpan()
        this.pending = counters.createSpan()
        this.contentEl.createEl('p', { cls: 'rudonium-progress-hint', text: t('You can hide this window. Export will continue.', 'Можно скрыть окно. Экспорт продолжится.') })
        const footer = this.contentEl.createDiv({ cls: 'modal-button-container' })
        footer.classList.add('rudonium-wrap-controls')
        this.stop = footer.createEl('button', { text: t('Stop After Current Batch', 'Остановить после текущего пакета'),
            cls: 'rudonium-export-stop', attr: { type: 'button' } })
        this.stop.onclick = () => {
            if (this.stopping) return
            this.stopping = true
            this.update(this.progress)
            this.requestStop()
        }
        footer.classList.add('rudonium-dialog-footer')
        footer.createEl('button', { text: t('Hide', 'Скрыть'), attr: { type: 'button', 'data-rudonium-close-action': 'true' } }).onclick = () => this.close()
        this.update(this.progress)
    }

    onClose(): void {
        this.stage = this.counts = this.pending = this.percentage = this.bar = this.stop = undefined
        this.contentEl.empty()
    }

    update(progress: ExportProgress): void {
        this.progress = progress
        const { confirmed, total, pending, stage } = progress
        const caption = total > 0
            ? this.t(`Confirmed ${confirmed} of ${total} ${total === 1 ? 'file' : 'files'}`,
                `Подтверждено ${confirmed} из ${total} ${exportFilePlural.select(total) === 'one' ? 'файла' : 'файлов'}`)
            : this.t('Preparing the file list…', 'Подготавливаем список файлов…')
        this.counts?.setText(caption)
        this.percentage?.setText(total > 0 ? Math.round(100 * confirmed / total) + ' %' : '')
        const current = this.stopping ? this.t('Stopping after the current batch is verified.',
            'Экспорт остановится после проверки текущего пакета.') : stage
        this.stage?.setText(current)
        this.pending?.setText(total > 0 ? this.t(`${pending} pending`, `Осталось ${pending}`) : '')
        if (this.bar) {
            this.bar.setAttribute('aria-valuetext', caption)
            if (total > 0) {
                this.bar.max = total
                this.bar.value = confirmed
            } else this.bar.removeAttribute('value')
        }
        if (this.stop) this.stop.disabled = this.stopping
    }
}

export function openExportProgress(app: App, initial: ExportProgress, requestStop: () => void, t: UiText = englishUi): {
    update: (progress: ExportProgress) => void; close: () => void
} {
    const modal = new ExportProgressModal(app, initial, requestStop, t)
    modal.open()
    return { update: progress => modal.update(progress), close: () => modal.close() }
}
