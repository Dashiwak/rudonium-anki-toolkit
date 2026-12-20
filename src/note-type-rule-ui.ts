// SPDX-License-Identifier: GPL-3.0-only
/**
 * Редактор одного правила типа записи и список настроенных правил. Сохранение настроек и
 * определение допустимых сочетаний вынесены в note-type-rules.
 */
import { MarkerRuleEditor, markerFormatName, type MarkerEditorOptions } from './marker-rule-editor'
import { markerRuleProblem, replaceMarkerRule, type MarkerRule } from './marker-rule-settings'
import { addRegexpWizard } from './regexp-wizard'
import { Modal, Setting, setIcon } from 'obsidian'
import type MyPlugin from '../main'
import { cardFormatPresets, regexpTemplates, selectableCardFormats, explicitExample, knowledgeBulletExpression, isKnowledgeRule, standardKnowledgeExpression, isHeadingFormat, sectionCardExpression, pageCardExpression, presetExample, remNoteExpression, tutorialFields, tutorialFieldValues } from './card-format-presets'
import { uiDiagnostic, uiFor } from './interface-language'
import type { UiText } from './interface-language'
import { applyRuleSettings, configuredModels, customExpressionProblem, presetId, readRule, ruleCaptureCount, ruleProblem, ruleSetProblem, withRule } from './note-type-rules'
import type { NoteTypeRule, RuleSettings } from './note-type-rules'
import { withFastScanReadLock } from './fast-scan'
import { copyBlock } from './copy-block'
import { installModalLayout } from './modal-layout'
import { confirmDialog } from './dialog-confirmation'
import { customRegexpKey, matchCustomRegexps } from './custom-regexp-worker'
import { checkPinnedAnkiProfile, readActiveAnkiProfile } from './anki-profile'
import { installNoteTypeRefresh, readNoteTypeSchema, updatedChoices } from './note-type-refresh'
import { formattedWizardSample, readDelimitedRule } from './delimited-rule'
import { reviewRuleChanges } from './rule-lifecycle'
import { rememberGroup } from './settings-layout'
import { studyExpression, studyRule, type StudyKind, type StudyOptions } from './study-rules'
import { mountStudyOptions, paintStudyFormat, studyFormatName } from './study-ui'
import { readStudyEvidence, sameStudyModel } from './study-detection'

type Syntax = MyPlugin['settings']['Syntax']
let nextRuleError = 0

function markerPair(syntax?: Syntax): string {
    return (syntax?.['Begin Note'] ?? 'START') + ' / ' + (syntax?.['End Note'] ?? 'END')
}

const formatIcons: Readonly<Record<string, string>> = {
    explicit: 'brackets', remnote: 'align-left', neuracache: 'hash', qa: 'messages-square',
    spaced: 'timer', table: 'columns-2', section: 'heading', page: 'file-text', custom: 'regex',
    'study-basic': 'rectangle-horizontal', 'study-reverse': 'arrow-left-right', 'study-cloze': 'text-cursor-input',
    'study-image': 'image', 'marker-table': 'table', 'marker-block': 'text',
}

function formatControl(container: HTMLElement, t: UiText, syntax: Syntax, current: string,
    change: (id: string) => void, kinds: readonly StudyKind[]): HTMLSelectElement {
    let select: HTMLSelectElement
    const name = t('Card format', 'Формат карточки')
    new Setting(container).setName(name).addDropdown(list => {
        select = list.selectEl
        select.closest?.('.setting-item')?.classList.add('rudonium-required-field')
        select.required = true
        select.setAttribute('aria-label', name)
        select.classList.add('rudonium-card-format')
        // Retain native keyboard navigation, type-ahead and optgroup labels. Older
        // Electron versions use a text-only popup and the same closed-field icon.
        const rich = select.ownerDocument?.defaultView?.CSS?.supports?.('appearance', 'base-select')
        const icon = (parent: HTMLElement, id: string) => {
            const glyph = parent.createSpan({ cls: 'rudonium-format-icon', attr: { 'aria-hidden': 'true' } })
            setIcon(glyph, formatIcons[id] ?? 'text')
        }
        const field = select.parentElement
        if (field) {
            field.classList.add('rudonium-format-field')
            icon(field, current)
        }
        const add = (group: HTMLOptGroupElement, value: string, text: string) => {
            const option = group.createEl('option', { value, text })
            if (rich) icon(option, value)
        }
        const group = select.createEl('optgroup', { attr: { label: t('Main formats', 'Основные форматы') } })
        for (const preset of cardFormatPresets) {
            add(group, preset.id, preset.id === 'explicit' ? markerPair(syntax) : t(preset.en, preset.ru))
            if (preset.id === 'explicit') for (const kind of kinds) {
                if (kind === 'image') continue
                const label = kind === 'reverse' && kinds.includes('basic')
                    ? t('Single line · with reverse', 'Одна строка · с обратной')
                    : studyFormatName(kind, t)
                add(group, 'study-' + kind, label)
            }
        }
        add(group, 'custom', t('Regular expression', 'Регулярное выражение'))
        if (kinds.includes('image')) add(group, 'study-image', studyFormatName('image', t))
        const marked = select.createEl('optgroup', { attr: { label: t('With @ marker', 'С маркером @') } })
        for (const format of ['table', 'block'] as const) {
            add(marked, 'marker-' + format, markerFormatName(format, t))
        }
        list.setValue(current).onChange(change)
    })
    return select!
}

