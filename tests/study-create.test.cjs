// SPDX-License-Identifier: GPL-3.0-only
'use strict'
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { load } = require('./benchmark/migration-modules.cjs')
const classList = require('./dom-class-list.cjs')
const tick = () => new Promise(resolve => setImmediate(resolve))

class Element {
    constructor(tag, {text='', value='', attr={}, cls=''}={}) {
        Object.assign(this,{tag,text,value,attr,cls,children:[],classList:classList(),dataset:{}})
    }
    createEl(tag, props) {
        const child = new Element(tag,props)
        this.children.push(child)
        if (this.tag==='select' && this.children.length===1) this.value=child.value
        return child
    }
    createSpan(props) { return this.createEl('span',props) }
    createDiv(props) { return this.createEl('div',props) }
    setAttribute(k,v) { this.attr[k]=v }
    empty() { this.children=[] }
    setText(text) {this.text=text}
    focus() {}
    get all() { return [this,...this.children.flatMap(n=>n.all)] }
    get options() {return this.children}
}

test('gap grouping respects hints, sparse and shared card ordinals, UTF-16 boundaries and reserved ordinals',async()=>{
    const api=(await load(['study-create-text'],{}))['study-create-text']
    const source='{{c3::Вена::город}} — {{c1::столица}} {{c3::Австрии}}. 🌍'
    const draft=api.readTextDraft(source)
    assert.equal(api.printTextDraft(draft),source)
    assert.deepEqual([...api.textOrdinals(draft)],[1,3])
    const question=(n,answer=false)=>api.textParts(draft,n,answer).map(p=>p.text).join('')
    assert.equal(question(3),'[город] — столица […]. 🌍')
    assert.equal(question(1),'Вена — […] Австрии. 🌍')
    assert.equal(question(3,true),draft.text)
    const grouped=api.mergeTextMarks(draft,new Set([0,1]))
    assert.equal(api.printTextDraft(grouped),'{{c1::Вена::город}} — {{c1::столица}} {{c3::Австрии}}. 🌍')
    const n=draft.text.length
    assert.equal(api.appendTextMark(draft,n-2,n,9).marks.at(-1).id,10)
    for (const [a,b] of [[-1,1],[0,2],[3,7],[4,5],[n-1,n],[n-2,n-1],[n,n]]) {
        assert.equal(api.appendTextMark(draft,a,b),undefined)
    }
    assert.equal(api.appendTextMark(draft,n-2,n,500),undefined)
    for (const invalid of ['{{c0::A}}','{{c501::A}}','{{c2::{{c3::A}}}}','{{c1::image-occlusion:rect}}','{{c1::A::::C}}','a\nb']) {
        assert.equal(api.readTextDraft(invalid),undefined)
    }
})

test('insertion preserves non-selected prose, Markdown metadata and neighboring cards',async()=>{
    const {studyPlacement}=(await load(['study-create-text'],{}))['study-create-text']
    const suffix='\r\nTags: history\r\nПАУЗА_2\r\n<!--ID: 1795150951806 | 2026-12-17-->\r\nРядом :: Пример'
    const line='Задача ::: Решение', value='Задача ::: Новый ответ'
    const e=studyPlacement(line,3,4,true,value)
    assert.equal(line.slice(0,e.from)+e.insert+(line+suffix).slice(e.to),value+suffix)
    const prose=studyPlacement('Текст о Вене',2,5,false,value,'КОЛОДА: Europe')
    assert.equal(prose.from,'Текст о Вене'.length)
    assert.equal(prose.insert,'\nКОЛОДА: Europe\n'+value)
    assert.equal(prose.insert.slice(prose.relative),value)
    for (const bad of [NaN,-1,3.5,50]) assert.throws(()=>studyPlacement(line,bad,7,false,value))
    assert.throws(()=>studyPlacement(line,0,0,true,'Карточка\nID: 123'))
})

