// SPDX-License-Identifier: GPL-3.0-only
'use strict'
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const { load } = require('./benchmark/migration-modules.cjs')
const overlay = require('../Build/overlay-source.cjs')
const file = readFileSync(overlay.file('file.ts'), 'utf8').replace(/import \* as AnkiConnect from '.\/anki'/u, '')
const modules = load(['file', 'note', 'constants', 'card-format-presets', 'section-cards', 'page-card', 'anki-id-marker',
    'card-preview-metadata', 'duplicate-markers', 'markdown-pipeline', 'card-export-diagnostics', 'bidirectional-blocks',
    'linked-bullets', 'wizard-card-ownership', 'custom-regexp-worker', 'study-rules', 'note-type-rules', 'study-guard',
    'delimited-rule', 'duplicate-preflight', 'anki-transport', 'anki'], {
    FormatConverter: class {
        format(value) { return value === '![[Дом.png]]' ? '<img src="Дом.png" alt="Дом.png">' : value }
        format_note_with_frozen_fields() {}
    }
}, { file, anki: 'export {}' })
const names = { 'Cloze-переименован': ['Вопрос', 'Ответ'], Перевод: ['Слово', 'Перевод'], Текст: ['Текст', 'Ещё'],
    Изображение: ['Маски', 'Фото', 'Подпись', 'Источник'] }
const ids = [1795150951806, 1795150951807, 1795150951808, 1795150951809]
const mask = '{{c1::image-occlusion:rect:left=.1:top=.2:width=.3:height=.4}}'
async function scan(text, extra = {}) {
    const mods = await modules
    const { studyExpression } = mods['study-rules']
    const expressions = Object.fromEntries(Object.keys(names).map((name, i) =>
        [name,studyExpression(['basic','reverse','cloze','image'][i], { curly: true, highlights: true })]))
    Object.assign(expressions,extra)
    const never = /(?!)()/gm
    const data = { custom_regexps: expressions, template: { modelName: '', fields: {}, tags: [], deckName: 'Knowledge', options: {} },
        fields_dict: { ...names, Older: ['A', 'B'] }, EXISTING_IDS: ids, comment: true,
        NOTE_REGEXP: never, INLINE_REGEXP: never, EMPTY_REGEXP: never, DECK_REGEXP: never, TAG_REGEXP: never, FROZEN_REGEXP: never }
    const parsed = new mods.file.AllFile(text, 'Словарь.md', '', data, {})
    parsed.previewCandidates = []; parsed.auditNoteRanges = []
    await parsed.scanFile()
    return {parsed, expressions}
}

test('Four starter rows in one document survive real worker, ID insertion, scan and reverse-reader discovery', async () => {
    const lines = ['---', 'label: пропустить :: YAML', '---', 'Текст заметки', 'Сколько? :: Пять', 'Дом ::: Haus',
        '@cloze {Вена} — {{c1::столица}} ==Австрии==. || Европа', '@image ' + mask + ' ![[Дом.png]]', 'Конец']
    const {parsed, expressions} = await scan(lines.join('\n'))
    const records = parsed.all_notes_to_add
    assert.deepEqual(Array.from(records, x => x.modelName), Object.keys(names))
    assert.deepEqual(Object.values(records[0].fields), ['Сколько?', 'Пять'])
    assert.deepEqual(Object.values(records[1].fields), ['Дом', 'Haus'])
    assert.deepEqual(Object.values(records[2].fields), ['{{c2::Вена}} — {{c1::столица}} {{c3::Австрии}}.', 'Европа'])
    assert.match(records[3].fields.Фото, /<img src="Дом.png"/u)
    parsed.note_ids = [...ids]
    parsed.writeIDs()
    const { parsed: second } = await scan(parsed.file)
    assert.equal(second.all_notes_to_add.length, 0)
    assert.deepEqual(Array.from(second.notes_to_edit, x => x.identifier), ids)
    const mods = await modules
    const { presetReaders, findPresetBlocks } = mods['page-card']
    const blocks = findPresetBlocks(parsed.file, presetReaders(expressions, names), mods['duplicate-markers'].findIdMarkers(parsed.file))
    assert.deepEqual(Array.from(blocks,x=>x.id).sort(), ids)
    assert.equal(parsed.file.replace(/\n<!--ID: \d+\s*-->/gu,''),lines.join('\n'))
})

