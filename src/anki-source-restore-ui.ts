/*!
 * SPDX-License-Identifier: GPL-3.0-only
 * Rudonium Anki Toolkit, modified 2026-11-28. See NOTICE.md for component attribution and licenses.
 */
/**
 * Окно восстановления объединяет выбор места и редактор черновика. Подготовка плана и
 * окончательная проверка сохранённого файла находятся в anki-source-restore.
 */
import { FuzzySuggestModal, Modal, Notice } from 'obsidian'
import type { TFile } from 'obsidian'
import type MyPlugin from '../main'
import { AnkiSourceRestoreError, commitAnkiSourceRestore, prepareAnkiSourceRestore, restoreFileText, restoreInsertionContext } from './anki-source-restore'
import type { AnkiSourceRestorePlan } from './anki-source-restore'
import { openAuditAnkiNote, openAuditSource } from './sync-difference-ui'
import { syncAuditDeckKey } from './sync-audit'
import { isSyncAuditReportPath } from './sync-profiles'
import { uiDiagnostic, uiFor } from './interface-language'
import { installModalLayout } from './modal-layout'
import { configuredModels, readRule } from './note-type-rules'
import { openNoteTypeRuleSettings } from './note-type-rule-ui'
import { addCopyButton } from './copy-block'

class RestoreFilePicker extends FuzzySuggestModal<TFile> {
    constructor(plugin: MyPlugin, private readonly suggested: readonly string[], private readonly choose: (file: TFile) => void) {
        super(plugin.app)
        this.setPlaceholder(uiFor(plugin.settings)('Find a Markdown file by name or folder…', 'Найти Markdown-файл по имени или папке…'))
    }

    getItems(): TFile[] {
        const preferred = new Set(this.suggested)
        return this.app.vault.getMarkdownFiles().filter(file => !isSyncAuditReportPath(file.path))
            .sort((a, b) => Number(preferred.has(b.path)) - Number(preferred.has(a.path)) || a.path.localeCompare(b.path))
    }

    getItemText(file: TFile): string { return file.path }
    onChooseItem(file: TFile): void { this.choose(file) }
}

/** Textareas implement scrolling, selection and keyboard navigation natively.
 * Both views show the same immutable source snapshot used by the commit check.
 * Index its LF-normalized line starts once; clicking line 5,000 needn't rescan
 * the first 4,999 lines, including when a file contains mixed line endings. */
function fileViewer(container: HTMLElement, plan: AnkiSourceRestorePlan, initial: number,
    t: ReturnType<typeof uiFor>, choose: (line: number) => void): (line: number) => void {
    const contents = restoreFileText(plan) ?? ''
    const starts = [0]
    for (let at = contents.indexOf('\n'); at >= 0; at = contents.indexOf('\n', at + 1)) starts.push(at + 1)
    const view = container.createEl('textarea', { cls: 'rudonium-restore-file-text', attr: {
        'aria-label': t('Destination file contents', 'Содержимое файла назначения'), readonly: 'readonly',
        spellcheck: 'false', wrap: 'off', rows: 7,
    } })
    view.value = contents
    const trackCursor = () => {
        const offset = view.selectionDirection === 'backward' ? view.selectionStart : view.selectionEnd
        let left = 0, right = starts.length
        while (left + 1 < right) {
            const middle = Math.floor((left + right) / 2)
            if (starts[middle] <= offset) left = middle
            else right = middle
        }
        choose(left + 1)
    }
    view.onclick = trackCursor
    view.onkeyup = trackCursor
    const reveal = (line: number) => {
        if (!Number.isInteger(line) || line < 1 || line > starts.length) return
        const start = starts[line - 1]
        view.setSelectionRange(start, starts[line] === undefined ? contents.length : starts[line] - 1)
        const height = Number.parseFloat(view.ownerDocument.defaultView?.getComputedStyle(view).lineHeight ?? '')
        if (height > 0) view.scrollTop = Math.max(0, (line - 1) * height - (view.clientHeight - height) / 2)
    }
    reveal(initial)
    return reveal
}

