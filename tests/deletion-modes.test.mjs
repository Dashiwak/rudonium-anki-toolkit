// SPDX-License-Identifier: GPL-3.0-only
import { test } from 'node:test'
import assert from 'node:assert/strict'
import overlay from '../Build/overlay-source.cjs'
import pageFile from './benchmark/page-file.cjs'
import { loadSync } from './benchmark/load-sync.mjs'
import { TFile, MarkdownView, TFolder, useHost } from './benchmark/host.mjs'

const modes = ['keep', 'remove', 'mark', 'strike', 'hidden']
const id = 1750000000001, sibling = id + 1
const prefix = '## Cards\r\n'
const original = '- Old :: Answer\r\n<!--ID: ' + id + ' -->\r\n'
const surrounding = '- Neighbor :: Still here\r\n<!--ID: ' + sibling + ' -->\r\n\r\nUnpublished draft :: pending\r\n'
const initial = prefix + original + surrounding
const command = 'Retire.[x]?'
const commanded = initial.replace('<!--ID: ' + id, command + '\r\n<!--ID: ' + id)
function note(noteId, front, back) {
    return { noteId, modelName: 'Basic', deckName: 'Knowledge', cards: [noteId + 100],
        tags: [], fields: { Front: { order: 0, value: front }, Back: { order: 1, value: back } } }
}
function fixture(runtime, mode) {
    const notes = new Map([[id, note(id, 'Old', 'Answer')], [sibling, note(sibling, 'Neighbor', 'Still here')]])
    const calls = [], checkpoints = new Map(), backups = []
    const file = { path: 'Cards/Dictionary.md', text: initial,
        stat: { ctime: 1, mtime: 1, size: Buffer.byteLength(initial) } }
    let changed
    const edit = text => {
        file.text = text
        file.stat.mtime++
        file.stat.size = Buffer.byteLength(text)
        changed?.(file)
    }
    const host = { runtime, metrics: { parses: 0 }, mixed: true, expressions: {}, notices: [],
        profile: 'QA', failGlobal: false, notes, calls, backups,
        backup: async () => { backups.push(file.text); return 'backup.zip' },
        request: async (action, params) => {
            calls.push({ action, params })
            switch (action) {
            case 'getActiveProfile': return host.profile
            case 'guiSelectedNotes': return []
            case 'findNotes':
                if (host.failGlobal) throw Error('Simulated network failure')
                assert.match(params.query, /^nid:[\d,]+$/)
                return params.query.slice(4).split(',').map(Number).filter(key => notes.has(key))
            case 'notesInfo': return structuredClone(params.notes.map(key => notes.get(key) ?? {}))
            case 'areSuspended': return params.cards.map(key => [...notes.values()].some(n => n.cards.includes(key)) ? false : null)
            case 'deleteNotes':
                for (const key of params.notes) assert.ok(notes.delete(key), 'must not delete an already absent note')
                return null
            default: throw Error('Unexpected Anki action ' + action)
            }
        } }
    const app = { vault: { configDir: '.obsidian', getName: () => 'QA', getMarkdownFiles: () => [file],
        getAbstractFileByPath: key => key === file.path ? file : null, read: async f => f.text,
        process: async (f, change) => { assert.equal(f, file); edit(change(f.text)) },
        on(name, callback) { if (name === 'modify') changed = callback },
        adapter: { exists: async path => checkpoints.has(path), read: async path => checkpoints.get(path),
            write: async (path, value) => { checkpoints.set(path, value) } } }, metadataCache: { getCache: () => null },
        workspace: { getActiveFile: () => file, getLeavesOfType: () => [], on() {}, onLayoutReady(cb) { cb() } } }
    const plugin = { app, manifest: { id: 'rudonium' }, addCommand() {}, registerEvent() {}, registerView() {}, register() {},
        settings: { AFTER_DELETE_MODE: mode, EXPECTED_ANKI_PROFILE: 'QA', REQUIRE_ANKI_PROFILE: true,
            BIDIRECTIONAL_SYNC: true, SKIP_SYNC_ERRORS: true, CUSTOM_REGEXPS: {}, Syntax: { 'Delete Note Line': command },
            Defaults: { Deck: 'Knowledge' } }, fields_dict: { Basic: ['Front','Back'] } }
    const preview = async () => {
        useHost(host)
        host.dialog = null
        await runtime.previewBidirectionalSync(plugin, { currentOnly: true })
        assert.ok(host.dialog, host.notices.join('\n'))
        return host.dialog
    }
    const apply = async () => {
        const dialog = await preview()
        assert.ok(dialog.preview.canApply, JSON.stringify(dialog.preview))
        return dialog.apply(new Map())
    }
    return { host, file, plugin, preview, apply, edit }
}

test('manual no-change notices use the same compact outcome for every vault size', async t => {
    const runtime = await loadSync(overlay.directory)
    t.after(runtime.dispose)
    for (const count of [0,1,2,5,11,19,21]) {
        const h = fixture(runtime, 'keep')
        useHost(h.host)
        h.plugin.settings.INTERFACE_LANGUAGE = 'ru'
        h.host.notes.clear()
        const lines = []
        for (let i = 0; i < count; i++) {
            lines.push(`- Q${i} :: A\n<!--ID: ${id+i} -->\n`)
            h.host.notes.set(id+i, note(id+i, 'Q'+i, 'A'))
        }
        h.edit(prefix + lines.join(''))
        assert.equal(await runtime.scanVaultFast(h.plugin), 'completed')
        assert.equal(await runtime.scanVaultFast(h.plugin), 'completed')
        const message = h.host.notices.at(-1)
        assert.equal(message, 'Изменений нет.')
    }
})

test('a two-way vault sync skips the active prose file and updates linked notes in both directions', async t => {
    const runtime = await loadSync(overlay.directory)
    t.after(runtime.dispose)
    const h = fixture(runtime, 'keep')
    useHost(h.host)
    const plain = { path: 'Untitled.md', text: 'Draft', stat: { mtime: 1, ctime: 1, size: 5 } }
    const files = [plain, h.file]
    h.plugin.app.workspace.getActiveFile = () => plain
    h.plugin.app.vault.getMarkdownFiles = () => files
    h.plugin.app.vault.getAbstractFileByPath = path => files.find(file => file.path === path) ?? null
    assert.equal(await runtime.scanVaultFast(h.plugin), 'completed')

    let buffer = 'Edited draft'
    const view = Object.assign(new MarkdownView(), {
        file: plain, data: plain.text, getMode: () => 'source', getViewData: () => buffer,
        async save() {
            this.data = plain.text = buffer
            plain.stat.mtime++
            plain.stat.size = buffer.length
        },
    })
    h.plugin.app.workspace.getLeavesOfType = () => [{ view }]
    h.edit(initial.replace('Old :: Answer', 'Old :: Local edit'))
    h.host.notes.get(sibling).fields.Back.value = 'Anki edit'
    const request = h.host.request
    h.host.request = async (action, params) => {
        if (action !== 'updateNoteFields') return request(action, params)
        assert.deepEqual(params.note, { id, fields: { Back: 'Local edit' } })
        h.host.notes.get(id).fields.Back.value = params.note.fields.Back
        return null
    }
    assert.equal(await runtime.scanVaultFast(h.plugin, false, true), 'completed')
    assert.equal(h.host.notices.at(-1), 'No changes.')
    assert.equal(plain.text, buffer)
    assert.equal(h.host.notes.get(id).fields.Back.value, 'Answer')
    assert.ok(h.file.text.includes('Neighbor :: Still here'))
    buffer = 'Final draft'
    assert.equal(await runtime.scanVaultFast(h.plugin), 'completed')
    assert.equal(h.host.notes.get(id).fields.Back.value, 'Local edit')
    assert.ok(h.file.text.includes('Neighbor :: Anki edit'))
    assert.equal(plain.text, buffer)
    assert.equal(await runtime.scanVaultFast(h.plugin), 'completed')
    assert.equal(h.host.notices.at(-1), 'No changes.')

    buffer += '\n<!--ID: ' + (sibling + 1) + ' -->\n'
    await view.save()
    await runtime.previewBidirectionalSync(h.plugin, { currentOnly: true })
    const unmatched = h.host.dialog.preview.rows.find(row => row.path === plain.path && row.id === sibling + 1)
    assert.equal(unmatched.issueKind, 'marker')
    assert.match(unmatched.issues.join(' '), /Could not match Anki ID .* to editable card fields/)
})

test('preview off syncs an independent card and keeps deletion or conflict for manual review', async t => {
    const runtime = await loadSync(overlay.directory)
    t.after(runtime.dispose)
    for (const kind of ['conflict','marked','missing']) {
        const h = fixture(runtime, 'remove')
        await h.apply()
        h.plugin.settings.SKIP_SYNC_ISSUES = { collision: true }
        if (kind === 'marked') h.edit(commanded)
        else if (kind === 'missing') h.host.notes.delete(id)
        else {
            h.edit(initial.replace('Old :: Answer','Old :: Changed locally'))
            h.host.notes.get(id).fields.Back.value = 'Edited in Anki'
        }
        h.host.notes.get(sibling).fields.Back.value = 'New independent answer'
        h.host.dialog = undefined
        assert.equal(await runtime.scanVaultFast(h.plugin,false,true),'completed',kind)
        assert.equal(h.host.dialog, undefined, kind)
        assert.match(h.file.text,/Neighbor :: New independent answer/,kind)
        assert.equal(h.host.calls.some(call=>call.action==='deleteNotes'),false)
        assert.match(h.host.notices.at(-1), /Updated 1 note in (?:Anki|Obsidian)\./, kind)
        assert.doesNotMatch(h.host.notices.join(' '), /awaiting review|Preview now/i)
        h.host.notices.length = 0
        assert.equal(await runtime.scanVaultFast(h.plugin, false, true), 'completed', kind)
        assert.equal(h.host.dialog, undefined, kind)
        assert.match(h.host.notices.at(-1), kind === 'conflict' ? /^No changes\.\nSkipped 1 field\./ :
            /Deferred 1 note for review\.\n/, kind)
        h.host.notices.length = 0
        assert.equal(await runtime.scanVaultFast(h.plugin, 'scheduled'), 'completed', kind)
        assert.deepEqual(h.host.notices, [], 'a timer must not repeat a prompt for an unresolved item')
        assert.equal(h.host.dialog, undefined, kind)
        const review = await h.preview()
        assert.ok(review,kind)
        assert.equal(review.preview.scopeLabel,h.file.path)
        assert.equal(typeof review.preview.mountPreference,'function')
        const decisions = review.preview.rows.filter(row=>row.id===id).flatMap(row=>row.changes)
        if (kind === 'conflict') {
            assert.match(h.file.text,/Old :: Changed locally/)
            assert.equal(h.host.notes.get(id).fields.Back.value,'Edited in Anki')
            assert.equal(decisions[0].decision,'conflict')
        } else {
            assert.ok(h.file.text.includes('Old :: Answer'),kind)
            assert.equal(decisions[0].key,id + (kind==='marked' ? ':delete' : ':deletion'))
        }
    }
})

