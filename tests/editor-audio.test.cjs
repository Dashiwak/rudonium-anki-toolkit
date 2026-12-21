// SPDX-License-Identifier: GPL-3.0-only
'use strict'
const {test}=require('node:test')
const assert=require('node:assert/strict')
const {load}=require('./benchmark/migration-modules.cjs')
const t=(_en,ru)=>ru

class Element {
    constructor(tag, {text='',value='',cls='',attr={}}={}) {
        Object.assign(this,{tag,text,value,cls,attr,children:[],dataset:{},classList:require('./dom-class-list.cjs')()})
    }
    get textContent(){return this.text}
    get all(){return [this,...this.children.flatMap(n=>n.all)]}
    createEl(tag, props) { const e=new Element(tag,props); this.children.push(e); return e }
    createSpan(p) {return this.createEl('span',p)}
    createDiv(p) {return this.createEl('div',p)}
    setText(text){this.text=text}
    setAttribute(k,v){this.attr[k]=v}
    hasAttribute(k){return k in this.attr}
    removeAttribute(k){delete this.attr[k];if(k==='src')this.src=undefined}
    addClass(k){this.classList.add(k)}
    removeClass(k){this.classList.remove(k)}
    querySelectorAll(s){return this.all.filter(o=>o.tag===s.split('.')[0])}
    pause(){this.paused=true}
    load(){this.emptySource=!this.src}
    empty(){this.children=[]}
    focus(){}
}
async function fixture() {
    const root=new Element('main'),signals=new AbortController()
    const files=['Audio/Пример 1.mp3','B.ogg','C.opus','Demo.png','unsafe#file.mp3'].map(path=>({path,name:path.split('/').pop(),stat:{size:2,mtime:3}}))
    const notices=[],assets=[]
    const app={vault:{getFiles:()=>files,getResourcePath:f=>{assets.push(f);return 'app://local/'+f.path},
        getFileByPath:p=>files.find(f=>p===f.path)},metadataCache:{getFirstLinkpathDest:p=>files.find(f=>p===f.path)}}
    const api={setIcon(){},Notice:class{constructor(m){notices.push(m)}},installModalLayout(){},
        Modal:class{
            constructor(app){Object.assign(this,{app,contentEl:root,modalEl:root,titleEl:new Element('h2')})}
            open(){this.onOpen()}
            close(){this.onClose()}
        },
        FuzzySuggestModal:class{
            constructor(app){this.app=app}
            setPlaceholder(){}
            open(){app.chooser=this}
            close(){this.closed=true}
        }}
    const m=await load(['audio-editor','study-create-fields','study-create-text','card-preview-ui','study-rules','delimited-rule','card-format-presets'],api)
    const audio=m['audio-editor'],draft=new audio.DraftAudio(app,'Cards.md',t,signals.signal)
    return {root,app,files,notices,assets,signals,m,audio,draft}
}

test('editor handles local embeds and avoids code, notes, escaped embeds, remote URLs and traversal',async()=>{
    const {audio}=await fixture()
    for (const raw of ['[[S.mp3]]','[test](S.mp3)','![test](https://a.org/S.mp3)','![[../S.mp3]]','![[X.png]]',
        '![[/S.mp3]]','![](%2e%2e/S.mp3)','\\![[C.opus]]','![](%XX.mp3)','\x60![[S.mp3]]\x60','%%![[C.opus]]%%',
        '$![[C.opus]]$','<!--![[S.mp3]]-->','<code>![[S.mp3]]</code>']) assert.equal(audio.editorSounds(raw).length,0,raw)
    const line='A ![[B.ogg|старое]] и ![[B.ogg|старое]] 🌍 ![Подпись](Audio/%D0%94.mp3)'
    const refs=audio.editorSounds(line)
    assert.equal(refs.length,3)
    assert.equal(refs[2].link,'Audio/Д.mp3')
    assert.equal(audio.editSound(line,refs[1],'C.opus'),'A ![[B.ogg|старое]] и ![[C.opus|старое]] 🌍 ![Подпись](Audio/%D0%94.mp3)')
    assert.equal(audio.editSound(line,refs[0]),'A  и ![[B.ogg|старое]] 🌍 ![Подпись](Audio/%D0%94.mp3)')
    const replaced=audio.editSound(line,refs[2],'Audio/Пример (1).mp3')
    assert.equal(audio.editorSounds(replaced)[2].link,'Audio/Пример (1).mp3')
    assert.match(replaced,/!\[Подпись\]/u)
    assert.equal(audio.editSound('changed',refs[1]),undefined)
    assert.equal(audio.editSound('Q',undefined,'../x.ogg'),undefined)
})

