/*!
 * SPDX-License-Identifier: GPL-3.0-only
 * Rudonium Anki Toolkit, modified 2026-11-19. See NOTICE.md for component attribution and licenses.
 */
/**
 * Показывает различия по полям и выбранное направление. Подтверждённые пользователем решения
 * передаются исполнителю синхронизации вместе с контекстом предпросмотра.
 */
import { addStatusIcon, showStatusNotice, type StatusKind } from './status-notice'
import { checkedCount, issueKinds } from './sync-outcome'
import { Modal } from 'obsidian'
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
    collision?: boolean
    skipByDefault?: boolean
    recommendedSide?: BidirectionalSide
    canChooseDirection?: boolean
    canSkip?: boolean
    allowedSide?: BidirectionalSide
    markdown?: () => { before: string; after: string }
}

export interface BidirectionalPreviewRow {
    deck?: string
    id: number
    path: string
    line?: number
    endLine?: number
    markerLine?: number
    changes: readonly BidirectionalPreviewChange[]
    issues?: readonly string[]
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
    const list = parent.createEl('ul')
    for (const issue of issues) {
        const row = list.createEl('li', { text: uiDiagnostic(issue, t) })
        row.classList.add('rudonium-bidirectional-row')
    }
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
        this.modalEl.classList.add('rudonium-modal-56rem')
        installModalLayout(this, t)
        this.removePreference = preview.mountPreference?.(this.contentEl)
        const counts = { obsidian: 0, anki: 0, merge: 0, conflict: 0 }
        const conflictGroups: string[][] = []
        const editable = new Map<string, BidirectionalPreviewChange>()
        let blocked = 0
        for (const row of preview.rows) {
            if (!row.changes.length && (row.issues?.length || row.duplicates?.length)) blocked++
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
        this.contentEl.createEl('p', { text: t(`Sync profile: ${preview.scopeLabel}`, `Профиль синхронизации: ${preview.scopeLabel}`) })
        this.contentEl.createEl('p', { text: t('Anki profile: ', 'Профиль Anki: ') + preview.profile + ' · ' + checkedCount(preview.scanned, 'note', t) })
        const merged = counts.merge ? t(` · To merge: ${counts.merge}`, ` · Объединение: ${counts.merge}`) : ''
        const summary = this.contentEl.createEl('p')
        if (blocked) {
            this.contentEl.createEl('p', { text: t(`Notes requiring attention: ${blocked}. Open a note below to see the reason.`,
                `Записей для проверки: ${blocked}. Раскройте запись, чтобы увидеть причину.`) })
        }
        if (apply && preview.canApply && !counts.obsidian && !counts.anki && !counts.merge && !counts.conflict) {
            this.contentEl.createEl('p', { text: t('Apply Sync remembers the checked values for the next sync.', 'Кнопка «Применить синхронизацию» сохранит проверенные значения для следующей сверки.') })
        }
        showIssues(this.contentEl, preview.issues ?? [], t)
        let submit: HTMLButtonElement | undefined
        const update = () => {
            const totals = { ...counts, skip: 0 }
            for (const [key, side] of this.choices) {
                const change = editable.get(key)
                if (!change) continue
                totals[change.decision]--
                totals[side]++
            }
            const skippedLabel = totals.skip ? t(` · Skipped: ${totals.skip}`, ` · Пропущено: ${totals.skip}`) : ''
            summary.setText(t(`To Anki: ${totals.obsidian} · To Obsidian: ${totals.anki}${merged} · Unresolved conflicts: ${totals.conflict}`,
                `В Anki: ${totals.obsidian} · В Obsidian: ${totals.anki}${merged} · Нерешённых конфликтов: ${totals.conflict}`) + skippedLabel)
            const ready = preview.canApply || conflictGroups.some(group => group.every(key => this.choices.has(key)))
            if (submit) submit.disabled = this.applied || this.busy || !ready
            if (!apply) {
                status.setText(t('Read-only preview. Resolve the issue above and open the preview again.',
                    'Предпросмотр в режиме чтения. Устраните указанную причину и откройте предпросмотр снова.'))
            } else if (counts.conflict) {
                const selected = counts.conflict - totals.conflict
                status.setText(t(`Reviewed conflicts: ${selected} of ${counts.conflict}.`, `Рассмотрено конфликтов: ${selected} из ${counts.conflict}.`) + (ready ? '' : t(
                    ' Choose a direction or Skip for each conflicting field in at least one note to enable Apply Sync.',
                    ' Чтобы применить изменения, выберите направление или «Пропустить» для каждого конфликтующего поля хотя бы одной записи.')))
            } else if (!ready) {
                status.setText(blocked || preview.issues?.length ? t('No safe changes to apply. Resolve the reported issue and open the preview again.',
                    'Нет изменений, которые можно перенести. Устраните указанную причину и откройте предпросмотр снова.') :
                    t('No changes to apply.', 'Нет изменений для переноса.'))
            } else status.setText('')
        }
        const skipped = preview.foldRecoverable ? preview.rows.filter(row => row.foldIssue ?? row.recoverable) : []
        this.showRows(this.contentEl, skipped.length ? preview.rows.filter(row => !(row.foldIssue ?? row.recoverable)) : preview.rows, update)
        if (skipped.length) {
            const details = this.contentEl.createEl('details')
            details.createEl('summary', { text: t(`Cards skipped: ${skipped.length}. Obsidian and Anki may be out of sync.`,
                `Пропущено карточек: ${skipped.length}. Возможна рассинхронизация Obsidian и Anki.`) })
            details.ontoggle = () => {
                if (!details.open) return
                details.ontoggle = null
                this.showRows(details, skipped, update)
            }
        }
        if (preview.previewNewCard) {
            const open = preview.previewNewCard
            const button = this.contentEl.createEl('button', { text: t('Preview new card at cursor', 'Новая карточка под курсором…') })
            this.controls.push(button)
            button.onclick = () => void this.navigate(button, open)
        }
        const status = this.contentEl.createEl('p', { attr: { role: 'status', 'aria-live': 'polite' } })
        const actions = this.contentEl.createDiv({ cls: ['modal-button-container', 'rudonium-dialog-footer'] })
        submit = apply ? actions.createEl('button', { text: t('Apply Sync', 'Применить синхронизацию'), cls: 'mod-cta', attr: { type: 'button' } }) : undefined
        this.exit = actions.createEl('button', { text: apply ? t('Cancel', 'Отмена') : t('Close', 'Закрыть'),
            attr: { type: 'button', 'data-rudonium-close-action': 'true' } })
        this.exit.onclick = () => this.close()
        update()
        if (submit && apply) submit.onclick = () => {
            if (submit.disabled) return
            void this.applyOnce(apply, status, submit)
        }
    }

