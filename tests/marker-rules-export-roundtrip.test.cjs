// SPDX-License-Identifier: GPL-3.0-only
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { createHash } = require('node:crypto')
const { load } = require('./benchmark/migration-modules.cjs')

test('ordinary FileManager shares the table/block schema across create, reload, cursor preview and reordered linked rows', async () => {
    const mods = await load(['files-manager', 'setting-to-data', 'portable-parser', 'file', 'format', 'constants', 'note',
        'card-export-diagnostics', 'duplicate-markers', 'anki-id-marker', 'markdown-pipeline', 'linked-bullets',
        'suspend-marker', 'page-card', 'export-recovery', 'anki-delta', 'anki-card-impact', 'anki-field-value',
        'anki-transport', 'card-preview-metadata', 'deck-routes', 'archived-card', 'custom-regexp-worker',
        'export-rules', 'bidirectional-blocks', 'card-source-links', 'card-source-link-fields', 'anki'], {
        activeExportRules: () => [],
        Md5: { hashStr: value => createHash('md5').update(value).digest('hex') },
        renderAnkiMarkdown: value => value,
        readFilteredAnkiDecks: async () => new Map(),
        mediaNames: () => new Set(),
        explicitDeletes: () => undefined,
    }, {anki: 'export {}'})
    const names = ['Word', 'Translation', 'Level', 'Example', 'Notes']
    const labels = ['Слово', 'Перевод', 'Уровень', 'Пример', 'Заметки']
    const rule = (format, marker, count) => ({ model: 'Deutsch', format, marker, useAnkiNames: false,
        fields: names.slice(0, count).map((anki, i) => ({ anki, markdown: labels[i] })) })
    const syntax = { 'Begin Note':'START', 'End Note':'END', 'Begin Inline Note':'STARTI', 'End Inline Note':'ENDI',
        'Delete Note Line':'DELETE', 'Target Deck Line':'TARGET DECK', 'File Tags Line':'FILE TAGS', 'Frozen Fields Line':'FROZEN' }
    const settings = { Syntax: syntax, Defaults: { Deck: 'Knowledge::Deutsch', Tag: '', 'Add Date to Anki IDs': true, 'ID Comments': true },
        MARKDOWN_RULES: [rule('table', '@лексика', 5), rule('block', '@словарь', 4)], CUSTOM_REGEXPS: {}, FOLDER_DECKS: {}, FOLDER_TAGS: {} }
    const fieldMap = { Deutsch: names }
    const rows = ['@лексика', '', '| Перевод | ID Anki | Уровень | Пример | Слово | Заметки |',
        '| --- | --- | --- | --- | --- | --- |',
        '| дом |  | A1 | Das Haus. | Haus | |', '| мост |  | A2 | Die Brücke. | Brücke | |', '',
        '@словарь', 'Перевод: ратуша', 'Слово: Rathaus', 'Уровень: A2', 'Пример: Das Rathaus.']
    let text = rows.join('\r\n')
    const file = { path: 'Deutsch.md', stat: { ctime: 1, mtime: 1, size: Buffer.byteLength(text) } }
    const app = { vault: { read: async () => text, getName: () => 'Knowledge' }, metadataCache: { getCache: () => ({}) } }
    const data = await mods['setting-to-data'].settingToData(app, settings, fieldMap, [])
    const run = async () => {
        file.stat.size = Buffer.byteLength(text)
        file.stat.mtime++
        const manager = new mods['files-manager'].FileManager(app, data, [file], {}, [])
        manager.diagnosticSyntax = syntax
        await manager.initialiseFiles(async ids => [...ids])
        assert.deepEqual(Array.from(manager.scanErrors), [])
        assert.equal(manager.ownFiles.length, 1)
        return manager.ownFiles[0]
    }
    const first = await run()
    assert.deepEqual(Array.from(first.all_notes_to_add, n => n.fields.Word), ['Haus', 'Brücke', 'Rathaus'])
    const ids = [1796000000001, 1796000000002, 1796000000003]
    first.note_ids = ids
    first.writeIDs()
    const linked = first.file.split('\r\n')
    ;[linked[4], linked[5]] = [linked[5], linked[4]]
    text = linked.join('\r\n')
    const again = await run()
    assert.equal(again.all_notes_to_add.length, 0)
    assert.deepEqual(Array.from(again.notes_to_edit, x => [x.identifier, x.note.fields.Word]), [[ids[1], 'Brücke'], [ids[0], 'Haus'], [ids[2], 'Rathaus']])
    const preview = await mods['portable-parser'].parsePortableMarkdown(app, data, file, text, ids, { preview: true, syntax })
    const card = mods['portable-parser'].cardAtOffset(preview, text, text.indexOf('Die Brücke'))
    assert.equal(card.identifier, ids[1])
    assert.equal(card.note.fields.Translation, 'мост')
})
