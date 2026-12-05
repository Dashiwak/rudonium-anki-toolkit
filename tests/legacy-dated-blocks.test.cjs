// SPDX-License-Identifier: GPL-3.0-only
const { test } = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')
const root = process.env.RUDONIUM_COMPARE_KIT || path.resolve(__dirname, '..')
const { load } = require(path.join(root, 'tests/benchmark/migration-modules.cjs'))

const id = 1780035605752
const schema = { EnDic26: ['-FW', '-NW', '-FO', '-NO', '-FD', '-FE', '-FS', '-FM', '-T', '-C', '-L', 'File'] }
const syntax = { 'Begin Note': '!--', 'End Note': '!---', 'Begin Inline Note': 'STARTI', 'End Inline Note': 'ENDI',
    'Delete Note Line': 'DELETE', 'Frozen Fields Line': 'FROZEN', 'Target Deck Line': 'TARGET DECK', 'File Tags Line': 'FILE TAGS' }
const modules = load(['setting-to-data', 'note', 'constants', 'card-export-diagnostics', 'markdown-pipeline', 'duplicate-markers',
    'bidirectional-blocks', 'bidirectional-markdown', 'anki-id-marker', 'anki', 'file', 'page-card'],
    { activeExportRules: () => [], FormatConverter: class { format(text) { return text } format_note_with_frozen_fields() {} } },
    { anki: 'export {}' })
const header = '### a tourist attraction'
const footer = '[a tourist **attraction**](2.4.2.%20Досуг.md)'
const rows = ['!--', 'EnDic26', '-FW: a tourist **attraction** #1w_lex', '-NO: !',
    '-NW: туристическая **достопримечательность**', '-FD: A place people visit because it is interesting or enjoyable.',
    '-FE: I visited **a tourist attraction** called Aggstein Castle with my wife and children.', '-FS: PLACE, sight, landmark',
    '-FM: 🟨 4k Neutral | countable | concrete noun', '-T: /ə ˈtʊərɪst əˈtrækʃn/', '-L: [[st231206 Агштайн EN]]',
    'ID: ' + id, '!--- 2026_05_28']

test('dated legacy vocabulary block owns its existing ID for export, import, and review', async () => {
    const m = await modules
    const config = await m['setting-to-data'].settingToData({ vault: { getName: () => 'Words' } },
        { Syntax: syntax, Defaults: { 'Add Obsidian Tags': true }, CUSTOM_REGEXPS: { EnDic26: '' } }, schema, [id])
    for (const eol of ['\n', '\r\n']) for (const ending of ['!--- 2026_05_28', '!--- 2026_05_28 updated',
        '!---2026_05_28', '!---(draft)', '!--- см. также [[летние занятия]]']) {
        const source = [header, ...rows.slice(0, -1), ending, footer].join(eol)
        const matches = [...source.matchAll(config.NOTE_REGEXP)]
        assert.equal(matches.length, 1, 'configured dated closing delimiter was not recognized')
        const match = matches[0]
        const data = new m.note.Note(match[1], schema, false, false, { format: text => text })
            .parse('EnDic26', '', {}, config, '')
        assert.equal(data.identifier, id)
        assert.deepEqual([...data.note.tags].filter(Boolean), ['1w_lex'])
        assert.equal(data.note.fields['-FW'].trim(), 'a tourist **attraction**')
        assert.equal(data.note.fields['-NO'], '!')
        assert.equal(data.note.fields['-NW'], 'туристическая **достопримечательность**')
        assert.equal(data.note.fields['-L'], '[[st231206 Агштайн EN]]')
        const card = { start: match.index, end: match.index + match[0].length, identifier: data.identifier }
        const report = m['card-export-diagnostics'].inspectCardSources({ text: source, ranges: [card], syntax,
            noteTypes: new Set(['EnDic26']), existingIds: new Set([id]), duplicateIds: new Map() })
        assert.deepEqual([...report.issues], [])
        const blocks = m['bidirectional-blocks'].findBidirectionalBlocks(source, syntax, schema)
        assert.equal(blocks.length, 1)
        const [block] = blocks
        assert.deepEqual([block.id, block.start, block.end], [id, card.start, card.end])
        const reverse = m['bidirectional-markdown']
        const fixed = reverse.applyMarkdownPatches(source, reverse.planExplicitBlockPatches(source, block, { Back: 'Новый перевод' }))
        assert.equal(fixed, source.replace('туристическая **достопримечательность**', 'Новый перевод'))
        assert.equal(reverse.readEditableAnkiBlockField('Text<br>!--- 2026_05_28', block), undefined)
        assert.ok(m['bidirectional-blocks'].explicitBlockNamedFields(match[0], 'EnDic26', schema.EnDic26, syntax).includes('-L'))
    }
})