test('a vault with only an unresolved field gives a quiet completion on every manual run', async t => {
    const runtime = await loadSync(overlay.directory)
    t.after(runtime.dispose)
    const h = fixture(runtime, 'keep')
    useHost(h.host)
    h.edit(prefix + original)
    h.host.notes.get(id).fields.Front.value = 'Edited in Anki'
    for (let attempt = 0; attempt < 2; attempt++) {
        h.host.notices.length = 0
        assert.equal(await runtime.scanVaultFast(h.plugin), 'completed')
        assert.match(h.host.notices.at(-1) ?? '', /^No changes\.\nSkipped 1 field\./)
        assert.equal(h.host.dialog, undefined)
        assert.equal(h.file.text, prefix + original)
        assert.equal(h.host.notes.get(id).fields.Front.value, 'Edited in Anki')
    }
})

test('a completed two-way run reports separate note and field skips and opens audit for the captured scope', async t => {
    const runtime = await loadSync(overlay.directory)
    t.after(runtime.dispose)
    const h = fixture(runtime, 'keep')
    h.plugin.settings.INTERFACE_LANGUAGE = 'ru'
    useHost(h.host)
    h.plugin.settings.SKIP_SYNC_ISSUES = { marker: true, collision: true }
    h.plugin.settings.Defaults.Deck = 'Different default'
    h.edit(initial + '\r\n## Incomplete source\r\n<!--ID: ' + (sibling + 1) + ' -->\r\n')
    h.host.notes.get(id).fields.Front.value = 'Edited in Anki'
    const audits = []
    h.plugin.openCompletedSyncAudit = context => audits.push(context)
    const before = h.file.text
    const buttons = []
    const makeFragment = () => {
        const fragment = { message: '' }
        const element = () => ({
            classList: { add() {} },
            createEl(tag, attrs = {}) {
                const child = {...element(), text: attrs.text}
                if (tag === 'button') buttons.push(child)
                if (tag === 'strong') fragment.title = attrs.text
                return child
            },
            createDiv(attrs = {}) { if (attrs.text) fragment.message = attrs.text; return element() },
            createSpan(attrs = {}) { return this.createEl('span', attrs) },
        })
        return Object.assign(fragment, element())
    }
    for (const [key, value] of Object.entries({ document: {}, createFragment: makeFragment })) {
        const previous = Object.getOwnPropertyDescriptor(globalThis, key)
        Object.defineProperty(globalThis, key, { value, configurable: true })
        t.after(() => previous ? Object.defineProperty(globalThis, key, previous) : delete globalThis[key])
    }
    assert.equal(await runtime.scanVaultFast(h.plugin), 'completed')
    const { title, message } = h.host.notices.at(-1)
    assert.equal(title, 'Изменений нет')
    assert.match(message, /^Пропущена 1 запись из-за ошибок\./)
    assert.match(message, /Пропущено 1 поле/)
    assert.deepEqual(buttons.map(b => b.text), ['Провести аудит', 'Закрыть'])
    assert.equal(audits.length, 0)
    buttons[0].onclick({ stopPropagation() {} })
    assert.deepEqual(new Set(audits[0].decks), new Set([undefined]))
    assert.equal(typeof audits[0].scopeSignature, 'string')
    assert.ok(audits[0].profile)
    assert.equal(h.file.text, before)
    assert.equal(h.host.notes.get(id).fields.Front.value, 'Edited in Anki')
})

test('first bidirectional run keeps ambiguous fields quiet; both manual and enabled previews remain available', async t => {
    const runtime = await loadSync(overlay.directory)
    t.after(runtime.dispose)
    const h = fixture(runtime, 'remove')
    useHost(h.host)
    h.host.notes.get(id).fields.Back.value = 'Different answer in Anki'
    assert.equal(await runtime.scanVaultFast(h.plugin), 'completed')
    assert.equal(h.host.dialog, undefined)
    assert.equal(h.file.text, initial)
    assert.equal(h.host.notes.get(id).fields.Back.value, 'Different answer in Anki')
    assert.match(h.host.notices.at(-1), /^No changes\.\nSkipped 1 field\.$/)
    h.plugin.settings.INTERFACE_LANGUAGE = 'ru'
    assert.equal(await runtime.scanVaultFast(h.plugin, true), 'completed')
    assert.match(h.host.notices.at(-1), /^Изменений нет\.\nПропущено 1 поле\.$/u)
    assert.equal(h.host.dialog, undefined)
    for (const explicit of [true, false]) {
        h.plugin.settings.BIDIRECTIONAL_PREVIEW = !explicit
        h.host.dialog = undefined
        if (explicit) await runtime.previewBidirectionalSync(h.plugin, {currentOnly:true})
        else assert.equal(await runtime.scanVaultFast(h.plugin, false, true), 'stopped')
        assert.ok(h.host.dialog.preview.rows.some(row => row.id === id && row.changes.some(change => change.decision === 'conflict')))
    }
})

test('manual sync rereads a same-size external edit in the active note before reusing its cached mapping', async t => {
    const runtime = await loadSync(overlay.directory)
    t.after(runtime.dispose)
    for (const currentOnly of [false, true]) {
        const h = fixture(runtime, 'keep')
        await h.apply()
        const request = h.host.request
        h.host.request = async (action, params) => {
            if (action === 'updateNoteFields') {
                assert.equal(params.note.id, id)
                assert.deepEqual(params.note.fields, { Front: 'New' })
                h.host.notes.get(id).fields.Front.value = params.note.fields.Front
                return null
            }
            return request(action, params)
        }
        const stamp = { ...h.file.stat }
        // A sync provider can preserve both timestamps until Obsidian receives its modify event.
        h.file.text = initial.replace('Old :: Answer', 'New :: Answer')
        assert.equal(Buffer.byteLength(h.file.text), stamp.size)
        assert.equal(await runtime.scanVaultFast(h.plugin, false, currentOnly), 'completed')
        assert.equal(h.host.notes.get(id).fields.Front.value, 'New')
        assert.deepEqual(h.host.notes.get(id).cards, [id + 100])
        assert.deepEqual(h.file.stat, stamp)
        assert.equal(h.host.notes.get(sibling).fields.Front.value, 'Neighbor')
        const parses = h.host.metrics.parses
        assert.equal(await runtime.scanVaultFast(h.plugin, false, currentOnly), 'completed')
        assert.equal(h.host.metrics.parses, parses, 'saved, unchanged text keeps its parsed field mapping')
    }
})

test('settings preview initializes the field schema on a cold start and retries after Anki opens', async t => {
    const runtime = await loadSync(overlay.directory)
    t.after(runtime.dispose)
    const h = fixture(runtime, 'keep')
    useHost(h.host)
    h.plugin.fields_dict = {}
    let attempts = 0
    runtime.registerFastScan(h.plugin, undefined, async () => {
        if (++attempts === 1) throw new Error('Anki is offline')
        h.plugin.fields_dict = { Basic: ['Front', 'Back'] }
        h.plugin.note_types = ['Basic']
    })
    await runtime.previewBidirectionalSync(h.plugin)
    assert.equal(h.host.dialog, undefined)
    assert.match(h.host.notices.at(-1), /Could not load note types/)
    const dialog = await h.preview()
    assert.equal(attempts, 2)
    assert.equal(dialog.preview.scanned, 2)
    assert.equal(dialog.preview.rows.length, 0)
})

test('the first manual two-way sync saves a pending editor before comparing the linked fields', async t => {
    const runtime = await loadSync(overlay.directory)
    t.after(runtime.dispose)
    for (const persisted of [false, true]) {
        const h = fixture(runtime, 'keep')
        useHost(h.host)
        h.file.stat.mtime = 1795150951000
        h.host.notes.get(id).mod = 1795150950
        if (persisted) await h.apply()
        const changed = initial.replace('Old :: Answer', 'Kazem :: Answer')
        const view = Object.assign(new MarkdownView(), {
            file: h.file, data: initial, getMode: () => 'source', getViewData: () => changed,
            async save() {
                await Promise.resolve()
                h.edit(changed)
                this.data = changed
            },
        })
        h.plugin.app.workspace.getLeavesOfType = () => [{ view }]
        const request = h.host.request
        let writes = 0
        h.host.request = async (action, params) => {
            if (action !== 'updateNoteFields') return request(action, params)
            assert.equal(h.file.text, changed)
            assert.deepEqual(params.note, { id, fields: { Front: 'Kazem' } })
            h.host.notes.get(id).fields.Front.value = 'Kazem'
            writes++
            return null
        }
        // A new plugin instance has no in-memory scan cache.
        const restarted = { ...h.plugin }
        assert.equal(await runtime.scanVaultFast(restarted), 'completed')
        assert.equal(h.host.notes.get(id).fields.Front.value, 'Kazem')
        assert.equal(await runtime.scanVaultFast(restarted), 'completed')
        assert.equal(writes, 1)
    }
})

test('a split-view conflict or unfinished save prevents a stale first sync', async t => {
    const runtime = await loadSync(overlay.directory)
    t.after(runtime.dispose)
    for (const scenario of ['split', 'unfinished', 'already-saving']) {
        const split = scenario === 'split'
        const h = fixture(runtime, 'keep')
        useHost(h.host)
        const views = (split ? ['First', 'Second'] : ['First']).map(front => Object.assign(new MarkdownView(), {
            file: h.file, data: scenario === 'already-saving' ? initial.replace('Old', front) : initial,
            getMode: () => 'source', getViewData: () => initial.replace('Old', front),
            async save() { this.data = this.getViewData() },
        }))
        h.plugin.app.workspace.getLeavesOfType = () => views.map(view => ({ view }))
        assert.equal(await runtime.scanVaultFast(h.plugin), 'failed')
        assert.match(h.host.notices.at(-1), split ? /conflicting unsaved edits/ : /differs from the editor/)
        assert.equal(h.host.notes.get(id).fields.Front.value, 'Old')
        assert.equal(h.file.text, initial)
    }
})

