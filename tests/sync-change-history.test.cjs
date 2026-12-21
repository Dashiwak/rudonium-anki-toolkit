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
        constructor(tag = 'div', opts = {}) { this.tag = tag; this.text = opts.text; this.nodes = []; this.value = opts.value ?? ''; this.attrs = opts.attr ?? {}; this.isConnected = true }
        empty() { for (const child of this.nodes.flatMap(node => node.descendants())) child.isConnected = false; this.nodes = [] }
        setText(text) { this.text = text }
        focus() { focused = this }
        click() { if (this.onclick) this.onclick() }
        setAttribute(name, value) { this.attrs[name] = value }
        createEl(tag, opts) { const child = new El(tag, opts); child.parent = this; this.nodes.push(child); return child }
        createDiv(opts) { return this.createEl('div', opts) }
        createSpan(opts) { return this.createEl('span', opts) }
        descendants() { return [this, ...this.nodes.flatMap(child => child.descendants())] }
    }
    const stack = []
    let dialog, focused
    class Modal {
        constructor(app) { this.app = app; this.modalEl = { classList: require('./dom-class-list.cjs')() }; this.titleEl = new El(); this.contentEl = new El() }
        open() { stack.push(this); dialog = this; this.onOpen() }
        close() { stack.pop(); dialog = stack.at(-1); this.onClose() }
    }
    const { plugin } = host()
    plugin.settings.SYNC_CHANGE_HISTORY = true
    const modules = await load(['sync-change-history', 'sync-change-history-ui', 'issue-badge', 'sync-history-undo', 'dialog-confirmation', 'dialog-confirmation-core'], {
        uiFor: () => (_en, ru) => ru, uiDiagnostic: error => error.message, installModalLayout() {}, Modal,
    })
    const history = modules['sync-change-history']
    await history.recordSyncChanges(plugin, [change(11), change(12, { mode: 'two-way', direction: 'to-obsidian', action: 'skip', issueKind: 'marker' })])
    modules['sync-change-history-ui'].openSyncChangeHistory(plugin)
    const tick = () => new Promise(resolve => setImmediate(resolve))
    await tick()
    const all = () => dialog.contentEl.descendants()
    const find = (tag, text) => all().find(node => node.tag === tag && node.text === text)
    const count = () => all().filter(node => node.attrs['aria-controls']).length
    assert.equal(find('button', 'Все').nodes[0].text, '2')
    assert.equal(find('button', 'Успешно').nodes[0].text, '1')
    assert.equal(find('button', 'Пропущено').nodes[0].text, '1')
    assert.ok(find('span', 'Показано 2 из 2'))
    assert.equal(all().filter(node => node.tag === 'tbody').length, 2)
    assert.equal(all().filter(node => node.tag === 'time').length, 2)
    assert.ok(find('span', 'Успешно'))
    assert.ok(find('span', 'Пропущено'))
    const toggle = all().find(node => node.attrs['aria-controls'])
    const panel = all().find(node => node.attrs.id === toggle.attrs['aria-controls'])
    assert.equal(panel.hidden, true)
    assert.equal(toggle.text, 'История/Крепости.md')
    const row = toggle.parent.parent
    const choose = row.nodes[0].nodes[0]
    assert.equal(row.attrs['data-highlighted'], 'false')
    toggle.onclick()
    assert.equal(row.attrs['data-highlighted'], 'true')
    choose.checked = true
    choose.onchange()
    assert.equal(panel.hidden, false)
    assert.equal(toggle.attrs['aria-expanded'], 'true')
    toggle.onclick()
    assert.equal(panel.hidden, true)
    assert.equal(row.attrs['data-highlighted'], 'true', 'collapse keeps selected rows highlighted')
    choose.checked = false
    choose.onchange()
    assert.equal(row.attrs['data-highlighted'], 'false')
    assert.equal(count(), 2)
    assert.ok(find('pre', '<img src=x>'))
    assert.ok(find('pre', '(Пусто)'))
    const search = all().find(node => node.attrs.type === 'search')
    assert.equal(search.parent.parent.parent, dialog.contentEl)
    const retention = all().find(node => node.attrs.type === 'number')
    assert.equal(retention.parent.parent.tag, 'fieldset')
    assert.notEqual(retention.parent.parent, search.parent.parent)
    const [outcome, issue, mode, direction] = all().filter(node => node.tag === 'select')
    assert.equal(find('button', 'Обновить').parent, search.parent.parent)
    assert.equal(outcome.parent.parent, issue.parent.parent)
    assert.equal(issue.parent.parent.parent.tag, 'details')
    assert.equal(issue.parent.parent.parent.open, false)
    assert.equal(issue.parent.parent, direction.parent.parent)
    outcome.value = 'problems'; outcome.onchange()
    assert.equal(count(), 1)
    assert.equal(find('b', '7').parent, find('span', 'Код ошибки: '))
    assert.ok(all().some(node => node.tag === 'strong' && node.text.includes('Непривязанный или повреждённый маркер ID (Код ошибки: 7)')))
    issue.value = 'duplicateId'; issue.onchange()
    assert.equal(count(), 0)
    assert.ok(find('summary', 'Дополнительные фильтры · 2'))
    assert.ok(find('span', 'Показано 0 из 0'))
    assert.ok(find('div', 'Подходящих операций нет.'))
    issue.value = ''; outcome.value = 'success'; outcome.onchange()
    assert.equal(count(), 1)
    outcome.value = ''; mode.value = 'two-way'; mode.onchange()
    assert.equal(count(), 1)
    direction.value = 'to-anki'; direction.onchange()
    assert.equal(count(), 0)
    direction.value = ''; mode.value = ''; search.value = '11'; search.oninput()
    assert.equal(count(), 1)
    assert.ok(all().some(node => node.tag === 'p' && node.text.includes('ID 11')))
    const viewer = dialog
    viewer.contentEl.scrollTop = 320
    find('button', 'Очистить журнал').onclick()
    assert.equal(focused, find('button', 'Отмена'))
    dialog.close()
    await tick()
    assert.equal(dialog, viewer)
    assert.equal(viewer.contentEl.scrollTop, 320)
    assert.equal(focused, find('button', 'Очистить журнал'))
    assert.equal(search.value, '11')
    retention.value = '1'
    const reducing = retention.onchange()
    await tick()
    assert.equal(focused, find('button', 'Отмена'))
    assert.ok(find('p', 'Сохранить последние 1 операций? Будет удалено старых записей: 1.'))
    find('button', 'Отмена').onclick()
    await reducing
    assert.equal(focused, retention)
    find('button', 'Очистить журнал').onclick()
    find('button', 'Отмена').onclick()
    await tick()
    assert.equal((await history.readSyncChanges(plugin)).length, 2)
    assert.equal(search.value, '11')
    const adapter = plugin.app.vault.adapter
    const remove = adapter.remove
    let release
    const pending = new Promise(resolve => { release = resolve })
    adapter.remove = async path => { await pending; return remove(path) }
    const clearing = find('button', 'Очистить журнал').onclick()
    find('button', 'Удалить журнал').onclick()
    await tick()
    assert.equal(find('button', 'Закрыть').disabled, true)
    dialog.close()
    assert.equal(dialog, viewer)
    release()
    await clearing
    assert.equal(find('button', 'Закрыть').disabled, false)
    assert.equal(focused, find('button', 'Обновить'))
    assert.equal((await history.readSyncChanges(plugin)).length, 0)
    // The title toggle, counters and column dialogs must filter the same records.
    plugin.saveAllData = async () => {}
    await history.recordSyncChanges(plugin, [
        change(101, { firstField: 'A'.repeat(200) }), change(102, { firstField:'tower',action:'error' }),
        change(103, { firstField:'bridge',issueKind:'collision',action:'skip' }),
        change(104, { firstField:'river',action:'skip',path:'Other.md' }),
        change(105, { firstField:'house',action:'unknown',path:'Other.md' }),
    ])
    await find('button','Обновить').onclick()
    await tick()
    find('button','Сбросить').onclick()
    const first = viewer.titleEl.descendants().find(node=>node.attrs.type==='checkbox')
    first.checked=true
    await first.onchange()
    assert.equal(plugin.settings.SYNC_HISTORY_SHOW_FIRST,true)
    assert.equal(count(),5)
    assert.equal(find('strong','A'.repeat(99)+'…').attrs.title,'A'.repeat(99)+'…')
    const status = ['Успешно','Ошибки','Конфликты','Пропущено','Без подтверждения']
    for(let mask=0;mask<32;mask++){
        find('button','Все').onclick()
        status.forEach((s,i)=>{if(mask & (1<<i))find('button',s).onclick()})
        assert.equal(count(),mask?status.filter((_,i)=>mask & (1<<i)).length:5)
    }
    find('button','Все').onclick()
    find('button','Операция и файл ⌄').onclick()
    const file = all().find(node => node.attrs['aria-label']==='История/Крепости.md')
    file.checked=true
    file.onchange()
    find('button','Применить').onclick()
    assert.equal(count(),3)
    find('button','Ошибки').onclick()
    find('button','Конфликты').onclick()
    assert.equal(count(),2)
    assert.equal(find('button','Все').nodes[0].text,'3')
    assert.equal(find('button','Пропущено').nodes[0].text,'0')
    const pick = all().find(node=>node.attrs['aria-label']==='Выбрать видимые строки')
    pick.checked=true
    pick.onchange()
    find('button','Ошибки').onclick()
    assert.equal(count(),1)
    const deleting = find('button','Удалить из журнала').onclick()
    find('button','Удалить записи').onclick()
    await deleting
    assert.deepEqual(Array.from(await history.readSyncChanges(plugin),row=>row.noteId),[105,104,102,101])
    find('button','Сбросить').onclick()
    assert.equal(count(),4)
    find('button','Время ↓').onclick()
    const oldest=all().find(node=>node.tag==='select')
    oldest.value='old'
    oldest.onchange()
    find('button','Применить').onclick()
    assert.equal(all().find(node=>node.attrs['aria-controls']).text,'История/Крепости.md')
    first.checked=false
    await first.onchange()
    assert.equal(find('strong','A'.repeat(99)+'…'),undefined)

    // A disk error before or after committing a selected deletion must not leave
    // stale checkboxes or a stale count for the next operation.
    const write = adapter.write
    for (const failAt of [1, 2]) {
        let writes = 0
        adapter.write = async (path, data) => {
            if (++writes === failAt) throw new Error('simulated disk error')
            return write(path, data)
        }
        const selected = all().find(node => node.attrs['aria-label'] === 'Выбрать строку 1')
        selected.checked = true
        selected.onchange()
        const pendingDelete = find('button', 'Удалить из журнала').onclick()
        find('button', 'Удалить записи').onclick()
        await pendingDelete
        adapter.write = write
        assert.equal(writes, failAt)
        assert.equal(count(), failAt === 1 ? 4 : 3)
        assert.equal(count(), (await history.readSyncChanges(plugin)).length)
        assert.ok(find('p', 'simulated disk error'))
        assert.equal(find('button', 'Закрыть').disabled, false)
        assert.ok(all().filter(node => node.attrs['aria-label']?.startsWith('Выбрать строку ')).every(node => !node.checked))
    }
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