test('custom delimiter dates preserve literal prose, adjacent cards and missing boundaries', async () => {
    const m = await modules
    const config = await m['setting-to-data'].settingToData({ vault: { getName: () => 'Words' } },
        { Syntax: { ...syntax, 'Begin Note': '[B]', 'End Note': '[E]' }, Defaults: {} }, schema, [id])
    for (const end of ['[E]', '[E]\t2026_05_28', '  [E] 2026-05-28  ']) {
        const text = ['[B]', 'EnDic26', '-FW: first', '[E] of a section', '[E] 2026_05_28 unfinished',
            '[E]2026_05_28', 'ID: ' + id, end, '[B]', 'EnDic26', '-FW: unfinished', '[B]', 'EnDic26', '-FW: new', end].join('\r\n')
        const matches = [...text.matchAll(config.NOTE_REGEXP)]
        assert.equal(matches.length, 2)
        assert.ok(matches[0][1].includes('[E] of a section'))
        assert.ok(matches[0][1].includes('[E]2026_05_28'))
        assert.equal(matches[1][1], 'EnDic26\r\n-FW: new\r\n')
    }
})

test('symbolic closers preserve the next longer opening and restart unfinished legacy blocks', async () => {
    const m = await modules
    const begin = '!!!', end = '!!'
    const config = await m['setting-to-data'].settingToData({ vault: { getName: () => 'Words' } },
        { Syntax: { ...syntax, 'Begin Note': begin, 'End Note': end }, Defaults: {} }, schema, [id])
    const text = [begin, 'EnDic26', '-FW: unfinished', begin, 'EnDic26', '-FW: live', '-NW: linked',
        'ID: ' + id, end + '(old copy)', begin, 'EnDic26', '-FW: new', end + ' — handwritten note'].join('\n')
    const result = [...text.matchAll(config.NOTE_REGEXP)]
    assert.equal(result.length, 2)
    assert.equal(result[0].index, text.indexOf(begin, begin.length))
    assert.ok(!result[0][1].includes('old copy'))
    assert.ok(!result[1][1].includes('handwritten note'))
    const hits = m['bidirectional-blocks'].findBidirectionalBlocks(text, { 'Begin Note': begin, 'End Note': end }, schema)
    assert.deepEqual(Array.from(hits, block => [block.id, block.front]), [[id, 'live']])
})

test('first export inserts a new ID before an annotated closing line and repeat export updates both original IDs', async () => {
    const m = await modules
    const config = await m['setting-to-data'].settingToData({ vault: { getName: () => 'Words' } },
        { Syntax: syntax, Defaults: { Deck: 'EnDic26' }, CUSTOM_REGEXPS: { EnDic26: '' } }, schema, [id])
    for (const eol of ['\n', '\r\n']) {
        const first = rows.slice(0, -1).concat('!---(existing)')
        const second = ['!--', 'EnDic26', '-FW: another phrase', '-NW: новый перевод', '!---2026_05_29 new']
        const original = [header, ...first, footer, ...second].join(eol)
        const run = async (text, ids) => {
            const file = new m.file.AllFile(text, 'Vocabulary.md', '', { ...config, EXISTING_IDS: ids }, {})
            file.auditNoteRanges = []
            await file.scanFile(undefined, syntax)
            return file
        }
        const file = await run(original, [id])
        assert.deepEqual(Array.from(file.notes_to_edit, card => card.identifier), [id])
        assert.equal(file.all_notes_to_add.length, 1)
        file.note_ids = [id + 1]
        file.writeIDs()
        const saved = ['\n', eol].some(lineBreak =>
            file.file === original.replace(second.at(-1), 'ID: ' + (id + 1) + lineBreak + second.at(-1)))
        assert.ok(saved, 'only the new ID line can differ from the original Markdown bytes')
        const repeat = await run(file.file, [id, id + 1])
        assert.deepEqual(Array.from(repeat.notes_to_edit, card => card.identifier), [id, id + 1])
        assert.equal(repeat.all_notes_to_add.length, 0)
    }
})