async function fixture(source,start=0,end=start) {
    class MarkdownView {}
    class TFile {}
    const h={source,editorWrites:0,notices:[],profile:'active',deckKind:'ordinary'}
    class Modal {
        constructor(app) {
            Object.assign(this,{app,modalEl:new Element('div'),titleEl:new Element('h2'),contentEl:new Element('main')})
        }
        open() { h.modal=this }
        close() { this.onClose(); this.closed=true }
    }
    const file={path:'Geo/Столицы.md',name:'Столицы.md'}
    h.image=Object.assign(new TFile(),{path:'Assets/Вена.png',name:'Вена.png',extension:'png',stat:{mtime:123,size:42}})
    const editor={
        getValue:()=>h.source, getLine:i=>h.source.split('\n')[i],
        getCursor:side=>({line:0,ch:side==='from'?start:end}),
        posToOffset:()=>0, offsetToPos:i=>i,
        replaceRange:(value,a,b)=>{h.editorWrites++; h.source=h.source.slice(0,a)+value+h.source.slice(b)}
    }
    const view=Object.assign(new MarkdownView(),{file,editor,getMode:()=>'source'})
    const api={
        MarkdownView, Modal, TFile, Notice:class{constructor(v){h.notices.push(v)}},
        setIcon(){}, installModalLayout(){},
        mountMaskEditor(_target,state){h.state=state;return {dispose(){h.disposed=true}}},

        cursorConfiguration:p=>JSON.stringify(p.settings),
        readDeckDirective:(v,re)=>{const a=re.exec(v);return a&&{deck:a[1]}},
        activeExportRules:()=>[], exportRuleMatcher:()=>()=>undefined,
        readSyncAuditDeckNames:async()=>['Places','World'],
        requireExpectedAnkiProfile:async(_plugin,expected)=>{
            if (expected && expected!==h.profile) throw Error('Wrong profile')
            return h.profile
        },
        readAnkiDeckKind:async()=>h.deckKind,
        confirmDiscardChanges:async()=>h.discard,
        confirmDialog:async()=>{h.confirmed=true;return h.confirm},
        settingToData:async()=>({}),parsePortableMarkdown:async()=>{h.duringScan?.();return {}},
        portableCardExportRule:()=>h.profileProblem,
        cardAtOffset:(_scan,source,at)=>({start:at,end:source.length,identifier:h.id,note:{modelName:h.model ?? h.controls()[0].value,deckName:h.controls()[1].value}})
    }
    const modules=await load(['study-creator','study-rules','study-create-text','study-create-fields',
        'card-export-diagnostics','constants','card-preview-metadata','interface-language','deck-routes'], api)
    const models={Basic:'basic',Reverse:'reverse',Cloze:'cloze',Image:'image'}
    const rules=Object.fromEntries(Object.entries(models).map(([m,k])=>[m,modules['study-rules'].studyExpression(k)]))
    const settings={CUSTOM_REGEXPS:rules,INTERFACE_LANGUAGE:'ru',Defaults:{Deck:'Default'},
        FOLDER_DECKS:{Geo:'Places'}, Syntax:{'Target Deck Line':'КОЛОДА','File Tags Line':'МЕТКИ','Suspend Line':'ПАУЗА'}}
    const plugin={
        settings, fields_dict:Object.fromEntries(Object.keys(models).map(m=>[m,['A','B']])),
        app:{workspace:{on(event,handler){ if (event==='file-menu') h.fileMenu=handler },getActiveViewOfType:()=>view,getLeavesOfType:()=>[{view}]},
            vault:{getAbstractFileByPath:path=>path===h.image.path?h.image:file,getResourcePath:item=>'vault://'+item.path},
            metadataCache:{getCache:()=>null,getFirstLinkpathDest:link=>[h.image.name,h.image.path].includes(link)?h.image:null}},
        register(){},registerEvent(){},addCommand(command){this.command=command}
    }
    modules['study-creator'].installStudyCreator(plugin)
    assert.equal(plugin.command.id,'anki-create-study-card')
    plugin.command.editorCallback(editor,view)
    await tick()
    h.settings=settings
    h.controls=()=>h.modal.contentEl.all.filter(n=>n.tag==='select')
    h.inputs=()=>h.modal.contentEl.all.filter(n=>n.tag==='input')
    h.fill=(index,value)=>{const field=h.inputs()[index];field.value=value;field.oninput()}
    h.submit=async()=>{const save=h.modal.contentEl.all.find(n=>n.cls==='mod-cta');assert.equal(save.disabled,false);save.onclick();await tick()}
    h.error=()=>h.modal.contentEl.all.find(n=>n.attr.role==='alert').text
    return h
}

test('creator selects a sentence fragment for Cloze, updates previews and undoes grouping',async()=>{
    const h=await fixture('Вена — столица Австрии.',0,4)
    assert.ok(h.modal,h.notices.join())
    assert.equal(h.controls()[0].value,'Cloze')
    assert.equal(h.inputs()[1].value,'{{c1::Вена}} — столица Австрии.')
    const raw='{{c1::Вена}} — столица {{c3::Австрии}}.'
    h.fill(1,raw)
    h.fill(0,'Европа')
    const marks=h.modal.contentEl.all.filter(n=>n.dataset.number)
    for (const m of marks) m.onclick()
    const click=name=>h.modal.contentEl.all.find(n=>n.attr.title===name).onclick()
    click('Объединить')
    assert.equal(h.inputs()[1].value,raw.replace('c3','c1'))
    click('Отменить действие')
    assert.equal(h.inputs()[1].value,raw)
    await h.submit()
    assert.equal(h.editorWrites,1,h.modal.closed?'':h.error())
    assert.equal(h.source,raw+' || Европа')
})

