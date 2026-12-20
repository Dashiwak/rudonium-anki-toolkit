/*!
 * SPDX-License-Identifier: GPL-3.0-only
 * Rudonium Anki Toolkit, modified 2026-11-19. See NOTICE.md for component attribution and licenses.
 */
/**
 * Показывает операции экспорта и доступные действия отмены. Предварительная проверка обратимости и
 * повторная сверка состояния находятся в export-operation-journal.
 */
import { Modal } from 'obsidian'
import type MyPlugin from '../main'
import { AnkiProfileError, profileProblemText, requireExpectedAnkiProfile } from './anki-profile'
import { applyExportUndo, canOfferExportUndo, checkExportOperations, previewExportUndo, readExportOperations } from './export-operation-journal'
import type { ExportOperation, ExportUndoPlan } from './export-operation-journal'
import { uiDiagnostic, uiFor } from './interface-language'
import type { UiText } from './interface-language'
import { installModalLayout } from './modal-layout'
import { storageFooter, storageExit, storageStatus } from './storage-dialog'
import { openObsidianFile } from './obsidian-navigation'
import { addStatusIcon } from './status-notice'

interface JournalActions {
    deck?: string
    preview: () => void
    recover: () => void
}

const active = new WeakMap<MyPlugin, Modal>()
const pageSize = 40

class ExportOperationJournalModal extends Modal {
    private closed = false
    private running = false
    private writing = false
    private reviewKey?: string
    private returnScroll = 0

    close(): void {
        if (this.writing) return
        if (this.undo) {
            this.undo = undefined
            this.render()
            this.contentEl.scrollTop = this.returnScroll
            return
        }
        super.close()
    }

    private exit(): void {
        storageExit(storageFooter(this.contentEl), this.t('Close', 'Закрыть'), () => this.close())
    }
    private rows: readonly ExportOperation[] = []
    private verified = new Set<string>()
    private filter: ExportOperation['status'] | 'all' = 'unknown'
    private query = ''
    private displayLimit = pageSize
    private loaded = false
    private message = ''
    private problem = false
    private undo?: ExportUndoPlan
    private readonly t: UiText

    constructor(private readonly plugin: MyPlugin, private readonly actions: JournalActions) {
        super(plugin.app)
        this.t = uiFor(plugin.settings)
    }

    onOpen(): void {
        this.titleEl.setText(this.t('Anki Export Journal', 'Журнал экспорта Anki'))
        this.modalEl.classList.add('rudonium-export-journal-dialog', 'rudonium-journal-window', 'rudonium-audit-window', 'rudonium-modal-50rem')
        installModalLayout(this, this.t)
        this.render()
        void this.reload()
    }

    onClose(): void {
        this.closed = true
        if (active.get(this.plugin) === this) active.delete(this.plugin)
        this.contentEl.empty()
    }

    private async reload(): Promise<void> {
        this.verified.clear()
        try {
            this.rows = await readExportOperations(this.plugin, this.actions.deck)
            if (!this.rows.some(row => row.status === 'unknown')) this.filter = 'all'
        } catch (error) {
            this.message = uiDiagnostic(error, this.t)
            this.problem = true
        }
        this.loaded = true
        this.render()
    }

    private async reconcile(): Promise<void> {
        if (this.closed || this.running || this.undo) return
        this.running = true
        this.message = this.t('Checking the active profile…', 'Проверяем открытый профиль…')
        this.problem = false
        this.render()
        try {
            const profile = await requireExpectedAnkiProfile(this.plugin)
            this.rows = await readExportOperations(this.plugin, this.actions.deck)
            if (!this.rows.some(row => row.status === 'unknown')) this.filter = 'all'
            this.verified = new Set(await checkExportOperations(this.rows, profile))
            this.message = this.t(
                `The expected result currently matches in Anki for ${this.verified.size} operations in ${profile}.`,
                `В профиле ${profile} результат сейчас совпадает с планом у ${this.verified.size} операций.`,
            )
        } catch (error) {
            this.verified.clear()
            this.problem = true
            this.message = error instanceof AnkiProfileError ? profileProblemText(error, this.t) : uiDiagnostic(error, this.t)
        } finally {
            this.running = false
            this.render()
        }
    }

    private undoError(error: unknown): string {
        if (error instanceof AnkiProfileError) return profileProblemText(error, this.t)
        const message = error instanceof Error ? error.message : String(error)
        if (message.startsWith('Anki or the journal changed')) {
            return this.t(message, 'Запись в Anki или журнал изменились. Повторно проверьте операцию.')
        }
        if (message.startsWith('Anki did not confirm the undo')) {
            return this.t(message, 'Anki не подтвердила отмену. Сверьте её результат в журнале перед следующим действием.')
        }
        if (message.startsWith('Close Anki Browse')) {
            return this.t(message, 'Закройте эту запись в обозревателе Anki и повторно проверьте операцию.')
        }
        if (message.startsWith('This operation cannot be undone')) {
            return this.t(message, 'Журнал не содержит данных, необходимых для отмены этой операции.')
        }
        return uiDiagnostic(error, this.t)
    }

