// SPDX-License-Identifier: GPL-3.0-only
/**
 * Читает и сохраняет правила формата и полей для модели Anki. При миграции старых настроек
 * учитывается выбор первого поля, который старый плагин подставлял по умолчанию.
 */
import { currentCardExpression, selectableCardFormats, isHeadingFormat, sectionCardExpression, pageCardExpression } from './card-format-presets'
import type { UiText } from './interface-language'

import type { PluginSettings } from './interfaces/settings-interface'

type FormatSettings = Pick<PluginSettings, 'QUICK_START_STATUS' | 'CUSTOM_REGEXPS' | 'FILE_LINK_FIELDS' |
    'CONTEXT_FIELDS' | 'NOTE_TYPE_RULE_MODELS'>

export function needsFormatSetup(settings: FormatSettings, fields: Readonly<Record<string, readonly string[]>>): boolean {
    if (settings.QUICK_START_STATUS === 'pending') return true
    if (settings.QUICK_START_STATUS === 'complete' || settings.QUICK_START_STATUS === 'dismissed') return false

    // Profiles saved before Quick Start tracked completion already contain their Anki models.
    // An empty regexp for a known model is valid: the user may be using START/END.
    return !Object.keys(fields).length && !Object.keys(settings.CUSTOM_REGEXPS ?? {}).length &&
        !Object.keys(settings.FILE_LINK_FIELDS ?? {}).length && !Object.keys(settings.CONTEXT_FIELDS ?? {}).length &&
        !settings.NOTE_TYPE_RULE_MODELS?.length
}

type Strings = Record<string, string>
export interface RuleSettings {
    CUSTOM_REGEXPS?: Strings
    INACTIVE_CUSTOM_REGEXPS?: Strings
    FILE_LINK_FIELDS?: Strings
    CONTEXT_FIELDS?: Strings
    NOTE_TYPE_RULE_NAMES?: Strings
    NOTE_TYPE_RULE_MODELS?: string[]
    REGEXP_WIZARD_FIELDS?: Record<string, string[]>
}
export interface NoteTypeRule {
    name?: string
    model: string
    expression: string
    file: string
    context: string
}

function own(map: Strings | undefined, key: string): string {
    return map && Object.prototype.hasOwnProperty.call(map, key) ? map[key] : ''
}

export function readRule(settings: RuleSettings, model: string): NoteTypeRule {
    const name = own(settings.NOTE_TYPE_RULE_NAMES, model)
    return { model, ...(typeof name === 'string' && name.trim() ? { name: name.trim() } : {}), expression: currentCardExpression(own(settings.CUSTOM_REGEXPS, model)), file: own(settings.FILE_LINK_FIELDS, model),
        context: own(settings.CONTEXT_FIELDS, model) }
}

export function configuredModels(settings: RuleSettings, fields: Record<string, string[]>): string[] {
    const saved = new Set(Array.isArray(settings.NOTE_TYPE_RULE_MODELS) ? settings.NOTE_TYPE_RULE_MODELS : [])
    // Obsidian_to_Anki showed the first field by default in both mapping columns.
    // Keep the original mappings for export; infer a rule only from an actual selection.
    return Object.keys(fields).filter(model => {
        const rule = readRule(settings, model)
        const names = fields[model]
        return saved.has(model) || !!rule.expression.trim() ||
            names.indexOf(rule.file) > 0 || names.indexOf(rule.context) > 0
    })
}

export function presetId(expression: string): string {
    return selectableCardFormats.find(item => item.expression === currentCardExpression(expression))?.id ?? 'custom'
}

export function customExpressionProblem(expression: string, t: UiText): string {
    if (!expression.trim()) return t('Enter a regular expression.', 'Введите регулярное выражение.')
    if (expression === sectionCardExpression) return t('Select Heading and section to use @section.', 'Для @section выберите формат «Заголовок и текст раздела».')
    if (expression === pageCardExpression) return t('Select Whole page to use @page.', 'Для @page выберите формат «Целая страница».')
    return ''
}

/** The first, empty alternative always succeeds. Captures can be counted without
 * running the user's expression against any text on the UI thread. */
export function ruleCaptureCount(expression: string): number {
    new RegExp(expression, 'gm')
    return (new RegExp('(?:)|(?:' + expression + ')', 'm').exec('')?.length ?? 1) - 1
}

