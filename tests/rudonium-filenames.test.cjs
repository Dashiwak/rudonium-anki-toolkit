// SPDX-License-Identifier: GPL-3.0-only
const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { createHash, webcrypto } = require('node:crypto')
const { load } = require('./benchmark/migration-modules.cjs')

test('a new media alias uses rudonium, an unchanged legacy alias stays linked, a changed source gets a new name', async () => {
    class TFile {}
    const remote = new Map()
    const { 'media-sync': media } = await load(['media-sync', 'image-optimizer', 'anki'], {
        TFile, encodeAnkiMediaFilename: encodeURIComponent, withAnkiDeadline: fn => fn(),
    }, { anki: 'export const invoke = (action, {filename}) => readMedia(action, filename)' }, {
        atob, crypto: webcrypto, readMedia(action, filename) {
            assert.equal(action, 'retrieveMediaFile')
            return remote.get(filename) ?? false
        },
    })
    let bytes = new TextEncoder().encode('old bytes')
    const file = Object.assign(new TFile(), {path: 'assets/logo.svg', stat: {mtime: 1, ctime: 1, size: bytes.length}})
    const app = { metadataCache: {getFirstLinkpathDest: () => file}, vault: {
        readBinary: async () => bytes.buffer, getAbstractFileByPath: () => file,
    }}
    const refs = [{note: 'Example.md', link: file.path}]
    const index = new Map()
    const plan = async () => (await media.planMedia(app, refs, index, (_, message) => assert.fail(message),
        undefined, false, 'Main', new Set([file.path])))[0]
    const first = await plan()
    assert.match(first.record.filename, /^rudonium-media-[a-f0-9]{64}\.svg$/)
    const legacy = {...first.record, filename: first.record.filename.replace('rudonium-', 'rupos-'), pendingNotes: []}
    remote.set(legacy.filename, Buffer.from(bytes).toString('base64'))
    media.loadMediaIndex(index, [legacy])
    assert.equal(index.size, 1)
    const unchanged = await plan()
    assert.equal(unchanged.record.filename, legacy.filename)
    assert.equal(unchanged.upload, false)
    assert.equal(media.imageAliases(index, 'Main').get('Example.md').get(file.path), legacy.filename)
    bytes = new TextEncoder().encode('new bytes')
    const changed = await plan()
    assert.match(changed.record.filename, /^rudonium-media-[a-f0-9]{64}\.svg$/)
    assert.notEqual(changed.record.filename, first.record.filename)
    assert.equal(changed.upload, true)
    assert.equal(changed.remoteNames.get(legacy.filename), legacy.digest)
})

test('new phone ZIPs use a Rudonium marker and read current and legacy markers at any archive depth', async t => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'rudonium-marker-test-'))
    t.after(() => fs.rm(dir, {recursive: true, force: true}))
    const root = path.join(dir, 'Vault')
    await fs.mkdir(root)
    const text = '# Card'
    const file = {path: 'Card.md'}
    await fs.writeFile(path.join(root, file.path), text)
    const reads = []
    const adapter = {
        getBasePath: () => root,
        read(relative) {
            assert.match(relative, /^\.obsidian\/plugins\/rudonium\/zip-transfer-packages\/(?:archive-[a-f0-9]{64}|[a-f0-9]{32})\.json$/)
            reads.push(relative)
            return fs.readFile(path.join(root, relative), 'utf8')
        },
    }
    const plugin = {manifest: {id: 'rudonium'}, settings: {}, app: {
        vault: {adapter, configDir: '.obsidian', getAbstractFileByPath: () => file},
        workspace: {getLeavesOfType: () => []},
    }}
    const mods = await load(['zip-transfer-package', 'mobile-zip-archive', 'zip-import-archive', 'vault-backup-zip'], {
        withFastScanReadLock: (_plugin, fn) => fn(), uiFor: () => english => english,
        readArchiveSettings: () => ({includeFolders: []}), archiveScopeSignature: () => '',
        previewArchiveFiles: () => ({files: [file], totalBytes: text.length, missingFolders: []}),
    }, {}, {Blob, crypto: webcrypto, Uint8Array, DecompressionStream})
    const transfer = mods['zip-transfer-package']
    const mobile = mods['mobile-zip-archive']
    const desktop = mods['zip-import-archive']
    const options = {folder: '', output: path.join(dir, 'Full.zip')}
    const result = await transfer.preparePhonePackage(plugin, options)
    assert.equal(result.files, 1)
    assert.equal((await transfer.preparePhonePackage(plugin, {...options, changedOnly: true})).unchanged, true)
    const desktopArchive = await desktop.prepareZipImportArchive(options.output)
    t.after(() => desktopArchive.dispose())
    assert.deepEqual([...desktopArchive.metadataPaths], ['rudonium-transfer.json'])
    assert.equal(desktopArchive.transferPrefix, 'files')
    const marker = await desktopArchive.readMetadata('rudonium-transfer.json')
    const hash = createHash('sha256').update(text).digest('hex')
    const base = await transfer.readTransferBaseline(plugin, desktopArchive, 'files', '')
    assert.equal(base.files.get(file.path).hash, hash)
    assert.equal(reads.length, 2)
    assert.match(path.basename(reads[0]), /^archive-/)
    assert.equal(path.basename(reads[1]), base.id + '.json')
    for (const brand of ['rudonium','rupos']) {
        const markerPath = 'Inbox/' + brand + '-transfer.json'
        const mobileFile = await mobile.buildMobileZip([
            {path: markerPath, bytes: marker}, {path: 'Inbox/files/' + file.path, bytes: new TextEncoder().encode(text)},
        ])
        const loaded = await mobile.prepareMobileZip(mobileFile)
        assert.deepEqual([...loaded.metadataPaths], [markerPath])
        assert.equal(new TextDecoder().decode(await loaded.readMetadata(markerPath)), new TextDecoder().decode(marker))
        await loaded.dispose()
        const incoming = path.join(dir, brand + '.zip')
        await fs.writeFile(incoming, mobileFile)
        const zip = await desktop.prepareZipImportArchive(incoming)
        try {
            assert.equal(zip.transferPrefix, 'Inbox/files')
            const baseline = await transfer.readTransferBaseline(plugin, zip, zip.transferPrefix, '')
            assert.equal(baseline.files.get(file.path).hash, hash)
        } finally { await zip.dispose() }
    }
})

test('vault backup retries a changed source even after the originating window is gone', async t => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'rudonium-zip-retry-'))
    t.after(() => fs.rm(dir, {recursive: true, force: true}))
    const root = path.join(dir, 'Vault')
    const output = path.join(dir, 'Test.zip')
    const restored = path.join(dir, 'Restored')
    await fs.mkdir(root)
    const source = path.join(root, 'Example.md')
    await fs.writeFile(source, 'old')
    const { 'vault-backup-zip': zip } = await load(['vault-backup-zip'], {}, {}, {
        window: undefined, setTimeout: undefined,
    })
    let attempts = 0
    const newer = 'saved after initial inventory'
    await zip.writeVaultZip(root, output, progress => {
        if (progress.phase === 'write' && progress.files === 0 && progress.bytes === 0 && !progress.path) {
            if (++attempts === 1) require('node:fs').writeFileSync(source, newer)
        }
    })
    assert.equal(attempts, 2)
    await zip.restoreVaultZip(output, restored)
    assert.equal(await fs.readFile(path.join(restored, 'Example.md'), 'utf8'), newer)
})
