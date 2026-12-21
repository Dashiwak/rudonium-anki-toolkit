// SPDX-License-Identifier: GPL-3.0-only
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { load } = require('./benchmark/migration-modules.cjs')

const fields = ['Вопрос', 'Ответ']
const direct = { Front: '{{Вопрос}}', Back: '{{FrontSide}}<hr>{{Ответ}}' }
const reverse = { Front: '{{Ответ}}', Back: '{{FrontSide}}<hr>{{Вопрос}}' }
const template = { 'Лицевая сторона': direct }
const plain = x => JSON.parse(JSON.stringify(x))
const detector = async auditRead => (await load(['study-detection'], { auditRead }))['study-detection']

test('model detection follows the actual sides and field order, ignoring the order and names of templates', async () => {
    const { detectStudyKind: detect } = await detector()
    assert.equal(detect(fields, template), 'basic')
    assert.equal(detect(fields, { reverse, direct }), 'reverse')
    assert.equal(detect([...fields].reverse(), template), undefined)
    assert.equal(detect(['Текст','Комментарий'], { Карта: {
        Front: '{{cloze:Текст}}', Back: '{{cloze:Текст}}<br>{{Комментарий}}' } }), 'cloze')
    const native = '{{#Название}}{{Название}}{{/Название}}<div hidden>{{cloze:Маски}}</div>' +
        '<div id="image-occlusion-container">{{Картинка}}<canvas id="image-occlusion-canvas"></canvas></div>' +
        '<script>try { anki.imageOcclusion.setup(); } catch (e) {}</script>'
    const io = { Карта: { Front: native, Back: native + '{{#Ответ}}{{Ответ}}{{/Ответ}}' } }
    assert.equal(detect(['Маски','Картинка','Название','Ответ','Примечания'], io), 'image')
    assert.equal(detect(['Маски','Картинка'], io), 'image')
    assert.equal(detect(['Картинка','Маски'], io), undefined)
})

test('typed, optional-reverse, conditional, malformed, hidden or incomplete templates are never auto-selected', async () => {
    const { detectStudyKind: detect } = await detector()
    for (const bad of [null, [], {}, { a: {} }, { a: { Front: 'abc', Back: false } },
        { direct, reverse, third: direct }, { direct, duplicate: direct }, { reverse },
        { direct, reverse: { ...reverse, Front: '{{#Ответ}}{{Ответ}}{{/Ответ}}' } },
        { a: { ...direct, Front: '{{Вопрос}}{{type:Ответ}}' } },
        { a: { ...direct, Front: '<!--{{Вопрос}}-->' } },
        { a: { ...direct, Back: '{{FrontSide}}' } },
        { a: { Front:'{{cloze:Вопрос}}', Back:'{{cloze:Вопрос}}' } },
        { a: { Front:'{{cloze:Вопрос}}{{Ответ}}', Back:'{{cloze:Вопрос}}{{Ответ}}' } },
        { a: { ...direct, Front: '{{Вопрос}}'.repeat(16000) } },
    ]) assert.equal(detect(fields, bad), undefined)
    for (const badFields of [null, {}, 'invalid', ['Вопрос', 2], ['Вопрос', null], ['Вопрос', '   '],
        ['Вопрос','Ответ','Add Reverse'], ['Вопрос','Вопрос'], ['Вопрос',''], ['Вопрос','constructor']]) {
        assert.equal(detect(badFields, template), undefined)
    }
})

test('malformed AnkiConnect rows never acquire templates or shift the next model', async () => {
    for (const row of [null, undefined, 'broken', {}, [], { error: null }, { result: template },
        { error: false, result: template }, { error: 'failed', result: template }]) {
        const api = await detector(action => action === 'modelNamesAndIds'
            ? { A: 19, B: 21 } : [row, { error: null, result: template }])
        assert.deepEqual(plain(await api.readStudyEvidence({ A: fields, B: fields })), {
            B: { kind: 'basic', fields, id: 21 },
        })
    }
})

