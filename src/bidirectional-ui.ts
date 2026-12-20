/*!
 * SPDX-License-Identifier: GPL-3.0-only
 * Rudonium Anki Toolkit, modified 2026-11-19. See NOTICE.md for component attribution and licenses.
 */
/**
 * Показывает различия по полям и выбранное направление. Подтверждённые пользователем решения
 * передаются исполнителю синхронизации вместе с контекстом предпросмотра.
 */
import { addStatusIcon, showStatusNotice, type StatusKind } from './status-notice'
import { checkedCount, issueKinds, notesToReview, notesToSync } from './sync-outcome'
import { Modal } from 'obsidian'
import { audioAction, previewAudio, removedAudio } from './audio-ui'
import { stopVaultAudio } from './audio-editor'
import { confirmDialog } from './dialog-confirmation'
import type { App } from 'obsidian'
import { openAuditAnkiNote, openAuditSource, renderFieldComparison } from './sync-difference-ui'
import type { DuplicateMarkerSyntax } from './duplicate-markers'
import type { VaultIdLocation } from './vault-id-index'
import { englishUi, uiDiagnostic } from './interface-language'
import type { UiText } from './interface-language'
import { installModalLayout } from './modal-layout'

export type BidirectionalSide = 'obsidian' | 'anki'
export type BidirectionalChoice = BidirectionalSide | 'skip'

export interface BidirectionalPreviewChange {
    key: string
    field: string
    obsidian: string
    anki: string
    decision: BidirectionalSide | 'merge' | 'conflict'
    merged?: string
    reviewReason?: string
    audioConflict?: {localPath:string;remoteName:string}
    audioRemoteNames?: ReadonlyMap<string, string>
    collision?: boolean
    skipByDefault?: boolean
    recommendedSide?: BidirectionalSide
    canChooseDirection?: boolean
    canSkip?: boolean
    allowedSide?: BidirectionalSide
    markdown?: () => { before: string; after: string }
}

interface PreviewImpact {
    anki: boolean
    obsidian: boolean
    deletion: boolean
    text: boolean
    pause: boolean
    generated?: readonly BidirectionalPreviewChange[]
}

export interface BidirectionalPreviewRow {
    caption?: string
    impact?: (choices: ReadonlyMap<string, BidirectionalChoice>) => PreviewImpact
    deck?: string
    id: number
    path: string
    line?: number
    endLine?: number
    markerLine?: number
    changes: readonly BidirectionalPreviewChange[]
    issues?: readonly string[]
    issueHint?: string
    duplicates?: readonly VaultIdLocation[]
    issueKind?: import("./sync-outcome").SyncIssueKind
    recoverable?: boolean
    foldIssue?: boolean
}

export interface BidirectionalPreview {
    syntax?: DuplicateMarkerSyntax
    profile: string
    scopeLabel: string
    scanned: number
    showResult?: (message: string, kind: StatusKind, audit?: () => void) => void
    resultNeedsReview?: () => boolean
    auditSkippedResult?: () => (() => void) | undefined
    previewNewCard?: () => Promise<void>
    mountPreference?: (container: HTMLElement) => () => void
    rows: readonly BidirectionalPreviewRow[]
    issues?: readonly string[]
    foldRecoverable?: boolean
    canApply: boolean
}

type ApplyPreview = (choices: ReadonlyMap<string, BidirectionalChoice>, onPartial?: () => void) => Promise<string | void>
const previews = new WeakMap<App, BidirectionalPreviewModal>()
const pageSize = 24

function showIssues(parent: HTMLElement, issues: readonly string[], t: UiText): void {
    if (!issues.length) return
    const list = parent.createEl('ul', { cls: 'rudonium-preview-issues' })
    for (const issue of issues) {
        const row = list.createEl('li', { text: uiDiagnostic(issue, t) })
        row.classList.add('rudonium-bidirectional-row')
    }
}

