// SPDX-License-Identifier: GPL-3.0-only
/**
 * Показывает журнал синхронизации, фильтры и действия строки. Для изменения состава сохраняемых
 * значений и глубины журнала смотрите sync-change-history.
 */
import { Modal } from 'obsidian'
import type MyPlugin from '../main'
import { uiFor, uiDiagnostic } from './interface-language'
import type { UiText } from './interface-language'
import { renderIssueCode } from './issue-badge'
import { installModalLayout } from './modal-layout'
import { confirmDialog } from './dialog-confirmation'
import { historyResult, matchesHistoryResult, clearSyncChanges, readSyncChanges, syncHistoryEnabled, historyRetention, maximumHistoryLimit, setHistoryRetention, syncHistoryWriteFailed } from './sync-change-history'
import { issueCode, issueSettingLabel, issueKinds, type SyncIssueKind } from './sync-outcome'
import type { SyncHistoryRow } from './sync-change-history'

import { undoSyncChange, undoUnavailable } from './sync-history-undo'

const dialogs = new WeakMap<MyPlugin, Modal>()
let nextHistoryDetailId = 0

function actionLabels(t: UiText): Record<SyncHistoryRow['action'], string> {
    return {
        add: t('Note added', 'Добавлена запись'), edit: t('Fields changed', 'Изменены поля'),
        delete: t('Note deleted', 'Удалена запись'), move: t('Deck changed', 'Изменена колода'),
        tags: t('Tags changed', 'Изменены теги'), suspend: t('Card suspended', 'Карточка приостановлена'),
        unsuspend: t('Card resumed', 'Карточка возобновлена'), link: t('Note linked', 'Установлена связь'),
        unlink: t('Link removed', 'Удалена связь'), skip: t('Skipped', 'Пропущено'),
        error: t('Failed', 'Ошибка'), unknown: t('Outcome unknown', 'Результат не подтверждён'),
        cleanup: t('Deletion directive processed', 'Обработана директива удаления'),
        media: t('Attachment sent to Anki', 'Вложение отправлено в Anki'),
        'id-date': t('ID marker date updated', 'Обновлена дата маркера ID'),
        normalize: t('Separator spacing fixed', 'Исправлены пробелы у разделителя'), check: t('Checked', 'Проверено'),
    }
}

class SyncChangeHistoryModal extends Modal {
    private readonly abort = new AbortController()
    private changing = false
    private writing = false
    private exit?: HTMLButtonElement
    private query = ''
    private mode = ''
    private direction = ''
    private outcome = ''
    private issue = ''
    private limit = 40
    private storageOpen = false
    private advancedOpen = false
    private rows: SyncHistoryRow[] = []
    private closed = false
    private generation = 0
    private readonly t: UiText

    constructor(private readonly plugin: MyPlugin) {
        super(plugin.app)
        this.t = uiFor(plugin.settings)
    }

    onOpen(): void {
        this.modalEl.classList.add('rudonium-history-window')
        this.titleEl.setText(this.t('Sync history', 'Журнал синхронизации'))
        installModalLayout(this, this.t)
        void this.reload()
    }

    close(): void { if (!this.writing) super.close() }

    private setWriting(value: boolean): void {
        this.writing = value
        if (this.exit) this.exit.disabled = value
    }

    onClose(): void {
        this.closed = true
        this.abort.abort()
        this.rows = []
        dialogs.delete(this.plugin)
        this.contentEl.empty()
    }

    private async reload(focus?: 'refresh' | 'retention'): Promise<void> {
        const generation = ++this.generation
        let error = false
        let rows: SyncHistoryRow[] = []
        try { rows = await readSyncChanges(this.plugin) } catch { error = true }
        if (this.closed || generation !== this.generation) return
        this.rows = rows
        this.render(error, focus)
    }

