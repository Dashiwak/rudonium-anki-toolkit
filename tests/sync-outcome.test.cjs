/*! SPDX-License-Identifier: GPL-3.0-only */
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { issueKinds, issueCode, exportIssueKind, SyncOutcome, completedSyncSummary, onlySkippedExportIssues, skipsIssue, setIssuePreference, checkedCount, deferredNotes, skippedNotes, skippedExportNotes, unconfirmedNotes } = require('../src/sync-outcome.ts')
const ru = (_en, ru) => ru
const en = en => en

test('sync outcomes count actual note IDs once per operation and inflect Russian numerals', () => {
    for (const [count, changed, added, notes] of [
        [1, 'Изменена', 'Добавлена', 'запись'], [2, 'Изменены', 'Добавлены', 'записи'],
        [5, 'Изменено', 'Добавлено', 'записей'], [11, 'Изменено', 'Добавлено', 'записей'],
        [12, 'Изменено', 'Добавлено', 'записей'], [21, 'Изменена', 'Добавлена', 'запись'],
        [22, 'Изменены', 'Добавлены', 'записи'], [111, 'Изменено', 'Добавлено', 'записей'],
    ]) {
        const message = new SyncOutcome()
        for (let id = 1; id <= count; id++) {
            message.record('add', id, 'Anki')
            message.record('edit', id + count, 'Obsidian')
            message.record('edit', id + count, 'Obsidian')
        }
        assert.equal(message.message(ru), `${added} ${count} ${notes} в Anki.\n${changed} ${count} ${notes} в Obsidian.`)
        const english = count === 1 ? 'note' : 'notes'
        assert.equal(message.message(en), `Added ${count} ${english} to Anki.\nUpdated ${count} ${english} in Obsidian.`)
    }
})

test('sync notices distinguish checked, skipped, recovered and verified operations', () => {
    const outcome = new SyncOutcome()
    assert.equal(outcome.message(ru), '')
    assert.equal(checkedCount(19, 'note', ru), 'Проверено 19 записей.')
    assert.equal(deferredNotes(2, ru), 'Отложены 2 записи для проверки.')
    assert.equal(unconfirmedNotes(2, ru), 'Не удалось подтвердить изменения для 2 записей.')
    for (const kind of ['delete', 'suspend', 'resume', 'edit']) outcome.record(kind, 101, 'Anki')
    for (const kind of ['edit', 'cleanup', 'link']) outcome.record(kind, 101, 'Obsidian')
    assert.deepEqual(outcome.message(en).split('\n'), [
        'Updated 1 note in Anki.', 'Updated 1 note in Obsidian.',
        'Paused reviews for 1 note in Anki.', 'Resumed reviews for 1 note in Anki.', 'Deleted 1 note from Anki.',
        'Updated Obsidian after deletion of 1 note from Anki.', 'Restored Anki links for 1 note in Obsidian.',
    ])
})

test('skipped export summary counts distinct linked IDs and unlinked sources, excluding unknown write results', () => {
    const id = 1700000000000
    const bad = { code: 'duplicate-first-field', line: 5, message: 'Repeated first field.' }
    const at = col => ({ ...bad, source: { line: 5, endLine: 5, startColumn: col, endColumn: col + 18 } })
    const duplicate = { code: 'duplicate-id', line: 1, id, message: 'Duplicate ID.' }
    const issues = new Map([
        ['one.md', [duplicate, { ...duplicate, code: 'unmatched-id' }, at(3), at(3), at(29),
            { ...bad, code: 'unconfirmed-response', line: 21 }]],
        ['two.md', [duplicate, at(3)]],
    ])
    assert.equal(skippedExportNotes(new Set([id]), issues, 2, en), 'Skipped 4 notes.\nCheck 2 files.')
    assert.equal(skippedExportNotes(new Set([id]), issues, 2, ru), 'Пропущены 4 записи.\nПроверьте 2 файла.')
    for (const [count, sentence] of [[1, 'Пропущена 1 запись.'], [5, 'Пропущено 5 записей.'],
        [11, 'Пропущено 11 записей.'], [21, 'Пропущена 21 запись.'], [22, 'Пропущены 22 записи.']]) {
        assert.equal(skippedExportNotes(new Set(Array.from({length:count}, (_, i) => id + i)), new Map(), 151, ru),
            sentence + '\nПроверьте 151 файл.')
    }
    assert.equal(skippedExportNotes(new Set([id]), new Map(), 0, en), 'Skipped 1 note.')
    const warnings = new Map([['math.md', [
        { ...bad, code: 'protected-block' }, { ...bad, code: 'conflicting-deck-directive' },
        { ...bad, code: 'unconfirmed-response' },
    ]]])
    assert.equal(skippedExportNotes(new Set(), warnings, 1, ru), 'Проверьте 1 файл.')
})

