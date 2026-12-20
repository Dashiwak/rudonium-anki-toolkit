// SPDX-License-Identifier: GPL-3.0-only
/** Visual marks are stored as spans in the unformatted string. Existing numbers survive edits. */
export interface TextMark { start: number; end: number; id: number; hint?: string }
export interface TextDraft { text: string; marks: TextMark[] }

// Reject unsupported nesting instead of flattening it into a different Anki note.
export function readTextDraft(raw: string): TextDraft | undefined {
    if (raw.length > 16384 || /[\r\n]/u.test(raw)) return
    const marks: TextMark[] = []
    let text = '', offset = 0
    for (const match of raw.matchAll(/\{\{c([1-9]\d{0,3})::([^{}\r\n]+)\}\}/gu)) {
        const before = raw.slice(offset, match.index)
        const parts = match[2].split('::')
        if (Number(match[1]) > 500 || /[{}]/u.test(before) || parts.length > 2 || parts.some(p => !p.trim()) || parts[0].startsWith('image-occlusion:')) return
        text += before
        const start = text.length
        text += parts[0]
        marks.push({start, end: text.length, id: Number(match[1]), ...(parts.length > 1 ? {hint: parts[1]} : {})})
        offset = match.index + match[0].length
    }
    const tail = raw.slice(offset)
    if (/[{}]/u.test(tail)) return
    return {text: text + tail, marks}
}

export function printTextDraft(draft: TextDraft): string {
    let source = '', offset = 0
    for (const mark of draft.marks) {
        source += draft.text.slice(offset, mark.start) + '{{c' + mark.id + '::' +
            draft.text.slice(mark.start, mark.end) + (mark.hint ? '::' + mark.hint : '') + '}}'
        offset = mark.end
    }
    return source + draft.text.slice(offset)
}

export function appendTextMark(draft: TextDraft, start: number, end: number, reserved = 0): TextDraft | undefined {
    const {text, marks} = draft
    if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end > text.length || start >= end) return
    while (start < end && /\s/u.test(text[start])) start++
    while (end > start && /\s/u.test(text[end - 1])) end--
    if (start >= end || text.slice(start, end).includes('::') || marks.some(m => start < m.end && end > m.start)) return
    // Editor offsets are UTF-16. Never split the two code units of a supplementary character.
    const splitsSurrogate = (i: number) => i > 0 && i < text.length &&
        /[\ud800-\udbff]/u.test(text[i-1]) && /[\udc00-\udfff]/u.test(text[i])
    if (splitsSurrogate(start) || splitsSurrogate(end)) return
    const id = marks.reduce((n, m) => Math.max(n, m.id), reserved) + 1
    if (id > 500) return
    return { text, marks: [...marks, {start, end, id}].sort((a,b) => a.start - b.start) }
}

export function mergeTextMarks(draft: TextDraft, indexes: Set<number>): TextDraft {
    const selected = draft.marks.filter((_m,i) => indexes.has(i))
    if (selected.length < 2) return draft
    const id = Math.min(...selected.map(m => m.id))
    return { text: draft.text, marks: draft.marks.map((m,i) => indexes.has(i) ? {...m,id} : m) }
}

export function textOrdinals(draft: TextDraft): number[] {
    return [...new Set(draft.marks.map(m => m.id))].sort((a,b) => a-b)
}

export function textParts(draft: TextDraft, current?: number, answer = false): {text:string; mark?: TextMark; active?:boolean}[] {
    const parts: {text:string; mark?: TextMark; active?:boolean}[] = []
    let from = 0
    for (const m of draft.marks) {
        if (from < m.start) parts.push({text: draft.text.slice(from, m.start)})
        const active = m.id === current
        parts.push({text: active && !answer ? '[' + (m.hint ?? '…') + ']' : draft.text.slice(m.start, m.end), mark:m, active})
        from = m.end
    }
    if (from < draft.text.length) parts.push({text:draft.text.slice(from)})
    return parts
}

/** Inserts on a separate line when a selection is only part of prose. All surrounding bytes,
 * including following Tags, pause and ID lines, are deliberately outside the replacement. */
export function studyPlacement(line: string, start: number, end: number, isCard: boolean, value: string, directive = '') {
    if (/[\r\n]/u.test(line + value + directive) || !value.trim() || !Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end > line.length || start > end)
        throw new Error('Invalid insertion range.')
    const replace = isCard || !line.trim() || start === 0 && end === line.length
    const prefix = (replace ? '' : '\n') + (directive ? directive + '\n' : '')
    return {from: replace ? 0 : line.length, to: line.length, insert: prefix + value, relative: prefix.length}
}
