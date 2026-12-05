// SPDX-License-Identifier: GPL-3.0-only
/**
 * Различает записанный пользователем текст и автоматически добавленные ссылки на файл и контекст.
 * Сопоставление этих фрагментов влияет на то, что вернётся из Anki в Markdown.
 */
import { readGeneratedAnkiBacklink } from './bidirectional-markdown'

export type SourceSuffixes = Record<string, string>
export interface SourceFieldUpdate {
    before: string
    after: string
    body: string
}
export type SourceFieldUpdates = Record<string, SourceFieldUpdate>

// The upstream formatter appends the Markdown path and heading trail verbatim.
// Locate only the expected path, keeping any authored field prefix (including HTML).
function contextPart(html: string, path: string): string {
    for (const exact of [path, path.replace(/&/g, '&amp;').replace(/>/g, '&gt;').replace(/</g, '&lt;')]) {
        const start = html.lastIndexOf(exact)
        if (start < 0) continue
        const trail = html.slice(start + exact.length)
        if (!sourceAnchor.test(trail) && /^(?:(?: > | &gt; )[^\r\n]+)?$/u.test(trail)) return html.slice(start)
    }
    return ''
}

export function sourceSuffixes(fields: Readonly<Record<string, string>>, id: number, path: string, vault: string,
    fileField?: string, contextField?: string): SourceSuffixes | undefined {
    if (!fileField && !contextField) return
    const suffixes = Object.create(null) as SourceSuffixes
    for (const name of new Set([fileField, contextField])) {
        if (!name || typeof fields[name] !== 'string') continue
        const value = fields[name]
        let body = value, end = ''
        // Both orders occur in exported collections.
        for (let i = 0; i < 2; i++) {
            const anchor = name === fileField ? oldSourceAnchor(body, id, vault, target => target === path, true) : undefined
            const tail = anchor?.path === path ? anchor.match[0] :
                name === contextField ? contextPart(body, path) : ''
            if (!tail) break
            end = tail + end
            body = body.slice(0, -tail.length)
        }
        if (end) suffixes[name] = end
    }
    return Object.keys(suffixes).length ? suffixes : undefined
}

const sourceAnchor = /<br ?\/?><a href="(obsidian:\/\/(?:anki-card|open)\?[^"<>\r\n]*)" class="obsidian-link">Obsidian<\/a>/iu
const trailingSourceAnchor = new RegExp(sourceAnchor.source + '$', sourceAnchor.flags)

/** Rebuild the heading part of a previously verified suffix without changing the existing link bytes or order. */
export function withSourceContext(suffix: string, context: string): string {
    const anchor = sourceAnchor.exec(suffix)
    if (!anchor) return context
    return anchor.index === 0 ? anchor[0] + context : context + anchor[0]
}

/** Reuse the unchanged remote portion when generation has been turned off for an existing destination. */
export function retainedSourceFields(rawField: (name: string) => string | undefined, authoredField: (name: string) => string | undefined,
    active: SourceSuffixes | undefined, id: number, path: string, vault: string, file: string | undefined,
    context: string | undefined, addFile: boolean, addContext: boolean) {
    if ((!file || addFile) && (!context || addContext)) return
    const observed = Object.create(null) as SourceSuffixes
    const targets = Object.create(null) as SourceSuffixes
    for (const name of new Set([addFile ? undefined : file, addContext ? undefined : context])) {
        if (!name) continue
        const raw = rawField(name)
        if (!raw) continue
        const old = sourceSuffixes({ [name]: raw }, id, path, vault, file, context)?.[name]
        if (!old) continue
        const anchor = name === file ? oldSourceAnchor(old, id, vault, candidate => candidate === path) : undefined
        const link = anchor?.match[0] ?? ''
        if (anchor && anchor.match.index && anchor.match.index + link.length !== old.length) continue
        const trail = anchor ? old.slice(0, anchor.match.index) + old.slice(anchor.match.index + link.length) : old
        const keepLink = !addFile && name === file ? link : ''
        const keepContext = !addContext && name === context ? trail : ''
        if (!keepLink && !keepContext) continue
        const authored = authoredField(name)
        // A literal path explicitly written as part of the Markdown body remains editable.
        if (authored !== undefined && raw === authored + (active?.[name] ?? '')) continue
        observed[name] = old
        const targetLink = keepLink || (name === file && addFile ? active?.[name] ?? link : '')
        const targetContext = keepContext || (name === context && addContext ? active?.[name] ?? trail : '')
        targets[name] = old.startsWith(link) ? targetLink + targetContext : targetContext + targetLink
    }
    return Object.keys(targets).length ? { observed, targets } : undefined
}

