// SPDX-License-Identifier: GPL-3.0-only
/**
 * Читает и сохраняет правила формата и полей для модели Anki. При миграции старых настроек
 * учитывается выбор первого поля, который старый плагин подставлял по умолчанию.
 */
import { remNoteExpression, isKnowledgeRule, currentCardExpression, selectableCardFormats, isHeadingFormat, sectionCardExpression, pageCardExpression } from './card-format-presets'
import { studyRule } from './study-rules'
import { readDelimitedRule } from './delimited-rule'
import type { UiText } from './interface-language'

import type { PluginSettings } from './interfaces/settings-interface'

type FormatSettings = Pick<PluginSettings, 'UPSTREAM_REVIEW_PENDING' | 'QUICK_START_STATUS' | 'CUSTOM_REGEXPS' | 'FILE_LINK_FIELDS' |
    'CONTEXT_FIELDS' | 'NOTE_TYPE_RULE_MODELS' | 'MARKDOWN_RULES'>

export function needsFormatSetup(settings: FormatSettings, fields: Readonly<Record<string, readonly string[]>>): boolean {
    if (settings.UPSTREAM_REVIEW_PENDING || settings.QUICK_START_STATUS === 'pending') return true
    if (settings.QUICK_START_STATUS === 'complete' || settings.QUICK_START_STATUS === 'dismissed') return false

    // Profiles saved before Quick Start tracked completion already contain their Anki models.
    // An empty regexp for a known model is valid: the user may be using START/END.
    return !Object.keys(fields).length && !Object.keys(settings.CUSTOM_REGEXPS ?? {}).length &&
        !Object.keys(settings.FILE_LINK_FIELDS ?? {}).length && !Object.keys(settings.CONTEXT_FIELDS ?? {}).length &&
        !settings.NOTE_TYPE_RULE_MODELS?.length && !settings.MARKDOWN_RULES?.length
}

type Strings = Record<string, string>
export interface TransferredRule extends NoteTypeRule {
    fields: string[]
    id?: number
    inactive?: boolean
}
export interface RuleTransfer {
    original: TransferredRule[]
    held: TransferredRule[]
    bound: Record<string, { fields: string[]; id?: number }>
}
export interface RuleSettings {
    RULE_TRANSFER?: RuleTransfer
    STUDY_BINDINGS?: Record<string, { id: number; fields: string[]; kind: import('./study-rules').StudyKind }>
    MARKDOWN_RULES?: import('./marker-rule-settings').MarkerRule[]
    CUSTOM_REGEXPS?: Strings
    INACTIVE_CUSTOM_REGEXPS?: Strings
    FILE_LINK_FIELDS?: Strings
    CONTEXT_FIELDS?: Strings
    NOTE_TYPE_RULE_NAMES?: Strings
    NOTE_TYPE_RULE_MODELS?: string[]
    REGEXP_WIZARD_FIELDS?: Record<string, string[]>
}
export type CompleteRuleSettings = Required<Omit<RuleSettings, 'RULE_TRANSFER'>> & Pick<RuleSettings, 'RULE_TRANSFER'>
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
        if (!saved.has(model) && !rule.expression && settings.RULE_TRANSFER?.held.some(item => item.model === model)) return false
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

type SeparatorClaim = { token: string; marker?: string; count?: number }

/** Compare only syntax we can identify without evaluating user code. A list-only
 * row and a bare row are disjoint. A table or a marked block owns a separate scope. */
