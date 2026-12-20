// SPDX-License-Identifier: GPL-3.0-only
const test = require('node:test')
const assert = require('node:assert/strict')
const { load } = require('./benchmark/migration-modules.cjs')

const tick = () => new Promise(resolve => setImmediate(resolve))
function deferred() {
    let resolve, reject
    const promise = new Promise((ok, fail) => { resolve = ok; reject = fail })
    return { promise, resolve, reject }
}
function host() {
    const dialogs = [], notices = []
    const document = { defaultView: { setTimeout, clearTimeout }, activeElement: null }
    class El {
        constructor(tag, { cls = [], text = '', attr = {}, value = '' } = {}) {
            this.tag = tag
            this.textContent = text
            this.value = value
            this.selectedIndex = 0
            this.attrs = { ...attr }
            this.children = []
            this.ownerDocument = document
            this.hidden = false
            this.scrollTop = 0
            this.classes = new Set([cls].flat())
            this.classList = { add: (...xs) => xs.forEach(x => this.classes.add(x)), remove: x => this.classes.delete(x),
                toggle: (x, on) => on ? this.classes.add(x) : this.classes.delete(x) }
        }
        createEl(tag, props) { const el = new El(tag, props); el.parent = this; this.children.push(el); return el }
        createDiv(props) { return this.createEl('div', props) }
        createSpan(props) { return this.createEl('span', props) }
        remove() { if (this.parent) this.parent.children = this.parent.children.filter(x => x !== this) }
        setText(value) { this.textContent = value }
        setAttribute(name, val) { this.attrs[name] = val }
        removeAttribute(name) { delete this.attrs[name] }
        append() {}
        empty() { this.children = [] }
        focus() { document.activeElement = this }
        find(pred) { return pred(this) ? this : this.children.map(x => x.find(pred)).find(Boolean) }
        button(label) { return this.find(x => x.tag === 'button' && x.textContent === label) }
        querySelector(selector) {
            return this.find(el => selector[0] === '.' ? el.classes.has(selector.slice(1)) : el.tag === selector)
        }
    }
    class Modal {
        constructor(app) { this.app = app; this.modalEl = new El('modal'); this.titleEl = this.modalEl.createDiv(); this.contentEl = this.modalEl.createDiv() }
        open() { dialogs.push(this); this.onOpen?.() }
        close() { dialogs.splice(dialogs.indexOf(this), 1); this.onClose?.() }
    }
    class Setting {
        constructor(parent) { this.controlEl = parent.createDiv() }
        setName() { return this }
        setDesc() { return this }
        addButton(fn) {
            const buttonEl = this.controlEl.createEl('button')
            const control = { buttonEl, setCta: () => control, setButtonText: text => { buttonEl.setText(text); return control },
                onClick: cb => { buttonEl.onclick = cb; return control } }
            fn(control)
            return this
        }
        addToggle(fn) {
            const control = { setValue: () => control, onChange: () => control, setDisabled() {} }
            fn(control)
            return this
        }
    }
    const api = { Modal, Setting, TFile: class {}, Notice: class { constructor(message) { notices.push(message) } },
        uiFor: () => en => en, uiDiagnostic: err => String(err), installModalLayout() {},
        confirmDiscardChanges: async () => false }
    const plugin = { app: { vault: { getAbstractFileByPath: () => undefined } }, settings: {}, register() {} }
    return { dialogs, notices, plugin, api, document }
}

test('cache hide allows the current optimization to finish and excludes a second run', async () => {
    const h = host(), save = deferred()
    const plan = { paths: [], summary: { hashes: 2, fileEntries: 0, idEntries: 0, mediaLinks: 0, bytesBefore: 100, bytesAfter: 80 } }
    let writes = 0
    const api = { ...h.api, previewCacheOptimization: async () => plan, applyCacheOptimization: () => { ++writes; return save.promise } }
    const m = (await load(['cache-optimization-ui', 'storage-dialog'], api))['cache-optimization-ui']
    m.openCacheOptimization(h.plugin); await tick()
    const win = h.dialogs[0]
    await win.contentEl.button('Apply').onclick()
    assert.equal(win.contentEl.button('Hide').attrs['data-rudonium-close-action'], 'true')
    win.close(); m.openCacheOptimization(h.plugin)
    assert.equal(h.dialogs.length, 0)
    save.resolve(plan); await tick()
    assert.equal(writes, 1)
    assert.deepEqual(h.notices, ['Cache optimized.'])
    m.openCacheOptimization(h.plugin); await tick()
    assert.equal(h.dialogs.length, 1)
})

