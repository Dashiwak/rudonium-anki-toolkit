/*! SPDX-License-Identifier: GPL-3.0-only */
/**
 * Каталог встроенных форматов с выражениями и примерами. При добавлении формата согласуйте пример,
 * распознавание и порядок заполнения полей Anki.
 */
import type { UiText } from './interface-language'

export const pageCardExpression = '@page'
export const sectionCardExpression = '@section'

export function isHeadingFormat(expression: string): boolean {
    return expression === pageCardExpression || expression === sectionCardExpression
}

// Legacy symbolic delimiters end the block before any same-line annotation.
// Word-like delimiters also occur in ordinary text; only a separate date is unambiguous.
const symbolicEnd = /^[\p{P}\p{S}]+$/u
// Markdown indentation is significant. After a command, accept tabs and Unicode space separators
// (including a nonbreaking space pasted from a rich-text editor) without consuming a line break.
const commandSpace = String.raw`[ \t\u00a0\u1680\u2000-\u200a\u202f\u205f\u3000]`
const commandPadding = new RegExp('^' + commandSpace + '*$', 'u')
const wordEndSuffix = '(?:' + commandSpace + String.raw`+(?:\d{4}_\d{2}_\d{2}|\d{4}-\d{2}-\d{2}))?` + commandSpace + '*'
const closingSuffixPattern = new RegExp('^' + wordEndSuffix + '$', 'u')

export function explicitNoteStartLine(line: string, begin: string): boolean {
    if (!begin) return false
    const text = line.startsWith(' ') ? line.replace(/^ {0,3}/u, '') : line
    return text === begin || text.startsWith(begin) && commandPadding.test(text.slice(begin.length))
}

export function explicitNoteEndLine(line: string | undefined, end: string, begin?: string): boolean {
    if (!line || !end) return false
    if (line === end) return true
    const text = line.startsWith(' ') ? line.replace(/^ {1,3}/u, '') : line
    if (!text.startsWith(end) || begin && text.trimEnd() === begin) return false
    return symbolicEnd.test(end) || closingSuffixPattern.test(text.slice(end.length))
}

/** Match complete delimiter lines and leave an unfinished opening behind when a new block starts. */
export function explicitNotePattern(escapedBegin: string, escapedEnd: string): RegExp {
    if (!escapedBegin || !escapedEnd || escapedBegin === escapedEnd) return /(?!)/g
    const opening = ' {0,3}' + escapedBegin + commandSpace + '*'
    // Escaping a punctuation-only marker adds only backslashes, keeping it punctuation-only.
    const suffix = symbolicEnd.test(escapedEnd) ? String.raw`[^\r\n]*` : wordEndSuffix
    const excludeOpening = escapedBegin.startsWith(escapedEnd) ? '(?!' + opening + String.raw`(?=\r?$))` : ''
    const closing = excludeOpening + ' {0,3}' + escapedEnd + suffix
    const boundary = '(?:' + opening + '|' + closing + ')' + String.raw`(?=\r?$)`
    const bodyLine = '(?!' + boundary + ')' + String.raw`[^\r\n]*\r?\n`
    return new RegExp('^' + opening + String.raw`\r?\n((?:` + bodyLine + ')+)' + closing + String.raw`(?=\r?$)`, 'gm')
}

export interface CardFormatPreset {
    id: string
    expression: string
    en: string
    ru: string
    example: string
    front: string
    back: string
    template?: {
        parts: readonly string[]
        required: number
        separators: readonly string[]
        sample: (t: UiText) => string[]
    }
}

const front = 'Which Russian folk painting style do the red berries and golden leaves on the Rudonium Anki Toolkit logo resemble?'
const back = 'Khokhloma'

export function tutorialFields(t: UiText): [string, string] {
    return [t(front, 'Какую русскую народную роспись напоминают красные ягоды и золотые листья на логотипе плагина Rudonium Anki Toolkit?'),
        t(back, 'Хохлома')]
}

export function tutorialFieldValues(t: UiText, count: number): string[] {
    const [question, answer] = tutorialFields(t)
    return Array.from({ length: count }, (_value, index) => index === 0 ? question : index === 1 ? answer :
        t('Value ' + (index + 1), 'Значение ' + (index + 1)))
}