test('an unsavable split Markdown file cannot prevent a verified edit to a different Anki note', async t => {
    const runtime = await loadSync(overlay.directory)
    t.after(runtime.dispose)
    const h = fixture(runtime, 'keep')
    useHost(h.host)
    const draft = { path: 'Без названия 1 comp.md', text: 'Текст.\r\n', stat: { mtime: 1, ctime: 1, size: 12 } }
    const files = [draft, h.file]
    h.plugin.app.vault.getMarkdownFiles = () => files
    h.plugin.app.vault.getAbstractFileByPath = path => files.find(file => file.path === path) ?? null
    h.plugin.app.workspace.getActiveFile = () => draft
    assert.equal(await runtime.scanVaultFast(h.plugin), 'completed')
    const edits = ['Несохранённый текст', 'Другой черновик']
    h.plugin.app.workspace.getLeavesOfType = () => edits.map(text => ({view: Object.assign(new MarkdownView(), {
        file: draft, data: draft.text, getMode: () => 'source', getViewData: () => text,
        save() { assert.fail('conflicting split must remain untouched') },
    })}))
    h.edit(initial.replace('Old :: Answer', 'Old :: Исправлено'))
    const request = h.host.request
    const writes = []
    h.host.request = async (action, params) => {
        if (action !== 'updateNoteFields') return request(action, params)
        writes.push(params.note)
        h.host.notes.get(id).fields.Back.value = params.note.fields.Back
        return null
    }
    await runtime.scanVaultFast(h.plugin)
    assert.deepEqual(writes, [{ id, fields: {Back: 'Исправлено'} }])
    assert.equal(draft.text, 'Текст.\r\n')
    assert.match(h.host.notices.at(-1), /Без названия 1 comp.md/)
    assert.equal(h.host.dialog, undefined)
})

test('a manual check catches duplicated IDs introduced without a vault modification event', async t => {
    const runtime = await loadSync(overlay.directory)
    t.after(runtime.dispose)
    const h = fixture(runtime, 'keep')
    await h.apply()
    h.file.text = initial.replace(String(id), String(sibling))
    h.host.notes.get(sibling).fields.Back.value = 'New Anki value'
    assert.equal(await runtime.scanVaultFast(h.plugin), 'completed')
    assert.match(h.host.notices.at(-1), /Skipped 1 note/)
    const dialog = await h.preview()
    assert.ok(dialog.preview.rows.some(row => row.issues?.some(issue => issue.includes('Duplicate Anki ID'))))
    assert.equal(h.file.text, initial.replace(String(id), String(sibling)))
    assert.deepEqual(h.host.notes.get(sibling).cards, [sibling + 100])
    assert.equal(h.host.notes.get(id).fields.Back.value, 'Answer')
})

test('retrying a one-way export report after enabling bidirectional sync cannot import an Anki field', async t => {
    const runtime = await loadSync(overlay.directory)
    t.after(runtime.dispose)
    for (const savedProfile of ['QA', 'Another collection']) {
        const h = fixture(runtime, 'keep')
        h.plugin.settings.REQUIRE_ANKI_PROFILE = false
        await h.apply()
        h.host.notes.get(id).fields.Back.value = 'Edited only in the currently open Anki profile'
        h.host.calls.length = 0
        // Same arguments as the Retry Files action wired by showLastExport/reportRetry.
        const outcome = await runtime.scanVaultFast(h.plugin, false, false, new Set([h.file.path]),
            new Map(), undefined, undefined, savedProfile)
        assert.equal(h.file.text, initial, 'a one-way report must never write Anki text into Markdown')
        assert.equal(outcome, 'stopped')
        assert.match(h.host.notices.at(-1), /one-way/i)
        assert.deepEqual(h.host.calls, [], 'neither collection may be accessed by a stale report')
    }
})

test('a manual sync reports slow work and counts only linked notes', async t => {
    const runtime = await loadSync(overlay.directory)
    t.after(runtime.dispose)
    const h = fixture(runtime, 'keep')
    await h.apply()
    h.host.dialog = undefined
    const request = h.host.request
    let release
    const waiting = new Promise(resolve => { release = resolve })
    h.host.request = async (action, params) => {
        if (action === 'notesInfo') await waiting
        return request(action, params)
    }
    const run = runtime.scanVaultFast(h.plugin)
    try {
        await new Promise(resolve => setTimeout(resolve, 650))
        assert.match(h.host.notices.at(-1), /Checking linked notes/)
    } finally { release() }
    assert.equal(await run, 'completed')
    assert.match(h.host.notices.at(-1), /^No changes\.$/)
    h.edit('- New :: Draft\n')
    assert.equal(await runtime.scanVaultFast(h.plugin), 'completed')
    assert.equal(h.host.notices.at(-1), 'No changes.')
    assert.equal(h.host.dialog, undefined)
})

test('automatic run reports a real read failure and can retry without opening the preview', async t => {
    const runtime = await loadSync(overlay.directory)
    t.after(runtime.dispose)
    const h = fixture(runtime, 'keep')
    useHost(h.host)
    const request = h.host.request
    h.host.request = (action, params) => {
        if (action === 'notesInfo') throw Error('Anki connection lost')
        return request(action, params)
    }
    assert.equal(await runtime.scanVaultFast(h.plugin), 'failed')
    assert.equal(h.host.dialog, undefined)
    assert.match(h.host.notices.at(-1), /Anki connection lost/)
    assert.equal(h.file.text, initial)
    h.host.request = request
    assert.equal(await runtime.scanVaultFast(h.plugin), 'completed')
    assert.equal(h.host.dialog, undefined)
})

test('Browse allows saved incoming values and protects outbound edits until the selected note is released', async t => {
    const runtime = await loadSync(overlay.directory)
    t.after(runtime.dispose)
    const h = fixture(runtime, 'keep')
    await h.apply()
    h.host.notes.get(id).fields.Back.value = 'Saved in Browse'
    h.host.notes.get(sibling).fields.Back.value = 'Other card is safe'
    let selection = [id]
    const request = h.host.request
    h.host.request = (action, params) => {
        if (action === 'guiSelectedNotes') return selection
        if (action === 'updateNoteFields') { h.host.notes.get(id).fields.Back.value = params.note.fields.Back; return null }
        return request(action, params)
    }
    h.host.notices.length = 0
    assert.equal(await runtime.scanVaultFast(h.plugin, 'scheduled'), 'completed')
    assert.deepEqual(h.host.notices, [])
    assert.match(h.file.text, /Old :: Saved in Browse/)
    assert.match(h.file.text, /Neighbor :: Other card is safe/)
    const source = h.file.text.replace('Saved in Browse', 'New Markdown')
    h.edit(source)
    assert.equal(await runtime.scanVaultFast(h.plugin), 'completed')
    assert.match(h.host.notices.at(-1), /Select another note or close Browse/)
    assert.equal(h.host.notes.get(id).fields.Back.value, 'Saved in Browse')
    assert.match(await h.apply(), /Select another note or close Browse/)
    selection = []
    assert.equal(await runtime.scanVaultFast(h.plugin), 'completed')
    assert.equal(h.host.notes.get(id).fields.Back.value, 'New Markdown')
    assert.equal(h.file.text, source)
})

test('malformed browser selection holds an outbound update until Anki confirms its selection', async t => {
    const runtime = await loadSync(overlay.directory)
    t.after(runtime.dispose)
    const h = fixture(runtime, 'keep')
    await h.apply()
    h.host.dialog = undefined
    h.edit(initial.replace('Old :: Answer', 'Old :: Saved in Obsidian'))
    const request = h.host.request
    let selected = [String(id)]
    h.host.request = (action, params) => {
        if (action === 'guiSelectedNotes') return selected
        if (action === 'updateNoteFields') { h.host.notes.get(id).fields.Back.value = params.note.fields.Back; return null }
        return request(action, params)
    }
    assert.equal(await runtime.scanVaultFast(h.plugin), 'failed')
    assert.match(h.host.notices.at(-1), /invalid browser selection/)
    assert.equal(h.host.dialog, undefined)
    assert.equal(h.host.notes.get(id).fields.Back.value, 'Answer')
    selected = []
    assert.equal(await runtime.scanVaultFast(h.plugin), 'completed')
    assert.equal(h.host.notes.get(id).fields.Back.value, 'Saved in Obsidian')
})

function assertSource(runtime, file, mode) {
    assert.ok(file.text.startsWith(prefix) && file.text.endsWith(surrounding), 'surrounding bytes and draft must survive')
    assert.ok(!file.text.includes(command))
    if (mode === 'keep' || mode === 'remove') {
        assert.equal(file.text, mode === 'keep' ? initial : prefix + surrounding)
        return
    }
    const ranges = runtime.archivedCardRanges(file.text)
    assert.equal(ranges.length, 1)
    assert.equal(ranges[0].id, id)
    assert.equal(ranges[0].style, mode)
    const live = runtime.activeCardMarkdown(file.text)
    assert.ok(!live.includes('Old :: Answer') && !live.includes(String(id)))
    assert.ok(live.endsWith(surrounding))
    if (mode === 'hidden') {
        // HTML comments cannot nest. A raw ID comment inside this representation would terminate it prematurely.
        const visible = file.text.slice(prefix.length, -surrounding.length).replace(/<!--[\s\S]*?-->/g, '').trim()
        assert.equal(visible, '')
    } else if (mode === 'strike') {
        const projection = file.text.slice(prefix.length, -surrounding.length).replace(/<!--[\s\S]*?-->/g, '')
        assert.match(projection, /<del\b[\s\S]*Old[\s\S]*Answer[\s\S]*<\/del>/i)
    }
}

test('Two-way sync acts on a previously observed deletion for each policy, preserves the draft and ignores retained archives', async () => {
    const runtime = await loadSync(overlay.directory)
    try {
        for (const mode of modes) {
            const h = fixture(runtime, mode)
            await h.apply() // Checkpoint is written by the actual successful preview/apply.
            h.host.notes.delete(id)
            const lost = await h.preview()
            assert.ok(lost.preview.rows.some(r => r.id === id && r.changes.some(c => c.key === id + ':deletion')), mode)
            const applied = await lost.apply(new Map())
            assertSource(runtime, h.file, mode)
            assert.equal(h.host.backups.includes(initial), mode !== 'keep', applied)
            const saved = h.file.text
            const before = h.host.calls.length
            const again = await h.preview()
            assert.equal(again.preview.canApply, false)
            const queried = h.host.calls.slice(before).filter(c => c.action === 'notesInfo').flatMap(c => c.params.notes)
            assert.equal(queried.includes(id), mode === 'keep')
            assert.equal(h.file.text, saved)
            assert.equal(h.host.calls.filter(c => c.action === 'deleteNotes').length, 0)
            for (const next of modes) {
                h.plugin.settings.AFTER_DELETE_MODE = next
                const switched = await h.preview()
                assert.equal(switched.preview.canApply, false, mode + ' → ' + next)
                assert.equal(h.file.text, saved)
            }
            assertSource(runtime, h.file, mode)
        }
    } finally { runtime.dispose() }
})

test('an incomplete collection search cannot turn a surviving note into a Markdown deletion', async t => {
    const runtime = await loadSync(overlay.directory)
    t.after(runtime.dispose)
    const h = fixture(runtime, 'remove')
    await h.apply()
    h.host.notes.delete(id)
    const originalRequest = h.host.request
    h.host.request = (action, params) => {
        if (action === 'notesInfo' && params.notes.includes(id)) throw Error('note was not found')
        if (action === 'findNotes' && params.query.includes(',')) return []
        return originalRequest(action, params)
    }
    const dialog = await h.preview()
    const deleted = dialog.preview.rows.filter(row => row.changes.some(change => change.key === row.id + ':deletion'))
    assert.deepEqual(deleted.map(row => row.id), [id])
    await dialog.apply(new Map())
    assert.equal(h.file.text, prefix + surrounding)
    assert.equal(h.host.notes.get(sibling).fields.Back.value, 'Still here')
})

