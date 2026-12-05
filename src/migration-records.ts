// SPDX-License-Identifier: GPL-3.0-only
import { parseYaml } from 'obsidian'
import { obsidankiTags } from './migrate-obsidanki'
import { inspectMigrationFile } from './page-migration-router'
import type { ExistingPage } from './page-migration-router'
import { splitMigrationMarkdown, withoutMigrationKeys } from './migration-markdown'
import type { MigrationCandidate, MigrationContext, MigrationSource } from './page-migration-context'
import { explicitNoteEndLine } from './card-format-presets'

export interface SourceRange { start: number; end: number; line: number }
export interface MigrationRecord { candidate: MigrationCandidate | ExistingPage; range?: SourceRange }

interface Line { text: string; start: number; end: number; visible: boolean }
const heading = /^ {0,3}(#{1,6})[ \t]+(.+)$/u
const flashTag = /(?:^|[ \t])#card(?:[ \t]+\^(?:q-[\w-]+|\d{13}))?[ \t]*$/u
const specialFence = /^`{3}flashcard[ \t]*$/u
const exporterId = /^<!--[ \t]*anki-note-id[ \t]*:/iu

/** Offsets refer to the exact saved file, including its BOM and CRLF. A range ends
 * before the final newline so splicing cannot join the result to neighbouring prose. */
function readLines(body: string, offset: number, context: MigrationContext): Line[] {
    const lines: Line[] = []
    let fence = '', comment = '', nativeEnd = ''
    const begin = context.syntax?.['Begin Note'] || 'START'
    const end = context.syntax?.['End Note'] || 'END'
    for (const match of body.matchAll(/[^\n]*\n|[^\n]+$/gu)) {
        const text = match[0].replace(/\r?\n$/u, '')
        const start = offset + match.index
        const row = { text, start, end: start + text.length, visible: !fence && !comment && !nativeEnd }
        lines.push(row)
        if (nativeEnd) {
            if (explicitNoteEndLine(text, nativeEnd, begin)) nativeEnd = ''
            continue
        }
        if (fence) {
            const close = /^ {0,3}(`{3,}|~{3,})[ \t]*$/u.exec(text)?.[1]
            if (close?.[0] === fence[0] && close.length >= fence.length) fence = ''
            continue
        }
        if (comment) { if (text.includes(comment)) comment = ''; continue }
        if (text.trim() === begin) { nativeEnd = end; row.visible = false; continue }
        if (/^(?: {4}|\t)/u.test(text)) { row.visible = false; continue }
        const open = /^ {0,3}(`{3,}|~{3,})/u.exec(text)?.[1]
        if (open) { fence = open; row.visible = specialFence.test(text); continue }
        // Inline syntax belonging to Bridge, Exporter, AST Sync or SR is interpreted
        // by its own adapter. An example in a multiline comment is never a candidate.
        const markers = text.matchAll(/<!--|-->|%%/gu)
        for (const marker of markers) {
            if (comment === marker[0]) comment = ''
            else if (!comment && marker[0] !== '-->') comment = marker[0] === '<!--' ? '-->' : '%%'
        }
        if (comment || /^\s*(?:<!--|%%)/u.test(text) && !exporterId.test(text)) row.visible = false
    }
    return lines
}

function finishHeading(lines: Line[], at: number, depth: number): number {
    let until = at + 1
    for (; until < lines.length; until++) {
        const next = lines[until].visible && heading.exec(lines[until].text)
        if (next && next[1].length <= depth) break
    }
    while (until > at + 1 && !lines[until - 1].text.trim()) until--
    return until
}

/** Flashcards v2 stores numerous block-to-note mappings in a single YAML property.
 * Feed the existing scalar validator only the original bytes for this exact key.
 * The projected YAML exists in memory and is never written to the user's file. */
function flashcardHeader(yaml: string, fragment: string): string | undefined {
    const match = /(?:^|[ \t])\^(q-[a-z0-9-]+|[1-9]\d{12})[ \t]*\r?$/mu.exec(fragment)
    const remaining = withoutMigrationKeys(yaml, new Set(['flashcards']))
    if (remaining === undefined || !match) return
    const map = /^(?:flashcards|'flashcards'|"flashcards")[ \t]*:[ \t]*(?:#[^\r\n]*)?\r?\n((?:(?:[ \t]+[^\n]*|#[^\n]*|)\r?\n)*)/mu.exec(yaml)
    if (!map) return
    const lines = map[1].match(/[^\n]*\n|[^\n]+$/gu) ?? []
    const entries = lines.flatMap((line,i) => {
        const item = /^( +)(?:'([\w-]+)'|"([\w-]+)"|([\w-]+))[ \t]*:/u.exec(line)
        return item ? [{i, indent:item[1].length, key:item[2] ?? item[3] ?? item[4]}] : []
    })
    const indent = entries.reduce((min, e) => Math.min(min, e.indent), Infinity)
    const keys = entries.filter(e => e.indent === indent)
    const own = keys.filter(e => e.key === match[1])
    if (own.length !== 1) return
    const next = keys.find(e => e.i > own[0].i)
    const eol = yaml.includes('\r\n') ? '\r\n' : '\n'
    const mapEntry = 'flashcards:' + eol + lines.slice(own[0].i, next?.i ?? lines.length).join('')
    const close = remaining.lastIndexOf('\n---')
    return remaining && close >= 0 ? remaining.slice(0, close+1) + mapEntry + remaining.slice(close+1) : '---' + eol + mapEntry + '---' + eol
}

function astHeadingTags(title: string): string[] {
    return [...title.matchAll(/(?:^|\s)#([^\s#]+)/gu)].map(match => match[1])
}

/** A sliced AST card loses its parent headings. Resolve their scope before parsing
 * the fragment so an inherited Cloze or custom model cannot become Basic. */
function astSectionTags(parents: readonly string[], title: string, setting: unknown): string[] | undefined {
    const directive = (tag: string) => /^anki(?:\/|_card_)/u.test(tag)
    const scopes = [...parents, title].map(astHeadingTags)
    const types = scopes.map(tags => tags.filter(directive)).reverse().find(tags => tags.length)
    if (types?.some(type => type !== 'anki/cardType/basic')) return
    const tags = scopes.slice(0, -1).flat().filter(tag => !directive(tag))
    if (tags.some(tag => !/^[\p{L}\p{N}_-]+(?:\/[\p{L}\p{N}_-]+)*$/u.test(tag))) return
    if (setting === false || setting === 'false' || !parents.length) return tags
    if (setting !== undefined && setting !== true && setting !== 'true') return
    const hierarchy = parents.map(heading => heading.replace(/(?:^|\s)#[^\s#]+/gu, '').replace(/[ \t]+#+$/u, '').trim())
    if (hierarchy.some(name => !/^[\p{L}\p{N}_-]+$/u.test(name))) return
    return [...tags, hierarchy.join('::')]
}

const srSchedule = /[ \t]*(<!--SR:!\d{4}-\d{2}-\d{2},\d+(?:\.\d+)?,\d+(?:\.\d+)?-->)[ \t]*$/u
const srSpecial = /:::|\{\{c\d+::|==[^=]+==|<!--|%%|\x60|\\|\$|\s\^[\w-]+(?:\s|$)/u

function srReview(context: MigrationContext): MigrationCandidate {
    return { source: 'spaced-repetition', status: 'review', reason: context.t(
        'Check the card direction, cloze syntax or field boundaries before migration.',
        'Проверьте направление карточки, разметку пропусков и границы полей перед переносом.') }
}

/** Spaced Repetition's default multiline separator applies to the whole paragraph.
 * A protected line within that paragraph makes its boundaries ambiguous. */
function srParagraph(lines: Line[], at: number, eol: string, context: MigrationContext) {
    if (at && lines[at - 1].text.trim()) return
    let finish = at
    while (finish < lines.length && lines[finish].text.trim()) finish++
    const para = lines.slice(at, finish)
    const dividers = para.flatMap((line, i) => line.visible && /^\?\??$/u.test(line.text.trim()) ? [i] : [])
    if (!dividers.length) return
    const divider = dividers[0]
    const last = para[para.length - 1]
    const schedule = srSchedule.exec(last.text)
    const clean = para.map(line => line.text)
    if (schedule) clean[clean.length - 1] = last.text.slice(0, schedule.index)
    const front = clean.slice(0, divider).join(eol).trim()
    const back = clean.slice(divider + 1).join(eol).trim()
    const protectedLines = para.some((line, i) => !line.visible && !(i === para.length - 1 && schedule && !clean[i].trim()))
    const ambiguous = dividers.length !== 1 || para[divider].text.trim() !== '?' || protectedLines ||
        clean.some(line => srSpecial.test(line) || line.includes('::') || heading.test(line))
    const candidate: MigrationCandidate = !ambiguous && front && back
        ? { source: 'spaced-repetition', status: 'candidate', front, back }
        : srReview(context)
    return { finish, candidate, retained: schedule?.[1] ?? '' }
}

/** Ask the original format's parser to validate each complete range. Multiple
 * records keep the source file's YAML and every byte outside the selected ranges.
 * A whole-file format (notably Yanki) retains its own note-boundary semantics. */
export function inspectMigrationRecords(path: string, text: string, context: MigrationContext,
    claimedIds?: readonly number[]): MigrationRecord[] {
    const whole = inspectMigrationFile(path, text, context, claimedIds)
    const single = whole ? [{ candidate: whole }] : []
    const source = context.source
    if (whole?.status === 'candidate' || whole?.source === 'rudonium' || source === 'rudonium' ||
        source === 'obsidian-to-anki' || source === 'yanki' || text.includes('RUDONIUM-ARCHIVE') ||
        text.includes('#anki-page') || text.includes('Obsidian-to-Anki pending')) return single
    const parts = splitMigrationMarkdown(text)
    if (!parts) return single
    let props: Record<string, unknown> = {}
    if (parts.yaml) {
        try {
            const p: unknown = parseYaml(parts.yaml.slice(parts.yaml.indexOf('\n') + 1, parts.yaml.lastIndexOf('\n---') + 1))
            if (p != null && (typeof p !== 'object' || Array.isArray(p))) return single
            props = (p as Record<string, unknown>) || {}
        } catch { return single }
    }
    // Whole-file identifiers, archived decks, or native page properties cannot
    // safely be inherited by each child. Leave those pages to their own adapters.
    if (['anki-id','noteId','deckID','anki-page-ID','rudonium-id','test'].some(k => Object.hasOwn(props, k)) ||
        (Object.hasOwn(props, 'deckStatus') && props.deckStatus !== false) || props.deckFile ||
        (Object.hasOwn(props, 'deckNumbering') && props.deckNumbering !== false) ||
        /^(?:[ \t]*<<\s*:|[^#\n]+:\s*[&*][\w-]+)/mu.test(parts.yaml)) return single
    if (Object.hasOwn(props, 'deck') && (source === 'obsidanki' ||
        ((!source || source === 'auto') && /\|>\s*\[|<\|/u.test(parts.body)))) return single
    const offset = parts.bom.length + parts.yaml.length
    const lines = readLines(parts.body, offset, context)
    const headerLines = (parts.yaml.match(/\n/gu) || []).length
    const records: MigrationRecord[] = []
    const allowed = (name: MigrationSource) => !source || source === 'auto' || source === name
    const hasDeckMode = props.deckType === 'head' || props.deckType === 'list'
    const isAst = props.AnkiSync === true || props.AnkiSync === 'on' || props.AnkiSync === 'true'
    const astDepth = Number(props.cardDeclarationHeadingLevel ?? 4)
    const astParents: { depth: number; title: string }[] = []
    for (let i = 0; i < lines.length; i++) {
        const row = lines[i], s = row.text
        if (!row.visible || !s.trim()) continue
        const h = heading.exec(s)
        if (isAst && allowed('anki-ast-sync') && h && h[1].length < astDepth) {
            const depth = h[1].length
            while (astParents.length && astParents[astParents.length - 1].depth >= depth) astParents.pop()
            astParents.push({ depth, title: h[2] })
            continue
        }
        let sectionTags: string[] | undefined
        let finish = i + 1, origin: MigrationSource | undefined, candidate: MigrationCandidate | ExistingPage | undefined
        let retained = ''
        if (h && lines[i+1]?.text.trim() === (context.syntax?.['Begin Note'] ?? 'START')) continue
        const paragraph = source === 'spaced-repetition' ? srParagraph(lines, i, parts.eol, context) : undefined
        if (paragraph) {
            origin = 'spaced-repetition'
            finish = paragraph.finish
            candidate = paragraph.candidate
            retained = paragraph.retained
        } else if (allowed('obsidanki') && /\|>\s*\[/u.test(s)) {
            origin = 'obsidanki'
            // The documented Basic form can omit "Front:". Consume only an entire
            // independently delimited line, so prose, clozes and custom fields survive.
            const basic = /^[ \t]*\|>[ \t]*\[Basic\][ \t]+(?:Front:[ \t]+)?(.+?)[ \t]+Back:[ \t]+(.+?)[ \t]*<\|[ \t]*$/u.exec(s)
            const tags = obsidankiTags(props.tags)
            const hasFieldMarker = basic && /\|>|<\||<!--[\s\S]*|(?:^|\s)(?:Front|Back|Tags|ID):|\{\{c\d+::/u.test(basic[1] + ' ' + basic[2])
            const adjacentId = [lines[i-1], lines[i+1]].some(line =>
                line && /^\s*(?:(?:<!--\s*)?ID:|<!--\s*anki-note-id:|\^[1-9]\d+\s*$)/iu.test(line.text))
            if (basic && tags && !hasFieldMarker && !adjacentId) {
                candidate = { source: origin, status: 'candidate', front: basic[1].trim(), back: basic[2].trim(),
                    fieldNames: ['Front','Back'], model: 'Basic', recoveryModel: 'Basic', preservedTags: tags }
            } else {
                candidate = { source: origin, status: 'review', reason: context.t('Review the original inline note type, fields and ID.',
                    'Проверьте исходный тип, поля и ID встроенной карточки.') }
            }
        } else if (allowed('deck-to-anki') && hasDeckMode) {
            const list = /^[-*+]\s+(\S.*?)(?:[ \t]+\^(\d+))?[ \t]*$/u.exec(s)
            if (props.deckType === 'head' && h && h[1].length === Number(props.deckLevel ?? 1)) {
                finish = finishHeading(lines, i, h[1].length)
            } else if (props.deckType === 'list' && list) {
                while (finish < lines.length && /^(?:\t| {2,})\S|^(?:\t| {2,})\s+/u.test(lines[finish].text)) finish++
            } else continue
            origin = 'deck-to-anki'
            const content = lines.slice(i + 1, finish).map(l => l.text)
            const ids = [...s.matchAll(/<!--\s*ID:\s*([1-9]\d*)\s*-->/gu)]
            let front = h ? h[2].replace(/\s*<!--\s*ID:\s*[1-9]\d*\s*-->[ \t]*$/u, '') : list![1]
            let id = ids[0] ? Number(ids[0][1]) : list?.[2] ? Number(list[2]) : undefined
            const withoutId = content.filter(l => {
                const m = /^\s*<!--\s*ID:\s*([1-9]\d*)\s*-->\s*$/u.exec(l)
                if (!m) return true
                if (id !== undefined) id = NaN
                else id = Number(m[1])
                return false
            })
            let answers = h ? withoutId : withoutId.map(l => l.replace(/^(?:\t| {2,4})/u, ''))
            const divider = answers.findIndex(l => /^---[ \t]*$/u.test(l))
            if (divider !== -1) { front = answers.slice(0, divider).join(parts.eol).trim() || front; answers = answers.slice(divider + 1) }
            const back = answers.join(parts.eol).trim()
            const ambiguous = (id !== undefined && (!Number.isSafeInteger(id) || id < 1)) || /<!--\s*ID:|\^\d+\b/u.test(front + '\n' + back) ||
                /^(?:---|START|END)[ \t]*$/mu.test(back) || (Object.hasOwn(props, 'deckTemplate') && props.deckTemplate !== 'ob-deck-basic')
            candidate = front && back && !ambiguous ? { source: origin, status:'candidate', front, back, id,
                recoveryModel:'ob-deck-basic', fieldNames: id ? ['ob-deck-front','ob-deck-back'] : undefined,
                anchor: list?.[2],
                deck: typeof props.deckName === 'string' ? props.deckName : undefined }
                : { source:origin, status:'review', reason:context.t('Check the Deck To Anki fields, ID and template.', 'Проверьте поля, ID и шаблон Deck To Anki.') }
        } else if (allowed('anki-ast-sync') && isAst && h?.[1].length === astDepth) {
            origin = 'anki-ast-sync'; finish = finishHeading(lines, i, astDepth)
            sectionTags = astSectionTags(astParents.map(parent => parent.title), h[2], props.includeParentHeadersAsTags)
            if (!sectionTags) candidate = { source: origin, status: 'review', reason: context.t(
                'Check the Anki type or tags inherited from this section.', 'Проверьте тип Anki или теги, унаследованные от раздела.') }
        } else if (isAst || props.deckType) continue
        else if (allowed('anki-bridge') && s.includes('%%oab:')) {
            origin = 'anki-bridge'
            if (s.includes('⇢{%%oab:dump:v1%%') || s.includes('⇢[%%oab:list:v1%%')) {
                while (finish < lines.length && !/^[}\]]⇠%%oab:end:v1%%\s*$/u.test(lines[finish].text)) finish++
                if (finish < lines.length) finish++
            }
        } else if (allowed('anki-exporter') && exporterId.test(s)) {
            origin = 'anki-exporter'
            if (finish < lines.length && lines[finish].visible && lines[finish].text.includes(' :: ')) finish++
        } else if (allowed('flashcards') && specialFence.test(s)) {
            origin = 'flashcards'
            while (finish < lines.length && !/^`{3,}\s*$/u.test(lines[finish].text)) finish++
            if (finish < lines.length) finish++
        } else if (allowed('flashcards') && /^> ?\[!CARD\]/iu.test(s)) {
            origin = 'flashcards'
            while (finish < lines.length && /^>(?! ?\[!CARD\])/iu.test(lines[finish].text)) finish++
        } else if ((allowed('flashcards') || allowed('anki-forge')) && (flashTag.test(s) || lines[i+1]?.text.trim() === '#card')) {
            origin = source === 'anki-forge' ? source : 'flashcards'
            if (h) finish = finishHeading(lines, i, h[1].length)
            else {
                if (lines[finish]?.text.trim() === '#card') finish++
                while (finish < lines.length && lines[finish].text.trim() && !flashTag.test(lines[finish].text) && !lines[finish].text.includes('::')) finish++
            }
            if (!h && allowed('anki-forge') && (source === 'anki-forge' || props['anki-deck'])) {
                // A linked Forge answer can span blank lines before its terminal anchor.
                let k = finish
                while (k < lines.length && !(lines[k].visible && (heading.test(lines[k].text) || flashTag.test(lines[k].text) || lines[k].text.includes('::')))) {
                    if (lines[k].visible && /^\^af-/u.test(lines[k].text)) { finish = k+1; break }
                    k++
                }
            }
            if (allowed('anki-forge') && /^\^af-/u.test(lines[finish-1].text)) origin = 'anki-forge'
        } else if (s.includes('::') && !/^\s*(?:<!--|%%|>)/u.test(s)) {
            if (source === 'anki-exporter' || source === 'flashcards' || source === 'anki-forge' || source === 'spaced-repetition') origin = source
            else if (allowed('anki-forge') && /^\^af-/u.test(lines[finish]?.text || '')) origin = 'anki-forge'
            else if (allowed('flashcards') && / \^(?:q-[\w-]+|\d{13})\s*$/u.test(s)) origin = 'flashcards'
            if (origin === 'flashcards' && /^\^(?:q-[\w-]+|[1-9]\d{12})\s*$/u.test(lines[finish]?.text || '')) finish++
            if (origin === 'anki-forge' && /^\^af-/u.test(lines[finish]?.text || '')) finish++
            if (origin === 'spaced-repetition') {
                const local = srSchedule.exec(s)
                const raw = s.slice(0, local?.index ?? s.length)
                const pair = raw.split('::')
                if (pair.length === 2 && pair.every(v => v.trim()) && !srSpecial.test(raw)) {
                    retained = local?.[1] || ''
                    candidate = { source:origin, status:'candidate', front:pair[0].trim(), back:pair[1].trim() }
                } else candidate = srReview(context)
            }
        }
        if (!origin && source === 'spaced-repetition' && /==[^=]+==|\{\{c\d+::/u.test(s)) {
            origin = source
            candidate = srReview(context)
        }
        if (!origin) continue
        const end = lines[finish-1].end
        if (!candidate) {
            const fragment = text.slice(row.start, end)
            const header = origin === 'flashcards' && Object.hasOwn(props,'flashcards') ? flashcardHeader(parts.yaml, fragment) : parts.yaml
            candidate = header === undefined
                ? { source:origin, status:'review', reason:context.t('Check this card’s entry in the flashcards property.', 'Проверьте ключ этой карточки в свойстве flashcards.') }
                : inspectMigrationFile(path, header + fragment, { ...context, source:origin })
        }
        if (!candidate) continue
        if (candidate.status === 'candidate') {
            // Keep an Obsidian anchor outside the exported fields so existing block
            // links still resolve. A local SR scheduling comment remains local.
            const anchor = candidate.anchor ? '^' + candidate.anchor : ''
            const title = h && (origin === 'anki-ast-sync' || origin === 'flashcards' || origin === 'deck-to-anki')
                ? s.replace(/[ \t]+<!--\s*ID:\s*[1-9]\d*\s*-->[ \t]*$/u, '')
                    .replace(/[ \t]+\^(?:q-[\w-]+|[1-9]\d{12})[ \t]*$/u, '')
                    .replace(/[ \t]+#card[ \t]*$/u, '')
                : undefined
            let tags: string[] | undefined
            if (origin === 'anki-ast-sync' && h) {
                tags = [...(sectionTags ?? []), ...astHeadingTags(h[2]).filter(tag => tag !== 'anki/cardType/basic')]
                if (typeof props.file_anki_tags === 'string') tags.push(...props.file_anki_tags.split(',').map(t => t.trim()).filter(Boolean))
                tags = tags.map(tag => tag.replace(/\//gu, '::'))
            }
            candidate = { ...candidate, heading:title, preservedTags:tags ?? candidate.preservedTags, retained: [anchor, retained].filter(Boolean).join(parts.eol) }
        }
        records.push({candidate, range:{start:row.start,end,line:i+1+headerLines}})
        i = finish-1
    }
    return records.length ? records : single
}
