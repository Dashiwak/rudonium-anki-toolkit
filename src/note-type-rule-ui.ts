// SPDX-License-Identifier: GPL-3.0-only
/**
 * Редактор одного правила типа записи и список настроенных правил. Сохранение настроек и
 * определение допустимых сочетаний вынесены в note-type-rules.
 */
import { addRegexpWizard } from './regexp-wizard'
import { Modal, Setting } from 'obsidian'
import type MyPlugin from '../main'
import { cardFormatPresets, regexpTemplates, selectableCardFormats, explicitExample, knowledgeBulletExpression, isHeadingFormat, sectionCardExpression, pageCardExpression, presetExample, remNoteExpression, tutorialFields, tutorialFieldValues } from './card-format-presets'
import { uiDiagnostic, uiFor } from './interface-language'
import type { UiText } from './interface-language'
import { applyRuleSettings, configuredModels, customExpressionProblem, presetId, readRule, ruleCaptureCount, ruleProblem, withRule } from './note-type-rules'
import type { NoteTypeRule, RuleSettings } from './note-type-rules'
import { withFastScanReadLock } from './fast-scan'
import { copyBlock } from './copy-block'
import { installModalLayout } from './modal-layout'
import { confirmDialog } from './dialog-confirmation'
import { customRegexpKey, matchCustomRegexps } from './custom-regexp-worker'
import { installNoteTypeRefresh } from './note-type-refresh'
import { formattedWizardSample, readDelimitedRule } from './delimited-rule'
import { reviewRuleChanges } from './rule-lifecycle'
import { createSettingsGroup, rememberGroup } from './settings-layout'

type Syntax = MyPlugin['settings']['Syntax']
let nextRuleError = 0

function markerPair(syntax?: Syntax): string {
    return (syntax?.['Begin Note'] ?? 'START') + ' / ' + (syntax?.['End Note'] ?? 'END')
}

export function formatControl(container: HTMLElement, t: UiText, expression: string, custom: boolean,
    change: (expression: string, custom: boolean) => void, input: (expression: string) => void, syntax?: Syntax): HTMLTextAreaElement | undefined {
    const item = new Setting(container).setName(t('Card format', 'Формат карточки'))
    item.addDropdown(list => {
        list.selectEl.required = true
        list.selectEl.setAttribute('aria-label', t('Card format', 'Формат карточки'))
        for (const preset of cardFormatPresets) list.addOption(preset.id, preset.id === 'explicit' ? markerPair(syntax) : t(preset.en, preset.ru))
        const group = list.selectEl.createEl('optgroup', { attr: { label: t('Standard regular expressions', 'Типовые регулярные выражения') } })
        for (const preset of regexpTemplates) group.createEl('option', { text: t(preset.en, preset.ru), value: preset.id })
        list.addOption('custom', t('Custom regular expression', 'Своё регулярное выражение'))
        list.setValue(custom ? 'custom' : presetId(expression)).onChange(id => {
            if (id === 'custom') change(isHeadingFormat(expression) ? '' : expression, true)
            else {
                const selected = selectableCardFormats.find(preset => preset.id === id)
                if (selected) change(selected.expression, false)
            }
        })
    })
    let expressionInput: HTMLTextAreaElement | undefined
    if (custom) new Setting(container).setName(t('Regular expression', 'Регулярное выражение'))
        .setDesc(t('Capture groups fill Anki fields in order.', 'Группы захвата заполняют поля Anki по порядку.'))
        .addTextArea(area => {
            expressionInput = area.inputEl
            expressionInput.required = true
            expressionInput.setAttribute('aria-label', t('Regular expression', 'Регулярное выражение'))
            expressionInput.spellcheck = false
            area.setValue(expression).onChange(input)
        })
    return expressionInput
}

function ruleFormat(expression: string, fields: string[], t: UiText, syntax?: Syntax): string {
    if (!expression) return markerPair(syntax)
    const preset = selectableCardFormats.find(item => item.expression === expression)
    if (preset) return t(preset.en, preset.ru)
    if (expression === knowledgeBulletExpression) return t('- Question :: Answer [:: R] [:: F=en_US] [:: B=de_DE]',
        '- Вопрос :: Ответ [:: R] [:: F=en_US] [:: B=de_DE]')
    const layout = readDelimitedRule(expression)
    if (!layout) return expression.length > 76 ? expression.slice(0, 75) + '…' : expression
    const names = fields.slice(0, layout.count)
    if (layout.multiline) return names.slice(0, -1).join(' ' + layout.separator + ' ') + t(' · Answer below', ' · Ответ ниже')
    return formattedWizardSample(layout, names)
}

