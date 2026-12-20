// SPDX-License-Identifier: GPL-3.0-only
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { load } = require('./benchmark/migration-modules.cjs')

class Element {
    constructor(tag = 'div', {text = '', cls, attr = {}, value} = {}) {
        Object.assign(this, {tag, text, cls, attr, value, children:[]})
    }
    createEl(tag, props) {
        const node = new Element(tag, props)
        this.children.push(node)
        return node
    }
    createDiv(props) { return this.createEl('div', props) }
    createSpan(props) { return this.createEl('span', props) }
    setAttribute(key, value) { this.attr[key] = value }
    empty() { this.children = []; this.text = '' }
    setText(text) { this.empty(); this.text = text }
    focus() { this.focused = true }
    get content() { return this.text + this.children.map(node => node.content).join('') }
    get all() { return [this,...this.children.flatMap(n => n.all)] }
    get svg() { return decodeURIComponent(this.all.find(node => node.tag === 'img').src) }
    find(label) { return this.all.find(node => node.text === label || node.attr['aria-label'] === label) }
}

async function setup(kind, language = 'ru', overrides = {}) {
    const { 'study-rules': rules, 'study-ui': ui } = await load(['study-ui','study-rules','mask-codec','delimited-rule'], {})
    const controls = new Element(), preview = new Element(), summary = new Element()
    const t = (en, ru) => language === 'ru' ? ru : en
    let expression = rules.studyExpression(kind, overrides)
    const options = rules.studyRule(expression)
    ui.paintStudyFormat(summary, options, t)
    const valid = ui.mountStudyOptions(controls, preview, ['Text','Back Extra'], options, t, next => {
        try { expression = rules.studyExpression(next.kind, next); return '' }
        catch (error) { return error.message }
    })
    return { controls, preview, summary, valid, read: () => rules.studyRule(expression), rules }
}

test('study rules display distinct Basic and reversed examples; invalid separators cannot be submitted', async () => {
    const basic = await setup('basic')
    const reverse = await setup('reverse')
    assert.equal(basic.summary.content, 'Вопрос :: Ответ')
    assert.equal(reverse.summary.content, 'Слово ::: Перевод')
    assert.ok(basic.preview.find('1 запись · 1 карточка'))
    assert.ok(reverse.preview.find('1 запись · 2 карточки'))
    const input = reverse.controls.all.find(node => node.tag === 'input')
    for (const invalid of ['',':','||','a','\n']) {
        input.value = invalid
        input.oninput()
        assert.equal(reverse.valid(),false)
        assert.ok(input.focused)
    }
    input.value = '<=>'
    input.oninput()
    assert.equal(reverse.valid(),true)
    assert.equal(reverse.read().separator,'<=>')
    assert.equal(reverse.read().kind,'reverse')
    assert.deepEqual([...reverse.rules.readStudyRow(reverse.read(),reverse.preview.all.find(e=>e.tag==='pre').text)],['Вена','Wien'])
})

test('Cloze shorthand is scoped to marked lines; distinct ordinals preview complementary questions', async () => {
    const { summary, controls, preview, read, rules } = await setup('cloze')
    assert.equal(summary.content,'{{c1::Вена}}')
    const markdown = preview.all.find(node=>node.tag==='pre').text
    assert.deepEqual([...rules.readStudyRow(read(),markdown)],['{{c1::Вена}} — столица {{c2::Австрии}}.',''])
    assert.match(preview.content,/\[…\] — столица Австрии\./)
    assert.match(preview.content,/Вена — столица \[…\]\./)
    const [braces, highlighting] = controls.all.filter(el=>el.attr.role==='switch')
    assert.equal(braces.checked,false)
    assert.equal(highlighting.checked,false)
    for (const choice of [braces, highlighting]) {
        choice.checked = true
        choice.onchange()
        const text = controls.all.find(el=>el.tag==='code' && el.text.startsWith('@cloze ')).text
        assert.deepEqual([...rules.readStudyRow(read(),text)],['{{c1::Вена}} — столица Австрии.',''])
        assert.equal(rules.readStudyRow(read(),text.slice(7)),undefined)
    }
    assert.ok(read().curly && read().highlights)
})

