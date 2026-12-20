// SPDX-License-Identifier: GPL-3.0-only
import { parseAnkiIdMarker } from './anki-id-marker'
import { commentSpans } from './card-export-diagnostics'
import { OBS_CODE_REGEXP, OBS_DISPLAY_CODE_REGEXP, OBS_DISPLAY_MATH_REGEXP, OBS_INLINE_MATH_REGEXP } from './constants'
import { findMarkdownSyntaxSpans, frontmatterBounds, makeSpanLookup } from './markdown-pipeline'
import { fieldLabel, markerKey } from './marker-rule-settings'
import type { MarkerRule } from './marker-rule-settings'

export interface MarkerField {
    value: string
    start: number
    end: number
}

export interface MarkerRecord {
    start: number
    end: number
    line: number
    rule: MarkerRule
    id?: number
    idStart?: number
    fields: Record<string, MarkerField>
    insertion: number
    eol: string
}

export interface MarkerRuleIssue {
    line: number
    start: number
    end: number
    message: string
    russianMessage: string
    id?: number
}

interface Row { text: string; start: number; end: number; eol: string; line: number }

function trimmed(text: string, start: number): MarkerField {
    const value = text.trim()
    start += text.length - text.trimStart().length
    return { value, start, end: start + value.length }
}

// Markdown escapes the pipe separating table cells even in a code span.
// Keep offsets in the original text so changing a field cannot change its neighbour.
function tableCells(row: Row): MarkerField[] | undefined {
    if (!row.text.includes('|')) return
    const boundaries = [-1]
    let backslashes = 0
    for (let i = 0; i < row.text.length; i++) {
        const c = row.text[i]
        if (c === '|' && backslashes % 2 === 0) boundaries.push(i)
        backslashes = c === '\\' ? backslashes + 1 : 0
    }
    if (boundaries.length === 1) return
    boundaries.push(row.text.length)
    const cells = boundaries.slice(1).map((end, i) => {
        const start = boundaries[i] + 1
        const cell = trimmed(row.text.slice(start, end), row.start + start)
        cell.value = cell.value.replace(/\\([|\\])/gu, '$1')
        return cell
    })
    if (!cells[0].value) cells.shift()
    if (cells.length && !cells[cells.length - 1].value) cells.pop()
    return cells
}

function schemaError(rule: MarkerRule, models?: Readonly<Record<string, readonly string[]>>): string | undefined {
    const fields = rule.fields.map(mapping => mapping.anki)
    const labels = rule.fields.map(mapping => markerKey(fieldLabel(rule, mapping)))
    if (!fields.length || fields.some(name => !name) || new Set(fields).size !== fields.length ||
        labels.some(name => !name || (rule.format === 'table' ? name === 'id anki' : name === 'id' || name.includes(':'))) ||
        new Set(labels).size !== labels.length) return rule.marker
    if (models) {
        const model = Object.hasOwn(models, rule.model) ? models[rule.model] : undefined
        if (!model || !fields.includes(model[0]) || fields.some(name => !model.includes(name))) return rule.model
    }
}

interface ParsedSource { records: MarkerRecord[]; issues: MarkerRuleIssue[]; ranges: Array<[number, number]> }

function report(result: ParsedSource, row: Row, message: string, russianMessage: string, id?: number) {
    result.issues.push({ line: row.line, start: row.start, end: row.end, message, russianMessage, id })
}

function readTable(rows: Row[], i: number, rule: MarkerRule, result: ParsedSource, valid: boolean): number {
    const marker = rows[i]
    let h = i + 1
    while (h < rows.length && !rows[h].text.trim()) h++
    const headers = rows[h] && tableCells(rows[h])
    if (!headers) {
        report(result, marker, 'Expected a Markdown table after ' + rule.marker, 'После ' + rule.marker + ' ожидается таблица Markdown.')
        return i
    }
    let last = h
    while (rows[last + 1] && tableCells(rows[last + 1])) last++
    const columns = headers.map(cell => markerKey(cell.value))
    const delimiter = rows[h + 1] && tableCells(rows[h + 1])
    const keys = rule.fields.map(field => markerKey(fieldLabel(rule, field)))
    const unknown = headers.find((header, index) => !keys.includes(columns[index]) && columns[index] !== 'id anki')
    const missing = rule.fields.filter((_, n) => !columns.includes(keys[n])).map(field => fieldLabel(rule, field))
    if (!columns.includes('id anki')) missing.push('ID Anki')
    if (!delimiter || delimiter.length !== columns.length || !delimiter.every(c => /^:?-+:?$/u.test(c.value))) {
        report(result, rows[h], 'Invalid Markdown table separator.', 'Проверьте разделительную строку таблицы Markdown.')
        return last
    }
    if (missing.length || unknown || new Set(columns).size !== columns.length) {
        const absent = missing.join(', ')
        const extra = unknown?.value ?? ''
        report(result, rows[h], [missing.length && 'Missing columns: ' + absent, unknown && 'Unmapped column: ' + extra,
            new Set(columns).size !== columns.length && 'Duplicate column name'].filter(Boolean).join('. '),
        [missing.length && 'Отсутствуют столбцы: ' + absent, unknown && 'Столбец без назначения: ' + extra,
            new Set(columns).size !== columns.length && 'Название столбца повторяется'].filter(Boolean).join('. '))
        return last
    }
    if (!valid) return last
    const indexes = keys.map(key => columns.indexOf(key))
    const idIndex = columns.indexOf('id anki')
    for (let n = h + 2; n <= last; n++) {
        const row = rows[n]
        const cells = tableCells(row)!
        if (cells.length !== columns.length) {
            report(result, row, 'The row does not match the table header.', 'Число ячеек в строке отличается от числа заголовков.')
            continue
        }
        const cell = cells[idIndex]
        const parsed = cell.value ? parseAnkiIdMarker(cell.value) : undefined
        if (cell.value && (!parsed || !parsed.comment || parsed.text !== cell.value)) {
            report(result, row, 'Invalid ID Anki cell.', 'Неверное значение в служебном столбце ID Anki.')
            continue
        }
        const entries = rule.fields.map((field, j) => [field.anki, cells[indexes[j]]] as const)
        result.records.push({ rule, line: row.line, start: row.start, end: row.end, insertion: cell.start,
            eol: row.eol || marker.eol, fields: Object.fromEntries(entries),
            ...(parsed && { id: parsed.id, idStart: cell.start + cell.value.indexOf('ID:') }) })
    }
    return last
}

