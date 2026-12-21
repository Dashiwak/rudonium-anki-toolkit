// SPDX-License-Identifier: GPL-3.0-only
/**
 * Показывает журнал синхронизации, фильтры и действия строки. Для изменения состава сохраняемых
 * значений и глубины журнала смотрите sync-change-history.
 */
import { Modal, TFile } from 'obsidian'
import { openAuditAnkiNote, openAuditSource } from './sync-difference-ui'
import { isAudioFile, safeAudioPath } from './audio-utils'
import type MyPlugin from '../main'
import { uiFor, uiDiagnostic } from './interface-language'
import type { UiText } from './interface-language'
import { renderIssueCode } from './issue-badge'
import { installModalLayout } from './modal-layout'
import { confirmDialog } from './dialog-confirmation'
import { historyResult, matchesHistoryResult, clearSyncChanges, deleteSyncChanges, readSyncChanges, syncHistoryEnabled, historyRetention, maximumHistoryLimit, setHistoryRetention, syncHistoryWriteFailed } from './sync-change-history'
import { issueCode, issueSettingLabel, issueTitle, issueKinds, type SyncIssueKind } from './sync-outcome'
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

type Result = ReturnType<typeof historyResult>
type Column = 'number' | 'day' | 'first' | 'file' | 'action' | 'result'
type Filters = Map<Column, Set<string>>
interface Entry {
    row: SyncHistoryRow
    values: Record<Column, string>
    timestamp: string
    time: string
    search: string
}

function accepts(entry: Entry, filters: Filters, except?: Column): boolean {
    for (const [key, values] of filters) {
        if (key !== except && values.size && !values.has(entry.values[key])) return false
    }
    return true
}

function checkbox(label: HTMLElement, description: string, value: boolean): HTMLInputElement {
    const input = label.createEl('input', { attr: { type: 'checkbox', 'aria-label': description } })
    input.checked = value
    return input
}

/** Edit a draft. Escape or closing the filter leaves the visible rows untouched. */
class HistoryColumnFilter extends Modal {
    constructor(plugin: MyPlugin, private t: UiText, private keys: Column[], private labels: Record<Column, string>,
        private entries: readonly Entry[], private filters: Filters, private oldest: boolean,
        private apply: (draft: Filters, oldest: boolean) => void) {
        super(plugin.app)
    }

    onOpen(): void {
        const { t, keys, contentEl: root } = this
        this.modalEl.classList.add('rudonium-log-filter', 'rudonium-modal-38rem')
        this.titleEl.setText(keys.map(key => this.labels[key]).join(' · '))
        installModalLayout(this, t)
        const draft: Filters = new Map(Array.from(this.filters, ([key, set]) => [key, new Set(set)] as const))
        let key = keys[0], max = 80
        if (key === 'day' || key === 'number') {
            const order = root.createEl('select', { attr: { 'aria-label': t('Order', 'Порядок записей') } })
            order.createEl('option', { value: 'new', text: t('Newest first', 'Сначала новые') })
            order.createEl('option', { value: 'old', text: t('Oldest first', 'Сначала старые') })
            order.value = this.oldest ? 'old' : 'new'
            order.onchange = () => { this.oldest = order.value === 'old' }
        }
        const tabs = root.createDiv({ cls: 'rudonium-log-tabs' })
        tabs.hidden = keys.length < 2
        const search = root.createEl('input', { attr: { type: 'search', placeholder: t('Find value…', 'Поиск значения…'),
            'aria-label': t('Find value', 'Найти значение') } })
        const choices = root.createDiv({ cls: 'rudonium-log-choices' })
        const draw = () => {
            choices.empty()
            const values = draft.get(key) ?? new Set<string>()
            draft.set(key, values)
            const q = search.value.toLocaleLowerCase().trim()
            const counts = new Map<string, number>()
            for (const entry of this.entries) {
                if (!accepts(entry, draft, key)) continue
                const value = entry.values[key]
                counts.set(value, (counts.get(value) ?? 0) + 1)
            }
            // Keep selected options removable even when another filter rules them out.
            for (const value of values) if (!counts.has(value)) counts.set(value, 0)
            let n = 0
            for (const [value, count] of counts) {
                if (!value.toLocaleLowerCase().includes(q)) continue
                if (++n > max) break
                const label = choices.createEl('label')
                const input = checkbox(label, value, values.has(value))
                label.createSpan({ text: value })
                label.createEl('small', { text: String(count) })
                input.onchange = () => { if (input.checked) values.add(value); else values.delete(value) }
            }
            if (!n) choices.createEl('p', { text: t('Nothing found.', 'Ничего не найдено.') })
            if (n > max) choices.createEl('button', { text: t('Show more', 'Показать ещё') }).onclick = () => { max += 80; draw() }
        }
        const buttons = keys.map(k => {
            const b = tabs.createEl('button', { text: this.labels[k], attr: { 'aria-pressed': String(key === k) } })
            b.onclick = () => {
                key = k
                buttons.forEach(el => el.setAttribute('aria-pressed', String(el === b)))
                max = 80
                search.value = ''
                draw()
            }
            return b
        })
        search.oninput = () => { max = 80; draw() }
        draw()
        const footer = root.createDiv({ cls: ['modal-button-container', 'rudonium-dialog-footer'] })
        footer.createEl('button', { text: t('Clear', 'Очистить') }).onclick = () => {
            draft.delete(key)
            search.value = ''
            draw()
        }
        footer.createEl('button', { text: t('Apply', 'Применить'), cls: 'mod-cta' }).onclick = () => {
            this.close()
            this.apply(draft, this.oldest)
        }
        footer.createEl('button', { text: t('Cancel', 'Отмена'), attr: { 'data-rudonium-close-action': 'true' } }).onclick = () => this.close()
    }

