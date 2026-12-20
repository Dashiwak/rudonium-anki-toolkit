// SPDX-License-Identifier: GPL-3.0-only
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const path = require('node:path')
const { load } = require('./benchmark/migration-modules.cjs')

function snapshot() {
    return {
        ankiInventoryComplete: true, vaultInventoryComplete: true, ankiDeckKind: 'ordinary',
        ankiDeckExists: true, ankiErrors: [], ankiProfile: { active: 'Study' },
        unlinked: [], duplicateIds: [], obsidianOnly: [], outsideAnkiDeck: [],
        outsideObsidianScope: [], pendingDeletions: [], unparsedIds: [], ankiOnly: [], unverifiedSourceIds: [],
    }
}

async function cards() {
    const api = { oneWayFieldDigest: value => value, collectionDuplicateOptions: () => ({}),
        isDuplicateFirstFieldErrorMessage: message => message.includes('duplicate') }
    return (await load(['audit-card-status'], api))['audit-card-status']
}

test('the card status panel is available for a deck with only missing or untracked notes', async () => {
    const api = await cards()
    const result = snapshot()
    assert.equal(api.hasOtherAuditStatuses(result), false)
    result.ankiOnly = [{ id: 21, metadataAvailable: true, markers: [] },
        { id: 22, metadataAvailable: true, markers: ['vault-link'] }, { id: 23, metadataAvailable: false, markers: [] }]
    assert.equal(api.hasOtherAuditStatuses(result), true)
    assert.deepEqual(Array.from(api.auditCardRows(result), row => row.status), ['untracked-anki', 'missing-source', 'unverified'])
    result.ankiOnly = []
    result.obsidianOnly = [{ id: 42, occurrences: [{ id: 42, path: 'Example.md', line: 9 }] }]
    assert.equal(api.hasOtherAuditStatuses(result), true)
    assert.equal(api.auditCardRows(result)[0].status, 'missing-anki')
})

test('all confirmed readiness results survive a same-report redraw and a fresh audit starts unchecked', async () => {
    const api = await cards()
    const result = snapshot()
    const group = { path: 'Words.md', count: 3 }
    result.unlinked.push(group)
    const budget = { count: 0, bytes: 10000 }
    const common = 'a'.repeat(241)
    for (const word of ['A', 'B', 'C']) api.addAuditUnlinkedCard(group, undefined, 'Word',
        { deckName: 'Words', modelName: 'Basic', fields: { Word: common + word } }, budget)
    const initial = api.auditCardRows(result)
    assert.equal(initial[0].caption, initial[1].caption)
    const n = await api.checkAuditNewCards(initial, async () => [{ canAdd: true }, { canAdd: false, error: 'duplicate' },
        { canAdd: false, error: 'invalid note' }], async () => true)
    assert.equal(n, 3)
    assert.equal(api.rememberCheckedDuplicates(result, initial), true)
    assert.equal(api.rememberCheckedDuplicates(result, initial), false)
    const reloaded = api.auditCardRows(result)
    assert.deepEqual(Array.from(reloaded, row => row.status), ['ready', 'duplicate', 'blocked'])
    assert.equal(reloaded[2].message, 'invalid note')
    assert.equal(api.auditFirstFieldDuplicates(result).length, 1)
    assert.deepEqual(Array.from(api.auditCardRows({ ...result }), row => row.status), ['new', 'new', 'new'])
})

test('confirmed local duplicates use the same classification in the error group and status filter', async () => {
    const api = await cards()
    const result = snapshot()
    result.ankiDeckKind = 'filtered'
    const budget = { count: 0, bytes: 10000 }
    const group = { path: 'Two.md', count: 2 }
    result.unlinked.push(group)
    for (const line of [2, 8]) api.addAuditUnlinkedCard(group, line, 'Front',
        { deckName: 'Deck', modelName: 'Basic', fields: { Front: 'Duplicate' } }, budget)
    assert.equal(api.auditFirstFieldDuplicates(result).length, 1)
    const rows = api.filterAuditCards(api.auditCardRows(result), 'duplicate', '')
    assert.deepEqual(Array.from(rows, row => row.line), [2, 8])
    assert.equal(rows.some(row => row.candidate), false)
})

test('all nineteen runtime status labels appear in both user guides', async () => {
    const uiSource = readFileSync(path.join(__dirname, '../src/sync-audit-ui.ts'), 'utf8') +
        '\nexport {cardStatuses, cardStatusLabel}\n'
    const modules = await load(['sync-audit-ui'], { ReviewModal: class {} }, {'sync-audit-ui': uiSource})
    const ui = modules['sync-audit-ui']
    assert.equal(Object.keys(ui.cardStatuses).length, 19)
    for (const [lang, text] of [['ru', (_en, ru) => ru], ['en', en => en]]) {
        const guide = readFileSync(path.join(__dirname, '../docs', lang, 'audit-card-statuses.md'), 'utf8')
        for (const status of Object.keys(ui.cardStatuses)) assert.ok(guide.includes('| ' + ui.cardStatusLabel(status, text) + ' |'), lang + ' ' + status)
    }
})

test('unreadable Anki notes use available audit source lines without duplicating them or inventing paths', async () => {
    const api = await cards(), result = snapshot()
    const first = {id: 55, path: 'One.md', line: 12, endLine: 14, markerLine: 14}
    const other = {id: 55, path: 'Two.md', line: 77, markerLine: 77}
    api.rememberAuditLinkedRows(result, [first, {id: 88, path: 'Other.md', line: 19}])
    result.duplicateIds.push({id: 55, occurrences: [first, other]})
    const map = api.auditReadSourceRows(result, new Set([55, 66]))
    assert.deepEqual(Array.from(map.keys()), [55])
    assert.deepEqual(Array.from(map.get(55), row => [row.path, row.line, row.markerLine]),
        [['One.md', 12, 14], ['Two.md', 77, 77]])
})

test('full audit checks new rows against Anki in bounded batches and reports an incomplete response', async () => {
    const api = await cards()
    const result = snapshot()
    const budget = { count: 0, bytes: 100000 }
    const group = {path:'Examples.md', count:27}
    result.unlinked.push(group)
    for (let i = 0; i < group.count; i++) api.addAuditUnlinkedCard(group, i + 1, 'Word',
        {deckName:'Deck', modelName:'Deutsch', fields:{Word:'Wort ' + i}}, budget)
    const batches = []
    const complete = await api.auditNewFirstFields(result, async notes => {
        batches.push(notes.length)
        return notes.map(note => note.fields.Word === 'Wort 26' ? {canAdd:false, error:'duplicate'} : {canAdd:true})
    }, async () => true)
    assert.equal(complete, true)
    assert.deepEqual(batches, [25, 2])
    assert.equal(api.auditFirstFieldDuplicates(result)[0].line, 27)
    assert.equal(await api.auditNewFirstFields({...result}, async () => [], async () => true), false)
})