test('malformed linked blocks and repeated inline cards on one line have distinct, stable skip identities', async () => {
    const { load } = require('./benchmark/migration-modules.cjs')
    const modules = await load(['card-export-diagnostics', 'duplicate-markers', 'markdown-pipeline', 'anki-id-marker'], {})
    const id = 1700000000000
    const source = ['START', 'UnknownModel', 'Text', 'ID: ' + id, 'END',
        'STARTI [Other] a ENDI STARTI [Other] a ENDI'].join('\r\n')
    const { issues } = modules['card-export-diagnostics'].inspectCardSources({ text: source, ranges: [],
        noteTypes: new Set(), existingIds: new Set([id]), duplicateIds: new Map() })
    assert.equal(issues.filter(issue => issue.id === id).length, 2)
    assert.equal(skippedExportNotes(new Set(), new Map([['one.md', issues]]), 1, en), 'Skipped 3 notes.\nCheck 1 file.')
})

test('new skip options inherit the five effective previous switches even when the old master is stale', async () => {
    const oldKeys = ['ankiOnly', 'obsidianOnly', 'duplicate', 'format', 'marker']
    for (const value of [false, true]) {
        const settings = { SKIP_SYNC_ERRORS: !value, SKIP_SYNC_ISSUES: Object.fromEntries(oldKeys.map(key => [key, value])) }
        for (const key of ['ankiRead', 'duplicateId', 'duplicateFirstField']) assert.equal(skipsIssue(settings, key), value)
        assert.equal(skipsIssue(settings, 'collision'), false)
        await setIssuePreference(settings, 'duplicateId', !value, async () => {})
        assert.equal(skipsIssue(settings, 'duplicateFirstField'), value)
        assert.equal(skipsIssue(settings, 'duplicateId'), !value)
        assert.equal(skipsIssue(settings, 'collision'), false)
        const mixed = { SKIP_SYNC_ERRORS: value, SKIP_SYNC_ISSUES: { duplicate: !value, marker: value } }
        assert.equal(skipsIssue(mixed, 'ankiRead'), value)
    }
})

test('0.16.5 skip selections keep their semantic type under every new number', async () => {
    const expected = [
        ['collision', 'bidi-collision'], ['ankiOnly', 'anki-only'], ['obsidianOnly', 'missing-id'],
        ['duplicateFirstField', 'duplicate-first-field'], ['duplicateId', 'duplicate-id'],
        ['format', 'unknown-note-type'], ['ankiRead', 'anki-note-read'], ['marker', 'unmatched-id'],
    ]
    assert.deepEqual(Object.keys(issueKinds), expected.map(([kind]) => kind))
    for (const [i, [kind, code]] of expected.entries()) {
        assert.equal(exportIssueKind({code}), kind)
        assert.equal(issueCode(kind), i || undefined)
        assert.ok(issueKinds[kind].every(title => i ? title.startsWith(i + '. ') : !/^\d/u.test(title)))
        const settings = { SKIP_SYNC_ERRORS: true, SKIP_SYNC_ISSUES: Object.fromEntries(expected.map(([key]) => [key, key === kind])) }
        for (const [key] of expected) assert.equal(skipsIssue(settings, key), key === kind)
        await setIssuePreference(settings, 'recordErrors', true, async () => {})
        assert.equal(skipsIssue(settings, 'collision'), kind === 'collision')
        for (const [key] of expected.slice(1)) assert.equal(skipsIssue(settings, key), true)
    }
    assert.equal(exportIssueKind({code: 'unconfirmed-response'}), undefined)
})