    private render(readError: boolean, focus?: 'refresh' | 'retention'): void {
        const { contentEl: root, t } = this
        root.empty()
        if (!syncHistoryEnabled(this.plugin)) {
            root.createEl('p', { text: t('Recording is off.', 'Запись журнала выключена.') })
        }
        if (readError || syncHistoryWriteFailed(this.plugin)) root.createEl('p', { attr: { role: 'alert' }, text: readError
            ? t('Could not read the history file.', 'Не удалось прочитать журнал.')
            : t('Some operations could not be saved to the history during this session.',
                'Некоторые операции в этом сеансе не удалось сохранить в журнале.') })

        const filters = root.createDiv({ cls: 'rudonium-history-filters' })
        const advanced = root.createEl('details', { cls: 'rudonium-history-disclosure' })
        advanced.hidden = !this.rows.length
        advanced.open = this.advancedOpen
        advanced.ontoggle = () => { this.advancedOpen = advanced.open }
        advanced.createEl('summary', { text: t('More filters', 'Дополнительные фильтры') })
        const fields = advanced.createDiv({ cls: 'rudonium-history-extra-filters' })
        const list = root.createDiv({ cls: 'rudonium-history-list' })
        const preferences = root.createEl('details', { cls: 'rudonium-history-disclosure' })
        preferences.open = focus === 'retention' || this.storageOpen
        preferences.ontoggle = () => { this.storageOpen = preferences.open }
        preferences.createEl('summary', { text: t('History storage', 'Хранение журнала') })
        const storage = preferences.createEl('fieldset', { cls: 'rudonium-history-storage', attr: { 'aria-label': t('History storage', 'Хранение журнала') } })
        const progress = storage.createEl('div', { attr: { role: 'status' } })
        const addRefresh = (container: HTMLElement) => {
            const refresh = container.createEl('button', { text: t('Refresh', 'Обновить') })
            refresh.onclick = () => { if (!this.changing) void this.reload('refresh') }
            if (focus === 'refresh') refresh.focus({ preventScroll: true })
        }
        if (this.rows.length || readError || syncHistoryWriteFailed(this.plugin)) {
            const clear = storage.createEl('button', { text: t('Clear history', 'Очистить журнал') })
            clear.onclick = async () => {
                if (this.changing) return
                this.changing = true
                this.generation++
                try {
                    const approved = await confirmDialog(this.app, t, {
                        title: t('Clear sync history', 'Очистить журнал синхронизации'),
                        message: t('Delete all recorded sync changes from this vault?', 'Удалить весь журнал изменений из этого хранилища?'),
                        accept: t('Delete history', 'Удалить журнал'), cancel: t('Cancel', 'Отмена'), destructive: true,
                        signal: this.abort.signal,
                    })
                    if (approved && !this.closed) {
                        this.setWriting(true)
                        clear.disabled = true
                        progress.setText(t('Deleting history…', 'Удаляем журнал…'))
                        await clearSyncChanges(this.plugin)
                        if (!this.closed) await this.reload('refresh')
                    }
                } catch (error) {
                    if (!this.closed) root.createEl('p', { attr: { role: 'alert' }, text: uiDiagnostic(error, t) })
                } finally {
                    this.setWriting(false)
                    progress.setText('')
                    this.changing = clear.disabled = false
                    if (!this.closed && clear.isConnected) clear.focus({ preventScroll: true })
                }
            }
        }
        const retention = storage.createEl('label', { text: t('Recent operations to keep ', 'Хранить последних операций ') })
        const input = retention.createEl('input', { attr: { type: 'number', min: '1', max: String(maximumHistoryLimit), step: '1' } })
        input.value = String(historyRetention(this.plugin))
        if (focus === 'retention') input.focus({ preventScroll: true })
        input.onchange = async () => {
            if (this.changing) { input.value = String(historyRetention(this.plugin)); return }
            const value = Number(input.value)
            if (!Number.isInteger(value) || value < 1 || value > maximumHistoryLimit) {
                input.value = String(historyRetention(this.plugin))
                root.createEl('p', { attr: { role: 'alert' }, text: t(`Enter a whole number from 1 to ${maximumHistoryLimit}.`,
                    `Введите целое число от 1 до ${maximumHistoryLimit}.`) })
                return
            }
            this.changing = true
            this.generation++
            try {
                let approved = 0
                while (!this.closed) {
                    this.setWriting(true)
                    progress.setText(t('Updating history retention…', 'Обновляем лимит хранения журнала…'))
                    const removed = await setHistoryRetention(this.plugin, value, approved)
                    this.setWriting(false)
                    progress.setText('')
                    if (this.closed || !removed) break
                    if (!await confirmDialog(this.app, t, {
                        title: t('Reduce history retention', 'Сократить журнал'),
                        message: t(`Keep the last ${value} operations? This will remove ${removed} older entries.`,
                            `Сохранить последние ${value} операций? Будет удалено старых записей: ${removed}.`),
                        accept: t('Reduce history', 'Сократить журнал'), cancel: t('Cancel', 'Отмена'),
                        destructive: true, signal: this.abort.signal,
                    })) { input.value = String(historyRetention(this.plugin)); return }
                    approved = removed
                }
                if (!this.closed) await this.reload('retention')
            } catch (error) {
                input.value = String(historyRetention(this.plugin))
                if (!this.closed) root.createEl('p', { attr: { role: 'alert' }, text: uiDiagnostic(error, t) })
            } finally {
                this.setWriting(false)
                progress.setText('')
                this.changing = false
                if (!this.closed && input.isConnected) input.focus({ preventScroll: true })
            }
        }
        if (!this.rows.length) {
            addRefresh(filters)
            if (!readError) list.createEl('p', { text: t('No recorded operations yet.', 'Записанных операций пока нет.') })
            this.addExit()
            return
        }
        storage.createEl('p', { text: t(`Recorded operations: ${this.rows.length}. Older large entries may retain a summary only.`,
            `Операций в журнале: ${this.rows.length}. Для старых объёмных записей может сохраняться только сводка.`) })
        const search = fields.createEl('label', { text: t('Search ', 'Поиск ') }).createEl('input', {
            attr: { type: 'search', placeholder: t('Note ID, file, field…', 'ID записи, файл, поле…') },
        })
        search.value = this.query
        const modeLabels = { 'one-way': t('One-way', 'Односторонняя'), 'two-way': t('Bidirectional', 'Двусторонняя') }
        const directionLabels = { 'to-anki': 'Obsidian → Anki', 'to-obsidian': 'Anki → Obsidian',
            local: t('Within Obsidian', 'Внутри Obsidian'), none: t('No direction', 'Без направления') }
        const filter = (group: HTMLElement, name: string, options: Record<string, string>, current: string, all = t('All', 'Все')) => {
            const select = group.createEl('label', { text: name + ' ' }).createEl('select')
            select.createEl('option', { value: '', text: all })
            for (const [value, text] of Object.entries(options)) select.createEl('option', { value, text })
            select.value = current
            return select
        }
        const mode = filter(fields, t('Mode', 'Режим'), modeLabels, this.mode)
        const direction = filter(fields, t('Direction', 'Направление'), directionLabels, this.direction)
        const outcome = filter(filters, t('Result', 'Результат'), {
            success: t('Successful changes', 'Успешные изменения'), conflicts: t('Conflicting edits', 'Конфликты правок'), problems: t('All errors', 'Все ошибки'),
            skip: t('Skipped', 'Пропуски'), unknown: t('Unconfirmed', 'Без подтверждения'), check: t('Checks', 'Проверки'),
        }, this.outcome, t('All results', 'Все результаты'))
        const issueLabels = Object.fromEntries((Object.keys(issueKinds) as SyncIssueKind[]).map(key => [key, issueSettingLabel(key, t)]))
        const issue = filter(filters, t('Error code', 'Код ошибки'), { ...Object.fromEntries(Object.entries(issueLabels).filter(([key]) => key !== 'collision')),
            unnumbered: t('Without a code', 'Без кода') }, this.issue, t('All codes', 'Все коды'))
        addRefresh(filters)
        const actions = actionLabels(t)
        const draw = () => {
            list.empty()
            const query = this.query.trim().toLocaleLowerCase()
            const matches = this.rows.filter(row => matchesHistoryResult(row, this.outcome, this.issue) && (!this.mode || row.mode === this.mode) &&
                (!this.direction || row.direction === this.direction) && (!query || [row.path, row.noteId, row.title, row.profile,
                    historyResult(row) === 'conflict' ? undefined : actions[row.action], row.issueKind && issueLabels[row.issueKind], row.detail, ...(row.fields ?? []).map(field => field.name)]
                    .some(value => value !== undefined && String(value).toLocaleLowerCase().includes(query))))
            if (matches.length) list.createEl('p', { cls: 'rudonium-history-count', text: t(`Matching operations: ${matches.length}.`, `Подходящих операций: ${matches.length}.`), attr: { role: 'status' } })
            if (!matches.length) list.createEl('p', { text: t('No matching operations.', 'Подходящих операций нет.') })
            const locale = t('en', 'ru')
            const date = new Intl.DateTimeFormat(locale, { dateStyle: 'short', timeStyle: 'medium' })
            const time = new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit' })
            const today = new Date().toDateString()
            if (!matches.length) return
            const scroll = list.createDiv({ cls: 'rudonium-history-table-wrap' })
            const table = scroll.createEl('table', { cls: 'rudonium-history-table', attr: { 'aria-label': t('Sync history', 'Журнал синхронизации') } })
            const header = table.createEl('thead').createEl('tr')
            for (const text of [t('Time', 'Время'), t('Result', 'Результат'), t('File', 'Файл')]) {
                header.createEl('th', { text, attr: { scope: 'col' } })
            }
            const body = table.createEl('tbody')
            for (const row of matches.slice(0, this.limit)) {
                const entry = body.createEl('tr')
                const at = new Date(row.at)
                const timestamp = date.format(at)
                entry.createEl('td').createEl('time', { text: at.toDateString() === today ? time.format(at) : timestamp,
                    attr: { datetime: at.toISOString(), 'aria-label': timestamp } })
                const result = historyResult(row)
                const status = result === 'success' ? t('Successful', 'Успешно') : result === 'conflict' ? issueLabels.collision : actions[row.action]
                const cell = entry.createEl('td', { attr: { 'data-result': row.issueKind && row.issueKind !== 'collision' ? 'issue' : result } })
                cell.createEl('span', { text: status })
                if (row.issueKind === 'collision' && result !== 'conflict') cell.createSpan({ text: issueLabels.collision })
                else if (row.issueKind) renderIssueCode(cell, issueCode(row.issueKind), t)
                const id = 'rudonium-history-detail-' + (++nextHistoryDetailId)
                const identity = row.path || row.title || (row.noteId ? `ID ${row.noteId}` : row.profile)
                const details = entry.createEl('td').createEl('button', { text: identity || t('Details', 'Подробности'),
                    cls: 'rudonium-history-row-toggle', attr: { type: 'button', 'aria-expanded': 'false', 'aria-controls': id } })
                const extra = body.createEl('tr', { cls: 'rudonium-history-detail', attr: { id } })
                extra.hidden = true
                details.onclick = () => {
                    extra.hidden = !extra.hidden
                    details.setAttribute('aria-expanded', String(!extra.hidden))
                }
                const item = extra.createEl('td', { attr: { colspan: '3' } })
                item.createEl('strong', { text: [result === 'conflict' ? undefined : actions[row.action], row.issueKind && issueLabels[row.issueKind]].filter(Boolean).join(' · ') })
                item.createEl('p', { text: [timestamp, modeLabels[row.mode], directionLabels[row.direction], row.profile, row.path, row.title,
                    row.noteId && `ID ${row.noteId}`].filter(Boolean).join(' · ') })
                if (row.detail) item.createEl('p', { text: row.detail })
                for (const field of row.fields ?? []) {
                    item.createEl('strong', { text: field.name })
                    for (const [label, value] of [[t('Before', 'Было'), field.before], [t('After', 'Стало'), field.after]] as const) {
                        item.createDiv({ text: label })
                        item.createEl('pre', { cls: 'rudonium-pre-wrap', text: value === undefined
                            ? t('(Not recorded)', '(Нет данных)') : value || t('(Empty)', '(Пусто)') })
                    }
                }
                const unavailable = undoUnavailable(row, t)
                if (unavailable) item.createEl('p', { text: unavailable, cls: 'setting-item-description' })
                else {
                    const label = row.undoState === 'pending' ? t('Check and finish undo', 'Проверить и завершить отмену')
                        : t('Undo change', 'Откатить изменение')
                    const undo = item.createEl('button', { text: label })
                    undo.onclick = async () => {
                        if (this.changing) return
                        this.changing = undo.disabled = true
                        this.setWriting(true)
                        undo.setText(t('Undoing change…', 'Откатываем изменение…'))
                        try {
                            await undoSyncChange(this.plugin, row.operationId!)
                            if (!this.closed) await this.reload()
                        } catch (error) {
                            if (!this.closed) item.createEl('p', { attr: { role: 'alert' }, text: uiDiagnostic(error, t) })
                            undo.setText(label)
                        } finally {
                            this.setWriting(false)
                            this.changing = undo.disabled = false
                        }
                    }
                }
                if (row.omittedFields) item.createEl('p', { text: t(`Additional fields omitted: ${row.omittedFields}.`,
                    `Ещё полей сверх лимита: ${row.omittedFields}.`) })
            }
            if (this.limit < matches.length) list.createEl('button', { text: t('Show more', 'Показать ещё') })
                .onclick = () => { this.limit += 40; draw() }
        }
        const update = () => {
            this.query = search.value
            this.mode = mode.value
            this.direction = direction.value
            this.outcome = outcome.value
            this.issue = issue.value
            this.limit = 40
            draw()
        }
        search.oninput = mode.onchange = direction.onchange = outcome.onchange = issue.onchange = update
        draw()
        this.addExit()
    }

    private addExit(): void {
        const footer = this.contentEl.createDiv({ cls: ['modal-button-container', 'rudonium-dialog-footer'] })
        this.exit = footer.createEl('button', { text: this.t('Close', 'Закрыть'), attr: { 'data-rudonium-close-action': 'true' } })
        this.exit.disabled = this.writing
        this.exit.onclick = () => this.close()
    }
}

export function openSyncChangeHistory(plugin: MyPlugin): void {
    if (dialogs.has(plugin)) return
    const dialog = new SyncChangeHistoryModal(plugin)
    dialogs.set(plugin, dialog)
    dialog.open()
}
