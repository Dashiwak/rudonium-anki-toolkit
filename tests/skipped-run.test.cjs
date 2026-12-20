/*! SPDX-License-Identifier: GPL-3.0-only */
const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const overlay = require('../Build/overlay-source.cjs')
const { load } = require('./benchmark/migration-modules.cjs')
const { SkippedRunBuilder } = require('../src/skipped-run.ts')
const en = english => english

test('multiple reasons and repeated stages count once per reason and distinct source or ID', () => {
    const run = new SkippedRunBuilder()
    run.addRemote({ ids: new Set([12, 35]), readIds: new Set([12]), ankiOnlyIds: new Set([12, 35]), deck: 'Deck', profile: 'Demo' })
    run.add('ankiRead', { id: 12, path: 'a.md', line: 42, deck: 'Deck' })
    for (const column of [1, 1, 12]) run.add('duplicateFirstField', { path: 'b.md', line: 7 }, column)
    run.add('duplicateFirstField', { path: 'c.md', line: 7 }, 1)
    const snapshot = run.snapshot('Demo')
    assert.equal(snapshot.profile, 'Demo')
    assert.equal(snapshot.total, 5)
    assert.equal(snapshot.records.length, 6)
    assert.equal(snapshot.records.find(row => row.kind === 'ankiRead').line, 42)
    assert.equal(new Set(snapshot.records.map(row => row.key)).size, 5)
})

test('bidirectional result lists only skipped records and preserves separate field and pending-change counts', async () => {
    const raw = fs.readFileSync(overlay.file('bidirectional-sync.ts'), 'utf8') + '\nexport { skippedSyncResult }'
    const { 'bidirectional-sync': { skippedSyncResult } } = await load(['bidirectional-sync', 'anki'], {}, { 'bidirectional-sync': raw, anki: 'export const invoke = () => {}' })
    const plan = { rows: [
        { id: 7, path: 'source.md', line: 3, endLine: 4, markerLine: 4, deck: 'Deck', changes: [] },
        { id: 8, path: 'other.md', changes: [{ key: '8:front' }, { key: '8:delete' }] },
    ], profile: 'Demo', scopeSignature: 'sig' }
    const choices = new Map([['8:front', 'skip'], ['8:delete', 'skip']])
    const remote = { ids: new Set([9]), readIds: new Set([9]), deck: 'Deck', profile: 'Demo' }
    let audited
    const result = skippedSyncResult({ openCompletedSyncAudit: context => { audited = context } },
        plan, choices, new Map([[7, 'format']]), en, remote)
    assert.equal(result.detail, 'Skipped 2 notes due to errors.\nSkipped 1 field.\nOther changes skipped: 1.')
    assert.deepEqual(Array.from(result.skippedRun.records, r => [r.kind,r.id,r.path,r.line]), [
        ['ankiRead', 9, undefined, undefined], ['format', 7, 'source.md', 3],
    ])
    assert.equal(audited, undefined)
    result.audit()
    assert.equal(audited.profile, 'Demo')
    const fields = skippedSyncResult({}, plan, choices, new Map(), en)
    assert.equal(fields.skippedRun.total, 0)
    assert.equal(fields.audit, undefined)
})

test('one-way result combines eight automatically skipped markers with one manually skipped first-field duplicate', async () => {
    const raw = fs.readFileSync(overlay.file('fast-scan.ts'), 'utf8') + '\nexport { showExportIssues }'
    const notices = []
    const node = () => ({
        children: [], text: '', classList: { add() {} },
        createEl(_tag, options = {}) {
            const child = Object.assign(node(), options)
            this.children.push(child)
            return child
        },
        createDiv(options) { return this.createEl('div', options) },
        createSpan(options) { return this.createEl('span', options) },
    })
    const { 'fast-scan': { showExportIssues } } = await load(['fast-scan', 'anki', 'scan-state'], {
        uiFor: () => en, auditDeckForFile: f => f.deck, localizeExportError: err => err,
        Notice: class { constructor(fragment) { notices.push(fragment) } hide() {} },
    }, { 'fast-scan': raw, anki: 'export const invoke = () => {}' }, { document: {}, createFragment: node })
    let view
    const plugin = { settings: { SKIP_SYNC_ISSUES: { marker: true }, SYNC_RESULT_AUTO_CLOSE: false },
        renderSkippedResult: display => { view = display; return () => {} } }
    const markerFile = 'Lessons.md', duplicateFile = 'Words.md'
    const markers = Array.from({length: 8}, (_, i) => ({ code: 'unmatched-id', line: i+1, id: 100+i, message: 'Orphan '+i }))
    const duplicate = { code: 'duplicate-first-field', line: 7, message: 'Duplicated word',
        source: { line: 6, endLine: 7, startColumn: 0, endColumn: 14 } }
    const issues = new Map([[markerFile, [...markers, markers[2]]], [duplicateFile, [duplicate]]])
    const errors = Array.from(issues).flatMap(([path, list]) => list.map(issue => path + ': ' + issue.message))
    const args = [plugin, errors, 0, 'Updated 2 notes in Anki.', new Set(), new Set(issues.keys()), issues,
        new Map([[markerFile,'Deck'], [duplicateFile,'Deck']]), true, new Set([duplicateFile+': '+duplicate.message])]
    showExportIssues(...args, 'completed', 'Demo', 'scope')
    assert.equal(view.run.total, 9)
    assert.equal(view.run.records.length, 9)
    assert.equal(view.run.profile, 'Demo')
    assert.deepEqual(Array.from(view.run.records.filter(r => r.kind === 'marker'), r => [r.path,r.line,r.id]),
        markers.map(issue => [markerFile,issue.line,issue.id]))
    assert.equal(view.run.records.find(r => r.kind === 'duplicateFirstField').line, 6)
    assert.match(view.message, /Updated 2 notes in Anki/)
    assert.equal(notices.at(-1).children[0].children[1].children[0].text, 'Sync complete with skipped notes')
    args[1] = [...errors, 'Disk failure']
    showExportIssues(...args, 'failed', 'Demo', 'scope')
    assert.match(view.message, /Disk failure/)
    assert.equal(notices.at(-1).children[0].children[1].children[0].text, 'Sync error')
})