function separatorClaim(expression: string): SeparatorClaim | undefined {
    const row = readDelimitedRule(expression)
    if (row && !row.multiline) return { token: row.separator, marker: row.line?.marker, count: row.count }
    const current = currentCardExpression(expression)
    if (current === remNoteExpression) return { token: '::' }
    if (isKnowledgeRule(current)) return { token: '::', marker: '-' }
    const preset = selectableCardFormats.find(p => p.expression === current && p.template?.separators.length)
    if (preset?.template) return { token: preset.template.separators[0], count: preset.template.required,
        ...(preset.id === 'knowledge-bullet' ? { marker: '-' } : {}) }
    // Simple custom two-capture forms. More complex patterns are checked on actual worker results.
    const simple = /^\^?\(\.[+*]\??\)(?:\\s[*+]| +)?([:|?=>~→/!#%@&+-]{1,12})(?:\\s[*+]| +)?\(\.[+*]\??\)\$?$/u.exec(expression)
    if (simple) return { token: simple[1] }
}

export function duplicateRuleProblem(settings: RuleSettings, name: string, value: string, t: UiText): string {
    if (!value) return ''
    // Recognize a literal choice between two captures without executing the expression.
    // The user's full regexp may also contain alternation inside a field, which is not a delimiter.
    const alternatives = /^\^?\(\.[+*]\??\)(?:\\s[*+]| +)?\(\?:([:=>~→/!#%@&+-]{1,12}(?:\|[:=>~→/!#%@&+-]{1,12})+)\)(?:\\s[*+]| +)?\(\.[+*]\??\)\$?$/u.exec(value)
    if (alternatives && new Set(alternatives[1].split('|')).size > 1)
        return t('Choose a single separator for “' + name + '”.',
            'Для типа «' + name + '» укажите один разделитель вместо «' + alternatives[1].split('|').join('», «') + '».')
    const claim = separatorClaim(value)
    const study = studyRule(value)
    for (const [other, expr] of Object.entries(settings.CUSTOM_REGEXPS ?? {})) {
        if (other === name || !expr) continue
        const sibling = claim && separatorClaim(expr)
        if (claim && sibling && claim.token === sibling.token &&
            (claim.marker === undefined || sibling.marker === undefined || claim.marker === sibling.marker) &&
            (claim.count === undefined || sibling.count === undefined || claim.count === sibling.count)) {
            const token = claim.token === '\t' ? t('Tab', 'табуляция') : claim.token
            return t('Another rule already handles this syntax. “' + token + '” matches both “' + other + '” and “' + name + '”. Change one separator.',
                'Разделитель «' + token + '» подходит и для «' + other + '», и для «' + name + '». Измените один из разделителей.')
        }
        if (currentCardExpression(value) === currentCardExpression(expr) ||
            ((study?.kind === 'image' || study?.kind === 'cloze') && studyRule(expr)?.kind === study.kind)) {
            return t('This format is already assigned to another note type. Check “' + other + '” and “' + name + '”.',
                'Один формат назначен типам «' + other + '» и «' + name + '». Оставьте одно правило.')
        }
    }
    return ''
}

/** Also check imported profiles and stale settings. A renamed type may appear under
 * two different keys, but a stable Anki model ID can own just one primary rule. */
export function ruleSetProblem(settings: RuleSettings, t: UiText): string {
    const seen = new Set<string>()
    for (const name of settings.NOTE_TYPE_RULE_MODELS ?? []) {
        if (seen.has(name)) return t('Edit the existing rule for “' + name + '”.',
            'Для типа «' + name + '» уже есть правило. Используйте «Изменить».')
        seen.add(name)
    }
    const owners = new Map<number, string>()
    for (const [name, expression] of Object.entries(settings.CUSTOM_REGEXPS ?? {})) {
        if (!expression) continue
        const id = settings.STUDY_BINDINGS?.[name]?.id
        if (id !== undefined && Number.isSafeInteger(id)) {
            const owner = owners.get(id)
            if (owner !== undefined) return t('“' + owner + '” and “' + name + '” reference the same Anki note type. Keep one rule.',
                '«' + owner + '» и «' + name + '» ссылаются на один тип Anki. Оставьте одно правило.')
            owners.set(id, name)
        }
        const issue = duplicateRuleProblem(settings, name, expression, t)
        if (issue) return issue
    }
    return ''
}

export function ruleProblem(settings: RuleSettings, fields: Record<string, string[]>, rule: NoteTypeRule, t: UiText): string {
    if (!Object.prototype.hasOwnProperty.call(fields, rule.model)) return t('Refresh note types and select a current model.', 'Обновите типы записей и выберите существующий тип.')
    const names = fields[rule.model]
    if ([rule.file, rule.context].some(value => value && !names.includes(value))) return t('Choose a field from this note type.', 'Выберите поле из этого типа записи.')
    const study = studyRule(rule.expression)
    if (study) {
        if (names.length < 2 || [rule.file, rule.context].some(x => !!x && names.indexOf(x) < 2))
            return t('Keep the two content fields separate from links and context.', 'Для ссылки и контекста выберите отдельные поля.')
    }
    const collision = duplicateRuleProblem(settings, rule.model, rule.expression, t)
    if (collision) return collision
    const required = selectableCardFormats.find(preset => preset.expression === rule.expression)?.template?.required
    if (required && names.length < required) return t(`This template requires ${required} fields. This note type has ${names.length}.`,
        `Для шаблона требуется полей: ${required}. В этом типе записи: ${names.length}.`)
    if (isHeadingFormat(rule.expression) && names.length < 2) return t('A page card needs two fields.', 'Для карточки-страницы нужны два поля.')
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
export function withRule(settings: RuleSettings, rule: NoteTypeRule, remove = false, chosenFields?: readonly string[]): CompleteRuleSettings {
    const bindings = { ...settings.STUDY_BINDINGS }
    if (remove || studyRule(rule.expression)?.kind !== bindings[rule.model]?.kind) delete bindings[rule.model]
    const pinned = new Set(Array.isArray(settings.NOTE_TYPE_RULE_MODELS) ? settings.NOTE_TYPE_RULE_MODELS : [])
    if (remove) pinned.delete(rule.model)
    else pinned.add(rule.model)
    const names = { ...settings.NOTE_TYPE_RULE_NAMES }
    if (remove || !rule.name?.trim()) delete names[rule.model]
    else Object.defineProperty(names, rule.model, { value: rule.name.trim(), writable: true, configurable: true, enumerable: true })
    const inactive = Object.fromEntries(Object.entries(settings.INACTIVE_CUSTOM_REGEXPS ?? {}))
    // A shadow copy can belong to a different type that once had the same name.
    // Only the explicit matching action is allowed to consume a held rule.
    const transfer = settings.RULE_TRANSFER ? structuredClone(settings.RULE_TRANSFER) : undefined
    if (!transfer?.held.some(r => r.model === rule.model) && remove) delete inactive[rule.model]
    if (remove && transfer) delete transfer.bound[rule.model]
    const signatures = Object.fromEntries(Object.entries(settings.REGEXP_WIZARD_FIELDS ?? {}))
    if (chosenFields && !remove) Object.defineProperty(signatures, rule.model, {
        value: [...chosenFields], writable: true, configurable: true, enumerable: true,
    })
    else if (remove || readRule(settings, rule.model).expression !== rule.expression) delete signatures[rule.model]
    return {
        ...(transfer ? { RULE_TRANSFER: transfer } : {}),
        STUDY_BINDINGS: bindings,
        MARKDOWN_RULES: settings.MARKDOWN_RULES ?? [],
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
