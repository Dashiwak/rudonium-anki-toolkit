// SPDX-License-Identifier: GPL-3.0-only
'use strict'
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const { load } = require('./benchmark/migration-modules.cjs')
const overlay = require('../Build/overlay-source.cjs')

// Run the file scanner and its real worker. Keep the fixture independent of the desktop renderer.
const file = readFileSync(overlay.file('file.ts'), 'utf8').replace(/import \* as AnkiConnect from '.\/anki'/u, '')
const modules = load(['file', 'note', 'constants', 'card-format-presets', 'section-cards', 'page-card', 'anki-id-marker',
    'card-preview-metadata', 'duplicate-markers', 'markdown-pipeline', 'card-export-diagnostics', 'bidirectional-blocks',
    'linked-bullets', 'wizard-card-ownership', 'custom-regexp-worker', 'delimited-rule', 'duplicate-preflight', 'anki-transport', 'anki'],
    { FormatConverter: class { format(value) { return value } format_note_with_frozen_fields() {} } }, { file, anki: 'export {}' })
const id = 1780035605752
const front = 'Какой тег?', answer = 'Город'
const example = 'Например, `вена/альзергрунд` превращается в `вена::альзергрунд` и добавляется к тегам.'

async function scan(path, text, expression, preview) {
    const { AllFile } = (await modules).file
    const never = /(?!)()/gm
    const data = { custom_regexps: { Knowledge: expression }, template: { modelName: '', fields: {}, tags: [], deckName: 'Knowledge', options: {} },
        fields_dict: { Knowledge: ['Front', 'Back'] }, EXISTING_IDS: [id],
        NOTE_REGEXP: never, INLINE_REGEXP: never, EMPTY_REGEXP: never, DECK_REGEXP: never, TAG_REGEXP: never, FROZEN_REGEXP: never }
    const parsed = new AllFile(text, path, '', data, {})
    if (preview) { parsed.previewCandidates = []; parsed.auditNoteRanges = [] }
    await parsed.scanFile()
    return parsed
}

test('documentation examples leave no export or duplicate candidates, while actual cards in the same file remain eligible', async () => {
    const mods = await modules
    const { remNoteExpression, knowledgeBulletExpression } = mods['card-format-presets']
    const { delimitedRule } = mods['delimited-rule']
    for (const expression of [remNoteExpression, knowledgeBulletExpression, delimitedRule(2, '::'), '^(.+?)::(.+)$']) {
        const lines = ['---', 'tags: вена::альзергрунд', '---', '# История доработок Export to Anki', example, '- ' + example,
            '## Примеры', '```md', '- Пример :: В кавычках', '```', '- Комментарий <!-- front :: back -->.',
            '- Пример <code>вена::альзергрунд</code>.', '- Ссылка [[вена::альзергрунд]].', '- Формула $x::y$.',
            '- Пример %% не :: карточка %%.', 'Пример [имени](example/вена::центр).',
            '- ' + front + ' :: ' + answer, '- Что делает `trim()`? :: Удаляет пробелы']
        const text = lines.join('\r\n')
        for (const preview of [false, true]) {
            const parsed = await scan('Core/Plugins/v9/Build/CHANGELOG-ru.md', text, expression, preview)
            assert.equal(parsed.all_notes_to_add.length, 2, JSON.stringify(parsed.all_notes_to_add))
            assert.ok(parsed.all_notes_to_add.every(x => /Какой тег|Что делает/u.test(x.fields.Front)))
            if (preview) assert.deepEqual(Array.from(parsed.previewCandidates, c => text.slice(c.start, c.end).replace(/\r$/u, '')), lines.slice(-2))
        }
        const older = await scan('Core/Plugins/v8/Build/CHANGELOG-ru.md', lines.slice(0, -2).join('\n'), expression, true)
        assert.equal(older.all_notes_to_add.length, 0)
    }
})

test('reverse field edits and the linked-bullet reader require an active delimiter alongside a real ID', async () => {
    const mods = await modules
    const { remNoteExpression, knowledgeBulletExpression } = mods['card-format-presets']
    const { presetReaders, findPresetBlocks } = mods['page-card']
    for (const expression of [remNoteExpression, knowledgeBulletExpression, mods['delimited-rule'].delimitedRule(2, '::')]) {
        const examples = ['- Пример `вена :: альзергрунд` в тексте', '- Строка <code>Q :: A</code>', '- Пример <!-- Q :: A -->']
        const actual = '- Столица? :: Вена'
        const text = ['## Cards', ...[...examples, actual].flatMap((q, i) => [q, '<!--ID: ' + (id + i) + '-->'])].join('\n')
        const markers = mods['duplicate-markers'].findIdMarkers(text)
        const blocks = findPresetBlocks(text, presetReaders({Knowledge:expression}), markers)
        assert.deepEqual(Array.from(blocks, x => x.id), [id + examples.length])
        assert.deepEqual(Array.from(mods['linked-bullets'].findLinkedBullets(text), x => x.id), [id + examples.length])
    }
})


