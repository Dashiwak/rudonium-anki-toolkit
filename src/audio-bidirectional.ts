// SPDX-License-Identifier: GPL-3.0-only
/** Local audio is data, never a remote URL or an instruction to overwrite another file.
 * Preparation only reads media. Apply rechecks bytes and creates missing copies before
 * the ordinary bidirectional journal advances the corresponding fields. */
import type { TFile } from 'obsidian'
import type MyPlugin from '../main'
import { isAudioFile, audioFolder as defaultFolder, audioLimit as maxBytes } from './audio-utils'
import { audioRefs, safePath, safeName, sound, type AudioRef } from './audio-field'
import { invoke } from './anki'
import { readAnkiMediaBytes } from './media-sync'
import { requireExpectedAnkiProfile } from './anki-profile'
import { hasPendingAnkiWrite, hasPendingBidirectionalWrite, withBidirectionalWriteDeadline } from './anki-transport'
import type { SyncValue, SyncRecord } from './bidirectional-state'

interface AudioCopy {
    name: string
    path: string
    hash: string
    /** When set, the local file is the source. Otherwise Anki is the source. */
    source?: string
}
export interface AudioConflict {
    localPath: string
    remoteName: string
    replacement: string
}
export interface AudioCard {
    /** Original vault basename → exact Anki name, validated separately on each note. */
    remoteNames: Map<string, string>
    aliases: Map<string, string>
    copies: Map<string, AudioCopy>
    observed: Map<string, { local?: string; localHash?: string; remoteHash?: string }>
    collisions: Map<string, AudioConflict>
    outgoing: boolean
    incoming: boolean
}
export interface AudioVerification {
    remote: Map<string, string | null>
    local: Map<string, string>
    paths?: Map<string, string[]>
}
export function audioVerification(): AudioVerification {
    return { remote: new Map(), local: new Map() }
}

function failure(name: string): Error {
    return new Error('Check the audio file before syncing. / Проверьте аудиофайл перед синхронизацией: ' + name)
}
async function hash(bytes: ArrayBuffer): Promise<string> {
    if (!bytes.byteLength || bytes.byteLength > maxBytes) throw new Error('Audio must be 1 byte to 32 MiB. / Допустимый размер аудио от 1 байта до 32 МиБ.')
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
    return Array.from(digest, b => b.toString(16).padStart(2, '0')).join('')
}
function encode(bytes: ArrayBuffer): string {
    const data = new Uint8Array(bytes)
    const result: string[] = []
    const n = 12 * 1024
    for (let i = 0; i < data.length; i += n) result.push(btoa(String.fromCharCode(...data.subarray(i, i + n))))
    return result.join('')
}
async function localData(plugin: MyPlugin, path: string): Promise<ArrayBuffer | null> {
    const { vault } = plugin.app
    const file = vault.getAbstractFileByPath(path)
    if (!file) return null
    if (!('extension' in file) || file.path !== path || (file as TFile).stat.size > maxBytes) throw failure(path)
    return vault.readBinary(file as TFile)
}
function resolveLocal(plugin: MyPlugin, ref: AudioRef, note: string): string {
    const { vault, metadataCache } = plugin.app
    const direct = vault.getAbstractFileByPath(ref.path)
    const resolved = metadataCache?.getFirstLinkpathDest?.(ref.path, note)
    // A shortened link is not evidence that the first same-named file is the intended media.
    if (resolved && resolved.path !== ref.path &&
        (direct || vault.getFiles().filter(file => file.path.endsWith('/' + ref.path) || file.path === ref.path).length !== 1)) throw failure(ref.path)
    const file = resolved ?? direct
    if (!file || !safePath(file.path) || file.name !== ref.name) throw failure(ref.path)
    return file.path
}
function bodyFields(value?: Pick<SyncValue, 'front' | 'back' | 'extra'>): string[] {
    return value ? [value.front, value.back, ...Object.values(value.extra ?? {})] : []
}
function remember(card: AudioCard, ref: AudioRef, copy: AudioCopy) {
    card.aliases.set(copy.name, ref.token)
    card.copies.set(ref.token, copy)
}
function embedded(path: string): AudioRef {
    if (!safePath(path) || !isAudioFile(path)) throw failure(path)
    return { path, token: '![[' + path + ']]', name: path.slice(path.lastIndexOf('/') + 1) }
}