type FieldMap = Record<string, string[]>

interface RuleHost {
    fields: () => FieldMap
    settings: () => RuleSettings
    stage?: (updated: Required<RuleSettings>) => void
}

function currentRuleSettings(plugin: MyPlugin, host: RuleHost, expected: NoteTypeRule, isNew: boolean, owner: string | undefined, t: UiText): RuleSettings {
    if (!host.stage && owner !== plugin.settings.ACTIVE_SETUP_PROFILE) {
        throw new Error(t('The Anki profile changed. Reopen its note type settings.',
            'Профиль Anki изменился. Откройте настройки типа записи заново.'))
    }
    const settings = host.settings()
    const current = readRule(settings, expected.model)
    if (current.name !== expected.name || current.expression !== expected.expression || current.file !== expected.file ||
        current.context !== expected.context || configuredModels(settings, host.fields()).includes(expected.model) === isNew) {
        throw new Error(t('This rule changed. Reopen the note type settings.', 'Правило изменилось. Откройте настройки типа записи заново.'))
    }
    return settings
}

/** Review before persistence, then apply any card changes only after the settings write succeeds. */
async function saveRuleUpdate(plugin: MyPlugin, host: RuleHost, settings: RuleSettings, updated: Required<RuleSettings>,
    signal: AbortSignal, owner: string | undefined, persisted: () => void): Promise<void> {
    signal.throwIfAborted()
    if (host.stage) { host.stage(updated); return }
    const applyReviewedRules = await reviewRuleChanges(plugin, settings, updated, host.fields(), signal, owner)
    signal.throwIfAborted()
    const rollback = applyRuleSettings(settings, updated)
    try { await plugin.saveAllData() } catch (error) { rollback(); throw error }
    persisted()
    await applyReviewedRules?.()
}

function renderRuleList(container: HTMLElement, plugin: MyPlugin, host: RuleHost): () => void {
    const t = uiFor(plugin.settings)
    const list = container.createDiv({ cls: 'rudonium-rule-list' })
    const status = container.createEl('p', { cls: 'rudonium-rule-list-status', attr: { role: 'status' } })
    let editor: RuleEditor | undefined
    let removal: AbortController | undefined
    async function remove(rule: NoteTypeRule, owner: string | undefined, button: HTMLButtonElement): Promise<void> {
        if (removal) return
        const request = removal = new AbortController()
        list.inert = true
        list.setAttribute('aria-busy', 'true')
        status.setText('')
        let persisted = false
        try {
            if (host.stage && !await confirmDialog(plugin.app, t, {
                title: t('Delete note type rule?', 'Удалить правило типа записи?'),
                message: t(`Delete the rule for “${rule.model}” from this draft? The change takes effect when you save Quick Start.`,
                    `Удалить правило типа «${rule.model}» из черновика? Изменение вступит в силу после сохранения быстрого старта.`),
                accept: t('Delete', 'Удалить'), cancel: t('Cancel', 'Отмена'), destructive: true, signal: request.signal,
            })) return
            const update = async () => {
                request.signal.throwIfAborted()
                const settings = currentRuleSettings(plugin, host, rule, false, owner, t)
                await saveRuleUpdate(plugin, host, settings, withRule(settings, rule, true), request.signal, owner, () => { persisted = true })
            }
            if (host.stage) await update()
            else await withFastScanReadLock(plugin, update)
            persisted = true
        } catch (error) {
            if (!request.signal.aborted) status.setText(uiDiagnostic(error, t))
        } finally {
            removal = undefined
            list.inert = false
            list.setAttribute('aria-busy', 'false')
            if (!request.signal.aborted) {
                if (persisted) render(rule.model)
                else button.focus()
            }
        }
    }
    function open(model: string, isNew: boolean): void {
        editor = new RuleEditor(plugin, host, model, isNew, () => { editor = undefined }, render)
        editor.open()
    }
    function render(focusModel?: string): void {
        list.empty()
        const owner = plugin.settings.ACTIVE_SETUP_PROFILE
        let focusButton: HTMLButtonElement | undefined
        const settings = host.settings(), fields = host.fields()
        const models = configuredModels(settings, fields)
        for (const model of models) {
            const rule = readRule(settings, model)
            const format = ruleFormat(rule.expression, fields[model], t, plugin.settings.Syntax)
            new Setting(list).setName(rule.name || model).setDesc(rule.name ? model + ' · ' + format : format)
                .addButton(button => {
                    button.setButtonText(t('Edit', 'Изменить')).onClick(() => open(model, false))
                    if (model === focusModel) focusButton = button.buttonEl
                }).addButton(button => {
                    button.setButtonText(t('Delete', 'Удалить')).onClick(() => remove(rule, owner, button.buttonEl))
                    button.buttonEl.setAttribute('aria-label', t('Delete rule for ', 'Удалить правило для ') + model)
                })
        }
        const available = Object.keys(fields).filter(model => !models.includes(model))
        const add = list.createEl('button', { text: t('Add note type', 'Добавить тип записи') })
        add.disabled = !available.length
        if (available.length) add.onclick = () => open(available[0], true)
        if (focusModel) (focusButton ?? add).focus()
    }
    render()
    return () => { removal?.abort(); editor?.dispose() }
}