export function presetExample(preset: CardFormatPreset, t: UiText, fields?: number): string {
    if (preset.template) {
        const sample = preset.template.sample(t)
        return formatTemplateFields(preset, preset.id === 'knowledge-bullet' && fields ? sample.slice(0, Math.max(2, fields)) : sample)!
    }
    const [question, answer] = tutorialFields(t)
    return preset.example.replace(front, () => question).replace(back, () => answer)
}

export function explicitExample(begin: string, end: string, model: string, fields: readonly string[], t: UiText): string {
    const [question, answer] = tutorialFields(t)
    return [begin, model, fields[0] + ': ' + question, fields[1] + ': ' + answer, end].join('\n')
}

const oneLine = String.raw`([^\s](?:[^\r\n]*?[^\s])?)`
const end = String.raw`[ \t]*(?=\r?$)`
const remValue = String.raw`(?!::)[^\s](?:(?:(?!::)[^\r\n])*?(?!::)[^\s])?`
const remSide = '(' + remValue + ')'
const remPrefix = String.raw`^(?:[-*+][ \t]+)?` + remSide + String.raw`[ \t]*::(?!:)[ \t]*`
const remBody = remPrefix + remSide
export const legacyRemNoteExpression = remBody + end
function metadataExpression(localeSeparator: string, linked = false): string {
    const body = linked ? remPrefix + '(' + remValue + '|)' : remBody
    return body + String.raw`(?:[ \t]*::[ \t]*(?:R|[FB]=[a-z]{2,3}${localeSeparator}[A-Z]{2}\.?))*` + end
}
export const knowledgeBulletExpression = String.raw`^- (?=\S)((?:(?!::)[^\r\n])+?)[ \t]+::[ \t]+(?=\S)((?:(?!::)[^\r\n])+?)(?:[ \t]+::[ \t]+(R))?(?:[ \t]+::[ \t]+F=([a-z]{2,3}_[A-Z]{2}))?(?:[ \t]+::[ \t]+B=([a-z]{2,3}_[A-Z]{2}))?[ \t]*\r?$`

const knowledgeMarkdownExpression = knowledgeBulletExpression.replace(/\}_\[/gu, String.raw`}\\?_[`)
// Only the pass that requires a verified ID accepts an empty second slot.
const knowledgeBack = String.raw`::[ \t]+(?=\S)((?:(?!::)[^\r\n])+?)`
const linkedKnowledge = knowledgeMarkdownExpression.replace(knowledgeBack,
    () => String.raw`::(?=[ \t]|\r?$)[ \t]*((?=\S)(?:(?!::)[^\r\n])+?|)`)
const knowledgeBullet = new RegExp(linkedKnowledge)
const strictKnowledge = new RegExp(knowledgeMarkdownExpression)
const flexLinkedKnowledge = linkedKnowledge.replaceAll('[ \\t]+::[ \\t]+', '[ \\t]*::(?!:)[ \\t]*')
    .replace('[ \\t]+::(?=[ \\t]|\\r?$)', '[ \\t]*::(?!:)')
const legacyKnowledgeBullet = knowledgeBulletExpression.replace('^- ', '^[-] ')

export function isKnowledgeRule(expression: string): boolean {
    return expression === knowledgeBulletExpression || expression === legacyKnowledgeBullet
}

export interface SeparatorRepair {
    before: string
    after: string
    offsets: number[]
}

export function separatorRepair(line: string, linked: boolean): SeparatorRepair | undefined {
    if (!line.startsWith('- ') || !line.includes('::') || line.length > 16384 ||
        /:::|[\x60<>[\]{}$]|%%|:\/\/|\\(?!_)|\r|\n/u.test(line)) return
    const offsets: number[] = []
    let joins = 0
    for (const match of line.matchAll(/::/gu)) {
        if (++joins > 4) return
        const at = match.index
        const left = line[at - 1], right = line[at + 2]
        if (!left || !right) return
        const addLeft = !/[ \t]/u.test(left), addRight = !/[ \t]/u.test(right)
        if (addLeft && addRight && /[A-Za-z0-9_]/u.test(left) && /[A-Za-z0-9_]/u.test(right)) return
        if (addLeft) offsets.push(at)
        if (addRight) offsets.push(at + 2)
    }
    if (!offsets.length) return
    let after = line
    for (let i = offsets.length - 1; i >= 0; --i) after = after.slice(0, offsets[i]) + ' ' + after.slice(offsets[i])
    if (!strictKnowledge.test(after) || !linked && !/[ \t]+::[ \t]+(?:R|[FB]=[a-z]{2,3}\\?_[A-Z]{2})[ \t]*$/u.test(after)) return
    return { before: line, after, offsets }
}