test('restore hides an active copy and exposes the verified folder to the user on completion', async () => {
    const h = host(), result = deferred()
    let writes = 0
    const api = { ...h.api, listVaultBackups: async () => [], restoreVaultBackup: () => { writes++; return result.promise } }
    const m = (await load(['backup-settings-ui', 'storage-dialog'], api))['backup-settings-ui']
    m.openVaultBackups(h.plugin); await tick()
    const win = h.dialogs[0], input = win.contentEl.querySelector('input')
    input.value = 'C:\\Backups\\Obsidian.zip'; input.oninput()
    await Promise.resolve(win.close()); await tick()
    assert.equal(h.dialogs[0], win)
    const running = win.contentEl.button('Restore to New Folder').onclick()
    win.contentEl.button('Hide').onclick(); m.openVaultBackups(h.plugin)
    assert.equal(h.dialogs.length, 0)
    result.resolve('C:\\Recovered')
    await running
    assert.deepEqual(h.notices, ['Vault restored to C:\\Recovered'])
    assert.equal(writes, 1)
})

test('cancelling an export journal undo keeps its filter, scroll and source row; a running undo cannot be repeated', async () => {
    const h = host(), done = deferred()
    const row = { key: 'one', noteId: 123, at: 1, profile: 'Demo', path: 'Deck.md', status: 'confirmed', kind: 'fields' }
    let writes = 0
    const api = { ...h.api, readExportOperations: async () => [row], canOfferExportUndo: () => true,
        previewExportUndo: async () => ({ noteId: 123, profile: 'Demo', changes: [{ name: 'F', current: 'a', previous: 'b' }] }),
        applyExportUndo: () => { writes++; return done.promise } }
    const m = (await load(['export-operation-journal-ui','storage-dialog'], api))['export-operation-journal-ui']
    m.showExportOperationJournal(h.plugin, {}); await tick()
    const win = h.dialogs[0]
    win.contentEl.scrollTop = 92
    win.contentEl.button('Review Undo').onclick(); await tick()
    assert.equal(h.document.activeElement, win.contentEl.button('Cancel'))
    win.close()
    assert.equal(h.dialogs[0], win)
    assert.equal(win.contentEl.scrollTop, 92)
    assert.equal(h.document.activeElement, win.contentEl.button('Review Undo'))
    win.contentEl.button('Review Undo').onclick(); await tick()
    win.contentEl.button('Confirm Undo').onclick()
    win.close(); m.showExportOperationJournal(h.plugin, {})
    assert.deepEqual(h.dialogs, [win])
    assert.equal(win.contentEl.button('Finishing undo…').disabled, true)
    done.resolve(); await tick()
    assert.equal(writes, 1)
    assert.ok(win.contentEl.button('Close'))
})