test('only structured authorized skips permit completion with pending files', () => {
    const conflict = { code: 'anki-note-read', message: 'Anki ID 123: conflicting front', id: 123, line: 2 }
    const issues = new Map([['Cards.md', [conflict]]])
    const settings = { SKIP_SYNC_ERRORS: true }
    const messages = ['Cards.md: ' + conflict.message]
    const pending = ['Cards.md']
    const reviewed = new Set()
    assert.equal(skippedExportNotes(new Set(), issues, 0, ru), 'Пропущена 1 запись.')
    assert.ok(onlySkippedExportIssues(settings, messages, issues, pending, reviewed))
    assert.ok(!onlySkippedExportIssues({ SKIP_SYNC_ERRORS: false }, messages, issues, pending, reviewed))
    assert.ok(onlySkippedExportIssues({ SKIP_SYNC_ERRORS: false }, messages, issues, pending, new Set(messages)))
    assert.ok(!onlySkippedExportIssues(settings, [...messages, 'Cards.md: write response timed out'], issues, pending, reviewed))
    assert.ok(!onlySkippedExportIssues(settings, messages, issues, [...pending, 'Lost.md'], reviewed))
    issues.get('Cards.md').push({ ...conflict, code: 'unconfirmed-response' })
    assert.ok(!onlySkippedExportIssues(settings, messages, issues, pending, reviewed))
})

test('completed skips show distinct fields, their actual causes and the verified outcome', () => {
    const issue = (id, name, reason) => ({ code: 'field-conflict', id, line: 1,
        message: 'Anki note ' + id + ', field “' + name + '” ' + reason + '.' })
    const first = 'needs review: no confirmed previous value is available'
    const both = 'needs review: Obsidian and Anki both changed'
    const cards = 'may change its study cards'
    const issues = new Map([['words.md', [
        issue(7, 'Front', first), issue(7, 'Front', first), issue(7, '-NW', both),
        issue(8, 'Front', first), issue(8, 'Cloze', cards),
    ]]])
    assert.equal(completedSyncSummary('', ru), 'Изменений нет.')
    assert.equal(completedSyncSummary('Updated 1 note in Anki.', en), 'Updated 1 note in Anki.')
    assert.equal(skippedExportNotes(new Set([101]), issues, 0, ru), 'Пропущена 1 запись.\nПропущено 4 поля.')
    issues.get('words.md').push(issue(7, 'Front', both))
    assert.equal(skippedExportNotes(new Set(), issues, 0, en), 'Skipped 4 fields.')

})

test('duplicate diagnostics repeated by inventory and Anki are accounted for only at their reported source', () => {
    const raw = 'Duplicate Anki note ID 12 in A.md:2 and B.md:5. Keep the ID in one source.'
    const blocked = 'Matching first field'
    const issues = new Map([
        ['A.md', [{ code: 'duplicate-id', message: raw, id: 12, line: 2 }]],
        ['B.md', [{ code: 'duplicate-first-field', message: blocked, line: 5 }]],
    ])
    const rejection = 'Import action 1 / multi[0] / addNote[1]: cannot create note because it is a duplicate'
    const prefs = { SKIP_SYNC_ISSUES: { duplicate: true } }
    const check = (errors, settings = prefs) => onlySkippedExportIssues(settings, errors, issues,
        ['A.md', 'B.md'], new Set(), message => message === rejection)
    assert.ok(check([raw, 'A.md: ' + raw, 'B.md: ' + blocked, 'B.md: ' + rejection]))
    assert.ok(!check([raw], { SKIP_SYNC_ISSUES: { duplicate: false } }))
    assert.ok(!check(['A.md: ' + rejection]))
    assert.ok(!check([raw.replace('12', '124')]))
    assert.ok(!check(['B.md: Import action 1 / multi[0] / addNote[1]: lost write confirmation']))
})

test('skipped error records use the Russian count forms, separate from skipped fields', () => {
    for (const [n, phrase] of [[1, 'Пропущена 1 запись'], [2, 'Пропущены 2 записи'], [5, 'Пропущено 5 записей'],
        [11, 'Пропущено 11 записей'], [21, 'Пропущена 21 запись']]) {
        assert.equal(skippedNotes(n, ru, true), phrase + ' из-за ошибок.')
    }
})