test('active starter bindings stop at invalid field names before checking card templates', async () => {
    let response = fields, reads = 0
    const host = { uiFor: () => en => en, checkPinnedAnkiProfile() {}, auditRead: action => {
        if (action === 'modelFieldNames') return response
        reads++
        return action === 'modelNamesAndIds' ? { A: 19 } : [{ error: null, result: template }]
    } }
    const { 'study-guard': guard, 'study-rules': rules } = await load(['study-guard', 'study-rules'], host)
    const settings = { CUSTOM_REGEXPS: { A: rules.studyExpression('basic') },
        STUDY_BINDINGS: { A: { id: 19, fields, kind: 'basic' } } }
    const verify = () => guard.verifyStudyBindings({ settings, fields_dict: { A: response } }, 'Profile')
    for (response of [null, {}, [], ['A','A'], ['A', 3], ['A',' '], ['A',null], new Array(2)]) {
        await assert.rejects(verify, /refresh/)
    }
    assert.equal(reads, 0)
    response = fields
    await verify()
    assert.equal(reads, 2)
})

test('evidence reads bounded batches, tolerates an individual failure and handles unsupported older bridges', async () => {
    const models = Object.fromEntries(Array.from({ length: 35 }, (_, i) => ['Note ' + i, [...fields]]))
    const ids = Object.fromEntries(Object.keys(models).map((name, i) => [name, 123450 + i]))
    const batches = []
    const { readStudyEvidence } = await detector((action, params) => {
        if (action === 'modelNamesAndIds') return ids
        assert.equal(action, 'multi')
        batches.push(params.actions.length)
        return params.actions.map(a => {
            assert.equal(a.action, 'modelTemplates')
            assert.equal(a.version, 6)
            return a.params.modelName === 'Note 3' ? { error: 'invalid template', result: null } : { error: null, result: template }
        })
    })
    const found = await readStudyEvidence(models)
    assert.equal(Object.keys(found).length, 34)
    assert.ok(!Object.hasOwn(found,'Note 3'))
    assert.deepEqual(batches, [32,3])
    assert.deepEqual(plain(found['Note 32']), { kind: 'basic', fields, id: ids['Note 32'] })
    const legacy = await detector(action => {
        if (action === 'modelTemplates') return template
        throw new Error('unsupported action')
    })
    assert.deepEqual(plain(await legacy.readStudyEvidence({ Localized: fields })), { Localized: { kind: 'basic', fields } })
})

test('inconsistent model IDs, an incomplete batch and an aborted request cannot produce spurious matches', async () => {
    for (const ids of [null, {}, { A: 1, B: 1 }, { A: 0 }, { A: '3' }, { A: 2**55 }, { A: 12 }]) {
        const { readStudyEvidence } = await detector(action => action === 'modelNamesAndIds' ? ids : [])
        assert.deepEqual(plain(await readStudyEvidence({ A: fields })), {})
    }
    const { readStudyEvidence } = await detector(() => assert.fail('Unexpected request'))
    const controller = new AbortController()
    controller.abort()
    await assert.rejects(() => readStudyEvidence({ A: fields }, controller.signal), { name: 'AbortError' })
    await assert.rejects(() => readStudyEvidence({ A: fields }, undefined, 0), /timed out/)
})

test('a rename suggestion needs a unique exact ID, template kind and ordered fields with no existing target rule', async () => {
    const { studyRenames, rebindStudyRule } = await detector()
    const old = { id: 22, kind: 'basic', fields }
    const settings = { STUDY_BINDINGS: { A: old }, INACTIVE_CUSTOM_REGEXPS: { A:'custom' }, REGEXP_WIZARD_FIELDS: { A:fields } }
    for (const candidate of [{ ...old, id: 23 }, { ...old, kind:'reverse' }, { ...old, fields:[...fields].reverse() }]) {
        assert.equal(studyRenames(settings, { B:fields }, { B:candidate }).length, 0)
    }
    assert.equal(studyRenames(settings, { A:fields, B:fields }, { B:old }).length, 0)
    assert.equal(studyRenames({ ...settings, CUSTOM_REGEXPS:{ B:'prior' } }, { B:fields }, { B:old }).length, 0)
    assert.equal(studyRenames(settings, { B:fields, C:fields }, { B:old, C:old }).length, 0)
    assert.deepEqual(plain(studyRenames(settings, { B:fields }, { B:old })), [['A','B']])
    const result = rebindStudyRule(settings, 'A', 'B')
    assert.deepEqual(plain(result.STUDY_BINDINGS), { B:old })
    assert.deepEqual(plain(result.CUSTOM_REGEXPS), { B:'custom' })
    assert.deepEqual(plain(result.REGEXP_WIZARD_FIELDS), { B:fields })
    assert.equal(settings.INACTIVE_CUSTOM_REGEXPS.A,'custom')
})