test('export journal filters by file, ID, fields and tags and keeps a live match distinct from a confirmed write', async () => {
    const h = host(), checked = deferred()
    const record = { at: '2026-12-19T13:15:15Z', profile: 'Demo', path: 'Base/Крепости.md', deck: 'Knowledge' }
    const rows = [
        { ...record, key: 'one', noteId: 31, status: 'unknown', kind: 'fields', fields: [['Translation', 'digest']] },
        { ...record, key: 'two', noteId: 32, status: 'confirmed', kind: 'add-tags', tags: ['German'] },
        { ...record, key: 'three', noteId: 33, status: 'failed', kind: 'delete', reason: '<b>Error</b>' },
        { ...record, key: 'four', noteId: undefined, status: 'unknown', kind: 'create' },
    ]
    let path, recovered = 0
    const api = { ...h.api, uiFor: () => (_en, ru) => ru, readExportOperations: async (_plugin, deck) => {
        assert.equal(deck, 'Knowledge')
        return rows
    }, canOfferExportUndo: row => row.status === 'confirmed', requireExpectedAnkiProfile: async () => 'Demo',
    checkExportOperations: async (actual, profile) => {
        assert.equal(profile, 'Demo')
        assert.equal(actual, rows)
        return checked.promise
    }, openObsidianFile: async (_app, value) => { path = value } }
    const journal = (await load(['export-operation-journal-ui','storage-dialog'], api))['export-operation-journal-ui']
    journal.showExportOperationJournal(h.plugin, { deck: 'Knowledge', recover() { recovered++ } }); await tick()
    const win = h.dialogs[0], root = win.contentEl
    const find = text => root.find(el => el.textContent === text)
    const query = value => {
        const search = root.querySelector('input')
        search.value = value
        search.oninput()
    }
    assert.ok(find('Колода · Knowledge'))
    assert.ok(find('Операций в журнале · 4'))
    assert.ok(find('Подтверждено 1 · Без подтверждения 2 · Отклонено 1'))
    assert.equal(root.querySelector('select').value, 'unknown')
    assert.ok(find('Показано 2 из 2'))
    query('transLATION')
    assert.ok(find('Показано 1 из 1'))
    assert.ok(find('ID 31'))
    assert.equal(find('digest'), undefined)
    root.button('Сверить с Anki').onclick(); await tick()
    assert.equal(root.button('Обновить предпросмотр').disabled, true)
    checked.resolve(['one']); await tick()
    assert.ok(find('Сейчас совпадает с Anki'))
    assert.equal(rows[0].status, 'unknown')
    assert.equal(root.querySelector('input').value, 'transLATION')
    assert.equal(root.button('Проверить отмену'), undefined)
    const filter = root.querySelector('select')
    filter.value = 'all'; filter.onchange()
    query('КРЕПОСТИ')
    assert.ok(find('Показано 4 из 4'))
    query('German')
    assert.ok(find('ID 32'))
    assert.ok(root.button('Проверить отмену'))
    query('33')
    assert.ok(find('ID 33'))
    assert.equal(find('<b>Error</b>').tag, 'div')
    await root.button(record.path).onclick()
    assert.equal(path, record.path)
    query('unknown-filter')
    assert.ok(find('Подходящих операций нет.'))
    root.button('Проверить незавершённое создание').onclick()
    assert.equal(recovered, 1)
    assert.equal(h.dialogs.length, 0)
})

test('export journal pagination leaves unfiltered operation counts intact and handles legacy timestamps', async () => {
    const h = host()
    const rows = Array.from({ length: 41 }, (_, i) => ({ key: String(i), noteId: 100 + i, status: 'confirmed',
        kind: 'fields', path: 'Cards.md', profile: 'Test', at: i ? '2026-12-19T13:15:15Z' : 'unknown' }))
    const api = { ...h.api, readExportOperations: async () => rows, canOfferExportUndo: () => false }
    const journal = (await load(['export-operation-journal-ui','storage-dialog'], api))['export-operation-journal-ui']
    let previews = 0
    journal.showExportOperationJournal(h.plugin, { preview() { previews++ } }); await tick()
    const root = h.dialogs[0].contentEl
    const find = text => root.find(el => el.textContent === text)
    assert.ok(find('Showing 40 of 41'))
    assert.equal(find('ID 140'), undefined)
    assert.equal(root.button('Check in Anki'), undefined)
    root.button('Show 1 More').onclick()
    assert.ok(find('Showing 41 of 41'))
    assert.ok(find('ID 140'))
    const search = root.querySelector('input')
    search.value = '140'; search.oninput()
    assert.ok(find('Showing 1 of 1'))
    assert.ok(find('Recorded operations · 41'))
    root.button('Open Fresh Preview').onclick()
    assert.equal(previews, 1)
})