test('new audio embeds are supplied with exact source offsets before Obsidian updates its metadata',async()=>{
    const {audio}=await fixture()
    const line='Q :: A ![[B.ogg]] ![[C.opus]]'
    const source='🌍\n'+line+'\nСледующая строка'
    const metadata={embeds:[{link:'X.png',position:{start:{offset:6}}},{link:'old.mp3',position:{start:{offset:7}}}]}
    audio.supplyAudioEmbeds(metadata,source,3,line)
    assert.deepEqual(metadata.embeds.map(r=>r.link),['X.png','B.ogg','C.opus'])
    for(const item of metadata.embeds.slice(1)){
        assert.equal(source.slice(item.position.start.offset,item.position.end.offset),item.original)
        assert.equal(item.position.start.line,1)
        assert.equal(item.position.start.col,item.position.start.offset-3)
    }
})

test('both pair directions support add, replace, unlink, stale file protection and stop on dispose',async()=>{
    for(const reverse of [false,true]){
        const {m,audio,draft,app,root,files,signals}=await fixture()
        const state={front:'Пример',back:'example'}
        let count
        m['study-create-fields'].mountStudyPair(root,t,state,reverse,n=>count=n,draft)
        const button=label=>root.all.find(e=>e.attr['aria-label']?.startsWith(label))
        button('Прикрепить аудио').onclick()
        assert.deepEqual(app.chooser.getItems(),files.slice(0,3))
        app.chooser.onChooseItem(files[0])
        assert.equal(state.front,'Пример ![[Audio/Пример 1.mp3]]')
        assert.equal(root.querySelectorAll('audio').length,reverse?3:2)
        assert.equal(count,reverse?2:1)
        root.all.find(e=>e.text==='Заменить').onclick()
        app.chooser.onChooseItem(files[1])
        assert.equal(state.front,'Пример ![[B.ogg]]')
        const rule=m['study-rules'],opts=rule.studyRule(rule.studyExpression(reverse?'reverse':'basic'))
        const row=rule.formatStudyRow(opts,state.front,state.back)
        assert.deepEqual([...rule.readStudyRow(opts,row)],[state.front,state.back])
        draft.check(row)
        files[1].stat.mtime++
        assert.throws(()=>draft.check(row),/изменился/)
        const playing=root.querySelectorAll('audio')[0]
        audio.stopVaultAudio(root)
        assert.ok(playing.paused&&playing.emptySource)
        button('Убрать только ссылку').onclick()
        assert.equal(state.front.trim(),'Пример')
        assert.equal(state.back,'example')
        assert.equal(root.querySelectorAll('audio').length,0)
        button('Прикрепить аудио').onclick()
        signals.abort()
        app.chooser.onChooseItem(files[0])
        assert.equal(state.front.trim(),'Пример')
        assert.ok(app.chooser.closed)
    }
})

test('Cloze retains repeated ordinals and hints with independent audio in Text and Extra',async()=>{
    const {m,draft,app,root,files}=await fixture()
    const value='{{c2::Burg::Gebäude}} und {{c2::Turm}}'
    const state={front:value,back:'Башня'}
    let count
    m['study-create-fields'].mountStudyCloze(root,t,state,'Wörter.md',n=>count=n,draft)
    const buttons=root.all.filter(e=>e.attr['aria-label']==='Прикрепить аудио')
    buttons[0].onclick()
    app.chooser.onChooseItem(files[1])
    buttons[1].onclick()
    app.chooser.onChooseItem(files[2])
    assert.equal(state.front,value+' ![[B.ogg]]')
    assert.equal(state.back,'Башня ![[C.opus]]')
    assert.equal(count,1)
    const rules=m['study-rules'],opt=rules.studyRule(rules.studyExpression('cloze'))
    const text=rules.formatStudyRow(opt,state.front,state.back)
    assert.deepEqual([...rules.readStudyRow(opt,text)],[state.front,state.back])
    assert.ok(root.querySelectorAll('audio').length>=4)
})