export function knowledgeMatchAllowed(line: string, linked: boolean): boolean {
    return linked ? knowledgeBullet.test(line) || !!separatorRepair(line, true) : strictKnowledge.test(line)
}
export function isKnowledgeBullet(text: string, start: number): boolean {
    if (!text.startsWith('- ', start)) return false
    const lf = text.indexOf('\n', start)
    const end = lf < 0 ? text.length : lf
    return end - start <= 16384 && knowledgeMatchAllowed(text.slice(start, end).replace(/\r$/u, ''), true)
}

const previousRemNoteExpression = metadataExpression('_')
export const remNoteExpression = metadataExpression(String.raw`\\?_`)
const linkedRemNote = metadataExpression(String.raw`\\?_`, true)
const remNoteBullet = new RegExp(linkedRemNote)

export function isRemNoteBullet(text: string, start: number): boolean {
    const lf = text.indexOf('\n', start), end = lf < 0 ? text.length : lf
    return end - start <= 16384 && remNoteBullet.test(text.slice(start, end))
}

export function linkedCardPattern(expression: string): string {
    if (isKnowledgeRule(expression)) return flexLinkedKnowledge
    const current = currentCardExpression(expression)
    return current === remNoteExpression ? linkedRemNote : current
}

/** Only these positional formats identify an empty answer unambiguously beside a confirmed ID. */
export function hasLinkedAnswerSlot(format?: string): boolean {
    return format === 'study-cloze' || format === 'knowledge' || format === 'remnote' || format === 'marker-block' || format === 'marker-table'
}

export function currentCardExpression(expression: string): string {
    return expression === legacyRemNoteExpression || expression === previousRemNoteExpression ? remNoteExpression : expression
}

export function applyRemNoteMetadata(expression: string, matched: string, fields: Record<string, string>, names: readonly string[]): string[] {
    if (currentCardExpression(expression) !== remNoteExpression) return []
    const lineEnd = matched.search(/[\r\n]/)
    const parts = (lineEnd < 0 ? matched : matched.slice(0, lineEnd)).split('::')
    const authored: string[] = []
    const seen = new Set<string>()
    for (const raw of parts.slice(2)) {
        const token = raw.trim()
        const field = token === 'R' ? 'Add Reverse' : token.startsWith('B=') ? 'BackLang' : 'FrontLang'
        if (seen.has(field)) throw new Error('Repeated RemNote marker / Повторная метка RemNote: ' + field)
        seen.add(field)
        if (names.includes(field)) {
            fields[field] = token === 'R' ? 'R' : token.slice(2).replace('\\_', '_').replace(/\.$/, '')
            authored.push(field)
        } else if (field === 'Add Reverse') throw new Error('RemNote R requires an Add Reverse field / Для R требуется поле Add Reverse.')
    }
    return authored
}
const answer = String.raw`(?!(?:<!--[ \t]*)?ID[ \t]*:)` + oneLine
const cell = String.raw`[ \t]*([^|\s](?:[^|\r\n]*?[^|\s])?)[ \t]*`
const tableHead = String.raw`^\|[^|\r\n]+\|[^|\r\n]+\|[ \t]*\r?\n\|[ \t]*:?-{3,}:?[ \t]*\|[ \t]*:?-{3,}:?[ \t]*\|[ \t]*\r?\n`

