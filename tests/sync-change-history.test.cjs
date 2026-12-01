// SPDX-License-Identifier: GPL-3.0-only
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { load } = require('./benchmark/migration-modules.cjs')
const ready = load(['sync-change-history'], {})
const change = (noteId, overrides = {}) => ({ mode: 'one-way', action: 'edit', direction: 'to-anki',
    path: 'История/Крепости.md', profile: 'User', noteId, fields: [{ name: 'Front', before: '', after: '<img src=x>' }], ...overrides })

function host() {
    const files = new Map(), accesses = []
    const adapter = {
        async exists(path) { accesses.push('exists'); return files.has(path) },
        async read(path) { accesses.push('read'); return files.get(path) },
        async write(path, text) { accesses.push('write'); files.set(path, text) },
        async remove(path) { accesses.push('remove'); files.delete(path) },
    }
    const plugin = { settings: {}, manifest: { id: 'plugin' }, app: { vault: { configDir: '.my-config', adapter } } }
    return { files, adapter, accesses, plugin }
}

test('only opt-in records changes; before/after preserve literal markup and empty vs unavailable values', async () => {
    const lib = (await ready)['sync-change-history']
    const { plugin, files, accesses } = host()
    await lib.recordSyncChanges(plugin, [change(1)])
    assert.deepEqual(accesses, [])
    plugin.settings.SYNC_CHANGE_HISTORY = true
    const edits = [change(2), change(3, { mode: 'two-way', direction: 'to-obsidian', fields: [{ name: 'Back', after: '' }] })]
    const saved = lib.recordSyncChanges(plugin, edits)
    edits[0].fields[0].after = 'later'
    await saved
    const [toVault, toAnki] = await lib.readSyncChanges(plugin)
    assert.equal(toVault.fields[0].before, undefined)
    assert.equal(toVault.fields[0].after, '')
    assert.equal(toAnki.fields[0].before, '')
    assert.equal(toAnki.fields[0].after, '<img src=x>')
    assert.equal(toAnki.profile, 'User')
    assert.equal(toVault.mode, 'two-way')
    assert.equal(toVault.direction, 'to-obsidian')
    assert.ok(Date.parse(toVault.at))
    assert.match([...files.keys()][0], /^\.my-config\/plugins\/plugin\/sync-change-history/)
    plugin.settings.SYNC_CHANGE_HISTORY = false
    const before = accesses.length
    await lib.recordSyncChanges(plugin, [change(4)])
    assert.equal(accesses.length, before)
    assert.deepEqual(Array.from(await lib.readSyncChanges(plugin), row => row.noteId), [3, 2])
})

test('an attachment upload and a local ID date update can be reopened after restart', async () => {
    const api = (await ready)['sync-change-history']
    const { plugin } = host()
    plugin.settings.SYNC_CHANGE_HISTORY = true
    await api.recordSyncChanges(plugin, [
        { ...change(11), action: 'media', direction: 'to-anki' },
        { ...change(12), action: 'id-date', direction: 'local' },
    ])
    const rows = await api.readSyncChanges({ ...plugin })
    assert.deepEqual(Array.from(rows, row => [row.noteId, row.action, row.direction]), [
        [12, 'id-date', 'local'], [11, 'media', 'to-anki'],
    ])
})

test('concurrent changes ordered around reads and explicit clearing; disabled history is still clearable', async () => {
    const lib = (await ready)['sync-change-history']
    const { plugin, files, accesses } = host()
    plugin.settings.SYNC_CHANGE_HISTORY = true
    const writes = [lib.recordSyncChanges(plugin, [change(1)]), lib.recordSyncChanges(plugin, [change(2)])]
    const before = lib.readSyncChanges(plugin)
    writes.push(lib.recordSyncChanges(plugin, [change(3)]))
    const clear = lib.clearSyncChanges(plugin)
    writes.push(lib.recordSyncChanges(plugin, [change(4)]))
    await Promise.all([...writes, clear])
    assert.deepEqual(Array.from(await before, row => row.noteId), [2, 1])
    assert.deepEqual(Array.from(await lib.readSyncChanges(plugin), row => row.noteId), [4])
    assert.equal(accesses.filter(value => value === 'write').length, 3)
    plugin.settings.SYNC_CHANGE_HISTORY = false
    await lib.clearSyncChanges(plugin)
    assert.equal(files.size, 0)
})