function rowLocation(row: BidirectionalPreviewRow, t: UiText): string {
    // Without a parsed block the start is an estimate, sometimes zero. Only the marker is verified.
    const line = row.endLine === undefined ? row.markerLine : row.line
    return line && line > 0 ? row.path + t(` · line ${line}`, ` · строка ${line}`) : row.path
}

type Destination = 'anki' | 'obsidian' | 'both' | 'deletion'
type PreviewItem = {
    row: BidirectionalPreviewRow
    destination?: Destination
    fields: string
    review: boolean
    problem?: string
    generated?: readonly BidirectionalPreviewChange[]
}

function isSourceChange(change: BidirectionalPreviewChange): boolean {
    return /^\d+:source:/u.test(change.key)
}

function describeRow(row: BidirectionalPreviewRow, choices: ReadonlyMap<string, BidirectionalChoice>, t: UiText,
    writable: boolean): PreviewItem {
    const decision = (field: BidirectionalPreviewChange) => choices.get(field.key) ?? field.decision
    const pause = (field: BidirectionalPreviewChange) => field.key === row.id + ':suspension'
    const unresolved = row.changes.filter(field => decision(field) === 'conflict')
    const waiting = unresolved.some(field => !pause(field))
    const review = !!(row.issues?.length || row.duplicates?.length || unresolved.length)
    const active = row.changes.filter(field => decision(field) !== 'skip' && decision(field) !== 'conflict' && (!waiting || pause(field)))
    if (!writable || !active.length) return { row, review: !writable || review, fields: unresolved.map(c => c.field).join(', '),
        generated: writable && row.impact ? [] : undefined }
    try {
        const impact = row.impact?.(choices)
        let included = impact ? active.filter(field => pause(field) ? impact.pause : impact.text || impact.deletion) : active
        if (impact?.generated) included = [...included.filter(change => !isSourceChange(change)), ...impact.generated]
        const anki = impact?.anki ?? included.some(c => decision(c) === 'obsidian' || decision(c) === 'merge')
        const obsidian = impact?.obsidian ?? included.some(c => decision(c) === 'anki' || decision(c) === 'merge')
        const deletion = impact?.deletion ?? included.some(c => c.key === row.id + ':delete' || c.key === row.id + ':deletion')
        const destination = deletion ? 'deletion' : anki && obsidian ? 'both' : anki ? 'anki' : obsidian ? 'obsidian' : undefined
        return { row, destination, fields: [...new Set(included.map(c => c.field))].join(', '), review,
            generated: impact?.generated }
    } catch (error) {
        return { row, review: true, fields: '', problem: uiDiagnostic(error, t), generated: [] }
    }
}

function destinationLabel(destination: Destination, t: UiText): string {
    if (destination === 'deletion') return t('Deletion', 'Удаление')
    if (destination === 'both') return t('Both ways', 'В обе стороны')
    return destination === 'anki' ? t('To Anki', 'В Anki') : t('To Obsidian', 'В Obsidian')
}

class BidirectionalPreviewModal extends Modal {
    private readonly preview: BidirectionalPreview
    private readonly apply?: ApplyPreview
    private readonly choices = new Map<string, BidirectionalChoice>()
    private readonly controls: HTMLButtonElement[] = []
    private readonly directionButtons = new Set<HTMLButtonElement>()
    private removePreference?: () => void
    private closed = false
    private exit?: HTMLButtonElement
    private readonly audioAbort = new AbortController()
    private applied = false
    private busy = false

    constructor(app: App, preview: BidirectionalPreview, private readonly t: UiText, apply?: ApplyPreview) {
        super(app)
        this.preview = preview
        this.apply = apply
    }

    isApplying(): boolean { return this.busy }

