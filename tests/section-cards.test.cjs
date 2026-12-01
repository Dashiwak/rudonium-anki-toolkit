// SPDX-License-Identifier: GPL-3.0-only
'use strict'
const assert = require('node:assert/strict')
const { test } = require('node:test')
const { load } = require('./benchmark/migration-modules.cjs')
const { readFileSync } = require('node:fs')
const overlay = require('../Build/overlay-source.cjs')

// The upstream file scanner uses namespace and erased TypeScript interface imports.
// Load its actual implementation and writer, replacing only the Markdown renderer.
const file = readFileSync(overlay.file('file.ts'), 'utf8').replace(/import \* as AnkiConnect from '.\/anki'/u, '')
const modules = load(['file', 'note', 'constants', 'section-cards', 'page-card', 'anki-id-marker',
    'card-preview-metadata', 'export-recovery', 'duplicate-markers', 'markdown-pipeline', 'card-export-diagnostics',
    'bidirectional-blocks', 'bidirectional-markdown', 'page-field-insertion', 'anki-transport',
    'portable-parser', 'deck-routes', 'linked-bullets', 'anki'],
    { FormatConverter: class { format(value) { return value } format_note_with_frozen_fields() {} } }, { file, anki: 'export {}' })
const expressions = { Geography: '@section' }
const ids = [1780035605752, 1780035605831]
async function scan(text, known = [], comment = true) {
    const { AllFile } = (await modules).file
    const never = /(?!)()/gm
    const data = { custom_regexps: expressions, template: { modelName: '', fields: {}, tags: [], deckName: 'Study', options: {} },
        fields_dict: { Geography: ['Question', 'Answer'] }, page_id_location: 'yaml', comment, EXISTING_IDS: known,
        NOTE_REGEXP: never, INLINE_REGEXP: never, EMPTY_REGEXP: never, DECK_REGEXP: never, TAG_REGEXP: never, FROZEN_REGEXP: never }
    const parsed = new AllFile(text, 'Notes.md', '', data, {})
    parsed.previewCandidates = []
    parsed.auditNoteRanges = []
    await parsed.scanFile()
    return parsed
}

test('two section IDs are written by the export writer and survive reorder, rename and repeat sync', async () => {
    for (const eol of ['\n','\r\n']) for (const comment of [true, false]) {
        const header = ['---', 'title: Study', '---', '# Study', '', ''].join(eol)
        const a = ['## Capital? #anki-section', 'Vienna', '### Background', 'City on the Danube'].join(eol)
        const b = ['## Currency? #anki-section', 'Euro'].join(eol)
        const appendix = ['## Private notes', 'Keep me', ''].join(eol)
        const text = header + [a, b, appendix].join(eol + eol)
        const parsed = await scan(text, [], comment)
        assert.deepEqual(Array.from(parsed.all_notes_to_add, note => ({ ...note.fields })), [
            { Question: 'Capital?', Answer: 'Vienna\n### Background\nCity on the Danube' },
            { Question: 'Currency?', Answer: 'Euro' }])
        parsed.note_ids = ids
        parsed.writeIDs()
        const link = id => (comment ? '<!--ID: ' + id + '-->' : 'ID: ' + id) + eol
        const savedA = a.replace(eol, eol + link(ids[0]))
        const savedB = b.replace(eol, eol + link(ids[1]))
        assert.equal(parsed.file, header + [savedA, savedB, appendix].join(eol + eol))
        const moved = header + [savedB, savedA.replace('Capital?', 'Capital city?'), appendix].join(eol + eol)
        const again = await scan(moved, ids)
        assert.equal(again.all_notes_to_add.length, 0)
        assert.deepEqual(Array.from(again.notes_to_edit, edit => [edit.identifier, edit.note.fields.Question]),
            [[ids[1], 'Currency?'], [ids[0], 'Capital city?']])
        assert.deepEqual(Array.from(again.auditNoteRanges, ([a,b]) => moved.slice(a,b)),
            [savedB, savedA.replace('Capital?', 'Capital city?')])
    }
})

