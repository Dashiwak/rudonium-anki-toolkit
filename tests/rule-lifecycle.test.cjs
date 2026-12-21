// SPDX-License-Identifier: GPL-3.0-only
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { createHash } = require('node:crypto')
const { load } = require('./benchmark/migration-modules.cjs')

const syntax = { 'Begin Note':'START', 'End Note':'END', 'Begin Inline Note':'STARTI', 'End Inline Note':'ENDI',
    'Delete Note Line':'DELETE', 'Target Deck Line':'TARGET DECK', 'File Tags Line':'FILE TAGS', 'Frozen Fields Line':'FROZEN' }
class TFile {}
const first = 1796278064844
const original = '- Вопрос :: Ответ\r\n<!--ID: '+first+'-->'
class El {
    constructor(opts = {}) { this.nodes=[]; this.text=opts.text || '' }
    createEl(tag, opts) {const node=new El(opts); node.tag=tag; this.nodes.push(node); return node}
    createDiv(opts){return this.createEl('div',opts)}
    createSpan(opts){return this.createEl('span',opts)}
    all(){return [this,...this.nodes.flatMap(x=>x.all())]}
    setText(text){this.text=text}
    focus(){}
    empty(){}
}
async function fixture({ sources=[original], choice='Convert blocks', consent=true, action, scope, profile='Study', remoteResponse=null, failWrite, loseReply=false, throwSave=false, template }={}) {
    const dialogs=[], remoteDeletes=[], writes=[], stored=new Map(),commands=[], notices=[]
    const files=sources.map((text,i)=>Object.assign(new TFile(),{path:'File'+i+'.md',extension:'md',text,stat:{ctime:1,mtime:1,size:text.length}}))
    const remote=new Set([first,first+1])
    class Modal {
        constructor(){this.titleEl=new El();this.contentEl=new El()}
        open(){this.onOpen();const children=this.contentEl.all(); dialogs.push(children.map(x=>x.text));const wanted=Array.isArray(choice)?choice.shift():choice;const selected=children.find(n=>n.tag==='button'&&n.text===wanted)
            const area=children.find(n=>n.tag==='textarea');if(area && template!==undefined){area.value=template;area.oninput()}
            assert.ok(selected,'missing '+wanted+' in '+children.map(x=>x.text).filter(Boolean).join(' | '))
            action?.(files);selected.onclick()}
        close(){this.onClose()}
    }
    const api={Modal, TFile, Notice:class {constructor(text){notices.push(text)}}, isSyncAuditReportPath:()=>false, MarkdownView:class {}, installModalLayout(){}, uiFor:()=>en=>en, activeExportRules:()=>[], scanProfileFreeSettings:s=>s,
        resolveSyncScope:()=>({allFiles:files,contains:path=>scope===undefined||scope.includes(path)}),
        Md5:{hashStr:v=>createHash('md5').update(v).digest('hex')},renderAnkiMarkdown:value=>value.trim(),
        confirmDialog:async(_a,_t,options)=>{dialogs.push([options.title,options.message]); return consent},
        readActiveAnkiProfile:async()=>profile,checkPinnedAnkiProfile:async(expected)=>assert.equal(expected,profile),
        deletionPresence:async ids=>new Map(ids.map(id=>[id,remote.has(id)])),
        readAuditRepairNotes:async ids=>new Map(ids.map(id=>[id,{modelName:'Basic',fieldNames:['Front','Back'],firstField:'Вопрос',fields:{Front:'Вопрос',Back:'Ответ'},signature:'original'}])),
        transport:async(name,params)=>{assert.equal(name,'deleteNotes');remoteDeletes.push([...params.notes]); if(remoteResponse===null)for(const id of params.notes)remote.delete(id);if(loseReply)throw new Error('response lost');return remoteResponse},
    }
    const names=['rule-lifecycle','note-type-rules','setting-to-data','portable-parser','file','format','constants','note','card-format-presets',
        'card-export-diagnostics','duplicate-markers','anki-id-marker','markdown-pipeline','linked-bullets','suspend-marker','page-card','section-cards',
        'export-recovery','anki-delta','anki-card-impact','anki-field-value','oneway-history','anki-transport','card-preview-metadata',
        'deck-routes','archived-card','custom-regexp-worker','export-rules','bidirectional-blocks','bidirectional-markdown','card-source-links','anki']
    const modules=await load(names,api,{anki:"import { transport } from './host'; export const invoke = transport;"})
    const settings={ Syntax:syntax, Defaults:{Deck:'Deck',Tag:'','Add Context':false,'Add File Link':false},
        FOLDER_DECKS:{},FOLDER_TAGS:{},FILE_LINK_FIELDS:{},CONTEXT_FIELDS:{}, NOTE_TYPE_RULE_MODELS:['Basic'],ACTIVE_SETUP_PROFILE:'Study',
        CUSTOM_REGEXPS:{Basic:modules['card-format-presets'].remNoteExpression}}
    const app={vault:{getName:()=>'Vault',getMarkdownFiles:()=>files,getAbstractFileByPath:p=>files.find(f=>f.path===p),configDir:'.obsidian',adapter:{exists:async p=>stored.has(p),write:async(p,s)=>stored.set(p,s),read:async p=>stored.get(p),remove:async p=>stored.delete(p),rename:async(a,b)=>{stored.set(b,stored.get(a));stored.delete(a)}},read:async f=>f.text,cachedRead:async f=>f.text,process:async(f,fn)=>{
        if(failWrite?.(f.path))throw Error('disk write failed');f.text=fn(f.text);f.stat={...f.stat,mtime:f.stat.mtime+1,size:f.text.length};writes.push(f.path)}},
        metadataCache:{getCache:()=>({})},workspace:{getLeavesOfType:()=>[]}}
    const plugin={app,settings,manifest:{id:'rudonium'},fields_dict:{Basic:['Front','Back']},addCommand:c=>commands.push(c)}
    const run=async(remove=false,target='qa')=>{
        const next={...settings,NOTE_TYPE_RULE_MODELS:remove?[]:['Basic'],CUSTOM_REGEXPS:{Basic:remove?'':modules['card-format-presets'].cardFormatPresets.find(x=>x.id===target)?.expression??target}}
        const apply=await modules['rule-lifecycle'].reviewRuleChanges(plugin,settings,next,plugin.fields_dict,new AbortController().signal,'Study')
        if(throwSave)throw Error('settings not saved')
        Object.assign(settings,next)
        await apply?.()
    }
    const resume=async()=>{
        let pending
        modules['rule-lifecycle'].registerRuleChangeRecovery(plugin,cb=>pending=cb())
        commands.pop().callback();await pending
    }
    return {files,dialogs,remoteDeletes,writes,run,resume,stored,notices}
}
test('real parser converts a linked RemNote block to Q/A with original CRLF, ID and surrounding prose', async()=>{
    const h=await fixture({sources:['Surrounding text\r\n'+original+'\r\nAfter.']});await h.run()
    assert.equal(h.files[0].text,'Surrounding text\r\nQ: Вопрос\r\nA: Ответ\r\n<!--ID: '+first+'-->\r\nAfter.')
    assert.deepEqual(h.writes,['File0.md']);assert.deepEqual(h.remoteDeletes,[])
})
test('removing a rule can keep all notes, or explicitly delete linked notes in both stores',async()=>{
    const keep=await fixture({choice:'Remove rule only'});await keep.run(true)
    assert.equal(keep.files[0].text,original);assert.equal(keep.remoteDeletes.length,0)
    const remove=await fixture({choice:'Delete from both…'});await remove.run(true)
    assert.equal(remove.files[0].text,'');assert.deepEqual(remove.remoteDeletes,[[first]])
    assert.ok(remove.dialogs.some(parts=>parts.includes('Permanently delete the selected records?')))
})
test('cancellation, stale text, unknown remote responses and profile mismatches preserve Markdown', async()=>{
    const no=await fixture({choice:'Delete from both…',consent:false});await assert.rejects(no.run(true),/cancelled/);assert.equal(no.files[0].text,original);assert.equal(no.remoteDeletes.length,0)
    const wrong=await fixture({choice:'Delete from both…',profile:'Other'});await assert.rejects(wrong.run(true),/profile/);assert.equal(wrong.files[0].text,original);assert.equal(wrong.remoteDeletes.length,0)
    const stale=await fixture({action:files=>{files[0].text+=' user'}});await assert.rejects(stale.run(),/source/);assert.equal(stale.files[0].text,original+' user')
    const unknown=await fixture({choice:'Delete from both…',remoteResponse:true});await assert.rejects(unknown.run(true),/Resume note format changes/);assert.equal(unknown.files[0].text,original)
})
test('unowned markers, duplicated IDs and examples inside inline code are never bulk deletion targets',async()=>{
    for(const sources of [[original,'<!--ID: '+first+'-->'],['Инструкция: запишите `вопрос :: ответ`.\n<!--ID: '+first+'-->'],['<!--ID: '+first+'-->']]){
        const h=await fixture({sources,choice:'Remove rule only'});await h.run(true)
        assert.ok(!h.dialogs[0].includes('Delete from both…'));assert.equal(h.remoteDeletes.length,0);assert.equal(h.writes.length,0)
    }
})