test('ZIP preview freezes the authorized selection and native close waits for the import receipt', async () => {
    const h = host(), done = deferred()
    let writes = 0, previews = 0, disposed = 0
    const archive = { files: ['A.md'], prefixes: [], ignoredFiles: 0, dispose: async () => { disposed++ } }
    const api = { ...h.api, inspectZipImportRecovery: async () => undefined, inspectVaultBackupSource: async () => undefined,
        prepareZipImport: async () => archive, compareZipImport: async () => ({ options: { target: '' },
            rows: [{ path: 'A.md', archivePath: 'A.md', status: 'new', markdown: true, size: 15 }] }),
        applyZipImport: (plugin, plan, selected) => { assert.deepEqual([...selected], ['A.md']); writes++; return done.promise },
        previewVaultExport: async () => { previews++ } }
    const m = (await load(['zip-import-ui', 'storage-dialog'], api))['zip-import-ui']
    m.openZipImport(h.plugin, { sourcePath: 'C:\\Data.zip' }); await tick()
    const win = h.dialogs[0]
    win.contentEl.button('Compare Files').onclick(); await tick()
    win.contentEl.button('Import Selected (1)').onclick()
    assert.equal(win.contentEl.button('Finishing the write…').disabled, true)
    win.close(); m.openZipImport(h.plugin)
    assert.deepEqual(h.dialogs, [win])
    done.resolve({ paths: ['A.md'], markdownPaths: ['A.md'], backupPath: 'Backups/Test' }); await tick()
    assert.equal(writes, 1)
    assert.equal(previews, 1)
    assert.equal(disposed, 1)
    assert.equal(h.dialogs.length, 0)
    assert.match(h.notices.at(-1), /Imported 1 files.*Backups\/Test/)
})

test('ZIP read cancellation returns to the editable source form without writing', async () => {
    const h = host(), pending = deferred()
    let signal, attempts = 0
    const api = { ...h.api, inspectZipImportRecovery: async () => undefined, inspectVaultBackupSource: async () => undefined,
        prepareZipImport: (_plugin, _source, _progress, abort) => { signal = abort; attempts++; return pending.promise } }
    const m = (await load(['zip-import-ui', 'storage-dialog'], api))['zip-import-ui']
    m.openZipImport(h.plugin, { sourcePath: 'C:\\Data.zip' }); await tick()
    const win = h.dialogs[0]
    assert.equal(win.contentEl.button('Cancel Reading').attrs['data-rudonium-close-action'], 'true')
    win.close()
    assert.equal(signal.aborted, true)
    pending.reject(Error('Reading cancelled.')); await tick()
    assert.equal(attempts, 1)
    assert.equal(h.dialogs[0], win)
    assert.equal(win.contentEl.querySelector('input').value, 'C:\\Data.zip')
    win.close(); assert.equal(h.dialogs.length, 0)
})

test('archive scope protects changed folders and waits for persistence before closing', async () => {
    const h = host(), save = deferred(), decisions = [], stored = []
    const api = { ...h.api, readArchiveSettings: () => ({ includeFolders: ['Cards'], excludeFolders: [], includeAttachments: false }),
        vaultFolderEntries: () => [{ path: 'Cards' }], createFolderTree: () => ({ setDisabled() {} }),
        confirmDiscardChanges: async () => { decisions.push(true); return false },
        saveArchiveSettings: async (_plugin, draft) => { stored.push([...draft.includeFolders]); await save.promise },
        previewArchiveFiles: async () => ({ totalFiles: 0, markdownFiles: 0, attachments: 0, totalBytes: 0, excludedFiles: 0, excludedBytes: 0, missingFolders: [] }) }
    const m = (await load(['archive-settings-ui', 'storage-dialog'], api))['archive-settings-ui']
    m.openArchiveFolders(h.plugin)
    const win = h.dialogs[0]
    win.contentEl.button('Include All Folders').onclick()
    win.close(); await tick()
    assert.equal(h.dialogs[0], win)
    assert.equal(decisions.length, 1)
    const run = win.contentEl.button('Save Selection').onclick()
    win.close(); m.openArchiveFolders(h.plugin)
    assert.deepEqual(h.dialogs, [win])
    save.resolve(); await run
    assert.deepEqual(stored, [[]]); assert.equal(h.dialogs.length, 0)
})

