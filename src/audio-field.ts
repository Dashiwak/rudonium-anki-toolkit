// SPDX-License-Identifier: GPL-3.0-only
import { isAudioFile, audioRefs as embedRefs, audioName, safeAudioPath as safePath, replaceAudioRefs } from './audio-utils'

export { safePath }
export const sound = /\[sound:([^\[\]\r\n]+)\]/gu
const tokenMarker = 'RudoniumAudioMark'
export function safeName(name: string): boolean {
    return !name.includes('/') && safePath(name) && isAudioFile(name)
}

export interface AudioRef { token: string; path: string; name: string }

export function audioRefs(text: string): AudioRef[] {
    if (!text || text.includes('%%')) return []
    return embedRefs(text).map(ref => ({
        token: ref.original, path: ref.link, name: audioName(ref.link)
    }))
}

/** Hide only verified audio tokens from the existing conservative Markdown parser.
 * Images, arbitrary embeds, HTML and invalid paths still use its normal rejection path. */
export function audioText(text: string): string {
    if (!text.includes('![')) return text
    if (text.includes('%%')) return text
    return replaceAudioRefs(text, embedRefs(text), () => 'audio')
}

export function writeAudioText(text: string, encode: (body: string) => string): string {
    const refs = text.includes('%%') ? [] : embedRefs(text)
    if (!refs.length) return encode(text)
    if (text.includes(tokenMarker)) throw new Error('Ambiguous audio markup. / Неоднозначная разметка аудио.')
    const masked = replaceAudioRefs(text, refs, () => tokenMarker)
    let i = 0
    return encode(masked).replaceAll(tokenMarker, () => '[sound:' + audioName(refs[i++].link) + ']')
}

export function localAudioLinks(text: string): Map<string, string> | undefined {
    if (!text.includes('![')) return
    const refs = audioRefs(text)
    if (!refs.length) return
    return new Map(refs.map(ref => [ref.name, ref.token]))
}

export function readAudioText(html: string, aliases: ReadonlyMap<string, string> | undefined,
    decode: (body: string) => string | undefined): string | undefined {
    if (!aliases || !html.includes('[sound:')) {
        const plain = decode(html)
        return plain && audioRefs(plain).length ? undefined : plain
    }
    if (html.includes(tokenMarker)) return
    const values: string[] = []
    const masked = html.replace(sound, (token, filename: string) => {
        const value = aliases.get(filename)
        if (!value || !safeName(filename)) return token
        values.push(value)
        return tokenMarker
    })
    if (!values.length) return
    const plain = decode(masked)
    // An encoded entity must never introduce additional tokens or a wiki embed.
    if (!plain || audioRefs(plain).length || plain.split(tokenMarker).length !== values.length + 1) return
    let i = 0
    return plain.replaceAll(tokenMarker, () => values[i++])
}


/** Compare the number of occurrences too. Removing the second of two identical
 * embeds is still a change to the playback sequence. */
export function removedAudioNames(previous: string, next: string): string[] {
    if (!previous?.includes('![')) return []
    const remaining = new Map<string, number>()
    for (const { name } of audioRefs(next)) remaining.set(name, (remaining.get(name) ?? 0) + 1)
    const removed: string[] = []
    for (const { name } of audioRefs(previous)) {
        const count = remaining.get(name) ?? 0
        if (!count) removed.push(name)
        else remaining.set(name, count - 1)
    }
    return removed
}