test('Historical evidence and current collection must agree before a missing ID is processed', async () => {
    const runtime = await loadSync(overlay.directory)
    try {
        const h = fixture(runtime, 'hidden')
        const old = h.host.notes.get(id)
        old.cards.push(id + 200)
        h.host.notes.delete(id)
        const first = await h.preview()
        assert.ok(first.preview.rows.some(r => r.id === id && r.issues?.some(issue => /no previous confirmed sync/i.test(issue)) && !r.changes?.length))
        if (first.preview.canApply) await first.apply(new Map()) // may checkpoint the healthy sibling
        assert.equal(h.file.text, initial)
        h.host.notes.set(id, old)
        await h.apply()
        old.cards.pop()
        const oneSiblingRemoved = await h.preview()
        assert.ok(!oneSiblingRemoved.preview.rows.some(r => r.id === id && r.changes?.some(c => c.key === id + ':deletion')),
            'removing only a study card cannot delete its source note')
        old.deckName = 'New deck'
        const moved = await h.preview()
        assert.ok(!moved.preview.rows.some(r => r.id === id && r.changes?.some(c => c.key === id + ':deletion')))
        h.host.notes.delete(id)
        let lost = await h.preview()
        h.host.failGlobal = true
        await lost.apply(new Map()).catch(() => {})
        assert.equal(h.file.text, initial, 'global query failed')
        h.host.failGlobal = false
        lost = await h.preview()
        h.host.profile = 'Different person'
        await lost.apply(new Map()).catch(() => {})
        assert.equal(h.file.text, initial, 'profile changed')
        h.host.profile = 'QA'
        lost = await h.preview()
        h.plugin.settings.AFTER_DELETE_MODE = 'remove'
        await lost.apply(new Map()).catch(() => {})
        assert.equal(h.file.text, initial, 'changing hidden to destructive removal invalidates a preview')
        h.plugin.settings.AFTER_DELETE_MODE = 'hidden'
        h.edit(initial.replace('Old :: Answer','Old :: Author edited the answer'))
        const changed = await h.preview()
        assert.ok(!changed.preview.rows.some(r => r.id === id && r.changes?.some(c => c.key === id + ':deletion')))
        assert.match(h.file.text,/Author edited the answer/)
        h.edit(initial)
        lost = await h.preview()
        h.host.notes.set(id, old)
        await lost.apply(new Map()).catch(() => {})
        assert.equal(h.file.text, initial, 'Anki Undo or move between preview and apply preserves source')
        h.edit(commanded)
        const explicit = await h.preview()
        assert.ok(explicit.preview.rows.some(r => r.id === id && r.changes?.some(c => c.key === id + ':delete')))
        await explicit.apply(new Map())
        assertSource(runtime, h.file, 'hidden')
        assert.deepEqual(h.host.calls.filter(c => c.action === 'deleteNotes').map(c => c.params.notes), [[id]])
    } finally { runtime.dispose() }
})


test('repeated two-way scans keep bounded private drafts and foreign DELETE/ID lines out of Anki', async t => {
    const runtime = await loadSync(overlay.directory, () => pageFile().replace('this.regularScanned = true',
        "if (this.file.includes('Private :: Translation')) throw Error('Private appendix reached regular export rules'); this.regularScanned = true"))
    t.after(runtime.dispose)
    for (const scenario of ['local', 'remote']) for (const storage of ['heading', 'yaml', 'after-answer']) for (const mode of modes) {
        const h = fixture(runtime, mode)
        h.host.parseYaml = () => ({topic:'example'})
        h.host.expressions = h.plugin.settings.CUSTOM_REGEXPS = {Basic:'@page'}
        h.plugin.settings.TRASH_DELETED_PAGES = true
        const initial = ['---', 'topic: example', ...(storage === 'yaml' ? ['anki-page-ID: "'+id+'"'] : []),
            '---', '# Old #anki-page', ...(storage === 'heading' ? ['ID: '+id] : []), 'Answer', ...(storage === 'after-answer' ? ['<!--ID: '+id+' @page-->'] : []),
            '<!--rudonium-answer-end-->', 'Private :: Translation', command, 'ID: '+sibling, ''].join('\r\n')
        h.edit(initial)
        const parsed = async () => {
            useHost(h.host)
            return runtime.parsePortableMarkdown(h.plugin.app, { template: {deckName:'Knowledge',tags:[]},
                folder_tags:{}, NOTE_REGEXP:/(?!)/, INLINE_REGEXP:/(?!)/, EMPTY_REGEXP:/(?!)/, fields_dict:h.plugin.fields_dict, custom_regexps:h.host.expressions }, h.file, h.file.text, [id],
                {preview:true, syntax:h.plugin.settings.Syntax})
        }
        assert.equal((await parsed()).notes_to_edit[0].note.fields.Back, 'Answer')
        const checkpoint = await h.preview()
        assert.ok(checkpoint.preview.canApply, JSON.stringify(checkpoint.preview))
        await checkpoint.apply(new Map())
        if (scenario === 'remote') h.host.notes.delete(id)
        else h.edit(initial.replace('# Old #anki-page\r\n', '# Old #anki-page\r\n' + command + '\r\n'))
        const confirmed = await h.preview()
        assert.ok(confirmed.preview.canApply, JSON.stringify(confirmed.preview))
        await confirmed.apply(new Map())
        assert.ok(h.host.notes.has(sibling))
        assert.ok(h.file.text.endsWith('Private :: Translation\r\n'+command+'\r\nID: '+sibling+'\r\n'))
        if (mode === 'remove' || mode === 'keep') assert.equal(h.file.text, initial)
        else assert.equal(runtime.archivedCardRanges(h.file.text)[0].id,id)
        for (const nextMode of [mode, 'keep', 'remove']) {
            h.plugin.settings.AFTER_DELETE_MODE = nextMode
            const again = await parsed()
            assert.equal(again.all_notes_to_add.length,0)
            assert.ok(again.notes_to_edit.every(edit => edit.identifier === id && edit.note.fields.Back === 'Answer'))
            const preview = await h.preview()
            assert.ok(preview.preview.rows.every(row => row.id !== sibling))
            assert.ok(h.host.calls.every(call => !JSON.stringify(call.params).includes('Private :: Translation')))
            assert.ok(h.host.calls.filter(call => call.action === 'deleteNotes').every(call =>
                call.params.notes.length === 1 && call.params.notes[0] === id))
        }
    }
})

test('latest chooses the saved edit of an isolated field and rechecks its clocks before applying', async t => {
    const runtime = await loadSync(overlay.directory)
    t.after(runtime.dispose)
    const epoch = 1_780_000_000
    for (const scenario of ['anki', 'obsidian', 'same-second', 'missing', 'policy-skip', 'other-prose',
        'unmapped-anki-field', 'stale-anki', 'stale-local', 'override', 'notesModTime', 'same-fields-separate-edits',
        'legacy-overlap', 'legacy-separate-edits', 'newer-prose', 'same-baseline-second', 'older-unmapped-field']) {
        const h = fixture(runtime, 'keep'), live = h.host.notes.get(id)
        const fallback = scenario === 'notesModTime'
        // A confirmed baseline written without a usable file time has the legacy on-disk shape.
        h.file.stat.mtime = scenario.startsWith('legacy-') ? 1 : epoch * 1000
        live.mod = epoch
        const request = h.host.request
        h.host.request = async (action, p) => {
            if (action === 'updateNoteFields') {
                for (const [field, value] of Object.entries(p.note.fields)) live.fields[field].value = value
                return null
            }
            if (action === 'notesModTime') return p.notes.map(key => ({noteId: key, mod: h.host.notes.get(key)?.mod}))
            const result = await request(action, p)
            if (fallback && action === 'notesInfo') for (const row of result) delete row.mod
            return result
        }
        await h.apply()
        if (scenario === 'policy-skip') h.plugin.settings.BIDIRECTIONAL_CONFLICT_POLICY = 'skip'
        let local = initial.replace('Old :: Answer', 'Old :: From Obsidian')
        if (['other-prose', 'legacy-overlap', 'newer-prose'].includes(scenario)) local += 'A private paragraph changed later.'
        if (['unmapped-anki-field', 'older-unmapped-field'].includes(scenario)) live.fields.Unmapped = {value: 'changed'}
        const separate = scenario === 'same-fields-separate-edits' || scenario === 'legacy-separate-edits'
        if (separate) local = initial.replace('Old ::', 'Changed question ::')
        h.edit(local)
        const localLater = ['obsidian', 'newer-prose', 'same-baseline-second', 'older-unmapped-field'].includes(scenario)
        h.file.stat.mtime = (epoch + (localLater ? 10 : 5)) * 1000 + 740
        live.fields.Back.value = 'From Anki'
        live.mod = epoch + (scenario === 'same-second' ? 5 : scenario === 'same-baseline-second' ? 0 : 7)
        if (scenario === 'missing') delete live.mod
        const preview = await h.preview()
        const row = preview.preview.rows.find(r => r.id === id)
        assert.ok(row, scenario)
        const back = row.changes.find(c => c.key.endsWith(':back'))
        assert.ok(back.canChooseDirection, scenario)
        const hold = ['same-second','missing','policy-skip','newer-prose','unmapped-anki-field','legacy-overlap'].includes(scenario)
        if (separate) {
            assert.equal(back.decision, 'anki')
            await preview.apply(new Map())
            assert.ok(h.file.text.includes('Changed question :: From Anki'))
            assert.equal(live.fields.Front.value,'Changed question')
        } else {
            assert.equal(back.decision, 'conflict', scenario)
            assert.equal(back.recommendedSide, hold ? undefined : localLater ? 'obsidian' : 'anki', scenario)
            if (scenario.startsWith('stale-')) {
                if (scenario === 'stale-anki') live.mod++
                else h.file.stat.mtime++
                await assert.rejects(preview.apply(new Map([[back.key,'anki']])),/changed|preview/i)
            } else if (scenario === 'override') {
                await preview.apply(new Map([[back.key,'obsidian']]))
                assert.equal(live.fields.Back.value,'From Obsidian')
            } else {
                await runtime.scanVaultFast(h.plugin, false, true)
                assert.equal(live.fields.Back.value, localLater && !hold ? 'From Obsidian' : 'From Anki', scenario)
                assert.ok(h.file.text.includes('Old :: ' + (hold || localLater ? 'From Obsidian' : 'From Anki')), scenario)
            }
        }
        assert.ok(h.file.text.includes('<!--ID: '+ id +' -->'))
    }
})