test('settings persistence failure never dispatches remote or local writes; retry reconciles a committed deletion after lost reply', async()=>{
    const failed=await fixture({choice:'Delete from both…',throwSave:true})
    await assert.rejects(failed.run(true),/settings not saved/);assert.equal(failed.writes.length,0);assert.equal(failed.remoteDeletes.length,0)
    await assert.rejects(failed.resume(),/profile changed/);assert.equal(failed.remoteDeletes.length,0)
    const lost=await fixture({choice:'Delete from both…',loseReply:true})
    await lost.run(true);assert.deepEqual(lost.remoteDeletes,[[first]]);assert.equal(lost.files[0].text,'');assert.equal(lost.stored.size,0)
})
test('resume finishes remaining local changes after file 2 failed and leaves an already completed file intact',async()=>{
    let fail=true
    const h=await fixture({sources:[original,original.replace(String(first),String(first+1))],failWrite:path=>fail&&path==='File1.md'})
    await assert.rejects(h.run(),/Resume note format changes/);assert.equal(h.stored.size,1)
    assert.ok(h.files[0].text.startsWith('Q:'));assert.ok(h.files[1].text.startsWith('- '))
    fail=false;await h.resume();assert.deepEqual(h.writes,['File0.md','File1.md']);assert.equal(h.stored.size,0)
    assert.ok(h.files[1].text.startsWith('Q:'))
})
 