function readBlock(rows: Row[], i: number, rule: MarkerRule, atMarker: (row: Row) => boolean, result: ParsedSource, valid: boolean): number {
    const marker = rows[i]
    const labels = new Map(rule.fields.map(field => [markerKey(fieldLabel(rule, field)), field.anki]))
    const fields = new Map<string, MarkerField>()
    let last = i, id: number | undefined, idStart: number | undefined
    let bad: { row: Row; message: string; russian: string } | undefined
    while (rows[last + 1] && rows[last + 1].text.trim() && !atMarker(rows[last + 1])) {
        const row = rows[++last]
        if (/^\s*(?:<!--\s*)?ID\s*:/iu.test(row.text)) {
            const parsed = parseAnkiIdMarker(row.text)
            if (parsed && parsed.text === row.text.trim()) {
                id = parsed.id
                idStart = row.start + row.text.indexOf('ID:')
            } else bad ??= { row, message: 'Invalid ID marker.', russian: 'Проверьте служебную строку ID.' }
            break
        }
        const delimiter = row.text.indexOf(':')
        const label = delimiter < 0 ? '' : row.text.slice(0, delimiter).trim()
        const name = labels.get(markerKey(label))
        if (!name || fields.has(name)) {
            const shown = label || row.text.slice(0, 60)
            bad ??= { row, message: 'Unknown or repeated field: ' + shown, russian: 'Неизвестная или повторяющаяся метка: ' + shown }
        } else fields.set(name, trimmed(row.text.slice(delimiter + 1), row.start + delimiter + 1))
    }
    // A blank line accidentally inserted immediately before a linked ID must never create a second note.
    if (id === undefined) {
        let next = last + 1
        while (rows[next] && !rows[next].text.trim()) next++
        if (next > last + 1 && rows[next] && /^\s*(?:<!--\s*)?ID\s*:/iu.test(rows[next].text)) {
            last = next
            id = parseAnkiIdMarker(rows[next].text)?.id
            bad ??= { row: rows[next], message: 'Blank line before the linked ID.', russian: 'Уберите пустую строку перед привязанным ID.' }
        }
    }
    const missing = rule.fields.filter(field => !fields.has(field.anki)).map(field => fieldLabel(rule, field)).join(', ')
    if (missing) bad ??= { row: marker, message: 'Missing fields: ' + missing, russian: 'Отсутствуют метки: ' + missing }
    if (bad) report(result, bad.row, bad.message, bad.russian, id)
    else if (valid) result.records.push({ rule, id, idStart, fields: Object.fromEntries(fields), line: marker.line,
        start: marker.start, end: rows[last].end, insertion: rows[last].end, eol: marker.eol || '\n' })
    return last
}

export function readMarkerRecords(text: string, rules: readonly MarkerRule[] = [],
    models?: Readonly<Record<string, readonly string[]>>): ParsedSource {
    const result: ParsedSource = { records: [], issues: [], ranges: [] }
    if (!rules.length || !text.includes('@')) return result
    const markers = new Map<string, MarkerRule | null>()
    for (const rule of rules) {
        const key = markerKey(rule.marker)
        markers.set(key, markers.has(key) ? null : rule)
    }
    const { code, math } = findMarkdownSyntaxSpans(text, OBS_DISPLAY_CODE_REGEXP, OBS_CODE_REGEXP,
        OBS_DISPLAY_MATH_REGEXP, OBS_INLINE_MATH_REGEXP)
    const spans = [...code, ...math]
    const yaml = frontmatterBounds(text)
    if (yaml) spans.push([0, yaml.end])
    const protectedAt = makeSpanLookup([...spans, ...commentSpans(text, makeSpanLookup(spans))])
    const rows: Row[] = []
    for (const match of text.matchAll(/([^\r\n]*)(\r\n|\n|\r|$)/gu)) {
        rows.push({ text: match[1], eol: match[2], line: rows.length + 1, start: match.index, end: match.index + match[1].length })
    }
    const atMarker = (row: Row) => /^ {0,3}@/u.test(row.text) && markers.has(markerKey(row.text)) &&
        !protectedAt(row.start + row.text.indexOf('@'))
    for (let i = 0; i < rows.length; i++) {
        const row = rows[i]
        if (!atMarker(row)) continue
        const rule = markers.get(markerKey(row.text))
        if (!rule) {
            report(result, row, 'Duplicate rule marker.', 'Один маркер назначен нескольким правилам.')
            continue
        }
        const invalid = schemaError(rule, models)
        if (invalid) report(result, row, 'Invalid field mapping: ' + invalid, 'Проверьте состав полей правила: ' + invalid)
        i = rule.format === 'table' ? readTable(rows, i, rule, result, !invalid) :
            readBlock(rows, i, rule, atMarker, result, !invalid)
        result.ranges.push([row.start, rows[i].end])
    }
    return result
}
