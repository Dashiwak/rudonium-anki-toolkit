// SPDX-License-Identifier: GPL-3.0-only
'use strict'
const assert = require('node:assert/strict')
const { test } = require('node:test')
const { load } = require('./benchmark/migration-modules.cjs')
const english = en => en
const missing = 1773814845438
const existing = 1780035605752
const studyCard = 1780035605753
const lookup = load(['note-existence'], {}).then(modules => modules['note-existence'].confirmNoteSearch)
const unexpected = () => assert.fail('Unexpected AnkiConnect request')

test('collection search already has the note; no second request', async () => {
    const confirm = await lookup
    assert.deepEqual([...(await confirm([existing], [existing], unexpected, unexpected))], [existing])
})

test('notesInfo confirms the note omitted by search and an explicit missing placeholder', async () => {
    const confirm = await lookup
    const result = await confirm([missing, existing], [], async ids => {
        assert.deepEqual([...ids], [missing, existing])
        return [{}, { noteId: existing, cards: [studyCard] }]
    }, unexpected)
    assert.deepEqual([...result], [existing])
})

test('exact nid queries disambiguate an AnkiConnect batch error about a missing note', async () => {
    const confirm = await lookup
    const requests = []
    const result = await confirm([missing, existing], [], async () => { throw Error('note not found') }, async id => {
        requests.push(id)
        return id === existing ? [id] : []
    })
    assert.deepEqual(requests, [missing, existing])
    assert.deepEqual([...result], [existing])
})

test('a truncated details response leaves existence unverified', async () => {
    const confirm = await lookup
    await assert.rejects(confirm([existing], [], async () => [], unexpected), /incomplete/)
})

test('a study card ID cannot stand in for the note ID', async () => {
    const confirm = await lookup
    await assert.rejects(confirm([existing], [], async () => [{ noteId: studyCard }], unexpected), /unexpected/)
})

test('a transport error propagates instead of reporting a missing note', async () => {
    const confirm = await lookup
    await assert.rejects(confirm([existing], [], async () => { throw Error('network') }, unexpected), /network/)
})

// Use the production notice button, source resolver and Markdown marker parser.
// The desktop host supplies a live editor, records a selection and shows notices.
async function checkNavigation(markers, expectedLine) {
    const rows = ['Other question :: Answer', '<!--ID: ' + existing + '-->', ...markers]
    const buttons = new Map()
    const messages = []
    const selections = []
    const scrolls = []
    function fragment() {
        const root = new EventTarget()
        root.ownerDocument = { defaultView: {} }
        root.createDiv = (options = {}) => {
            if (options.cls === 'rudonium-status-text') root.statusText = options.text
            return root
        }
        root.createSpan = options => root.createEl('span', options)
        root.empty = () => {}
        root.setAttribute = () => {}
        root.classList = { add() {} }
        root.createEl = (tag, options = {}) => {
            if (tag !== 'button') return root
            const button = { classList: { add() {} }, createSpan: () => ({}) }
            buttons.set(options.text, button)
            return button
        }
        return root
    }
    class Notice {
        constructor(body) {
            this.containerEl = fragment()
            const message = typeof body === 'string' ? body : body.statusText
            if (message) messages.push(message)
        }
        hide() {}
    }
    const editor = {
        getValue: () => rows.join('\n'), getLine: i => rows[i], lineCount: () => rows.length,
        setSelection(from, to) { selections.push([from.line, from.ch, to.line, to.ch]) },
        scrollIntoView({ from, to }) { scrolls.push([from.line, to.line]) },
    }
    const app = {}
    const modules = await load(['duplicate-markers', 'export-review-ui', 'issue-badge', 'status-notice'], {
        Notice, setIcon() {}, ReviewModal: class {}, Modal: class {}, exportCardIssueText: issue => String(issue.id),
        localizeExportError: error => String(error),
        async openObsidianFile(host, filePath, origin, select) {
            assert.equal(host, app)
            assert.equal(filePath, '0 Core/Temp/!Temp.md')
            await select(editor)
        },
    }, {}, { createFragment: fragment })
    const review = modules['export-review-ui']
    const prompt = review.showMissingAnkiCardNotice(app, [{
        path: '0 Core/Temp/!Temp.md', issue: { code: 'missing-id', id: missing, line: 2 },
    }], english)
    buttons.get('Open in Obsidian').onclick({ stopPropagation() {} })
    assert.equal(await prompt, false)
    if (expectedLine === undefined) {
        assert.deepEqual(selections, [])
        assert.deepEqual(scrolls, [])
        assert.equal(messages.length, 1)
        assert.match(messages[0], new RegExp('unique marker for note ID ' + missing))
    } else {
        assert.deepEqual(selections, [[expectedLine, 4, expectedLine, 8 + String(missing).length]])
        assert.deepEqual(scrolls, [[expectedLine, expectedLine]])
        assert.deepEqual(messages, [])
    }
}