    onClose(): void {
        this.removePreference?.()
        this.closed = true
        if (!this.busy && previews.get(this.app) === this) previews.delete(this.app)
        this.contentEl.empty()
    }

    private showRows(parent: HTMLElement, rows: readonly BidirectionalPreviewRow[], update: () => void): void {
        if (!rows.length) return
        const list = parent.createEl('ol')
        let displayed = 0
        const more = parent.createEl('button', { text: this.t('Show More', 'Показать ещё') })
        this.controls.push(more)
        const append = () => {
            const end = Math.min(rows.length, displayed + pageSize)
            for (; displayed < end; displayed++) this.showRow(list, rows[displayed], update)
            more.classList.toggle('rudonium-hidden', displayed >= rows.length)
        }
        more.onclick = append
        append()
    }

    private showRow(parent: HTMLElement, row: BidirectionalPreviewRow, update: () => void): void {
        const { t } = this
        const item = parent.createEl('li')
        item.classList.add('rudonium-bidirectional-item')
        const details = item.createEl('details')
        const title = details.createEl('summary', { text: `${row.path} · ID ${row.id}` })
        title.classList.add('rudonium-bidirectional-title')
        details.open = this.preview.rows.length <= 3
        const expand = () => {
            details.ontoggle = null
            const actions = details.createDiv({ cls: 'modal-button-container' })
            actions.classList.add('rudonium-wrap-controls')
            const source = actions.createEl('button', { text: t('Open in Obsidian', 'Открыть в Obsidian') })
            const anki = actions.createEl('button', { text: t('Open in Anki', 'Открыть в Anki') })
            this.controls.push(source, anki)
            source.onclick = () => {
                if (!this.busy) void this.navigate(source, () =>
                    openAuditSource(this.app, row, { modal: this, isClosed: () => this.closed }, t, this.preview.syntax))
            }
            anki.onclick = () => {
                if (!this.busy) void this.navigate(anki, () => openAuditAnkiNote(row.id, { active: this.preview.profile }, t))
            }
            showIssues(details, row.issues ?? [], t)
            if (row.duplicates?.length) {
                const sources = details.createEl('ul')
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
            for (const change of row.changes) this.showChange(details, change, update)
        }
        if (details.open) expand()
        else details.ontoggle = () => { if (details.open) expand() }
    }

    private showChange(parent: HTMLElement, change: BidirectionalPreviewChange, update: () => void): void {
        const { t } = this
        const section = parent.createEl('section')
        const decisions = { anki: 'Anki → Obsidian', obsidian: 'Obsidian → Anki', conflict: t('Conflict', 'Конфликт'), merge: t('Merge both sides', 'Объединить обе версии') }
        const heading = section.createEl('strong', { text: `${change.field} · ${decisions[change.decision]}` })
        if (change.collision) section.createEl('p', { text: t(...issueKinds.collision) })
        renderFieldComparison(section, change.obsidian, change.anki, t)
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
        if (!this.apply || (change.decision !== 'conflict' && !change.canChooseDirection && !change.canSkip)) return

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
            status.createEl('span', { text: message, cls: 'rudonium-status-text' })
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
