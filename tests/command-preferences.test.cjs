// SPDX-License-Identifier: GPL-3.0-only
'use strict'
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { load } = require('./benchmark/migration-modules.cjs')

const notices = [], shown = []
class Menu {
    constructor() { this.items = [] }
    addItem(configure) {
        const item = { setTitle(text) {this.title = text; return this}, setIcon() {return this},
            onClick(callback) {this.click = callback; return this} }
        if (!this.legacy) item.setSubmenu = () => item.child = new Menu()
        configure(item)
        this.items.push(item)
        return this
    }
    addSeparator() { this.gap = true }
    onHide(fn) { this.close = fn }
    hide() { this.close?.(); this.hidden = true }
    showAtMouseEvent() { shown.push(this) }
    showAtPosition() { shown.push(this) }
}
const modules = load(['command-preferences', 'command-context', 'constants', 'card-export-diagnostics',
    'anki-id-marker','duplicate-markers','linked-bullets','page-card','section-cards','portable-parser',
    'markdown-pipeline','export-recovery','card-format-presets','deck-routes','anki'],
    { Menu, Notice: class {constructor(s) {notices.push(s)}}, uiFor: () => (_en,ru) => ru }, { anki:'export {}' })
const basic = ['anki-scan-vault', 'anki-scan-current-note', 'anki-sync-audit-default-deck',
    'anki-preview-current-card', 'anki-open-current-card']
const extras = ['anki-preview-export','edit-shared-fields','add-anki-page-field','move-this-page-id',
    'anki-export-operation-journal','anki-check-cloud-folder','resume-note-format-changes']
const editors = ['anki-preview-current-card','anki-open-current-card','add-anki-page-field','move-this-page-id']

async function fixture() {
    const { 'command-preferences': commands, 'command-context': context } = await modules
    const calls = [], palette = new Map(), cleanups = [], events = {}, ribbon = new EventTarget()
    const editor = { text:'prose', offset:1, getValue(){return this.text}, getCursor(){return {}}, posToOffset(){return this.offset} }
    const view = { file: { path:'Test.md',extension:'md' }, editor }
    const plugin = {
        app: {workspace:{ activeEditor:view,getActiveFile:()=>view.file,
            on(name,callback){ assert.equal(events[name],undefined); events[name]=callback; return name }}},
        fields_dict:{Basic:['Front','Back']},
        settings: {COMMAND_PALETTE_MODE:'basic', CUSTOM_REGEXPS:{}, Syntax:{
            'Begin Note':'START','End Note':'END','Begin Inline Note':'STARTI','End Inline Note':'ENDI' }},
        register(fn){ cleanups.push(fn) }, registerEvent(name){ cleanups.push(()=>delete events[name]) },
        registerDomEvent(el,name,fn,opts){
            el.addEventListener(name,fn,opts)
            cleanups.push(()=>el.removeEventListener(name,fn,opts))
        },
        async saveAllData(){this.saved = structuredClone(this.settings)},
        removeCommand(id){assert.ok(palette.delete(id))},
    }
    function register(action) {
        assert.ok(!palette.has(action.id))
        palette.set(action.id,action)
        action.id='rudonium:'+action.id
        action.name='Rudonium Anki Toolkit: '+action.name
        return action
    }
    for (const id of [...basic,...extras]) {
        const source = {id, name:id, [editors.includes(id)?'editorCallback':'callback']:()=>calls.push(id)}
        commands.registerRudoniumAction(plugin,source,register)
        assert.equal(source.id,id)
    }
    commands.installCommandMenus(plugin,ribbon,()=>calls.push('settings'))
    return {plugin,palette,commands,context,events,ribbon,editor,view,calls,destroy:()=>cleanups.reverse().forEach(fn=>fn())}
}

test('five basic commands, opt-in tools, scoped recovery, rollback, custom choices and unloaded plugin',async()=>{
    const {plugin,palette,commands,calls,destroy} = await fixture()
    assert.deepEqual([...palette.keys()],basic)
    commands.invokeRudoniumAction(plugin,'anki-check-cloud-folder')
    commands.invokeRudoniumAction(plugin,'resume-note-format-changes')
    assert.deepEqual(calls,['anki-check-cloud-folder','resume-note-format-changes'])
    assert.equal(await commands.saveCommandPreferences(plugin,'all'),true)
    assert.equal(palette.size,basic.length+extras.length-1)
    plugin.pendingRuleChange=true
    commands.refreshCommandPalette(plugin)
    assert.ok(palette.has('resume-note-format-changes'))
    plugin.pendingRuleChange=false
    commands.refreshCommandPalette(plugin)
    assert.ok(!palette.has('resume-note-format-changes'))
    const custom=['anki-preview-export','anki-open-current-card']
    await commands.saveCommandPreferences(plugin,'custom',custom)
    assert.deepEqual([...palette.keys()].sort(),[...custom].sort())
    await commands.saveCommandPreferences(plugin,'basic')
    await commands.saveCommandPreferences(plugin,'custom')
    assert.deepEqual([...palette.keys()].sort(),[...custom].sort())
    assert.deepEqual(plugin.saved.COMMAND_PALETTE_CUSTOM,custom)
    for (const [id,c] of palette) assert.equal(c.id,'rudonium:'+id)
    plugin.saveAllData=async()=>{throw Error('Storage unavailable')}
    assert.equal(await commands.saveCommandPreferences(plugin,'basic'),false)
    assert.equal(plugin.settings.COMMAND_PALETTE_MODE,'custom')
    assert.ok(notices.at(-1).includes('сохранить'))
    destroy()
    commands.invokeRudoniumAction(plugin,'anki-check-cloud-folder')
    assert.equal(calls.length,2)
})