    onOpen(): void {
        const { preview, apply, t } = this
        this.titleEl.setText(t('Preview Bidirectional Sync', 'Предпросмотр двусторонней синхронизации'))
        this.modalEl.classList.add('rudonium-modal-50rem', 'rudonium-audit-window', 'rudonium-preview-window')
        installModalLayout(this, t)
        const counts = { obsidian: 0, anki: 0, merge: 0, conflict: 0 }
        const conflictGroups: string[][] = []
        const editable = new Map<string, BidirectionalPreviewChange>()
        for (const row of preview.rows) {
            const fieldConflicts: string[] = []
            for (const change of row.changes) {
                counts[change.decision]++
                if (change.decision === 'conflict' || change.canChooseDirection || change.canSkip) editable.set(change.key, change)
                if (change.decision !== 'conflict') continue
                if (change.skipByDefault) this.choices.set(change.key, 'skip')
                else if (change.recommendedSide && (!change.allowedSide || change.allowedSide === change.recommendedSide)) {
                    this.choices.set(change.key, change.recommendedSide)
                }
                // Pauses are independently applicable. All conflicting text fields of a note are committed together.
                if (change.key === row.id + ':suspension') conflictGroups.push([change.key])
                else fieldConflicts.push(change.key)
            }
            if (fieldConflicts.length) conflictGroups.push(fieldConflicts)
        }
        const rows = preview.rows.filter(row => !preview.foldRecoverable || !(row.foldIssue ?? row.recoverable))
        const items = rows.map(row => describeRow(row, this.choices, t, !!apply))
        const fields = counts.obsidian + counts.anki + counts.merge + counts.conflict
        this.contentEl.createDiv({ cls: 'rudonium-audit-context',
            text: t('Anki profile · ', 'Профиль Anki · ') + preview.profile + ' · ' + preview.scopeLabel })
        const header = this.contentEl.createDiv({ cls: 'rudonium-audit-summary', attr: { role: 'status', 'aria-live': 'polite' } })
        const icon = header.createSpan({ cls: 'rudonium-preview-symbol' })
        const overview = header.createDiv({ cls: 'rudonium-audit-overview' })
        const headline = overview.createDiv({ cls: 'rudonium-audit-headline' })
        const verdict = headline.createEl('strong')
        headline.createSpan({ text: checkedCount(preview.scanned, 'note', t), cls: 'rudonium-audit-meta' })
        const summary = overview.createDiv({ cls: 'rudonium-preview-counts' })
        if (apply && preview.canApply && !fields) {
            overview.createDiv({ cls: 'rudonium-audit-note', text: t('Apply Sync saves checked values for the next comparison.',
                '«Применить» сохранит проверенные значения для следующей сверки.') })
        }
        showIssues(this.contentEl, preview.issues ?? [], t)
        let submit: HTMLButtonElement | undefined
        const update = (changed?: PreviewItem) => {
            if (changed) {
                Object.assign(changed, { destination: undefined, problem: undefined }, describeRow(changed.row, this.choices, t, !!apply))
                rearrange(changed)
                this.updateLabel(changed)
            }
            const totals = { ...counts, skip: 0 }
            for (const [key, side] of this.choices) {
                const change = editable.get(key)
                if (!change) continue
                totals[change.decision]--
                totals[side]++
            }
            const destinations = new Map<number, Destination>()
            const review = new Set<number>()
            let problem: string | undefined
            for (const item of items) {
                if (item.review) review.add(item.row.id)
                problem ??= item.problem
                if (!item.destination) continue
                const prior = destinations.get(item.row.id)
                destinations.set(item.row.id, prior === 'deletion' || item.destination === 'deletion' ? 'deletion' :
                    prior && prior !== item.destination ? 'both' : item.destination)
            }
            const bySide = { anki: 0, obsidian: 0, both: 0, deletion: 0 }
            for (const side of destinations.values()) bySide[side]++
            const attention = review.size || preview.issues?.length
            const ready = preview.canApply || conflictGroups.some(group => group.every(key => this.choices.has(key)))
            const planned = ready && apply && !problem ? destinations.size : 0
            icon.empty()
            addStatusIcon(icon, attention || !apply || bySide.deletion || skipped.length ? 'warning' : fields || preview.canApply ? 'info' : 'success')
            verdict.setText(problem ? t('Check the sync plan', 'Проверьте план синхронизации') :
                planned ? notesToSync(planned, t) :
                review.size ? notesToReview(review.size, t) :
                preview.issues?.length ? t('Check the warnings', 'Есть замечания') :
                !apply ? t('Read-only preview', 'Только просмотр') :
                totals.skip || skipped.length ? t('No changes selected', 'Нет выбранных изменений') :
                preview.canApply ? t('Ready to save checked values', 'Можно сохранить результат сверки') :
                t('No changes to apply', 'Нет изменений для переноса'))
            const directions: Destination[] = ['anki', 'obsidian', 'both', 'deletion']
            summary.setText([
                ...directions.map(side => planned && bySide[side] && destinationLabel(side, t) + ': ' + bySide[side]),
                planned && review.size && t(`To review: ${review.size}`, `Проверить: ${review.size}`),
                totals.conflict && t(`Unresolved conflicts: ${totals.conflict}`, `Нерешённых конфликтов: ${totals.conflict}`),
                totals.skip && t(`Skipped: ${totals.skip}`, `Пропущено полей: ${totals.skip}`),
            ].filter(Boolean).join(' · '))
            if (submit) submit.disabled = this.applied || this.busy || !ready || !!problem
            if (problem) {
                status.setText(problem)
                return
            }
            if (!apply) {
                status.setText(t('Read-only preview. Resolve the issue and reopen the preview.',
                    'Изменения недоступны. После исправления откройте предпросмотр снова.'))
            } else if (counts.conflict) {
                const selected = counts.conflict - totals.conflict
                status.setText(t(`Reviewed conflicts: ${selected} of ${counts.conflict}.`, `Рассмотрено конфликтов: ${selected} из ${counts.conflict}.`) + (ready ? '' : t(
                    ' Choose a direction or Skip for each conflicting field in at least one note to enable Apply Sync.',
                    ' Выберите направление или «Пропустить» для каждого спорного поля хотя бы одной записи.')))
            } else if (!ready && attention) {
                status.setText(t('No safe changes to apply. Reopen the preview after fixing the issue.',
                    'После исправления откройте предпросмотр снова.'))
            } else status.setText('')
        }
        const skipped = preview.foldRecoverable ? preview.rows.filter(row => row.foldIssue ?? row.recoverable) : []
        const rearrange = this.showGroups(this.contentEl, items, update)
        if (skipped.length) {
            const details = this.contentEl.createEl('details', { cls: 'rudonium-audit-more' })
            details.createEl('summary', { text: t(`Cards skipped: ${skipped.length}. Obsidian and Anki may be out of sync.`,
                `Пропущено карточек: ${skipped.length}. Возможна рассинхронизация Obsidian и Anki.`) })
            details.ontoggle = () => {
                if (!details.open) return
                details.ontoggle = null
                this.showGroups(details, skipped.map(row => ({ row, fields: '', review: true })), update, true)
            }
        }
        const status = this.contentEl.createEl('p', { cls: 'rudonium-preview-status', attr: { role: 'status', 'aria-live': 'polite' } })
        if (preview.mountPreference) {
            const settings = this.contentEl.createEl('details', { cls: 'rudonium-audit-more' })
            settings.createEl('summary', { text: t('Preview settings', 'Параметры предпросмотра') })
            this.removePreference = preview.mountPreference(settings)
        }
        const actions = this.contentEl.createDiv({ cls: ['modal-button-container', 'rudonium-dialog-footer'] })
        if (preview.previewNewCard) {
            const open = preview.previewNewCard
            const button = actions.createEl('button', { text: t('Preview new card at cursor', 'Новая карточка под курсором…'),
                cls: 'rudonium-preview-new', attr: { type: 'button' } })
            this.controls.push(button)
            button.onclick = () => void this.navigate(button, open)
        }
        // A conflict can unlock Apply later. A blocked or read-only preview has no such action.
        if (apply && (preview.canApply || conflictGroups.length)) {
            submit = actions.createEl('button', { text: t('Apply Sync', 'Применить'), cls: 'mod-cta', attr: { type: 'button' } })
        }
        this.exit = actions.createEl('button', { text: submit ? t('Cancel', 'Отмена') : t('Close', 'Закрыть'),
            attr: { type: 'button', 'data-rudonium-close-action': 'true' } })
        this.exit.onclick = () => this.close()
        update()
        if (submit && apply) submit.onclick = () => {
            if (submit.disabled) return
            // Replace the plan with the live result so a failed write cannot leave a stale verdict above it.
            status.empty()
            void this.applyOnce(apply, header, submit)
        }
    }