test('the later saved card resolves overlapping question and answer edits after reopening the vault', async t => {
    const runtime = await loadSync(overlay.directory)
    t.after(runtime.dispose)
    const epoch = 1_780_000_000
    for (const newer of ['anki', 'obsidian']) {
        const h = fixture(runtime, 'keep'), live = h.host.notes.get(id)
        h.file.stat.mtime = epoch * 1000
        live.mod = epoch
        const initialRequest = h.host.request
        h.host.request = (action, params) => {
            if (action !== 'updateNoteFields') return initialRequest(action, params)
            assert.equal(params.note.id, id)
            for (const [key, value] of Object.entries(params.note.fields)) live.fields[key].value = value
            return null
        }
        await h.apply()
        const reopened = { ...h.plugin }
        h.edit(initial.replace('Old :: Answer', 'Local question :: Local answer'))
        h.file.stat.mtime = (epoch + (newer === 'anki' ? 2 : 7)) * 1000
        live.mod = epoch + 4
        live.fields.Front.value = 'Remote question'
        live.fields.Back.value = 'Remote answer'
        const prefix = newer === 'anki' ? 'Remote' : 'Local'
        assert.equal(await runtime.scanVaultFast(reopened), 'completed')
        assert.equal(live.fields.Front.value, prefix + ' question')
        assert.equal(live.fields.Back.value, prefix + ' answer')
        assert.equal(h.file.text, initial.replace('Old :: Answer', prefix + ' question :: ' + prefix + ' answer'))
        assert.match(h.host.notices.at(-1), /(?:^|\n)Conflicting edits.*later edit for 2 fields/)
        assert.doesNotMatch(h.host.notices.at(-1), /Deferred/)
        assert.equal(await runtime.scanVaultFast(reopened), 'completed')
        assert.match(h.host.notices.at(-1), /No changes\./)
    }
})

test('recoverable card errors stop automatic writes only when skipping is off; conflicts still require a direction', async t => {
    const runtime = await loadSync(overlay.directory)
    t.after(runtime.dispose)
    for (const skip of [true, false]) {
        const h = fixture(runtime, 'keep')
        h.plugin.settings.SKIP_SYNC_ERRORS = skip
        h.plugin.settings.SKIP_SYNC_ISSUES = { collision: skip }
        await h.apply()
        h.host.notes.get(id).fields.Front.value = '<table><tr><td>Rich HTML</td></tr></table>'
        h.host.notes.get(sibling).fields.Back.value = 'Healthy edit'
        assert.equal(await runtime.scanVaultFast(h.plugin), skip ? 'completed' : 'stopped')
        assert.equal(h.file.text.includes('Neighbor :: Healthy edit'), skip)
        if (skip) assert.match(h.host.notices.at(-1), /Skipped 1 note due to errors\./)
        else assert.equal(h.host.issuePrompt.card.issue.code, 'unrecognized-block')
        assert.doesNotMatch(h.host.notices.at(-1), /Deferred/)
        h.host.notes.get(id).fields.Front.value = 'Anki conflict'
        h.edit(h.file.text.replace('- Old ::', '- Obsidian conflict ::'))
        assert.equal(await runtime.scanVaultFast(h.plugin), skip ? 'completed' : 'stopped')
        if (skip) assert.match(h.host.notices.at(-1), /Skipped 1 field\./)
        else assert.equal(h.host.issuePrompt.card.issue.code, 'bidi-collision')
        assert.ok(h.file.text.includes('Obsidian conflict'))
        assert.equal(h.host.notes.get(id).fields.Front.value, 'Anki conflict')
    }
})

test('applying a preview records the reason for a conflict left for manual review', async t => {
    const runtime = await loadSync(overlay.directory)
    t.after(runtime.dispose)
    const h = fixture(runtime, 'keep')
    h.plugin.settings.SYNC_CHANGE_HISTORY = true
    await h.apply()
    h.edit(initial.replace('Old :: Answer', 'Local question :: Answer'))
    h.host.notes.get(id).fields.Front.value = 'Anki question'
    h.host.notes.get(sibling).fields.Back.value = 'Unrelated safe change'
    const preview = await h.preview()
    assert.match(preview.preview.rows.find(row => row.id === id).changes[0].reviewReason, /modification time/)
    await preview.apply(new Map())
    assert.ok(h.file.text.includes('Neighbor :: Unrelated safe change'))
    assert.ok(h.file.text.includes('Local question :: Answer'))
    const history = await runtime.readSyncChanges(h.plugin)
    assert.ok(history.some(row => row.noteId === id && row.action === 'skip' && /Choose a sync direction/.test(row.detail)))
})

test('a first sync uses each linked note time in a shared file, invalid clocks stay manual', async t => {
    const runtime = await loadSync(overlay.directory)
    t.after(runtime.dispose)
    const epoch = 1_780_000_000
    for (const scenario of ['single','multiple','wrong-unit','bad-lookup','repaired-unit']) {
        const h = fixture(runtime,'keep')
        if (scenario !== 'multiple') h.edit(prefix + original)
        h.file.stat.mtime = epoch * 1000
        const mod = epoch + 10, n = h.host.notes.get(id)
        n.mod = ['wrong-unit', 'repaired-unit'].includes(scenario) ? mod * 1000 : mod
        n.fields.Front.value = 'First edit from Anki'
        if (scenario === 'repaired-unit') {
            const previous = h.host.request
            h.host.request = (action, p) => action === 'notesModTime' ? p.notes.map(noteId => ({ noteId, mod })) : previous(action, p)
        }
        if (scenario === 'bad-lookup') {
            delete n.mod
            const previous = h.host.request
            h.host.request = (action, p) => action === 'notesModTime'
                ? [{noteId: id + 9009, mod}] : previous(action, p)
        }
        const dialog = await h.preview()
        const change = dialog.preview.rows.find(row => row.id === id).changes.find(field => field.key === id+':front')
        assert.equal(change.decision, 'conflict')
        const remoteWins = ['single', 'multiple', 'repaired-unit'].includes(scenario)
        assert.equal(change.recommendedSide, remoteWins ? 'anki' : undefined, scenario)
        await runtime.scanVaultFast(h.plugin,false,true)
        assert.equal(h.file.text.includes('First edit from Anki'), remoteWins, scenario)
    }
})

test('a missing timestamp for one note does not discard valid dates for other notes in the batch', async t => {
    const runtime = await loadSync(overlay.directory)
    t.after(runtime.dispose)
    const h = fixture(runtime, 'keep'), epoch = 1_780_000_000
    useHost(h.host)
    h.file.stat.mtime = epoch * 1000
    h.host.notes.get(id).fields.Back.value = 'Ambiguous remote answer'
    h.host.notes.get(sibling).fields.Back.value = 'Later verified answer'
    const previous = h.host.request
    h.host.request = (action, params) => action === 'notesModTime'
        ? params.notes.map(noteId => ({ noteId, mod: noteId === sibling ? epoch + 10 : null }))
        : previous(action, params)
    assert.equal(await runtime.scanVaultFast(h.plugin), 'completed')
    assert.equal(h.file.text, initial.replace('Neighbor :: Still here', 'Neighbor :: Later verified answer'))
    assert.match(h.host.notices.at(-1), /Updated 1 note in Obsidian\./)
    assert.match(h.host.notices.at(-1), /Skipped 1 field\./)
})

test('a reversible ordinary field can override the suggested baseline direction in preview', async t => {
    const runtime = await loadSync(overlay.directory)
    t.after(runtime.dispose)
    const h = fixture(runtime,'keep'), live = h.host.notes.get(id)
    await h.apply()
    const previous = h.host.request
    h.host.request = (action, p) => {
        if (action !== 'updateNoteFields') return previous(action,p)
        for (const [key,value] of Object.entries(p.note.fields)) live.fields[key].value = value
        return null
    }
    live.fields.Back.value = 'Anki has a different answer'
    const dialog = await h.preview()
    const back = dialog.preview.rows.find(row => row.id === id).changes.find(item => item.key === id + ':back')
    assert.equal(back.decision,'anki')
    assert.equal(back.canChooseDirection,true)
    await dialog.apply(new Map([[back.key,'obsidian']]))
    assert.equal(live.fields.Back.value,'Answer')
    assert.equal(h.file.text,initial)
})

test('first two-way sync reconciles multiple notes and fields after a verified one-way export', async t => {
    const runtime = await loadSync(overlay.directory)
    t.after(runtime.dispose)
    const h = fixture(runtime, 'keep'), epoch = 1_780_000_000
    const live = h.host.notes.get(id), other = h.host.notes.get(sibling)
    useHost(h.host)
    const previous = h.host.request
    h.host.request = async (action, p) => {
        if (action === 'updateNoteFields') {
            const row = h.host.notes.get(p.note.id)
            for (const [key, value] of Object.entries(p.note.fields)) row.fields[key].value = value
            return null
        }
        return previous(action, p)
    }
    // Use the same verified receipts that the one-way exporter persists, before any two-way checkpoint.
    const history = await runtime.openOneWayHistory(h.plugin, 'QA'), receipts = []
    const sources = [...h.host.notes.values()].map(n => ({
        id:n.noteId, path:h.file.path, modelName:n.modelName, deck:'Knowledge', tags:[], authoredFields:['Front','Back'],
        fields:Object.fromEntries(Object.entries(n.fields).map(([name, entry]) => [name, entry.value])),
    }))
    await runtime.delta.prepareExistingNoteChanges(sources, (_path, why) => assert.fail(why), h.host.notes, undefined,
        {history, capture: receipt => receipts.push(receipt), allowDeckMoves:false})
    assert.ok(receipts.some(r => r.id === id && r.fields.Front === 'Old'))
    history.apply(receipts)
    await history.flush()

    h.edit(initial.replace('Old :: Answer','Old :: Local answer').replace('Neighbor :: Still here','Local neighbor :: Local sibling answer'))
    h.file.stat.mtime = epoch * 1000
    // File is newer than this first note. Its Front, however, still matches the last export in
    // Markdown, so the user's later Anki edit to that field wins independently of the file clock.
    live.mod = epoch - 20
    live.fields.Front.value = 'Казематы==='
    live.fields.Back.value = 'Older remote answer'
    live.tags = ['FromAnki']
    // Only receipts and per-note dates are consulted. This sibling has a newer note clock and two conflicts.
    other.mod = epoch + 20
    other.fields.Front.value = 'Remote neighbor'
    other.fields.Back.value = 'Remote sibling answer'
    const preview = await h.preview()
    const first = preview.preview.rows.find(row => row.id === id).changes
    const second = preview.preview.rows.find(row => row.id === sibling).changes
    assert.equal(first.find(c => c.field === 'Front').decision, 'anki')
    assert.equal(first.find(c => c.field === 'Back').recommendedSide, 'obsidian')
    assert.ok(!first.some(c => c.field === 'Tags' && c.decision === 'conflict'))
    assert.deepEqual(second.map(c => c.recommendedSide), ['anki','anki'])
    await runtime.scanVaultFast(h.plugin, false, true)
    assert.ok(h.file.text.includes('Казематы=== :: Local answer'), h.host.notices.join(' / '))
    assert.ok(h.file.text.includes('Remote neighbor :: Remote sibling answer'))
    assert.ok(h.file.text.includes('FromAnki'))
    assert.equal(live.fields.Back.value, 'Local answer')
    assert.deepEqual(live.tags, ['FromAnki'])
    assert.deepEqual(live.cards, [id + 100])
    assert.deepEqual(other.cards, [sibling + 100])
    assert.equal((await h.preview()).preview.canApply, false)
})

