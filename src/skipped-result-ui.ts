// SPDX-License-Identifier: GPL-3.0-only
import { Notice } from 'obsidian'
import type MyPlugin from '../main'
import { uiDiagnostic, type UiText } from './interface-language'
import { installModalLayout } from './modal-layout'
import { ReviewModal } from './obsidian-navigation'
import { withFastScanReadLock } from './scan-state'
import { openAuditAnkiNote, openAuditSource } from './sync-difference-ui'
import { enabledSkipTypesLabel, issueCode, issueSettingLabel, issueTitle, onIssuePreferencesChange,
    setIssuePreference, skippedNotes, skipsIssue, type SyncIssueKind } from './sync-outcome'
import type { SkippedResultDisplay } from './status-notice'
import type { SkippedRun, SkippedRunRecord } from './skipped-run'

const ruPlural = new Intl.PluralRules('ru')
const pageSize = 25

function notesLabel(count: number, t: UiText): string {
    const form = ruPlural.select(count)
    return t(count + (count === 1 ? ' note' : ' notes'), count + ' ' + (form === 'one' ? 'запись' : form === 'few' ? 'записи' : 'записей'))
}

// A note can occur in two groups. Each group links to its own rows; the full list shows it once.
class RunIndex {
    readonly groups: [SyncIssueKind, SkippedRunRecord[]][]
    readonly all: SkippedRunRecord[]
    readonly causes = new Map<string, SyncIssueKind[]>()

    constructor(run: SkippedRun) {
        const byKind = new Map<SyncIssueKind, SkippedRunRecord[]>()
        const unique = new Map<string, SkippedRunRecord>()
        for (const record of run.records) {
            let kinds = this.causes.get(record.key)
            if (!kinds) {
                this.causes.set(record.key, kinds = [])
            }
            const first = unique.get(record.key)
            if (!first || (!first.path && record.path)) unique.set(record.key, record)
            if (kinds.includes(record.kind)) continue
            kinds.push(record.kind)
            let group = byKind.get(record.kind)
            if (!group) byKind.set(record.kind, group = [])
            group.push(record)
        }
        this.all = [...unique.values()].sort((a, b) => (issueCode(a.kind) ?? Number.MAX_SAFE_INTEGER) - (issueCode(b.kind) ?? Number.MAX_SAFE_INTEGER))
        this.groups = [...byKind].sort(([a], [b]) => (issueCode(a) ?? Number.MAX_SAFE_INTEGER) - (issueCode(b) ?? Number.MAX_SAFE_INTEGER))
    }
}

class SkippedRecordsModal extends ReviewModal {
    private page = 0
    private selector!: HTMLSelectElement
    private rows!: HTMLElement
    private nav!: HTMLElement
    private closed = false

    constructor(private plugin: MyPlugin, private index: RunIndex, private run: SkippedRun,
        private filter: SyncIssueKind | undefined, private t: UiText, private done: () => void) {
        super(plugin.app)
    }

    onOpen(): void {
        if (this.resumingReview) return
        const { t, contentEl } = this
        this.titleEl.setText(t('Skipped notes', 'Пропущенные записи'))
        const context = contentEl.createDiv({ cls: 'rudonium-audit-context' })
        if (this.run.profile) context.createSpan({ text: t('Anki profile · ', 'Профиль Anki · ') + this.run.profile, cls: 'rudonium-wrap-anywhere' })
        const filter = context.createEl('select', { cls: 'rudonium-run-filter', attr: { 'aria-label': t('Reason for skipping', 'Причина пропуска') } })
        filter.createEl('option', { text: t('All reasons', 'Все причины') + ' (' + this.index.all.length + ')', value: '' })
        for (const [kind, records] of this.index.groups) {
            filter.createEl('option', { text: issueSettingLabel(kind, t) + ' · ' + records.length, value: kind })
        }
        this.selector = filter
        filter.value = this.filter ?? ''
        filter.onchange = () => {
            this.selectCause(this.index.groups.find(([kind]) => kind === filter.value)?.[0])
        }
        this.rows = contentEl.createDiv({ cls: ['rudonium-run-records', 'rudonium-audit-groups'] })
        this.nav = contentEl.createDiv({ cls: 'rudonium-run-pages' })
        const footer = contentEl.createDiv({ cls: ['modal-button-container', 'rudonium-dialog-footer'] })
        const back = footer.createEl('button', { text: t('Back to sync result', 'К результату синхронизации'),
            cls: 'mod-cta', attr: { type: 'button', 'data-rudonium-close-action': 'true' } })
        back.onclick = () => this.close()
        this.renderPage()
        installModalLayout(this, t)
    }

    private selectCause(kind?: SyncIssueKind): void {
        this.filter = kind
        this.selector.value = kind ?? ''
        this.page = 0
        this.renderPage()
        this.contentEl.scrollTop = 0
        if (this.dock) this.dock.contentEl.scrollTop = 0
    }