function regexpControl(container: HTMLElement, t: UiText, expression: string,
    choose: (id: string) => void, input: (expression: string) => void): HTMLTextAreaElement {
    let template: HTMLSelectElement
    const label = t('Template', 'Шаблон')
    new Setting(container).setName(label).addDropdown(list => {
        template = list.selectEl
        template.setAttribute('aria-label', label)
        list.addOption('', t('No template', 'Без шаблона'))
        for (const preset of regexpTemplates) list.addOption(preset.id, t(preset.en, preset.ru))
        list.setValue(regexpTemplates.find(item => item.expression === expression)?.id ?? '').onChange(choose)
    })
    let expressionInput: HTMLTextAreaElement
    new Setting(container).setName(t('Regular expression', 'Регулярное выражение'))
        .setDesc(t('Capture groups fill Anki fields in order.', 'Группы захвата заполняют поля Anki по порядку.'))
        .addTextArea(area => {
            expressionInput = area.inputEl
            expressionInput.closest?.('.setting-item')?.classList.add('rudonium-required-field')
            expressionInput.required = true
            expressionInput.setAttribute('aria-label', t('Regular expression', 'Регулярное выражение'))
            expressionInput.spellcheck = false
            area.setValue(expression).onChange(value => {
                template.value = regexpTemplates.find(item => item.expression === value)?.id ?? ''
                input(value)
            })
        })
    return expressionInput!
}

function ruleFormat(expression: string, fields: string[], t: UiText, syntax?: Syntax): string {
    if (!expression) return markerPair(syntax)
    if (isKnowledgeRule(expression) || expression === standardKnowledgeExpression) return 'R, F=, B='
    const preset = selectableCardFormats.find(item => item.expression === expression)
    if (preset) return t(preset.en, preset.ru)
    const layout = readDelimitedRule(expression)
    if (!layout) return t('Regular expression', 'Регулярное выражение')
    const names = fields.slice(0, layout.count)
    if (layout.multiline) return names.slice(0, -1).join(' ' + layout.separator + ' ') + t(' · Answer below', ' · Ответ ниже')
    return formattedWizardSample(layout, names)
}

function quantity(n: number, en: [string, string], ru: [string, string, string], t: UiText): string {
    const form = n % 100 >= 11 && n % 100 <= 14 ? 2 : n % 10 === 1 ? 0 : n % 10 >= 2 && n % 10 <= 4 ? 1 : 2
    return n + ' ' + t(en[n === 1 ? 0 : 1], ru[form])
}

type FieldMap = Record<string, string[]>

interface RuleHost {
    fields: () => FieldMap
    settings: () => RuleSettings
    stage?: (updated: RuleSettings) => void
    profile?: string
}

function existingMainRule(rule: NoteTypeRule, t: UiText): string {
    const layout = readDelimitedRule(rule.expression)
    const separator = layout && !layout.multiline ? layout.separator : rule.expression === remNoteExpression ? '::' : ''
    return separator
        ? t(`“${rule.model}” already uses “${separator}”. Choose Edit in the rule list to change the separator.`,
            `Для типа «${rule.model}» уже задан разделитель «${separator}». Чтобы заменить его, нажмите «Изменить» в списке правил.`)
        : t(`“${rule.model}” already has a main rule. Choose Edit in the rule list to change it.`,
            `Для типа «${rule.model}» уже есть основное правило. Чтобы изменить его, нажмите «Изменить» в списке правил.`)
}

function currentRuleSettings(plugin: MyPlugin, host: RuleHost, expected: NoteTypeRule, isNew: boolean, owner: string | undefined, t: UiText): RuleSettings {
    if (!host.stage && owner !== plugin.settings.ACTIVE_SETUP_PROFILE) {
        throw new Error(t('The Anki profile changed. Reopen its note type settings.',
            'Профиль Anki изменился. Откройте настройки типа записи заново.'))
    }
    const settings = host.settings()
    const current = readRule(settings, expected.model)
    const configured = configuredModels(settings, host.fields()).includes(expected.model)
    if (isNew && configured) throw new Error(existingMainRule(current, t))
    if (isNew && (settings.RULE_TRANSFER?.held.some(item => item.model === expected.model) ||
        Object.hasOwn(settings.INACTIVE_CUSTOM_REGEXPS ?? {}, expected.model))) {
        throw new Error(t('Match the saved rule in Quick Start before adding this type.',
            'Прежде чем добавить этот тип, сопоставьте прежнее правило в быстром старте.'))
    }
    if (current.name !== expected.name || current.expression !== expected.expression || current.file !== expected.file ||
        current.context !== expected.context || !isNew && !configured) {
        throw new Error(t('This rule changed. Reopen the note type settings.', 'Правило изменилось. Откройте настройки типа записи заново.'))
    }
    return settings
}

/** Review before persistence, then apply any card changes only after the settings write succeeds. */
async function saveRuleUpdate(plugin: MyPlugin, host: RuleHost, settings: RuleSettings, updated: import('./note-type-rules').CompleteRuleSettings,
    signal: AbortSignal, owner: string | undefined, persisted: () => void): Promise<void> {
    signal.throwIfAborted()
    if (host.stage) { host.stage(updated); return }
    // Reviewing affected files may span another editor's commit. Never overwrite newer rule maps.
    const keys = Object.keys(updated) as Array<keyof RuleSettings>
    const snapshot = () => JSON.stringify(keys.map(key => settings[key]))
    const before = snapshot()
    const applyReviewedRules = await reviewRuleChanges(plugin, settings, updated, host.fields(), signal, owner)
    signal.throwIfAborted()
    if (settings !== host.settings() || owner !== plugin.settings.ACTIVE_SETUP_PROFILE || snapshot() !== before) {
        throw new Error(uiFor(plugin.settings)('Rules changed during review. Reopen the rule list.',
            'Правила изменились во время проверки. Откройте список правил заново.'))
    }
    const rollback = applyRuleSettings(settings, updated)
    try { await plugin.saveAllData() } catch (error) { rollback(); throw error }
    persisted()
    await applyReviewedRules?.()
}