class RestoreFileViewer extends Modal {
    constructor(plugin: MyPlugin, private readonly plan: AnkiSourceRestorePlan, private line: number,
        private readonly t: ReturnType<typeof uiFor>, private readonly select: (line: number) => void) { super(plugin.app) }
    onOpen(): void {
        const { t } = this
        installModalLayout(this, t)
        this.titleEl.setText(this.plan.path!)
        this.contentEl.classList.add('rudonium-restore-file-viewer')
        const status = this.contentEl.createEl('p', { attr: { role: 'status' } })
        const track = (line: number) => {
            this.line = line
            status.setText(t(`Cursor · line ${line}`, `Строка курсора · ${line}`))
        }
        track(this.line)
        fileViewer(this.contentEl, this.plan, this.line, t, track)
        const actions = this.contentEl.createDiv({ cls: 'modal-button-container' })
        actions.createEl('button', { text: t('Cancel', 'Отмена') }).onclick = () => this.close()
        actions.createEl('button', { text: t('Use This Line', 'Выбрать эту строку'), cls: 'mod-cta' }).onclick = () => {
            this.select(this.line)
            this.close()
        }
    }
}

class AnkiSourceRestoreModal extends Modal {
    private readonly t: ReturnType<typeof uiFor>
    private readonly abort = new AbortController()
    private plan?: AnkiSourceRestorePlan
    private line?: number
    private linePath?: string
    private selectedModel?: string
    private draftModel?: string
    private editedDraft?: string
    /** The generated text on which the user's edits were based, including across failed refreshes. */
    private lastBlock?: string
    private busy = false

    constructor(private readonly plugin: MyPlugin, private readonly id: number, private readonly profile: string,
        private readonly auditDeck: string, private readonly onRestored: () => void, private readonly recheck: () => void) {
        super(plugin.app)
        this.t = uiFor(plugin.settings)
    }

    onOpen(): void {
        this.modalEl.classList.add('rudonium-modal-48rem')
        installModalLayout(this, this.t)
        this.titleEl.setText(this.t('Restore Note in Obsidian', 'Восстановить запись в Obsidian'))
        void this.load()
    }

    onClose(): void {
        this.abort.abort()
        this.contentEl.empty()
    }

    private header(): void {
        const header = this.contentEl.createDiv({ cls: 'rudonium-restore-heading' })
        header.createSpan({ text: this.t(`Anki note ${this.id}`, `Запись Anki ${this.id}`) })
        const status = header.createSpan({ cls: 'rudonium-copy-status', attr: { role: 'status' } })
        addCopyButton(header, () => String(this.id), this.t('Copy Note ID', 'Скопировать ID записи'), this.t, status)
        header.createSpan({ text: this.t(`Profile · ${this.profile}`, `Профиль · ${this.profile}`) })
    }

    private footer(showCancel = true): HTMLElement {
        const buttons = this.contentEl.createDiv({ cls: 'modal-button-container' })
        buttons.classList.add('rudonium-wrap-controls')
        if (showCancel) buttons.createEl('button', { text: this.t('Cancel', 'Отмена') }).onclick = () => this.close()
        return buttons
    }

    private pending(label: string): void {
        this.contentEl.empty()
        this.header()
        this.contentEl.createEl('p', { text: label, attr: { role: 'status' } })
        this.footer()
    }

    private async load(path?: string): Promise<void> {
        if (this.busy || this.abort.signal.aborted) return
        this.busy = true
        this.plan = undefined
        this.pending(this.t('Reading the Anki note…', 'Читаю запись Anki…'))
        try {
            const plan = await prepareAnkiSourceRestore(this.plugin, this.id, this.profile, { path, signal: this.abort.signal })
            if (this.abort.signal.aborted) return
            this.plan = plan
            if (this.editedDraft === undefined) {
                this.draftModel = plan.modelName
                this.lastBlock = plan.block
            }
            this.line = plan.path && plan.path === this.linePath && this.line && this.line <= (plan.maxLine ?? 0) ? this.line : plan.line
            this.linePath = plan.path
            this.render()
        } catch (error) {
            if (this.abort.signal.aborted) return
            this.render(uiDiagnostic(error, this.t), true, path)
        } finally {
            this.busy = false
        }
    }

