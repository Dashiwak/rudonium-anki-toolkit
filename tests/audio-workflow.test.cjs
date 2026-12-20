// SPDX-License-Identifier: GPL-3.0-only
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { createHash, webcrypto } = require('node:crypto')
const { readFileSync } = require('node:fs')
const { join } = require('node:path')
const { load } = require('./benchmark/migration-modules.cjs')
const hash = async bytes => createHash('sha256').update(new Uint8Array(bytes)).digest('hex')

test('a confirmed media upload can be reused by multiple notes and cannot overwrite shared audio', async () => {
    class TFile {}
    const remote = new Map(), writes = [], errors = []
    const invoke = async (action, {filename, data, deleteExisting}) => {
        if (action === 'retrieveMediaFile') return remote.get(filename) ?? false
        assert.equal(action, 'storeMediaFile')
        assert.equal(deleteExisting, false)
        writes.push(filename)
        remote.set(filename, data)
        return filename
    }
    const { 'media-sync': media } = await load(['media-sync','image-field-links','image-optimizer','anki'], {
        TFile, TFolder:class {}, withAnkiDeadline:f=>f(), withAnkiWriteDeadline:(_a,f)=>f(),
        hasPendingAnkiWrite:()=>false, imageHash:hash
    }, {anki:'export const invoke = transport'}, {transport:invoke, atob,btoa,crypto:webcrypto})
    const link='A/test.mp3', name='test.mp3'
    let raw = readFileSync(join(__dirname,'defaults/test_vault_suites/music_embed/test.mp3'))
    const file = Object.assign(new TFile(), {path:link, name, stat:{mtime:1,ctime:1,size:raw.length}})
    const other = Object.assign(new TFile(), {path:'B/test.mp3',name,stat:file.stat})
    const app = {vault:{getFiles:()=>[file, other], readBinary:async()=>new Uint8Array(raw).buffer,
        getAbstractFileByPath:p=>p===link?file:null}, metadataCache:{getFirstLinkpathDest:()=>file}}
    const idx=new Map(), report=(p,e)=>errors.push([p,e])
    const plan=(approved=false, path=link)=>media.planMedia(app,['A.md','B.md'].map(note=>({note,link:path})),idx,report,undefined,false,'Demo',approved)
    const apply=(plans,stop=false)=>media.applyMedia(app,plans,idx,report,undefined,()=>stop,undefined,undefined,async()=> 'Demo')
    const plans=await plan()
    assert.equal(plans.length,1)
    await apply(plans,true)
    assert.equal(writes.length,0)
    await apply(plans)
    assert.deepEqual(writes,[name])
    assert.deepEqual(Buffer.from(remote.get(name),'base64'),raw)
    await apply(await plan())
    assert.equal(writes.length,1)
    assert.equal(errors.length,0)
    const first = remote.get(name)
    raw = Buffer.from('new recording')
    file.stat.size = raw.length
    file.stat.mtime++
    assert.equal((await plan()).length,0)
    assert.ok(errors.splice(0).length)
    const preview = await plan(true)
    assert.equal(preview.length,1)
    assert.equal(preview[0].confirmAlias,true)
    const approved = await plan(new Set([link]))
    assert.equal(approved[0].record.filename,preview[0].record.filename)
    await apply(approved)
    assert.equal(remote.get(name),first)
    assert.equal(writes.length,2)
    assert.equal(remote.get(writes[1]),raw.toString('base64'))
    assert.equal((await plan(true, name)).length,0)
    assert.match(errors.pop()[1],/full audio path/)
    file.stat.size=0
    assert.equal((await plan()).length,0)
    assert.match(errors.pop()[1],/audio path and file size/)
})

test('audit restoration revalidates the profile and destination, creates a missing copy and verifies its bytes',async()=>{
    const { 'audio-restore':api }=await load(['audio-restore'],{imageHash:hash})
    const fs = new Map(), bytes = new Uint8Array([0,5,255]).buffer
    const vault={getAbstractFileByPath:path=>fs.get(path), adapter:{exists:async path=>fs.has(path)},
        createFolder:async path=>fs.set(path,{path}), readBinary:async file=>file.bytes,
        createBinary:async(path,bytes)=>{assert.equal(fs.has(path),false);const f={path,bytes,extension:'mp3'};fs.set(path,f);return f}}
    const path='Audio/Новые/слово.mp3'
    let checks=0
    const save=(p,verify=async()=>{checks++},data=bytes)=>api.saveMissingAudio({vault},p,data,verify)
    for (const bad of ['../test.mp3','A/../test.mp3','https://a/b.mp3','C:/bad.wav','.obsidian/b.mp3','A/a.txt','A/CON.mp3','A/b%2ft.mp3']) {
        await assert.rejects(save(bad))
    }
    await assert.rejects(save(path,undefined,new ArrayBuffer(0)))
    await assert.rejects(save(path,async()=>{throw Error('wrong profile')}))
    assert.equal(fs.size,0)
    await save(path)
    assert.ok(checks>=4)
    assert.deepEqual(fs.get(path).bytes,bytes)
    await assert.rejects(save(path),/occupied/)
    await assert.rejects(save(path+'/sub.mp3'),/destination/)
    await assert.rejects(save('Audio/fail.mp3',async()=>{throw Error('abort')}))
    assert.equal(fs.has('Audio/fail.mp3'),false)
    vault.readBinary=async()=>new Uint8Array([1]).buffer
    await assert.rejects(save('Audio/invalid.mp3'),/local copy/)
})