test('caps retained rows, bytes and field text; clears corrupt files and never turns diagnostic failures into sync failures', async () => {
    const lib = (await ready)['sync-change-history']
    const { plugin, adapter, files } = host()
    plugin.settings.SYNC_CHANGE_HISTORY = true
    await lib.recordSyncChanges(plugin, Array.from({length: 1320}, (_, i) => change(i + 1)))
    let rows = await lib.readSyncChanges(plugin)
    assert.equal(rows.length, lib.syncHistoryLimit)
    assert.equal(rows.at(-1).noteId, 321)
    const field = { name: 'Back', before: 'я'.repeat(3000), after: 'a'.repeat(3000) }
    await lib.recordSyncChanges(plugin, Array.from({length: 40}, (_, i) => change(i + 821, { fields: Array(40).fill(field) })))
    rows = await lib.readSyncChanges(plugin)
    assert.equal(rows[0].noteId, 860)
    assert.equal(rows.length, 1000)
    assert.ok(rows.some(row => row.compact))
    assert.equal(rows[0].omittedFields, 8)
    assert.match(rows[0].fields[0].before, /…$/u)
    assert.ok(Array.from(files.values()).every(text => Buffer.byteLength(text) <= 1024 * 1024))
    const original = adapter.write
    adapter.write = async (file) => { files.set(file, '{'); throw Error('disk full') }
    await lib.recordSyncChanges(plugin, [change(861)])
    assert.equal(lib.syncHistoryWriteFailed(plugin), true)
    assert.equal((await lib.readSyncChanges(plugin))[0].noteId, 860)
    adapter.write = original
    await lib.recordSyncChanges(plugin, [change(862)])
    assert.equal((await lib.readSyncChanges(plugin))[0].noteId, 862)
    for (const key of files.keys()) files.set(key, '{"version":1,"rows":[{}]}')
    await assert.rejects(lib.readSyncChanges(plugin), /Cannot read/)
    await lib.recordSyncChanges(plugin, [change(863)])
    assert.equal(lib.syncHistoryWriteFailed(plugin), true)
    await lib.clearSyncChanges(plugin)
    assert.equal(lib.syncHistoryWriteFailed(plugin), false)
    assert.equal((await lib.readSyncChanges(plugin)).length, 0)
})

test('history viewer filters modes, directions and IDs, renders field content as text, and confirms clearing', async () => {
    class El {
        constructor(tag = 'div', opts = {}) { this.tag = tag; this.text = opts.text; this.nodes = []; this.value = opts.value ?? ''; this.attrs = opts.attr ?? {} }
        empty() { this.nodes = [] }
        setText(text) { this.text = text }
        focus() {}
        createEl(tag, opts) { const child = new El(tag, opts); this.nodes.push(child); return child }
        createDiv(opts) { return this.createEl('div', opts) }
        descendants() { return [this, ...this.nodes.flatMap(child => child.descendants())] }
    }
    let dialog
    class Modal {
        constructor() { this.titleEl = new El(); this.contentEl = new El(); dialog = this }
        open() { this.onOpen() }
    }
    const { plugin } = host()
    plugin.settings.SYNC_CHANGE_HISTORY = true
    const modules = await load(['sync-change-history', 'sync-change-history-ui', 'sync-history-undo'], {
        uiFor: () => (_en, ru) => ru, installModalLayout() {}, Modal,
    })
    const history = modules['sync-change-history']
    await history.recordSyncChanges(plugin, [change(11), change(12, { mode: 'two-way', direction: 'to-obsidian' })])
    modules['sync-change-history-ui'].openSyncChangeHistory(plugin)
    const tick = () => new Promise(resolve => setImmediate(resolve))
    await tick()
    const all = () => dialog.contentEl.descendants()
    const find = (tag, text) => all().find(node => node.tag === tag && node.text === text)
    const count = () => all().filter(node => node.tag === 'summary').length
    assert.equal(count(), 2)
    assert.ok(find('pre', '<img src=x>'))
    assert.ok(find('pre', '(Пусто)'))
    const search = all().find(node => node.attrs.type === 'search')
    const [mode, direction] = all().filter(node => node.tag === 'select')
    mode.value = 'two-way'; mode.onchange()
    assert.equal(count(), 1)
    direction.value = 'to-anki'; direction.onchange()
    assert.equal(count(), 0)
    direction.value = ''; mode.value = ''; search.value = '11'; search.oninput()
    assert.equal(count(), 1)
    assert.ok(all().some(node => node.tag === 'summary' && node.text.includes('ID 11')))
    find('button', 'Очистить журнал').onclick()
    find('button', 'Отмена').onclick()
    await tick()
    assert.equal((await history.readSyncChanges(plugin)).length, 2)
    find('button', 'Очистить журнал').onclick()
    await find('button', 'Удалить журнал').onclick()
    assert.equal((await history.readSyncChanges(plugin)).length, 0)
})

