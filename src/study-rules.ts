// SPDX-License-Identifier: GPL-3.0-only
/** Four user-editable formats. Canonical expressions identify the format even after a profile
 * transfer. Only exact, locally regenerated expressions are ever evaluated on the UI thread.
 */
import { delimitedRule, readDelimitedRule, studyPairPrefix } from './delimited-rule'
import { normalizeMasks } from './mask-codec'

export type StudyKind = 'basic' | 'reverse' | 'cloze' | 'image'
export interface StudyOptions {
    kind: StudyKind
    separator: string
    curly: boolean
    highlights: boolean
    hideAll: boolean
    tool: 'rect' | 'ellipse' | 'polygon'
}

const defaultOptions: StudyOptions = { kind: 'basic', separator: '::', curly: false, highlights: false, hideAll: false, tool: 'rect' }
const mediaRow = String.raw`@image (\{\{c[1-9]\d{0,2}::image-occlusion:[^\r\n]*?\}\}) (!\[\[[^\[\]\r\n]+\]\])(?=\r?$)`
const clozeBody = String.raw`((?:(?! \|\| )[^\r\n])+)(?: \|\| ([^\r\n]+))?(?=\r?$)`
const nativeCloze = String.raw`(?!@image |@cloze |[-+*#>][ \t]|\d+[.)][ \t])(?=[^\r\n]*\{\{c[1-9]\d{0,2}::(?!image-occlusion:))`
const shortCloze = '(?:@cloze |' + nativeCloze + ')'
const invalidSeparator = /[\s\p{Cc}\p{L}\p{N}\\\x60{}[\]]/u

/** The noncapturing prefix includes the user's mode. Changing an editor preference does
 * not change which masks own the existing cards. Preserve old wizard expressions as-is. */
export function studyExpression(kind: StudyKind, options: Partial<StudyOptions> = {}): string {
    if (kind === 'image') {
        const tool = options.tool === 'ellipse' || options.tool === 'polygon' ? options.tool : 'rect'
        return '^(?!\\x00io-' + tool + '-' + Number(!!options.hideAll) + ')' + mediaRow
    }
    if (kind === 'cloze') {
        const flags = Number(!!options.curly) + 2 * Number(!!options.highlights)
        return '^(?!\\x00cz-' + flags + ')' + (flags ? shortCloze : nativeCloze) + clozeBody
    }
    const sep = options.separator ?? (kind === 'reverse' ? ':::' : '::')
    if (!sep || sep.length > 12 || invalidSeparator.test(sep) || [':', '||', '==', '|', '---'].includes(sep))
        throw new Error('Choose a distinct punctuation separator. / Укажите отдельный разделитель из знаков препинания.')
    const pattern = delimitedRule(2, sep, false, { marker: '', spaced: true })!
    return studyPairPrefix(kind) + pattern
}

export function studyRule(expression: string): StudyOptions | undefined {
    if (!expression || typeof expression !== 'string' || !expression.startsWith('^(?!\\x00')) return
    const options = { ...defaultOptions }
    const io = /^\^\(\?!\\x00io-(rect|ellipse|polygon)-([01])\)/u.exec(expression)
    const cz = /^\^\(\?!\\x00cz-([0123])\)/u.exec(expression)
    if (io) {
        options.kind = 'image'
        options.tool = io[1] as StudyOptions['tool']
        options.hideAll = io[2] === '1'
    } else if (cz) {
        options.kind = 'cloze'
        options.curly = !!(Number(cz[1]) & 1)
        options.highlights = !!(Number(cz[1]) & 2)
    } else {
        const rule = readDelimitedRule(expression)
        if (!rule || !rule.line?.spaced || rule.count !== 2) return
        options.kind = expression.startsWith(studyPairPrefix('reverse')) ? 'reverse' : 'basic'
        options.separator = rule.separator
    }
    try { if (studyExpression(options.kind, options) === expression) return options }
    catch { /* Leave arbitrary user regexps in the custom expression editor. */ }
}

const nativeToken = /\{\{c([1-9]\d{0,2})::([^{}\r\n]+)\}\}/gu
const unsafeRow = /[\p{Cc}\u2028\u2029]|<!--|-->|%%|(?:^|\s)ID:\s*\d+/iu
export function validStudyCloze(text: string): boolean {
    if (!text || text.length > 16384 || text.trim() !== text || unsafeRow.test(text) ||
        /[<>\x60]|\|\||image-occlusion:|(?:^|\s)::+(?:\s|$)/iu.test(text)) return false
    let count = 0, invalid = false
    const rest = text.replace(nativeToken, (_token, id: string, value: string) => {
        count++
        const fields = value.split('::')
        if (Number(id) > 500 || fields.length > 2 || fields.some(part => !part.trim())) invalid = true
        return ''
    })
    return count > 0 && !invalid && !/[{}]/u.test(rest)
}

/** A plain highlight or a code fragment never starts a note. Short forms require
 * the explicit @cloze prefix. Reserve manual ordinals first to avoid regrouping. */
function normalizeCloze(front: string, options: StudyOptions): string {
    if (!options.curly && !options.highlights) return front
    const used = new Set<number>(Array.from(front.matchAll(/\{\{c(\d+)::/gu), m => Number(m[1])))
    let n = 1
    return front.replace(/\{\{[^{}]*\}\}|(?<!\{)\{([^{}]+)\}(?!\})|==([^=\r\n]+)==/gu,
        (token, curly: string | undefined, highlight: string | undefined) => {
            if (!(curly && options.curly || highlight && options.highlights)) return token
            while (used.has(n)) n++
            return '{{c' + n++ + '::' + (curly ?? highlight) + '}}'
        })
}

export function readStudyRow(options: StudyOptions, line: string): [string, string] | undefined {
    if (!line || line.length > 16384 || unsafeRow.test(line)) return
    const parts = new RegExp(studyExpression(options.kind, options), 'u').exec(line)
    if (!parts) return
    const [, first, second = ''] = parts
    if (options.kind === 'image') {
        const masks = normalizeMasks(first)
        const path = second.slice(3, -2)
        if (!masks || /^(?:\/|[a-z]+:)|(?:^|\/)\.\.?(?:\/|$)|[|#\\:*?"<>]/iu.test(path) ||
            !/\.(?:png|jpe?g|gif|webp|svg|bmp)$/iu.test(path)) return
        return [masks, second]
    }
    if (options.kind === 'cloze') {
        const front = line.startsWith('@cloze ') ? normalizeCloze(first, options) : first
        if (!validStudyCloze(front) || /[{}<>]|\|\||\s::+\s/u.test(second) || second.trim() !== second) return
        return [front, second]
    }
    if (first.includes('::') || second.includes('::') || /^(?:[-+*#>]\s|\d+[.)]\s|@image |@cloze )/u.test(line)) return
    return [first, second]
}

/** Keep all generated data in a single row. The existing worker appends ID and lifecycle markers. */
export function formatStudyRow(options: StudyOptions, front: string, back: string): string {
    const row = options.kind === 'image' ? '@image ' + front + ' ' + back :
        options.kind === 'cloze' ? front + (back ? ' || ' + back : '') : front + ' ' + options.separator + ' ' + back
    const pair = readStudyRow(options, row)
    if (!pair || pair[0] !== front || pair[1] !== back)
        throw new Error('Check the fields and separators. / Проверьте поля и разделители карточки.')
    return row
}