function oldSourceAnchor(raw: string, id: number, vault: string, confirmedPath: (path: string) => boolean, trailing = false) {
    const match = (trailing ? trailingSourceAnchor : sourceAnchor).exec(raw)
    if (!match) return
    try {
        const url = new URL(match[1].replace(/&amp;/gu, '&'))
        const path = url.searchParams.get('file')
        if (!path || url.searchParams.get('vault') !== vault || url.hash) return
        if (url.hostname === 'open' && url.searchParams.size === 2 && confirmedPath(path)) return { match, path }
        if (url.hostname === 'anki-card' && url.searchParams.size === 3 && readGeneratedAnkiBacklink(match[0], id)) return { match, path }
    } catch { return }
}

// These are verified generated suffixes. Keep the existing HTML when only its link spelling
// or HTML entity escaping differs; there is no user edit or file move to send to Anki.
export function sameSourceSuffix(before: string, after: string, id: number, vault: string,
    confirmedPath: (path: string) => boolean): boolean {
    if (before === after) return true
    if (!before) return false
    const old = oldSourceAnchor(before, id, vault, confirmedPath)
    const next = oldSourceAnchor(after, id, vault, confirmedPath)
    if (old?.path !== next?.path) return false
    const surrounding = (suffix: string, anchor: typeof old) => {
        if (!anchor) return [suffix]
        const head = suffix.slice(0, anchor.match.index)
        const tail = suffix.slice(anchor.match.index + anchor.match[0].length)
        // The two formatter versions can emit the same generated context on opposite sides of the link.
        return head && tail ? [head, tail] : [head || tail]
    }
    const contextText = (html: string) => html.replace(/&(gt|lt|amp);/gu, part =>
        part === '&gt;' ? '>' : part === '&lt;' ? '<' : '&')
    const left = surrounding(before, old)
    const right = surrounding(after, next)
    return left.length === right.length && right.every((part, i) => contextText(part) === contextText(left[i]))
}

export function observeSourceFields(fields: Record<string, unknown>, desired: SourceSuffixes, saved: SourceSuffixes | undefined,
    id: number, vault: string, authored: Record<string, string> | undefined, confirmedPath: (path: string) => boolean,
    pendingTarget?: SourceSuffixes, optional?: (name: string) => boolean): SourceFieldUpdates | undefined {
    const updates = Object.create(null) as SourceFieldUpdates
    let linkedPath: string | undefined
    for (const [name, suffix] of Object.entries(desired)) {
        if (suffix.includes('class="obsidian-link"')) {
            const field = (fields[name] as { value?: unknown } | undefined)?.value
            if (typeof field === 'string') linkedPath = oldSourceAnchor(field, id, vault, confirmedPath)?.path
        }
    }
    function observe(name: string, after: string): SourceFieldUpdate | undefined {
        const raw = (fields[name] as { value?: unknown } | undefined)?.value
        if (typeof raw !== 'string') return
        const before = [saved?.[name], pendingTarget?.[name], after].filter((suffix): suffix is string => !!suffix && raw.endsWith(suffix))
            .sort((a, b) => b.length - a.length)[0]
        if (before && (saved?.[name] !== undefined || raw === (authored?.[name] ?? '') + before)) {
            return { before, after, body: raw.slice(0, -before.length) }
        }
        // A same-vault legacy link may belong to the current file, or a previous file verified by its receipt.
        const legacy = oldSourceAnchor(raw, id, vault, confirmedPath)
        if (!saved?.[name] && legacy && after.includes('class="obsidian-link"')) {
            const { match: anchorMatch, path: oldPath } = legacy
            const anchor = anchorMatch[0]
            const head = raw.slice(0, anchorMatch.index)
            const tail = raw.slice(anchorMatch.index + anchor.length)
            if (tail && contextPart(tail, oldPath) !== tail) return
            const priorContext = tail ? '' : contextPart(head, oldPath)
            const old = priorContext + anchor + tail
            return { before: old, after, body: raw.slice(0, -old.length) }
        }
        if (saved?.[name] || raw.includes('class="obsidian-link"')) return
        const body = authored?.[name]
        if (body === undefined || !raw.startsWith(body)) return
        const rest = raw.slice(body.length)
        if (rest) {
            const previous = /^([^<>\r\n]+?\.md)(?:(?: > | &gt; )[^\r\n]+)?$/iu.exec(rest)?.[1]
            if (!previous || (previous !== linkedPath && !confirmedPath(previous))) return
        }
        return { before: rest, after, body }
    }
    for (const [name, after] of Object.entries(desired)) {
        const update = observe(name, after)
        if (!update) {
            if (optional?.(name)) continue
            return
        }
        if (!pendingTarget?.[name] && sameSourceSuffix(update.before, after, id, vault, confirmedPath)) update.after = update.before
        updates[name] = update
    }
    return updates
}

export function sourceSuffixMap(updates: SourceFieldUpdates, side: 'before' | 'after'): SourceSuffixes {
    return Object.fromEntries(Object.entries(updates).map(([name, value]) => [name, value[side]]))
}