test('choosing a new retention takes effect immediately, independently of history recording, including after restart', async () => {
    const api = (await ready)['sync-change-history']
    const { plugin } = host()
    plugin.saveAllData = async () => {}
    assert.equal(api.historyRetention(plugin), 1000)
    assert.throws(() => api.setHistoryRetention(plugin, 0), /Invalid/)
    plugin.settings.SYNC_CHANGE_HISTORY = true
    await api.recordSyncChanges(plugin, [change(11), change(12), change(13)])
    await api.setHistoryRetention(plugin, 2)
    assert.deepEqual(Array.from(await api.readSyncChanges({ ...plugin }), row => row.noteId), [13, 12])
    plugin.saveAllData = async () => { throw Error('disk full') }
    await assert.rejects(api.setHistoryRetention(plugin, 1), /disk full/)
    assert.equal(api.historyRetention(plugin), 2)
})

test('increasing retention after an interrupted trim never restores discarded rows', async () => {
    const api = (await ready)['sync-change-history']
    const { plugin, adapter } = host()
    let savedLimit
    plugin.saveAllData = async function () { savedLimit = this.settings.SYNC_CHANGE_HISTORY_LIMIT }
    plugin.settings.SYNC_CHANGE_HISTORY = true
    await api.recordSyncChanges(plugin, [change(11), change(12), change(13)])
    const write = adapter.write
    adapter.write = async () => { throw Error('Disk full') }
    await assert.rejects(api.setHistoryRetention(plugin, 1), /Disk full/)
    assert.equal(savedLimit, 1)
    const restarted = { ...plugin, settings: { ...plugin.settings, SYNC_CHANGE_HISTORY_LIMIT: savedLimit } }
    await assert.rejects(api.setHistoryRetention(restarted, 3), /Disk full/)
    assert.deepEqual(Array.from(await api.readSyncChanges(restarted), row => row.noteId), [13])
    adapter.write = write
    await api.setHistoryRetention(restarted, 3)
    assert.equal(savedLimit, 3)
    await api.recordSyncChanges(restarted, [change(14)])
    assert.deepEqual(Array.from(await api.readSyncChanges(restarted), row => row.noteId), [14, 13])
})