    private async prepareUndo(key: string): Promise<void> {
        if (this.closed || this.running || this.undo) return
        this.running = true
        this.problem = false
        this.undo = undefined
        this.returnScroll = this.contentEl.scrollTop
        this.reviewKey = key
        this.message = this.t('Checking the current Anki values…', 'Проверяем текущие значения в Anki…')
        this.render()
        try {
            this.undo = await previewExportUndo(this.plugin, key)
            this.message = ''
        } catch (error) {
            this.problem = true
            this.message = this.undoError(error)
        } finally {
            this.running = false
            this.render()
        }
    }

    private async submitUndo(plan: ExportUndoPlan): Promise<void> {
        if (this.closed || this.running || this.undo !== plan) return
        this.writing = this.running = true
        this.problem = false
        this.undo = undefined
        this.message = this.t('Verifying and undoing the selected operation…', 'Перепроверяем и отменяем выбранную операцию…')
        this.render()
        try {
            await applyExportUndo(this.plugin, plan)
            this.message = this.t('The previous values were restored and verified in Anki.', 'Прежние значения восстановлены и проверены в Anki.')
        } catch (error) {
            this.problem = true
            this.message = this.undoError(error)
        } finally {
            this.writing = this.running = false
            await this.reload()
        }
    }

    private renderUndo(plan: ExportUndoPlan): void {
        const { t } = this
        const panel = this.contentEl.createEl('section', { cls: 'rudonium-journal-undo' })
        const headline = panel.createDiv({ cls: 'rudonium-audit-headline' })
        headline.createEl('strong', { text: t('Review Undo', 'Предпросмотр отмены') })
        headline.createSpan({ cls: 'rudonium-audit-meta', text: t(`Anki note ${plan.noteId} · ${plan.profile}`, `Запись Anki ${plan.noteId} · ${plan.profile}`) })
        const path = this.rows.find(row => row.key === this.reviewKey)?.path
        if (path) panel.createDiv({ cls: 'rudonium-audit-note', text: path })
        for (const { name, current, previous } of plan.changes) {
            const row = panel.createEl('section', { cls: 'rudonium-journal-field' })
            row.createEl('strong', { text: name })
            const comparison = row.createDiv({ cls: 'rudonium-journal-compare' })
            for (const [label, value] of [[t('Current in Anki', 'Сейчас в Anki'), current],
                [t('Restore in Anki', 'Восстановить в Anki'), previous]]) {
                const side = comparison.createDiv()
                side.createDiv({ cls: 'rudonium-audit-meta', text: label })
                side.createEl('pre', { text: value || t('(Empty)', '(Пусто)'), cls: 'rudonium-pre-wrap' })
            }
        }
        const actions = storageFooter(this.contentEl)
        actions.createEl('button', { text: t('Confirm Undo', 'Подтвердить отмену'), cls: 'rudonium-caution-action' }).onclick = () => {
            void this.submitUndo(plan)
        }
        storageExit(actions, t('Cancel', 'Отмена'), () => this.close()).focus()
    }