/** Resolve each visible [sound:...] back to its exact historical local spelling.
 * Keep digests, not attachment bytes, in the modal's read-only preview. */
export async function inspectAudio(plugin: MyPlugin, profile: string, note: string,
    local: Pick<SyncValue, 'front' | 'back' | 'extra'>, remoteFields: readonly string[], previous: SyncRecord | undefined,
    verified: AudioVerification): Promise<AudioCard | undefined> {
    const incoming = new Set<string>()
    for (const html of remoteFields) {
        if (typeof html !== 'string' || !html.includes('[sound:')) continue
        for (const [, name] of html.matchAll(sound)) if (safeName(name)) incoming.add(name)
    }
    const locals = new Map<string, AudioRef>()
    for (const value of bodyFields(local)) {
        // Never send a commented-out Obsidian embed, including duplicated references.
        if (value.includes('![') && value.includes('%%')) throw failure('%%')
        for (const ref of audioRefs(value)) {
            if (locals.has(ref.name) && locals.get(ref.name)!.token !== ref.token) throw failure(ref.name)
            locals.set(ref.name, ref)
        }
    }
    if (!locals.size && !incoming.size) return
    const card: AudioCard = { remoteNames: new Map(), aliases: new Map(), copies: new Map(), collisions: new Map(), observed: new Map(),
        outgoing: plugin.settings.AUDIO_TO_ANKI !== false, incoming: plugin.settings.AUDIO_FROM_ANKI !== false }
    const folder = plugin.settings.AUDIO_IMPORT_FOLDER || defaultFolder
    const past = new Map<string, AudioRef>()
    for (const record of [previous?.base, previous?.pending?.anki, previous?.pending?.target]) {
        for (const value of bodyFields(record)) for (const ref of audioRefs(value)) past.set(ref.name, ref)
    }
    const readRemote = async (name: string) => {
        if (!verified.remote.has(name)) {
            await requireExpectedAnkiProfile(plugin, profile)
            const bytes = await readAnkiMediaBytes(name, undefined, maxBytes)
            verified.remote.set(name, bytes === null ? null : await hash(bytes))
        }
        return verified.remote.get(name)!
    }
    const readLocal = async (path: string) => {
        if (!verified.local.has(path)) {
            const bytes = await localData(plugin, path)
            if (!bytes) return null
            verified.local.set(path, await hash(bytes))
        }
        return verified.local.get(path)!
    }
    const reusablePath = async (name: string, digest: string) => {
        if (!verified.paths) {
            verified.paths = new Map()
            for (const file of plugin.app.vault.getFiles()) {
                if (!safeName(file.name) || !safePath(file.path) || !file.stat.size || file.stat.size > maxBytes) continue
                const paths = verified.paths.get(file.name) ?? []
                paths.push(file.path)
                verified.paths.set(file.name, paths)
            }
        }
        for (const path of verified.paths.get(name) ?? []) if (await readLocal(path) === digest) return path
    }
    // One-way export gives colliding files a stable name derived from source path
    // and content (planNamespaceAlias). Check the actual tag on this very note,
    // the local path, the digest and the active profile's copy. A matching prefix
    // or a similarly named file in another folder is never sufficient evidence.
    const reserved = new Set<string>()
    if ([...incoming].some(name => /^(?:rudonium|rupos)-media-[a-f0-9]{64}\./u.test(name))) {
        for (const [name, ref] of new Map([...past, ...locals])) {
            if (incoming.has(name)) continue
            let path: string
            try { path = resolveLocal(plugin, ref, note) }
            catch { if (locals.has(name)) throw failure(name); continue }
            const fingerprint = await readLocal(path)
            if (!fingerprint) continue
            const key = await hash(new TextEncoder().encode(JSON.stringify([path, fingerprint])).buffer)
            const extension = name.slice(name.lastIndexOf('.')).toLowerCase()
            const matches = ['rudonium-media-', 'rupos-media-'].map(prefix => prefix + key + extension)
                .filter(alias => incoming.has(alias))
            if (!matches.length) continue
            const alias = matches[0]
            if (matches.length !== 1 || locals.has(alias) || reserved.has(alias)) throw failure(alias)
            if (await readRemote(alias) !== fingerprint) throw failure(alias)
            card.remoteNames.set(name, alias)
            card.observed.set(name, {local: path, localHash: fingerprint, remoteHash: fingerprint})
            remember(card, ref, {name: alias, path, hash: fingerprint, source: path})
            reserved.add(name)
            reserved.add(alias)
        }
    }
    for (const name of new Set([...locals.keys(), ...incoming])) {
        if (reserved.has(name)) continue
        const localRef = locals.get(name)
        const localPath = localRef && resolveLocal(plugin, localRef, note)
        const localHash = localPath && await readLocal(localPath)
        if (localRef && !localHash) throw failure(name)
        const remoteHash = await readRemote(name)
        if (incoming.has(name) && !remoteHash) throw failure(name)
        card.observed.set(name, { local: localPath, localHash: localHash ?? undefined,
            remoteHash: incoming.has(name) ? remoteHash ?? undefined : undefined })
        if (localRef && localPath && localHash) {
            if (!remoteHash || localHash === remoteHash) {
                remember(card, localRef, { name, path: localPath, hash: localHash, source: localPath })
                continue
            }
            // Never replace a same-named remote file. An explicit local choice forks
            // the link to a new stable filename on both sides, preserving other owners.
            const ext = name.slice(name.lastIndexOf('.'))
            const replacement = embedded(folder + '/rudonium-audio-' + localHash + ext)
            const taken = await readRemote(replacement.name)
            const saved = await readLocal(replacement.path)
            if (taken && taken !== localHash || saved && saved !== localHash) throw failure(replacement.name)
            remember(card, replacement, { name: replacement.name, path: replacement.path, hash: localHash, source: localPath })
            card.collisions.set(localRef.token, { replacement: replacement.token, localPath, remoteName: name })
            if (!incoming.has(name)) continue
        }
        if (!remoteHash || !incoming.has(name)) continue
        let ref = embedded(folder + '/' + name)
        const prior = past.get(name)
        if (prior) {
            // A deleted link must converge against the old token instead of silently
            // coming back just because the default downloads folder is different.
            if (previous?.pending || !localRef) ref = prior
        }
        let path = ref.path
        if (prior === ref && plugin.app.metadataCache?.getFirstLinkpathDest?.(ref.path, note)) {
            path = resolveLocal(plugin, ref, note)
        }
        const occupied = await readLocal(path)
        if (occupied !== remoteHash) {
            const reuse = await reusablePath(name, remoteHash)
            if (reuse) ref = embedded(reuse)
            else if (occupied) {
                ref = embedded(folder + '/' + remoteHash + '/' + name)
                const other = await readLocal(ref.path)
                if (other && other !== remoteHash) throw failure(ref.path)
            }
            path = ref.path
        }
        remember(card, ref, { name, path, hash: remoteHash })
    }
    for (const [token, expected] of Object.entries(previous?.pending?.audioHashes ?? {})) {
        if (card.copies.get(token)?.hash !== expected) {
            throw new Error('Pending audio changed. Restore the original before retrying. / Аудиофайл изменился после прерывания. Восстановите исходную версию: ' + token)
        }
    }
    return card
}