const marker = '<!--ID: ' + missing + '-->'
test('relocated marker is selected on its new line', () => checkNavigation(['Moved question', marker], 3))
test('a removed marker never selects the current occupant of the old line', () => checkNavigation([]))
test('a duplicated marker never selects either candidate', () => checkNavigation([marker, 'Other candidate', marker]))

test('a loose ID stays a marker issue even when absent from Anki; only parsed cards can be Obsidian-only', async () => {
    const deck = 'EnDic26'
    const modules = await load(['anki', 'sync-audit', 'anki-study-state', 'audit-card-status'], {
        async transport(action, params) {
            if (action === 'deckNamesAndIds') return { [deck]: 1 }
            if (action === 'getDeckConfig') return { dyn: 0 }
            if (action === 'findCards') return []
            if (action === 'findNotes') { assert.equal(params.query, 'nid:' + missing); return [] }
            assert.equal(action, 'notesInfo')
            assert.deepEqual([...params.notes], [missing])
            return [{}]
        },
    }, { anki: "import { transport } from './test-host'; export const invoke = transport;" })
    const checked = await modules['sync-audit'].runSyncAudit({
        vaultName: 'Test', exportTag: '', deck, filesScanned: 2,
        sources: [{ id:missing, assignedDeck:deck, path:'Cards.md', line:12 }],
        unparsedIds: [{ id:existing, assignedDeck:deck, path:'Instructions.md', line:51 }],
    })
    assert.equal(checked.ankiInventoryComplete, true, checked.ankiErrors.join('\n'))
    assert.deepEqual(Array.from(checked.obsidianOnly, group => [group.id, group.occurrences[0].path]), [[missing,'Cards.md']])
    assert.deepEqual(Array.from(checked.unparsedIds, source => [source.id,source.path]), [[existing,'Instructions.md']])
    assert.equal(checked.counts.obsidianOnlyIds, 1)
    assert.equal(checked.counts.unparsedIds, 1)
})

test('the audit opens a quoted YAML ID but rejects a literal ID from an example on the reported line', async () => {
    const selections = []
    let lines
    const editor = {
        getValue: () => lines.join('\n'), getLine: index => lines[index], lineCount: () => lines.length,
        setSelection: (from, to) => selections.push([from.line, to.line]), scrollIntoView() {},
    }
    const modules = await load(['sync-difference-ui', 'duplicate-markers', 'anki-id-marker'], {
        ReviewModal: class {}, openObsidianFile: async (_app, _path, _origin, select) => select(editor),
    })
    const open = source => modules['sync-difference-ui'].openAuditSource({}, { path: 'Deck.md', id: existing, ...source }, undefined, english)
    lines = ['---', "anki-page-ID: '" + existing + "'", '---', '# A page #anki-page', 'Answer']
    await open({ line: 4, endLine: 5, markerLine: 2 })
    assert.deepEqual(selections, [[3, 4]])
    lines = ['```md', '<!--ID: ' + existing + '-->', '```', 'New note :: Other answer']
    await assert.rejects(open({ line: 2, markerLine: 2 }), /moved|recheck/i)
    assert.equal(selections.length, 1)
})

test('the sync ownership check verifies the same folder profile and deck after its final profile request', async () => {
    for (const change of ['none', 'folder', 'deck']) {
        const settings = { folder: 'Cards', Defaults: { Deck: 'Original' } }
        let reads = 0
        const modules = await load(['sync-audit-ui'], {
            ReviewModal: class {}, syncScopeSignature: s => s.folder, uiFor: () => english,
            readSyncSourceCandidates: async () => ({ deck: 'Original', ankiOnly: [], ankiInventoryComplete: true,
                vaultInventoryComplete: true, ankiErrors: [] }),
            requireExpectedAnkiProfile: async () => {
                if (++reads === 2 && change === 'folder') settings.folder = 'Other'
                if (reads === 2 && change === 'deck') settings.Defaults.Deck = 'Other'
                return 'Test profile'
            },
        })
        const check = modules['sync-audit-ui'].checkAnkiOnlyBeforeSync({ settings }, true)
        if (change === 'none') assert.equal(await check, true)
        else await assert.rejects(check, /changed|повтор/i, change)
        assert.equal(reads, 2)
    }
})

