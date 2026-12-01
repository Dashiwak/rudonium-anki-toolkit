/*!
 * SPDX-License-Identifier: GPL-3.0-only
 * Rudonium Anki Toolkit, modified 2026-11-19. See NOTICE.md for component attribution and licenses.
 */
/**
 * Сравнивает представления одного значения поля. Нормализация используется при решении, требуется
 * ли запись, поэтому каждое новое эквивалентное написание стоит проверить также на паре реально
 * разных значений.
 */
// Showdown randomized numeric entities in the address and label of email autolinks.
// Compare those generated links by their actual address so a rescan needn't rewrite them.
function normalizeEmailLinks(html: string): string {
    if (!html.includes('&#') || !html.includes('<a href="')) return html
    const decodeAscii = (text: string) => text.replace(/&#(?:(\d{1,3})|x([\da-f]{1,2}));/gi,
        (entity: string, decimal: string | undefined, hex: string | undefined) => {
            const code = decimal === undefined ? Number.parseInt(hex ?? '', 16) : Number(decimal)
            return code >= 33 && code <= 126 ? String.fromCharCode(code) : entity
        })
    return html.replace(/<a href="([^"<>\s]+)">([^<>\s]+)<\/a>/g, (original: string, target: string, label: string) => {
        const address = decodeAscii(label)
        if (!/^[\w.!#$%+-]+@[\w.-]+$/u.test(address) || decodeAscii(target) !== 'mailto:' + address) return original
        return '<a href="mailto:' + address + '">' + address + '</a>'
    })
}

// Compare alternate HTML serializations only in the positions where HTML interprets them.
// Keep tags, URL destinations and the number of escaping layers intact.
export function canonicalFieldHtml(html: string): string {
    html = normalizeEmailLinks(html)
    if (!html.includes('&') || /<(?:script|style|textarea|title|xmp|plaintext|iframe|noscript|noembed|noframes|svg|math)\b|\[sound:|\{\{c\d+::/iu.test(html)) return html
    const textValue = (text: string) => text.replace(/&(?:gt|GT);/gu, '>')
    const tagPattern = /<\/?[A-Za-z][\w:-]*(?=[\s/>])(?:[^<>"']|"[^"]*"|'[^']*')*>/y
    let result = '', offset = 0
    for (let start = html.indexOf('<'); start !== -1; start = html.indexOf('<', offset)) {
        tagPattern.lastIndex = start
        const tag = tagPattern.exec(html)?.[0]
        if (!tag) return html
        result += textValue(html.slice(offset, start))
        if (/^<a\s/iu.test(tag)) {
            // Consume other quoted attribute values whole to avoid matching "href=" inside a title.
            result += tag.replace(/"[^"]*"|'[^']*'|(\s+href\s*=\s*)(["'])([^"'<>]*)\2/giu,
                (attribute, prefix: string | undefined, quote: string, url: string) => {
                    if (!prefix) return attribute
                    const query = url.indexOf('?')
                    if (query < 0) return attribute
                    const tail = url.slice(query).replace(/&(?:amp|AMP);(?=[a-zA-Z0-9._~%-]+=)/gu, '&')
                    return prefix + quote + url.slice(0, query) + tail + quote
                })
        } else result += tag
        offset = tagPattern.lastIndex
    }
    return result + textValue(html.slice(offset))
}

export function sameFieldValue(actual: string | undefined, expected: string): boolean {
    return actual === expected || (actual !== undefined &&
        canonicalFieldHtml(actual).normalize('NFC') === canonicalFieldHtml(expected).normalize('NFC'))
}