test('section ranges ignore code, comments and properties and end at unmarked siblings, ancestors and marked children', async () => {
    const { readSectionCards } = (await modules)['section-cards']
    const text = ['---', 'examples: |', '  ## Property #anki-section', '---', '~~~md', '## Example #anki-section', '~~~',
        '<!--', '## Comment #anki-section', '-->', '## First #anki-section', 'Text', '### Child #anki-section', 'Child answer',
        '### Regular sibling', 'Private', '## Next #anki-section', 'Other', '# Appendix', 'Other material'].join('\n')
    assert.deepEqual(Array.from(readSectionCards(text, expressions), card => [card.front,card.back,card.idLocation]),
        [['First','Text',undefined], ['Child','Child answer',undefined], ['Next','Other',undefined]])
    assert.throws(() => readSectionCards('## Q #anki-section\n\n## Next\nPrivate', expressions), /Add an answer/)
    assert.throws(() => readSectionCards('## Q #anki-section\nID: -12\nA', expressions), /Invalid ID/)
    assert.throws(() => readSectionCards('## Q #anki-section\nA\nID: 123', expressions), /linked card/)
    assert.throws(() => readSectionCards('## Q #anki-section\nA', { A: '@section', B: '@section' }), /one note type/)
    await assert.rejects(scan('# Whole #anki-page\n\n## Q #anki-section\nA').then(result => {
        // Enable the dedicated page model as well, just as an existing configured vault would.
        result.custom_regexps = { ...expressions, Basic: '@page' }
        return result.scanFile()
    }), /whole-page/)
})

test('the first marked heading after a BOM keeps its offset and a mixed line ending never removes answer text', async () => {
    const { readSectionCards } = (await modules)['section-cards']
    for (const [headingEnd, markerEnd] of [['\r\n', '\n'], ['\n', '\r\n']]) {
        const text = '\uFEFF## Capital? #anki-section' + headingEnd + '<!--ID: 321-->' + markerEnd + 'Vienna'
        const [section] = readSectionCards(text, expressions)
        assert.ok(section)
        assert.equal(section.id, 321)
        assert.equal(section.idLocation, 'heading')
        assert.equal(section.back, 'Vienna')
        assert.equal(text.slice(section.frontSpan.start, section.frontSpan.end), 'Capital?')
        assert.equal(text.slice(section.backStart, section.backEnd), 'Vienna')
    }
})

test('raw HTML examples do not start sections or cut a real answer short', async () => {
    const { readSectionCards } = (await modules)['section-cards']
    const sample = '<pre>\n## Example #anki-section\nDemonstration\n</pre>'
    const text = '## Real #anki-section\nAnswer\n' + sample + '\nContinuation\n## `private()`\nAppendix'
    const cards = readSectionCards(text, expressions)
    assert.deepEqual(Array.from(cards, s => [s.front, s.back]), [['Real', 'Answer\n' + sample + '\nContinuation']])
})

test('a marked example in the private appendix does not disable whole-page export', async () => {
    const text = '# Main #anki-page\nPublic answer\n<!--rudonium-answer-end-->\n## Local #anki-section\nPersonal'
    const result = await scan(text)
    result.custom_regexps = { ...expressions, Basic: '@page' }
    result.data.fields_dict.Basic = ['Question', 'Answer']
    await result.scanFile()
    assert.deepEqual(Array.from(result.all_notes_to_add, n => Object.values(n.fields)), [['Main', 'Public answer']])
})

test('a custom suspension directive and tag override stay outside the fields of a linked section', async () => {
    const { readSectionCards } = (await modules)['section-cards']
    const syntax = { 'Suspend Line': 'ПАУЗА' }
    const text = ['## Q #anki-section', 'ПАУЗА_2', '<!--ID: 78-->',
        '<!-- anki-bidirectional-tags: {"add":["study"],"remove":[]} -->', 'Answer'].join('\r\n')
    const [section] = readSectionCards(text, expressions, undefined, syntax)
    assert.equal(section.id, 78)
    assert.equal(section.back, 'Answer')
    assert.equal(text.slice(section.idStart, section.idEnd), '<!--ID: 78-->')
    const standalone = '## Q #anki-section\nПАУЗА\nNo link yet'
    assert.equal(readSectionCards(standalone, expressions, undefined, syntax)[0].back, 'ПАУЗА\nNo link yet')
})