export const cardFormatPresets: readonly CardFormatPreset[] = [
    { id: 'explicit', en: 'START / END', ru: 'START / END', expression: '',
        example: 'START\nBasic\nFront: ' + front + '\nBack: ' + back + '\nEND', front, back },
    { id: 'remnote', en: 'RemNote · single line', ru: 'RemNote · одна строка',
        expression: remNoteExpression,
        example: '- ' + front + ' :: ' + back, front, back },
    { id: 'neuracache', en: 'Neuracache · #flashcard', ru: 'Neuracache · #flashcard',
        expression: '^' + oneLine + String.raw`[ \t]+#flashcard[ \t]*\r?\n` + answer + end,
        example: front + ' #flashcard\n' + back, front, back },
    { id: 'qa', en: 'Question and answer · Q: / A:', ru: 'Вопрос и ответ · Q: / A:',
        expression: String.raw`^Q:[ \t]+` + oneLine + String.raw`\r?\nA:[ \t]+` + answer + end,
        example: 'Q: ' + front + '\nA: ' + back, front, back },
    { id: 'spaced', en: 'Spaced Repetition · ? separator', ru: 'Spaced Repetition · разделитель ?',
        expression: '^' + oneLine + String.raw`\r?\n\?[ \t]*\r?\n` + answer + end,
        example: front + '\n?\n' + back, front, back },
    { id: 'table', en: 'Two-column table · one card', ru: 'Два столбца таблицы · одна карточка',
        expression: tableHead + String.raw`\|` + cell + String.raw`\|` + cell + String.raw`\|` + end + String.raw`(?![ \t]*\r?\n[ \t]*\|)`,
        example: '| Front | Back |\n| --- | --- |\n| ' + front + ' | ' + back + ' |', front, back },
    { id: 'section', en: 'Heading and section · #anki-section', ru: 'Заголовок и текст раздела · #anki-section', expression: sectionCardExpression,
        example: '## ' + front + ' #anki-section\n\n' + back, front, back },
    { id: 'page', en: 'Whole page · #anki-page', ru: 'Целая страница · #anki-page', expression: pageCardExpression,
        example: '# ' + front + ' #anki-page\n\n' + back, front, back },
]

const reservedField = String.raw`(?!(?:<!--[ \t]*)?(?:[Ii][Dd]|[Tt][Aa][Gg][Ss])[ \t]*:)`
const lineField = reservedField + oneLine
const arrowField = reservedField + String.raw`((?=\S)(?:(?!>>)[^\r\n])+?)(?<!\s)`
const tabField = reservedField + String.raw`([^\s](?:[^\t\r\n]*?[^\s])?)`
const vocabulary = (t: UiText): string[] => [t('lacquer', 'лак'), t('a protective coating', 'защитное покрытие'),
    t('The spoon is coated with lacquer.', 'Ложка покрыта лаком.')]
export const standardKnowledgeExpression = String.raw`^-[ \t]+((?=\S)(?:(?!::)[^\r\n])+?)[ \t]+::[ \t]+((?=\S)(?:(?!::)[^\r\n])+?)(?:[ \t]+::[ \t]+(R))?(?:[ \t]+::[ \t]+F=([a-z]{2}_[A-Z]{2}))?(?:[ \t]+::[ \t]+B=([a-z]{2}_[A-Z]{2}))?[ \t]*\r?$`

/** Use only bundled expressions for round trips; refuse to discard or reinterpret a populated field. */
export function formatTemplateFields(preset: CardFormatPreset, values: readonly string[]): string | undefined {
    const template = preset.template
    if (!template || values.length < template.required || values.some(value => value && /[\r\n]/u.test(value))) return
    const knowledge = preset.id === 'knowledge-bullet'
    const count = knowledge ? 5 : template.parts.length - 1
    if (values.slice(count).some(Boolean)) return
    const [question, answer, reverse, frontLang, backLang] = values
    const body = knowledge ? '- ' + [question, answer, reverse, frontLang && 'F=' + frontLang, backLang && 'B=' + backLang].filter(Boolean).join(' :: ') :
        template.parts.slice(1).reduce((text, part, index) => text + values[index] + part, template.parts[0])
    if (body.length > 16384) return
    const match = new RegExp(preset.expression, 'm').exec(body)
    return match && match[0] === body && match.slice(1).every((field, index) => (field ?? '') === (values[index] ?? '')) ? body : undefined
}

function standardPreset(id: string, en: string, ru: string, expression: string, parts: readonly string[], separators: readonly string[],
    sample: (t: UiText) => string[] = tutorialFields): CardFormatPreset {
    const values = sample(english => english)
    const preset = { id, en, ru, expression, front: values[0], back: values[1], example: '',
        template: { parts, required: parts.length - 1, separators, sample } }
    preset.example = formatTemplateFields(preset, values)!
    return preset
}