    onClose(): void {
        this.audioAbort.abort()
        stopVaultAudio(this.contentEl)
        this.removePreference?.()
        this.closed = true
        if (!this.busy && previews.get(this.app) === this) previews.delete(this.app)
        this.contentEl.empty()
    }

    private readonly visible = new Map<PreviewItem, { details: HTMLDetailsElement; fields?: HTMLElement; side?: HTMLElement }>()

    private updateLabel(item: PreviewItem): void {
        const visible = this.visible.get(item)
        if (!visible?.side || !visible.fields) return
        const { side, fields } = visible
        const media = item.row.changes.map(c => audioAction(c, this.choices.get(c.key), this.t)).find(Boolean)
        fields.setText(media ? [media,item.fields].filter(Boolean).join(' · ') : item.fields)
        const label = item.destination ? destinationLabel(item.destination, this.t) :
            item.review ? this.t('Review', 'Проверить') : this.t('Skipped', 'Пропущено')
        side.setText(item.destination && item.review ? label + this.t(' · Review', ' · Проверить') : label)
        side.setAttribute('data-destination', item.destination ?? (item.review ? 'review' : 'skip'))
    }

    /** Keep expanded controls and keyboard focus when a choice moves a note between groups. */
    private showGroups(parent: HTMLElement, items: PreviewItem[], update: (changed: PreviewItem) => void, folded = false) {
        const { t } = this
        const group = (name: string) => {
            const box = parent.createDiv({ cls: 'rudonium-preview-list' })
            const label = box.createDiv({ cls: 'rudonium-preview-list-label', text: name })
            const list = box.createDiv({ cls: 'rudonium-audit-groups' })
            const more = box.createEl('button', { attr: { type: 'button' } })
            this.controls.push(more)
            return { box, label, list, more, rows: [] as PreviewItem[], limit: pageSize }
        }
        const ready = group(''), other = group(t('Needs review', 'Требуют проверки')), held = group(t('Skipped', 'Пропущено'))
        const groups = [ready, other, held]
        const target = (item: PreviewItem) => item.destination ? ready : item.review ? other : held
        for (const item of items) target(item).rows.push(item)
        const render = (part: typeof ready) => {
            part.box.hidden = !part.rows.length
            part.label.hidden = part === ready || folded || !ready.rows.length && (!held.rows.length || !other.rows.length)
            part.more.hidden = part.rows.length <= part.limit
            part.more.setText(part.more.hidden ? '' : t('Show More', 'Показать ещё'))
            for (const item of part.rows.slice(0, part.limit)) {
                if (!this.visible.has(item)) this.showRow(part.list, item, () => update(item))
            }
        }
        for (const part of groups) {
            part.more.onclick = () => { part.limit += pageSize; render(part) }
            render(part)
        }
        return (item: PreviewItem) => {
            const next = target(item)
            const previous = groups.find(part => part.rows.includes(item))
            if (!previous || previous === next) return
            const focus = parent.ownerDocument?.activeElement
            previous.rows.splice(previous.rows.indexOf(item), 1)
            next.rows.splice(Math.min(next.limit, next.rows.length), 0, item)
            next.limit++
            next.box.hidden = false
            const view = this.visible.get(item)
            if (view) next.list.append(view.details)
            for (const part of groups) render(part)
            if (focus && view?.details.contains(focus)) (focus as HTMLElement).focus({ preventScroll: true })
        }
    }