    async showCause(kind?: SyncIssueKind): Promise<void> {
        this.selectCause(kind)
        const dock = this.dock
        if (dock) await this.app.workspace.revealLeaf(dock.leaf)
        if (!this.closed && this.filter === kind && this.dock === dock) this.selector.focus({ preventScroll: true })
    }

    private renderPage(): void {
        this.rows.empty()
        this.nav.empty()
        const entries = this.filter ? this.index.groups.find(([kind]) => kind === this.filter)?.[1] ?? [] : this.index.all
        const start = this.page * pageSize
        // Page the unique entries before grouping. One note may have more than one cause.
        const page = entries.slice(start, start + pageSize)
        let offset = start
        for (const [kind] of this.index.groups) {
            const records = page.filter(record => record.kind === kind)
            if (!records.length) continue
            const group = this.rows.createEl('details', { cls: 'rudonium-audit-section' })
            group.open = true
            const heading = group.createEl('summary')
            heading.createSpan({ text: issueTitle(kind, this.t) })
            heading.createSpan({ cls: 'rudonium-audit-count', text: notesLabel(records.length, this.t) })
            const list = group.createEl('ol', { attr: { start: String(offset + 1) } })
            for (const record of records) this.renderRecord(list.createEl('li'), record)
            offset += records.length
        }
        if (entries.length <= pageSize) return
        const turn = (step: number, label: string, disabled: boolean) => {
            const button = this.nav.createEl('button', { text: label, attr: { type: 'button' } })
            button.disabled = disabled
            button.onclick = () => {
                this.page += step
                this.renderPage()
                this.contentEl.scrollTop = 0
                if (this.dock) this.dock.contentEl.scrollTop = 0
                this.selector.focus({ preventScroll: true })
            }
        }
        turn(-1, this.t('Previous page', 'Предыдущая страница'), start === 0)
        this.nav.createSpan({ text: `${start + 1}–${Math.min(start + pageSize, entries.length)} / ${entries.length}` })
        turn(1, this.t('Next page', 'Следующая страница'), start + pageSize >= entries.length)
    }

    private renderRecord(item: HTMLElement, record: SkippedRunRecord): void {
        const { id, deck, label } = record
        const profile = this.run.profile
        const row = item.createDiv({ cls: 'rudonium-audit-line' })
        if (record.path) this.sourceLink(row, record)
        if (id !== undefined) {
            row.createSpan({ text: 'ID ' + id, cls: 'rudonium-run-meta' })
            if (!record.path && profile) {
                const open = row.createEl('button', { text: this.t('Open in Anki', 'Открыть в Anki'), attr: { type: 'button' } })
                open.onclick = () => { void openAuditAnkiNote(id, { active: profile }, this.t)
                    .catch(error => new Notice(uiDiagnostic(error, this.t))) }
            }
        }
        if (deck) row.createSpan({ text: this.t('Deck · ', 'Колода · ') + deck, cls: 'rudonium-run-meta' })
        if (label) item.createDiv({ text: label })
        const causes = this.index.causes.get(record.key)
        if (!this.filter && causes && causes.length > 1) {
            item.createDiv({ text: causes.map(kind => issueSettingLabel(kind, this.t)).join(' · '), cls: 'rudonium-run-meta' })
        }
    }

    private sourceLink(item: HTMLElement, record: SkippedRunRecord): void {
        const path = record.path
        const line = record.line
        const link = item.createEl('a', { text: path + (line ? this.t(', line ', ', строка ') + line : ''), href: '#' })
        link.onclick = event => {
            event.preventDefault()
            const origin = { modal: this, isClosed: () => this.closed, returnAction: {
                label: this.t('Return to skipped notes', 'Вернуться к пропущенным записям'), trigger: link } }
            const markerLine = record.markerLine ?? (record.kind === 'marker' ? line : undefined)
            const source = { path, line, endLine: record.endLine, markerLine, id: markerLine ? record.id : undefined }
            void openAuditSource(this.app, source, origin, this.t, this.plugin.settings.Syntax)
                .catch(error => new Notice(uiDiagnostic(error, this.t)))
        }
    }

    protected releaseReview(): void {
        this.closed = true
        this.contentEl.empty()
        this.done()
    }
}