test('genuine first-field duplicates preserve both paths and line numbers after skipping documentation', async () => {
    const mods = await modules
    const expression = mods['card-format-presets'].remNoteExpression
    const paths = ['v8/Build/CHANGELOG-ru.md', 'v9/Build/CHANGELOG-ru.md']
    const checker = new mods['duplicate-preflight'].DuplicatePreflight()
    const targets = []
    for (const [i, path] of paths.entries()) {
        const source = [example, '', ...Array(i).fill(''), '- ' + front + ' :: ' + answer].join('\n')
        const parsed = await scan(path, source, expression, true)
        for (const {start, note} of parsed.previewCandidates) {
            targets.push({note, firstField: 'Front', source: {path, line: source.slice(0, start).split('\n').length,
                modelName: note.modelName, deckName: note.deckName}})
        }
    }
    const findings = await checker.check(targets, ['Front'], async (action, {notes}) => {
        assert.equal(action, 'canAddNotesWithErrorDetail')
        return notes.map(() => ({canAdd: true}))
    })
    assert.equal(targets.length, 2)
    assert.equal(findings.size, 1)
    assert.equal(findings.get(targets[1]).otherSource.path, paths[0])
    assert.equal(findings.get(targets[1]).otherSource.line, 3)
    assert.equal(targets[1].source.path, paths[1])
    assert.equal(targets[1].source.line, 4)
})

test('an existing ID beside an inline example stays untouched and does not stop the next real export', async () => {
    const mods = await modules
    const types = mods['card-format-presets']
    const settings = [types.knowledgeBulletExpression, types.remNoteExpression, mods['delimited-rule'].delimitedRule(2, '::'), '^(.+?)::(.+)$']
    for (const expression of settings) {
        const source = [example, '<!--ID: ' + id + '-->', '```markdown', '- Литерал :: Пример', '```', '- Вопрос :: Ответ'].join('\r\n')
        const parsed = await scan('Instructions.md', source, expression, true)
        assert.equal(parsed.notes_to_edit.length, 0)
        assert.equal(parsed.notes_to_delete.length, 0)
        assert.equal(parsed.all_notes_to_add.length, 1)
        assert.equal(parsed.previewCandidates[0].start, source.indexOf('- Вопрос'))
        parsed.note_ids = [id + 1]
        parsed.writeIDs()
        assert.equal(parsed.file.slice(0, source.length), source)
        assert.ok(parsed.file.slice(source.length).includes(String(id + 1)))
    }
})

test('new Knowledge notes require exactly one space after the hyphen and spaced delimiters; known links and other formats keep their own grammar', async () => {
    const {knowledgeBulletExpression, remNoteExpression} = (await modules)['card-format-presets']
    const source = ['Без дефиса :: Ответ', '* Звёздочка :: Ответ', '-  Два пробела :: Ответ',
        '- Без пробела::Ответ ::B=de_DE', '- Через пробелы :: Ответ', '- Когда? :: 2026-12-03', '- Уже связано:: Ответ ::B=de_DE', '<!--ID: ' + id + '-->'].join('\n')
    const study = await scan('Rules.md', source, knowledgeBulletExpression, true)
    assert.deepEqual(Array.from(study.all_notes_to_add, n => n.fields.Front), ['Через пробелы', 'Когда?'])
    assert.deepEqual(Array.from(study.notes_to_edit, x => [x.identifier, x.note.fields.Front]), [[id,'Уже связано']])
    const rem = await scan('Study.md', 'perro::dog', remNoteExpression, true)
    assert.deepEqual(Array.from(rem.all_notes_to_add, n => [n.fields.Front, n.fields.Back]), [['perro', 'dog']])
})

test('inferred Khokhloma format exports only real list cards and preserves front, back and linked IDs', async () => {
    const mods = await modules
    const { cardSeparatorVisible } = (await load(['id-marker-literals'], {}))['id-marker-literals']
    const { inferDelimitedFormat, delimitedRule, formattedWizardSample, readDelimitedRule } = mods['delimited-rule']
    const question = 'Какую роспись напоминают красные ягоды и золотые листья?'
    const sample = '- ' + question + ' :: Хохлома'
    const { format } = inferDelimitedFormat(sample, 2, cardSeparatorVisible(sample))
    const rule = delimitedRule(format.count, format.separator, format.multiline, format.line)
    assert.equal(formattedWizardSample(readDelimitedRule(rule), [question, 'Хохлома']), sample)
    const source = [question + ' :: Хохлома', '-  Два пробела :: Ответ', '* Иной список :: Ответ',
        '- Пример `вопрос :: ответ` в справке.', '~~~md', sample, '~~~', '- Нет пробелов::Ответ', sample,
        '<!--ID: ' + id + '-->', '- Второй вопрос :: Второй ответ'].join('\r\n')
    for (const preview of [true, false]) {
        const parsed = await scan('Хохлома.md', source, rule, preview)
        assert.deepEqual(Array.from(parsed.all_notes_to_add, n => [n.fields.Front, n.fields.Back]), [['Второй вопрос', 'Второй ответ']])
        assert.deepEqual(Array.from(parsed.notes_to_edit, n => [n.identifier, n.note.fields.Front, n.note.fields.Back]), [[id, question, 'Хохлома']])
    }
})
