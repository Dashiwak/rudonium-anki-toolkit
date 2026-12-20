// SPDX-License-Identifier: GPL-3.0-only
import { setIcon } from 'obsidian'
import { uiDiagnostic, type UiText } from './interface-language'
import { fieldLabel, markerKey, markerRuleProblem, type MarkerRule } from './marker-rule-settings'

export interface MarkerEditorOptions {
    existing?: MarkerRule
    fields(): Record<string, string[]>
    refreshFields?(signal: AbortSignal): Promise<void>
    rules(): readonly MarkerRule[]
    persist(rule: MarkerRule, signal: AbortSignal): Promise<void>
    saved(rule: MarkerRule): void
}

interface EditorOptions extends MarkerEditorOptions {
    additional: boolean
    cancel(): void
    mainFormats(model: string): { open?: () => void; hint?: string }
}

let nextEditor = 0

export function markerFormatName(format: MarkerRule['format'], t: UiText): string {
    return format === 'table' ? t('Table', 'Таблица') : t('Text block', 'Блок текста')
}

function modelFields(fields: Record<string, string[]>, model: string): string[] {
    return Object.hasOwn(fields, model) ? fields[model] : []
}

function initialMapping(names: readonly string[]) {
    return names.map(anki => ({ anki, markdown: anki }))
}

/** Mounted inside the regular rule modal. Hiding this panel keeps its field aliases and order. */
export class MarkerRuleEditor {
    private readonly id = 'rudonium-marker-' + (++nextEditor)
    private readonly defaultMarker: string
    private readonly initial: MarkerRule
    private readonly draft: MarkerRule
    private readonly lifetime = new AbortController()
    private expanded?: string
    private dragging?: string
    private busy = false
    private visible = false
    private closed = false
    private schemaMessage = ''
    private preview!: HTMLElement
    private message!: HTMLElement
    private save!: HTMLButtonElement
    private loaded = false

    constructor(private readonly contentEl: HTMLElement, private readonly t: UiText, private readonly options: EditorOptions,
        model: string, format: MarkerRule['format']) {
        this.defaultMarker = t('@words', '@словарь')
        this.initial = structuredClone(options.existing ?? { model, marker: '', format, useAnkiNames: true,
            fields: initialMapping(modelFields(options.fields(), model)) })
        this.draft = structuredClone(this.initial)
    }

    get changed(): boolean { return JSON.stringify(this.draft) !== JSON.stringify(this.initial) }
    get saving(): boolean { return this.busy }

    // Keep an empty input editable. Preview, validation and storage all see the same literal marker.
    private effectiveRule(): MarkerRule {
        return { ...this.draft, marker: this.draft.marker.trim() || this.defaultMarker }
    }

    private selectModel(model: string): void {
        if (this.draft.model === model) return
        this.draft.model = model
        this.draft.fields = initialMapping(modelFields(this.options.fields(), model))
        this.expanded = undefined
    }

    show(model: string, format: MarkerRule['format']): void {
        this.selectModel(model)
        this.draft.format = format
        this.visible = true
        this.render(undefined, 'format')
        if (!this.loaded && this.options.refreshFields) {
            this.loaded = true
            void this.refreshSchema()
        }
    }

    hide(): void { this.visible = false }

    private async refreshSchema(): Promise<void> {
        const previous = this.options.fields()
        try {
            await this.options.refreshFields?.(this.lifetime.signal)
            if (this.closed || this.busy) return
            const current = this.options.fields()
            if (JSON.stringify(previous) === JSON.stringify(current)) return
            if (!this.options.existing && this.draft.model === this.initial.model &&
                JSON.stringify(this.draft.fields) === JSON.stringify(this.initial.fields)) {
                if (!this.options.additional && !Object.hasOwn(current, this.draft.model)) this.draft.model = Object.keys(current)[0] ?? ''
                this.draft.fields = initialMapping(modelFields(current, this.draft.model))
                this.initial.model = this.draft.model
                this.initial.fields = structuredClone(this.draft.fields)
            }
            if (this.visible) this.render()
        } catch (error) {
            if (this.closed || this.busy) return
            this.schemaMessage = uiDiagnostic(error, this.t)
            if (this.visible) this.refresh()
        }
    }