test('linked punctuation survives edits in both directions without changing neighboring Markdown', async t => {
    const runtime = await loadSync(overlay.directory)
    t.after(runtime.dispose)
    const h = fixture(runtime, 'keep')
    const live = h.host.notes.get(id)
    const request = h.host.request
    h.host.request = (action, params) => {
        if (action !== 'updateNoteFields') return request(action, params)
        assert.equal(params.note.id, id)
        for (const [key, value] of Object.entries(params.note.fields)) live.fields[key].value = value
        return null
    }
    await h.apply()
    h.edit(initial.replace('Old :: Answer', 'Казематы===- :: Ответ====.'))
    await h.apply()
    assert.equal(live.fields.Front.value, 'Казематы===-')
    assert.equal(live.fields.Back.value, 'Ответ====.')
    live.fields.Front.value = 'Казематы====-'
    const expected = initial.replace('Old :: Answer', 'Казематы====- :: Ответ====.')
    await h.apply()
    assert.equal(h.file.text, expected)
    assert.equal((await h.preview()).preview.canApply, false)
})

test('skipping one ordinary import in manual vault preview applies its sibling and offers the skipped field again', async t => {
    const runtime = await loadSync(overlay.directory); t.after(runtime.dispose)
    const h = fixture(runtime, 'keep')
    await h.apply()
    h.host.notes.get(id).fields.Back.value = 'Deferred answer'
    h.host.notes.get(sibling).fields.Back.value = 'Accepted answer'
    const previewVault = async () => {
        useHost(h.host)
        h.host.dialog = null
        await runtime.previewBidirectionalSync(h.plugin)
        assert.ok(h.host.dialog)
        return h.host.dialog
    }
    const dialog = await previewVault()
    const back = dialog.preview.rows.find(row => row.id === id).changes.find(change => change.field === 'Back')
    assert.equal(back.decision, 'anki')
    assert.equal(back.canChooseDirection, true)
    const result = await dialog.apply(new Map([[back.key, 'skip']]))
    assert.match(result, /Updated 1 note in Obsidian/)
    assert.match(result, /Skipped 1 field\./)
    assert.doesNotMatch(result, /No changes were made|Obsidian and Anki have different values/)
    assert.equal(dialog.preview.auditSkippedResult(), undefined, 'skipping a field leaves the record eligible for sync')
    assert.equal(h.file.text, initial.replace('Still here', 'Accepted answer'))
    assert.equal(h.host.notes.get(id).fields.Back.value, 'Deferred answer')
    const next = await previewVault()
    assert.deepEqual(next.preview.rows.flatMap(row => row.changes.map(change => change.key)), [back.key])
    assert.equal(next.preview.rows[0].changes[0].decision, 'anki')
    await next.apply(new Map())
    assert.equal(h.file.text, initial.replace('Still here', 'Accepted answer').replace('Answer', 'Deferred answer'))
})

test('partial preview keeps a skipped conflict through restart, interruption and reversal of a confirmed field', async t => {
    const runtime = await loadSync(overlay.directory)
    t.after(runtime.dispose)
    for (const hasBaseline of [false, true]) for (const failFirst of [false, true]) {
        const h = fixture(runtime, 'keep'), remote = h.host.notes.get(id)
        if (hasBaseline) await h.apply()
        h.plugin.settings.BIDIRECTIONAL_CONFLICT_POLICY = 'skip'
        h.edit(initial.replace('Old :: Answer', 'Local question :: Local answer'))
        remote.fields.Front.value = 'Remote question'
        remote.fields.Back.value = 'Remote answer'
        const app = h.plugin.app
        const write = app.vault.process
        if (failFirst) app.vault.process = async () => { throw Error('Interrupted Markdown write') }
        const manual = await h.preview()
        const message = await manual.apply(new Map([[id + ':front','skip'],[id + ':back','anki']]))
        if (failFirst) {
            assert.match(message, /Interrupted Markdown write/)
            assert.ok(h.file.text.includes('Local question :: Local answer'))
            app.vault.process = write
            await runtime.previewBidirectionalSync({ ...h.plugin }, { currentOnly: true })
            const retry = h.host.dialog
            assert.equal(typeof retry.apply, 'function')
            const retried = await retry.apply(new Map())
            assert.doesNotMatch(retried, /Interrupted|Could not/)
        }
        assert.ok(h.file.text.includes('Local question :: Remote answer'))
        assert.equal(remote.fields.Front.value, 'Remote question')
        await runtime.previewBidirectionalSync({ ...h.plugin }, { currentOnly: true })
        const row = h.host.dialog.preview.rows.find(row => row.id === id)
        assert.equal(row.changes.find(change => change.key === id + ':front').decision, 'conflict')
        assert.ok(!row.changes.some(change => change.key === id + ':back'))
        h.edit(h.file.text.replace('Local question :: Remote answer', 'Local question :: Answer'))
        await runtime.previewBidirectionalSync({ ...h.plugin }, { currentOnly: true })
        const changed = h.host.dialog.preview.rows.find(row => row.id === id)
        assert.equal(changed.changes.find(change => change.key === id + ':back').decision, 'obsidian')
    }
})

test('a lost Anki acknowledgement after partial Apply never writes the skipped field on retry', async t => {
    const runtime = await loadSync(overlay.directory)
    t.after(runtime.dispose)
    const h = fixture(runtime, 'keep'), remote = h.host.notes.get(id)
    await h.apply()
    h.edit(initial.replace('Old :: Answer', 'Local Q :: Local A'))
    remote.fields.Front.value = 'Remote Q'
    remote.fields.Back.value = 'Remote A'
    const previous = h.host.request
    let writes = 0
    h.host.request = async (action, params) => {
        if (action !== 'updateNoteFields') return previous(action, params)
        assert.deepEqual(Object.keys(params.note.fields), ['Back'])
        writes++
        remote.fields.Back.value = params.note.fields.Back
        throw Error('Response lost after Anki updated Back')
    }
    const result = await (await h.preview()).apply(new Map([[id + ':front','skip'],[id + ':back','obsidian']]))
    assert.match(result,/Response lost/)
    assert.doesNotMatch(result,/Synchronization completed|No changes were made/)
    assert.equal(remote.fields.Back.value, 'Local A')
    await runtime.previewBidirectionalSync({ ...h.plugin }, { currentOnly: true })
    assert.doesNotMatch(await h.host.dialog.apply(new Map()), /Response lost|Could not/)
    assert.equal(writes, 1)
    assert.equal(remote.fields.Front.value, 'Remote Q')
    assert.ok(h.file.text.includes('Local Q :: Local A'))
    const row = (await h.preview()).preview.rows.find(row => row.id === id)
    assert.deepEqual(row.changes.map(change => [change.key,change.decision]),[[id + ':front','conflict']])
})

test('two-way sync and its preview omit the linked note inside an excluded subfolder', async t => {
    const runtime = await loadSync(overlay.directory)
    t.after(runtime.dispose)
    const h = fixture(runtime,'keep')
    useHost(h.host)
    const extra = { path:'Cards/Hidden/untouched.md', text:'- Hidden :: Private\n<!--ID: 109 -->\n',
        stat:{ctime:1,mtime:1,size:36} }
    const folders = new Map(['Cards','Cards/Hidden'].map(name => [name,new TFolder()]))
    const files = [h.file,extra]
    h.plugin.app.vault.getMarkdownFiles = () => files
    h.plugin.app.vault.getAbstractFileByPath = path => files.find(f => f.path === path) ?? folders.get(path)
    const reads = []
    h.plugin.app.vault.read = async file => { reads.push(file.path); return file.text }
    h.plugin.settings.ACTIVE_SYNC_FOLDER_PROFILE = 'study'
    h.plugin.settings.SYNC_FOLDER_PROFILES = [{id:'study',name:'My notes',folders:['Cards'],excludedFolders:['Cards/Hidden']}]
    assert.equal(await runtime.scanVaultFast(h.plugin), 'completed', h.host.notices.join('\n'))
    await runtime.previewBidirectionalSync(h.plugin)
    assert.ok(h.host.dialog)
    assert.ok(reads.includes(h.file.path))
    // Global duplicate detection can read the file. Its ID must not enter the sync plan.
    assert.ok(!h.host.dialog.preview.rows.some(row => row.path === extra.path))
    assert.ok(!h.host.calls.filter(call => call.action === 'notesInfo').some(call => call.params.notes.includes(109)))
})


test('an unmatched marker obeys its own skip setting before a healthy sibling is synchronized', async t => {
    const runtime = await loadSync(overlay.directory)
    t.after(runtime.dispose)
    const broken = sibling + 1
    for (const skip of [false, true]) {
        const h = fixture(runtime, 'keep')
        h.plugin.settings.SKIP_SYNC_ISSUES = { marker: skip }
        await h.apply()
        h.edit(initial + '\r\n## Incomplete source\r\n\r\n<!--ID: ' + broken + ' -->\r\n')
        h.host.notes.get(sibling).fields.Back.value = 'Healthy edit'
        const preview = (await h.preview()).preview
        const row = preview.rows.find(row => row.id === broken)
        assert.equal(row.issueKind, 'marker')
        assert.equal(row.foldIssue, skip)
        assert.equal(preview.scanned, 3)
        assert.equal(await runtime.scanVaultFast(h.plugin), skip ? 'completed' : 'stopped')
        assert.equal(h.file.text.includes('Neighbor :: Healthy edit'), skip)
        if (skip) assert.match(h.host.notices.at(-1), /Skipped 1 note/)
        else assert.equal(h.host.issuePrompt.card.issue.code, 'unmatched-id')
        assert.ok(h.file.text.includes('<!--ID: ' + broken + ' -->'))
    }
})

test('enabled skip types cannot convert offline, truncated or malformed Anki reads into a successful sync', async t => {
    const runtime = await loadSync(overlay.directory)
    t.after(runtime.dispose)
    for (const mode of ['offline', 'truncated', 'malformed', 'invalid-field']) {
        const h = fixture(runtime, 'keep')
        await h.apply()
        const request = h.host.request
        h.host.request = async (action, params) => {
            if (action !== 'notesInfo') return request(action, params)
            if (mode === 'offline') throw Error('offline')
            const rows = await request(action, params)
            if (mode === 'truncated') return rows.slice(1)
            if (mode === 'invalid-field') rows[0].fields.Front = null
            else delete rows[0].fields
            return rows
        }
        assert.equal(await runtime.scanVaultFast(h.plugin), 'failed', mode + ' with no edits')
        h.host.notes.get(sibling).fields.Back.value = 'Healthy edit'
        assert.equal(await runtime.scanVaultFast(h.plugin), 'failed', mode + ' with an independent edit')
        assert.equal(h.file.text, initial)
        assert.match(h.host.notices.at(-1), /stopped/i)
        h.host.request = request
        assert.equal(await runtime.scanVaultFast(h.plugin), 'completed')
        assert.ok(h.file.text.includes('Neighbor :: Healthy edit'))
    }
})

