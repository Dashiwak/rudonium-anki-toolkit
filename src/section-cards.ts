// SPDX-License-Identifier: GPL-3.0-only
import { parseAnkiIdMarker, looksLikeAnkiIdMarker } from './anki-id-marker'
import { editorPreviewMetadata } from './card-preview-metadata'
import { sectionCardExpression } from './card-format-presets'
import { findIdMarkers } from './duplicate-markers'
import type { DuplicateMarkerSyntax } from './duplicate-markers'
import { readSuspendLine } from './suspend-label'
import { readRecoveryMarker } from './export-recovery'
import { rawHtmlElementSpans } from './id-marker-literals'
import { maskMarkdownSpans } from './markdown-pipeline'
import type { PageCard } from './page-card'

/** A section owns its heading, its optional link immediately below it and its answer.
 * Work with original UTF-16 offsets so cursor previews, the ID writer and return edits
 * all address exactly the same bytes, including in notes with CRLF line endings. */
export function readSectionCards(text: string, expressions: Readonly<Record<string, string>>,
    page?: PageCard | null, syntax?: DuplicateMarkerSyntax): PageCard[] {
    if (!text.includes('#anki-section')) return []
    const models = Object.keys(expressions).filter(model => expressions[model] === sectionCardExpression)
    if (!models.length) return []
    // The private suffix of a whole-page card may contain examples of any card format.
    if (page?.answerBoundary !== undefined) text = text.slice(0, page.answerBoundary)
    const recovery = readRecoveryMarker(text)
    if (recovery) {
        if (!text.startsWith(recovery.clean)) throw new Error('Finish the pending export first. / Сначала завершите незаконченный экспорт.')
        text = recovery.clean
    }
    const headings = editorPreviewMetadata(maskMarkdownSpans(text, rawHtmlElementSpans(text))).headings ?? []
    const sections: PageCard[] = []
    // End this answer at the next peer or ancestor. A tagged child also starts a new
    // card, so a paragraph can never be exported as the answer to two questions.
    let boundary = text.length
    const nextByLevel: number[] = Array(7).fill(text.length)
    for (let i = headings.length - 1; i >= 0; i--) {
        const { position, level, heading } = headings[i]
        // The writer inserts its plain ID directly below the tagged heading. A thematic
        // break immediately after that ID must not turn the service line into a Setext heading.
        if (position.start.line !== position.end.line) {
            const title = heading.split('\n')
            if ((title.length === 1 || title.length === 2 && readSuspendLine(title[0], syntax)) &&
                parseAnkiIdMarker(title[title.length - 1])) continue
        }
        const lineStart = position.start.offset - position.start.col
        const start = lineStart === 0 && text.startsWith('\uFEFF') ? 1 : lineStart
        const at = position.end.offset
        const headingLine = text.slice(start, at)
        const match = /^( {0,3}#{1,6}[ \t]+)(\S.*?)[ \t]+#anki-section(?:[ \t]+#+)?[ \t]*$/u.exec(headingLine)
        if (match && /(?:^|\s)#anki-section$/u.test(heading)) {
            if (page) throw new Error('Choose either a whole-page card or section cards in this note. / Выберите для заметки карточку-страницу или карточки из разделов.')
            if (models.length !== 1) throw new Error('Choose one note type for #anki-section. / Выберите один тип записи для #anki-section.')
            const end = Math.min(boundary, ...nextByLevel.slice(1, level + 1))
            const eol = text.startsWith('\r\n', at) ? '\r\n' : '\n'
            const insertion = Math.min(at + eol.length, end)
            const rows = /^([^\r\n]*)(?:\r?\n([^\r\n]*))?/u.exec(text.slice(insertion, end))!
            let idStart = insertion, idLine = rows[1]
            // A suspension directive belongs to the linked note only when its ID follows it.
            if (rows[2] && looksLikeAnkiIdMarker(rows[2]) && readSuspendLine(idLine, syntax)) {
                idLine = rows[2]
                idStart += rows[0].length - idLine.length
            }
            const marker = parseAnkiIdMarker(idLine)
            if (!marker && looksLikeAnkiIdMarker(idLine)) throw new Error('Invalid ID below the section heading. / Проверьте ID под заголовком раздела.')
            const idEnd = marker && idStart + idLine.length
            let answer = insertion
            if (idEnd !== undefined) {
                const newline = text.indexOf('\n', idEnd)
                answer = newline < 0 ? end : Math.min(end, newline + 1)
            }
            if (marker) {
                const tags = /^<!-- anki-bidirectional-tags:[^\r\n]*-->[ \t]*(?:\r?\n|$)/u.exec(text.slice(answer, end))
                if (tags) answer += tags[0].length
            }
            const raw = text.slice(answer, end)
            const backStart = answer + (/^(?:[ \t]*\r?\n)*/u.exec(raw)?.[0].length ?? 0)
            const backEnd = end - (/(?:\r?\n[ \t]*)+$/u.exec(text.slice(backStart, end))?.[0].length ?? 0)
            const back = text.slice(backStart, backEnd).replace(/\r\n/gu, '\n')
            if (!back.trim()) throw new Error(`Add an answer below the heading on line ${position.start.line + 1}. / Добавьте ответ под заголовком в строке ${position.start.line + 1}.`)
            // A thematic break at the start of this fragment is never the file's YAML opener.
            if (back.includes('ID:') && findIdMarkers('\n' + back, syntax).length) throw new Error('A linked card occurs inside a section answer. Separate the cards with a heading. / В ответе есть другая связанная карточка. Разделите карточки заголовком.')
            const front = match[2], frontStart = start + match[1].length
            sections.push({ model: models[0], start, end: backEnd, front, frontStart, back, backStart, backEnd,
                frontSpan: { start: frontStart, end: frontStart + front.length, value: front, spaceWhenFilled: false },
                backSpan: { start: backStart, end: backEnd, value: back, spaceWhenFilled: false },
                insertion, line: position.start.line + 1, endLine: position.end.line + 1 +
                    (text.slice(at, backEnd).match(/\n/gu)?.length ?? 0), id: marker?.id,
                idStart: marker && idStart, idEnd, idLocation: marker ? 'heading' : undefined, tagAnchor: idEnd, eol })
            boundary = start
        }
        nextByLevel[level] = start
    }
    return sections.reverse()
}

/** Ordinary block and regexp rules can still export cards in the rest of the file. */
export function maskSectionCards(text: string, sections: readonly PageCard[]): string {
    return maskMarkdownSpans(text, sections.map(section => [section.start, section.end]))
}

/** Return edits address the two configured Anki fields by name and the section
 * by its own ID. A heading rename or move does not change the identity. */
export function linkedSectionBlock(section: PageCard, names?: readonly string[]): import('./bidirectional-blocks').BidirectionalBlock | undefined {
    if (section.id === undefined || section.idStart === undefined || section.idEnd === undefined || !section.frontSpan || !section.backSpan) return
    const [question, answer] = names ?? ['Front', 'Back']
    if (!question || !answer || question === answer) return
    return { ...section, id: section.id, idStart: section.idStart, format: 'section', tagEnd: section.idEnd,
        begin: '', closing: '', fieldPair: [question, answer], extra: {},
        layout: { names: [question, answer], separators: [], multiline: true, answer: 'Back' },
        explicitFields: new Map([['Front', section.frontSpan], ['Back', section.backSpan]]) }
}
