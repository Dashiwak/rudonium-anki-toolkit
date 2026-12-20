// SPDX-License-Identifier: GPL-3.0-only
/**
 * Создаёт и распознаёт выражения мастера для карточек с разделителями. Обратное чтение настроек
 * должно восстановить тот же разделитель и порядок полей.
 */
import type { UiText } from './interface-language'

// Only canonical patterns generated here are interpreted as wizard settings.
// Their capture groups contain the user's field values; the parser appends tags/ID.
const start = String.raw`^(?![ \t]*(?:<!--[ \t]*)?ID[ \t]*:)(?:[-*+][ \t]+|(?![-*+][ \t]))`
const padding = String.raw`[ \t]*`
const end = String.raw`(?=\r?$)`
const newline = String.raw`\r?\n`
const blockStart = String.raw`^:::anki[ \t]*\r?\n`
const headerGuard = String.raw`(?![ \t]*(?::::(?:anki)?[ \t]*(?=\r?$)|(?:<!--[ \t]*)?ID[ \t]*:))`
const blockEnd = newline + ':::' + padding + end
// Each repetition consumes an entire line. An incomplete block cannot absorb another opener or an ID.
const answerLine = headerGuard + String.raw`[^\r\n]*`
const answer = '(' + String.raw`(?=[ \t]*\S)` + answerLine + '(?:' + newline + answerLine + ')*)'
const question = String.raw`([^\s](?:[^\r\n]*[^\s])?)`
const twoFieldBlock = blockStart + headerGuard + question + padding + newline + answer + blockEnd
type LineMarker = '-' | '+' | '*' | ''
export interface InferredLine { marker: LineMarker; spaced: boolean }
export type DelimitedFormat = { count: number; separator: string; multiline?: true; line?: InferredLine }

// Keep the old optional-list prefix for manually configured and previously saved rules.
function inferredStart(marker: LineMarker): string {
    const prefix = marker === '' ? String.raw`(?![-*+][ \t])` :
        marker === '-' ? '- ' : '\\' + marker + ' '
    return '^' + prefix + String.raw`(?!(?:[Tt][Aa][Gg][Ss]|(?:<!--[ \t]*)?ID)[ \t]*:)`
}

export function formattedWizardSample(layout: DelimitedFormat, values: readonly string[], eol = '\n'): string {
    if (layout.multiline) return [':::anki', values.slice(0, -1).join(' ' + layout.separator + ' '), values[values.length - 1], ':::'].join(eol)
    const join = layout.line?.spaced === false ? layout.separator : ' ' + layout.separator + ' '
    return (layout.line?.marker ? layout.line.marker + ' ' : '') + values.join(join)
}

function fieldPattern(literal: string): string {
    return String.raw`((?!${literal})\S(?:(?:(?!${literal})[^\r\n])*(?!${literal})\S)?)`
}
export function delimitedRule(count: number, separator: string, multiline = false, line?: InferredLine): string | undefined {
    if (!Number.isSafeInteger(count) || count < 2) return
    if (multiline && count === 2) return twoFieldBlock
    if (!separator || separator.trim() !== separator || /[\p{Cc}\u2028\u2029]/u.test(separator)) return
    const literal = separator.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const field = fieldPattern(literal)
    const gap = line?.spaced && !multiline ? String.raw`[ \t]+` : padding
    const between = gap + literal + gap
    const fields = multiline ? count - 1 : count
    const prefix = multiline ? blockStart + headerGuard : line ? inferredStart(line.marker) : start
    const suffix = multiline ? padding + newline + answer + blockEnd : padding + end
    if (prefix.length + fields * field.length + (fields - 1) * between.length + suffix.length > 65536) return
    return prefix + Array(fields).fill(field).join(between) + suffix
}

// Reserved negative look-ahead signatures make these normal wizard expressions
// distinguishable even if a user changes both separators. Never execute arbitrary input.
export function studyPairPrefix(kind: 'basic' | 'reverse'): string {
    return '^(?!\\x00' + kind + ')(?!@image |@cloze |[#>][ \\t]|\\d+[.)][ \\t])'
}

export function readDelimitedRule(expression: string): DelimitedFormat | undefined {
    if (typeof expression === 'string' && expression.startsWith('^(?!\\x00')) {
        for (const kind of ['basic', 'reverse'] as const) {
            const prefix = studyPairPrefix(kind)
            if (expression.startsWith(prefix)) { expression = expression.slice(prefix.length); break }
        }
    }
    if (typeof expression !== 'string' || expression.length > 65536) return
    if (expression === twoFieldBlock) return { count: 2, separator: ':', multiline: true }
    const multiline = expression.startsWith(blockStart + headerGuard)
    const marker = (['-', '+', '*', ''] as const).find(item => expression.startsWith(inferredStart(item)))
    const prefix = multiline ? blockStart + headerGuard : marker !== undefined ? inferredStart(marker) : start
    if (!expression.startsWith(prefix)) return
    const first = /^\(\(\?!((?:\\.|[^)\\])+)\)\\S/u.exec(expression.slice(prefix.length))
    if (!first) return
    const literal = first[1]
    const count = expression.split(fieldPattern(literal)).length - 1 + Number(multiline)
    const separator = literal.replace(/\\(.)/gu, '$1')
    if (marker !== undefined) {
        for (const spaced of [true, false]) {
            const line = { marker, spaced }
            if (delimitedRule(count, separator, false, line) === expression) return { count, separator, line }
        }
        return
    }
    if (delimitedRule(count, separator, multiline) === expression) return multiline ? { count, separator, multiline: true } : { count, separator }
}

