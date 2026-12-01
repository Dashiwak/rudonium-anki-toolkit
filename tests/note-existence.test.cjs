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
    const element = {
        createDiv() { return element },
        createEl(tag, options = {}) {
            if (tag !== 'button') return element
            const button = {}
            buttons.set(options.text, button)
            return button
        },
    }
    class Notice {
        constructor(body) { if (typeof body === 'string') messages.push(body) }
        hide() {}
    }
    const editor = {
        getValue: () => rows.join('\n'), getLine: i => rows[i], lineCount: () => rows.length,
        setSelection(from, to) { selections.push([from.line, from.ch, to.line, to.ch]) },
        scrollIntoView({ from, to }) { scrolls.push([from.line, to.line]) },
    }
    const app = {}
    const modules = await load(['duplicate-markers', 'export-review-ui'], {
        Notice, ReviewModal: class {}, Modal: class {}, exportCardIssueText: issue => String(issue.id),
        localizeExportError: error => String(error),
        async openObsidianFile(host, filePath, origin, select) {
            assert.equal(host, app)
            assert.equal(filePath, '0 Core/Temp/!Temp.md')
            await select(editor)
        },
    }, {}, { createFragment: () => element })
    const review = modules['export-review-ui']
    const prompt = review.showMissingAnkiCardNotice(app, [{
        path: '0 Core/Temp/!Temp.md', issue: { code: 'missing-id', id: missing, line: 2 },
    }], english)
    await buttons.get('Show Note').onclick({ stopPropagation() {} })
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
    review.dismissMissingCardReview(app)
    assert.equal(await prompt, false)
}

const marker = '<!--ID: ' + missing + '-->'
test('relocated marker is selected on its new line', () => checkNavigation(['Moved question', marker], 3))
test('a removed marker never selects the current occupant of the old line', () => checkNavigation([]))
test('a duplicated marker never selects either candidate', () => checkNavigation([marker, 'Other candidate', marker]))

test('deck audit sends only a confirmed absent marker to repair and retains unreadable or existing markers for format review', async () => {
    const deck = 'EnDic26'
    let partial = false
    const modules = await load(['anki', 'sync-audit', 'anki-study-state', 'audit-card-status'], {
        async transport(action, params) {
            if (action === 'deckNamesAndIds') return { [deck]: 1 }
            if (action === 'getDeckConfig') return { dyn: 0 }
            if (action === 'findCards') return []
            if (action === 'findNotes') {
                assert.equal(params.query, 'nid:' + [missing, existing].join(','))
                return []
            }
            assert.equal(action, 'notesInfo')
            assert.deepEqual([...params.notes], [missing, existing])
            return partial ? [] : [{}, { noteId: existing, cards: [studyCard] }]
        },
    }, { anki: "import { transport } from './test-host'; export const invoke = transport;" })
    const run = () => modules['sync-audit'].runSyncAudit({
        vaultName: 'Test', exportTag: '', deck, sources: [], filesScanned: 1,
        unparsedIds: [missing, existing].map((id, i) => ({ id, assignedDeck: deck, path: '!Temp.md', line: 260 + i })),
    })
    const checked = await run()
    assert.equal(checked.ankiInventoryComplete, true, checked.ankiErrors.join('\n'))
    assert.deepEqual(Array.from(checked.obsidianOnly, group => group.id), [missing])
    assert.deepEqual(Array.from(checked.unparsedIds, source => source.id), [existing])
    assert.equal(checked.counts.obsidianOnlyIds, 1)
    assert.equal(checked.counts.unparsedIds, 1)
    partial = true
    const uncertain = await run()
    assert.equal(uncertain.ankiInventoryComplete, false)
    assert.deepEqual(Array.from(uncertain.obsidianOnly), [])
    assert.deepEqual(Array.from(uncertain.unparsedIds, source => source.id), [missing, existing])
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

test('the pre-export audit checks the same folder profile and deck after its final profile request', async () => {
    for (const change of ['none', 'folder', 'deck']) {
        const settings = { folder: 'Cards', Defaults: { Deck: 'Original' } }
        let reads = 0
        const modules = await load(['sync-audit-ui'], {
            ReviewModal: class {}, syncScopeSignature: s => s.folder, uiFor: () => english,
            auditPluginSync: async () => ({ deck: 'Original', ankiOnly: [], ankiInventoryComplete: true,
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