    onClose(): void { this.contentEl.empty() }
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
    private columns: Filters = new Map()
    private oldest = false
    private redraw?: () => void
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
        this.modalEl.classList.add('rudonium-history-window', 'rudonium-journal-window', 'rudonium-audit-window', 'rudonium-modal-50rem')
        this.titleEl.setText(this.t('Sync history', 'Журнал синхронизации'))
        this.preference(this.titleEl.createEl('label', { cls: 'rudonium-log-first' }), 'SYNC_HISTORY_SHOW_FIRST',
            this.t('Show first field', 'Показывать первое поле'), false)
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
        this.redraw = undefined
        this.rows = []
        dialogs.delete(this.plugin)
        this.stopAudio()
        this.contentEl.empty()
    }

    private stopAudio(): void {
        for (const player of Array.from(this.contentEl.querySelectorAll?.('audio') ?? [])) player.pause()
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
        this.redraw = undefined
        this.stopAudio()
        root.empty()
        if (!syncHistoryEnabled(this.plugin)) {
            root.createDiv({ cls: 'rudonium-audit-context', text: t('Recording is off.', 'Запись журнала выключена.') })
        }
        if (readError || syncHistoryWriteFailed(this.plugin)) root.createEl('p', { attr: { role: 'alert' }, text: readError
            ? t('Could not read the history file.', 'Не удалось прочитать журнал.')
            : t('Some operations could not be saved to the history during this session.',
                'Некоторые операции в этом сеансе не удалось сохранить в журнале.') })

        const tabs = root.createDiv({ cls: 'rudonium-log-tabs', attr: { role: 'group', 'aria-label': t('Result', 'Результат') } })
        const filters = root.createDiv({ cls: ['rudonium-history-filters', 'rudonium-journal-filters'] })
        const advanced = root.createEl('details', { cls: 'rudonium-history-disclosure' })
        tabs.hidden = advanced.hidden = !this.rows.length
        advanced.open = this.advancedOpen
        advanced.ontoggle = () => { this.advancedOpen = advanced.open }
        const filterSummary = advanced.createEl('summary')
        const fields = advanced.createDiv({ cls: 'rudonium-history-extra-filters' })
        const applied = root.createDiv({ cls: 'rudonium-log-applied' })
        const chips = applied.createDiv()
        const shown = applied.createSpan({ cls: 'rudonium-audit-meta', attr: { role: 'status' } })
        const list = root.createDiv({ cls: ['rudonium-history-list', 'rudonium-journal-results'] })
        const preferences = root.createEl('details', { cls: 'rudonium-history-disclosure' })
        preferences.open = focus === 'retention' || this.storageOpen
        preferences.ontoggle = () => { this.storageOpen = preferences.open }
        preferences.createEl('summary', { text: t('History storage', 'Хранение журнала') })
        const storage = preferences.createEl('fieldset', { cls: 'rudonium-history-storage', attr: { 'aria-label': t('History storage', 'Хранение журнала') } })
        const progress = storage.createDiv({ attr: { role: 'status' } })
        const addRefresh = (container: HTMLElement) => {
            const refresh = container.createEl('button', { text: t('Refresh', 'Обновить') })
            refresh.onclick = () => { if (!this.changing) void this.reload('refresh') }
            if (focus === 'refresh') refresh.focus({ preventScroll: true })
        }
        if (this.rows.length || readError || syncHistoryWriteFailed(this.plugin)) {
            const clear = storage.createEl('button', { cls: 'rudonium-caution-action', text: t('Clear history', 'Очистить журнал') })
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
        const saveFirstLabel = storage.createEl('label')
        this.preference(saveFirstLabel, 'SYNC_HISTORY_SAVE_FIRST', t('Save first-field excerpts', 'Сохранять текст первого поля'), true)
        storage.createEl('p', { cls: 'rudonium-audit-note', text: t('Up to 100 characters for new entries. Change details are stored separately.',
            'До 100 символов для новых записей. Сведения о правках хранятся отдельно.') })
        if (!this.rows.length) {
            addRefresh(filters)
            if (!readError) list.createEl('p', { text: t('No recorded operations yet.', 'Записанных операций пока нет.') })
            this.addExit()
            return
        }
        storage.createEl('p', { cls: 'rudonium-audit-note', text: t('Older large entries may retain a summary only.',
            'Для старых объёмных записей может сохраняться только сводка.') })
        const search = filters.createEl('label').createEl('input', {
            attr: { type: 'search', 'aria-label': t('Search', 'Поиск'), placeholder: t('Note ID, file, field…', 'Поиск по файлу, ID или полю…') },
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
        const outcome = filter(fields, t('Result', 'Результат'), {
            success: t('Successful changes', 'Успешные изменения'), conflicts: t('Conflicting edits', 'Конфликты правок'), problems: t('All errors', 'Все ошибки'),
            skip: t('Skipped', 'Пропуски'), unknown: t('Unconfirmed', 'Без подтверждения'), check: t('Checks', 'Проверки'),
        }, this.outcome, t('All results', 'Все результаты'))
        const issueLabels = Object.fromEntries((Object.keys(issueKinds) as SyncIssueKind[]).map(key => [key, issueSettingLabel(key, t)]))
        const issue = filter(fields, t('Error code', 'Код ошибки'), { ...Object.fromEntries(Object.entries(issueLabels).filter(([key]) => key !== 'collision')),
            unnumbered: t('Without a code', 'Без кода') }, this.issue, t('All codes', 'Все коды'))
        const mode = filter(fields, t('Mode', 'Режим'), modeLabels, this.mode)
        const direction = filter(fields, t('Direction', 'Направление'), directionLabels, this.direction)
        addRefresh(filters)
        const actions = actionLabels(t)
        const locale = t('en', 'ru')
        const date = new Intl.DateTimeFormat(locale, { dateStyle: 'short', timeStyle: 'medium' })
        const dates = new Intl.DateTimeFormat(locale, { dateStyle: 'short' })
        const time = new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' })
        const labels: Record<Column, string> = {
            number: '№', day: t('Time', 'Время'), first: t('First field', 'Первое поле'),
            action: t('Operation', 'Операция'), file: t('File', 'Файл'), result: t('Result', 'Результат'),
        }
        const results: Record<Result, string> = {
            success: t('Successful', 'Успешно'), error: t('Error', 'Ошибка'), unknown: t('Unconfirmed', 'Без подтверждения'),
            conflict: t('Conflict', 'Конфликт'), skip: t('Skipped', 'Пропущено'), check: t('Checked', 'Проверено'),
        }
        const tabNames = { ...results, error: t('Errors', 'Ошибки'), conflict: t('Conflicts', 'Конфликты'), check: t('Checks', 'Проверки') }
        const entries: Entry[] = this.rows.map((row, i) => {
            const at = new Date(row.at)
            const result = results[historyResult(row)]
            const action = row.issueKind ? issueTitle(row.issueKind, t) : row.action === 'media' && row.direction === 'local'
                ? t('Attachment restored', 'Вложение восстановлено') : row.action === 'media' && row.direction === 'to-obsidian'
                ? t('Attachment received', 'Вложение получено') : actions[row.action]
            const timestamp = date.format(at)
            const values = { number: String(this.rows.length - i), day: dates.format(at), first: row.firstField || '—',
                file: row.path || '—', result, action }
            const search = [timestamp, ...Object.values(values), row.noteId, row.title, row.profile, row.audioPath,
                row.issueKind && issueLabels[row.issueKind], row.detail, ...(row.fields ?? []).map(field => field.name)]
                .filter(Boolean).join(' ').toLocaleLowerCase()
            return { row, values, timestamp, time: time.format(at), search }
        })
        const selected = new Set<SyncHistoryRow>()
        const expanded = new Set<SyncHistoryRow>()
        const footer = this.addExit()
        const selection = footer.createDiv({ cls: 'rudonium-log-selection' })
        const selectedLabel = selection.createEl('strong')
        const deselect = selection.createEl('button', { text: t('Clear selection', 'Снять выделение') })
        const remove = selection.createEl('button', { cls: 'rudonium-caution-action', text: t('Delete from history', 'Удалить из журнала') })
        const reset = filters.createEl('button', { text: t('Reset', 'Сбросить') })
        const tabButtons = new Map<Result | 'all', { button: HTMLButtonElement; number: HTMLElement }>()
        for (const key of ['all', 'success', 'error', 'unknown', 'conflict', 'skip', 'check'] as const) {
            const button = tabs.createEl('button', { text: key === 'all' ? t('All', 'Все') : tabNames[key] })
            const number = button.createSpan()
            tabButtons.set(key, { button, number })
            button.onclick = () => {
                const keys = this.columns.get('result') ?? new Set<string>()
                if (key === 'all') keys.clear()
                else if (keys.has(results[key])) keys.delete(results[key])
                else keys.add(results[key])
                this.columns.set('result', keys)
                this.outcome = outcome.value = ''
                this.limit = 40
                draw()
            }
        }
        const draw = () => {
            this.stopAudio()
            list.empty()
            chips.empty()
            const active = [this.issue, this.mode, this.direction, this.outcome].filter(Boolean).length
            filterSummary.setText(t('More filters', 'Дополнительные фильтры') + (active ? ' · ' + active : ''))
            const query = this.query.trim().toLocaleLowerCase()
            const pool = entries.filter(({ row, search }) => matchesHistoryResult(row, '', this.issue) &&
                (!this.mode || row.mode === this.mode) && (!this.direction || row.direction === this.direction) &&
                (!query || search.includes(query)))
            const totals = { all: 0, success: 0, error: 0, unknown: 0, conflict: 0, skip: 0, check: 0 }
            for (const entry of pool) if (accepts(entry, this.columns, 'result')) {
                totals.all++
                totals[historyResult(entry.row)]++
            }
            const picks = this.columns.get('result')
            for (const [key, { button, number }] of tabButtons) {
                button.hidden = key === 'check' && !totals.check && !picks?.has(results.check)
                number.setText(String(totals[key]))
                button.setAttribute('aria-pressed', String(!this.outcome && (key === 'all' ? !picks?.size : !!picks?.has(results[key]))))
            }
            for (const [key, values] of this.columns) {
                if (!values.size || key === 'result') continue
                const value = values.size > 1 ? String(values.size) : [...values][0]
                const text = labels[key] + ' · ' + value
                const chip = chips.createEl('button', { text: text + ' ×', attr: { title: text,
                    'aria-label': t('Remove filter ', 'Убрать фильтр ') + text } })
                chip.onclick = () => { this.columns.delete(key); this.limit = 40; draw() }
            }
            reset.hidden = !active && !query && !this.oldest && !Array.from(this.columns.values()).some(set => set.size)
            const matches = pool.filter(entry => accepts(entry, this.columns) && matchesHistoryResult(entry.row, this.outcome, ''))
            if (this.oldest) matches.reverse()
            const visible = matches.slice(0, this.limit)
            const count = visible.length
            const shownRows = new Set(visible.map(e => e.row))
            for (const row of selected) if (!shownRows.has(row)) selected.delete(row)
            shown.setText(t(`Showing ${count} of ${matches.length}`, `Показано ${count} из ${matches.length}`))
            const showFirst = this.plugin.settings.SYNC_HISTORY_SHOW_FIRST === true
            const wrap = list.createDiv({ cls: 'rudonium-log-wrap' })
            const table = wrap.createEl('table', { cls: 'rudonium-log-table', attr: { 'aria-label': t('Sync history', 'Журнал синхронизации') } })
            const head = table.createEl('thead').createEl('tr')
            const chooseAll = checkbox(head.createEl('th', { cls: 'rl-select' }), t('Select visible rows', 'Выбрать видимые строки'), false)
            chooseAll.disabled = !count
            const selectionState = () => {
                chooseAll.checked = !!count && selected.size === count
                chooseAll.indeterminate = !!selected.size && !chooseAll.checked
                selection.hidden = !selected.size
                selectedLabel.setText(t('Selected ', 'Выбрано ') + selected.size + t(' of ', ' из ') + count)
            }
            selectionState()
            chooseAll.onchange = () => {
                if (chooseAll.checked) shownRows.forEach(row => selected.add(row))
                else selected.clear()
                draw()
            }
            const column = (keys: Column[], title: string) => {
                const key = keys[0]
                const sorted = key === 'day' ? (this.oldest ? ' ↑' : ' ↓') : ' ⌄'
                const cell = head.createEl('th', { cls: 'rl-' + key, attr: { scope: 'col' } })
                if (key === 'day') cell.setAttribute('aria-sort', this.oldest ? 'ascending' : 'descending')
                const button = cell.createEl('button', { text: title + sorted, attr: { 'aria-haspopup': 'dialog',
                    'data-filtered': String(keys.some(k => this.columns.get(k)?.size)), 'aria-label': t('Filter by ', 'Фильтр по столбцу ') + title } })
                button.onclick = () => {
                    new HistoryColumnFilter(this.plugin, t, keys, labels, pool, this.columns, this.oldest, (newFilters, oldest) => {
                        if (this.closed || this.redraw !== draw) return
                        this.columns = newFilters
                        this.oldest = oldest
                        if (key === 'result') this.outcome = outcome.value = ''
                        this.limit = 40
                        draw()
                    }).open()
                }
            }
            column(['number'], labels.number)
            column(['day'], labels.day)
            if (showFirst) column(['first'], labels.first)
            column(['file', 'action'], t('Operation and file', 'Операция и файл'))
            column(['result'], labels.result)
            if (!count) list.createDiv({ cls: 'rudonium-audit-note', text: t('No matching operations.', 'Подходящих операций нет.') })
            for (const { row, values, timestamp, time: clock } of visible) {
                const entry = table.createEl('tbody')
                const line = entry.createEl('tr', { cls: 'rl-entry' })
                const choose = checkbox(line.createEl('td'), t('Select row ', 'Выбрать строку ') + values.number, selected.has(row))
                const highlight = () => line.setAttribute('data-highlighted', String(choose.checked || expanded.has(row)))
                highlight()
                choose.onchange = () => {
                    if (choose.checked) selected.add(row)
                    else selected.delete(row)
                    highlight()
                    selectionState()
                }
                line.createEl('td', { text: values.number, cls: 'rl-number' })
                const at = line.createEl('td', { cls: 'rl-day' })
                at.createEl('time', { text: clock, attr: { datetime: row.at, 'aria-label': timestamp } })
                at.createEl('small', { text: values.day })
                if (showFirst) line.createEl('td', { cls: 'rl-first' }).createEl('strong', {
                    text: values.first, attr: { title: values.first, dir: 'auto' }, cls: 'rl-ellipsis' })
                const operation = line.createEl('td')
                operation.createSpan({ text: values.action, cls: 'rl-ellipsis', attr: { title: values.action } })
                const id = 'rudonium-history-detail-' + (++nextHistoryDetailId)
                const identity = row.path || row.title || (row.noteId ? `ID ${row.noteId}` : row.profile)
                const details = operation.createEl('button', { text: identity || t('Details', 'Подробности'),
                    cls: ['rl-ellipsis', 'rl-detail'],
                    attr: { type: 'button', 'aria-expanded': String(expanded.has(row)), 'aria-controls': id,
                        title: identity || '', 'aria-label': [t('Details', 'Подробности'), identity, row.noteId, timestamp].filter(Boolean).join(' · ') } })
                const result = historyResult(row)
                const state = line.createEl('td', { cls: 'rl-result' })
                state.createSpan({ cls: 'rudonium-journal-state', text: values.result, attr: { 'data-result': result } })
                const arrow = state.createSpan({ text: expanded.has(row) ? '⌄' : '›', attr: { 'aria-hidden': 'true' } })
                const extra = entry.createEl('tr', { attr: { id }, cls: 'rl-extra' })
                extra.hidden = !expanded.has(row)
                const item = extra.createEl('td', { cls: 'rudonium-journal-body', attr: { colspan: showFirst ? '6' : '5' } })
                const toggle = () => {
                    extra.hidden = !extra.hidden
                    if (extra.hidden) expanded.delete(row)
                    else expanded.add(row)
                    highlight()
                    details.setAttribute('aria-expanded', String(!extra.hidden))
                    arrow.setText(extra.hidden ? '›' : '⌄')
                    if (extra.hidden && row.audioPath) item.querySelector?.('audio')?.pause()
                }
                details.onclick = e => { e?.stopPropagation(); toggle() }
                line.onclick = e => {
                    if (!(e.target as HTMLElement).closest('td:first-child, button')) toggle()
                }
                if (showFirst && row.firstField) item.createEl('p', { text: row.firstField, cls: 'rl-excerpt', attr: { dir: 'auto' } })
                if (row.issueKind) renderIssueCode(item, issueCode(row.issueKind), t)
                if (row.audioPath && safeAudioPath(row.audioPath)) {
                    const path = row.audioPath
                    const file = this.app.vault.getAbstractFileByPath(path)
                    item.createEl('p', { text: path })
                    if (file instanceof TFile && file.path === path && isAudioFile(path)) {
                        const player = item.createEl('audio', { attr: { controls: 'controls', preload: 'none', 'aria-label': file.name } })
                        player.src = this.app.vault.getResourcePath(file)
                    }
                }
                if (row.issueKind) item.createEl('strong', { text: [result === 'conflict' ? undefined : actions[row.action],
                    issueLabels[row.issueKind]].filter(Boolean).join(' · ') })
                item.createEl('p', { cls: 'rudonium-audit-meta', text: [timestamp, modeLabels[row.mode], directionLabels[row.direction],
                    row.profile, row.path, row.title, row.noteId && `ID ${row.noteId}`].filter(Boolean).join(' · ') })
                if (row.detail) item.createEl('p', { text: row.detail })
                const links = item.createDiv({ cls: 'rudonium-log-applied' })
                const navigate = (label: string, action: () => Promise<void>) => {
                    const button = links.createEl('button', { text: label })
                    button.onclick = async () => {
                        if (this.closed || this.changing || button.disabled) return
                        button.disabled = true
                        try { await action() }
                        catch (error) {
                            if (!this.closed) item.createEl('p', { attr: { role: 'alert' }, text: uiDiagnostic(error, t) })
                        } finally { button.disabled = false }
                    }
                }
                if (/\.md$/iu.test(row.path) && !row.compact) navigate(t('Open in Obsidian', 'Открыть в Obsidian'), () =>
                    openAuditSource(this.app, { path: row.path }, { modal: this, isClosed: () => this.closed }, t, this.plugin.settings.Syntax))
                if (row.noteId && row.profile && row.action !== 'delete') navigate(t('Open in Anki', 'Открыть в Anki'), () =>
                    openAuditAnkiNote(row.noteId!, { active: row.profile! }, t))
                if (result !== 'success' && result !== 'check') navigate(t('Open audit', 'Открыть аудит'), async () => {
                    this.close()
                    this.plugin.openHistoryAudit()
                })
                for (const field of row.fields ?? []) {
                    const section = item.createEl('section', { cls: 'rudonium-journal-field' })
                    section.createEl('strong', { text: field.name })
                    const comparison = section.createDiv({ cls: 'rudonium-journal-compare' })
                    for (const [label, value] of [[t('Before', 'Было'), field.before], [t('After', 'Стало'), field.after]] as const) {
                        const side = comparison.createDiv()
                        side.createDiv({ cls: 'rudonium-audit-meta', text: label })
                        side.createEl('pre', { cls: 'rudonium-pre-wrap', text: value === undefined
                            ? t('(Not recorded)', '(Нет данных)') : value || t('(Empty)', '(Пусто)') })
                    }
                }
                const unavailable = undoUnavailable(row, t)
                if (unavailable) item.createEl('p', { text: unavailable, cls: 'setting-item-description' })
                else {
                    const label = row.undoState === 'pending' ? t('Check and finish undo', 'Проверить и завершить отмену')
                        : t('Undo change', 'Откатить изменение')
                    const undo = item.createEl('button', { text: label, cls: 'rudonium-journal-review',
                        attr: { type: 'button', 'aria-label': [label, identity, row.noteId, timestamp].filter(Boolean).join(' · ') } })
                    undo.onclick = async () => {
                        if (this.closed || this.changing) return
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
            if (this.limit < matches.length) list.createEl('button', { cls: 'rudonium-journal-more', text: t('Show more', 'Показать ещё') })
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
        deselect.onclick = () => { selected.clear(); draw() }
        remove.onclick = async () => {
            if (this.closed || this.changing || !selected.size) return
            const targets = [...selected]
            this.changing = true
            this.generation++
            try {
                const approved = await confirmDialog(this.app, t, {
                    title: t('Delete selected history entries?', 'Удалить выбранные записи журнала?'),
                    message: t(`Selected operations: ${targets.length}. Notes and files will stay unchanged.`,
                        `Выбрано операций: ${targets.length}. Карточки и файлы останутся без изменений.`),
                    accept: t('Delete entries', 'Удалить записи'), cancel: t('Cancel', 'Отмена'), destructive: true,
                    signal: this.abort.signal,
                })
                if (!approved || this.closed) return
                this.setWriting(true)
                remove.disabled = true
                await deleteSyncChanges(this.plugin, targets)
                if (!this.closed) await this.reload('refresh')
            } catch (error) {
                // The latest revision may already be durable if updating the fallback slot failed.
                // Read back both slots before accepting another selection from this dialog.
                if (!this.closed && this.writing) await this.reload('refresh')
                if (!this.closed) root.createEl('p', { attr: { role: 'alert' }, text: uiDiagnostic(error, t) })
            } finally {
                this.setWriting(false)
                this.changing = remove.disabled = false
                if (!this.closed && remove.isConnected) remove.focus({ preventScroll: true })
            }
        }
        reset.onclick = () => {
            this.columns.clear()
            this.oldest = false
            search.value = mode.value = direction.value = outcome.value = issue.value = ''
            selected.clear()
            update()
        }
        search.oninput = mode.onchange = direction.onchange = issue.onchange = update
        outcome.onchange = () => { this.columns.delete('result'); update() }
        this.redraw = draw
        draw()
    }

    private preference(label: HTMLElement, key: 'SYNC_HISTORY_SHOW_FIRST' | 'SYNC_HISTORY_SAVE_FIRST', text: string, defaultValue: boolean): void {
        const input = checkbox(label, text, this.plugin.settings[key] ?? defaultValue)
        label.createSpan({ text })
        input.onchange = async () => {
            const previous = this.plugin.settings[key]
            if (this.changing) { input.checked = previous ?? defaultValue; return }
            this.changing = input.disabled = true
            this.setWriting(true)
            try {
                this.plugin.settings[key] = input.checked
                await this.plugin.saveAllData()
            } catch (error) {
                this.plugin.settings[key] = previous
                input.checked = previous ?? defaultValue
                if (!this.closed) this.contentEl.createEl('p', { attr: { role: 'alert' }, text: uiDiagnostic(error, this.t) })
            } finally {
                this.changing = input.disabled = false
                this.setWriting(false)
                if (!this.closed) this.redraw?.()
            }
        }
    }

    private addExit(): HTMLElement {
        const footer = this.contentEl.createDiv({ cls: ['modal-button-container', 'rudonium-dialog-footer'] })
        this.exit = footer.createEl('button', { text: this.t('Close', 'Закрыть'), attr: { 'data-rudonium-close-action': 'true' } })
        this.exit.disabled = this.writing
        this.exit.onclick = () => this.close()
        return footer
    }
}

export function openSyncChangeHistory(plugin: MyPlugin): void {
    if (dialogs.has(plugin)) return
    const dialog = new SyncChangeHistoryModal(plugin)
    dialogs.set(plugin, dialog)
    dialog.open()
}