type Inference = { format: DelimitedFormat } | { error: 'unsupported' | 'ambiguous' | 'fields' }

/** Infer only repeated literal separators. A single example cannot establish arbitrary regexp semantics. */
export function inferDelimitedFormat(sample: string, availableFields: number, visible: (offset: number, token: string) => boolean): Inference {
    if (!sample.trim() || sample.length > 16384) return { error: 'unsupported' }
    const lines = sample.split(/\r?\n/u)
    const multiline = lines.length > 1
    if (multiline && (lines[0] !== ':::anki' || lines[lines.length - 1] !== ':::' || lines.length < 4)) return { error: 'unsupported' }
    const header = lines[multiline ? 1 : 0]
    const bullet = !multiline && /^([-+*]) /u.exec(header)
    const marker: LineMarker = bullet ? bullet[1] as LineMarker : ''
    const content = marker ? header.slice(2) : header
    if (!content.trim() || /^\s*(?:```|~~~|<!--|(?:Tags|ID)\s*:)/iu.test(content)) return { error: 'unsupported' }
    const offset = (multiline ? sample.indexOf('\n') + 1 : 0) + (marker ? 2 : 0)
    const candidates = [...content.matchAll(/::+|\|+|=>|→|:(?=[ \t])/gu)]
        .filter(token => token[0] !== ':' || /[ \t]/u.test(content[token.index - 1] ?? ''))
        .filter(token => visible(offset + token.index, token[0]))
    const choices = new Set(candidates.map(token => token[0]))
    if (choices.size > 1) return { error: 'ambiguous' }
    if (!choices.size && !multiline) return { error: 'unsupported' }
    const separator = candidates[0]?.[0] ?? ':'
    const count = candidates.length + 1 + Number(multiline)
    if (count > availableFields) return { error: 'fields' }
    const spaced = candidates.every(m => /[ \t]/u.test(content[m.index - 1] ?? '') &&
        /[ \t]/u.test(content[m.index + m[0].length] ?? ''))
    const format: DelimitedFormat = multiline ? { count, separator, multiline: true } : { count, separator, line: { marker, spaced } }
    const expression = delimitedRule(count, separator, multiline, format.line)
    const match = expression && new RegExp(expression, 'm').exec(sample)
    if (!match || match.index !== 0 || match[0] !== sample || match.length !== count + 1) return { error: 'unsupported' }
    return { format }
}

interface RuleSources {
    CUSTOM_REGEXPS?: Record<string, string>
    REGEXP_WIZARD_FIELDS?: Record<string, string[]>
}
interface ParsedFile {
    path: string
    all_notes_to_add: readonly { modelName: string }[]
    notes_to_edit: readonly { note: { modelName: string } }[]
}

/** Check positional fields against the pinned Anki profile before using its write pipeline. */
export function generatedRuleGuard(settings: RuleSources, cached: Record<string, string[]>,
    readFields: (model: string) => Promise<unknown>, t: UiText) {
    const rules = new Map<string, number>()
    for (const [name, pattern] of Object.entries(settings.CUSTOM_REGEXPS ?? {})) {
        const rule = typeof pattern === 'string' && readDelimitedRule(pattern)
        if (rule) rules.set(name, rule.count)
    }
    const verified = new Map<string, string | undefined>()
    async function problem(model: string, count: number): Promise<string | undefined> {
        if (verified.has(model)) return verified.get(model)
        const parsed = Object.prototype.hasOwnProperty.call(cached, model) ? cached[model] : undefined
        const signatures = settings.REGEXP_WIZARD_FIELDS
        const authored = signatures && Object.prototype.hasOwnProperty.call(signatures, model)
            ? signatures[model] : parsed?.slice(0, count)
        let error: string | undefined
        try {
            const actual = await readFields(model)
            if (!Array.isArray(authored) || authored.length !== count || !Array.isArray(actual) || !Array.isArray(parsed) ||
                !authored.every((field, index) => typeof field === 'string' && !!field && field === parsed[index] && field === actual[index])) {
                error = t(`The field names or order for “${model}” changed. Refresh note types, review the field mapping in the rule wizard, then save and retry.`,
                    `Изменились имена или порядок полей типа «${model}». Обновите типы записей, проверьте поля в мастере правил, сохраните правило и повторите экспорт.`)
            }
        } catch (cause) {
            error = t(`Could not verify the Anki fields for “${model}”. Check the connection and refresh note types.`,
                `Не удалось проверить поля типа «${model}» в Anki. Проверьте подключение и обновите типы записей.`) + ' ' + String(cause)
        }
        verified.set(model, error)
        return error
    }
    return async (files: readonly ParsedFile[]): Promise<Map<string, string>> => {
        const blocked = new Map<string, string>()
        if (!rules.size) return blocked
        for (const file of files) {
            const models = new Set<string>()
            for (const note of file.all_notes_to_add) if (rules.has(note.modelName)) models.add(note.modelName)
            for (const { note } of file.notes_to_edit) if (rules.has(note.modelName)) models.add(note.modelName)
            for (const model of models) {
                const error = await problem(model, rules.get(model)!)
                if (error) { blocked.set(file.path, error); break }
            }
        }
        return blocked
    }
}