test('image question never embeds a hidden answer, next resets reveal, hide-all and tool selection persist', async () => {
    const { controls, preview, summary, read } = await setup('image','en')
    assert.equal(summary.content,'Image masks')
    assert.doesNotMatch(preview.svg,/das Dach/)
    assert.match(preview.svg,/das Fenster/)
    preview.find('Show answer').onclick()
    assert.match(preview.svg,/das Dach/)
    preview.find('Next card').onclick()
    assert.doesNotMatch(preview.svg,/das Fenster/)
    assert.match(preview.svg,/das Dach/)
    assert.ok(preview.find('2 of 2'))
    const all = controls.all.filter(n=>n.attr.type==='radio')[1]
    all.checked = true
    all.onchange()
    assert.equal(read().hideAll,true)
    assert.doesNotMatch(preview.svg,/das Fenster|das Dach/)
    preview.find('Show answer').onclick()
    assert.match(preview.svg,/das Dach/)
    assert.doesNotMatch(preview.svg,/das Fenster/)
    const tool = controls.all.find(n=>n.tag==='select')
    tool.value = 'polygon'
    tool.onchange()
    assert.equal(read().tool,'polygon')
    assert.equal(read().hideAll,true)
})

async function ruleFixture({ru = false, bound = true, another = false, settingsMode = false} = {}) {
    const t = (en, russian) => ru ? russian : en
    let editor, changes = 0, review
    class View extends Element {
        classList = { add() {}, remove() {} }
        createEl(tag, props) {
            const node = new View(tag, props)
            node.parentElement = this
            this.children.push(node)
            return node
        }
        scrollIntoView() {}
    }
    class Setting {
        constructor(parent) { this.el = parent.createEl('setting') }
        setName(name) { this.el.text = name; return this }
        bind(tag, prop, fn) {
            const control = this.el.createEl(tag)
            control[prop] = control
            control.addOption = () => control
            control.setValue = value => { control.value = value; return control }
            control.onChange = fn => { control.change = fn; return control }
            fn(control)
            return this
        }
        addText(fn) { return this.bind('input','inputEl',fn) }
        addDropdown(fn) { return this.bind('select','selectEl',fn) }
    }
    class Modal {
        contentEl = new View()
        modalEl = new View()
        titleEl = new View()
        open() { editor = this.contentEl; this.onOpen() }
        close() { this.onClose(); editor = undefined }
    }
    const fields = {Basic:['Front','Back'], ...(another ? {Other:['Front','Back']} : {})}
    const api = { Modal, Setting, setIcon(){}, uiFor:()=>t, uiDiagnostic:err=>err.message, installModalLayout(){},
        addRegexpWizard(){}, withFastScanReadLock:(_plugin, fn)=>fn(), reviewRuleChanges:()=>{review?.()},
        readActiveAnkiProfile: async ()=>'Default', checkPinnedAnkiProfile: async ()=>{},
        readNoteTypeSchema:async ()=>({fields}),
        auditRead: async (name, params) => {
            if (name==='modelNamesAndIds') return {Basic:111,Other:222}
            if (name==='multi') return params.actions.map(()=>({error:null,result:{Card:{Front:'{{Front}}',Back:'{{FrontSide}}<hr>{{Back}}'}}}))
            throw Error(name)
        },
    }
    const {'note-type-rule-ui': ui, 'study-rules': rules} = await load(
        ['note-type-rule-ui','note-type-rules','marker-rule-editor','study-rules','study-ui'],api)
    const expression = rules.studyExpression('basic')
    const settings = {CUSTOM_REGEXPS:bound?{Basic:expression}:{},NOTE_TYPE_RULE_MODELS:bound?['Basic']:[]}
    const plugin = {settings,fields_dict:fields,saveAllData:async()=>{changes++}}
    const root = new View()
    if (settingsMode) ui.installNoteTypeRules(root,plugin)
    else ui.renderQuickStartNoteTypeRules(root,plugin,fields,()=>settings,updated=>{changes++;Object.assign(settings,updated)})
    const save = async () => { editor.find(t('Save rule','Сохранить правило')).onclick(); await new Promise(resolve=>setImmediate(resolve)) }
    const add = () => { root.find(t('Add rule','Добавить правило')).onclick(); return editor }
    const edit = () => { root.find(t('Edit','Изменить')).onclick(); return editor }
    return {get changes(){return changes}, get editor(){return editor}, setReview(fn){review=fn}, settings, expression, save, add, edit, rules}
}