test('Unmarked highlights, examples, inline code, Markdown literals and invalid media cannot create records', async () => {
    const text = ['{обычный текст}', '==выделение==', '~~~', 'Пример :: Код', '~~~',
        '`Термин :: Значение`', '<!--Термин :: Значение-->', '$x :: y$', 'Термин ::: Перевод'].join('\n')
    assert.deepEqual(Array.from((await scan(text)).parsed.all_notes_to_add, x=>x.modelName), ['Перевод'])
    await assert.rejects(scan('@image ' + mask + ' ![[lost.png]]'), /local image/u)
    await assert.rejects(scan('@image ' + mask + ' ![[..\/outside.png]]'), /invalid card/u)
    await assert.rejects(scan('A :: B ::: C'), /invalid card|Two Anki models/u)
})

test('Separators and cloze groups are reversible only for unambiguous rows', async () => {
    const { studyRule, studyExpression, readStudyRow, formatStudyRow, validStudyCloze } = (await modules)['study-rules']
    for (const separator of ['=>','<>','??','→','...','+','**']) {
        const rule = studyRule(studyExpression('basic', { separator }))
        const line = formatStudyRow(rule, 'A', 'B')
        assert.deepEqual(Array.from(readStudyRow(rule,line)), ['A','B'])
    }
    const valid = '{{c3::Вена::город}} и {{c3::Грац}}'
    assert.ok(validStudyCloze(valid))
    for (const x of ['{{c0::0}}', '{{c1:: }}', '{{c1::x}}}', '{{c1::{{c2::x}}}}', '{{c1::x::}}',mask])
        assert.equal(validStudyCloze(x),false)
    for (const separator of ['','||','==',':',' ','x']) assert.throws(()=>studyExpression('basic',{separator}))
})

test('RemNote and wizard syntax cannot silently replace a bound basic rule in either order', async () => {
    const mods = await modules
    const { ruleProblem } = mods['note-type-rules']
    const { remNoteExpression } = mods['card-format-presets']
    const basic = mods['study-rules'].studyExpression('basic')
    const fields = { First: ['A','B'], Other: ['C','D'] }
    for (const other of [remNoteExpression,mods['delimited-rule'].delimitedRule(2,'::')]) {
        for (const [from,to] of [[basic,other],[other,basic]]) {
            assert.match(ruleProblem({CUSTOM_REGEXPS:{First:from}}, fields,
                {model:'Other',expression:to,file:'',context:''}, en=>en), /already handles/u)
        }
    }
})

test('Pinned schema validates model identity, field order, profile and templates using only reads', async () => {
    let id = 19, fields = ['Front','Back'], front = '{{Front}}', profile = 'QA'
    const calls = []
    const mods = await load(['study-guard','study-rules'], {
        uiFor: ()=>en=>en,
        checkPinnedAnkiProfile: async expected=>assert.equal(expected,profile),
        auditRead: async action=>{
            calls.push(action)
            if (action==='modelFieldNames') return fields
            if (action==='modelNamesAndIds') return { Basic:id }
            if (action==='multi') return [{error:null,result:{Card:{Front:front,Back:'{{Back}}'}}}]
            throw Error(action)
        }
    })
    const plugin = { fields_dict: { Basic: [...fields] }, settings: { ACTIVE_SETUP_PROFILE:profile,
        CUSTOM_REGEXPS:{Basic:mods['study-rules'].studyExpression('basic')},STUDY_BINDINGS:{Basic:{kind:'basic',id,fields:[...fields]}} } }
    const check = () => mods['study-guard'].verifyStudyBindings(plugin,profile)
    await check()
    assert.deepEqual(calls,['modelFieldNames','modelNamesAndIds','multi'])
    id++; await assert.rejects(check(),/refresh/u); id--
    fields.reverse(); await assert.rejects(check(),/refresh/u); fields.reverse()
    front = '{{type:Front}}'; await assert.rejects(check(),/refresh/u)
    profile = 'Elsewhere'; await assert.rejects(check(),/profile/u)
    calls.length=0
    plugin.settings.CUSTOM_REGEXPS.Basic = ''
    await check()
    assert.equal(calls.length,0)
})
test('Worker overlaps with arbitrary custom expressions stop the export before an ID can be assigned', async () => {
    await assert.rejects(scan('Вена :: Wien',{Older:'^(.+?) :: (.+)$'}), /Two Anki models match line 1.*Older/u)
    await assert.rejects(scan('Вена ::: Wien',{Older:'(ена) ::: (Wien)'}), /Two Anki models match line 1.*Older/u)
    await assert.rejects(scan('Слово :: перевод => значение', {Older:'^(.+?) => (.+)$'}), /Two Anki models/u)
    const good = await scan('Вена :: Wien\nРаздел => Словарь', {Older:'^(.+?) => (.+)$'})
    assert.equal(good.parsed.all_notes_to_add.length,2)
})