test('IN EARLY TRADING: the date and following Markdown link stay outside every field', async () => {
    const m = await modules
    const noteId = 1775366306156
    const config = await m['setting-to-data'].settingToData({ vault: { getName: () => 'EnDic26' } },
        { Syntax: syntax, Defaults: { Deck: 'EnDic26' }, CUSTOM_REGEXPS: { EnDic26: '' } }, schema, [noteId])
    for (const eol of ['\n', '\r\n']) {
        const source = ['### IN EARLY **TRADING**', '!--', 'EnDic26', '-FW: IN EARLY **TRADING**',
            '-NW: в начале **торгов**', '-FD: Buying and selling activity in financial markets.',
            '-FE: Crude oil prices have fallen sharply **in early trading** on Wednesday.',
            '-FS: trade, dealing', '-FM: 🟩 3k Neutral | uncountable | abstract noun', '-T: /ˈtreɪdɪŋ/',
            '-L: [[bbc2026_03_25+]]', 'ID: ' + noteId, '!--- 2026_03_25',
            '[in early **trading**](3.1.2.%20Экономическая%20жизнь.md)'].join(eol)
        const file = new m.file.AllFile(source, '3 Sources/BBC/2603/bbc2026_03_25+.md', '', config, {})
        await file.scanFile(undefined, syntax)
        assert.equal(file.notes_to_edit.length, 1)
        const [parsed] = file.notes_to_edit
        assert.equal(parsed.identifier, noteId)
        assert.equal(parsed.note.fields['-L'], '[[bbc2026_03_25+]]')
        assert.doesNotMatch(Object.values(parsed.note.fields).join(' '), /!---|Экономическая/u)
        const [block] = m['bidirectional-blocks'].findBidirectionalBlocks(source, syntax, schema)
        assert.equal(block.id, noteId)
        assert.equal(block.extra['-L'], '[[bbc2026_03_25+]]')
        assert.ok(block.end <= source.indexOf('[in early'))
    }
})

test('pasted horizontal padding on standalone command lines preserves vocabulary cards, diagnostics and source bytes', async () => {
    const m = await modules
    const config = await m['setting-to-data'].settingToData({ vault: { getName: () => 'Words' } },
        { Syntax: syntax, Defaults: {}, CUSTOM_REGEXPS: { EnDic26: '' } }, schema, [id])
    for (const eol of ['\n', '\r\n']) for (const pad of [' ', '\t ', '\u00a0', '\u202f']) {
        for (const linked of [true, false]) {
            const lines = ['#### take Milgamma', '!--' + pad, 'EnDic26', '-FW: to take Milgamma',
                '-NW: принимать Мильгамму', '-NO: >', '-FE: **I take Milgamma**', '-L: [[st260412 Facial nerve inflammation]]']
            if (linked) lines.push('<!--ID: ' + id + ' | 2026-04-12-->')
            lines.push('!--- 2026_04_12' + pad, '[take Milgamma](1.1.6.md)')
            const source = lines.join(eol)
            const file = new m.file.AllFile(source, 'Words.md', '', config, {})
            file.auditNoteRanges = []
            await file.scanFile(undefined, syntax)
            assert.equal(linked ? file.notes_to_edit.length : file.all_notes_to_add.length, 1, JSON.stringify(pad))
            const match = [...source.matchAll(config.NOTE_REGEXP)][0]
            assert.equal(m['card-export-diagnostics'].typeInExplicitMatch(match[0], false, syntax), 'EnDic26')
            const inspection = m['card-export-diagnostics'].inspectCardSources({ text: source,
                ranges: [{ start: match.index, end: match.index + match[0].length, identifier: linked ? id : undefined }],
                syntax, noteTypes: new Set(['EnDic26']), existingIds: new Set([id]), duplicateIds: new Map() })
            assert.deepEqual([...inspection.issues], [])
            assert.equal(file.file, source)
            if (linked) {
                const [block] = m['bidirectional-blocks'].findBidirectionalBlocks(source, syntax, schema)
                assert.equal(block.id, id)
                const reverse = m['bidirectional-markdown']
                const result = reverse.applyMarkdownPatches(source, reverse.planExplicitBlockPatches(source, block, { Back: 'Новый перевод' }))
                assert.equal(result, source.replace('принимать Мильгамму', 'Новый перевод'))
            }
        }
        const literal = '!--' + pad + 'ordinary text' + eol + 'EnDic26' + eol + '-FW: prose' + eol + '!---'
        assert.equal([...literal.matchAll(config.NOTE_REGEXP)].length, 0)
    }
})