    private chooseFile(): void {
        const picker = new RestoreFilePicker(this.plugin, this.plan?.suggestedPaths ?? [], file => {
            if (!this.abort.signal.aborted) void this.load(file.path)
        })
        picker.open()
    }

    private openAnkiButton(container: HTMLElement): void {
        const button = container.createEl('button', { text: this.t('Open in Anki', 'Открыть в Anki') })
        button.onclick = async () => {
            button.disabled = true
            try {
                await openAuditAnkiNote(this.id, { active: this.profile }, this.t)
            } catch (error) {
                if (!this.abort.signal.aborted) new Notice(uiDiagnostic(error, this.t))
            } finally {
                button.disabled = false
            }
        }
    }

    private render(error?: string, needsRefresh = false, failedPath?: string): void {
        if (this.abort.signal.aborted) return
        const t = this.t
        this.contentEl.empty()
        this.header()
        const plan = this.plan
        const selectedModel = this.selectedModel ?? plan?.modelName
        const mismatch = !!plan && !!selectedModel && plan.modelName !== selectedModel
        const types = this.contentEl.createDiv({ cls: 'rudonium-restore-type' })
        if (plan) {
            const label = types.createEl('label', { text: t('Note type', 'Тип записи') })
            const select = label.createEl('select')
            const models = configuredModels(this.plugin.settings, this.plugin.fields_dict)
            for (const name of new Set([plan.modelName, ...models])) {
                const alias = readRule(this.plugin.settings, name).name
                select.createEl('option', { value: name, text: alias ? alias + ' · ' + name : name })
            }
            select.value = selectedModel ?? plan.modelName
            select.onchange = () => { this.selectedModel = select.value; this.render(error, needsRefresh, failedPath) }
        }
        types.createEl('button', { text: t('Note Type Settings', 'Настройки типов записей') }).onclick = () =>
            openNoteTypeRuleSettings(this.plugin, () => { if (!this.abort.signal.aborted) void this.load(plan?.path ?? failedPath) })
        if (mismatch) {
            types.createEl('p', { attr: { role: 'status' }, text: t(
                `This ID belongs to “${plan.modelName}” in Anki. To use “${selectedModel}”, change the note type in Anki and recheck it here.`,
                `ID принадлежит записи типа «${plan.modelName}» в Anki. Чтобы использовать «${selectedModel}», измените тип записи в Anki и повторите проверку.`) })
            types.createEl('button', { text: t('Recheck Note Type', 'Проверить тип записи') }).onclick = () => void this.load(plan.path)
        }
        if (plan) {
            const facts = this.contentEl.createDiv({ cls: 'rudonium-restore-facts' })
            if (plan.tags.length) facts.createDiv({ text: t(`Tags · ${plan.tags.join(', ')}`, `Теги · ${plan.tags.join(', ')}`) })
        }
        if (error) this.contentEl.createEl('p', { text: error, attr: { role: 'alert' } }).classList.add('rudonium-text-error')
        const path = plan?.path ?? failedPath
        const destination = this.contentEl.createDiv({ cls: 'rudonium-restore-destination' })
        destination.createSpan({ text: path ? t(`Destination · ${path}`, `Файл назначения · ${path}`)
            : t('Select a destination file', 'Выберите файл назначения') })
        destination.createEl('button', { text: path ? t('Choose Another File', 'Выбрать другой файл') : t('Choose File', 'Выбрать файл') })
            .onclick = () => this.chooseFile()
        if (plan?.path && plan.maxLine) {
            const end = plan.maxLine
            destination.createEl('button', { text: t('Open Current File', 'Открыть текущий файл') }).onclick = () => {
                const current = this.line ?? end
                const initial = Number.isInteger(current) && current >= 1 && current <= end ? current : end
                new RestoreFileViewer(this.plugin, plan, initial, t, line => {
                    this.line = line
                    this.render(error, needsRefresh, failedPath)
                }).open()
            }
        }
        if (plan?.targetDeck && syncAuditDeckKey(plan.targetDeck) !== syncAuditDeckKey(this.auditDeck)) {
            this.contentEl.createEl('p', { text: t(`File export deck · ${plan.targetDeck}. Audited deck · ${this.auditDeck}.`,
                `Колода для экспорта этого файла · ${plan.targetDeck}. Проверяемая колода · ${this.auditDeck}.`) })
        }
        for (const warning of plan?.warnings ?? []) this.contentEl.createEl('p', { text: warning })
        const position = plan?.maxLine !== undefined ? this.contentEl.createDiv({ cls: 'rudonium-restore-position' }) : undefined
        const draft = this.editedDraft ?? plan?.block ?? this.lastBlock
        const editor = draft !== undefined ? this.editor(draft) : undefined
        const baseText = this.lastBlock?.replace(/\r\n?/gu, '\n')
        const differentModel = !!plan && plan.modelName !== this.draftModel
        const refreshedDraft = plan?.block
        const changedDraft = this.editedDraft !== undefined && refreshedDraft !== undefined &&
            (differentModel || baseText !== refreshedDraft.replace(/\r\n?/gu, '\n'))
        const rememberEdit = (value: string) => {
            this.editedDraft = !changedDraft && value.replace(/\r\n?/gu, '\n') === baseText ? undefined : value
        }
        if (plan && changedDraft && !needsRefresh) {
            const review = this.contentEl.createDiv()
            review.createEl('p', { attr: { role: 'status' }, text: differentModel
                ? t('Anki now uses a different note type. Copy any edits you want to keep, then use the refreshed draft.',
                    'Тип записи в Anki изменился. Скопируйте нужные правки и выберите обновлённый черновик.')
                : t('The generated Markdown changed since you edited the draft. Compare the two versions before adding the note.',
                    'После ваших правок исходный Markdown изменился. Сравните версии перед добавлением записи.') })
            const comparison = review.createEl('details')
            comparison.createEl('summary', { text: t('Refreshed Markdown', 'Обновлённый Markdown') })
            comparison.createEl('pre', { text: refreshedDraft, cls: 'rudonium-wrap-anywhere' })
            const resolve = (keep: boolean) => {
                if (this.plan !== plan) return
                if (!keep) this.editedDraft = undefined
                this.draftModel = plan.modelName
                this.lastBlock = refreshedDraft
                this.render(error)
            }
            review.createEl('button', { text: t('Use Refreshed Draft', 'Использовать обновлённый черновик') }).onclick = () => resolve(false)
            if (!differentModel) review.createEl('button', { text: t('Keep Edited Draft', 'Оставить мои правки') }).onclick = () => resolve(true)
        }
        // Rich markup is kept in the editable draft. Only actionable field-specific
        // diagnostics need a message; the old expandable field list duplicated it.
        if (plan?.manualFields?.length && plan.manualReason) this.contentEl.createEl('p', { text: plan.manualReason, attr: { role: 'status' } })

        const buttons = this.footer()
        this.openAnkiButton(buttons)
        if (needsRefresh) {
            if (editor) editor.oninput = () => rememberEdit(editor.value)
            buttons.createEl('button', { text: t('Refresh Preview', 'Обновить предпросмотр'), cls: 'mod-cta' })
                .onclick = () => { void this.load(path) }
            return
        }
        const add = buttons.createEl('button', { text: t('Add', 'Добавить'), cls: 'mod-cta' })
        const updateAdd = () => {
            add.disabled = mismatch || changedDraft || !editor?.value.trim() || !plan?.path || !plan.maxLine || this.line === undefined ||
                !Number.isSafeInteger(this.line) || this.line < 1 || this.line > plan.maxLine
        }
        if (position && plan && plan.maxLine !== undefined) this.positionPicker(position, plan, plan.maxLine, updateAdd)
        if (editor) editor.oninput = () => {
            rememberEdit(editor.value)
            updateAdd()
        }
        add.onclick = () => {
            if (!add.disabled && plan && editor && this.line !== undefined) void this.commit(plan, this.line, editor.value)
        }
        updateAdd()
    }