test('card actions inspect the real cursor, IDs, markup, code fences and page rules without contacting Anki', async()=>{
    const {plugin,palette,editor,view,calls,context,destroy} = await fixture()
    const preview=palette.get('anki-preview-current-card').editorCheckCallback
    const open=palette.get('anki-open-current-card').editorCheckCallback
    const check=(text, at, expectedPreview, expectedOpen)=>{
        editor.text=text; editor.offset=text.indexOf(at)
        assert.notEqual(editor.offset,-1)
        assert.equal(preview(true,editor,view),expectedPreview,text)
        assert.equal(open(true,editor,view),expectedOpen,text)
    }
    check('ordinary text','text',false,false)
    check('START\nBasic\nFront: Test\nBack: A\nEND','Test',true,false)
    check('START\nBasic\nFront: Test\nBack: A\n<!--ID: 1795150951806 | 2026-12-03-->\nEND','Test',true,true)
    plugin.settings.MARKDOWN_RULES=['block','table'].map((format,i)=>({marker:i?'@table':'@block',model:'Basic',format,
        useAnkiNames:true,fields:[{anki:'Front'},{anki:'Back'}]}))
    const block='@block\nFront: Haus\nBack: дом'
    check(block,'Haus',true,false)
    check(block+'\n<!--ID: 1795150951806 | 2026-12-03-->','дом',true,true)
    check('```md\n'+block+'\n```','Haus',false,false)
    const table='@table\n| ID Anki | Back | Front |\n| --- | --- | --- |\n| <!--ID: 1795150951806--> | дом | Haus |\n| | мышь | Maus |'
    check(table,'Haus',true,true)
    check(table,'Maus',true,false)
    check(table,'Front',false,false)
    plugin.settings.CUSTOM_REGEXPS.Basic='@page'
    check('# Deutsch #anki-page\n<!--ID: 1795150951806-->\n\nHaus','Haus',true,true)
    assert.equal(context.cursorContext(plugin,editor).pageLinked,true)
    assert.deepEqual(calls,[])
    assert.equal(open(false,editor,view),true)
    assert.deepEqual(calls,['anki-open-current-card'])
    view.file.extension='pdf'
    assert.equal(open(false,editor,view),false)
    assert.equal(palette.get('anki-scan-current-note').checkCallback(false),false)
    assert.equal(calls.length,1)
    destroy()
})

test('one editor submenu, keyboard fallback, right click, hidden actions and cleanup',async()=>{
    const {plugin,commands,events,ribbon,view,editor,calls,destroy} = await fixture()
    await commands.saveCommandPreferences(plugin,'custom',[])
    const open=(legacy=false)=>{
        const root=new Menu()
        root.legacy=legacy
        events['editor-menu'](root,editor,view)
        assert.equal(root.items.length,1)
        if (!legacy) return root.items[0].child
        root.items[0].click({view:{innerWidth:100,innerHeight:100}})
        return shown.at(-1)
    }
    assert.equal(open().items.length,2)
    plugin.settings.CUSTOM_REGEXPS.Basic='@page'
    editor.text='# Deutsch #anki-page\n<!--ID: 1795150951806-->\n\nHaus'
    editor.offset=editor.text.indexOf('Haus')
    assert.equal(open().items.length,6)
    const child=open(true)
    child.items[0].click()
    assert.deepEqual(calls,['anki-preview-current-card'])
    const old=view.file
    view.file={path:'Second.md',extension:'md'}
    child.items[1].click()
    assert.equal(calls.length,1)
    view.file=old
    const before = shown.length
    let forwarded = 0
    ribbon.addEventListener('contextmenu',()=>forwarded++)
    const rightClick = () => Object.assign(new Event('contextmenu',{cancelable:true}), {button:2,clientX:12})
    assert.equal(ribbon.dispatchEvent(rightClick()),false)
    assert.equal(forwarded,0)
    assert.equal(shown.length,before+1)
    assert.deepEqual(calls,['anki-preview-current-card'])
    const menu=shown.at(-1)
    assert.equal(menu.items.length,5)
    menu.items.forEach(item=>item.click())
    assert.deepEqual(calls.slice(1),['anki-scan-current-note','anki-preview-export','anki-sync-audit-default-deck','anki-export-operation-journal','settings'])
    destroy()
    assert.equal(menu.hidden,true)
    assert.equal(ribbon.dispatchEvent(rightClick()),true)
    assert.equal(forwarded,1)
    assert.equal(shown.length,before+1)
    assert.equal(events['editor-menu'],undefined)
})

test('non-callable or incompatible submenu APIs still open the keyboard-accessible fallback', async t => {
    const { events, editor, view, calls, destroy } = await fixture()
    t.after(destroy)
    for (const setSubmenu of [null, true, () => ({})]) {
        const root = new Menu()
        root.addItem = configure => Menu.prototype.addItem.call(root, item => {
            item.setSubmenu = setSubmenu
            configure(item)
        })
        events['editor-menu'](root, editor, view)
        assert.equal(root.items.length, 1)
        const before = shown.length
        root.items[0].click({view:{innerWidth:100,innerHeight:100}})
        assert.equal(shown.length, before + 1)
        assert.ok(shown.at(-1) instanceof Menu)
        assert.equal(shown.at(-1).items.length, 2)
    }
    assert.deepEqual(calls, [])
})