export function preserveAudioNames(card: AudioCard | undefined, html: string): string {
    if (!card?.remoteNames.size) return html
    return html.replace(sound, (token, filename: string) => {
        const name = card.remoteNames.get(filename)
        return name ? '[sound:' + name + ']' : token
    })
}

export function conflictIn(card: AudioCard, local: string) {
    return audioRefs(local).map(ref => card.collisions.get(ref.token)).find(value => value !== undefined)
}
export function localFork(card: AudioCard, local: string): string {
    let next = local
    for (const ref of audioRefs(local)) {
        const collision = card.collisions.get(ref.token)
        if (collision) next = next.replaceAll(ref.token, () => collision.replacement)
    }
    return next
}

export interface AudioWriteGuard {
    check(): void
    writing(path?: string): void
    recorded(direction: 'to-anki' | 'to-obsidian', path: string, name: string): void
}

/** Create-only semantics. Missing references are never interpreted as an instruction
 * to delete a vault file or a shared Anki media file. */
async function createLocal(plugin: MyPlugin, path: string, bytes: ArrayBuffer, guard: AudioWriteGuard) {
    const { vault } = plugin.app
    const folder = plugin.settings.AUDIO_IMPORT_FOLDER || defaultFolder
    if (!path.startsWith(folder + '/') || !safePath(path) || !isAudioFile(path)) throw failure(path)
    const parts = path.split('/')
    for (let i = 1; i < parts.length; i++) {
        const folder = parts.slice(0, i).join('/')
        const existing = vault.getAbstractFileByPath(folder)
        if (existing && 'extension' in existing) throw failure(folder)
        if (!existing) {
            guard.check()
            guard.writing(folder)
            await vault.createFolder(folder)
            guard.check()
        }
    }
    guard.check()
    if (vault.getAbstractFileByPath(path) || await vault.adapter.exists(path)) throw failure(path)
    guard.check()
    guard.writing(path)
    await vault.createBinary(path, bytes)
    guard.check()
}

