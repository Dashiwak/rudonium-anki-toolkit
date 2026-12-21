// SPDX-License-Identifier: GPL-3.0-only
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { load } = require('./benchmark/migration-modules.cjs')

const basic = { Basic:['Front','Back'] }
const original = { CUSTOM_REGEXPS:{ Basic:'' },FILE_LINK_FIELDS:{Basic:'Front'},CONTEXT_FIELDS:{Basic:'Front'} }
const plain = a=>JSON.parse(JSON.stringify(a))
const t = en=>en

test('transfer and sync reject ambiguous or nonnumeric model IDs', async () => {
    let response = { Basic: 103 }
    const host = { uiFor: () => t, checkPinnedAnkiProfile() {}, auditRead: action =>
        action === 'modelNamesAndIds' ? response : [{ error: null, result: basic.Basic }] }
    const { 'study-guard': guard, 'note-type-refresh': refresh } = await load(['study-guard', 'note-type-refresh'], host)
    const settings = refresh.transferDraft(original, basic, basic, response, true)
    const sync = () => guard.verifyStudyBindings({ settings, fields_dict: basic }, 'Vocabulary')
    assert.deepEqual(plain(await refresh.transferModelIds()), response)
    await sync()
    for (response of [null, [], { Basic: '103' }, { Basic: -1 }, { Basic: 1.5 }, { Basic: 2 ** 54 },
        { Basic: 103, Other: 103 }, { Basic: 103, Other: null }]) {
        assert.deepEqual(plain(await refresh.transferModelIds()), {})
        await assert.rejects(sync, /Basic/)
    }
})

test('transferred rules require one valid indexed field reply per model, with legacy fallback', async () => {
    const row = { error: null, result: basic.Basic }
    let batch = [row], single = basic.Basic
    const host = { uiFor: () => t, checkPinnedAnkiProfile() {}, auditRead: action => {
        if (action === 'modelFieldNames') return single
        assert.equal(action, 'multi')
        if (batch instanceof Error) throw batch
        return batch
    } }
    const { 'study-guard': guard, 'note-type-refresh': refresh } = await load(['study-guard', 'note-type-refresh'], host)
    const settings = refresh.transferDraft(original, basic, basic, {}, true)
    const sync = () => guard.verifyStudyBindings({ settings, fields_dict: basic }, 'Vocabulary')
    await sync()
    for (batch of [null, {}, [], [null], ['bad'], [row, row], [{ result: basic.Basic }], [{ error: null }],
        [{ error: 'bad', result: basic.Basic }], [{ error: null, result: ['Front', 2] }]]) {
        await assert.rejects(sync, /Basic/)
    }
    batch = new Error('unsupported action')
    await sync()
    single = ['Front', false]
    await assert.rejects(sync, /Basic/)
})

test('transfer never restores an old expression by name after fields change or an ID is recycled',async()=>{
    const {'note-type-refresh':refresh,'note-type-rules':rules}=await load(['note-type-refresh','note-type-rules'],{uiFor:()=>t})
    const before = structuredClone(original)
    const imported = refresh.transferDraft(before,basic,basic,{Basic:27},true)
    assert.deepEqual(before,original)
    assert.deepEqual(plain(rules.configuredModels(imported,basic)),['Basic'])
    assert.equal(imported.RULE_TRANSFER.bound.Basic.id,27)
    for (const [changed,ids] of [[basic,{Basic:34}],[{Basic:['Back','Front']},{Basic:27}],[{},{}]]) {
        const held = refresh.transferDraft(imported,basic,changed,ids,false)
        assert.equal(held.RULE_TRANSFER.held.length,1)
        assert.equal(held.RULE_TRANSFER.held[0].model,'Basic')
        assert.equal(held.RULE_TRANSFER.held[0].id,27)
        assert.equal(held.RULE_TRANSFER.held[0].file,'Front')
        assert.equal(held.RULE_TRANSFER.held[0].context,'Front')
        assert.equal(held.RULE_TRANSFER.held[0].expression,'')
        const reload = refresh.transferDraft(plain(held),changed,basic,{Basic:27},false)
        assert.deepEqual(plain(rules.configuredModels(reload,basic)),[])
        assert.equal(reload.RULE_TRANSFER.held.length,1)
    }
})