export function renderSkippedResult(plugin: MyPlugin, display: SkippedResultDisplay): () => void {
    const { run, message, t, content, actions, hold } = display
    const index = new RunIndex(run)
    const fallbackLine = skippedNotes(run.total, t, true)
    const plainLine = skippedNotes(run.total, t)
    const detail = message.split('\n').filter(line => line && line !== fallbackLine && line !== plainLine).join('\n')
    if (detail) content.createDiv({ text: detail, cls: 'rudonium-status-text' })
    content.createDiv({ text: plainLine.slice(0, -1) + ':', cls: 'rudonium-run-heading' })
    let modal: SkippedRecordsModal | undefined
    let returnFocus: HTMLElement | undefined
    let disposed = false
    let menuOpen = false
    let saving = false
    const holdWhileReading = () => hold(menuOpen || saving || !!modal)
    const inspect = (kind: SyncIssueKind | undefined, trigger: HTMLElement) => {
        if (disposed) return
        returnFocus = trigger
        if (modal) {
            void modal.showCause(kind).catch(error => { if (!disposed) new Notice(uiDiagnostic(error, t)) })
            return
        }
        modal = new SkippedRecordsModal(plugin, index, run, kind, t, () => {
            modal = undefined
            if (disposed) return
            holdWhileReading()
            if (returnFocus?.isConnected) returnFocus.focus({ preventScroll: true })
        })
        holdWhileReading()
        modal.open()
    }
    const list = content.createEl('ul', { cls: 'rudonium-run-causes' })
    for (const [kind, records] of index.groups) {
        const row = list.createEl('li').createEl('button', { attr: { type: 'button' } })
        row.createSpan({ text: issueSettingLabel(kind, t) })
        row.createSpan({ text: notesLabel(records.length, t), cls: 'rudonium-run-count' })
        row.createSpan({ text: '›', attr: { 'aria-hidden': 'true' } })
        row.onclick = () => inspect(kind, row)
    }
    const records = content.createEl('button', { cls: 'rudonium-run-all', text: t('View all skipped notes', 'Посмотреть все пропущенные записи'),
        attr: { type: 'button' } })
    records.onclick = () => inspect(undefined, records)

    const configure = actions.createEl('button', { cls: 'rudonium-run-configure',
        text: t('Configure notifications', 'Настроить уведомления'), attr: { type: 'button', 'aria-expanded': 'false' } })
    configure.createSpan({ text: ' ▾', attr: { 'aria-hidden': 'true' } })
    const menu = actions.createDiv({ cls: 'rudonium-run-preferences' })
    menu.hidden = true
    const header = menu.createDiv({ cls: 'rudonium-run-preferences-header' })
    header.createEl('strong', { text: t('Skip without prompting', 'Пропускать без уведомления') })
    const count = header.createSpan()
    const inputs = new Map<SyncIssueKind, HTMLInputElement>()
    const allButtons: HTMLButtonElement[] = []
    const refresh = () => {
        if (disposed) return
        count.setText(enabledSkipTypesLabel(plugin.settings, t))
        for (const [kind, input] of inputs) {
            input.checked = skipsIssue(plugin.settings, kind)
            input.disabled = saving
        }
        for (const button of allButtons) button.disabled = saving
    }
    const change = async (kind: SyncIssueKind | 'recordErrors', value: boolean) => {
        if (saving || disposed) return
        saving = true
        holdWhileReading()
        refresh()
        try {
            await withFastScanReadLock(plugin, () => setIssuePreference(plugin.settings, kind, value, () => plugin.saveAllData()))
        } catch (error) {
            new Notice(uiDiagnostic(error, t))
        } finally {
            saving = false
            if (!disposed) { refresh(); holdWhileReading() }
        }
    }
    for (const [kind] of index.groups) {
        if (kind === 'collision') continue
        const row = menu.createEl('label', { cls: 'rudonium-run-pref' })
        row.createSpan({ text: issueSettingLabel(kind, t) })
        const toggle = row.createEl('input', { cls: 'rudonium-run-switch', type: 'checkbox', attr: { role: 'switch' } })
        inputs.set(kind, toggle)
        toggle.onchange = () => { void change(kind, toggle.checked) }
    }
    const bulk = menu.createDiv({ cls: 'rudonium-run-bulk' })
    bulk.createSpan({ text: t('All error types (codes 1–7)', 'Все типы ошибок (коды 1–7)') })
    for (const [value, label] of [[true, t('Enable all', 'Включить все')], [false, t('Disable all', 'Выключить все')]] as const) {
        const button = bulk.createEl('button', { text: label, attr: { type: 'button' } })
        button.onclick = () => { void change('recordErrors', value) }
        allButtons.push(button)
    }
    const showMenu = (open: boolean) => {
        menuOpen = open
        menu.hidden = !open
        configure.setAttribute('aria-expanded', String(open))
        refresh()
        holdWhileReading()
    }
    configure.onclick = () => showMenu(!menuOpen)
    menu.onkeydown = event => {
        if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); showMenu(false); configure.focus() }
    }
    const unsubscribe = onIssuePreferencesChange(plugin.settings, refresh)
    refresh()
    return () => { disposed = true; unsubscribe(); modal?.close() }
}
