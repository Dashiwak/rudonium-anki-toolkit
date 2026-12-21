// SPDX-License-Identifier: GPL-3.0-only
// Only local embeds are media. Ordinary links, fenced examples, HTML and URLs must remain text.
export const audioExtensions = ['.mp3', '.wav', '.m4a', '.flac', '.wma', '.aac', '.webm', '.ogg', '.opus', '.oga']
export const audioFolder = 'Attachments/Anki/Audio'
export const audioLimit = 32 * 1024 * 1024

export function isAudioFile(path: string): boolean {
    if (!path || /(?:^[\\/]|^[a-z][a-z0-9+.-]*:|[<>:"?#|*[\]])/iu.test(path)) return false
    for (let i = 0; i < path.length; i++) if (path.charCodeAt(i) < 32) return false
    const name = path.split(/[\\/]/u).pop() || ''
    const dot = name.lastIndexOf('.')
    return dot > 0 && audioExtensions.includes(name.slice(dot).toLowerCase())
}

// A shared policy for vault paths, remote sound tags and the attachment picker.
// Paths are decoded exactly once, and only for Markdown URL syntax.
const unsafe = /[\p{Cc}\p{Cs}\u2028\u2029\\:<>#^?*|"&%\x60{}[\]]|==/u
function safeSegment(name: string): boolean {
    return !!name && name.trim() === name && !name.startsWith('.') && !name.endsWith('.') &&
        !/^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/iu.test(name) &&
        !unsafe.test(name) && new TextEncoder().encode(name).length <= 240
}
export function safeAudioPath(path: string): boolean {
    return !!path && path.length <= 960 && path.split('/').every(safeSegment)
}

export interface AudioEmbed {start: number; end: number; original: string; link: string}

// Match protected ranges and escapes in source order. The same embed may be both
// a literal example and a real attachment in one field, even with cached metadata.
const tokens = new RegExp([
    /\\\([\s\S]*?\\\)|\\\[[\s\S]*?\\\]|\\[\s\S]/,
    /^[ \t]*(?<fence>\x60{3,}|~{3,})[^\r\n]*\r?\n[\s\S]*?(?:^[ \t]*\k<fence>[\x60~]*[ \t]*(?=\r?$)|(?![\s\S]))/,
    /^(?: {4}|\t)[^\r\n]*/,
    /(?<ticks>\x60+)(?!\x60)[^\r\n]*?(?<!\x60)\k<ticks>(?!\x60)/,
    /<!--[\s\S]*?(?:-->|(?![\s\S]))|%%[\s\S]*?(?:%%|(?![\s\S]))/,
    /<(?<tag>code|pre|script|style|textarea)\b[^>]*>[\s\S]*?(?:<\/\k<tag>\s*>|(?![\s\S]))/,
    /<\/?[a-z][^<>]*>/,
    /\$\$[\s\S]*?\$\$|\$[^$\r\n]+\$/,
    /!\[\[(?<wiki>[^[\]|\r\n]+)(?:\|[^[\]\r\n]*)?\]\]/,
    /!\[[^[\]\r\n]*\]\((?:<(?<bracketed>[^<>\r\n]+)>|(?<inline>(?:[^()\r\n]|\([^()\r\n]*\))+))\)/,
].map(pattern => pattern.source).join('|'), 'gimu')

export function audioRefs(text: string): AudioEmbed[] {
    const matches: AudioEmbed[] = []
    if (!text || !text.includes('![')) return matches
    for (const match of text.matchAll(tokens)) {
        const original = match[0]
        const { wiki, bracketed, inline } = match.groups!
        if (!wiki && !bracketed && !inline) continue
        let link: string
        try { link = wiki ?? decodeURIComponent(bracketed ?? inline) } catch { continue }
        if (isAudioFile(link) && safeAudioPath(link)) {
            matches.push({start: match.index, end: match.index + original.length, original, link})
        }
    }
    return matches
}

export function replaceAudioRefs(text: string, refs: readonly AudioEmbed[], render: (ref: AudioEmbed) => string): string {
    if (!refs.length) return text
    const result: string[] = []
    let start = 0
    for (const ref of refs) {
        result.push(text.slice(start, ref.start), render(ref))
        start = ref.end
    }
    return result.join('') + text.slice(start)
}

export function audioName(link: string): string {
    return link.split(/[\\/]/u).pop() || ''
}
