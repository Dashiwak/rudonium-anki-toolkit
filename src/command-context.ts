// SPDX-License-Identifier: GPL-3.0-only
/** Local context hints for the palette and the editor. Invoked actions still run their full validation. */
import type { Editor } from 'obsidian'
import type MyPlugin from '../main'
import { activeCardMarkdown } from './archived-card'
import { ankiIdNumberTokens, ankiIdRegexpSource } from './anki-id-marker'
import { cardRegexpWithSuffix, currentCardExpression, explicitNotePattern, isHeadingFormat, isKnowledgeRule, namedCardExpressions } from './card-format-presets'
import { escapeRegex, OBS_CODE_REGEXP, OBS_DISPLAY_CODE_REGEXP, OBS_DISPLAY_MATH_REGEXP, OBS_INLINE_MATH_REGEXP } from './constants'
import { matchCustomRegexps } from './custom-regexp-worker'
import { findLinkedBullets } from './linked-bullets'
import { findMarkdownSyntaxSpans, frontmatterBounds, makeSpanLookup } from './markdown-pipeline'
import { readMarkerRecords } from './marker-rule-parser'
import { readPageCard } from './page-card'
import { containsCardOffset } from './portable-parser'
import { readSectionCards } from './section-cards'

interface Region { start: number; end: number; id?: number }
interface CursorContext { card?: boolean; linked?: boolean; page?: boolean; pageLinked?: boolean }
interface Snapshot {
    source: string
    rules: string
    offset?: number
    context?: CursorContext
    custom?: Region[]
    cancel?: AbortController
}
const snapshots = new WeakMap<Editor, Snapshot>()
const idSuffix = String.raw`(?:\r?\n)?` + ankiIdRegexpSource

function region(match: RegExpMatchArray): Region {
    return { start: match.index, end: match.index + match[0].length, id: ankiIdNumberTokens(match[0])[0] }
}

function snapshot(plugin: MyPlugin, editor: Editor): Snapshot {
    const source = editor.getValue()
    const { Syntax, CUSTOM_REGEXPS, MARKDOWN_RULES, PAGE_MODEL } = plugin.settings
    const rules = JSON.stringify([Syntax, CUSTOM_REGEXPS, MARKDOWN_RULES, PAGE_MODEL])
    const old = snapshots.get(editor)
    if (old?.source === source && old.rules === rules) return old
    old?.cancel?.abort()
    const next: Snapshot = { source, rules }
    snapshots.set(editor, next)
    return next
}

function builtIn(expression: string): boolean {
    return namedCardExpressions.has(currentCardExpression(expression)) || isKnowledgeRule(expression)
}

// Synchronous command checks must not run user-written regular expressions on the UI thread.
export function watchCustomCardContext(plugin: MyPlugin): void {
    let timer: number | undefined
    let current: Snapshot | undefined
    const schedule = () => {
        if (timer !== undefined) window.clearTimeout(timer)
        timer = undefined
        const custom = Object.values(plugin.settings.CUSTOM_REGEXPS).filter(s => s && !isHeadingFormat(s) && !builtIn(s))
        if (!custom.length) return
        timer = window.setTimeout(() => {
            timer = undefined
            const editor = plugin.app.workspace.activeEditor?.editor
            if (!editor) return
            const snap = snapshot(plugin, editor)
            if (snap.custom) return
            current?.cancel?.abort()
            current = snap
            const cancel = new AbortController()
            snap.cancel = cancel
            const patterns = custom.flatMap(s => [idSuffix, ''].map(id =>
                ({ source: cardRegexpWithSuffix(s, '', id), flags: 'gm' })))
            void matchCustomRegexps(activeCardMarkdown(snap.source), patterns, { signal: cancel.signal })
                .then(matches => {
                    if (cancel.signal.aborted) return
                    snap.custom = Array.from(matches.values()).flatMap(items => items.map(region))
                    snap.context = undefined
                }).catch(() => { /* The full preview and audit own expression errors. */ })
        }, 400)
    }
    const { workspace } = plugin.app
    plugin.registerEvent(workspace.on('editor-change', schedule))
    plugin.registerEvent(workspace.on('active-leaf-change', schedule))
    plugin.registerEvent(workspace.on('file-open', schedule))
    plugin.register(() => {
        if (timer !== undefined) window.clearTimeout(timer)
        current?.cancel?.abort()
    })
    schedule()
}

function resolveContext(plugin: MyPlugin, snap: Snapshot, offset: number): CursorContext {
    const text = activeCardMarkdown(snap.source)
    const { Syntax: syntax, CUSTOM_REGEXPS: expressions, MARKDOWN_RULES, PAGE_MODEL } = plugin.settings
    const contains = (item: Region) => containsCardOffset(item, text, offset)
    const card = (item?: Region): CursorContext => item ? { card: true, linked: !!item.id } : {}
    const marker = readMarkerRecords(text, MARKDOWN_RULES, plugin.fields_dict)
    if (marker.ranges.some(([a,b]) => a <= offset && offset <= b)) return card(marker.records.find(contains))
    const page = readPageCard(text, expressions, syntax, PAGE_MODEL)
    const section = readSectionCards(text, expressions, page, syntax).find(contains)
    if (page) return { page: true, pageLinked: !!page.id, ...card(section ?? (contains(page) ? page : undefined)) }
    if (section) return card(section)
    const { code, math } = findMarkdownSyntaxSpans(text, OBS_DISPLAY_CODE_REGEXP, OBS_CODE_REGEXP, OBS_DISPLAY_MATH_REGEXP, OBS_INLINE_MATH_REGEXP)
    const yaml = frontmatterBounds(text)
    const excluded = makeSpanLookup([...code, ...math])
    const valid = (item: Region) => contains(item) && item.start >= (yaml?.end ?? 0) && !excluded(item.start)
    const bullet = findLinkedBullets(text, false, syntax).find(valid)
    if (bullet) return card(bullet)
    const patterns = [
        explicitNotePattern(escapeRegex(syntax['Begin Note']), escapeRegex(syntax['End Note'])),
    ]
    const a = syntax['Begin Inline Note'], b = syntax['End Inline Note']
    if (a && b) patterns.push(new RegExp(escapeRegex(a) + '(.*?)' + escapeRegex(b), 'g'))
    for (const expression of new Set(Object.values(expressions))) {
        if (!expression || !builtIn(expression)) continue
        for (const id of [idSuffix, '']) patterns.push(new RegExp(cardRegexpWithSuffix(expression, '', id), 'gm'))
    }
    for (const pattern of patterns) {
        for (const match of text.matchAll(pattern)) {
            if (match.index > offset) break
            if (match.index + match[0].length < offset) continue
            const candidate = region(match)
            if (valid(candidate)) return card(candidate)
        }
    }
    return card(snap.custom?.find(valid))
}

export function cursorContext(plugin: MyPlugin, editor: Editor): CursorContext {
    try {
        const snap = snapshot(plugin, editor)
        const offset = editor.posToOffset(editor.getCursor())
        if (!snap.context || snap.offset !== offset) {
            snap.context = resolveContext(plugin, snap, offset)
            snap.offset = offset
        }
        return snap.context
    } catch {
        // A malformed note must never prevent Obsidian or other plugins from opening their menus.
        return {}
    }
}