test('creator edits only the existing rule and protects the ID, tags and suspension line',async()=>{
    const suffix='\nTags: history\nПАУЗА_2\n<!--ID: 1795150951806 | 2026-12-17-->\nРядом :: Пример'
    const h=await fixture('Austria ::: Австрия'+suffix)
    assert.ok(h.modal,h.notices.join())
    assert.equal(h.controls()[0].value,'Reverse')
    assert.equal(h.controls()[0].disabled,true)
    h.fill(1,'Австрия (AT)')
    await h.submit()
    assert.equal(h.editorWrites,0)
    h.id=1795150951806
    await h.submit()
    assert.equal(h.editorWrites,1,h.modal.closed?'':h.error())
    assert.equal(h.source,'Austria ::: Австрия (AT)'+suffix)
})

test('editor handles failed validation, changed settings, concurrent writes and cancel without writing stale text',async()=>{
    const h=await fixture('')
    h.fill(0,'Столица Австрии?')
    h.fill(1,'Вена')
    h.model='Other'
    await h.submit()
    assert.match(h.error(),/границы/u)
    h.model='Basic'
    h.profileProblem={problem:'linked-model'}
    await h.submit()
    assert.match(h.error(),/границы/u)
    h.profileProblem=undefined
    h.settings.Defaults.Deck='Other'
    await h.submit()
    assert.match(h.error(),/изменились/u)
    h.settings.Defaults.Deck='Default'
    h.duringScan=()=>{h.source='External change'}
    await h.submit()
    assert.match(h.error(),/изменились/u)
    h.modal.close();await tick()
    assert.ok(!h.modal.closed)
    h.discard=true
    h.modal.close();await tick()
    assert.ok(h.modal.closed)
    assert.equal(h.editorWrites,0)
    assert.equal(h.source,'External change')
})

test('file deck change requires confirmation and only accepts a verified ordinary deck on the expected profile',async()=>{
    const h=await fixture('')
    const deck=h.controls()[1]
    assert.equal(deck.value,'Places')
    assert.equal(deck.disabled,false)
    deck.value='World';deck.onchange()
    h.fill(0,'Capital?')
    h.fill(1,'Vienna')
    await h.submit()
    assert.ok(h.confirmed)
    h.confirm=true;h.profile='Changed'
    await h.submit()
    h.profile='active';h.deckKind='filtered'
    await h.submit()
    assert.equal(h.editorWrites,0)
    h.deckKind='ordinary'
    await h.submit()
    assert.equal(h.editorWrites,1,h.modal.closed?'':h.error())
    assert.equal(h.source,'КОЛОДА: World\nCapital? :: Vienna')
})

test('editor rejects text with orphan IDs and service lines and respects explicit deck directives',async()=>{
    for (const text of ['Orphan\nID: 42','<!--ID: 12-->','---\ncategory: city\n---','~~~\nExample :: Sample\n~~~','КОЛОДА: World']) {
        const h=await fixture(text)
        assert.ok(!h.modal,text)
        assert.equal(h.notices.length,1)
    }
    const h=await fixture('Q :: A\nКОЛОДА: World')
    assert.equal(h.controls()[1].value,'World')
    assert.equal(h.controls()[1].disabled,true)
})

test('image editing keeps alt text and sizing, and blocks writing stale attachment coordinates',async()=>{
    for (const embed of ['![[Вена.png]]','![[Вена.png|320]]','![Вид](Assets/%D0%92%D0%B5%D0%BD%D0%B0.png)']) {
        const h=await fixture(embed)
        assert.ok(h.modal,h.notices.join())
        assert.equal(h.controls()[0].value,'Image')
        assert.equal(h.state.file,h.image.path)
        const box={id:1,shape:'rect',left:0,top:0,width:.25,height:.5}
        h.state.masks=[box,{...box,left:.25}]
        h.state.busy=true;h.state.onChange()
        assert.equal(h.modal.contentEl.all.find(n=>n.cls==='mod-cta').disabled,true)
        h.state.busy=false;h.state.onChange()
        assert.equal(h.modal.contentEl.all.find(n=>n.cls==='rudonium-study-count').text,'1 запись · 1 карточка')
        h.image.stat.mtime++
        await h.submit()
        assert.equal(h.editorWrites,0)
        h.image.stat.mtime--
        await h.submit()
        assert.equal(h.editorWrites,1,h.modal.closed?'':h.error())
        assert.ok(h.disposed)
        const plain=embed==='![[Вена.png]]'
        assert.ok(h.source.startsWith((plain?'':embed+'\n')+'@image {{c1::image-occlusion:rect:'))
        assert.ok(h.source.endsWith(plain?embed:'![[Assets/Вена.png]]'))
    }
})

test('image menu only accepts an Obsidian TFile even if a folder or plain object looks like an image', async () => {
    const h = await fixture('![[Вена.png|320]]')
    const titles = []
    const menu = { addItem: add => add({ setIcon(){return this}, setTitle(s){titles.push(s);return this}, onClick(){} }) }
    h.fileMenu(menu, { name: h.image.name })
    h.fileMenu(menu, { ...h.image })
    assert.deepEqual(titles, [])
    h.fileMenu(menu, h.image)
    assert.deepEqual(titles, ['Rudonium · Маски на изображении…'])
})