test('Model IDs have a single owner and colliding separator assignments are rejected independently of order', async () => {
    const mods = await modules
    const { ruleSetProblem } = mods['note-type-rules']
    const { studyExpression } = mods['study-rules']
    const { delimitedRule } = mods['delimited-rule']
    const t = (en,ru)=>ru
    const basic = studyExpression('basic')
    const reverse = studyExpression('reverse')
    const fields = ['Вопрос','Ответ']
    const rules = { A: basic, B: reverse }
    assert.equal(ruleSetProblem({ CUSTOM_REGEXPS: rules }, t),'')
    for (const expr of [studyExpression('reverse',{separator:'::'}),delimitedRule(2,'::'),'^(.+?)::(.+)$']) {
        for (const order of [{A:basic,B:expr},{B:expr,A:basic}]) {
            const reason = ruleSetProblem({CUSTOM_REGEXPS:order}, t)
            for (const token of ['::','A','B']) assert.ok(reason.includes(token), reason)
        }
    }
    assert.match(ruleSetProblem({CUSTOM_REGEXPS:rules,STUDY_BINDINGS:{A:{id:123,fields,kind:'basic'},B:{id:123,fields,kind:'reverse'}}},t), /один тип Anki/u)
    assert.match(ruleSetProblem({CUSTOM_REGEXPS:rules,NOTE_TYPE_RULE_MODELS:['A','A']},t), /Изменить/u)
    assert.equal(ruleSetProblem({CUSTOM_REGEXPS:{A:basic,B:delimitedRule(2,'::',false,{marker:'-',spaced:true})}},t),'')
    assert.equal(ruleSetProblem({CUSTOM_REGEXPS:{A:basic},INACTIVE_CUSTOM_REGEXPS:{B:basic}},t),'')
})

test('An existing ID after a separate Tags line is retained and exports never add blank lines or alter CRLF',async()=>{
    for(const eol of ['\n','\r\n']){
        const before = ['Строка','Один ::: Eins','Tags: history','Дальше'].join(eol)
        const {parsed} = await scan(before)
        assert.equal(parsed.all_notes_to_add.length,1)
        assert.ok(parsed.all_notes_to_add[0].tags.includes('history'))
        parsed.note_ids = [ids[0]]
        parsed.writeIDs()
        assert.equal(parsed.file,before.replace('history','history'+eol+'<!--ID: '+ids[0]+'-->'))
        const next = await scan(parsed.file)
        assert.equal(next.parsed.all_notes_to_add.length,0)
        assert.deepEqual(Array.from(next.parsed.notes_to_edit,n=>n.identifier),[ids[0]])
    }
})

test('A two-field custom pattern cannot hide multiple literal separators for the same note type',async()=>{
    const { ruleSetProblem } = (await modules)['note-type-rules']
    const check = value => ruleSetProblem({ CUSTOM_REGEXPS: { Basic:value } }, (en,ru)=>ru)
    for (const expression of ['^(.+?) (?:::|=>) (.+)$', '^(.+?)\\s*(?:::|:::)\\s*(.+)$']) {
        assert.match(check(expression),/Basic.*один разделитель/u)
    }
    assert.equal(check('^((?:Q|A).+?) :: (.+)$'),'')
    assert.equal(check('^(.+?) :: (.+)$'),'')
})