test('three-field models use only safe recognized templates, without changing type or surrounding spacing',async()=>{
    const {m,audio}=await fixture()
    const fields=['Front','Back','Audio']
    const expression=m['delimited-rule'].delimitedRule(3,'=>')
    const rule=audio.audioRule(expression,fields)
    const existing='- Haus  => дом   => ![[B.ogg]]  '
    const row=audio.readAudioRow(rule,existing)
    assert.deepEqual([...row],['Haus','дом','![[B.ogg]]'])
    row[2]='![[C.opus]]'
    assert.equal(audio.formatAudioRow(rule,row,existing),existing.replace('B.ogg','C.opus'))
    const tab=m['card-format-presets'].regexpTemplates.find(t=>t.id==='tsv-triple')
    const tsv=audio.audioRule(tab.expression,fields)
    assert.equal(audio.formatAudioRow(tsv,row),'Haus\tдом\t![[C.opus]]')
    assert.throws(()=>audio.formatAudioRow(tsv,['Haus','дом','']))
    assert.throws(()=>audio.formatAudioRow({...tsv,expression:'(Haus)(дом)(audio)?'},row,'Hausдом'), /three fields/)
    assert.equal(audio.audioRule('(.*) (.*) (.*)',fields),undefined)
    assert.equal(audio.audioRule(expression,['Question','Answer','File']),undefined)
    assert.equal(audio.audioRule(expression,['Front','Back']),undefined)
})

test('static preview keeps sandbox inert, excludes template-only paths and pauses local players at close',async()=>{
    const {root,app,m,assets}=await fixture()
    const markup='Haus [sound:B.ogg]'
    m['card-preview-ui'].openCardPreview(app,{source:'Cards.md',line:1,modelName:'Basic',deck:'Words',audioLinks:['B.ogg'],
        fields:[{name:'Front',html:markup}],variants:[{name:'Card',front:markup,back:'[sound:C.opus]'}]},t)
    const click=name=>root.all.find(e=>e.text===name).onclick()
    const first=root.querySelectorAll('audio')[0]
    assert.equal(first.src,'app://local/B.ogg')
    assert.equal(first.preload,'none')
    click('Вид карточки')
    assert.ok(first.paused)
    assert.equal(root.querySelectorAll('audio').length,2)
    const frame=root.querySelectorAll('iframe')[0]
    assert.equal(frame.attr.sandbox,'')
    assert.doesNotMatch(frame.srcdoc,/app:\/\/local/u)
    click('Показать оборот')
    assert.equal(root.querySelectorAll('audio').length,1)
    assert.ok(assets.every(f=>f.name==='B.ogg'))
    click('Закрыть')
    assert.ok(first.paused && first.emptySource)
})


test('a trailing attachment remains in the source while the editable text omits its Markdown',async()=>{
    const {m,draft,root}=await fixture()
    const suffix='  ![[B.ogg|запись]] ![слово](C.opus)'
    const state={front:'Tag'+suffix,back:'Один ![[B.ogg]] день'}
    m['study-create-fields'].mountStudyPair(root,t,state,false,()=>{},draft)
    const [front,back]=root.querySelectorAll('input')
    assert.equal(front.value,'Tag')
    assert.equal(back.value,state.back)
    front.value='der Tag'
    front.oninput()
    assert.equal(state.front,'der Tag'+suffix)
    assert.equal(state.back,'Один ![[B.ogg]] день')
})

test('custom Audio stays in the third field when either text field changes',async()=>{
    const {m,draft,root,app,files}=await fixture()
    const state={front:'Haus',back:'Дом',sound:'![[B.ogg]]'}
    let count
    m['study-create-fields'].mountStudyPair(root,t,state,false,n=>count=n,draft,['Front','Back','Audio'])
    const [front,,audio]=root.querySelectorAll('input')
    assert.equal(audio.hidden,true)
    front.value='das Haus'
    front.oninput()
    assert.equal(state.sound,'![[B.ogg]]')
    assert.equal(count,1)
    root.all.find(e=>e.attr['aria-label']?.startsWith('Убрать только ссылку')).onclick()
    assert.equal(state.sound,'')
    assert.equal(count,0)
    assert.equal(audio.hidden,false)
    root.all.filter(e=>e.attr['aria-label']==='Прикрепить аудио')[2].onclick()
    app.chooser.onChooseItem(files[2])
    assert.equal(count,1)
    assert.equal(state.sound,'![[C.opus]]')
    assert.equal(state.front,'das Haus')
})

test('missing audio and ambiguous basenames fail closed without requesting another file',async()=>{
    const {m,root,audio,app,assets}=await fixture()
    for (const link of ['A/B.ogg','../B.ogg','https://example.invalid/B.ogg','Demo.png','missing.flac']) {
        assert.equal(audio.renderVaultAudio(root,app,'Cards.md',link,t),undefined)
    }
    const markup='[sound:B.ogg]'
    m['card-preview-ui'].openCardPreview(app,{source:'Cards.md',line:1,modelName:'Basic',deck:'Words',audioLinks:['B.ogg','A/B.ogg'],
        fields:[{name:'Front',html:markup}],variants:[{name:'Card',front:markup,back:'Answer'}]},t)
    assert.equal(root.querySelectorAll('audio').length,0)
    assert.equal(assets.length,0)
})
