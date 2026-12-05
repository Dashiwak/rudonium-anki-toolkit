// SPDX-License-Identifier: GPL-3.0-only
'use strict'
const assert = require('node:assert/strict')
const { test } = require('node:test')
const { load } = require('./benchmark/migration-modules.cjs')

const deck = 'EnDic26'
const filtered = deck + '::На сегодня'
const cards = Array.from({ length: 38 }, (_, index) => 2000 + index)
const owner = card => 1000 + Math.floor((card - 2000) / 2)
const notes = [...new Set(cards.map(owner))]

async function setup(overrides = {}) {
    async function transport(action, params) {
        if (Object.hasOwn(overrides, action)) return overrides[action](params)
        if (action === 'deckNamesAndIds') return { [deck]: 10, [filtered]: 20 }
        if (action === 'deckNames') return [deck, filtered]
        if (action === 'getDeckConfig') return { dyn: 0 }
        if (action === 'multi') return Promise.all(params.actions.map(async item => {
            try { return { result: await transport(item.action, item.params), error: null } }
            catch (error) { return { result: null, error: String(error) } }
        }))
        if (action === 'findCards') {
            if (params.query === 'did:10') return cards
            const matches = /^(did:10|deck:filtered) cid:([0-9,]+)$/.exec(params.query)
            assert.ok(matches, params.query)
            return matches[2].split(',').map(Number).filter(card => matches[1] === 'did:10' || card !== cards[0])
        }
        if (action === 'getDecks') {
            return { [deck]: params.cards.filter(card => card === cards[0]),
                [filtered]: params.cards.filter(card => card !== cards[0]) }
        }
        if (action === 'cardsToNotes') return [...new Set(params.cards.map(owner))]
        if (action === 'findNotes') {
            assert.equal(params.query, 'did:10')
            return notes
        }
        if (action === 'notesInfo') return params.notes.map(id => ({
            noteId: id, cards: cards.filter(card => owner(card) === id), modelName: 'Basic',
            fields: { Front: { value: 'Q' + id, order: 0 } }, tags: id === notes[0] ? ['1w_phrase'] : [],
        }))
        assert.fail('Unexpected AnkiConnect request ' + action)
    }
    const modules = await load(['anki', 'sync-audit', 'anki-study-state', 'audit-card-status'], {
        transport, isRecoveryTag: () => false, sameFieldValue: (left, right) => left === right,
    }, { anki: "import { transport } from './test-host'; export const invoke = transport;" })
    return modules['sync-audit']
}

const auditInput = { deck, filesScanned: 301, vaultName: 'Test', exportTag: '' }

test('a tag difference and 37 temporarily moved cards from 19 two-template notes leave the exact deck complete', async () => {
    const { runSyncAudit, readSyncAuditNoteInventory } = await setup()
    const result = await runSyncAudit({ ...auditInput, sources: notes.map(id => ({
        id, path: id + '.md', line: 12, expected: { deck, modelName: 'Basic', fields: { Front: 'Q' + id }, tags: [] },
    })) })
    assert.deepEqual([...result.ankiErrors], [])
    assert.equal(result.ankiInventoryComplete, true)
    assert.equal(result.counts.ankiCards, 38)
    assert.equal(result.counts.ankiNotes, 19)
    assert.equal(result.filteredCards.length, 37)
    assert.equal(result.counts.ankiFilteredCards, 37)
    assert.ok(result.filteredCards.every(card => card.homeDeck === deck && card.filteredDeck === filtered))
    assert.deepEqual([...result.ankiOnly, ...result.obsidianOnly, ...result.outsideAnkiDeck], [])
    assert.equal(result.differences.length, 1)
    assert.deepEqual([...result.differences[0].extraTags], ['1w_phrase'])
    assert.deepEqual([...(await readSyncAuditNoteInventory(deck))], notes)
})

const noLocations = {
    getDecks: () => { throw Error('temporary location read error') },
    cardsInfo: () => { throw Error('detailed card info unavailable') },
}

test('a stable exact card and note inventory recovers from missing location APIs without reporting stale errors', async () => {
    const { runSyncAudit } = await setup(noLocations)
    const result = await runSyncAudit({ ...auditInput, sources: [] })
    assert.equal(result.ankiInventoryComplete, true)
    assert.deepEqual([...result.ankiErrors], [])
    assert.equal(result.counts.ankiNotes, notes.length)
    assert.equal(result.counts.ankiFilteredCards, 37)
})

test('a partial card-to-note response cannot recover an unavailable deck location API', async () => {
    const { readSyncAuditNoteInventory, runSyncAudit } = await setup({
        ...noLocations, cardsToNotes: () => notes.slice(1),
    })
    assert.equal(await readSyncAuditNoteInventory(deck), undefined)
    const result = await runSyncAudit({ ...auditInput, sources: [] })
    assert.equal(result.ankiInventoryComplete, false)
    assert.match(result.ankiErrors.join('\n'), /detailed card info unavailable/)
    assert.match(result.ankiErrors.join('\n'), /note IDs do not match/)
})

test('named fallback rejects cards that move between enumeration and detail lookup', async () => {
    let queries = 0
    const { readSyncAuditNoteInventory } = await setup({
        deckNamesAndIds: () => { throw Error('unsupported') },
        deckNames: () => [deck],
        findCards: ({ query }) => {
            assert.equal(query, 'deck:"EnDic26" -deck:"EnDic26::*"')
            return ++queries === 1 ? [cards[0]] : [cards[1]]
        },
        cardsInfo: () => [{ cardId: cards[0], note: notes[0], deckName: deck }],
    })
    assert.equal(await readSyncAuditNoteInventory(deck), undefined)
    assert.equal(queries, 2)
})

test('named fallback distinguishes potentially hidden parent cards from child cards temporarily studied elsewhere', async () => {
    for (const current of [filtered, deck, 'На сегодня']) {
        const { readSyncAuditNoteInventory } = await setup({
            deckNamesAndIds: () => { throw Error('unsupported') },
            findCards: ({ query }) => {
                if (query === 'deck:filtered deck:"EnDic26::*"') return [cards[1]]
                assert.equal(query, 'deck:"EnDic26" -deck:"EnDic26::*"')
                return []
            },
            getDecks: () => ({ [current]: [cards[1]] }),
        })
        const result = await readSyncAuditNoteInventory(deck)
        if (current === 'На сегодня') assert.deepEqual([...result], [])
        else assert.equal(result, undefined)
    }
})

test('an empty ordinary deck with subdecks needs no getDecks response when no filtered cards are present', async () => {
    const calls = []
    const { readSyncAuditNoteInventory } = await setup({
        findCards: () => [], getDecks: () => { calls.push('getDecks'); throw Error('unavailable') },
    })
    assert.deepEqual([...(await readSyncAuditNoteInventory(deck))], [])
    assert.deepEqual(calls, [])
})

test('verified numeric support confirms a truly empty parent despite cards temporarily studying in a child', async () => {
    const { readSyncAuditNoteInventory } = await setup({
        findCards: ({ query }) => {
            if (query === 'deck:filtered deck:"EnDic26::*"' || query === 'did:20 cid:2001') return [2001]
            assert.ok(['did:10', 'deck:"EnDic26" -deck:"EnDic26::*"'].includes(query), query)
            return []
        },
        getDecks: () => ({ [filtered]: [2001] }),
    })
    assert.deepEqual([...(await readSyncAuditNoteInventory(deck))], [])
})