test('preview distinguishes adding, receiving, replacing and unlinking audio, including explicit reversal',async()=>{
    const { 'audio-ui':ui }=await load(['audio-ui'],{})
    const t=(_en,ru)=>ru
    const row={obsidian:'Текст ![[Audio/пример.ogg]]',anki:'Текст',decision:'obsidian'}
    assert.equal(ui.audioAction(row,undefined,t),'Добавить аудио')
    assert.equal(ui.audioAction(row,'anki',t),'Убрать ссылку')
    assert.deepEqual([...ui.removedAudio(row,'anki')],['пример.ogg'])
    assert.equal(ui.removedAudio(row,'skip').length,0)
    row.anki='![[новый.opus]]'
    assert.equal(ui.audioAction(row,undefined,t),'Заменить аудио')
    row.obsidian=''
    assert.equal(ui.audioAction(row,'anki',t),'Получить аудио')
    assert.equal(ui.audioAction({...row,audioConflict:{}},undefined,t),'Две версии аудио')
    assert.equal(ui.removedAudio({...row,decision:'conflict'}).length,0)
})

test('the interruption dialog rechecks scope and profile before a fresh preview and never continues on close',async()=>{
    const buttons = new Map(), notices = [], previews = []
    const el = {createEl(tag,attrs){if(tag==='button'){const b={};buttons.set(attrs.text,b);return b}return this},
        classList:{add(){}},createSpan(){},createDiv(){return this},setText(){},empty(){}}
    class Modal {
        titleEl=el;contentEl=el;modalEl=el
        open(){this.onOpen()} close(){this.onClose()}
    }
    let profile='a'
    const { 'audio-resume':api }=await load(['audio-resume'],{Modal, Notice:class {constructor(m){notices.push(m)}},
        uiFor:()=>en=>en,installModalLayout(){},requireExpectedAnkiProfile:async(_p,expected)=>assert.equal(expected,profile)})
    const plugin={settings:{BIDIRECTIONAL_SYNC:true},app:{vault:{getFileByPath:()=>({})}}}
    const open=()=>{const dialog=api.audioResumeDialog(plugin,['A.md','A.md'],'a',['a.mp3'],()=>{},async paths=>previews.push([...paths]))
        dialog.open();return dialog}
    open()
    const go=()=>buttons.get('Check and continue').onclick()
    buttons.get('Later').onclick()
    await go()
    assert.equal(previews.length,0)
    open()
    profile='b'
    await go()
    profile='a'
    plugin.settings.BIDIRECTIONAL_SYNC=false
    await go()
    assert.equal(notices.length,2)
    assert.equal(previews.length,0)
    plugin.settings.BIDIRECTIONAL_SYNC=true
    await Promise.all([go(),go()])
    assert.deepEqual(previews,[['A.md']])
})


test('audit checks names only, restricts recovery to an exact unambiguous match and rejects profile changes', async () => {
    const calls = []
    let names = ['Haus.mp3']
    let checks = 0
    const {'audit-attachment-check':audit}=await load(['audit-attachment-check','anki','media-sync','image-optimizer','image-field-links'],{
        TFile:class {}, withAnkiDeadline:f=>f(), checkPinnedAnkiProfile:async profile=>{checks++;assert.equal(profile,'Demo')}
    },{anki:'export const invoke = transport'},{transport:async action=>{calls.push(action);return names}})
    const result={ankiProfile:{active:'Demo',expected:'Demo'}}
    const app = {metadataCache:{getFirstLinkpathDest:()=>null}}
    const check = () => audit.auditAttachmentPresence(app,result)
    audit.rememberAuditAttachmentSources(result,[{path:'Lexicon.md',links:['Audio/Haus.mp3']}])
    assert.equal(audit.auditHasAudio(result),true)
    const report = await check()
    assert.equal(checks,2)
    assert.equal(report.issues.length,1)
    assert.equal(report.issues[0].kind,'missing-local')
    assert.equal(report.issues[0].audioInAnki,'Haus.mp3')
    assert.equal(report.profile,'Demo')
    for (const list of [['haus.mp3'],['Haus.mp3','haus.mp3'],[]]) {
        names=list
        assert.equal((await check()).issues[0].audioInAnki,undefined)
    }
    const controller=new AbortController()
    controller.abort()
    await assert.rejects(audit.auditAttachmentPresence(app,result,controller.signal),{name:'AbortError'})
    result.ankiProfile.active='Other'
    assert.equal((await check()).remoteProblem,'profile')
    assert.deepEqual(calls,Array(4).fill('getMediaFilesNames'))
})