export function renderQuickStartNoteTypeRules(container: HTMLElement, plugin: MyPlugin, fields: FieldMap,
    getSettings: () => RuleSettings, onChange: (updated: Required<RuleSettings>) => void): () => void {
    const group = container.createEl('fieldset', { cls: 'rudonium-quick-start-types' })
    group.createEl('legend', { text: uiFor(plugin.settings)('Note types', 'Типы записей') })
    return renderRuleList(group, plugin, { fields: () => fields, settings: getSettings, stage: onChange })
}

export function installNoteTypeRules(container: HTMLElement, plugin: MyPlugin): void {
    const t = uiFor(plugin.settings)
    const body = createSettingsGroup(container, plugin, 'note-types', t('Note type rules', 'Правила типов записей'))
    renderRuleList(body, plugin, { fields: () => plugin.fields_dict, settings: () => plugin.settings })
    body.createDiv({ cls: 'anki-note-type-refresh', attr: { 'data-anki-note-type-refresh': '' } })
}

/** Use the same persisted rules and editor as the settings tab. Closing this
 * dialog lets the restore window rebuild its preview against the updated schema. */
export function openNoteTypeRuleSettings(plugin: MyPlugin, dismissed: () => void): void {
    class RulesDialog extends Modal {
        private closeEditor?: () => void
        onOpen(): void {
            const t = uiFor(plugin.settings)
            this.titleEl.setText(t('Note type rules', 'Правила типов записей'))
            installModalLayout(this, t)
            const render = () => {
                this.closeEditor?.()
                this.contentEl.empty()
                this.closeEditor = renderRuleList(this.contentEl, plugin, { fields: () => plugin.fields_dict, settings: () => plugin.settings })
                const refresh = this.contentEl.createDiv({ cls: 'anki-note-type-refresh' })
                installNoteTypeRefresh(this.contentEl, refresh, plugin, render)
                const footer = this.contentEl.createDiv({ cls: ['modal-button-container', 'rudonium-dialog-footer'] })
                footer.createEl('button', { text: t('Close', 'Закрыть'), attr: { 'data-rudonium-close-action': 'true' } }).onclick = () => this.close()
            }
            render()
        }
        onClose(): void {
            this.closeEditor?.()
            this.contentEl.empty()
            dismissed()
        }
    }
    new RulesDialog(plugin.app).open()
}

class RuleEditor extends Modal {
    private original: NoteTypeRule
    private draft: NoteTypeRule
    private custom: boolean
    private wizardFields?: string[]
    private sample?: string
    private previewRequest?: AbortController
    private previewTimer?: ReturnType<typeof setTimeout>
    private closeWizard?: () => void
    private request?: AbortController
    private closed = false
    private saving = false
    private prompting = false
    private readonly lifetime = new AbortController()