type PendingRules = (list: HTMLElement, rerender: () => void) => boolean

function renderRuleList(container: HTMLElement, plugin: MyPlugin, host: RuleHost, createActions?: () => HTMLElement,
    pending?: PendingRules): () => void {
    const t = uiFor(plugin.settings)
    const group = container.createEl('fieldset', { cls: 'rudonium-quick-start-types' })
    group.createEl('legend', { text: t('Markdown rules', 'Правила Markdown') })
    const list = group.createDiv({ cls: 'rudonium-rule-list' })
    const status = group.createEl('p', { cls: 'rudonium-rule-list-status', attr: { role: 'status' } })
    const addActions = (createActions?.() ?? container).createDiv({ cls: 'rudonium-rule-actions' })
    let editor: RuleEditor | undefined
    const expandedModels = new Set<string>()
    let removal: AbortController | undefined
    async function remove(rule: NoteTypeRule, owner: string | undefined, button: HTMLElement): Promise<void> {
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
    async function changeMarker(original: MarkerRule | undefined, draft: MarkerRule | undefined, owner: string | undefined, signal: AbortSignal,
        verifySchema?: () => Promise<{ fields: FieldMap; profile: string }>): Promise<void> {
        const update = async () => {
            signal.throwIfAborted()
            if (!host.stage && owner !== plugin.settings.ACTIVE_SETUP_PROFILE) throw new Error(t('The Anki profile changed.', 'Профиль Anki изменился.'))
            const verified = await verifySchema?.()
            const schema = verified?.fields ?? host.fields()
            signal.throwIfAborted()
            const settings = host.settings()
            const rules = settings.MARKDOWN_RULES ?? []
            const next = replaceMarkerRule(rules, original, draft, t)
            if (draft) {
                const remaining = next.filter(rule => rule.marker !== draft.marker)
                const issue = markerRuleProblem(draft, schema, remaining, t)
                if (issue) throw new Error(issue)
            }
            if (host.stage) { host.stage({ ...settings, MARKDOWN_RULES: next }); return }
            const previousFields = plugin.fields_dict
            const previousTypes = plugin.note_types
            const previousProfile = plugin.settings.ACTIVE_SETUP_PROFILE
            if (owner !== previousProfile) throw new Error(t('The Anki profile changed.', 'Профиль Anki изменился.'))
            if (verified && !previousProfile && !plugin.settings.EXPECTED_ANKI_PROFILE && Object.keys(plugin.file_hashes ?? {}).length) {
                throw new Error(t('Confirm this vault’s Anki profile in Quick Start first.', 'Сначала подтвердите профиль Anki этого хранилища в быстром старте.'))
            }
            const models = Object.keys(schema)
            if (verified && plugin.settings.RULE_TRANSFER && (models.length !== Object.keys(previousFields).length ||
                models.some(name => !Object.hasOwn(previousFields, name) ||
                    JSON.stringify(schema[name]) !== JSON.stringify(previousFields[name])))) {
                throw new Error(t('Review changed types in Quick Start first.',
                    'Сначала сопоставьте изменившиеся типы в быстром старте.'))
            }
            const changes = verified ? updatedChoices(plugin.settings, models, schema) : {}
            const restore = applyRuleSettings(settings, { ...changes, MARKDOWN_RULES: next })
            if (verified) {
                plugin.fields_dict = schema
                plugin.note_types = models
                plugin.settings.ACTIVE_SETUP_PROFILE = verified.profile
            }
            try { await plugin.saveAllData() }
            catch (error) {
                restore()
                if (verified) {
                    plugin.fields_dict = previousFields
                    plugin.note_types = previousTypes
                    if (previousProfile === undefined) delete plugin.settings.ACTIVE_SETUP_PROFILE
                    else plugin.settings.ACTIVE_SETUP_PROFILE = previousProfile
                }
                throw error
            }
        }
        if (host.stage) await update()
        else await withFastScanReadLock(plugin, update)
    }
    function openEditor(model: string, editing?: 'main' | MarkerRule): void {
        let owner = plugin.settings.ACTIVE_SETUP_PROFILE
        const original = editing === 'main' ? undefined : editing
        let verified: FieldMap | undefined
        let editingProfile: string | undefined = owner || (plugin.settings.REQUIRE_ANKI_PROFILE ? plugin.settings.EXPECTED_ANKI_PROFILE : undefined)
        const loadSchema = async (signal: AbortSignal) => {
            const profile = await readActiveAnkiProfile(signal)
            if (editingProfile && profile !== editingProfile) throw new Error(t('The Anki profile changed. Open Quick Start.', 'Профиль Anki изменился. Откройте быстрый старт.'))
            editingProfile = profile
            const schema = await readNoteTypeSchema(performance.now() + 20000, signal)
            await checkPinnedAnkiProfile(profile, signal)
            signal.throwIfAborted()
            verified = schema.fields
            return { fields: verified, profile }
        }
        if (!editing) {
            const configured = new Set(configuredModels(host.settings(), host.fields()))
            model = Object.keys(host.fields()).find(name => !configured.has(name)) ?? model
        }
        editor = new RuleEditor(plugin, host, model, !editing, () => { editor = undefined }, render, {
            owner: () => owner, existing: original && structuredClone(original), fields: () => verified ?? host.fields(),
            refreshFields: host.stage ? undefined : async signal => { await loadSchema(signal) },
            rules: () => host.settings().MARKDOWN_RULES ?? [],
            persist: async (draft, signal) => {
                await changeMarker(original, draft, owner, signal, host.stage ? undefined : () => loadSchema(signal))
                if (!host.stage) owner = editingProfile
            },
            saved: rule => render(rule.model, rule.marker),
        })
        editor.open()
    }
    async function removeMarker(rule: MarkerRule, owner: string | undefined): Promise<void> {
        if (removal) return
        const controller = removal = new AbortController()
        try {
            if (!await confirmDialog(plugin.app, t, { title: t('Delete rule?', 'Удалить правило?'),
                message: t('Remove the rule ', 'Удалить правило ') + rule.marker + '?',
                accept: t('Delete', 'Удалить'), cancel: t('Cancel', 'Отмена'), destructive: true, signal: controller.signal })) return
            await changeMarker(rule, undefined, owner, controller.signal)
            if (!controller.signal.aborted) render(rule.model)
        } catch (error) { if (!controller.signal.aborted) status.setText(uiDiagnostic(error, t)) }
        finally { removal = undefined }
    }
    function render(focusModel?: string, focusMarker?: string): void {
        list.empty()
        const owner = plugin.settings.ACTIVE_SETUP_PROFILE
        const settings = host.settings(), fields = host.fields()
        const order: StudyKind[] = ['basic', 'reverse', 'cloze', 'image']
        const rank = (model: string) => {
            const study = studyRule(settings.CUSTOM_REGEXPS?.[model] ?? '')
            return study ? order.indexOf(study.kind) : order.length
        }
        const legacyModels = configuredModels(settings, fields).sort((a, b) => rank(a) - rank(b))
        const markers = settings.MARKDOWN_RULES ?? []
        const groups = new Set([...legacyModels, ...markers.map(rule => rule.model)])
        if (focusModel) expandedModels.add(focusModel)
        addActions.empty()
        const add = addActions.createEl('button', { text: t('Add rule', 'Добавить правило'),
            cls: 'rudonium-marker-add', attr: { type: 'button' } })
        const models = Object.keys(fields)
        add.disabled = !!host.stage && !models.length
        add.onclick = () => { if (!removal) openEditor(models[0] ?? '') }
        let focusButton: HTMLButtonElement | undefined
        for (const model of groups) {
            const rules = markers.filter(rule => rule.model === model)
            const legacy = legacyModels.includes(model) ? readRule(settings, model) : undefined
            const count = rules.length + (legacy ? 1 : 0)
            const iconLabel = (el: HTMLElement, name: string, icon: string) => {
                const badge = el.createSpan({ cls: 'rudonium-marker-format' })
                setIcon(badge.createSpan({ attr: { 'aria-hidden': 'true' } }), icon)
                badge.createSpan({ text: name })
            }
            // A standalone main format fits in one line with both actions.
            let rows: HTMLElement = list
            if (rules.length) {
                const details = list.createEl('details', { cls: 'rudonium-marker-group' })
                details.open = expandedModels.has(model)
                details.ontoggle = () => { if (details.open) expandedModels.add(model); else expandedModels.delete(model) }
                const summary = details.createEl('summary')
                summary.createEl('strong', { text: model })
                const formats = summary.createSpan({ cls: 'rudonium-marker-summary-formats' })
                for (const format of ['table', 'block'] as const) {
                    if (!rules.some(rule => rule.format === format)) continue
                    iconLabel(formats, markerFormatName(format, t), format === 'table' ? 'table' : 'align-left')
                }
                if (legacy) {
                    const study = studyRule(legacy.expression)
                    if (study) iconLabel(formats, studyFormatName(study.kind, t), study.kind === 'image' ? 'image' : 'text')
                    else iconLabel(formats, legacy.expression ? t('Regular expression', 'Регулярное выражение')
                        : t('Delimited block', 'Блок с разделителями'), legacy.expression ? 'regex' : 'brackets')
                }
                summary.createSpan({ cls: 'setting-item-description', text: quantity(count, ['rule', 'rules'], ['правило', 'правила', 'правил'], t) })
                rows = details
            }
            const addRow = (name: string, format: string, icon: string | undefined, edit: () => void,
                removeRow: (trigger: HTMLElement) => Promise<void>, marker?: string, study?: StudyOptions) => {
                const row = rows.createDiv({ cls: 'rudonium-marker-rule-row setting-item' })
                row.createEl('strong', { text: name, cls: 'setting-item-name' })
                if (study) {
                    row.classList.add('rudonium-study-rule-row')
                    const sample = row.createSpan({ cls: 'rudonium-legacy-format' })
                    if (study.kind === 'image') {
                        sample.classList.add('rudonium-study-image-tag')
                        setIcon(sample.createSpan({ attr: { 'aria-hidden': 'true' } }), 'image')
                    }
                    paintStudyFormat(sample, study, t)
                } else if (icon) iconLabel(row, format, icon)
                else row.createSpan({ cls: 'rudonium-legacy-format', text: format })
                const actions = row.createDiv({ cls: 'rudonium-marker-row-actions' })
                const button = actions.createEl('button', { text: t('Edit', 'Изменить') })
                button.onclick = edit
                if (focusModel === model && marker === focusMarker) focusButton = button
                const menu = actions.createEl('details', { cls: 'rudonium-marker-actions-menu' })
                const trigger = menu.createEl('summary', { text: '…', attr: { 'aria-label': t('Rule actions', 'Действия с правилом') + ' · ' + name } })
                const del = menu.createEl('button', { text: t('Delete', 'Удалить'), attr: {
                    'aria-label': t('Delete rule for ', 'Удалить правило для ') + (marker ?? model) } })
                del.onclick = async () => { menu.open = false; await removeRow(trigger) }
            }
            for (const rule of rules) addRow(rule.marker, markerFormatName(rule.format, t), rule.format === 'table' ? 'table' : 'align-left',
                () => openEditor(model, rule), () => removeMarker(rule, owner), rule.marker)
            if (legacy) {
                const format = ruleFormat(legacy.expression, fields[model], t, plugin.settings.Syntax)
                const compact = legacy.name && legacy.name !== model ? legacy.name : format
                addRow(model, compact, undefined, () => openEditor(model, 'main'), button => remove(legacy, owner, button),
                    undefined, legacy.name && legacy.name !== model ? undefined : studyRule(legacy.expression))
            }
        }
        if (!host.stage && (settings.RULE_TRANSFER?.held.length || Object.keys(settings.INACTIVE_CUSTOM_REGEXPS ?? {}).length)) {
            const row = list.createDiv({cls:'rudonium-transfer-safe'})
            row.createSpan({text:t('Rules need matching. ', 'Есть правила для сопоставления. ')})
            row.createEl('button',{text:t('Quick Start','Быстрый старт')}).onclick = () => plugin.openProfileSetup?.()
        }
        const pendingRows = pending?.(list, render)
        if (!groups.size && !pendingRows) list.createEl('p', { cls: 'setting-item-description', text: t('No rules yet', 'Правил пока нет') })
        if (focusModel) (focusButton ?? add).focus()
    }
    render()
    return () => { removal?.abort(); editor?.dispose() }
}

export function renderQuickStartNoteTypeRules(container: HTMLElement, plugin: MyPlugin, fields: FieldMap,
    getSettings: () => RuleSettings, onChange: (updated: RuleSettings) => void, createActions?: () => HTMLElement,
    pending?: PendingRules, profile?: string): () => void {
    return renderRuleList(container, plugin, { fields: () => fields, settings: getSettings, stage: onChange, profile }, createActions, pending)
}

export function installNoteTypeRules(container: HTMLElement, plugin: MyPlugin): void {
    const body = container.createDiv({ cls: 'rudonium-note-rules' })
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
    private marker?: MarkerRuleEditor
    private readonly studyDrafts = new Map<StudyKind, string>()
    private lastRegexp?: string
    private ownRegexp?: { expression: string; sample?: string; wizardFields?: string[] }
    private wizardFields?: string[]
    private sample?: string
    private previewRequest?: AbortController
    private previewTimer?: number
    private closeWizard?: () => void
    private request?: AbortController
    private closed = false
    private saving = false
    private prompting = false
    private readonly lifetime = new AbortController()

    close(): void {
        if (this.closed || this.prompting || this.saving || this.marker?.saving) return
        if (!this.marker?.changed && JSON.stringify(this.draft) === JSON.stringify(this.original)) { this.dispose(); return }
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
    private get owner(): string | undefined { return this.markers.owner() }

    constructor(private readonly plugin: MyPlugin, private readonly host: RuleHost, model: string,
        private readonly isNew: boolean, private readonly dismissed: () => void, private readonly saved: (model: string) => void,
        private readonly markers: MarkerEditorOptions & { owner(): string | undefined }) {
        super(plugin.app)
        this.t = uiFor(plugin.settings)
        this.original = readRule(host.settings(), model)
        this.draft = { ...this.original }
        this.custom = !studyRule(this.draft.expression) && !cardFormatPresets.some(item => item.expression === this.draft.expression)
    }

    onOpen(): void {
        installModalLayout(this, this.t)
        this.modalEl.classList.add('rudonium-rule-window')
        this.contentEl.classList.add('rudonium-rule-editor')
        this.titleEl.setText(this.isNew ? this.t('Add note type', 'Добавить тип записи') :
            this.t('Edit note type', 'Изменить тип записи') + ' · ' + (this.markers.existing?.marker ?? this.draft.model))
        if (this.markers.existing || this.isNew && !this.canAddMain(this.draft.model)) {
            this.showMarker(this.draft.model, this.markers.existing?.format ?? 'block')
        } else this.render()
    }

    onClose(): void {
        this.closed = true
        this.lifetime.abort()
        this.marker?.dispose()
        this.closeWizard?.()
        this.request?.abort()
        this.cancelPreview()
        this.contentEl.empty()
        this.dismissed()
    }

    private cancelPreview(): void {
        if (this.previewTimer !== undefined) (this.contentEl.ownerDocument.defaultView ?? window).clearTimeout(this.previewTimer)
        this.previewRequest?.abort()
    }

    // A model has one legacy rule slot and any number of independent @ rules.
    private canAddMain(model: string): boolean {
        const fields = this.host.fields()
        return Object.hasOwn(fields, model) && !configuredModels(this.host.settings(), fields).includes(model)
    }

    private selectModel(model: string): void {
        if (model === this.draft.model) return
        this.original = readRule(this.host.settings(), model)
        this.draft = { ...this.original }
        this.custom = !studyRule(this.draft.expression) && !cardFormatPresets.some(item => item.expression === this.draft.expression)
        this.sample = undefined
        this.wizardFields = undefined
        this.studyDrafts.clear()
        this.lastRegexp = undefined
        this.ownRegexp = undefined
    }

    private studyKinds(model: string): StudyKind[] {
        const settings = this.host.settings()
        const bound = Object.hasOwn(settings.STUDY_BINDINGS ?? {}, model) ? settings.STUDY_BINDINGS?.[model] : undefined
        const current = studyRule(readRule(settings, model).expression)?.kind
        if (bound || current) return [bound?.kind ?? current!]
        const count = this.host.fields()[model]?.length ?? 0
        // At this point only field names may be known. Verify the actual templates before saving.
        return count === 2 ? ['basic', 'reverse', 'cloze', 'image'] : count >= 3 ? ['image'] : []
    }

    private async verifyStudyBinding(kind: StudyKind, signal: AbortSignal) {
        const { host, t, draft, plugin } = this
        const expected = host.stage ? host.profile : this.owner ||
            (plugin.settings.REQUIRE_ANKI_PROFILE ? plugin.settings.EXPECTED_ANKI_PROFILE : undefined)
        const profile = await readActiveAnkiProfile(signal)
        if (expected && profile !== expected) throw new Error(t('The Anki profile changed.', 'Профиль Anki изменился.'))
        const schema = await readNoteTypeSchema(performance.now() + 20000, signal)
        const live = Object.hasOwn(schema.fields, draft.model) ? schema.fields[draft.model] : undefined
        if (!live || JSON.stringify(live) !== JSON.stringify(host.fields()[draft.model])) {
            throw new Error(t('The Anki fields have changed. Refresh note types.',
                'Поля Anki изменились. Обновите типы записей.'))
        }
        const evidence = await readStudyEvidence({ [draft.model]: live }, signal)
        await checkPinnedAnkiProfile(profile, signal)
        signal.throwIfAborted()
        const model = Object.hasOwn(evidence, draft.model) ? evidence[draft.model] : undefined
        const previous = host.settings().STUDY_BINDINGS?.[draft.model]
        if (!model || model.kind !== kind || (previous && !sameStudyModel(previous, model))) {
            throw new Error(t('The Anki template does not match this format. Check the note type and refresh its fields.',
                'Шаблон Anki не соответствует формату. Проверьте тип записи и обновите поля.'))
        }
        return model.id ? { kind, id: model.id, fields: live } : undefined
    }

    private showMarker(model: string, format: MarkerRule['format']): void {
        const options = this.markers
        const additional = !this.isNew && !options.existing
        this.cancelPreview()
        this.closeWizard?.()
        this.closeWizard = undefined
        this.contentEl.classList.add('rudonium-marker-editor')
        this.marker ??= new MarkerRuleEditor(this.contentEl, this.t, {
            ...options,
            additional,
            cancel: () => this.close(),
            saved: rule => {
                // A new @ rule never commits, replaces or silently discards a pending main-rule edit.
                if (additional && JSON.stringify(this.draft) !== JSON.stringify(this.original)) {
                    this.marker?.dispose()
                    this.marker = undefined
                    options.saved(rule)
                    this.render('format')
                } else {
                    this.dispose()
                    options.saved(rule)
                }
            },
            mainFormats: currentModel => {
                if (options.existing) return {}
                if (additional || this.canAddMain(currentModel)) {
                    return { open: () => {
                        this.selectModel(currentModel)
                        this.render('format')
                    } }
                }
                if (!configuredModels(this.host.settings(), this.host.fields()).includes(currentModel)) return {}
                const note = existingMainRule(readRule(this.host.settings(), currentModel), this.t)
                const extra = this.t('Here you can add a separate @ rule.', 'Здесь можно добавить отдельное правило с маркером @.')
                return { hint: note + ' ' + extra }
            },
        }, model, format)
        this.marker.show(model, format)
    }

    private selectFormat(id: string, model: string): void {
        if (id === 'marker-block' || id === 'marker-table') {
            this.showMarker(model, id === 'marker-table' ? 'table' : 'block')
            return
        }
        this.selectModel(model)
        const kind = this.studyKinds(model).find(option => 'study-' + option === id)
        if (kind) {
            if (this.custom) this.rememberRegexp()
            const current = studyRule(this.original.expression)
            this.custom = false
            this.draft.expression = this.studyDrafts.get(kind) ?? (current?.kind === kind ? this.original.expression : studyExpression(kind))
            const pair = this.host.fields()[model].slice(0, 2)
            if (pair.includes(this.draft.file)) this.draft.file = ''
            if (pair.includes(this.draft.context)) this.draft.context = ''
            this.restoreSample()
            this.render('format')
            return
        }
        const preset = cardFormatPresets.find(item => item.id === id)
        if (!preset && id !== 'custom') return
        if (this.custom) this.rememberRegexp()
        this.custom = !preset
        this.draft.expression = preset?.expression ?? this.lastRegexp ?? ''
        this.restoreSample()
        this.render('format')
    }

    private rememberRegexp(): void {
        const expression = this.lastRegexp = this.draft.expression
        if (!regexpTemplates.some(item => item.expression === expression)) {
            this.ownRegexp = { expression, sample: this.sample, wizardFields: this.wizardFields }
        }
    }

    private restoreSample(): void {
        const own = this.custom && this.ownRegexp?.expression === this.draft.expression ? this.ownRegexp : undefined
        this.sample = own?.sample
        this.wizardFields = own?.wizardFields
    }

    private render(focus?: 'format' | 'expression'): void {
        this.marker?.hide()
        this.contentEl.classList.remove('rudonium-marker-editor')
        this.request?.abort()
        this.cancelPreview()
        this.contentEl.empty()
        const { host, plugin, t, draft } = this
        const scroll = this.contentEl.createDiv({ cls: 'rudonium-rule-scroll' })
        const form = scroll.createEl('fieldset', { cls: 'rudonium-rule-form' })
        const columns = form.createDiv({ cls: 'rudonium-rule-columns' })
        const controls = columns.createDiv({ cls: 'rudonium-rule-controls' })
        const preview = columns.createEl('section', { cls: 'rudonium-rule-preview', attr: { 'aria-label': t('Card preview', 'Образец карточки') } })
        if (this.isNew) new Setting(controls).setName(t('Anki note type', 'Тип записи Anki')).addDropdown(control => {
            control.selectEl.closest?.('.setting-item')?.classList.add('rudonium-required-field')
            control.selectEl.required = true
            control.selectEl.setAttribute('aria-label', t('Anki note type', 'Тип записи Anki'))
            for (const model of Object.keys(host.fields())) control.addOption(model, model)
            control.setValue(draft.model).onChange(model => {
                if (!this.canAddMain(model)) { this.showMarker(model, 'block'); return }
                this.selectModel(model)
                this.render()
            })
        })
        new Setting(controls).setName(t('Rule name (optional)', 'Название правила (необязательно)')).addText(control => {
            control.inputEl.placeholder = draft.model
            control.setValue(draft.name ?? '').onChange(value => { draft.name = value.trim() })
        })
        const syntax = plugin.settings.Syntax
        const study = this.custom ? undefined : studyRule(draft.expression)
        const selected = this.custom ? 'custom' : study ? 'study-' + study.kind : presetId(draft.expression)
        const format = formatControl(controls, t, syntax, selected,
            id => this.selectFormat(id, draft.model), this.studyKinds(draft.model))
        const fields = host.fields()[draft.model] ?? []
        let updateCustomPreview: (debounce: boolean) => void
        const expressionInput = this.custom ? regexpControl(controls, t, draft.expression, id => {
            this.rememberRegexp()
            const template = regexpTemplates.find(item => item.id === id)
            draft.expression = template?.expression ?? this.ownRegexp?.expression ?? ''
            this.restoreSample()
            this.render('expression')
        }, value => {
            const previous = regexpTemplates.find(item => item.expression === draft.expression)
            if (previous) this.sample = presetExample(previous, t, fields.length)
            draft.expression = value
            this.wizardFields = undefined
            expressionError?.setText('')
            expressionInput?.setAttribute('aria-invalid', 'false')
            updateCustomPreview(true)
        }) : undefined
        if (focus === 'format') format.focus()
        if (focus === 'expression') expressionInput?.focus()
        const expressionError = expressionInput && controls.createEl('p', { cls: 'rudonium-rule-error', attr: { role: 'alert' } })
        if (expressionInput && expressionError) {
            expressionError.id = 'rudonium-rule-error-' + (++nextRuleError)
            expressionInput.setAttribute('aria-describedby', expressionError.id)
        }
        const preset = this.custom ? undefined : cardFormatPresets.find(item => item.expression === draft.expression)
        const remNote = preset?.expression === remNoteExpression
        const knowledgeHint = this.custom && controls.createEl('p', { cls: 'setting-item-description', text: t(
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
        const validStudy = study && mountStudyOptions(controls, preview, fields, study, t, next => {
            try {
                draft.expression = studyExpression(next.kind, next)
            } catch (error) {
                draft.expression = ''
                return uiDiagnostic(error, t)
            }
            if (next.kind === 'basic' || next.kind === 'reverse') {
                const problem = ruleProblem(host.settings(), host.fields(), { ...draft, file: '', context: '' }, t)
                if (problem) return problem
            }
            this.studyDrafts.set(next.kind, draft.expression)
            return ''
        })
        const advanced = study?.kind === 'image' || study?.kind === 'cloze'
        const mappings = controls.createDiv({ cls: 'rudonium-rule-mappings' })
        mappings.hidden = advanced && !draft.file && !draft.context
        // Each mapping owns a full row. Draw one divider per row regardless of the host theme.
        const mapping = (name: string, key: 'file' | 'context') => new Setting(mappings.createDiv({ cls: 'rudonium-rule-mapping' })).setName(name).addDropdown(control => {
            control.selectEl.setAttribute('aria-label', name)
            control.addOption('', t('None', 'Без поля'))
            for (const field of study ? fields.slice(2) : fields) control.addOption(field, field)
            control.setValue(draft[key]).onChange(value => { draft[key] = value })
        })
        mapping(t('File link field', 'Поле ссылки на файл'), 'file')
        mapping(t('Context field', 'Поле контекста'), 'context')
        if (!study) {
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
            const drawFields = (values: readonly (string | undefined)[]): void => {
                logo.hidden = this.custom
                contents.empty()
                values.slice(0, fields.length).forEach((value, i) => {
                    const label = i === 0 ? t('Front', 'Лицевая сторона') : i === 1 ? t('Back', 'Обратная сторона') :
                        t('Field ' + (i + 1), 'Поле ' + (i + 1))
                    const name = (this.custom || i > 1) && fields[i] ? label + ' · ' + fields[i] : label
                    contents.createEl('small', { text: name, ...(i < 2 ? { cls: 'rudonium-rule-side-label' } : {}) })
                    contents.createDiv({ text: value || t('Empty', 'Пусто'), cls: 'rudonium-pre-wrap' })
                })
            }
            updateCustomPreview = (debounce: boolean): void => {
                if (!customSample || !customSampleLabel) return
                this.cancelPreview()
                contents.empty()
                logo.hidden = true
                customSampleLabel.hidden = customSample.hidden = true
                customSample.setText('')
                previewStatus.setText('')
                previewStatus.classList.remove('is-matched')
                const expression = draft.expression
                const chosen = regexpTemplates.find(item => item.expression === expression)
                if (knowledgeHint) knowledgeHint.hidden = chosen?.id !== 'knowledge-bullet'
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
                const sample = chosen ? presetExample(chosen, t, fields.length) : this.sample ?? fallback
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
                        const captured = matches[0].slice(1, fields.length + 1)
                        drawFields(captured)
                        if (chosen?.template && chosen.template.required > fields.length) {
                            previewStatus.setText(t(`This template requires ${chosen.template.required} fields. This note type has ${fields.length}.`,
                                `Для шаблона требуется полей: ${chosen.template.required}. В этом типе записи: ${fields.length}.`))
                            return
                        }
                        previewStatus.classList.add('is-matched')
                        const n = captured.filter(value => value !== undefined).length
                        previewStatus.setText('✓ ' + quantity(n, ['field matched', 'fields matched'], ['поле распознано', 'поля распознаны', 'полей распознано'], t))
                    } catch (error) {
                        if (!request.signal.aborted) previewStatus.setText(uiDiagnostic(error, t))
                    }
                }
                if (debounce) this.previewTimer = (this.contentEl.ownerDocument.defaultView ?? window).setTimeout(() => void run(), 180)
                else void run()
            }
            if (this.custom) updateCustomPreview(false)
            if (!fields.length) {
                previewStatus.setText(t('Refresh note types in settings to load the fields for this model.',
                    'Обновите типы записей в настройках, чтобы загрузить поля этого типа.'))
            } else if (!this.custom) drawFields(tutorialFields(t))
        }
        const saveStatus = form.createEl('p', { attr: { role: 'status', 'aria-live': 'polite' } })
        form.addEventListener?.('input', () => saveStatus.setText(''))
        form.addEventListener?.('change', () => saveStatus.setText(''))
        const begin = () => { this.request?.abort(); return this.request = new AbortController() }
        if (host.stage && !advanced) form.createEl('p', { text: t('This rule will be saved with your Quick Start setup.',
            'Правило будет сохранено вместе с настройками быстрого старта.') })
        const actions = this.contentEl.createDiv({ cls: ['modal-button-container', 'rudonium-dialog-footer'] })
        const wizard = actions.createDiv({ cls: 'rudonium-rule-wizard-action' })
        if (advanced) {
            this.closeWizard = undefined
            const other = wizard.createEl('button', { text: t('Other fields', 'Другие поля'),
                attr: { type: 'button', 'aria-expanded': String(!mappings.hidden) } })
            other.onclick = () => {
                mappings.hidden = !mappings.hidden
                other.setAttribute('aria-expanded', String(!mappings.hidden))
                if (!mappings.hidden) mappings.scrollIntoView({ block: 'nearest' })
            }
        } else this.closeWizard = addRegexpWizard(wizard, plugin.app, t, fields, () => draft.expression, (expression, sample, count) => {
            draft.expression = expression
            this.wizardFields = fields.slice(0, count)
            this.custom = true
            this.sample = sample
            this.render()
        })
        const persist = async () => {
            if (this.saving || validStudy && !validStudy()) return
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
                    const kind = studyRule(draft.expression)?.kind
                    if (kind) {
                        const current = currentRuleSettings(plugin, host, this.original, this.isNew, this.owner, t)
                        const problem = ruleProblem(current, host.fields(), draft, t)
                        if (problem) throw new Error(problem)
                    }
                    const binding = kind ? await this.verifyStudyBinding(kind, request.signal) : undefined
                    if (this.closed || request.signal.aborted) return
                    const settings = currentRuleSettings(plugin, host, this.original, this.isNew, this.owner, t)
                    if (this.wizardFields?.some((name, i) => host.fields()[draft.model]?.[i] !== name)) {
                        throw new Error(t('The Anki field order changed. Reopen the regular expression wizard.',
                            'Порядок полей Anki изменился. Откройте мастер регулярных выражений заново.'))
                    }
                    const issue = ruleProblem(settings, host.fields(), draft, t)
                    if (issue) throw new Error(issue)
                    const pinned = kind === 'basic' || kind === 'reverse' ? fields.slice(0, 2) : this.wizardFields
                    const updated = withRule(settings, draft, false, pinned)
                    if (binding) updated.STUDY_BINDINGS = { ...updated.STUDY_BINDINGS, [draft.model]: binding }
                    const conflict = ruleSetProblem(updated, t)
                    if (conflict) throw new Error(conflict)
                    await saveRuleUpdate(plugin, host, settings, updated, request.signal, this.owner, () => { settingsSaved = true })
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