    private showRow(parent: HTMLElement, item: PreviewItem, update: () => void): void {
        const { t } = this
        const { row } = item
        const details = parent.createEl('details', { cls: 'rudonium-audit-section' })
        const title = details.createEl('summary', { cls: 'rudonium-bidirectional-title' })
        const caption = row.caption?.replace(/\s+/gu, ' ').trim()
        const captionText = caption && caption.length > 72 ? caption.slice(0, 71) + '…' : caption
        const location = rowLocation(row, t)
        if (row.changes.length) {
            const label = title.createSpan({ cls: 'rudonium-preview-path', attr: { title: location } })
            label.createSpan({ text: captionText || location })
            if (captionText) label.createSpan({ text: location, cls: 'rudonium-audit-meta' })
            const fields = title.createSpan({ cls: 'rudonium-preview-fields' })
            const side = title.createSpan({ cls: 'rudonium-preview-destination' })
            this.visible.set(item, { details, fields, side })
            this.updateLabel(item)
        } else {
            title.createSpan({ text: location, cls: 'rudonium-preview-path' })
            title.createSpan({ text: 'ID ' + row.id, cls: 'rudonium-audit-meta' })
            this.visible.set(item, { details })
        }
        details.open = this.preview.rows.length === 1 || this.preview.rows.length <= 3 && item.review
        const expand = () => {
            details.ontoggle = null
            const body = details.createDiv({ cls: 'rudonium-preview-body' })
            if (row.changes.length) {
                body.createDiv({ cls: 'rudonium-preview-identity', text: [row.deck, 'ID ' + row.id].filter(Boolean).join(' · ') })
            }
            const hint = row.issueHint && row.issues?.length === 1 && row.issueHint !== row.issues[0] ? row.issueHint : undefined
            if (hint) body.createDiv({ text: hint, cls: 'rudonium-preview-hint' })
            else showIssues(body, row.issues ?? [], t)
            const actions = body.createDiv({ cls: 'rudonium-audit-actions' })
            const source = actions.createEl('button', { text: t('Open in Obsidian', 'Открыть в Obsidian') })
            const anki = actions.createEl('button', { text: t('Open in Anki', 'Открыть в Anki') })
            if (hint && this.preview.rows.length === 1 && !this.preview.canApply) source.classList.add('mod-cta')
            this.controls.push(source, anki)
            source.onclick = () => {
                const target = row.line === 0 && row.markerLine ? { ...row, line: row.markerLine } : row
                if (!this.busy) void this.navigate(source, () =>
                    openAuditSource(this.app, target, { modal: this, isClosed: () => this.closed }, t, this.preview.syntax))
            }
            anki.onclick = () => {
                if (!this.busy) void this.navigate(anki, () => openAuditAnkiNote(row.id, { active: this.preview.profile }, t))
            }
            if (hint) {
                const explanation = actions.createEl('details')
                explanation.createEl('summary', { text: t('Details', 'Подробности') })
                showIssues(explanation, row.issues ?? [], t)
            }
            if (row.duplicates?.length) {
                const sources = body.createEl('ul')
                for (const occurrence of row.duplicates) {
                    const location = sources.createEl('li').createEl('button', {
                        text: t(`${occurrence.path} · line ${occurrence.line}`, `${occurrence.path} · строка ${occurrence.line}`),
                    })
                    location.classList.add('rudonium-bidirectional-location')
                    this.controls.push(location)
                    location.onclick = () => {
                        if (!this.busy) void this.navigate(location, () =>
                            openAuditSource(this.app, { ...occurrence, markerLine: occurrence.line },
                                { modal: this, isClosed: () => this.closed }, t, this.preview.syntax))
                    }
                }
            }
            // Replace only read-only source comparisons. The active direction button,
            // open Markdown details and other user choices retain their DOM nodes.
            const sources = row.changes.filter(isSourceChange)
            let comparisons: HTMLElement[] = []
            const renderSources = () => {
                for (const section of comparisons) section.remove()
                comparisons = (item.generated ?? sources).map(change => this.showChange(body, row.path, change, update))
            }
            for (const change of row.changes) if (!isSourceChange(change)) {
                this.showChange(body, row.path, change, () => { update(); renderSources() })
            }
            renderSources()
        }
        if (details.open) expand()
        else details.ontoggle = () => { if (details.open) expand() }
    }