/** Called only for selected fields. Already-completed steps are verified, not
 * repeated, on resume after a failed notesInfo, lost acknowledgement or restart. */
export async function transferAudio(plugin: MyPlugin, profile: string, card: AudioCard,
    values: readonly string[], discarded: readonly string[], guard: AudioWriteGuard): Promise<void> {
    const check = async () => {
        guard.check()
        if (hasPendingAnkiWrite(plugin.app) || hasPendingBidirectionalWrite(plugin.app)) throw failure('AnkiConnect')
        await requireExpectedAnkiProfile(plugin, profile)
        guard.check()
    }
    // An unlink or conflict choice must not discard a link whose contents changed
    // while the preview was open. Check the losing side as well as the chosen copy.
    for (const name of new Set(discarded.flatMap(value => audioRefs(value).map(ref => ref.name)))) {
        const observed = card.observed.get(name)
        if (!observed) throw failure(name)
        await check()
        if (observed.local) {
            const bytes = await localData(plugin, observed.local)
            if (!bytes || await hash(bytes) !== observed.localHash) throw failure(name)
        }
        if (observed.remoteHash) {
            const bytes = await readAnkiMediaBytes(card.remoteNames.get(name) ?? name, undefined, maxBytes)
            if (!bytes || await hash(bytes) !== observed.remoteHash) throw failure(name)
        }
        await check()
    }
    const selected = new Map(values.flatMap(value => audioRefs(value).map(ref => [ref.token, ref.name] as const)))
    for (const [token, localName] of selected) {
        const copy = card.copies.get(token)
        if (!copy) throw failure(token)
        const { name, path, source, hash: expected } = copy
        await check()
        let remote = await readAnkiMediaBytes(name, undefined, maxBytes)
        if (!remote && card.observed.get(localName)?.remoteHash) throw failure(name)
        if (remote && await hash(remote) !== expected) throw failure(name)
        let local = await localData(plugin, path)
        if (local && await hash(local) !== expected) throw failure(path)
        const original = source && source !== path ? await localData(plugin, source) : local
        if (source && (!original || await hash(original) !== expected)) throw failure(source)
        if (!source && !remote) throw failure(name)
        if (!local) {
            if (source ? !card.outgoing : !card.incoming) throw failure(path)
            await check()
            await createLocal(plugin, path, source ? original! : remote!, guard)
            local = await localData(plugin, path)
            if (!local || await hash(local) !== expected) throw failure(path)
            guard.recorded('to-obsidian', path, name)
        }
        if (!remote) {
            if (!source || !card.outgoing) throw failure(name)
            const data = encode(local)
            await check()
            guard.writing()
            const stored = await withBidirectionalWriteDeadline(plugin.app, () =>
                invoke('storeMediaFile', { filename: name, data, deleteExisting: false }), 'Store audio', 60_000)
            if (stored !== name) throw failure(name)
            await check()
            remote = await readAnkiMediaBytes(name, undefined, maxBytes)
            if (!remote || await hash(remote) !== expected) throw failure(name)
            guard.recorded('to-anki', path, name)
            // Vault event delivery can lag the actual write. Never commit a field
            // against a source that changed while Anki was receiving the bytes.
            const fresh = await localData(plugin, source)
            if (!fresh || await hash(fresh) !== expected) throw failure(source)
        }
        await check()
    }
}