async function undoHost() {
    const { plugin, adapter } = host()
    plugin.settings.SYNC_CHANGE_HISTORY = true
    plugin.settings.Syntax = {}
    let liveProfile = 'User', failReply = false, writes = 0, afterSnapshot
    const onSnapshot = action => { afterSnapshot = action }
    const note = { modelName: 'Basic', fields: { Front: { value: 'After' } }, tags: ['kept','added'] }
    class TFile {}
    class MarkdownView {}
    const file = Object.assign(new TFile(), { path: 'История/Крепости.md', extension: 'md' })
    let markdown = 'Header\n- Q :: After\n<!--ID: 12-->\nOther\n'
    plugin.app.vault.getAbstractFileByPath = path => file.path === path ? file : undefined
    plugin.app.vault.read = async () => markdown
    plugin.app.vault.process = async (_file, transform) => { markdown = transform(markdown); writes++ }
    plugin.app.workspace = { getLeavesOfType: () => [] }
    const hooks = { TFile, MarkdownView, withFastScanReadLock: async (_plugin, action) => action(), uiFor: () => en => en,
        hasPendingAnkiWrite: () => false, hasPendingBidirectionalWrite: () => false, ensureScheduledBackup: async () => {},
        requireExpectedAnkiProfile: async (_plugin, requested) => { if (requested !== liveProfile) throw Error('profile changed') },
        findOpenNotesForUpdate: async () => new Set(), findIdMarkers: text =>
            text.split('\n').flatMap((line, i) => line.includes('<!--ID: 12-->') ? [{ id: 12, line: i + 1 }] : []),
        cardFieldHazards: () => [], isProtectedAnkiTag: () => false,
        readReviewedNoteSnapshots: async () => { afterSnapshot?.(writes); return new Map([[12, note]]) },
        snapshotFields: n => Object.entries(n.fields).map(([k,v]) => [k,v.value]),
        updateNoteFields: (id, fields) => ({action:'updateNoteFields', version:6, params:{note:{id,fields}}}),
        withAnkiWriteDeadline: async (_app, write) => write(),
        invoke: async (action, params) => {
            writes++
            if (action === 'updateNoteFields') {
                assert.equal(params.note.id, 12)
                for (const [k,v] of Object.entries(params.note.fields)) note.fields[k].value = v
            } else if (action === 'removeTags') note.tags = note.tags.filter(tag => !params.tags.split(' ').includes(tag))
            else throw Error('unexpected write')
            if (failReply) throw Error('response lost')
            return null
        } }
    const loaded = await load(['sync-change-history', 'sync-history-undo'], hooks)
    const journal = loaded['sync-change-history'], undo = loaded['sync-history-undo']
    const record = async overrides => {
        await journal.recordSyncChanges(plugin, [change(12, { fields: [{ name:'Front',before:'Before',after:'After' }],
            undo: {kind:'fields',model:'Basic'}, ...overrides })])
        return (await journal.readSyncChanges(plugin))[0]
    }
    return { plugin, journal, undo, adapter, note, record, onSnapshot, setProfile: p => { liveProfile=p }, reads: () => markdown,
        edit: text => { markdown=text }, loseReply: value => { failReply = value }, writes: () => writes }
}

test('undo verifies the profile, exact note type and recorded after-values before restoring Anki fields', async () => {
    const h = await undoHost()
    const row = await h.record()
    h.setProfile('Another user')
    await assert.rejects(h.undo.undoSyncChange(h.plugin, row.operationId), /profile changed/)
    h.setProfile('User')
    h.note.modelName = 'Other'
    await assert.rejects(h.undo.undoSyncChange(h.plugin, row.operationId), /changed/)
    h.note.modelName = 'Basic'
    h.note.fields.Front.value = 'User edit'
    await assert.rejects(h.undo.undoSyncChange(h.plugin, row.operationId), /changed/)
    assert.equal(h.writes(), 0)
    h.note.fields.Front.value = 'After'
    const results = await Promise.allSettled([h.undo.undoSyncChange(h.plugin, row.operationId), h.undo.undoSyncChange(h.plugin, row.operationId)])
    assert.deepEqual(results.map(r => r.status), ['fulfilled', 'rejected'])
    assert.equal(h.writes(), 1)
    assert.equal(h.note.fields.Front.value, 'Before')
    assert.equal((await h.journal.readSyncChanges(h.plugin))[0].undoState, 'done')
})

test('lost Anki acknowledgement is reconciled after reopening without a second write', async () => {
    const h = await undoHost()
    const row = await h.record()
    h.loseReply(true)
    await assert.rejects(h.undo.undoSyncChange(h.plugin, row.operationId), /response lost/)
    assert.equal((await h.journal.readSyncChanges(h.plugin))[0].undoState, 'pending')
    await h.undo.undoSyncChange({ ...h.plugin }, row.operationId)
    assert.equal(h.writes(), 1)
    assert.equal((await h.journal.readSyncChanges(h.plugin))[0].undoState, 'done')
})

test('tag undo preserves unrelated tags and checks actual membership before dispatch', async () => {
    const h = await undoHost()
    const row = await h.record({ action:'tags', fields:[{name:'Tags (+)',after:'added'}],
        undo:{kind:'tags',model:'Basic',added:['added'],removed:[]} })
    h.note.tags.push('later')
    await h.undo.undoSyncChange(h.plugin, row.operationId)
    assert.deepEqual(h.note.tags, ['kept','later'])
})