test('a configured read failure on one existing Anki note preserves it and respects the preflight switch', async t => {
    const runtime = await loadSync(overlay.directory)
    t.after(runtime.dispose)
    for (const skip of [true, false]) {
        const h = fixture(runtime, 'keep')
        h.plugin.settings.SKIP_SYNC_ISSUES = { ankiRead: skip, format: !skip }
        await h.apply()
        delete h.host.notes.get(id).fields.Back
        h.host.notes.get(sibling).fields.Back.value = 'Healthy edit'
        const row = (await h.preview()).preview.rows.find(row => row.id === id)
        assert.equal(row.issueKind, 'ankiRead')
        assert.match(row.issues[0], /Back/)
        assert.equal(await runtime.scanVaultFast(h.plugin), skip ? 'completed' : 'stopped')
        assert.equal(h.file.text.includes('Neighbor :: Healthy edit'), skip)
        assert.ok(h.file.text.includes('Old :: Answer'))
        assert.equal(h.host.notes.get(id).fields.Back, undefined)
    }
})

test('an allowed conflict holds only its field while the other field of the same note syncs', async t => {
    const runtime = await loadSync(overlay.directory)
    t.after(runtime.dispose)
    for (const skip of [true, false]) {
        const h = fixture(runtime, 'keep')
        h.plugin.settings.SKIP_SYNC_ISSUES = { collision: skip }
        await h.apply()
        h.edit(initial.replace('Old :: Answer', 'Local front :: Answer'))
        Object.assign(h.host.notes.get(id).fields, {
            Front: { value: 'Remote front', order: 0 }, Back: { value: 'New independent answer', order: 1 },
        })
        assert.equal(await runtime.scanVaultFast(h.plugin), skip ? 'completed' : 'stopped')
        assert.equal(h.file.text.includes('Local front :: New independent answer'), skip)
        assert.equal(h.host.notes.get(id).fields.Front.value, 'Remote front')
        const conflicts = (await h.preview()).preview.rows.find(row => row.id === id).changes
        assert.ok(conflicts.some(change => change.key === id + ':front' && change.decision === 'conflict'))
        if (skip) assert.equal(conflicts.some(change => change.key === id + ':back'), false)
    }
})


test('skipping type 8 overrides a reliable newer timestamp on the disputed field', async t => {
    const runtime = await loadSync(overlay.directory)
    t.after(runtime.dispose)
    const h = fixture(runtime, 'keep')
    h.plugin.settings.SKIP_SYNC_ISSUES = { collision: true }
    const epoch = 1_780_000_000
    h.file.stat.mtime = epoch * 1000
    const remote = h.host.notes.get(id)
    remote.mod = epoch
    await h.apply()
    h.edit(initial.replace('Old :: Answer', 'Local :: Answer'))
    h.file.stat.mtime = (epoch + 2) * 1000
    remote.fields.Front.value = 'Remote'
    remote.mod = epoch + 4
    h.host.notes.get(sibling).fields.Back.value = 'Independent change'
    const review = await h.preview()
    const front = review.preview.rows.find(row => row.id === id).changes.find(change => change.key.endsWith(':front'))
    assert.equal(front.recommendedSide, 'anki')
    assert.equal(front.collision, true)
    assert.equal(front.skipByDefault, true)
    assert.equal(await runtime.scanVaultFast(h.plugin), 'completed')
    assert.equal(remote.fields.Front.value, 'Remote')
    assert.ok(h.file.text.includes('Local :: Answer'))
    assert.ok(h.file.text.includes('Neighbor :: Independent change'))
    assert.match(h.host.notices.at(-1), /Skipped 1 field/)
    assert.doesNotMatch(h.host.notices.at(-1), /Used the later edit/)
})

test('a two-way skip survives an autosave while the issue is open and applies an independent edit', async t => {
    const runtime = await loadSync(overlay.directory)
    t.after(runtime.dispose)
    const h = fixture(runtime, 'keep')
    await h.apply()
    h.plugin.settings.SKIP_SYNC_ERRORS = false
    h.edit(initial.replace('Old :: Answer', 'Local :: Answer'))
    h.host.notes.get(id).fields.Front.value = 'Conflicting remote edit'
    h.host.notes.get(sibling).fields.Back.value = 'Independent remote edit'
    let prompts = 0
    h.host.decideIssue = card => {
        assert.equal(++prompts, 1)
        assert.equal(card.issue.code, 'bidi-collision')
        h.edit(h.file.text + '\r\n')
        return 'skip-type'
    }
    assert.equal(await runtime.scanVaultFast(h.plugin), 'completed', h.host.notices.join('\n'))
    assert.equal(prompts, 1)
    assert.ok(h.file.text.includes('Local :: Answer'))
    assert.ok(h.file.text.includes('Neighbor :: Independent remote edit'))
    assert.equal(h.host.notes.get(id).fields.Front.value, 'Conflicting remote edit')
})

test('a two-way Knowledge spacing repair rechecks the affected card before rebuilding the plan', async t => {
    const runtime = await loadSync(overlay.directory)
    t.after(runtime.dispose)
    const record = 1795150951806
    const back = 'Сводчатые помещения внутри крепостных укреплений, защищённые от артиллерийского обстрела'
    const allowed = ['unchanged', 'same-content-save', 'editor-notification', 'unrelated-file']
    const blocked = ['source', 'dirty-editor', 'profile', 'anki', 'settings', 'duplicate', 'dirty-duplicate',
        'late-duplicate', 'moved-before-open']
    for (const scenario of [...allowed, ...blocked]) await t.test(scenario, async () => {
        const h = fixture(runtime, 'keep')
        useHost(h.host)
        const { app, settings } = h.plugin
        Object.setPrototypeOf(h.file, TFile.prototype)
        Object.assign(h.file, { extension: 'md', path: 'Base/История/Крепостные укрепления.md' })
        const eol = scenario === 'editor-notification' ? '\n' : '\r\n'
        const marker = scenario === 'unchanged' ? '<!--ID: ' + record + '-->' : '<!--ID: ' + record + ' | 2026-12-03-->'
        const source = ['', '- Каз1:: ' + back + ' :: R', marker, '', 'За пределами карточки.'].join(eol)
        const corrected = source.replace('Каз1::', 'Каз1 ::')
        h.edit(source)
        settings.SKIP_SYNC_ERRORS = false
        settings.Defaults['Add Date to Anki IDs'] = scenario !== 'unchanged'
        settings.CUSTOM_REGEXPS = h.host.expressions = { Knowledge: runtime.knowledgeBulletExpression }
        h.plugin.fields_dict = { Knowledge: ['Front', 'Back', 'Add Reverse', 'FrontLang', 'BackLang'] }
        Object.assign(h.host, {
            includeUnclaimedRegex: true, regexpModel: 'Knowledge', capturedFields: h.plugin.fields_dict.Knowledge,
            expectedRegexpCount: text => text.includes('Каз1 :: ') ? 1 : 0,
        })
        h.host.notes.clear()
        const live = note(record, 'Каз1', back)
        live.modelName = 'Knowledge'
        Object.assign(live.fields, { 'Add Reverse': {order:2, value:'R'}, FrontLang:{order:3, value:''}, BackLang:{order:4, value:''} })
        h.host.notes.set(record, live)
        let notify, failure, suggestion, prompts = 0, writes = 0, commits = 0, lateRead = 0
        const process = app.vault.process
        app.vault.process = async (file, edit) => { await process(file, edit); writes++ }
        app.workspace.on = (name, cb) => { if (name === 'editor-change') notify = cb }
        h.host.decideIssue = (card, actions) => {
            if (++prompts > 1) return 'cancel'
            if (scenario === 'moved-before-open') h.edit('Другая строка' + eol + source)
            return actions.repair(new AbortController().signal, true)
        }
        h.host.repairIssue = async request => {
            try {
                const draft = await runtime.repair.readRepairDraft(h.plugin, request)
                const block = draft.files[0].blocks[0]
                suggestion = block.spacing?.after
                if (!suggestion) return 'cancel'
                block.value = suggestion + block.value.slice(block.spacing.before.length)
                if (scenario === 'same-content-save') h.edit(h.file.text)
                if (scenario === 'editor-notification') notify({}, {file:h.file})
                if (scenario === 'source') h.edit(source.replace('Каз1', 'Каз2'))
                if (scenario === 'profile') h.host.profile = 'Other'
                if (scenario === 'anki') live.fields.Back.value = 'Changed remotely'
                if (scenario === 'settings') settings.Defaults.Deck = 'Other'
                if (scenario === 'dirty-editor') {
                    const view = Object.assign(new MarkdownView(), {file:h.file, data:source, getMode:() => 'source',
                        getViewData:() => source.replace('Каз1', 'Каз3')})
                    app.workspace.getLeavesOfType = () => [{view}]
                    notify({}, {file:h.file})
                }
                const addSecondFile = () => {
                    const copy = '- Другой :: Ответ\n' + marker
                    const text = ['duplicate', 'late-duplicate'].includes(scenario) ? copy : 'Другая заметка'
                    const other = Object.assign(new TFile(), {path:'Other.md', extension:'md', text,
                        stat:{ctime:1,mtime:2,size:Buffer.byteLength(text)}})
                    app.vault.getMarkdownFiles = () => [h.file, other]
                    app.vault.getAbstractFileByPath = path => [h.file, other].find(file => file.path === path) ?? null
                    if (scenario === 'dirty-duplicate') {
                        const view = Object.assign(new MarkdownView(), {file:other, data:text, getMode:() => 'source', getViewData:() => copy})
                        app.workspace.getLeavesOfType = () => [{view}]
                    }
                    notify({}, {file:other})
                }
                if (['duplicate', 'dirty-duplicate', 'unrelated-file'].includes(scenario)) addSecondFile()
                if (scenario === 'late-duplicate') {
                    // This owner appears after the repair lock, during the final Anki snapshot check.
                    const transport = h.host.request
                    h.host.request = async (action, params) => {
                        const reply = await transport(action, params)
                        if (action === 'notesInfo' && ++lateRead === 2) addSecondFile()
                        return reply
                    }
                }
                await request.withWriteLock(() => runtime.repair.saveRepairDraft(h.plugin, request, draft))
                commits++
                return 'fixed'
            } catch (error) {
                failure = error
                return 'cancel'
            }
        }
        const result = await runtime.scanVaultFast(h.plugin)
        assert.equal(prompts, 1, h.host.notices.join('\n'))
        const issue = h.host.issuePrompt.card.issue
        assert.equal(issue.code, 'unrecognized-block')
        assert.equal(issue.id, record)
        assert.equal(issue.line, 2)
        assert.equal(issue.source?.line, 2)
        assert.equal(issue.markerLine, 3)
        assert.equal(h.host.calls.some(call => ['deleteNotes','updateNoteFields'].includes(call.action)), false)
        if (allowed.includes(scenario)) {
            assert.ifError(failure)
            assert.equal(result, 'completed', h.host.notices.join('\n'))
            assert.equal(suggestion, '- Каз1 :: ' + back + ' :: R')
            assert.equal(commits, 1)
            assert.equal(writes, 1)
            assert.equal(h.file.text, corrected)
            assert.equal(await runtime.scanVaultFast(h.plugin), 'completed')
            assert.equal(prompts, 1)
            assert.equal(writes, 1)
        } else {
            if (scenario === 'late-duplicate') assert.ok(lateRead >= 2)
            assert.equal(result, 'stopped')
            assert.match(failure?.message ?? '', /changed|profile|duplicate|preview again/i)
            assert.equal(commits, 0)
            assert.equal(writes, 0)
            assert.equal(h.file.text, scenario === 'source' ? source.replace('Каз1', 'Каз2') :
                scenario === 'moved-before-open' ? 'Другая строка' + eol + source : source)
        }
    })
})