    close(): void {
        if (this.closed || this.prompting || this.saving) return
        if (JSON.stringify(this.draft) === JSON.stringify(this.original)) { this.dispose(); return }
        this.prompting = true
        const { t } = this
        void confirmDialog(this.app, t, {
            title: t('Discard edits to this rule?', 'Отменить изменения правила?'),
            message: t('The edited rule has not been saved.', 'Изменения правила ещё не сохранены.'),
            accept: t('Discard changes', 'Не сохранять'), cancel: t('Keep editing', 'Продолжить редактирование'),
            destructive: true, signal: this.lifetime.signal,
        }).then(discard => { this.prompting = false; if (discard) this.dispose() })
    }

    dispose(): void { if (!this.closed) super.close() }
    private readonly t: UiText
    private readonly owner?: string

    constructor(private readonly plugin: MyPlugin, private readonly host: RuleHost, model: string,
        private readonly isNew: boolean, private readonly dismissed: () => void, private readonly saved: (model: string) => void) {
        super(plugin.app)
        this.t = uiFor(plugin.settings)
        this.owner = plugin.settings.ACTIVE_SETUP_PROFILE
        this.original = readRule(host.settings(), model)
        this.draft = { ...this.original }
        this.custom = presetId(this.draft.expression) === 'custom'
    }

    onOpen(): void {
        installModalLayout(this, this.t)
        this.contentEl.classList.add('rudonium-rule-editor')
        this.render()
    }

    onClose(): void {
        this.closed = true
        this.lifetime.abort()
        this.closeWizard?.()
        this.request?.abort()
        this.cancelPreview()
        this.contentEl.empty()
        this.dismissed()
    }

    private cancelPreview(): void {
        clearTimeout(this.previewTimer)
        this.previewRequest?.abort()
    }