    private showChange(parent: HTMLElement, sourcePath: string, change: BidirectionalPreviewChange, update: () => void): HTMLElement {
        const { t } = this
        const section = parent.createEl('section')
        const decisions = { anki: 'Anki → Obsidian', obsidian: 'Obsidian → Anki', conflict: t('Conflict', 'Конфликт'), merge: t('Merge both sides', 'Объединить обе версии') }
        const heading = section.createEl('strong', { text: `${change.field} · ${decisions[change.decision]}` })
        if (change.collision) section.createEl('p', { text: t(...issueKinds.collision) })
        renderFieldComparison(section, change.obsidian, change.anki, t)
        previewAudio(section, this.app, sourcePath, change, this.preview.profile, this.audioAbort.signal, t)
        if (change.markdown) {
            const detail = section.createEl('details')
            detail.createEl('summary', { text: t('Preview this field in Markdown', 'Как изменится это поле в Markdown') })
            detail.ontoggle = () => {
                if (!detail.open) return
                detail.ontoggle = null
                const { before, after } = change.markdown!()
                for (const [label, value] of [[t('Before', 'До изменения'), before], [t('With Anki value', 'Со значением из Anki'), after]]) {
                    detail.createEl('strong', { text: label })
                    detail.createEl('pre', { text: value }).classList.add('rudonium-pre-wrap')
                }
            }
        }
        if (change.decision === 'merge' && change.merged !== undefined) {
            section.createEl('p', { text: t(`Merged result — ${change.merged || 'Empty field'}`, `Результат объединения — ${change.merged || 'Пустое поле'}`) }).classList.add('rudonium-wrap-anywhere')
        }
        if (!this.apply || (change.decision !== 'conflict' && !change.canChooseDirection && !change.canSkip)) return section

        if (change.reviewReason) section.createEl('p', { text: change.reviewReason })
        const recommended = change.recommendedSide
        if (recommended) {
            section.createEl('p', { text: t(`Later edit: ${recommended === 'anki' ? 'Anki' : 'Obsidian'}.`,
                `Более поздняя правка: ${recommended === 'anki' ? 'Anki' : 'Obsidian'}.`) })
        }
        const group = section.createDiv({ cls: 'rudonium-bidirectional-directions', attr: {
            role: 'group', 'aria-label': t(`Sync direction for ${change.field}`, `Направление синхронизации поля «${change.field}»`),
        } })
        const defaultSide = change.decision === 'obsidian' || change.decision === 'anki' ? change.decision : undefined
        const buttons = new Map<BidirectionalChoice, HTMLButtonElement>()
        const refresh = () => {
            const selected = this.choices.get(change.key) ?? defaultSide
            for (const [side, button] of buttons) {
                button.setAttribute('aria-pressed', String(selected === side))
            }
            heading.setText(`${change.field} · ${selected === 'skip' ? t('Skipped this time', 'Пропущено в этот раз') : decisions[selected ?? 'conflict']}`)
        }
        const add = (side: BidirectionalChoice, label: string) => {
            const action = side === 'obsidian' ? t('Use the Obsidian value in Anki', 'Перенести значение из Obsidian в Anki') :
                side === 'anki' ? t('Use the Anki value in Obsidian', 'Перенести значение из Anki в Obsidian') : t('Keep both values for this sync', 'Оставить оба значения при этой синхронизации')
            const button = group.createEl('button', { text: label, attr: { type: 'button', 'aria-label': `${change.field} · ${side === 'skip' ? label : action}` } })
            buttons.set(side, button)
            this.directionButtons.add(button)
            this.controls.push(button)
            button.disabled = this.applied || this.busy
            button.onclick = () => {
                if (this.applied || this.busy) return
                if (side === defaultSide) this.choices.delete(change.key)
                else this.choices.set(change.key, side)
                refresh()
                update()
            }
        }
        if (change.allowedSide !== 'anki') add('obsidian', 'Obsidian → Anki')
        if (change.allowedSide !== 'obsidian') add('anki', 'Obsidian ← Anki')
        add('skip', t('Skip', 'Пропустить'))
        refresh()
        return section
    }