    dispose(): void {
        this.closed = true
        this.lifetime.abort()
    }

    private move(field: string, target: number): void {
        const fields = this.draft.fields
        const index = fields.findIndex(pair => pair.anki === field)
        if (index < 0 || target < 0 || target >= fields.length || index === target) return
        const [pair] = fields.splice(index, 1)
        fields.splice(target, 0, pair)
        this.render(field)
    }

    private render(focusField?: string, target: 'grip' | 'alias' | 'format' | 'names' | 'model' | 'add' = 'grip'): void {
        const { draft, t, contentEl, options } = this
        let focus: HTMLElement | undefined
        contentEl.empty()
        const body = contentEl.createDiv({ cls: 'rudonium-marker-body' })
        const controls = body.createDiv({ cls: 'rudonium-marker-controls' })
        const modelLabel = controls.createEl('label', { cls: 'rudonium-marker-model', text: t('Anki note type', 'Тип записи Anki') })
        const model = modelLabel.createEl('select')
        const available = options.fields()
        for (const value of new Set([draft.model, ...Object.keys(available)])) model.createEl('option', { text: value, value })
        model.value = draft.model
        model.disabled = options.additional
        if (target === 'model') focus = model
        model.onchange = () => {
            this.selectModel(model.value)
            this.render(undefined, 'model')
        }
        model.required = true
        const main = options.mainFormats(draft.model)
        const formats = controls.createEl('fieldset', { cls: 'rudonium-marker-formats' })
        formats.createEl('legend', { text: t('Card format', 'Формат карточки') })
        if (main.hint) {
            const id = this.id + '-main'
            body.createEl('p', { cls: 'setting-item-description', text: main.hint, attr: { role: 'status', id } })
            formats.setAttribute('aria-describedby', id)
        }
        for (const format of ['table', 'block'] as const) {
            const label = formats.createEl('label')
            const radio = label.createEl('input', { value: format, attr: { type: 'radio', name: this.id + '-format' } })
            label.createSpan({ text: markerFormatName(format, t) })
            radio.checked = draft.format === format
            if (target === 'format' && radio.checked) focus = radio
            radio.onchange = () => {
                if (!radio.checked || draft.format === format) return
                layout.classList.remove('is-' + draft.format)
                draft.format = format
                layout.classList.add('is-' + format)
                this.refresh()
            }
        }
        const markerLabel = controls.createEl('label', { text: t('Marker', 'Маркер') })
        const marker = markerLabel.createEl('input', { attr: { type: 'text', placeholder: this.defaultMarker,
            'aria-describedby': this.id + '-status', title: t('Default marker', 'Маркер по умолчанию') + ' · ' + this.defaultMarker } })
        marker.value = draft.marker
        marker.spellcheck = false
        marker.oninput = () => { draft.marker = marker.value; this.refresh() }
        this.message = body.createEl('p', { cls: 'rudonium-rule-error', attr: { role: 'status', id: this.id + '-status' } })

        const names = body.createEl('label', { cls: 'rudonium-marker-use-names' })
        const check = names.createEl('input', { attr: { type: 'checkbox' } })
        check.checked = draft.useAnkiNames
        if (target === 'names') focus = check
        const caption = names.createSpan()
        caption.createEl('strong', { text: t('Use Anki field names', 'Использовать имена полей Anki') })
        if (!draft.useAnkiNames) caption.createEl('small', { text: t('Custom names', 'Пользовательские названия') })
        check.onchange = () => { draft.useAnkiNames = check.checked; this.render(undefined, 'names') }

        const layout = body.createDiv({ cls: 'rudonium-marker-layout is-' + draft.format })
        const fields = layout.createEl('section')
        fields.createEl('h3', { text: t('Record fields', 'Поля записи') })
        for (const [index, pair] of draft.fields.entries()) {
            const row = fields.createDiv({ cls: 'rudonium-marker-row' })
            const line = row.createDiv({ cls: 'rudonium-marker-row-line' })
            const grip = line.createEl('button', { cls: 'clickable-icon', attr: { type: 'button',
                'aria-label': t('Reorder ', 'Переместить ') + pair.anki,
                title: t('Drag or use Alt+Up / Alt+Down', 'Перетащите или нажмите Alt+↑ / Alt+↓'),
            } })
            setIcon(grip, 'grip-vertical')
            if (pair.anki === focusField && target === 'grip') focus = grip
            grip.draggable = true
            grip.ondragstart = event => {
                if (!event.dataTransfer) return
                this.dragging = pair.anki
                event.dataTransfer.effectAllowed = 'move'
                event.dataTransfer.setData('text/plain', pair.anki)
            }
            grip.ondragend = () => { this.dragging = undefined }
            row.ondragover = event => {
                if (this.dragging) { event.preventDefault(); if (event.dataTransfer) event.dataTransfer.dropEffect = 'move' }
            }
            row.ondrop = event => {
                event.preventDefault()
                if (this.dragging) this.move(this.dragging, index)
                this.dragging = undefined
            }
            grip.onkeydown = event => {
                if (event.altKey && ['ArrowDown', 'ArrowUp'].includes(event.key)) {
                    event.preventDefault()
                    this.move(pair.anki, index + (event.key === 'ArrowDown' ? 1 : -1))
                }
            }

            line.createEl('strong', { cls: 'rudonium-marker-field-name', text: pair.anki })
            if (!draft.useAnkiNames && pair.markdown !== pair.anki && this.expanded !== pair.anki)
                line.createSpan({ cls: 'setting-item-description', text: pair.markdown })
            const action = (icon: string, label: string, invoke: () => void) => {
                const b = line.createEl('button', { cls: 'clickable-icon',
                    attr: { type: 'button', 'aria-label': label + ' · ' + pair.anki, title: label } })
                setIcon(b, icon)
                b.onclick = invoke
                return b
            }
            if (!draft.useAnkiNames) {
                const edit = action('pencil', t('Markdown name', 'Название в Markdown'), () => {
                    this.expanded = this.expanded === pair.anki ? undefined : pair.anki
                    this.render(pair.anki, this.expanded === pair.anki ? 'alias' : 'grip')
                })
                edit.setAttribute('aria-expanded', String(this.expanded === pair.anki))
            }
            action('arrow-up', t('Move up', 'Переместить выше'), () => this.move(pair.anki, index - 1)).disabled = index === 0
            action('arrow-down', t('Move down', 'Переместить ниже'), () => this.move(pair.anki, index + 1)).disabled = index === draft.fields.length - 1
            action('x', t('Remove field', 'Убрать поле'), () => {
                draft.fields.splice(index, 1)
                const next = draft.fields[index] ?? draft.fields[index - 1]
                this.render(next?.anki, next ? 'grip' : 'add')
            })
            if (!draft.useAnkiNames && this.expanded === pair.anki) {
                const label = row.createEl('label', { cls: 'rudonium-marker-custom', text: t('Markdown name', 'Название в Markdown') })
                const input = label.createEl('input', { attr: { type: 'text' } })
                input.value = pair.markdown
                if (target === 'alias' && focusField === pair.anki) focus = input
                input.oninput = () => { pair.markdown = input.value; this.refresh() }
            }
        }
        const remaining = modelFields(available, draft.model).filter(name => !draft.fields.some(pair => pair.anki === name))
        const add = fields.createEl('select', { attr: { 'aria-label': t('Add field', 'Добавить поле') } })
        add.createEl('option', { value: '', text: '+ ' + t('Add field', 'Добавить поле') })
        for (const name of remaining) add.createEl('option', { value: name, text: name })
        add.disabled = !remaining.length
        if (target === 'add') focus = add
        add.onchange = () => {
            if (!remaining.includes(add.value)) return
            draft.fields.push({ anki: add.value, markdown: add.value })
            this.render(add.value)
        }
        this.preview = layout.createEl('section', { cls: 'rudonium-marker-preview' })
        if (options.additional) body.createEl('small', { cls: 'setting-item-description', text: t(
            'This adds a separate rule. The main rule stays unchanged.',
            'Будет добавлено отдельное правило. Основное правило сохранится без изменений.') })
        const footer = contentEl.createDiv({ cls: 'modal-button-container rudonium-dialog-footer' })
        if (main.open) footer.createEl('button', { cls: 'rudonium-marker-main-action', text: t('Main formats', 'Основные форматы'),
            attr: { type: 'button' } }).onclick = main.open
        footer.createEl('button', { text: t('Cancel', 'Отмена'), attr: { 'data-rudonium-close-action': 'true' } }).onclick = () => options.cancel()
        this.save = footer.createEl('button', { cls: 'mod-cta', text: options.additional
            ? t('Add rule', 'Добавить правило') : t('Save rule', 'Сохранить правило') })
        this.save.onclick = () => { void this.commit() }
        this.refresh()
        focus?.focus()
    }