    private editor(draft: string): HTMLTextAreaElement {
        const t = this.t
        const container = this.contentEl.createDiv({ cls: 'rudonium-restore-editor' })
        const toolbar = container.createDiv({ cls: 'rudonium-restore-editor-bar' })
        const label = t('Markdown draft', 'Черновик Markdown')
        toolbar.createEl('strong', { text: label })
        const editor = container.createEl('textarea', { attr: { 'aria-label': label, rows: 9, spellcheck: 'false' } })
        editor.value = draft
        const status = container.createSpan({ cls: 'rudonium-copy-status', attr: { role: 'status' } })
        addCopyButton(toolbar, () => editor.value, t('Copy Markdown', 'Скопировать Markdown'), t, status)
        return editor
    }

    private positionPicker(container: HTMLElement, plan: AnkiSourceRestorePlan, maxLine: number, updateAdd: () => void): void {
        const t = this.t
        const label = container.createEl('label', { cls: 'rudonium-restore-line-label',
            text: t('Insert before line', 'Вставить перед строкой') })
        const input = label.createEl('input', { attr: { type: 'number', min: 1, max: maxLine, step: 1 } })
        input.value = String(this.line ?? '')
        container.createEl('button', { text: t('End of File', 'В конец файла') }).onclick = () => {
            input.value = String(maxLine)
            update()
        }
        const context = container.createDiv({ cls: 'rudonium-restore-context' })
        const note = context.createDiv({ cls: 'rudonium-restore-insertion', attr: { role: 'status' } })
        const update = (scroll = true) => {
            this.line = Number(input.value)
            const view = restoreInsertionContext(plan, this.line)
            if (view) {
                note.setText(t(`Insert note here · line ${view.blockLine}`, `Запись будет вставлена здесь · строка ${view.blockLine}`))
                if (scroll) reveal(this.line)
            } else note.setText(t(`Enter a line from 1 to ${maxLine}.`, `Введите строку от 1 до ${maxLine}.`))
            input.setAttribute('aria-invalid', String(!view))
            updateAdd()
        }
        const reveal = fileViewer(context, plan, this.line ?? maxLine, t, line => {
            input.value = String(line)
            update(false)
        })
        input.oninput = () => update()
        update()

    }