export const regexpTemplates: readonly CardFormatPreset[] = [
    standardPreset('knowledge-bullet', 'Knowledge · R, F=, B=', 'Knowledge · R, F=, B=', standardKnowledgeExpression,
        ['- ', ' :: ', ''], ['::'], t => [...tutorialFields(t), 'R', 'en_US', 'de_DE']),
    standardPreset('remnote-forward', 'RemNote · question >> answer', 'RemNote · вопрос >> ответ',
        '^' + arrowField + String.raw`[ \t]+>>(?!>)[ \t]+` + arrowField + end, ['', ' >> ', ''], ['>>']),
    standardPreset('question-callout', 'Obsidian · question callout', 'Obsidian · выноска с вопросом',
        String.raw`^>[ \t]+\[!question\][ \t]+` + lineField + String.raw`[ \t]*\r?\n>[ \t]+(?![ \t]|\[!)` + lineField + end,
        ['> [!question] ', '\n> ', ''], []),
    standardPreset('definition-list', 'Glossary · term and definition', 'Глоссарий · термин и определение',
        String.raw`^(?![:>#-][ \t])` + lineField + String.raw`[ \t]*\r?\n:[ \t]+` + lineField + end,
        ['', '\n: ', ''], []),
    standardPreset('card-list', 'List · #card and nested answer', 'Список · #card и вложенный ответ',
        String.raw`^-[ \t]+#card[ \t]+` + lineField + String.raw`[ \t]*\r?\n {2,3}-[ \t]+(?![ \t]|#card(?:[ \t]|$))` + lineField + end,
        ['- #card ', '\n  - ', ''], []),
    standardPreset('tsv-pair', 'Tab-separated · two fields', 'Табуляция · два поля',
        '^' + tabField + String.raw` *\t *` + tabField + String.raw` *(?=\r?$)`, ['', '\t', ''], ['\t']),
    standardPreset('tsv-triple', 'Tab-separated · three fields', 'Табуляция · три поля',
        '^' + tabField + String.raw` *\t *` + tabField + String.raw` *\t *` + tabField + String.raw` *(?=\r?$)`, ['', '\t', '\t', ''], ['\t'], vocabulary),
    standardPreset('vocabulary-example', 'Vocabulary · word, meaning, example', 'Словарь · слово, значение, пример',
        String.raw`^Word:[ \t]+` + lineField + String.raw`[ \t]*\r?\nMeaning:[ \t]+` + lineField + String.raw`[ \t]*\r?\nExample:[ \t]+` + lineField + end,
        ['Word: ', '\nMeaning: ', '\nExample: ', ''], [], vocabulary),
]

export const selectableCardFormats = [...cardFormatPresets, ...regexpTemplates]
export const namedCardExpressions: ReadonlySet<string> = new Set(selectableCardFormats
    .filter(preset => preset.expression && !isHeadingFormat(preset.expression)).map(preset => preset.expression))

export const tableCardExpression = cardFormatPresets.find(preset => preset.id === 'table')!.expression

export function cardRegexpWithSuffix(expression: string, tags: string, id: string): string {
    const gap = expression === tableCardExpression && (tags || id) ? String.raw`(?:\r?\n[ \t]*(?=\r?$))?` : ''
    const pattern = id ? linkedCardPattern(expression) : isKnowledgeRule(expression) ? knowledgeMarkdownExpression : currentCardExpression(expression)
    return pattern + gap + tags + id
}

const tableBody = new RegExp(tableCardExpression)
export function tableIdSpacing(text: string, position: number, marker: string): string {
    let end = position
    if (end > 0 && text[end - 1] === '\n') end--
    if (end > 0 && text[end - 1] === '\r') end--
    let last = end
    while (last && (text[last - 1] === ' ' || text[last - 1] === '\t')) last--
    if (!last || text[last - 1] !== '|' || !/^(?:[ \t]*\r?\n)*[ \t]*(?:<!--[ \t]*)?ID:/u.test(marker)) return marker
    const data = text.lastIndexOf('\n', last - 1)
    const separator = data > 0 ? text.lastIndexOf('\n', data - 1) : -1
    if (separator < 0) return marker
    const start = separator > 0 ? text.lastIndexOf('\n', separator - 1) + 1 : 0
    if (!tableBody.test(text.slice(start, end))) return marker
    const eol = text[data - 1] === '\r' ? '\r\n' : '\n'
    return eol.repeat(position > end ? 1 : 2) + marker.replace(/^(?:[ \t]*\r?\n)*/u, '')
}