    private refresh(): void {
        const { t, preview } = this
        const draft = this.effectiveRule()
        preview.empty()
        preview.createEl('h3', { text: t('Sample record', 'Пример записи') })
        const marker = draft.marker
        const names = modelFields(this.options.fields(), draft.model)
        const labels = draft.fields.map(pair => fieldLabel(draft, pair))
        const example = (name: string) => {
            const index = names.indexOf(name) + 1
            const samples: Record<string, string> = { word: 'Haus', translation: t('house', 'дом'), level: 'A1', example: 'Das ist ein Haus.' }
            return Object.hasOwn(samples, name.toLowerCase()) ? samples[name.toLowerCase()] : t('Value ', 'Значение ') + index
        }
        if (draft.format === 'block') {
            preview.createEl('pre', { text: [marker, ...labels.map((label, index) => label + ': ' + example(draft.fields[index].anki))].join('\n') })
            preview.createEl('small', { text: t('The ID appears after synchronization.', 'ID появится после синхронизации.') })
        } else {
            preview.createEl('code', { text: marker })
            const table = preview.createDiv({ cls: 'rudonium-marker-table' }).createEl('table')
            const head = table.createEl('thead').createEl('tr')
            for (const label of [...labels, 'ID Anki']) head.createEl('th', { text: label })
            const data = table.createEl('tbody').createEl('tr')
            for (const pair of draft.fields) data.createEl('td', { text: example(pair.anki) })
            data.createEl('td')
            preview.createEl('small', { text: t('The ID appears after synchronization.', 'ID появится после синхронизации.') })
        }
        const original = this.options.existing
        const others = this.options.rules().filter(rule => !original || markerKey(rule.marker) !== markerKey(original.marker))
        const error = markerRuleProblem(draft, this.options.fields(), others, t)
        this.save.disabled = !!error
        this.message.setText(error || this.schemaMessage)
    }

    private async commit(): Promise<void> {
        if (this.busy || this.closed || this.save.disabled) return
        this.busy = true
        this.contentEl.inert = true
        try {
            const rule = structuredClone(this.effectiveRule())
            await this.options.persist(rule, this.lifetime.signal)
            if (!this.closed) this.options.saved(rule)
        } catch (error) {
            if (!this.closed) this.message.setText(uiDiagnostic(error, this.t))
        } finally { this.busy = false; this.contentEl.inert = false }
    }
}