    private async commit(plan: AnkiSourceRestorePlan, line: number, block: string): Promise<void> {
        if (this.busy || this.abort.signal.aborted || plan !== this.plan) return
        this.busy = true
        const t = this.t
        this.pending(t('Checking the draft and saving the note…', 'Проверяю черновик и сохраняю запись…'))
        try {
            const source = await commitAnkiSourceRestore(this.plugin, plan, this.abort.signal, { line, block })
            this.plan = undefined
            this.onRestored()
            if (this.abort.signal.aborted) return
            this.contentEl.empty()
            this.header()
            this.contentEl.createEl('p', { text: t(`Added to ${source.path}, line ${source.line}.`,
                `Запись добавлена в файл ${source.path}, строка ${source.line}.`), attr: { role: 'status' } }).classList.add('rudonium-wrap-anywhere')
            const buttons = this.footer(false)
            buttons.createEl('button', { text: t('Recheck Deck', 'Перепроверить колоду') }).onclick = () => {
                this.close()
                this.recheck()
            }
            const open = buttons.createEl('button', { text: t('Open Restored Note', 'Открыть восстановленную запись'), cls: 'mod-cta' })
            open.onclick = async () => {
                open.disabled = true
                try {
                    await openAuditSource(this.app, source, { modal: this, isClosed: () => this.abort.signal.aborted }, t)
                } catch (error) {
                    if (!this.abort.signal.aborted) new Notice(uiDiagnostic(error, t))
                } finally {
                    open.disabled = false
                }
            }
            open.focus()
        } catch (error) {
            if (!this.abort.signal.aborted) {
                const editable = error instanceof AnkiSourceRestoreError && (error.code === 'draft' || error.code === 'position')
                this.render(uiDiagnostic(error, t), !editable)
            }
        } finally {
            this.busy = false
        }
    }
}

export function openAnkiSourceRestore(plugin: MyPlugin, id: number, profile: string, auditDeck: string,
    onRestored: () => void, recheck: () => void): void {
    new AnkiSourceRestoreModal(plugin, id, profile, auditDeck, onRestored, recheck).open()
}