test('Anki-only review ignores native notes, rechecks a repaired snapshot, and applies skip by type only for this run', async () => {
    const settings = { Defaults: { Deck: 'Deck' } }
    const ids = [], scans = []
    const marked = id => ({ id, metadataAvailable: true, markers: ['vault-link'] })
    const modules = await load(['sync-audit-ui'], {
        ReviewModal: class {}, uiFor: () => english, syncScopeSignature: () => 'vault-profile',
        requireExpectedAnkiProfile: async () => 'A',
        readSyncSourceCandidates: async () => {
            scans.push(true)
            return { deck: 'Deck', ankiOnly: [{ id: 1, metadataAvailable: true, markers: [] },
                ...(scans.length === 1 ? [marked(2)] : []), marked(3), marked(4)], ankiErrors: [],
                vaultInventoryComplete: true, ankiInventoryComplete: true }
        },
        showSyncIssueDecision: async (_app, card) => { ids.push(card.issue.id); return card.issue.id === 2 ? 'fixed' : 'skip-type' },
    })
    const plugin = { app: {}, settings }
    const accepted = []
    const check = () => modules['sync-audit-ui'].checkAnkiOnlyBeforeSync(plugin, false,
        (records, deck, profile) => accepted.push([[...records], deck, profile]))
    assert.equal(await check(), true)
    assert.deepEqual(ids, [2,3])
    assert.deepEqual(accepted, [[[3,4], 'Deck', 'A']])
    assert.equal(await check(), true)
    assert.deepEqual(ids, [2,3,3])
    assert.equal(settings.SKIP_SYNC_ISSUES, undefined)
})

test('one unreadable Anki note can be skipped independently of Anki-only notes; an uncertain inventory stops the run', async () => {
    const settings = { Defaults: { Deck: 'Deck' }, SKIP_SYNC_ISSUES: { ankiOnly: false, ankiRead: true } }
    const seen = [], totals = [], warnings = []
    const result = { deck: 'Deck', ankiOnly: [], ankiInventoryComplete: true, vaultInventoryComplete: true,
        ankiErrors: ['notesInfo: invalid fields or metadata for note 41'] }
    const modules = await load(['sync-audit-ui'], {
        ReviewModal: class {}, syncScopeSignature: () => 'vault-profile', uiFor: () => english,
        requireExpectedAnkiProfile: async () => 'A', readSyncSourceCandidates: async () => result,
        showSyncIssueDecision: async (_app, card, t, actions) => {
            assert.equal(typeof actions.audit, 'function')
            seen.push(card.issue.code)
            return 'skip'
        },
        Notice: class { constructor(fragment) { warnings.push(fragment) } },
    }, {}, {createFragment: () => {
        const elements = []
        const root = {elements, createEl(tag, props) { elements.push({tag, text: props?.text}); return root },
            createSpan(props) { return this.createEl('span', props) },
            createDiv(props) { return this.createEl('div', props) }}
        return root
    }})
    const check = () => modules['sync-audit-ui'].checkAnkiOnlyBeforeSync({app: {}, settings}, true,
        (ids, _deck, _profile, readIds) => totals.push([[...ids], [...readIds]]))
    assert.equal(await check(), true)
    assert.deepEqual(totals, [[[41], [41]]])
    settings.SKIP_SYNC_ISSUES.ankiRead = false
    assert.equal(await check(), false)
    const manual = () => modules['sync-audit-ui'].checkAnkiOnlyBeforeSync({app: {}, settings}, false)
    assert.equal(await manual(), true)
    assert.deepEqual(seen, ['anki-note-read'])
    settings.SKIP_SYNC_ISSUES.ankiRead = true
    result.ankiErrors.push('getDecks: unavailable')
    assert.equal(await check(), false)
    result.ankiErrors.pop()
    result.ankiInventoryComplete = false
    assert.equal(await check(), false)
    assert.equal(await manual(), false)
    assert.equal(warnings.length, 1)
    assert.ok(warnings[0].elements.some(el => el.text?.startsWith('Sync stopped before writing.')))
    assert.ok(!warnings[0].elements.some(el => el.tag === 'button'))
})

test('closing the Anki-only prompt before a scan reports cancellation once and never skips the item', async () => {
    const seen = []
    const modules = await load(['sync-audit-ui'], {
        ReviewModal: class {}, uiFor: () => english, syncScopeSignature: () => 'vault-profile',
        requireExpectedAnkiProfile: async () => 'A',
        readSyncSourceCandidates: async () => ({deck:'Deck', ankiOnly:[{id:2,metadataAvailable:true,markers:['vault-link']}],
            ankiErrors:[],vaultInventoryComplete:true,ankiInventoryComplete:true}),
        showSyncIssueDecision: async (_app, card, _t, actions) => {
            assert.equal(card.issue.id,2)
            actions.onCancelByClose('Sync cancelled.')
            return 'cancel'
        },
        Notice: class { constructor(message) {seen.push(message)} },
    })
    const plugin = {app:{},settings:{Defaults:{Deck:'Deck'}}}
    assert.equal(await modules['sync-audit-ui'].checkAnkiOnlyBeforeSync(plugin,false,()=>assert.fail('never skip')),false)
    assert.deepEqual(seen,['Sync cancelled.'])
})
