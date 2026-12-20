// SPDX-License-Identifier: GPL-3.0-only
import type { UiText } from './interface-language'

export interface MarkerField { anki: string; markdown: string }
export interface MarkerRule {
    model: string
    marker: string
    format: 'table' | 'block'
    useAnkiNames: boolean
    fields: MarkerField[]
}

export function markerKey(value: string): string {
    return value.trim().normalize('NFC').toLowerCase()
}

export function fieldLabel(rule: MarkerRule, field: MarkerField): string {
    return (rule.useAnkiNames ? field.anki : field.markdown).trim()
}

export function markerRuleProblem(rule: MarkerRule, fields: Record<string, string[]>, others: readonly MarkerRule[], t: UiText): string {
    if (!/^@[\p{L}][\p{L}\p{M}\p{N}_-]*$/u.test(rule.marker)) return t('Enter a marker such as @words.', 'Введите маркер, например @словарь.')
    if (others.some(other => markerKey(other.marker) === markerKey(rule.marker))) return t('This marker already has a rule in this profile.', 'Этот маркер уже используется в данном профиле.')
    const names = Object.hasOwn(fields, rule.model) ? fields[rule.model] : undefined
    if (!names?.length) return t('Select a current Anki note type.', 'Выберите существующий тип записи Anki.')
    const ankiNames = rule.fields.map(pair => pair.anki)
    if (ankiNames.some(name => !names.includes(name))) return t('A mapped Anki field is missing. Update the mapping.', 'Поле Anki отсутствует. Обновите соответствие.')
    if (new Set(ankiNames).size !== ankiNames.length) return t('Each Anki field can be selected once.', 'Поле Anki можно выбрать только один раз.')
    if (!ankiNames.includes(names[0])) return t('Include the first Anki field: ', 'Добавьте первое поле Anki: ') + names[0]
    const labels = rule.fields.map(pair => fieldLabel(rule, pair))
    if (labels.some(label => !label || /[\r\n]/u.test(label))) return t('Enter a single-line name for every field.', 'Введите однострочное название каждого поля.')
    if (rule.format === 'block' && labels.some(label => label.includes(':'))) return t('A text label cannot contain a colon.', 'В метке текстового поля нельзя использовать двоеточие.')
    if (rule.format === 'block' && labels.some(label => markerKey(label) === 'id')) return t('ID is reserved for the record ID.', 'ID — служебная метка.')
    if (rule.format === 'table' && labels.some(label => markerKey(label) === 'id anki')) return t('ID Anki is reserved for the record ID.', 'ID Anki — служебный столбец.')
    if (new Set(labels.map(markerKey)).size !== labels.length) return t('Markdown names must be distinct.', 'Названия в Markdown должны быть уникальны.')
    return ''
}

/** Only replace the edited snapshot. Never silently overwrite changes from another open window. */
export function replaceMarkerRule(rules: readonly MarkerRule[], original: MarkerRule | undefined, next: MarkerRule | undefined, t: UiText): MarkerRule[] {
    const index = original ? rules.findIndex(item => markerKey(item.marker) === markerKey(original.marker)) : -1
    if (original && (index < 0 || JSON.stringify(rules[index]) !== JSON.stringify(original))) {
        throw new Error(t('The rule changed. Reopen it and try again.', 'Правило изменилось. Откройте его заново.'))
    }
    const result = rules.slice()
    if (index >= 0) result.splice(index, 1)
    if (next) {
        if (result.some(rule => markerKey(rule.marker) === markerKey(next.marker))) {
            throw new Error(t('Another rule uses this marker.', 'Этот маркер уже используется другим правилом.'))
        }
        result.splice(index < 0 ? result.length : index, 0, structuredClone(next))
    }
    return result
}