test('late successful ZIP preparation remains a success when close requested cancellation', async () => {
    const h = host(), write = deferred()
    let signal, writes = 0
    const api = { ...h.api, readArchiveSettings: () => ({ includeFolders: [], excludeFolders: [], changedOnly: false, outputDirectory: 'C:\\Output' }),
        describeArchiveScope: () => 'All folders', archiveScopeSignature: () => 'all', archiveSize: String,
        previewArchiveFiles: async () => ({ totalFiles: 1, markdownFiles: 1, attachments: 0, totalBytes: 10, excludedFiles: 0 }),
        preparePhonePackage: (_plugin, _options, _progress, abort) => { signal = abort; writes++; return write.promise } }
    const m = (await load(['zip-import-ui', 'storage-dialog'], api))['zip-import-ui']
    m.openArchivePackage(h.plugin); await tick()
    const win = h.dialogs[0]
    const run = win.contentEl.button('Save Package').onclick()
    win.close()
    assert.equal(signal.aborted, true)
    m.openArchivePackage(h.plugin); assert.deepEqual(h.dialogs, [win])
    write.resolve({ files: 1, output: 'C:\\Output\\Cards.zip' }); await run
    assert.equal(writes, 1)
    assert.ok(win.contentEl.find(x => x.classes.has('is-success')))
    assert.ok(win.contentEl.find(x => x.textContent.includes('Cards.zip')))
    win.contentEl.button('Done').onclick(); assert.equal(h.dialogs.length, 0)
})

test('image replacement finishes the current file, leaves the next unchanged and reports the verified backup', async t => {
    const fs = require('node:fs/promises'), path = require('node:path'), os = require('node:os')
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'rudonium-storage-'))
    t.after(() => fs.rm(tmp, { recursive: true, force: true }))
    const root = path.join(tmp, 'Vault')
    await fs.mkdir(root)
    const h = host(), write = deferred(), firstWrite = deferred()
    const files = ['a.png', 'b.png'].map(name => Object.assign(new h.api.TFile(), { name, path: name, stat: { ctime: 1, mtime: 1, size: 12 } }))
    const original = Uint8Array.of(1,2,3).buffer, smaller = Uint8Array.of(1).buffer
    const values = new Map(files.map(f => [f, original]))
    const hash = data => require('node:crypto').createHash('sha256').update(Buffer.from(data)).digest('hex')
    const vault = h.plugin.app.vault
    Object.assign(vault, { adapter: { getBasePath: () => root }, readBinary: async f => values.get(f),
        getAbstractFileByPath: name => files.find(f => f.path === name),
        modifyBinary: async (f, data) => { firstWrite.resolve(); await write.promise; values.set(f, data) } })
    h.plugin.app.metadataCache = { resolvedLinks: { 'Deck.md': { 'a.png': 1, 'b.png': 1 } } }
    const api = { ...h.api, optimizedImageFolder: 'optimized', resolveSyncScope: () => ({ label: 'Deck', files: [{ path: 'Deck.md' }], signature: 's' }),
        syncScopeSignature: () => 's', withFastScanReadLock: (_plugin, fn) => fn(0, () => 1), readImageOptimization: () => ({}),
        optimizeImage: async () => ({ bytes: smaller, width: 1, height: 1, originalWidth: 3, originalHeight: 3 }),
        imageHash: async bytes => hash(bytes) }
    const m = (await load(['local-image-optimization','storage-dialog'], api))['local-image-optimization']
    m.openLocalImageOptimization(h.plugin)
    const win = h.dialogs[0]
    win.contentEl.button('Preview Images').onclick(); await tick()
    win.contentEl.button('Select All').onclick()
    win.contentEl.button('Review Selected Images').onclick(); win.close()
    assert.equal(win.contentEl.button('Review Selected Images').hidden, false)
    win.contentEl.button('Review Selected Images').onclick()
    win.contentEl.button('Back Up and Replace').onclick()
    await Promise.race([firstWrite.promise, new Promise((_, no) => {
        const timer = setTimeout(() => no(Error('The first image was never written')), 1000)
        timer.unref()
    })])
    win.close()
    assert.equal(win.contentEl.button('Stop After Current Image').disabled, true)
    m.openLocalImageOptimization(h.plugin); assert.deepEqual(h.dialogs, [win])
    write.resolve(); await tick(); await tick()
    assert.equal(values.get(files[0]), smaller)
    assert.equal(values.get(files[1]), original)
    assert.ok(win.contentEl.find(x => x.textContent.includes('Optimized 1 of 2 images')))
    assert.ok(win.contentEl.find(x => x.classes.has('is-warning')))
    const [backup] = (await fs.readdir(tmp)).filter(n => n.startsWith('anki-image-backup-'))
    assert.equal(hash(await fs.readFile(path.join(tmp, backup, 'a.png'))), hash(original))
    assert.deepEqual(await fs.readdir(path.join(tmp, backup)), ['a.png'])
    win.contentEl.button('Done').onclick(); assert.equal(h.dialogs.length, 0)
})

