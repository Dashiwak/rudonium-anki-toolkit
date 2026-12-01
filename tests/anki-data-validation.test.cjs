// SPDX-License-Identifier: GPL-3.0-only
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { load } = require('./benchmark/migration-modules.cjs')

test('attachment index keeps legacy receipts, ignores damaged aliases and quarantines duplicate names', async () => {
    const { 'media-sync': media } = await load(['media-sync', 'anki', 'image-optimizer'], {
        encodeAnkiMediaFilename: encodeURIComponent,
    }, { anki: 'export {}', 'image-optimizer': 'export function imageHash() {} export function optimizeImage() {}' })
    const receipt = filename => ({ filename, path: 'assets/' + filename, stamp: [1, 2, 3], digest: 'a'.repeat(64), notes: ['Cards.md'] })
    const good = receipt('Sound.mp3')
    const index = new Map()
    media.loadMediaIndex(index, [
        null, 1, good, { ...receipt('bad.jpg'), sourceFilename: { name: 'x' } },
        { ...receipt('bad-note.jpg'), pendingNotes: [1] }, { ...receipt('bad-reference.jpg'), sourceReferences: [null] },
        { ...receipt('bad-image.jpg'), image: {} }, receipt('Twin.jpg'), receipt('twin.jpg'), receipt('Twin.jpg'),
    ])
    assert.deepEqual([...index], [['sound.mp3', good]])
})

test('suspension refuses sparse flags, wrong owners and malformed card IDs before any write', async () => {
    const replies = new Map()
    const actions = []
    const { 'suspend-anki': suspend } = await load(['suspend-anki', 'anki'], {
        checkPinnedAnkiProfile: async () => 'Demo',
        withAnkiDeadline: action => action(),
        readTestAction: action => { actions.push(action); return replies.get(action) },
    }, { anki: "import { readTestAction } from './test-anki'; export const invoke = readTestAction" })
    const notes = new Map([[42, [101]]]), numbered = new Set([42])
    replies.set('areSuspended', Array(1))
    await assert.rejects(suspend.readSuspendCards('Demo', notes, numbered), /could not confirm/)
    replies.set('areSuspended', [false])
    replies.set('cardsInfo', [{ cardId: 101, note: 5, ord: 0 }])
    await assert.rejects(suspend.readSuspendCards('Demo', notes, numbered), /could not confirm/)
    replies.set('cardsInfo', [{ cardId: 101, note: 42, ord: 0 }])
    const cards = await suspend.readSuspendCards('Demo', notes, numbered)
    assert.equal(cards.get(42)[0].number, 1)
    replies.set('notesInfo', [{ noteId: 42, cards: ['101'] }])
    await assert.rejects(suspend.verifySuspendCards('Demo', cards), /could not confirm/)
    assert.ok(actions.every(action => ['areSuspended', 'cardsInfo', 'notesInfo'].includes(action)))
})

test('media changes reflect verified writes in Anki and Obsidian, including a reused optimized copy', async () => {
    class TFile {
        constructor(path, bytes) { this.path = path; this.bytes = bytes; this.stat = { mtime: 1, ctime: 1, size: bytes.byteLength } }
    }
    class TFolder {}
    const { webcrypto, createHash } = require('node:crypto')
    const bytes = text => new TextEncoder().encode(text).buffer
    const hash = data => createHash('sha256').update(new Uint8Array(data)).digest('hex')
    const original = bytes('original image'), optimized = bytes('small'), remote = new Map(), writes = [], uploads = []
    const file = new TFile('Assets/Image.png', original), copyPath = 'Anki Optimized Images/small.png'
    const files = new Map([[file.path, file], ['Anki Optimized Images', new TFolder()]])
    const app = { vault: { readBinary: f => f.bytes, getAbstractFileByPath: path => files.get(path),
        createBinary: (path, data) => { const copy = new TFile(path, data); files.set(path, copy); return copy } } }
    const { 'media-sync': media } = await load(['media-sync', 'image-optimizer', 'anki'], {
        TFile, TFolder, encodeAnkiMediaFilename: encodeURIComponent, withAnkiDeadline: fn => fn(),
        withAnkiWriteDeadline: (_app, fn) => fn(), hasPendingAnkiWrite: () => false,
        prepareImageReplacement: async (_app, source, _before, after) => { source.bytes = after; source.stat.size = after.byteLength },
    }, { anki: 'export const invoke = ankiTransport' }, {
        atob, btoa, crypto: webcrypto, ankiTransport(action, { filename, data }) {
            if (action === 'retrieveMediaFile') return remote.get(filename) ?? false
            assert.equal(action, 'storeMediaFile')
            uploads.push(filename)
            remote.set(filename, data)
            return filename
        },
    })
    const plan = { record: { filename: 'small.png', path: file.path, digest: hash(optimized),
        stamp: [1, 1, original.byteLength], image: { profile: 'Demo' } }, sourceFilename: 'Image.png', sourceReferences: [],
        notes: ['One.md', 'Two.md'], indexKey: 'key', upload: true, remoteBefore: null, remoteNames: new Map([['small.png', null]]),
        optimizedBytes: optimized, sourceGuard: hash(original), optimized: { copyPath }, imageSettings: {} }
    const run = async () => {
        writes.length = 0
        await media.applyMedia(app, [plan], new Map(), (_path, error) => assert.fail(error), undefined, undefined,
            undefined, undefined, async () => 'Demo', undefined, undefined, (destination, path) => writes.push([destination, path]))
        return [...writes]
    }
    assert.deepEqual(await run(), [['Anki', 'small.png'], ['Obsidian', copyPath]])
    assert.deepEqual(await run(), [])
    assert.deepEqual(uploads, ['small.png'])
    plan.optimized = { replacePath: file.path }
    assert.deepEqual(await run(), [['Obsidian', file.path]])
    assert.deepEqual(file.bytes, optimized)
})