    private render(): void {
        this.request?.abort()
        this.cancelPreview()
        this.contentEl.empty()
        const { host, plugin, t, draft } = this
        this.titleEl.setText(this.isNew ? t('Add note type', 'Добавить тип записи') : t('Edit note type', 'Изменить тип записи') + ' · ' + draft.model)
        const scroll = this.contentEl.createDiv({ cls: 'rudonium-rule-scroll' })
        const form = scroll.createEl('fieldset', { cls: 'rudonium-rule-form' })
        const columns = form.createDiv({ cls: 'rudonium-rule-columns' })
        const controls = columns.createDiv({ cls: 'rudonium-rule-controls' })
        const preview = columns.createEl('section', { cls: 'rudonium-rule-preview', attr: { 'aria-label': t('Card preview', 'Образец карточки') } })
        if (this.isNew) new Setting(controls).setName(t('Note type', 'Тип записи')).addDropdown(control => {
            control.selectEl.required = true
            control.selectEl.setAttribute('aria-label', t('Note type', 'Тип записи'))
            const configured = configuredModels(host.settings(), host.fields())
            for (const model of Object.keys(host.fields())) if (!configured.includes(model)) control.addOption(model, model)
            control.setValue(draft.model).onChange(model => {
                this.original = readRule(host.settings(), model)
                this.draft = { ...this.original }
                this.custom = presetId(this.draft.expression) === 'custom'
                this.sample = undefined
                this.wizardFields = undefined
                this.render()
            })
        })
        new Setting(controls).setName(t('Rule name (optional)', 'Название правила (необязательно)')).addText(control => {
            control.inputEl.placeholder = draft.model
            control.setValue(draft.name ?? '').onChange(value => { draft.name = value.trim() })
        })
        const syntax = plugin.settings.Syntax
        const expressionInput = formatControl(controls, t, draft.expression, this.custom, (expression, custom) => {
            draft.expression = expression
            this.custom = custom
            this.wizardFields = undefined
            this.sample = undefined
            this.render()
        }, value => {
            draft.expression = value
            this.wizardFields = undefined
            expressionError?.setText('')
            expressionInput?.setAttribute('aria-invalid', 'false')
            updateCustomPreview(true)
        }, syntax)
        const expressionError = expressionInput && controls.createEl('p', { cls: 'rudonium-rule-error', attr: { role: 'alert' } })
        if (expressionInput && expressionError) {
            expressionError.id = 'rudonium-rule-error-' + (++nextRuleError)
            expressionInput.setAttribute('aria-describedby', expressionError.id)
        }
        const fields = host.fields()[draft.model] ?? []
        const preset = this.custom ? undefined : selectableCardFormats.find(item => item.expression === draft.expression)
        const remNote = preset?.expression === remNoteExpression
        if (preset?.id === 'knowledge-bullet') controls.createEl('p', { cls: 'setting-item-description', text: t(
            'The first two fields hold the question and answer. Fields 3–5 can store R, F= and B= in that order.',
            'Первые два поля содержат вопрос и ответ. В поля с третьего по пятое можно записать R, F= и B= по порядку.') })
        if (remNote) {
            controls.createEl('p', { cls: 'setting-item-description', text: t(
                'RemNote accepts question and answer lines with or without a list bullet. Markdown code examples are skipped.',
                'RemNote распознаёт вопросы и ответы и в обычных строках, и в списках. Примеры внутри кода Markdown пропускаются.') })
        }
        if (preset?.expression) {
            const pattern = controls.createEl('details')
            const expression = preset.expression
            pattern.createEl('summary', { text: remNote ? t('RemNote regular expression', 'Регулярное выражение RemNote') :
                isHeadingFormat(expression) ? t('Markdown marker', 'Метка Markdown') : t('Regular expression', 'Регулярное выражение') })
            const marker = isHeadingFormat(expression) ? '#anki-' + preset.id : expression
            copyBlock(pattern, marker, remNote ? t('Copy RemNote regular expression', 'Скопировать регулярное выражение RemNote') :
                t('Copy pattern', 'Скопировать шаблон'), t)
            if (expression === sectionCardExpression) pattern.createEl('p', { text: t(
                'End each question heading with #anki-section. The text below it is the answer. Each section receives its own ID.',
                'Добавьте #anki-section в конце каждого заголовка-вопроса. Текст под ним станет ответом. Каждый раздел получит свой ID.') })
            if (expression === pageCardExpression) {
                pattern.createEl('p', { text: t(
                    'Mark the note with #anki-page. Its first H1 is the question. For extra Anki fields, add this section after the answer and use the exact field names.',
                    'Пометьте заметку тегом #anki-page. Первый заголовок уровня 1 станет вопросом. Для дополнительных полей добавьте после ответа такой раздел с точными названиями полей Anki.') })
                pattern.createEl('pre', { text: '<!--anki-fields-->\n' + t('Field name: value', 'Название поля: значение') })
            }
            rememberGroup(pattern, plugin, 'note-types-pattern')
        }
        const mapping = (name: string, key: 'file' | 'context') => new Setting(controls).setName(name).addDropdown(control => {
            control.addOption('', t('None', 'Без поля'))
            for (const field of fields) control.addOption(field, field)
            control.setValue(draft[key]).onChange(value => { draft[key] = value })
        })
        mapping(t('File link field', 'Поле ссылки на файл'), 'file')
        mapping(t('Context field', 'Поле контекста'), 'context')
        preview.createEl('h3', { text: t('Card preview', 'Образец карточки') })
        const sampleLabel = t('Sample Markdown', 'Пример Markdown')
        let customSampleLabel: HTMLElement | undefined
        let customSample: HTMLElement | undefined
        if (this.custom) {
            customSampleLabel = preview.createEl('small', { text: sampleLabel })
            customSample = preview.createEl('pre', { cls: 'rudonium-rule-example', attr: { 'aria-label': sampleLabel } })
        } else if (preset && fields.length) {
            const text = preset.expression ? presetExample(preset, t, fields.length) : fields.length === 1
                ? [syntax?.['Begin Note'] ?? 'START', draft.model, fields[0] + ': ' + tutorialFields(t)[0], syntax?.['End Note'] ?? 'END'].join('\n')
                : explicitExample(syntax?.['Begin Note'] ?? 'START', syntax?.['End Note'] ?? 'END', draft.model, fields, t)
            preview.createEl('small', { text: sampleLabel })
            preview.createEl('pre', { text, cls: 'rudonium-rule-example' })
        }
        const card = preview.createDiv({ cls: 'rudonium-first-connection-card' })
        const logo = card.createSpan({ cls: 'rudonium-brand-mark', attr: { role: 'img', 'aria-label': t(
            'Rudonium Anki Toolkit logo with red berries and golden leaves',
            'Логотип Rudonium Anki Toolkit с красными ягодами и золотыми листьями') } })
        const contents = card.createDiv()
        const previewStatus = preview.createEl('p', { cls: 'rudonium-rule-preview-status', attr: { role: 'status' } })
        function drawFields(values: readonly (string | undefined)[]): void {
            logo.hidden = false
            contents.empty()
            values.slice(0, fields.length).forEach((value, i) => {
                const label = i === 0 ? t('Front', 'Лицевая сторона') : i === 1 ? t('Back', 'Обратная сторона') :
                    t('Field ' + (i + 1), 'Поле ' + (i + 1))
                const name = i > 1 && fields[i] ? label + ' · ' + fields[i] : label
                contents.createEl('small', { text: name, ...(i < 2 ? { cls: 'rudonium-rule-side-label' } : {}) })
                contents.createDiv({ text: value || t('Empty', 'Пусто'), cls: 'rudonium-pre-wrap' })
            })
        }
        const updateCustomPreview = (debounce: boolean): void => {
            if (!customSample || !customSampleLabel) return
            this.cancelPreview()
            contents.empty()
            logo.hidden = true
            customSampleLabel.hidden = customSample.hidden = true
            customSample.setText('')
            previewStatus.setText('')
            const expression = draft.expression
            if (!expression.trim() || !fields.length) return
            if (expression.length > 65536) {
                previewStatus.setText(t('The expression exceeds the preview limit.', 'Выражение слишком длинное для просмотра.'))
                return
            }
            const layout = readDelimitedRule(expression)
            let count: number
            try { count = layout?.count ?? ruleCaptureCount(expression) }
            catch (error) { previewStatus.setText(uiDiagnostic(error, t)); return }
            const values = tutorialFieldValues(t, Math.min(fields.length, count || 2))
            const fallback = layout ? formattedWizardSample(layout, values)
                : '- ' + (expression === knowledgeBulletExpression ? values.slice(0, 2) : values).join(' :: ')
            const sample = this.sample ?? fallback
            customSampleLabel.hidden = customSample.hidden = false
            customSample.setText(sample)
            if (sample.length > 16384) {
                previewStatus.setText(t('The sample is too long to preview.', 'Пример слишком длинный для просмотра.'))
                return
            }
            previewStatus.setText(t('Checking the sample…', 'Проверяем пример…'))
            const request = this.previewRequest = new AbortController()
            const run = async () => {
                try {
                    const pattern = { source: expression, flags: 'gm', label: draft.model }
                    const result = await matchCustomRegexps(sample, [pattern], { signal: request.signal })
                    if (request.signal.aborted) return
                    const matches = result.get(customRegexpKey(pattern)) ?? []
                    if (matches.length !== 1 || !matches[0][1]) {
                        previewStatus.setText(t('No card matched the sample. Open the wizard to try another example.',
                            'В примере не найдена карточка. Откройте мастер, чтобы проверить другой пример.'))
                        return
                    }
                    drawFields(matches[0].slice(1))
                    previewStatus.setText(t('Fields matched in the sample.', 'Показаны поля, найденные в примере.'))
                } catch (error) {
                    if (!request.signal.aborted) previewStatus.setText(uiDiagnostic(error, t))
                }
            }
            if (debounce) this.previewTimer = setTimeout(() => void run(), 180)
            else void run()
        }
        if (this.custom) updateCustomPreview(false)
        if (!fields.length) {
            previewStatus.setText(t('Refresh note types in settings to load the fields for this model.',
                'Обновите типы записей в настройках, чтобы загрузить поля этого типа.'))
        } else if (!this.custom) drawFields(preset?.template?.sample(t) ?? tutorialFields(t))
        const saveStatus = form.createEl('p', { attr: { role: 'status', 'aria-live': 'polite' } })
        form.addEventListener?.('input', () => saveStatus.setText(''))
        form.addEventListener?.('change', () => saveStatus.setText(''))
        const begin = () => { this.request?.abort(); return this.request = new AbortController() }
        if (host.stage) form.createEl('p', { text: t('This rule will be saved with your Quick Start setup.',
            'Правило будет сохранено вместе с настройками быстрого старта.') })
        const actions = this.contentEl.createDiv({ cls: ['modal-button-container', 'rudonium-dialog-footer'] })
        const wizard = actions.createDiv({ cls: 'rudonium-rule-wizard-action' })
        this.closeWizard = addRegexpWizard(wizard, plugin.app, t, fields, () => draft.expression, (expression, sample, count) => {
            draft.expression = expression
            this.wizardFields = fields.slice(0, count)
            this.custom = true
            this.sample = sample
            this.render()
        })
        const persist = async () => {
            if (this.saving) return
            const required = this.custom && customExpressionProblem(draft.expression, t)
            if (required && expressionInput && expressionError) {
                expressionError.setText(required)
                expressionInput.setAttribute('aria-invalid', 'true')
                expressionInput.focus()
                return
            }
            actions.inert = true
            form.disabled = this.saving = true
            const request = begin()
            let settingsSaved = false
            saveStatus.setText(t('Saving rule…', 'Сохраняем правило…'))
            try {
                const update = async () => {
                    if (this.closed || request.signal.aborted) return
                    const settings = currentRuleSettings(plugin, host, this.original, this.isNew, this.owner, t)
                    if (this.wizardFields?.some((name, i) => host.fields()[draft.model]?.[i] !== name)) {
                        throw new Error(t('The Anki field order changed. Reopen the regular expression wizard.',
                            'Порядок полей Anki изменился. Откройте мастер регулярных выражений заново.'))
                    }
                    const issue = ruleProblem(settings, host.fields(), draft, t)
                    if (issue) throw new Error(issue)
                    await saveRuleUpdate(plugin, host, settings, withRule(settings, draft, false, this.wizardFields),
                        request.signal, this.owner, () => { settingsSaved = true })
                }
                if (host.stage) await update()
                else await withFastScanReadLock(plugin, update)
                if (!this.closed) {
                    this.dispose()
                    this.saved(draft.model)
                }
            } catch (error) {
                if (request.signal.aborted) return
                if (!settingsSaved) {
                    saveStatus.setText(uiDiagnostic(error, t))
                    saveStatus.scrollIntoView({ block: 'nearest' })
                    return
                }
                // The rule is durable; the journal owns any unfinished card updates.
                // Reusing the stale form would run the operation twice.
                this.original = { ...draft }
                this.cancelPreview()
                this.contentEl.empty()
                this.titleEl.setText(t('Rule saved', 'Правило сохранено'))
                this.contentEl.createEl('p', { text: uiDiagnostic(error, t), attr: { role: 'status' } })
                const footer = this.contentEl.createDiv({ cls: ['modal-button-container', 'rudonium-dialog-footer'] })
                const done = footer.createEl('button', { text: t('Done', 'Готово'), cls: 'mod-cta',
                    attr: { 'data-rudonium-close-action': 'true' } })
                done.onclick = () => this.dispose()
                this.saved(draft.model)
                done.focus()
            }
            finally { actions.inert = form.disabled = this.saving = false }
        }
        actions.createEl('button', { cls: 'mod-cta', text: t('Save rule', 'Сохранить правило') }).onclick = () => void persist()
        actions.createEl('button', { text: t('Cancel', 'Отмена'), attr: { 'data-rudonium-close-action': 'true' } }).onclick = () => this.close()
    }
}

/** Compatibility path for source builds that inline the original table in the settings layout. */
export function replaceRenderedNoteTypeTable(container: HTMLElement, plugin: MyPlugin): void {
    const mount = container.createDiv()
    for (const table of Array.from(container.querySelectorAll<HTMLTableElement>('table.anki-settings-table'))) {
        if (table.tHead?.rows[0]?.cells[0]?.textContent?.trim() !== 'Note Type') continue
        const toggle = table.previousElementSibling
        const heading = toggle?.previousElementSibling
        if (toggle?.classList.contains('collapsible-item')) {
            if (heading?.tagName === 'H3' || heading?.classList.contains('setting-item-heading') &&
                heading.textContent?.trim() === 'Note type settings') heading.remove()
            toggle.remove()
        }
        table.before(mount)
        table.remove()
        break
    }
    installNoteTypeRules(mount, plugin)
}