test('an authored expression and a same-name dormant rule survive editing and rollback separately',async()=>{
    const {'note-type-refresh':refresh,'note-type-rules':rules}=await load(['note-type-refresh','note-type-rules'],{uiFor:()=>t})
    const pattern = '^(.+?) => (.+)$'
    const source = {...original,CUSTOM_REGEXPS:{Basic:'^(.+?) :: (.+)$'},INACTIVE_CUSTOM_REGEXPS:{Basic:pattern}}
    const draft = refresh.transferDraft(source,basic,basic,{Basic:37},true)
    const next = rules.withRule(draft,{...rules.readRule(draft,'Basic'),name:'Word'})
    const restored = refresh.updatedChoices(next,['Basic'],basic)
    assert.equal(restored.CUSTOM_REGEXPS.Basic,source.CUSTOM_REGEXPS.Basic)
    assert.equal(restored.INACTIVE_CUSTOM_REGEXPS.Basic,pattern)
    assert.equal(next.RULE_TRANSFER.held[0].expression,pattern)
    const previous = structuredClone(source)
    const undo = rules.applyRuleSettings(source,next)
    undo()
    assert.deepEqual(source,previous)
})

test('a sync verifies imported model identity and ordered fields before writing',async()=>{
    let id=103, names=['Front','Back'], requests=0
    const host={uiFor:()=>t,checkPinnedAnkiProfile:()=>{},auditRead:(action,params)=>{
        requests++
        if(action==='modelNamesAndIds')return { Basic:id }
        assert.equal(action,'multi')
        assert.equal(params.actions[0].params.modelName,'Basic')
        return [{error:null,result:names}]
    }}
    const {'study-guard':guard,'note-type-refresh':refresh}=await load(['study-guard','note-type-refresh'],host)
    const settings = { ...refresh.transferDraft(original,basic,basic,{Basic:id},true), ACTIVE_SETUP_PROFILE:'Vocabulary' }
    const plugin={settings,fields_dict:basic}
    const run=()=>guard.verifyStudyBindings(plugin,'Vocabulary')
    settings.UPSTREAM_REVIEW_PENDING=true
    await assert.rejects(run,/refresh/)
    assert.equal(requests,0)
    settings.UPSTREAM_REVIEW_PENDING=false
    await run()
    id=120
    await assert.rejects(run,/Basic/)
    id=103
    names=['Back','Front']
    await assert.rejects(run,/Basic/)
})

test('refresh keeps disabled rules disabled across deletion, name reuse and repeated refresh',async()=>{
    let present=true, id=1, writes=0
    const host={uiFor:()=>t,checkPinnedAnkiProfile:()=>{},readActiveAnkiProfile:()=> 'Vocabulary',
        expectedAnkiProfile:()=> 'Vocabulary',withFastScanReadLock:(_p,task)=>task(),savePluginDataInOrder:(_p,task)=>task(),
        auditRead:(action,params)=>{
            if (action==='modelNamesAndIds')return {Basic:id}
            if (action==='modelNames')return present?['Basic','Other']:['Other']
            if (action==='multi')return params.actions.map(()=>({error:null,result:['Front','Back']}))
            assert.fail(action)
        }}
    const {'note-type-refresh':refresh}=await load(['note-type-refresh','note-type-rules'],host)
    const custom = '^(.+?) :: (.+)$'
    const settings = {...refresh.transferDraft({...original,CUSTOM_REGEXPS:{Basic:custom}},basic,basic,{Basic:id},true),
        ACTIVE_SETUP_PROFILE:'Vocabulary'}
    const plugin={settings,note_types:['Basic'],fields_dict:basic,saveData:async()=>{writes++}}
    present=false
    await refresh.refreshNoteTypes(plugin)
    assert.equal(settings.INACTIVE_CUSTOM_REGEXPS.Basic,custom)
    assert.equal(settings.RULE_TRANSFER.held.length,1)
    id=2
    present=true
    await refresh.refreshNoteTypes(plugin)
    assert.equal(settings.CUSTOM_REGEXPS.Basic,'')
    assert.equal(settings.INACTIVE_CUSTOM_REGEXPS.Basic,custom)
    assert.equal(settings.RULE_TRANSFER.held[0].id,1)
    await refresh.refreshNoteTypes(plugin)
    assert.equal(writes,2)
})