test('Add explains the existing separator, prevents a second main rule and still allows a separate @ rule', async () => {
    for (const ru of [false,true]) {
        const f = await ruleFixture({ru})
        const form = f.add()
        const format = form.all.find(el=>el.cls==='rudonium-marker-formats')
        assert.equal(format.children[0].text, ru?'Формат карточки':'Card format')
        const note = form.all.find(el=>el.attr.id === format.attr['aria-describedby'])
        assert.equal(note.attr.role,'status')
        assert.match(note.text,/Basic.*::.*(Edit|Изменить).*@/)
        assert.ok(!form.find(ru?'Основные форматы':'Main formats'))
        assert.deepEqual(format.all.filter(el=>el.attr.type==='radio').map(el=>[el.value,el.checked]),
            [['table',false],['block',true]])
        assert.equal(f.changes,0)
        const marker = form.find(ru?'Маркер':'Marker').children[0]
        marker.value = '@cities'
        marker.oninput()
        await f.save()
        assert.equal(f.changes,1)
        assert.equal(f.settings.CUSTOM_REGEXPS.Basic,f.expression)
        assert.equal(f.settings.MARKDOWN_RULES[0].marker,'@cities')
    }
})

test('Selecting an existing type in Add keeps the original separator, while editing it explicitly replaces it', async () => {
    const f = await ruleFixture({another:true})
    const add = f.add()
    add.find('Anki note type').children[0].change('Basic')
    assert.match(add.content,/Basic.*::.*Edit/)
    assert.equal(f.changes,0)
    add.find('Cancel').onclick()
    const edit = f.edit()
    const input = edit.all.find(el=>el.attr.list)
    input.value = '=>'
    input.oninput()
    await f.save()
    assert.equal(f.editor,undefined)
    assert.equal(f.changes,1)
    assert.equal(f.rules.studyRule(f.settings.CUSTOM_REGEXPS.Basic).separator,'=>')
    assert.deepEqual([...f.settings.NOTE_TYPE_RULE_MODELS],['Basic'])
})

test('Stale Add cannot replace a rule created concurrently with another separator', async () => {
    const f = await ruleFixture({bound:false})
    const form = f.add()
    form.find('Card format').children[0].change('study-basic')
    const input = form.all.find(el=>el.attr.list)
    input.value = '=>'
    input.oninput()
    f.settings.CUSTOM_REGEXPS.Basic = f.expression
    f.settings.NOTE_TYPE_RULE_MODELS.push('Basic')
    await f.save()
    assert.match(form.content,/Basic.*::.*Edit/)
    assert.equal(f.settings.CUSTOM_REGEXPS.Basic,f.expression)
    assert.equal(f.changes,0)
})

test('Typing another model’s separator reports a conflict and focuses the invalid input before saving', async () => {
    const f = await ruleFixture({another:true})
    const form = f.add()
    form.find('Card format').children[0].change('study-basic')
    const input = form.all.find(el=>el.attr.list)
    input.value = '::'
    input.oninput()
    assert.equal(input.attr['aria-invalid'],'true')
    assert.ok(form.all.some(el=>el.attr.role==='alert' && el.text))
    await f.save()
    assert.ok(input.focused)
    assert.equal(f.changes,0)
    input.value = ':::'
    input.oninput()
    assert.equal(input.attr['aria-invalid'],'false')
    await f.save()
    assert.equal(f.changes,1)
    assert.equal(f.rules.studyRule(f.settings.CUSTOM_REGEXPS.Other).separator,':::')
})

test('Concurrent settings updates during card review cannot be silently rolled back', async () => {
    const f = await ruleFixture({settingsMode:true})
    const form = f.edit()
    const input = form.all.find(el=>el.attr.list)
    input.value = '=>'
    input.oninput()
    const concurrent = f.rules.studyExpression('basic',{separator:'<=>'})
    f.setReview(()=>{f.settings.CUSTOM_REGEXPS.Basic = concurrent})
    await f.save()
    assert.equal(f.changes,0)
    assert.equal(f.settings.CUSTOM_REGEXPS.Basic,concurrent)
    assert.match(form.content,/Rules changed during review/)
})

test('Saving a renamed model is blocked when the same model ID already owns a different separator', async () => {
    const f = await ruleFixture({another:true})
    f.settings.STUDY_BINDINGS = {Basic:{id:222,kind:'basic',fields:['Front','Back']}}
    const form = f.add()
    form.find('Card format').children[0].change('study-basic')
    const input = form.all.find(el=>el.attr.list)
    input.value = '=>'
    input.oninput()
    await f.save()
    assert.equal(f.changes,0)
    assert.match(form.content,/same Anki note type/)
    assert.equal(f.settings.CUSTOM_REGEXPS.Other,undefined)
    assert.equal(f.settings.CUSTOM_REGEXPS.Basic,f.expression)
})