test('repairing a collision rebuilds the plan and verifies the original profile before applying', async t => {
    const runtime = await loadSync(overlay.directory)
    t.after(runtime.dispose)
    for (const switchProfile of [false, true]) {
        const h = fixture(runtime, 'keep')
        await h.apply()
        h.plugin.settings.SKIP_SYNC_ERRORS = false
        h.edit(initial.replace('Old :: Answer', 'First :: Answer'))
        const remote = h.host.notes.get(id)
        remote.fields.Front.value = 'Remote edit'
        h.host.decideIssue = (card, actions) => {
            assert.equal(card.issue.code, 'bidi-collision')
            return actions.repair()
        }
        let repairs = 0
        h.host.repairIssue = async request => {
            repairs++
            assert.equal(request.profile, 'QA')
            assert.deepEqual(request.fields, ['Front'])
            await request.withWriteLock(async () => { h.edit(h.file.text.replace('First ::', 'Remote edit ::')) })
            h.host.notes.get(sibling).fields.Back.value = 'Arrived during repair'
            if (switchProfile) { h.host.profile = 'Other'; h.plugin.settings.EXPECTED_ANKI_PROFILE = 'Other' }
            return 'fixed'
        }
        // The test host normally throws in the profile notice adapter. Keep the externally
        // visible profile rejection and verify that no writes in the other profile occurred.
        if (switchProfile) await runtime.scanVaultFast(h.plugin).catch(() => undefined)
        else assert.equal(await runtime.scanVaultFast(h.plugin), 'completed')
        assert.equal(repairs, 1)
        assert.equal(h.file.text.includes('Neighbor :: Arrived during repair'), !switchProfile)
        assert.ok(h.file.text.includes('Remote edit :: Answer'))
    }
})

test('skip this record holds every field of that Anki ID and still applies independent notes', async t => {
    const runtime = await loadSync(overlay.directory)
    t.after(runtime.dispose)
    const h = fixture(runtime, 'keep')
    h.plugin.settings.SKIP_SYNC_ISSUES = { collision: false }
    await h.apply()
    h.edit(initial.replace('Old :: Answer', 'Local front :: Answer'))
    const fields = h.host.notes.get(id).fields
    fields.Front.value = 'Remote front'
    fields.Back.value = 'Independent remote answer'
    h.host.notes.get(sibling).fields.Back.value = 'Neighbor updated'
    const shown = []
    h.host.decideIssue = card => { shown.push(card.issue.id); return 'skip' }
    assert.equal(await runtime.scanVaultFast(h.plugin), 'completed')
    assert.deepEqual(shown, [id])
    assert.match(h.host.notices.at(-1), /Skipped 1 note\./)
    assert.doesNotMatch(h.host.notices.at(-1), /due to errors/)
    assert.ok(h.file.text.includes('Local front :: Answer'))
    assert.ok(h.file.text.includes('Neighbor :: Neighbor updated'))
    assert.equal(fields.Front.value, 'Remote front')
    assert.equal(fields.Back.value, 'Independent remote answer')
})

test('the notice field-value choice applies only the selected conflict through the verified sync plan', async t => {
    const runtime = await loadSync(overlay.directory)
    t.after(runtime.dispose)
    for (const side of ['anki', 'obsidian']) {
        const h = fixture(runtime, 'keep')
        await h.apply()
        h.plugin.settings.SKIP_SYNC_ERRORS = false
        h.edit(initial.replace('Old :: Answer', 'Local edit :: Answer'))
        const fields = h.host.notes.get(id).fields
        fields.Front.value = 'Remote edit'
        h.host.notes.get(sibling).fields.Back.value = 'Independent change'
        const request = h.host.request
        h.host.request = async (action, params) => {
            if (action !== 'updateNoteFields') return request(action, params)
            assert.equal(side, 'obsidian')
            assert.deepEqual(params.note, { id, fields: { Front: 'Local edit' } })
            fields.Front.value = params.note.fields.Front
            return null
        }
        let decisions = 0
        h.host.decideIssue = (card, actions) => {
            assert.equal(card.issue.code, 'bidi-collision')
            return actions.repair(new AbortController().signal, true)
        }
        h.host.repairIssue = async request => {
            decisions++
            assert.equal(request.primary, true)
            assert.equal(request.conflictChoice.field, 'Front')
            assert.equal(request.conflictChoice.obsidian, 'Local edit')
            assert.equal(request.conflictChoice.anki, 'Remote edit')
            request.conflictChoice.choose(side)
            return 'fixed'
        }
        assert.equal(await runtime.scanVaultFast(h.plugin), 'completed', h.host.notices.join('\n'))
        const expected = side === 'anki' ? 'Remote edit' : 'Local edit'
        assert.equal(decisions,1)
        assert.ok(h.file.text.includes(expected + ' :: Answer'))
        assert.equal(fields.Front.value,expected)
        assert.ok(h.file.text.includes('Neighbor :: Independent change'))
    }
})

test('two-way bulk marker cleanup keeps the Anki notes and applies a healthy neighbouring edit', async t => {
    const runtime = await loadSync(overlay.directory)
    t.after(runtime.dispose)
    const h = fixture(runtime, 'keep')
    Object.setPrototypeOf(h.file, TFile.prototype)
    h.file.extension = 'md'
    h.plugin.settings.SKIP_SYNC_ISSUES = { marker: false }
    await h.apply()
    h.edit(initial + '\r\nText\r\n<!--ID: ' + (sibling + 1) + ' -->\r\n<!--ID: ' + (sibling + 2) + ' -->\r\n')
    h.host.notes.get(sibling).fields.Back.value = 'Healthy edit'
    let count = 0
    h.host.decideIssue = async (_card, actions) => {
        assert.equal(++count, 1)
        await actions.repairMarkers(new AbortController().signal)
        return 'fixed'
    }
    assert.equal(await runtime.scanVaultFast(h.plugin), 'completed', h.host.notices.join('\n'))
    assert.equal(count, 1, h.host.notices.join('\n'))
    assert.ok(h.file.text.includes('Neighbor :: Healthy edit'))
    assert.ok(!h.file.text.includes(String(sibling + 1)))
    assert.ok(!h.file.text.includes(String(sibling + 2)))
    assert.match(h.host.notices.at(-1), /ID markers removed in Obsidian: 2\./)
    assert.match(h.host.notices.at(-1), /Updated 1 note in Obsidian\./)
    assert.equal(h.host.notes.size, 2)
})

test('two-way file cleanup reports a local-only change and leaves skipped markers elsewhere intact', async t => {
    const runtime = await loadSync(overlay.directory)
    t.after(runtime.dispose)
    const h = fixture(runtime, 'keep')
    Object.setPrototypeOf(h.file, TFile.prototype)
    h.file.extension = 'md'
    await h.apply()
    h.plugin.settings.SKIP_SYNC_ISSUES = { marker: false }
    const marker = number => '<!--ID: ' + number + '-->'
    h.edit(initial + '\r\nText\r\n' + marker(sibling + 1) + '\r\n' + marker(sibling + 2) + '\r\n')
    const otherText = 'Unrelated\n' + marker(sibling + 3)
    const other = Object.assign(new TFile(), {path: 'Z.md', extension: 'md', text: otherText, stat: {ctime: 1, mtime: 1, size: otherText.length}})
    h.plugin.app.vault.getMarkdownFiles = () => [h.file, other]
    h.plugin.app.vault.getAbstractFileByPath = path => path === h.file.path ? h.file : path === other.path ? other : null
    h.host.decideIssue = async (card, actions) => {
        if (card.path === other.path) return 'skip'
        await actions.repairMarkers(new AbortController().signal, card.path)
        return 'fixed'
    }
    assert.equal(await runtime.scanVaultFast(h.plugin), 'completed', h.host.notices.join('\n'))
    assert.equal(h.file.text.includes(marker(sibling + 1)), false)
    assert.equal(h.file.text.includes(marker(sibling + 2)), false)
    assert.equal(other.text, otherText)
    assert.match(h.host.notices.at(-1), /ID markers removed in Obsidian: 2\./)
    assert.match(h.host.notices.at(-1), /Skipped 1 note/)
    assert.doesNotMatch(h.host.notices.at(-1), /No changes/)
})

test('closing a two-way conflict announces cancellation once without applying pending changes', async t => {
    const runtime = await loadSync(overlay.directory)
    t.after(runtime.dispose)
    const h = fixture(runtime, 'keep')
    await h.apply()
    h.plugin.settings.SKIP_SYNC_ERRORS = false
    h.edit(initial.replace('Old :: Answer', 'Local :: Answer'))
    const text = h.file.text
    h.host.notes.get(id).fields.Front.value = 'Conflicting remote edit'
    h.host.notes.get(sibling).fields.Back.value = 'Independent remote edit'
    h.host.notices.length = 0
    h.host.decideIssue = (card, actions) => {
        assert.equal(card.issue.code, 'bidi-collision')
        actions.onCancelByClose('Sync cancelled.')
        return 'cancel'
    }
    assert.equal(await runtime.scanVaultFast(h.plugin), 'stopped')
    assert.equal(h.file.text, text)
    assert.equal(h.host.notes.get(id).fields.Front.value, 'Conflicting remote edit')
    assert.equal(h.host.notices.filter(text => text === 'Sync cancelled.').length, 1)
    assert.equal(h.host.notices.at(-1), 'Sync cancelled.')
})