test('refresh cannot restore an inactive rule under a recycled model name or an incompatible template', async () => {
    let ids = { A:23 }, cards = template, writes = 0
    const settings = { STUDY_BINDINGS:{ A:{ id:22, kind:'basic', fields } }, INACTIVE_CUSTOM_REGEXPS:{ A:'custom' } }
    const plugin = { settings, fields_dict:{}, note_types:[], saveData: async () => { writes++ } }
    const host = { uiFor:()=>e=>e, readActiveAnkiProfile:()=> 'A', checkPinnedAnkiProfile:()=> 'A',
        expectedAnkiProfile:()=>undefined, withFastScanReadLock:(_,op)=>op(),savePluginDataInOrder:(_,op)=>op(),
        auditRead:(action, params)=>{
            if (action === 'modelNames') return Object.keys(ids)
            if (action === 'modelNamesAndIds') return ids
            return params.actions.map(a=>({error:null,result:a.action === 'modelFieldNames' ? fields : cards}))
        } }
    const { 'note-type-refresh': api } = await load(['note-type-refresh','note-type-rules','study-detection'],host)
    await assert.rejects(()=>api.refreshNoteTypes(plugin), /model ID/)
    cards = { direct, reverse }
    ids = { A:22 }
    await assert.rejects(()=>api.refreshNoteTypes(plugin), /model ID/)
    assert.equal(writes,0)
    cards = template
    ids = { B:22 }
    const missing = await api.refreshNoteTypes(plugin)
    assert.deepEqual(plain(missing.missingStudy), ['A'])
    assert.equal(settings.CUSTOM_REGEXPS.B, '')
    assert.equal(settings.INACTIVE_CUSTOM_REGEXPS.A, 'custom')
    ids = { A:22 }
    await api.refreshNoteTypes(plugin)
    assert.equal(settings.CUSTOM_REGEXPS.A, 'custom')
    assert.equal(writes,2)
})

test('refresh defers conflicting restored separators and permits recovery once the other rule changes', async () => {
    let writes = 0
    const host = { uiFor:()=>e=>e, readActiveAnkiProfile:()=> 'A', checkPinnedAnkiProfile:()=> 'A',
        expectedAnkiProfile:()=>undefined, withFastScanReadLock:(_,op)=>op(), savePluginDataInOrder:(_,op)=>op(),
        auditRead:(action, params)=>action === 'modelNames' ? ['A','B'] :
            params.actions.map(()=>({error:null,result:fields})) }
    const { 'note-type-refresh': api, 'study-rules': study, 'delimited-rule': wizard } =
        await load(['note-type-refresh','note-type-rules','study-detection','study-rules','delimited-rule'],host)
    const basic = study.studyExpression('basic')
    const custom = wizard.delimitedRule(2,'::')
    const settings = { CUSTOM_REGEXPS:{ A:basic }, INACTIVE_CUSTOM_REGEXPS:{ B:custom } }
    const plugin = { settings, fields_dict:{}, note_types:[], saveData: async () => { writes++ } }
    const result = await api.refreshNoteTypes(plugin)
    assert.deepEqual(plain(result.conflicts), ['B'])
    assert.equal(settings.CUSTOM_REGEXPS.B, '')
    assert.equal(settings.INACTIVE_CUSTOM_REGEXPS.B, custom)
    settings.CUSTOM_REGEXPS.A = study.studyExpression('basic',{separator:'<=>'})
    await api.refreshNoteTypes(plugin)
    assert.equal(settings.CUSTOM_REGEXPS.B,custom)
    assert.ok(!settings.INACTIVE_CUSTOM_REGEXPS.B)
    settings.CUSTOM_REGEXPS.A = basic
    await assert.rejects(() => api.refreshNoteTypes(plugin), /::/)
    assert.equal(writes,2)

    settings.CUSTOM_REGEXPS = {}
    settings.INACTIVE_CUSTOM_REGEXPS = { A:basic, B:custom }
    const both = await api.refreshNoteTypes(plugin)
    assert.deepEqual(plain(both.conflicts), ['A','B'])
    assert.deepEqual(plain(settings.CUSTOM_REGEXPS), { A:'', B:'' })
    assert.deepEqual(plain(settings.INACTIVE_CUSTOM_REGEXPS), { A:basic, B:custom })
})