test('a horizontal rule at the start of a section answer cannot hide a foreign ID as YAML', async () => {
    const { readSectionCards } = (await modules)['section-cards']
    const text = ['## Real #anki-section', 'ID: 31', '', '---', '', 'Other record', 'ID: 42', ''].join('\n')
    assert.throws(() => readSectionCards(text, expressions), /linked card/)
    const example = text.replace('Other record\nID: 42', '```md\nID: 42\n```')
    assert.equal(readSectionCards(example, expressions)[0].id, 31)
})

test('writing a plain ID above a thematic break keeps the same section on the next export', async () => {
    const text = '## Question #anki-section\n---\nPublic answer'
    const first = await scan(text, [], false)
    first.note_ids = [31]
    first.writeIDs()
    assert.equal(first.file, '## Question #anki-section\nID: 31\n---\nPublic answer')
    const next = await scan(first.file, [31], false)
    assert.equal(next.all_notes_to_add.length, 0)
    assert.deepEqual(Array.from(next.notes_to_edit, edit => [edit.identifier, edit.note.fields.Answer]), [[31, '---\nPublic answer']])
})

test('preview and export honor vault-specific inline ID ownership inside a section', async () => {
    const { parsePortableMarkdown, cardAtOffset } = (await modules)['portable-parser']
    const syntax = { 'Begin Inline Note': 'НАЧАЛО', 'End Inline Note': 'КОНЕЦ', 'Suspend Line': 'ПАУЗА' }
    const never = /(?!)()/gm
    const data = { custom_regexps: expressions, template: { modelName: '', fields: {}, tags: [], deckName: 'Study', options: {} },
        folder_tags: {}, folder_decks: {}, fields_dict: { Geography: ['Question', 'Answer'] }, comment: true,
        NOTE_REGEXP: never, INLINE_REGEXP: never, EMPTY_REGEXP: never, DECK_REGEXP: never, TAG_REGEXP: never, FROZEN_REGEXP: never }
    const parse = (text, preview) => parsePortableMarkdown({metadataCache: {getCache: () => ({})}},
        data, { path: 'Regions.md' }, text, [31, 42], { syntax, preview })
    const heading = '## First #anki-section\r\nПАУЗА\r\nID: 31\r\n'
    const other = '\r\n## Second #anki-section\r\nID: 42\r\nSecond answer'
    const embedded = 'НАЧАЛО [Geography] Question: other КОНЕЦ ID: 72'
    for (const preview of [true, false]) {
        await assert.rejects(parse(heading + embedded + other, preview), /linked card/)
        const literal = '```md\r\n' + embedded + '\r\n```'
        const text = heading + literal + other
        const result = await parse(text, preview)
        assert.deepEqual(Array.from(result.notes_to_edit, edit => [edit.identifier, edit.note.fields.Answer]),
            [[31, literal.replaceAll('\r\n', '\n')], [42, 'Second answer']])
        if (preview) {
            for (const part of ['ПАУЗА', 'ID: 31', embedded]) assert.equal(cardAtOffset(result, text, text.indexOf(part)).identifier, 31)
            assert.equal(cardAtOffset(result, text, text.indexOf('ID: 42')).identifier, 42)
        }
    }
})

test('Anki return edits change only the chosen heading and body and retain both ID markers', async () => {
    const { readSectionCards, linkedSectionBlock } = (await modules)['section-cards']
    const { applyMarkdownPatches, planExplicitBlockPatches } = (await modules)['bidirectional-markdown']
    const text = '## One #anki-section\r\nID: 21\r\nOriginal\r\n\r\n## Two #anki-section\r\n<!--ID: 23-->\r\nUntouched'
    const [a] = readSectionCards(text, expressions)
    const block = linkedSectionBlock(a, ['Question','Answer'])
    const next = applyMarkdownPatches(text, planExplicitBlockPatches(text, block, { Front: 'Renamed', Back: 'New\n\nparagraph' }))
    assert.equal(next, text.replace('One','Renamed').replace('Original','New\r\n\r\nparagraph'))
    assert.throws(() => planExplicitBlockPatches(text, block, { Back: 'Answer\n## Next' }), /boundary/)
    assert.deepEqual(Array.from(readSectionCards(next, expressions), card => card.id), [21,23])
})
