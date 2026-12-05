/*! SPDX-License-Identifier: GPL-3.0-only */
import { findIdMarkers, type DuplicateMarkerSyntax } from './duplicate-markers'

export interface RepairHighlightChunk { text: string; marked: boolean }

/** Use the same ownership scan as the audit, including configured inline card boundaries. */
export function repairIdChunks(value: string, id: number, syntax?: DuplicateMarkerSyntax): RepairHighlightChunk[] {
    const matches = findIdMarkers(value, syntax).filter(marker => marker.id === id)
    if (!matches.length) return [{ text: value, marked: false }]
    const starts = [0]
    for (const newline of value.matchAll(/\r\n?|\n/gu)) starts.push(newline.index + newline[0].length)
    const chunks: RepairHighlightChunk[] = []
    let end = 0
    for (const marker of matches) {
        const at = starts[marker.line - 1] + marker.column
        // The scanner points to ID: in Markdown or the property name in frontmatter.
        const token = /^[^:\r\n]*:[ \t]*['"]?(\d+)/u.exec(value.slice(at))
        if (!token || Number(token[1]) !== id) continue
        const to = at + token[0].length
        const from = to - token[1].length
        if (from < end) continue
        if (from !== end) chunks.push({ text: value.slice(end, from), marked: false })
        chunks.push({ text: value.slice(from, to), marked: true })
        end = to
    }
    if (end < value.length) chunks.push({ text: value.slice(end), marked: false })
    return chunks
}

/** Only the textarea supplies glyphs, focus, selection, editing and the accessible value.
 * The decoration renders transparent text over a background, never user-supplied HTML. */
export function repairHighlightEditor(field: HTMLElement, input: HTMLTextAreaElement): (chunks: readonly RepairHighlightChunk[]) => void {
    const doc = input.ownerDocument
    if (!doc?.createDocumentFragment) return () => {}
    const wrapper = doc.createElement('span')
    wrapper.className = 'rudonium-repair-editbox'
    const mirror = doc.createElement('span')
    mirror.className = 'rudonium-repair-highlight'
    mirror.setAttribute('aria-hidden', 'true')
    field.insertBefore(wrapper, input)
    wrapper.append(mirror, input)
    const scroll = () => {
        mirror.scrollTop = input.scrollTop
        mirror.scrollLeft = input.scrollLeft
    }
    input.addEventListener('scroll', scroll, { passive: true })
    return chunks => {
        const hasHighlight = chunks.some(chunk => chunk.marked && chunk.text.length > 0)
        mirror.hidden = !hasHighlight
        const content = doc.createDocumentFragment()
        if (hasHighlight) {
            for (const chunk of chunks) {
                if (!chunk.text) continue
                if (chunk.marked) {
                    const mark = doc.createElement('mark')
                    mark.textContent = chunk.text
                    content.append(mark)
                } else content.append(doc.createTextNode(chunk.text))
            }
        }
        mirror.replaceChildren(content)
        scroll()
    }
}