test('local undo locates a unique ID and exact card, preserves surrounding text and rejects a duplicate marker', async () => {
    const h = await undoHost()
    const row = await h.record({direction:'to-obsidian', undo:{kind:'markdown',before:'- Q :: Before\n<!--ID: 12-->',after:'- Q :: After\n<!--ID: 12-->'}})
    h.edit('Moved section\n' + h.reads() + '<!--ID: 12-->\n')
    await assert.rejects(h.undo.undoSyncChange(h.plugin, row.operationId), /changed/)
    h.edit(h.reads().slice(0, -'<!--ID: 12-->\n'.length))
    await h.undo.undoSyncChange(h.plugin, row.operationId)
    assert.equal(h.reads(), 'Moved section\nHeader\n- Q :: Before\n<!--ID: 12-->\nOther\n')
})

test('long field text and old diagnostic rows never become undo requests', async () => {
    const h = await undoHost()
    const row = await h.record({fields:[{name:'Front',before:'x'.repeat(2049),after:'After'}]})
    assert.equal(row.undo, undefined)
    await assert.rejects(h.undo.undoSyncChange(h.plugin, row.operationId), /Undo unavailable/)
    assert.ok(h.undo.undoUnavailable(change(12), en => en))
    assert.equal(h.writes(), 0)
})

test('undo remains pending when the profile switches during the final Anki readback or a retry', async () => {
    const h = await undoHost()
    const row = await h.record()
    h.onSnapshot(writes => { if (writes) h.setProfile('Other') })
    await assert.rejects(h.undo.undoSyncChange(h.plugin, row.operationId), /profile changed/)
    assert.equal((await h.journal.readSyncChanges(h.plugin))[0].undoState, 'pending')
    h.setProfile('User')
    await assert.rejects(h.undo.undoSyncChange(h.plugin, row.operationId), /profile changed/)
    assert.equal(h.writes(), 1)
    h.setProfile('User')
    h.onSnapshot(undefined)
    await h.undo.undoSyncChange(h.plugin, row.operationId)
    assert.equal((await h.journal.readSyncChanges(h.plugin))[0].undoState, 'done')
    assert.equal(h.writes(), 1)
})

test('undo remains pending when the profile switches during Markdown readback', async () => {
    const h = await undoHost()
    const row = await h.record({ direction: 'to-obsidian', undo: {kind: 'markdown',
        before: '- Q :: Before\n<!--ID: 12-->', after: '- Q :: After\n<!--ID: 12-->'} })
    const read = h.plugin.app.vault.read
    h.plugin.app.vault.read = async file => {
        const text = await read(file)
        if (h.writes()) h.setProfile('Other')
        return text
    }
    await assert.rejects(h.undo.undoSyncChange(h.plugin, row.operationId), /profile changed/)
    assert.equal((await h.journal.readSyncChanges(h.plugin))[0].undoState, 'pending')
    h.setProfile('User')
    await assert.rejects(h.undo.undoSyncChange(h.plugin, row.operationId), /profile changed/)
    h.setProfile('User')
    h.plugin.app.vault.read = read
    await h.undo.undoSyncChange(h.plugin, row.operationId)
    assert.equal(h.writes(), 1)
})

test('an interrupted history clear never reopens an older snapshot in place of the latest one', async () => {
    const history = (await ready)['sync-change-history']
    const { plugin, adapter } = host()
    plugin.settings.SYNC_CHANGE_HISTORY = true
    await history.recordSyncChanges(plugin, [change(1)])
    await history.recordSyncChanges(plugin, [change(2)])
    const remove = adapter.remove
    adapter.remove = async path => { if (path.endsWith('.1')) throw Error('remove denied'); await remove(path) }
    await assert.rejects(history.clearSyncChanges(plugin), /remove denied/)
    assert.deepEqual(Array.from(await history.readSyncChanges({ ...plugin }), row => row.noteId), [2, 1])
    adapter.remove = remove
    await history.clearSyncChanges(plugin)
    assert.equal((await history.readSyncChanges(plugin)).length, 0)
})

test('an expired history row cannot be undone from an old dialog after a trim write fails', async () => {
    const h = await undoHost()
    const obsolete = await h.record()
    await h.record()
    h.plugin.saveAllData = async () => {}
    const write = h.adapter.write
    h.adapter.write = async () => { throw Error('disk full') }
    await assert.rejects(h.journal.setHistoryRetention(h.plugin, 1), /disk full/)
    h.adapter.write = write
    await assert.rejects(h.undo.undoSyncChange(h.plugin, obsolete.operationId), /Undo unavailable/)
    assert.equal(h.writes(), 0)
})