test('a user template can migrate to a non-invertible handwritten expression only after a real parser round-trip', async()=>{
    const choice=['Set a conversion template…','Check template','Convert blocks']
    const h=await fixture({choice,template:'Слово={{1}} | Перевод={{2}}'})
    await h.run(false,'^Слово=(.+?) +[|] +Перевод=(.+)$')
    assert.equal(h.files[0].text,'Слово=Вопрос | Перевод=Ответ\r\n<!--ID: '+first+'-->')
    const invalid=await fixture({choice:['Set a conversion template…','Check template','Save rule only'],template:'Слово={{1}} | Перевод=ошибка'})
    await invalid.run(false,'^Слово=(.+?) +[|] +Перевод=(.+)$')
    assert.equal(invalid.files[0].text,original)
    assert.ok(!invalid.dialogs.at(-1).includes('Convert blocks'))
})

test('verified migration to an inferred literal layout keeps the list marker, fields, CRLF and original ID', async () => {
    const { delimitedRule } = (await load(['delimited-rule'], {}))['delimited-rule']
    const expression = delimitedRule(2, '||', false, {marker: '-', spaced: true})
    const h = await fixture()
    await h.run(false, expression)
    assert.equal(h.files[0].text, '- Вопрос || Ответ\r\n<!--ID: ' + first + '-->')
    assert.deepEqual(h.writes,['File0.md'])
})