    private async navigate(button: HTMLButtonElement, open: () => Promise<void>): Promise<void> {
        if (button.disabled) return
        button.disabled = true
        try {
            await open()
        } catch (error) {
            if (!this.closed) showStatusNotice(uiDiagnostic(error, this.t), this.t, 'error')
        } finally {
            button.disabled = this.busy
        }
    }

    private async applyOnce(apply: ApplyPreview, status: HTMLElement, submit: HTMLButtonElement): Promise<void> {
        const { t } = this
        if (this.applied || this.busy || this.closed) return
        const unlinks = new Set(this.preview.rows.flatMap(row => {
            if (row.changes.some(c => (this.choices.get(c.key) ?? c.decision) === 'conflict')) return []
            return row.changes.flatMap(c => removedAudio(c, this.choices.get(c.key)))
        }))
        if (unlinks.size) {
            this.busy = true
            const accepted = await confirmDialog(this.app,t,{
                title:t('Remove audio links?', 'Убрать ссылки на аудио?'),
                message:Array.from(unlinks).slice(0,8).join(', ') + (unlinks.size>8 ? '…' : '') + '\n' +
                    t('Only the selected fields will change. Audio files will be kept.', 'Изменятся только выбранные поля. Аудиофайлы сохранятся.'),
                accept:t('Apply changes','Применить изменения'), cancel:t('Back','Назад'), signal:this.audioAbort.signal,
            }).finally(()=>{ this.busy = false })
            if (!accepted || this.closed) return
        }
        this.applied = this.busy = true
        submit.disabled = true
        submit.hidden = true
        submit.classList.add('rudonium-hidden')
        for (const control of this.controls) control.disabled = true
        this.exit?.setText(t('Hide', 'Скрыть'))
        this.exit?.focus?.({ preventScroll: true })
        status.setText(t('Applying bidirectional sync. You can hide this window and the sync will continue.',
            'Выполняется двусторонняя синхронизация. Можно скрыть окно, синхронизация продолжится.'))
        let message: string
        let complete = true
        try {
            message = (await apply(new Map(this.choices), () => { complete = false })) || t('Bidirectional sync finished.', 'Двусторонняя синхронизация завершена.')
        } catch (error) {
            complete = false
            const reason = uiDiagnostic(error, t)
            message = t(`${reason} Run Bidirectional Sync again to refresh the preview.`, `${reason} Повторно запустите двустороннюю синхронизацию, чтобы обновить предпросмотр.`)
        } finally {
            this.busy = false
            if (this.closed && previews.get(this.app) === this) previews.delete(this.app)
        }
        if (complete && !this.closed) this.close()
        const audit = this.preview.auditSkippedResult?.()
        const kind: StatusKind = !complete ? 'error' : audit || this.preview.resultNeedsReview?.() ? 'warning' : 'success'
        if (this.closed) {
            if (this.preview.showResult) this.preview.showResult(message, kind, audit)
            else showStatusNotice(message, t, kind, { audit })
        } else {
            this.exit?.setText(t('Close', 'Закрыть'))
            status.empty()
            status.classList.add('rudonium-status-row')
            status.setAttribute('role', 'alert')
            addStatusIcon(status, kind)
            status.createSpan({ text: message, cls: 'rudonium-status-text' })
            if (audit) status.createEl('button', { text: t('Run Audit', 'Провести аудит') }).onclick = audit
            for (const control of this.controls) if (!this.directionButtons.has(control)) control.disabled = false
        }
    }
}

export function openBidirectionalPreview(app: App, preview: BidirectionalPreview, apply?: ApplyPreview, t: UiText = englishUi): void {
    const active = previews.get(app)
    if (active?.isApplying()) {
        showStatusNotice(t('Bidirectional Sync is still applying changes.', 'Двусторонняя синхронизация ещё применяет изменения.'), t, 'info')
        return
    }
    active?.close()
    const modal = new BidirectionalPreviewModal(app, preview, t, apply)
    previews.set(app, modal)
    modal.open()
}
