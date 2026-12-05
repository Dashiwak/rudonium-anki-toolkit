// SPDX-License-Identifier: GPL-3.0-only
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { createHash } = require('node:crypto')
const { load } = require('./benchmark/migration-modules.cjs')
const { managerType } = require('./benchmark/patched-manager.cjs')

test('a malformed dated card does not suppress adjacent valid vocabulary and inline updates in the same file', async () => {
    const bad = 1780035605751, word = 1780035605752, other = 1780035605753
    const path = 'Dictionary.md'
    let text = ['!--', 'UnknownModel', '-FW: invalid', 'ID: ' + bad, '!--- 2026_05_28',
        'STARTI [EnDic26] -FW: Nearby -NW: Changed <!--ID: ' + other + '--> ENDI',
        '### a tourist attraction', '!--', 'EnDic26', '-FW: a tourist attraction', '-NO: !',
        '-NW: туристическая достопримечательность', 'ID: ' + word, '!--- 2026_05_28',
        '[a tourist attraction](Some%20Topic.md)'].join('\r\n')
    const file = { path, stat: { ctime: 1, mtime: 1, size: Buffer.byteLength(text) } }
    const app = { vault: { read: async () => text, getName: () => 'Words' }, metadataCache: { getCache: () => ({}) } }
    const syntax = { 'Begin Note':'!--', 'End Note':'!---', 'Begin Inline Note':'STARTI', 'End Inline Note':'ENDI',
        'Delete Note Line':'DELETE', 'Target Deck Line':'TARGET DECK', 'File Tags Line':'FILE TAGS', 'Frozen Fields Line':'FROZEN' }
    const fields = { EnDic26: ['-FW', '-NW', '-NO'] }
    const api = {
        activeExportRules: () => [], Md5: { hashStr: value => createHash('md5').update(value).digest('hex') },
        renderAnkiMarkdown: value => value, readFilteredAnkiDecks: async () => new Map(),
        update: (id, fields) => ({action:'updateNoteFields',params:{note:{id,fields}}}),
    }
    const modules = await load(['setting-to-data', 'portable-parser', 'file', 'format', 'constants', 'note',
        'card-export-diagnostics', 'duplicate-markers', 'anki-id-marker', 'markdown-pipeline', 'linked-bullets',
        'suspend-marker', 'page-card', 'export-recovery', 'anki-delta', 'anki-card-impact', 'anki-field-value', 'oneway-history',
        'anki-transport', 'sync-change-history', 'card-preview-metadata', 'deck-routes', 'archived-card', 'custom-regexp-worker', 'export-rules', 'bidirectional-blocks', 'card-source-links', 'card-source-link-fields', 'anki'], api,
        {anki: "import { update } from './host'; export const updateNoteFields = update;"})
    const data = await modules['setting-to-data'].settingToData(app,
        {Syntax:syntax, Defaults:{Deck:'Words',Tag:''}, CUSTOM_REGEXPS:{}, FOLDER_DECKS:{}, FOLDER_TAGS:{}}, fields, [])
    const Manager = managerType({...api, ...modules['anki-delta'], ...modules['portable-parser'], ...modules['card-export-diagnostics'],
        ...modules['suspend-marker'], ...modules['markdown-pipeline'], ...modules['linked-bullets'], ...modules['export-recovery'],
        collectNoteIds:modules['anki-id-marker'].ankiIdNumberTokens, readLinkedBulletModels:async () => new Map(),
        diagnosticPatterns:modules.constants, explicitDeletes:()=>undefined, mediaNames:()=>new Set()})
    const manager = Object.assign(new Manager(), {app, data, files:[file], file_hashes:{}, diagnosticSyntax:syntax})
    await manager.initialiseFiles(async ids => [...ids])
    assert.deepEqual(manager.scanErrors, [])
    assert.deepEqual(manager.files, [file])
    const [parsed] = manager.ownFiles
    assert.deepEqual(Array.from(parsed.notes_to_edit, x => x.identifier).sort(), [word,other])
    assert.equal(parsed.all_notes_to_add.length + parsed.notes_to_delete.length, 0)
    const issues = manager.cardIssues.get(path)
    assert.deepEqual(Array.from(issues, x => x.code), ['unknown-note-type','unmatched-id'])
    assert.ok(issues.every(issue => issue.id === bad))
    const history = modules['sync-change-history'].exportIssueHistory(path, issues, issue => issue.message)
    assert.deepEqual(Array.from(history, r => [r.noteId, r.action, r.issueKind]), [[bad, 'skip', 'format'], [bad, 'skip', 'marker']])
    for (const [i, issue] of issues.entries()) assert.equal(history[i].detail, issue.message)
    const audit = await manager.parseMarkdown(file, text, [bad,word,other], true)
    assert.deepEqual(Array.from(audit.notes_to_edit, x => x.identifier).sort(), [word,other])
    for (const id of [bad, word, other]) {
        const at = text.indexOf('ID: ' + id)
        assert.equal(audit.auditNoteRanges.some(([start,end]) => start <= at && at < end), id !== bad)
    }

    const values = new Map(parsed.notes_to_edit.map(({ identifier, note }) => [identifier, {
        noteId: identifier, modelName:'EnDic26', cards:[identifier + 10], tags:[],
        fields: Object.fromEntries(fields.EnDic26.map((name,order) => [name, { order, value: note.fields[name] }])),
    }]))
    manager.oneWayHistory = await modules['oneway-history'].OneWayHistory.open({ exists:async () => false }, 'sync', 'Shared')
    manager.linkedSnapshots = new Map(values)
    await manager.prepareExistingUpdates()
    assert.equal(Array.from(manager.existingChanges.values()).flat().length, 0)
    assert.equal(manager.previewFieldConflicts.size, 0)
    manager.oneWayHistory.apply(manager.oneWayReceipts)
    for (const id of [word,other]) assert.ok(manager.oneWayHistory.get(id, 'EnDic26')?.fields['-NW'])
    text = text.replace('туристическая достопримечательность', 'достопримечательность').replace('Changed', 'Second answer')
    file.stat.mtime++
    file.stat.size = Buffer.byteLength(text)
    manager.files = [file]
    await manager.initialiseFiles(async ids => [...ids])
    manager.linkedSnapshots = new Map(values)
    await manager.prepareExistingUpdates()
    const updates = manager.existingChanges.get(path)
    assert.deepEqual(Array.from(updates, x => x.params.note.id).sort(), [word,other])
    for (const request of updates) {
        assert.equal(request.action, 'updateNoteFields')
        const {id, fields} = request.params.note
        assert.deepEqual(Object.keys(fields), ['-NW'])
        values.get(id).fields['-NW'].value = fields['-NW']
    }
    assert.equal(values.get(word).fields['-NW'].value, 'достопримечательность')
    assert.equal(values.get(other).fields['-NW'].value, 'Second answer')
    assert.equal(manager.ownFiles[0].original_file, text)
})

test('skip history preserves separate inline cards and unknown writes', async () => {
    const { 'sync-change-history': { exportIssueHistory } } = await load(['sync-change-history'], {})
    const first = { line: 2, code: 'unrecognized-block', message: 'invalid', source: { line:2, startColumn:0 } }
    const second = { ...first, source: { line:2, startColumn:31 } }
    const unclear = { ...first, code:'unconfirmed-response', message:'unknown' }
    const rows = exportIssueHistory('Two inline cards.md', [first, first, second, unclear], issue => issue.message)
    assert.deepEqual(Array.from(rows, r => [r.action, r.detail]), [['skip','invalid'],['skip','invalid'],['unknown','unknown']])
})