// Presentation preferences should not invalidate a previously reviewed plan.
// The direction of audio transfer and its destination do change the plan.
test('changing journal columns has no effect on scan identity, unlike changing an audio setting',async()=>{
    const { 'scan-state':{settingsWithoutAuditMode} } = await load(['scan-state'], {})
    const original = { BIDIRECTIONAL_SYNC:true, AUDIO_FROM_ANKI:true, AUDIO_IMPORT_FOLDER:'Audio', AUDIO_TO_ANKI:true }
    const display = {...original, SYNC_HISTORY_SHOW_FIRST:true, SYNC_HISTORY_SAVE_FIRST:false, SYNC_CHANGE_HISTORY_LIMIT:40}
    const current = settingsWithoutAuditMode(original)
    assert.deepEqual(settingsWithoutAuditMode(display),current)
    for (const change of [{AUDIO_TO_ANKI:false},{AUDIO_FROM_ANKI:false},{AUDIO_IMPORT_FOLDER:'Other'}]) {
        assert.notDeepEqual(settingsWithoutAuditMode({...display,...change}),current)
    }
})

test('audio settings keep independent directions and save the vault folder without erasing legacy rules or cached data', async()=>{
    const toggles=[],prompts=[],saved=[],events={}
    const root={classList:{add(){}},createEl(){return root},createDiv(){return root}}
    class Folder {}
    const field={addEventListener:(key,handler)=>events[key]=handler}
    const api={ Setting:class {
        setName(){return this}
        addToggle(render) {
            const toggle={setValue(value){this.value=value;return this},setDisabled(state){this.disabled=state},
                onChange(fn){this.commit=fn;return this}}
            toggles.push(toggle)
            render(toggle)
            return this
        }
        addText(f){f({inputEl:field,setValue(value){field.value=value}});return this}
        addExtraButton(f){f({setIcon(){return this},setTooltip(){return this},onClick(){return this}});return this}
    },TFolder:Folder,FuzzySuggestModal:class {},Notice:class{constructor(m){prompts.push(m)}},
    uiFor:()=>en=>en,uiDiagnostic:e=>e.message, savePluginDataInOrder:(_p,f)=>f()}
    const m=await load(['audio-settings'],api)
    let fail=false
    const plugin={settings:{CUSTOM_REGEXPS:{EnDic26:'legacy'},BIDIRECTIONAL_SYNC:true},fields_dict:{EnDic26:['FW','NW']},
        app:{vault:{getAbstractFileByPath:p=>p==='Taken'?{extension:'md'}:null}},file_hashes:{'Words.md':'hash'},added_media:['before.mp3'],
        async saveData(data){if(fail)throw Error('offline');saved.push(structuredClone(data))}}
    m['audio-settings'].installAudioSettings(root,plugin)
    assert.deepEqual(toggles.map(t=>t.value),[true,true])
    assert.equal(field.value,'Attachments/Anki/Audio')
    await toggles[0].commit(false)
    assert.equal(plugin.settings.AUDIO_TO_ANKI,false)
    const update=async value=>{field.value=value;events.change();await new Promise(r=>setImmediate(r))}
    await update('../Outside')
    await update('Taken')
    assert.equal(saved.length,1)
    await update('Словарь/Аудио/')
    assert.equal(field.value,'Словарь/Аудио')
    assert.equal(saved.at(-1).settings.AUDIO_IMPORT_FOLDER,'Словарь/Аудио')
    assert.equal(saved.at(-1).settings.CUSTOM_REGEXPS.EnDic26,'legacy')
    assert.deepEqual(saved.at(-1).fields_dict, plugin.fields_dict)
    assert.deepEqual(saved.at(-1)['Added Media'], plugin.added_media)
    assert.deepEqual(saved.at(-1)['File Hashes'], plugin.file_hashes)
    fail=true
    await toggles[1].commit(false)
    assert.ok(toggles[1].value && !toggles[1].disabled)
    assert.equal(prompts.at(-1),'offline')
    assert.equal(saved.length,2)
})