test('reducing history rechecks the approved deletion count in the same queue as concurrent appends', async () => {
    const history = (await ready)['sync-change-history']
    const { plugin } = host()
    plugin.settings.SYNC_CHANGE_HISTORY = true
    plugin.saveAllData = async () => {}
    await history.recordSyncChanges(plugin, [change(10), change(11)])
    assert.equal(await history.setHistoryRetention(plugin, 1, 0), 1)
    await history.recordSyncChanges(plugin, [change(12)])
    assert.equal(await history.setHistoryRetention(plugin, 1, 1), 2)
    assert.equal((await history.readSyncChanges(plugin)).length, 3)
    assert.equal(await history.setHistoryRetention(plugin, 1, 2), 0)
    assert.deepEqual(Array.from(await history.readSyncChanges(plugin), row => row.noteId), [12])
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

test('all seven error types and separate conflicts survive reopening, and success, skipped checks and unnumbered legacy problems filter independently', async () => {
    const {plugin} = host(), lib = (await ready)['sync-change-history'];
    plugin.settings.SYNC_CHANGE_HISTORY = true;
    const kinds = ['ankiOnly','obsidianOnly','duplicateFirstField','duplicateId','format','ankiRead','marker','collision'];
    await lib.recordSyncChanges(plugin, [
        ...kinds.map((issueKind, i) => change(88, {issueKind, action: i === 5 ? 'error' : 'skip'})),
        change(89), change(90, {action:'unknown'}), change(91, {action:'skip'}), change(92, {action:'check'}),
    ]);
    const saved = await lib.readSyncChanges({...plugin});
    const select = (outcome, kind) => Array.from(saved).filter(row => lib.matchesHistoryResult(row,outcome,kind));
    assert.deepEqual(select('success','').map(row=>row.noteId),[89]);
    assert.equal(select('problems','').length,8);
    assert.deepEqual(select('check','').map(row=>row.noteId),[92]);
    assert.deepEqual(select('','unnumbered').map(row=>row.noteId),[91,90]);
    assert.deepEqual(select('conflicts','').map(row=>row.issueKind), ['collision']);
    for (const kind of kinds.filter(kind=>kind !== 'collision')) assert.deepEqual(select('problems',kind).map(row=>row.issueKind),[kind]);
});

test('0.16.5 history uses current labels and semantic filters without rewriting old receipts or free text', async () => {
    const { plugin, files } = host(), lib = (await ready)['sync-change-history']
    const previous = [
        ['collision', 'География · 8. Коллизия двусторонней синхронизации', 'География · Конфликт правок'],
        ['obsidianOnly', '2. Note exists only in Obsidian', '2. Note only in Obsidian'],
        ['duplicateId', '4. Duplicate ID in custom analysis', '4. Duplicate ID in custom analysis'],
        ['marker', 'Deck · 8. Unmatched or damaged ID marker', 'Deck · 7. Unmatched or damaged ID marker'],
        ['ankiOnly', '2. Note only in Anki', '1. Note only in Anki'],
        ['collision', '1. Conflicting edits · Applied the later edit', 'Conflicting edits · Applied the later edit'],
        [undefined, '8. Two-way sync collision', '8. Two-way sync collision'],
    ]
    const rows = previous.map(([issueKind, detail], i) => change(i + 1, {
        issueKind, detail, action: issueKind ? 'skip' : 'unknown', at: '2026-03-01T10:00:00Z',
    }))
    const path = '.my-config/plugins/plugin/sync-change-history.json.1'
    const receipt = JSON.stringify({version: 1, revision: 1, rows})
    files.set(path, receipt)
    const result = await lib.readSyncChanges(plugin)
    for (const [index, [kind,, detail]] of previous.entries()) {
        const row = result.find(row => row.noteId === index + 1 && lib.matchesHistoryResult(row, kind === 'collision' ? 'conflicts' : 'problems', kind ?? 'unnumbered'))
        assert.equal(row.noteId, index + 1)
        assert.equal(row.detail, detail)
    }
    assert.equal(files.get(path), receipt)
})

// Journal labels are summaries. Never infer them from an edited field, an old
// title or the filename of a media transfer.
test('first-field excerpts stay within 100 Unicode code points and leave the undo payload intact', async () => {
    const api = (await ready)['sync-change-history']
    const {plugin} = host()
    plugin.settings.SYNC_CHANGE_HISTORY = true
    const lengths = [0, 1, 25, 99, 100, 101, 200, 500, 2048, 10000]
    const inputs = lengths.flatMap(n => ['A', 'я', '海', '😀'].map(c => c.repeat(n)))
    for (const before of inputs) {
        const label = api.historyFirstField(before)
        const chars = Array.from(before)
        assert.equal(label, !before ? undefined : chars.length > 100 ? chars.slice(0, 99).join('') + '…' : before)
    }
    assert.equal(api.historyFirstField('ж'.repeat(98) + '👩‍💻'.repeat(60)), 'ж'.repeat(98) + '…')
    assert.equal(api.historyFirstField('a'.repeat(98) + 'e\u0301'.repeat(70)), 'a'.repeat(98) + '…')
    assert.equal(api.historyFirstField('<!--' + 'a'.repeat(8184) + '-->😀😀'), undefined)
    assert.equal(api.historyFirstField('Word<!--' + 'secret'.repeat(2000) + '-->'), 'Word…')
    assert.equal(api.historyFirstField('<b>Зимний</b>\n   [[замок|дворец]] &amp; **сад** [sound:W.mp3]'), 'Зимний дворец & сад')
    assert.equal(api.historyFirstField('  ![[Media/test.mp3]]  '), undefined)
    const controls = Array.from({length:32},(_,i)=>String.fromCharCode(i)).join('') + '\x7f'
    assert.equal(api.historyFirstField('one'+controls+'two\u00a0three'), 'one two three')
    assert.equal(api.historyFirstField('one\u0081two'), 'one\u0081two')
    assert.equal(api.historyFirstField('{{c1::Haus::дом}} [Quelle](source.md)'), 'Haus Quelle')
    const after = 'Б'.repeat(200)
    await api.recordSyncChanges(plugin, [
        change(4, { firstField: after, fields: [{name:'Front',before:'old',after}], undo: {kind:'fields',model:'Basic'} }),
        change(5, { title:'Front.jpg', action:'media' }), change(6, { title:'legacy title' }),
    ])
    const [legacy, media, row] = await api.readSyncChanges({...plugin})
    assert.equal(legacy.firstField, undefined)
    assert.equal(media.firstField, undefined)
    assert.equal(row.firstField, 'Б'.repeat(99) + '…')
    assert.equal(row.fields[0].after, after)
    assert.equal(row.undo.kind, 'fields')
    plugin.settings.SYNC_HISTORY_SAVE_FIRST = false
    await api.recordSyncChanges(plugin, [change(7, { firstField:'Private' })])
    const rows = await api.readSyncChanges(plugin)
    assert.equal(rows[0].firstField, undefined)
    assert.equal(rows.at(-1).firstField, row.firstField)
})

test('selected history deletion survives a concurrent append, both slots, duplicate labels, stale selection and legacy records', async () => {
    const api = (await ready)['sync-change-history']
    const {plugin,files} = host()
    plugin.settings.SYNC_CHANGE_HISTORY = true
    await api.recordSyncChanges(plugin, [1,2,3].map(id=>change(id,{firstField:'same'})))
    const rows = await api.readSyncChanges(plugin)
    const append = api.recordSyncChanges(plugin,[change(4)])
    const deleting = api.deleteSyncChanges(plugin,[rows[0],rows[2]])
    await append
    assert.equal(await deleting,2)
    assert.deepEqual(Array.from(await api.readSyncChanges({...plugin}), r=>r.noteId),[4,2])
    for(const slot of files.values())assert.deepEqual(JSON.parse(slot).rows.map(r=>r.noteId),[2,4])
    await assert.rejects(api.deleteSyncChanges(plugin,[rows[0]]),/History changed/)
    await api.clearSyncChanges(plugin)
    files.set('.my-config/plugins/plugin/sync-change-history.json.1', JSON.stringify({
        version:1,revision:1,rows:[change(9,{at:'2026-03-01T10:00:00Z'})]
    }))
    const old = await api.readSyncChanges(plugin)
    await api.recordSyncChanges(plugin,[change(10)])
    await assert.rejects(api.deleteSyncChanges(plugin,old),/History changed/)
    const current = await api.readSyncChanges(plugin)
    assert.equal(await api.deleteSyncChanges(plugin,[current[1]]),1)
    assert.deepEqual(Array.from(await api.readSyncChanges(plugin),r=>r.noteId),[10])
})

test('two-way first field follows the model field order and the actual observed write', async () => {
    const modules = await load(['bidirectional-change-history', 'sync-change-history'], {})
    const {plugin} = host()
    plugin.settings.SYNC_CHANGE_HISTORY = true
    plugin.fields_dict = {Basic:['Front','Back']}
    const log = new modules['bidirectional-change-history'].BidirectionalChanges(plugin, 'User')
    const note = value => ({modelName:'Basic',fields:{Back:{value:'Never this'},Front:{value}},tags:[]})
    await log.remoteWrite([{id:1,path:'Cards.md',title:'Draft',before:note('Before'),request:{
        action:'updateNoteFields',params:{note:{id:1,fields:{Front:'<i>Confirmed</i>'}}}
    }}],async()=>{},async()=>new Map([[1,note('<i>Confirmed</i>')]]),()=>false)
    log.add({path:'Cards.md',title:'Haus.mp3',audioPath:'Audio/Haus.mp3',firstField:'Haus',direction:'to-obsidian',action:'media'})
    await log.flush()
    const [sound,edit] = await modules['sync-change-history'].readSyncChanges(plugin)
    assert.equal(edit.firstField,'Confirmed')
    assert.equal(sound.firstField,'Haus')
    assert.equal(sound.title,'Haus.mp3')
    assert.equal(sound.audioPath,'Audio/Haus.mp3')
})