test('cloud folder check cancels a read and only shows the verified result for the live window', async () => {
    const h = host(), pending = deferred()
    let signal
    const api = { ...h.api, vaultFolderEntries: () => [] }
    const m = (await load(['cloud-folder-check','storage-dialog'], api))['cloud-folder-check']
    const run = (_folder, abort) => { signal = abort; return pending.promise }
    m.openCloudFolderCheck(h.plugin.app, run, '', en => en)
    const first = h.dialogs[0]
    first.contentEl.button('Check Folder').onclick()
    first.close()
    assert.equal(signal.aborted, true)
    m.openCloudFolderCheck(h.plugin.app, run, '', en => en)
    const second = h.dialogs[0]
    second.contentEl.button('Check Folder').onclick()
    pending.resolve({ folder: '', checked: 1, unchanged: 1, changed: [], unavailable: [], unindexed: [], complete: true })
    await tick()
    assert.ok(second.contentEl.find(x => x.classes.has('is-success')))
    assert.equal(second.contentEl.button('Close').attrs['data-rudonium-close-action'], 'true')
})

test('ZIP exchange and a nested text comparison each offer their own safe exit', async () => {
    const h = host()
    const archive = { files: ['A.md'], prefixes: [], ignoredFiles: 0, dispose: async () => {} }
    const api = { ...h.api, inspectZipImportRecovery: async () => undefined, inspectVaultBackupSource: async () => undefined,
        prepareZipImport: async () => archive, compareZipImport: async () => ({ options: { target: '' },
            rows: [{ path: 'A.md', archivePath: 'A.md', status: 'different', markdown: true, size: 15, currentText: 'Before', archiveText: 'After' }] }),
        readArchiveSettings: () => ({ includeFolders: [], excludeFolders: [] }), describeArchiveScope: () => 'All folders' }
    const m = (await load(['zip-import-ui', 'storage-dialog'], api))['zip-import-ui']
    m.openZipExchange(h.plugin)
    assert.equal(h.dialogs[0].contentEl.button('Close').attrs['data-rudonium-close-action'], 'true')
    h.dialogs[0].close()
    m.openZipImport(h.plugin, { sourcePath: 'C:\\Data.zip' }); await tick()
    const win = h.dialogs[0]
    win.contentEl.button('Compare Files').onclick(); await tick()
    win.contentEl.button('Compare').onclick(); await tick()
    const child = h.dialogs[1]
    assert.equal(child.contentEl.button('Close').attrs['data-rudonium-close-action'], 'true')
    child.close()
    assert.deepEqual(h.dialogs, [win])
    assert.equal(win.contentEl.button('Import Selected (0)').disabled, true)
})