export function ruleProblem(settings: RuleSettings, fields: Record<string, string[]>, rule: NoteTypeRule, t: UiText): string {
    if (!Object.prototype.hasOwnProperty.call(fields, rule.model)) return t('Refresh note types and select a current model.', 'Обновите типы записей и выберите существующий тип.')
    const names = fields[rule.model]
    if ([rule.file, rule.context].some(value => value && !names.includes(value))) return t('Choose a field from this note type.', 'Выберите поле из этого типа записи.')
    const required = selectableCardFormats.find(preset => preset.expression === rule.expression)?.template?.required
    if (required && names.length < required) return t(`This template requires ${required} fields. This note type has ${names.length}.`,
        `Для шаблона требуется полей: ${required}. В этом типе записи: ${names.length}.`)
    if (isHeadingFormat(rule.expression) && names.length < 2) return t('A page card needs two fields.', 'Для карточки-страницы нужны два поля.')
    if (rule.expression && Object.entries(settings.CUSTOM_REGEXPS ?? {}).some(([model, expression]) =>
        model !== rule.model && currentCardExpression(expression) === currentCardExpression(rule.expression))) {
        return t('This format is already assigned to another note type.', 'Этот формат уже назначен другому типу записи.')
    }
    if (rule.expression && !isHeadingFormat(rule.expression)) {
        if (rule.expression.length > 65536) return t('The expression exceeds 65,536 characters.', 'Длина выражения превышает 65 536 символов.')
        try {
            if (!ruleCaptureCount(rule.expression)) return t('Add a capture group for the first Anki field.', 'Добавьте группу захвата для первого поля Anki.')
        } catch (error) {
            return t('Check the regular expression. ', 'Проверьте регулярное выражение. ') + String(error)
        }
    }
    return ''
}

/** Change only the selected model. Optional field mappings stay intact when Quick Start edits a format. */
export function withRule(settings: RuleSettings, rule: NoteTypeRule, remove = false, chosenFields?: readonly string[]): Required<RuleSettings> {
    const pinned = new Set(Array.isArray(settings.NOTE_TYPE_RULE_MODELS) ? settings.NOTE_TYPE_RULE_MODELS : [])
    if (remove) pinned.delete(rule.model)
    else pinned.add(rule.model)
    const names = { ...settings.NOTE_TYPE_RULE_NAMES }
    if (remove || !rule.name?.trim()) delete names[rule.model]
    else Object.defineProperty(names, rule.model, { value: rule.name.trim(), writable: true, configurable: true, enumerable: true })
    const inactive = Object.fromEntries(Object.entries(settings.INACTIVE_CUSTOM_REGEXPS ?? {}))
    delete inactive[rule.model]
    const signatures = Object.fromEntries(Object.entries(settings.REGEXP_WIZARD_FIELDS ?? {}))
    if (chosenFields && !remove) Object.defineProperty(signatures, rule.model, {
        value: [...chosenFields], writable: true, configurable: true, enumerable: true,
    })
    else if (remove || readRule(settings, rule.model).expression !== rule.expression) delete signatures[rule.model]
    return {
        NOTE_TYPE_RULE_NAMES: names,
        REGEXP_WIZARD_FIELDS: signatures,
        INACTIVE_CUSTOM_REGEXPS: inactive,
        CUSTOM_REGEXPS: { ...settings.CUSTOM_REGEXPS, [rule.model]: remove ? '' : rule.expression },
        FILE_LINK_FIELDS: { ...settings.FILE_LINK_FIELDS, [rule.model]: remove ? '' : rule.file },
        CONTEXT_FIELDS: { ...settings.CONTEXT_FIELDS, [rule.model]: remove ? '' : rule.context },
        NOTE_TYPE_RULE_MODELS: Array.from(pinned),
    }
}

/** Restore both values and missing optional keys if writing settings fails. */
export function applyRuleSettings(settings: RuleSettings, updated: RuleSettings): () => void {
    const previous = { ...settings }
    const keys = Object.keys(updated) as Array<keyof RuleSettings>
    Object.assign(settings, updated)
    return () => {
        for (const key of keys) {
            if (Object.prototype.hasOwnProperty.call(previous, key)) Object.assign(settings, { [key]: previous[key] })
            else delete settings[key]
        }
    }
}