    private render(): void {
        if (this.closed) return
        const { t } = this
        this.contentEl.empty()
        if (!this.loaded) {
            storageStatus(this.contentEl.createDiv(), t('Loading journal…', 'Загружаем журнал…'), 'info')
            this.exit()
            return
        }
        if (this.actions.deck) this.contentEl.createDiv({ cls: 'rudonium-audit-context', text: t(`Deck · ${this.actions.deck}`, `Колода · ${this.actions.deck}`) })
        if (this.message) storageStatus(this.contentEl.createDiv({ cls: 'rudonium-journal-message' }), this.message, this.problem ? 'error' : this.running ? 'info' : 'success')
        if (this.writing) {
            const wait = storageExit(storageFooter(this.contentEl), t('Finishing undo…', 'Завершается откат…'), () => this.close())
            wait.disabled = true
            return
        }
        if (this.undo) {
            this.renderUndo(this.undo)
            return
        }
        if (!this.rows.length) {
            if (!this.problem) storageStatus(this.contentEl.createDiv(), t('No export operations have been recorded here.', 'Операций экспорта пока нет.'), 'info')
            this.exit()
            return
        }
        const counts = { confirmed: 0, unknown: 0, failed: 0 }
        for (const row of this.rows) counts[row.status]++
        const header = this.contentEl.createDiv({ cls: 'rudonium-audit-summary' })
        addStatusIcon(header, counts.unknown || counts.failed ? 'warning' : 'success')
        const overview = header.createDiv({ cls: 'rudonium-audit-overview' })
        const headline = overview.createDiv({ cls: 'rudonium-audit-headline' })
        headline.createEl('strong', { text: t('Recorded operations · ', 'Операций в журнале · ') + this.rows.length })
        const shown = headline.createSpan({ cls: 'rudonium-audit-meta', attr: { role: 'status' } })
        overview.createDiv({ cls: 'rudonium-journal-counts', text: [
            counts.confirmed && t('Confirmed ', 'Подтверждено ') + counts.confirmed,
            counts.unknown && t('Unconfirmed ', 'Без подтверждения ') + counts.unknown,
            counts.failed && t('Rejected ', 'Отклонено ') + counts.failed,
        ].filter(Boolean).join(' · ') })

        const toolbar = this.contentEl.createDiv({ cls: ['rudonium-history-filters', 'rudonium-journal-filters'] })
        const search = toolbar.createEl('label', { text: t('Search', 'Поиск') }).createEl('input', {
            attr: { type: 'search', placeholder: t('File, ID, field or tag…', 'Файл, ID, поле или тег…') },
        })
        search.value = this.query
        const options = {
            all: t('All results', 'Все результаты'),
            unknown: t('Unconfirmed', 'Без подтверждения'),
            confirmed: t('Confirmed', 'Подтверждено'),
            failed: t('Rejected', 'Отклонено'),
        }
        const filter = toolbar.createEl('label', { text: t('Result', 'Результат') }).createEl('select')
        for (const [value, text] of Object.entries(options)) filter.createEl('option', { value, text })
        filter.value = this.filter
        if (counts.unknown && this.rows.some(row => row.status === 'unknown' && row.kind !== 'create')) {
            const recheck = toolbar.createEl('button', { text: t('Check in Anki', 'Сверить с Anki'), cls: 'mod-cta' })
            recheck.disabled = this.running
            recheck.onclick = () => { void this.reconcile() }
        }
        if (counts.unknown && this.rows.some(row => row.kind === 'create' && row.status === 'unknown')) {
            const recover = this.contentEl.createEl('button', { text: t('Review Pending Creations', 'Проверить незавершённое создание'),
                cls: 'rudonium-journal-recover' })
            recover.disabled = this.running
            recover.onclick = () => {
                if (this.closed || this.running || this.undo) return
                this.close()
                this.actions.recover()
            }
        }
        const labels: Record<ExportOperation['kind'], string> = {
            create: t('Create', 'Создание'),
            fields: t('Update fields', 'Обновление полей'),
            'add-tags': t('Add tags', 'Добавление тегов'),
            'remove-tags': t('Remove tags', 'Удаление тегов'),
            move: t('Move', 'Перемещение'),
            delete: t('Delete', 'Удаление'),
        }
        const list = this.contentEl.createDiv({ cls: 'rudonium-journal-results' })
        const locale = t('en', 'ru')
        const date = new Intl.DateTimeFormat(locale, { dateStyle: 'short', timeStyle: 'medium' })
        const time = new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit' })
        const today = new Date().toDateString()
        const draw = () => {
            list.empty()
            const query = this.query.trim().toLocaleLowerCase()
            const matches = this.rows.filter(row => (this.filter === 'all' || row.status === this.filter) && (!query ||
                [row.path, row.noteId, row.cardId, row.deck, row.destination, row.profile, labels[row.kind], row.reason,
                    ...(row.fields ?? []).map(([name]) => name), ...(row.tags ?? [])]
                    .some(value => value !== undefined && String(value).toLocaleLowerCase().includes(query))))
            const count = Math.min(matches.length, this.displayLimit)
            shown.setText(t(`Showing ${count} of ${matches.length}`, `Показано ${count} из ${matches.length}`))
            if (!count) {
                list.createDiv({ cls: 'rudonium-audit-note', text: t('No operations match this filter.', 'Подходящих операций нет.') })
                return
            }
            const group = list.createDiv({ cls: 'rudonium-journal-list', attr: { role: 'list', 'aria-label': t('Export operations', 'Операции экспорта') } })
            for (const row of matches.slice(0, count)) {
                const item = group.createDiv({ cls: 'rudonium-journal-row', attr: { role: 'listitem' } })
                const header = item.createDiv({ cls: 'rudonium-journal-heading' })
                const verified = row.status === 'unknown' && this.verified.has(row.key)
                const title = [row.undoOf ? t('Undo', 'Отмена') : undefined, labels[row.kind]].filter(Boolean).join(' · ')
                header.createEl('strong', { text: title })
                header.createSpan({ cls: 'rudonium-journal-state', attr: { 'data-result': verified ? 'matched' : row.status },
                    text: verified ? t('Matches in Anki now', 'Сейчас совпадает с Anki') : options[row.status] })
                const at = new Date(row.at)
                const timestamp = Number.isFinite(at.getTime()) ? date.format(at) : String(row.at)
                header.createEl('time', { text: at.toDateString() === today ? time.format(at) : timestamp,
                    attr: { 'aria-label': timestamp, datetime: String(row.at) } })
                const line = item.createDiv({ cls: 'rudonium-journal-source' })
                if (row.path) {
                    const open = line.createEl('button', { cls: 'rudonium-journal-link', text: row.path,
                        attr: { type: 'button', 'aria-label': t('Open in Obsidian · ', 'Открыть в Obsidian · ') + row.path } })
                    open.disabled = this.running
                    open.onclick = async () => {
                        if (this.closed || this.running || this.undo || open.disabled) return
                        open.disabled = true
                        try {
                            await openObsidianFile(this.app, row.path, { modal: this, isClosed: () => this.closed })
                        } catch (error) {
                            if (this.closed || this.running || this.undo) return
                            this.problem = true
                            this.message = uiDiagnostic(error, t)
                            this.render()
                        } finally { open.disabled = false }
                    }
                }
                if (row.noteId) line.createSpan({ text: 'ID ' + row.noteId })
                if (row.cardId) line.createSpan({ text: t('Card ID ', 'ID карточки ') + row.cardId })
                const details = item.createEl('details', { cls: 'rudonium-journal-details' })
                details.createEl('summary', { text: t('Details', 'Подробности') })
                const body = details.createDiv({ cls: 'rudonium-journal-body' })
                body.createDiv({ text: [timestamp, t('Profile · ', 'Профиль · ') + row.profile,
                    row.deck && t('Deck · ', 'Колода · ') + row.deck,
                    row.destination && row.destination !== row.deck ? t('Destination · ', 'Назначение · ') + row.destination : undefined,
                ].filter(Boolean).join(' · ') })
                const names = row.fields?.map(([name]) => name)
                if (names?.length) body.createDiv({ text: t('Fields · ', 'Поля · ') + names.join(', ') })
                if (row.tags?.length) body.createDiv({ text: t('Tags · ', 'Теги · ') + row.tags.join(', ') })
                if (verified) body.createDiv({ text: t('Anki matches the plan now. The original operation is still unconfirmed.',
                    'Сейчас данные в Anki совпадают с планом. Исходная операция осталась без подтверждения.') })
                if (row.reason) body.createDiv({ text: row.reason === 'Undo was not sent.'
                    ? t(row.reason, 'Отмена до Anki не отправлена.') : uiDiagnostic(row.reason, t), cls: 'rudonium-text-error' })
                if (canOfferExportUndo(row, this.rows)) {
                    const label = t('Review Undo', 'Проверить отмену')
                    const undo = item.createEl('button', { text: label, cls: 'rudonium-journal-review',
                        attr: { type: 'button', 'aria-label': [label, row.path, row.noteId, timestamp].filter(Boolean).join(' · ') } })
                    undo.disabled = this.running
                    undo.onclick = () => { void this.prepareUndo(row.key) }
                    if (!this.running && this.reviewKey === row.key) {
                        this.reviewKey = undefined
                        undo.focus({ preventScroll: true })
                    }
                }
            }
            if (matches.length > count) {
                list.createEl('button', { cls: 'rudonium-journal-more',
                    text: t(`Show ${Math.min(pageSize, matches.length - count)} More`, `Показать ещё ${Math.min(pageSize, matches.length - count)}`),
                }).onclick = () => {
                    this.displayLimit += pageSize
                    draw()
                }
            }
        }
        search.oninput = filter.onchange = () => {
            if (!Object.prototype.hasOwnProperty.call(options, filter.value)) return
            this.filter = filter.value as keyof typeof options
            this.query = search.value
            this.displayLimit = pageSize
            draw()
        }
        draw()
        const footer = storageFooter(this.contentEl)
        const preview = footer.createEl('button', { text: t('Open Fresh Preview', 'Обновить предпросмотр'), cls: 'rudonium-journal-preview' })
        preview.disabled = this.running
        preview.onclick = () => {
            if (this.closed || this.running || this.undo) return
            this.close()
            this.actions.preview()
        }
        storageExit(footer, t('Close', 'Закрыть'), () => this.close())
    }
}

export function showExportOperationJournal(plugin: MyPlugin, actions: JournalActions): void {
    const existing = active.get(plugin)
    if (existing) { existing.modalEl.focus(); return }
    const modal = new ExportOperationJournalModal(plugin, actions)
    active.set(plugin, modal)
    modal.open()
}
