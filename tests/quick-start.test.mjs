// SPDX-License-Identifier: GPL-3.0-only
import createClassList from './dom-class-list.cjs'
import assert from 'node:assert/strict'
import overlay from '../Build/overlay-source.cjs'
import { readFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import { setImmediate } from 'node:timers/promises'
import { test } from 'node:test'

const url = code => 'data:text/javascript;base64,' + Buffer.from(code).toString('base64')
const modules = {}
const source = name => stripTypeScriptTypes(readFileSync(overlay.file(name + '.ts'), 'utf8'), { mode: 'transform' })
function register(name, code) {
    modules[name] = url(code.replace(/from '(?:\.\/)?([\w/-]+)'/g, (match, dep) => {
        assert.ok(modules[dep], 'Missing dependency ' + dep)
        return 'from ' + JSON.stringify(modules[dep])
    }))
}
register('obsidian', `
const createClassList = ${createClassList}
export class Notice {}
export const modals = []
export function setIcon(element, icon) { element.icon = icon }
export class Element {
    constructor(tag = 'div', options = {}) { this.ownerDocument={defaultView:globalThis}; this.tag = tag; this.cls = options.cls; this.text = options.text; this.attr = options.attr || {}; this.children = []; this.classList = createClassList(); this.options = []; this.isConnected = true; this.value = options.value || '' }
    empty() { this.children = [] }
    setText(value) { this.text = value }
    setAttribute(key, value) { this.attr[key] = value }
    getAttribute(key) { return this.attr[key] ?? null }
    querySelector(selector) {
        if (selector === '.rudonium-profile-select') return this.all().find(el => el.cls === 'rudonium-profile-select')
        throw new Error('Unexpected selector: ' + selector)
    }
    querySelectorAll(selector) {
        if (selector === 'details[data-rudonium-settings-group]') return this.all().filter(el => el.tag === 'details' && el.attr['data-rudonium-settings-group'])
        throw new Error('Unexpected selector: ' + selector)
    }
    focus() { this.focused = true }
    select() { this.selected = true }
    scrollIntoView() { this.scrolled = true }
    createEl(tag, options) { const child = new Element(tag, options); child.parent = this; child.parentElement = this; this.children.push(child); return child }
    createSpan(options) { return this.createEl('span', options) }
    createDiv(options) { return this.createEl('div', options) }
    all() { return [this, ...this.children.flatMap(child => child.all())] }
    setValue(value) { this.value = value; return this }
    onChange(callback) { this.change = callback; return this }
    onClick(callback) { this.onclick = callback; return this }
    setDisabled(value) { this.disabled = value; return this }
    setButtonText(value) { this.text = value; return this }
    addOption(value) { this.options.push(value); return this }
}
export class Modal {
    constructor() { this.modalEl = new Element(); this.contentEl = new Element(); this.titleEl = new Element() }
    open() { modals.push(this); this.onOpen?.() }
    close() { modals.pop(); this.onClose() }
}
export class Setting {
    constructor(container) { this.element = container.createEl('setting') }
    setName(value) { this.element.text = value; return this }
    setDesc(value) { this.element.hint = value; return this }
    addDropdown(render) { const select = this.element.createEl('select'); select.selectEl = select; render(select); return this }
    addText(render) { const input = this.element.createEl('input'); input.inputEl = input; render(input); return this }
    addTextArea(render) { const area = this.element.createEl('textarea'); area.inputEl = area; render(area); return this }
    addToggle(render) { render(this.element.createEl('toggle')); return this }
    addButton(render) { const button = this.element.createEl('button'); button.buttonEl = button; render(button); return this }
}
`)
register('anki-profile', "export class AnkiProfileError extends Error { constructor(reason) { super(reason); this.reason=reason } }; export const hasUnownedAnkiSetup = p => !p.settings.ACTIVE_SETUP_PROFILE && !Object.keys(p.settings.ANKI_PROFILE_SETUPS ?? {}).length && !Object.keys(p.file_hashes ?? {}).length && !p.added_media?.length; export const profileProblemText = err => err.message; export const expectedAnkiProfile = () => undefined; export const checkPinnedAnkiProfile = async name => { if (await profile.read() !== name) throw new AnkiProfileError('mismatch'); }; export const profile = { read: async () => 'Default profile' }; export const readActiveAnkiProfile = () => profile.read(); export const readAnkiProfiles = async () => profile.names ? profile.names() : ['Default profile','Second']")
register('anki-profile-ui', 'export function dismissProfileDialogs() {}; export async function connectAnkiProfileSelection(plugin, name, signal) { if (plugin.pickProfile) await plugin.pickProfile(name, signal) }')
register('rule-lifecycle', 'export const reviewRuleChanges = async (...args) => args[0].reviewRuleChanges?.(...args.slice(1))')
register('anki-study-state', "export const deckKind = { read: async () => 'ordinary' }; export const readAnkiDeckKind = name => deckKind.read(name)")
register('card-preview-render', 'export const readCardTemplateVariants = () => {}; export const buildBasicCardVariants = () => []')
register('card-preview-ui', 'export const openCardPreview = () => {}; export const previewFieldText = (_document, html) => html')
register('modal-layout', 'export const installModalLayout = () => {}')
register('status-notice', source('status-notice'))
register('dialog-confirmation', 'export const replies = []; export const confirmDialog = async () => replies.shift() ?? true; export const confirmDiscardChanges = confirmDialog')

register('sync-audit', `
export const schema = {names: ['Basic','Other'], fields: {Basic: ['Front','Back','Source'], Other: ['Q','A']}}
export async function auditRead(action, params) {
    if (action === 'deckNames') return ['Default','Cities']
    if (action === 'modelNames') return [...schema.names]
    if (action === 'modelNamesAndIds' && schema.ids) return {...schema.ids}
    if (action === 'multi') return params.actions.map(a => ({error: null, result: a.action === 'modelTemplates' ?
        schema.templates?.[a.params.modelName] ?? null : [...schema.fields[a.params.modelName]]}))
    throw Error('Unexpected Anki action: ' + action)
}`)
register('fast-scan', 'export const withFastScanReadLock = async (_plugin, task) => task(); export const savePluginDataInOrder = async (_plugin, task) => task()')
register('settings-layout', source('settings-layout'))
register('custom-regexp-worker', `export const customRegexpKey = p => p.source; export const matchCustomRegexps = async (sample, [p]) => new Map([[p.source, [...sample.matchAll(new RegExp(p.source, p.flags))]]])`)
register('folder-tree', `
export const vaultFolderEntries = () => [{path:'Cards'},{path:'Special'}]
export function createFolderTree(parent, options) {
    for (const entry of options.entries) options.renderAction(parent, parent, entry)
    return {focus() {}}
}`)
register('page-migration-context', "export const detectMigrationFolders = async () => ['Cards']")
register('page-migration', `
export const previewPageMigration = async (plugin, options, signal, progress) => plugin.preview(options, signal, progress)
export const migrationBackupDirectory = async () => '/backups/test vault'
export const applyPageMigration = async (plugin, ...args) => plugin.apply(...args)
`)
for (const name of ['interface-language', 'sync-outcome', 'page-id-location', 'plugin-identity', 'copy-block', 'card-format-presets', 'delimited-rule', 'mask-codec', 'study-rules', 'study-ui', 'study-detection', 'note-type-rules', 'id-marker-literals', 'regexp-wizard', 'note-type-refresh', 'marker-rule-settings', 'marker-rule-editor', 'note-type-rule-ui', 'page-migration-ui', 'first-connection']) register(name, source(name))

const { modals, Element } = await import(modules.obsidian)
const { cardFormatPresets, regexpTemplates } = await import(modules['card-format-presets'])
const { installNoteTypeRules, renderQuickStartNoteTypeRules } = await import(modules['note-type-rule-ui'])
const { registerSetupCommand, verifyFirstConnection } = await import(modules['first-connection'])
const { schema } = await import(modules['sync-audit'])
const { profile, AnkiProfileError } = await import(modules['anki-profile'])
function offline(t) {
    const original = profile.read
    profile.read = async () => { throw new AnkiProfileError('unreachable') }
    t.after(() => { profile.read = original })
}
const row = (el, name) => { const found = el.all().find(item => item.tag !== 'option' && item.text === name) ?? el.all().find(item => item.text === name); assert.ok(found, 'control: ' + name); return found }
const select = (el, label, value) => row(el, label).children[0].change(value)
const click = (el, label) => row(el, label).onclick()
function markerChoices(form) {
    const group = form.all().find(el => el.cls === 'rudonium-marker-formats')
    assert.equal(group.tag, 'fieldset')
    assert.equal(group.children[0].tag, 'legend')
    const choices = group.all().filter(el => el.attr.type === 'radio')
    assert.deepEqual(choices.map(el => el.value), ['table','block'])
    assert.ok(choices[0].attr.name && choices[0].attr.name === choices[1].attr.name)
    assert.equal(choices.filter(el => el.checked).length, 1)
    return choices
}
function chooseMarker(form, format) {
    const choices = markerChoices(form)
    for (const radio of choices) radio.checked = radio.value === format
    choices.find(radio => radio.checked).onchange()
}
const settle = () => setImmediate()
async function addLegacyRule(parent) {
    click(parent, 'Add rule')
    assert.equal(row(modals.at(-1).contentEl, 'Card format').children[0].value, 'explicit')
    await settle()
}
const id = 'rudonium-anki-toolkit'

function setupCommand(plugin) {
    let command
    plugin.addCommand = value => {command = value}
    plugin.app.workspace ??= {onLayoutReady() {}}
    registerSetupCommand(plugin, task => task(), () => !!plugin.stopped)
    assert.equal(command.id, 'ankiconnect-first-run')
    return command
}
function freshSetup(settings, save) {
    const plugin = {manifest: {id}, app: {}, settings, fields_dict: {}, note_types: [], register() {},
        saveAllData: async () => save({settings: plugin.settings, fields_dict: plugin.fields_dict})}
    const command = setupCommand(plugin)
    command.callback()
    return plugin
}
test('Quick Start opens after layout once per session and reopens after a dismissed window on the next launch', async () => {
    let ready
    const plugin = {settings:{Defaults:{Deck:'Default'}}, fields_dict:{}, register(){}, app:{workspace:{onLayoutReady(cb){ready=cb}}}}
    const before = modals.length
    const command = setupCommand(plugin)
    assert.equal(command.name,'Quick Start')
    assert.equal(modals.length,before)
    ready(); await settle()
    assert.equal(modals.length,before + 1)
    assert.equal(modals.at(-1).titleEl.text,'Quick Start')
    modals.at(-1).close()
    setupCommand(plugin)
    ready(); await settle()
    assert.equal(modals.length,before)
    command.callback()
    assert.equal(modals.length,before + 1)
    modals.at(-1).close()
    const reopened = {...plugin}
    setupCommand(reopened)
    ready(); await settle()
    assert.equal(modals.length, before + 1)
    modals.at(-1).close()
    reopened.stopped=true
    ready(); await settle()
    assert.equal(modals.length,before)
})
test('automatic Quick Start follows dismissal of the migration receipt and reports the confirmed models', async () => {
    const before = modals.length, migration = new AbortController()
    const plugin = {settings:{Defaults:{Deck:'Default'}, QUICK_START_STATUS:'pending', NOTE_TYPE_RULE_MODELS:['Basic','Other']},
        fields_dict:{}, register(){}, addCommand(){}, app:{workspace:{onLayoutReady(cb){cb()}}}, async saveAllData(){}}
    registerSetupCommand(plugin, task => task(), () => false, migration.signal)
    await settle()
    assert.equal(modals.length,before)
    migration.abort(); await settle()
    assert.equal(modals.length,before + 1)
    const form = modals.at(-1).contentEl
    click(form,'Save Setup'); await settle()
    assert.ok(row(form,'Anki note types: Basic, Other'))
    click(form,'Done')
    assert.equal(modals.length,before)
})

test('Quick Start omits the startup preference and honours a saved dismissal when offline', async t => {
    offline(t)
    const before = modals.length
    for (const status of ['pending', 'dismissed', 'complete']) {
        let ready
        const plugin = {settings:{Defaults:{Deck:'Default'}, QUICK_START_STATUS:status}, fields_dict:{},
            app:{workspace:{onLayoutReady(cb){ready=cb}}}, register(){},
            async saveAllData(){assert.fail('Opening or cancelling offline setup must not change its status')}}
        const command = setupCommand(plugin)
        ready(); await settle()
        assert.equal(modals.length, before + Number(status === 'pending'))
        if (status !== 'pending') command.callback()
        await settle()
        const form = modals.at(-1).contentEl
        assert.ok(!form.all().some(item => item.attr?.type === 'checkbox'))
        assert.ok(!form.all().some(item => item.text === 'Save Setup'))
        click(form, 'Check Connection'); await settle()
        click(form, 'Cancel'); await settle()
        assert.equal(plugin.settings.QUICK_START_STATUS, status)
        assert.equal(modals.length, before)
    }
})

test('legacy block-only profile retains its custom delimiters, optional fields and export settings after Quick Start', async t => {
    const originalFields = schema.fields, originalNames = schema.names
    schema.names = ['Basic','EnDic26']
    schema.fields = {Basic:['Front','Back'], EnDic26:['Word','Translation','File','Context']}
    t.after(() => { schema.fields = originalFields; schema.names = originalNames })
    const settings = { Defaults:{Deck:'Cities',Tag:'vocabulary','Add File Link':true,'Add Context':true,'Scheduling Interval':15},
        Syntax:{'Begin Note':'CARD','End Note':'ENDCARD'}, CUSTOM_REGEXPS:{Basic:'',EnDic26:''},
        FILE_LINK_FIELDS:{Basic:'Front',EnDic26:'File'}, CONTEXT_FIELDS:{Basic:'Front',EnDic26:'Context'},
        FOLDER_DECKS:{Cards:'Cities'}, FOLDER_TAGS:{Cards:'study'},
        SYNC_CHANGE_HISTORY:false, BIDIRECTIONAL_SYNC:false, INTERFACE_LANGUAGE:'ru' }
    let saved
    const plugin = {settings, fields_dict:{}, app:{}, note_types:[], register(){},
        async saveAllData() { saved = structuredClone(settings) } }
    const before = structuredClone(settings)
    setupCommand(plugin).callback()
    const modal = modals.at(-1)
    await settle()
    const types = row(modal.contentEl, 'Правила Markdown').parent
    assert.equal(types.tag,'fieldset')
    assert.ok(row(types, 'EnDic26')); assert.ok(row(types, 'CARD / ENDCARD'))
    assert.ok(!modal.contentEl.all().some(el => ['Basic', 'Формат карточки', 'Поле ссылки на файл', 'Поле контекста'].includes(el.text)))
    click(modal.contentEl,'Изменить')
    const editor = modals.at(-1).contentEl
    assert.equal(row(editor, 'Формат карточки').children[0].value, 'explicit')
    assert.equal(row(editor, 'Поле ссылки на файл').children[0].value, 'File')
    const mappings = editor.all().filter(el => el.cls === 'rudonium-rule-mapping')
    assert.deepEqual(mappings.map(item => item.children[0].text), ['Поле ссылки на файл', 'Поле контекста'])
    assert.ok(mappings.every(item => item.children.length === 1 && item.parent.cls === 'rudonium-rule-mappings'))
    assert.equal(row(editor, 'Поле контекста').children[0].value, 'Context')
    assert.ok(editor.all().some(el => el.text?.startsWith('CARD\nEnDic26\nWord: Какую русскую народную роспись') && el.text.endsWith('Хохлома\nENDCARD')))
    click(editor, 'Отмена')
    click(modal.contentEl,'Сохранить настройки'); await settle()
    for (const [key,value] of Object.entries(before)) assert.deepEqual(saved[key], value, key)
    assert.equal(saved.QUICK_START_STATUS,'complete')
    assert.ok(row(modal.contentEl, 'Тип записи Anki: EnDic26'))
    assert.deepEqual(modal.contentEl.all().filter(item => item.tag === 'button').map(item => item.text), ['Готово'])
    click(modal.contentEl, 'Готово')
})

test('Quick Start offers a complete local AnkiConnect example and copies only the selected value', async t => {
    offline(t)
    let reject = false
    const copied = []
    let clipboardAccesses = 0, clipboardReads = 0
    const clipboard = { read() { clipboardReads++ }, readText() { clipboardReads++ }, async writeText(text) {
        if (reject) throw new Error('permission denied')
        copied.push(text)
    } }
    const original = Object.getOwnPropertyDescriptor(navigator, 'clipboard')
    Object.defineProperty(navigator, 'clipboard', { configurable: true, get() { clipboardAccesses++; return clipboard } })
    t.after(() => original ? Object.defineProperty(navigator, 'clipboard', original) : delete navigator.clipboard)
    for (const [lang, title, check, copy, manual] of [
        ['en', 'Set up AnkiConnect', 'Check Connection', 'Copied.', 'Select the text above and copy it manually.'],
        ['ru', 'Как настроить AnkiConnect', 'Проверить соединение', 'Скопировано.', 'Выделите текст выше и скопируйте его вручную.'],
    ]) {
        const accessesBeforeOpening = clipboardAccesses
        freshSetup({ INTERFACE_LANGUAGE: lang, Defaults: { Deck: 'Default' }, CUSTOM_REGEXPS: {} },
            () => assert.fail('Reading setup instructions must not change settings'))
        const modal = modals.at(-1)
        await settle()
        const guide = row(modal.contentEl, title).parent
        const elements = guide.all()
        const [addon, origin, json] = elements.filter(el => el.tag === 'code').map(el => el.text)
        const readme = readFileSync(new URL('../' + (lang === 'en' ? 'README.md' : 'README.ru.md'), import.meta.url), 'utf8')
        const jsonBlock = readme.match(/```json\s*([\s\S]*?)```/)
        assert.ok(jsonBlock, lang + ' README must include an AnkiConnect configuration example')
        const example = JSON.parse(jsonBlock[1])
        assert.equal(addon, '2055492159')
        assert.equal(origin, '"app://obsidian.md"')
        assert.deepEqual(JSON.parse(json), example)
        assert.deepEqual(elements.filter(el => el.tag === 'a').map(el => el.attr.href), [
            'https://apps.ankiweb.net/', 'https://ankiweb.net/shared/info/2055492159'])
        const buttons = elements.filter(el => el.tag === 'button')
        const labels = lang === 'en'
            ? ['Copy add-on code', 'Copy Obsidian address', 'Copy example JSON']
            : ['Скопировать код дополнения', 'Скопировать адрес Obsidian', 'Скопировать пример JSON']
        assert.deepEqual(buttons.map(button => button.attr['aria-label']), labels)
        const statuses = elements.filter(el => el.attr.role === 'status')
        assert.equal(copied.length, 0)
        assert.equal(clipboardAccesses, accessesBeforeOpening)
        for (const [index, button] of buttons.entries()) {
            assert.equal(button.text, undefined)
            assert.equal(button.icon, 'copy')
            assert.equal(button.attr.type, 'button')
            assert.equal(button.attr.title, undefined)
            assert.equal(button.parent.children[0].children[0].text, [addon, origin, json][index])
            button.onclick()
            await settle()
            assert.equal(statuses[index].text, copy)
        }
        assert.deepEqual(copied.splice(0), [addon, origin, json])
        assert.equal(clipboardReads, 0)
        reject = true
        buttons[2].onclick()
        await settle()
        assert.equal(statuses[2].text, manual)
        assert.equal(copied.length, 0)
        assert.equal(row(modal.contentEl, check).disabled, false)
        reject = false
        modal.close()
    }
})
test('opening Quick Start automatically checks Anki once, offers help only after failure and retries in place', async t => {
    const original = profile.read
    t.after(() => { profile.read = original })
    for (const [language, check, help, checking, offline, connected] of [
        ['en', 'Check Connection', 'Set up AnkiConnect', 'Checking Anki connection…', 'No connection to Anki', 'Connected to Anki'],
        ['ru', 'Проверить соединение', 'Как настроить AnkiConnect', 'Проверяем соединение с Anki…', 'Нет соединения с Anki', 'Подключено к Anki'],
    ]) {
        let rejectCheck
        profile.read = () => new Promise((_resolve, reject) => { rejectCheck = reject })
        freshSetup({INTERFACE_LANGUAGE:language, Defaults:{Deck:'Default'}}, () => assert.fail('check must be read-only'))
        const modal = modals.at(-1), el = modal.contentEl
        assert.ok(row(el,checking))
        assert.equal(row(el, language === 'en' ? 'Cancel' : 'Отмена').attr['data-rudonium-close-action'], 'true')
        assert.ok(!el.all().some(item => item.text === help || item.text === check))
        rejectCheck(new AnkiProfileError('unreachable')); await settle()
        const guideText = language === 'en' ? 'Quick Start guide' : 'Руководство по быстрому старту'
        const guideUrl = 'https://gitflic.ru/project/dashiwak/rudonium-anki-toolkit/blob?file=docs/' + language + '/quick-start.md'
        assert.ok(row(el,offline))
        assert.equal(row(el,guideText).attr.href, guideUrl)
        assert.match(row(el,offline).parent.children[1].text, /AnkiConnect/)
        assert.equal(row(el,help).parent.open,false)
        profile.read = original
        click(el,check); await settle()
        assert.ok(row(modal.titleEl,connected))
        assert.equal(row(el,guideText).attr.href, guideUrl)
        assert.equal(row(el,language === 'en' ? 'Anki deck' : 'Колода Anki').children[0].value, 'Default')
        assert.ok(!el.all().some(item => item.text === help || item.text === check))
        modal.close()
    }
})
function quickProfile(el) {
    return el.all().find(item => item.tag === 'select' && item.attr['aria-label'] === 'Anki profile')
}
async function chooseProfile(el, name) {
    const list = quickProfile(el)
    assert.ok(list, 'connected profile dropdown')
    list.value = name
    await list.onchange()
    await settle()
}

test('a fresh pending setup chooses the first returned profile, while a known vault keeps its active collection', async t => {
    const original = profile.read, names = profile.names
    t.after(() => { profile.read = original; profile.names = names })
    profile.names = async () => ['Zulu', 'Alpha']
    let active = 'Alpha'
    profile.read = async () => active
    for (const [extra, expected] of [[{}, 'Zulu'], [{ ACTIVE_SETUP_PROFILE: 'Alpha' }, 'Alpha'],
        [{ EXPECTED_ANKI_PROFILE: 'Alpha' }, 'Alpha'], [{ ANKI_PROFILE_SETUPS: { Alpha: {} } }, 'Alpha']]) {
        active = 'Alpha'
        const plugin = freshSetup({ QUICK_START_STATUS: 'pending', Defaults: { Deck: 'Default' }, ...extra }, () => assert.fail('unexpected save'))
        plugin.pickProfile = async name => { active = name }
        await settle()
        const modal = modals.at(-1), select = quickProfile(modal.contentEl)
        assert.equal(select.value, expected)
        assert.deepEqual(select.children.map(item => item.value), ['Zulu', 'Alpha'])
        modal.close()
    }
})

test('a pending setup without profile-list support reads the open collection without switching', async t => {
    const original = profile.read, names = profile.names
    t.after(() => { profile.read = original; profile.names = names })
    profile.names = async () => { throw new AnkiProfileError('profileList') }
    profile.read = async () => 'Study'
    const plugin = freshSetup({ QUICK_START_STATUS: 'pending', Defaults: { Deck: 'Default' } }, () => assert.fail('unexpected save'))
    plugin.pickProfile = async () => assert.fail('unexpected profile switch')
    await settle()
    const modal = modals.at(-1)
    assert.ok(row(modal.contentEl, 'Study'))
    assert.equal(quickProfile(modal.contentEl), undefined)
    modal.close()
})

test('Quick Start hides the profile offline and switches to the selected live Anki profile in the same window', async t => {
    const original = profile.read
    t.after(() => { profile.read = original })
    profile.read = async () => { throw new AnkiProfileError('unreachable') }
    const plugin = freshSetup({ Defaults: { Deck: 'Default' }, CUSTOM_REGEXPS: {} }, () => assert.fail('unexpected save'))
    const modal = modals.at(-1), el = modal.contentEl
    try {
        await settle()
        assert.ok(!quickProfile(el))
        assert.ok(!el.all().some(item => item.text === 'Anki profile'))
        let name = 'Default profile'
        profile.read = async () => name
        const selections = []
        plugin.pickProfile = async (target, signal) => { signal.throwIfAborted(); selections.push(target); name = target }
        click(el, 'Check Connection'); await settle()
        assert.deepEqual(quickProfile(el).children.map(x => x.value), ['Default profile','Second'])
        assert.equal(quickProfile(el).value, 'Default profile')
        await chooseProfile(el, 'Default profile')
        assert.deepEqual(selections, [])
        await chooseProfile(el, 'Second')
        assert.deepEqual(selections, ['Second'])
        assert.equal(modals.at(-1), modal)
        assert.equal(quickProfile(el).value, 'Second')
        assert.equal(quickProfile(el).focused, true)
        assert.ok(row(el, 'Anki deck'))
        assert.equal(plugin.settings.ACTIVE_SETUP_PROFILE, undefined)
    } finally { modal.close() }
})

test('old AnkiConnect without a profile list keeps the confirmed profile and deck usable', async t => {
    profile.names = async () => { throw new AnkiProfileError('profileList') }
    t.after(() => { delete profile.names })
    freshSetup({ Defaults:{ Deck:'Default' }, CUSTOM_REGEXPS:{} }, () => assert.fail('unexpected save'))
    const modal = modals.at(-1)
    try {
        await settle()
        assert.ok(row(modal.contentEl, 'Default profile'))
        assert.ok(!quickProfile(modal.contentEl))
        assert.ok(row(modal.contentEl, 'Anki deck'))
    } finally { modal.close() }
})

test('a pinned profile mismatch allows selecting the expected collection without saving the other deck', async t => {
    const original = profile.read
    t.after(() => { profile.read = original })
    let name='Second'
    profile.read=async () => name
    const plugin=freshSetup({Defaults:{Deck:'Default'},REQUIRE_ANKI_PROFILE:true,EXPECTED_ANKI_PROFILE:'Default profile'}, () => assert.fail('unexpected save'))
    plugin.pickProfile=async target => { name=target }
    const modal=modals.at(-1), el=modal.contentEl
    try {
        await settle()
        assert.equal(quickProfile(el).value, 'Second')
        assert.ok(!el.all().some(item=>item.text==='Anki deck'))
        await chooseProfile(el,'Default profile')
        assert.equal(quickProfile(el).value,'Default profile')
        assert.ok(row(el,'Anki deck'))
    } finally { modal.close() }
})

test('a refused switch preserves the active deck and a disconnected switch hides the selector', async () => {
    const plugin = freshSetup({ Defaults: { Deck: 'Cities' }, CUSTOM_REGEXPS: {} }, () => assert.fail('unexpected save'))
    const modal = modals.at(-1), el = modal.contentEl
    try {
        await settle()
        plugin.pickProfile = async () => { throw new AnkiProfileError('loadRefused') }
        await chooseProfile(el, 'Second')
        assert.ok(row(el, 'loadRefused'))
        click(el, 'Check Connection'); await settle()
        assert.equal(quickProfile(el).value, 'Default profile')
        assert.equal(row(el, 'Anki deck').children[0].value, 'Cities')
        plugin.pickProfile = async () => { throw new AnkiProfileError('unreachable') }
        await chooseProfile(el, 'Second')
        assert.ok(row(el, 'No connection to Anki'))
        assert.ok(!quickProfile(el))
    } finally { modal.close() }
})

test('manual profile change between a confirmed switch and schema read cannot open the wrong setup', async () => {
    const plugin = freshSetup({ Defaults: { Deck: 'Cities' }, CUSTOM_REGEXPS: {} }, () => assert.fail('unexpected save'))
    const modal = modals.at(-1), el = modal.contentEl
    try {
        await settle()
        plugin.pickProfile = async () => {}
        await chooseProfile(el, 'Second')
        assert.ok(row(el, 'changed'))
        assert.ok(!el.all().some(item => item.text === 'Anki deck'))
        click(el, 'Check Connection'); await settle()
        assert.equal(quickProfile(el).value, 'Default profile')
    } finally { modal.close() }
})

test('Quick Start keeps the edited deck when profile selection or native dismissal is declined', async () => {
    const { replies } = await import(modules['dialog-confirmation'])
    const plugin = freshSetup({ Defaults: { Deck: 'Default' }, CUSTOM_REGEXPS: {} }, () => assert.fail('unexpected save'))
    const modal = modals.at(-1), el = modal.contentEl
    await settle()
    let selections = 0
    plugin.pickProfile = () => { selections++ }
    row(el, 'Anki deck').children[0].setValue('Cities').change('Cities')
    replies.push(false)
    await chooseProfile(el, 'Second')
    assert.equal(selections, 0)
    assert.equal(row(el, 'Anki deck').children[0].value, 'Cities')
    replies.push(false)
    modal.close(); await settle()
    assert.equal(modals.at(-1), modal)
    assert.equal(plugin.settings.Defaults.Deck, 'Default')
    replies.push(true)
    modal.close(); await settle()
    assert.ok(!modals.includes(modal))
})

test('closing Quick Start while the automatic check is running never opens another window or saves', async t => {
    const original = profile.read
    let resume
    profile.read = () => new Promise(resolve => { resume = resolve })
    t.after(() => { profile.read = original })
    const before = modals.length
    freshSetup({Defaults:{}}, () => assert.fail())
    const modal = modals.at(-1)
    modal.close()
    profile.read = original
    resume('Default profile'); await settle()
    assert.equal(modals.length, before)
    assert.equal(modal.contentEl.children.length,0)
})
test('the same profile recovers pending choices after an offline Save; switching profiles resets the draft', async t => {
    const original = profile.read
    t.after(() => { profile.read = original })
    const plugin = freshSetup({ Defaults: { Deck: 'Default' }, CUSTOM_REGEXPS: {} }, () => assert.fail('read-only check'))
    const modal = modals.at(-1), el = modal.contentEl
    try {
        await settle()
        select(el,'Anki deck','Cities')
        await addLegacyRule(el)
        const editor = modals.at(-1).contentEl
        select(editor,'Anki note type','Other'); click(editor,'Save rule'); await settle()
        assert.ok(row(el,'Other'))
        profile.read = async () => { throw new AnkiProfileError('unreachable') }
        click(el,'Save Setup'); await settle()
        assert.ok(row(el,'No connection to Anki'))
        assert.ok(!el.all().some(item => item.text === 'Save Setup'))
        profile.read = original
        click(el,'Check Connection'); await settle()
        assert.equal(row(el,'Anki deck').children[0].value,'Cities')
        assert.ok(row(el,'Other'))
        profile.read = async () => 'Another profile'
        click(el,'Save Setup'); await settle()
        click(el,'Check Connection'); await settle()
        assert.equal(row(el,'Anki deck').children[0].value,'Default')
        assert.ok(!el.all().some(item => item.text === 'Other'))
        assert.deepEqual(plugin.settings,{ Defaults: { Deck: 'Default' }, CUSTOM_REGEXPS: {} })
    } finally { modal.close() }
})
test('Quick Start shows compact legacy rows, a grouped pair of markers and one add action', async () => {
    const { standardKnowledgeExpression } = await import(modules['card-format-presets'])
    freshSetup({ Defaults: { Deck: 'Default' }, CUSTOM_REGEXPS: { Basic: '', Other: standardKnowledgeExpression },
        Syntax: { 'Begin Note': '!--', 'End Note': '!---' }, NOTE_TYPE_RULE_MODELS: ['Basic'],
        MARKDOWN_RULES: ['block', 'table'].map((format, i) => ({
            model: 'Deutsch', format, marker: i ? '@table' : '@block', fields: [{ anki: 'A', markdown: 'A' }], useAnkiNames: true,
        })) }, () => assert.fail('opening Quick Start must not persist the draft'))
    const wizard = modals.at(-1), el = wizard.contentEl
    try {
        await settle()
        const rules = row(el, 'Markdown rules').parent
        assert.equal(row(rules, '!-- / !---').parent, row(rules, 'Basic').parent)
        assert.equal(row(rules, 'R, F=, B=').parent, row(rules, 'Other').parent)
        assert.equal(el.all().filter(item => item.text === 'Add rule').length, 1)
        const summary = row(rules, 'Deutsch').parent
        assert.equal(summary.tag, 'summary')
        assert.equal(summary.parent.open, false)
        assert.ok(row(summary, '2 rules'))
        assert.ok(row(summary, 'Table'))
        assert.ok(row(summary, 'Text block'))
        assert.ok(row(row(rules, '@block').parent, 'Edit'))
        assert.ok(row(row(rules, '@table').parent, 'Edit'))
    } finally { wizard.close() }
})
test('first setup saves the verified schema and deck without silently assigning a format', async () => {
    const before = modals.length
    let written
    const plugin = freshSetup({Defaults:{Deck:'Default'},CUSTOM_REGEXPS:{}}, data => { written = data })
    const modal = modals.at(-1), el = modal.contentEl
    await settle()
    select(el,'Anki deck','Cities')
    const types = row(el, 'Markdown rules').parent
    assert.equal(types.tag, 'fieldset')
    assert.ok(row(types,'No rules yet'))
    assert.equal(row(el, 'Add rule').parent.parent, row(el, 'Quick Start guide').parent)
    assert.ok(!el.all().some(item => ['Card format','Anki note type','File link field','More options','Migrate existing card files','Regular expression wizard'].includes(item.text)))
    click(el,'Save Setup'); await settle()
    assert.deepEqual(plugin.note_types,schema.names)
    assert.equal(written.settings.QUICK_START_STATUS,'complete')
    assert.equal(written.settings.Defaults.Deck,'Cities')
    assert.deepEqual(written.settings.CUSTOM_REGEXPS,{Basic:'',Other:''})
    assert.equal(written.settings.NOTE_TYPE_RULE_MODELS,undefined)
    assert.ok(row(el,'Deck: Cities. No note-type rules selected.'))
    assert.deepEqual(el.all().filter(item => item.tag === 'button').map(item => item.text), ['Done'])
    click(el,'Done')
    assert.equal(modals.length,before)
})
test('Quick Start applies reviewed card changes once, after the edited rules are saved', async () => {
    const actions = []
    const settings = { Defaults:{Deck:'Default'}, CUSTOM_REGEXPS:{Basic:''}, NOTE_TYPE_RULE_MODELS:['Basic'] }
    const original = structuredClone(settings)
    let rejectSave = true
    const plugin = { settings, fields_dict:schema.fields, app:{}, register(){},
        async saveAllData() { actions.push('save'); if (rejectSave) throw Error('write failed') },
        async reviewRuleChanges(before, after, fields, signal, name, switching) {
            assert.equal(before.CUSTOM_REGEXPS.Basic, '')
            assert.equal(after.CUSTOM_REGEXPS.Basic, '@page')
            assert.equal(name, 'Default profile')
            assert.equal(switching, false)
            actions.push('review')
            return async () => { assert.equal(plugin.settings.CUSTOM_REGEXPS.Basic, '@page'); actions.push('apply') }
        } }
    setupCommand(plugin).callback(); await settle()
    const modal = modals.at(-1), el = modal.contentEl
    try {
        click(el,'Edit')
        const editor = modals.at(-1).contentEl
        select(editor,'Card format','page'); click(editor,'Save rule'); await settle()
        assert.deepEqual(actions, [])
        click(el,'Save Setup'); await settle()
        assert.deepEqual(actions,['review','save'])
        assert.deepEqual(settings,original)
        rejectSave = false
        click(el,'Save Setup'); await settle()
        assert.deepEqual(actions,['review','save','review','save','apply'])
        click(el,'Done')
    } finally { if (modals.at(-1)===modal) modal.close() }
})

test('after saving the rule an interrupted card conversion shows its recovery message and a single Done action', async () => {
    let saved
    const plugin = freshSetup({ Defaults:{Deck:'Default'}, CUSTOM_REGEXPS:{Basic:''}, NOTE_TYPE_RULE_MODELS:['Basic'] },
        data => { saved=structuredClone(data.settings) })
    plugin.reviewRuleChanges = async () => async () => { throw Error('Use the resume command.') }
    const modal = modals.at(-1), el = modal.contentEl
    try {
        await settle()
        click(el,'Edit')
        const editor = modals.at(-1).contentEl
        select(editor,'Card format','page'); click(editor,'Save rule'); await settle()
        click(el,'Save Setup'); await settle()
        assert.equal(saved.CUSTOM_REGEXPS.Basic,'@page')
        assert.equal(plugin.settings.CUSTOM_REGEXPS.Basic,'@page')
        assert.ok(row(el,'Use the resume command.'))
        assert.deepEqual(el.all().filter(x => x.tag==='button').map(x => x.text), ['Done'])
        click(el,'Done')
    } finally { if (modals.at(-1)===modal) modal.close() }
})

test('Cancel or failed Save does not persist staged rules, deck, schema, or profile', async () => {
    const settings = { Defaults: { Deck: 'Default' }, CUSTOM_REGEXPS: { Basic: '', Other: 'Q=(.+)' },
        FILE_LINK_FIELDS: { Other: 'Q' }, CONTEXT_FIELDS: { Basic: 'Source' }, NOTE_TYPE_RULE_MODELS: ['Basic'],
        EXPECTED_ANKI_PROFILE: 'Default profile', REQUIRE_ANKI_PROFILE: true }
    const snapshot = structuredClone(settings)
    const plugin = { settings, fields_dict: schema.fields, app: {}, register() {}, saveAllData: async () => { throw Error('write failed') } }
    const cmd = setupCommand(plugin)
    for (const attemptSave of [false, true]) {
        cmd.callback(); await settle()
        const modal = modals.at(-1), el = modal.contentEl
        click(el,'Edit')
        const editor = modals.at(-1).contentEl
        select(editor,'Card format','page')
        click(editor,'Save rule'); await settle()
        select(el,'Anki deck','Cities')
        assert.deepEqual(settings,snapshot)
        if (attemptSave) {
            click(el,'Save Setup'); await settle()
            assert.ok(row(el,'write failed'))
        }
        modal.close(); await settle()
        assert.deepEqual(settings,snapshot)
        assert.equal(plugin.fields_dict,schema.fields)
    }
})
test('schema drift aborts a save and a retry loads current fields before accepting another edit', async t => {
    const fields = schema.fields
    t.after(() => { schema.fields = fields })
    let saved
    freshSetup({ Defaults:{Deck:'Cities'}, CUSTOM_REGEXPS:{} }, data => { saved = data })
    const modal = modals.at(-1), el = modal.contentEl
    await settle()
    await addLegacyRule(el)
    select(modals.at(-1).contentEl,'File link field','Source')
    click(modals.at(-1).contentEl,'Save rule'); await settle()
    schema.fields = { ...fields, Basic: ['Front','Back','Link'] }
    click(el,'Save Setup'); await settle()
    assert.equal(saved,undefined)
    assert.ok(row(el,'The Anki note types changed. Check the connection again.'))
    click(el,'Check Connection'); await settle()
    assert.ok(!el.all().some(item => item.text === 'Basic'))
    await addLegacyRule(el)
    const editor = modals.at(-1).contentEl
    select(editor,'File link field','Link')
    click(editor,'Save rule'); await settle()
    click(el,'Save Setup'); await settle()
    assert.equal(saved.settings.FILE_LINK_FIELDS.Basic,'Link')
    assert.deepEqual(saved.fields_dict.Basic,schema.fields.Basic)
})
test('after schema drift Quick Start keeps the still-valid unsaved deck independently of rules', async t => {
    const fields = schema.fields
    t.after(() => { schema.fields = fields })
    let saved
    freshSetup({ Defaults:{Deck:'Default'}, CUSTOM_REGEXPS:{} }, data => { saved = data })
    const modal = modals.at(-1), el = modal.contentEl
    try {
        await settle()
        select(el,'Anki deck','Cities')
        await addLegacyRule(el)
        select(modals.at(-1).contentEl,'File link field','Source')
        click(modals.at(-1).contentEl,'Save rule'); await settle()
        schema.fields = { ...fields, Basic: ['Front','Back','Link'] }
        click(el,'Save Setup'); await settle()
        assert.equal(saved, undefined)
        click(el,'Check Connection'); await settle()
        assert.equal(row(el,'Anki deck').children[0].value,'Cities')
        assert.ok(!el.all().some(item => item.text === 'Basic'))
        click(el,'Save Setup'); await settle()
        assert.equal(saved.settings.Defaults.Deck, 'Cities')
        assert.equal(saved.settings.FILE_LINK_FIELDS?.Basic, undefined)
    } finally { if (modals.at(-1) === modal) modal.close() }
})

test('a busy scan declines Quick Start Save before remote verification and the same draft can be retried', async t => {
    const { openSetup } = await import(modules['first-connection'])
    const original = profile.read
    let requests = 0, saves = 0, busy = true
    profile.read = async () => { requests++; return 'Default profile' }
    t.after(() => { profile.read = original })
    const plugin = { app: {}, settings: { Defaults: { Deck: 'Default' } }, fields_dict: {}, register() {},
        saveAllData: async () => { saves++ } }
    openSetup(plugin, async task => {
        if (busy) throw Error('Scan in progress')
        await task()
    })
    const modal = modals.at(-1), el = modal.contentEl
    try {
        await settle()
        select(el, 'Anki deck', 'Cities')
        const checked = requests
        click(el, 'Save Setup'); await settle()
        assert.equal(requests, checked)
        assert.ok(row(el, 'Scan in progress'))
        assert.equal(saves, 0)
        busy = false
        click(el, 'Save Setup'); await settle()
        assert.equal(saves, 1)
        assert.equal(plugin.settings.Defaults.Deck, 'Cities')
    } finally { if (modals.at(-1) === modal) modal.close() }
})

test('a deck removed after opening allows a reconnect and a closed Anki during verification shows the offline view', async t => {
    const { deckKind } = await import(modules['anki-study-state'])
    const original = profile.read, readKind = deckKind.read
    t.after(() => { profile.read = original; deckKind.read = readKind })
    let saved
    freshSetup({Defaults:{Deck:'Cities'},CUSTOM_REGEXPS:{}}, data => { saved = data })
    const modal = modals.at(-1), el = modal.contentEl
    await settle()
    deckKind.read = async () => 'missing'
    click(el,'Save Setup'); await settle()
    assert.equal(saved,undefined)
    assert.ok(row(el,'The selected deck is no longer available. Check the connection again.'))
    click(el,'Check Connection'); await settle()
    deckKind.read = async () => {
        profile.read = async () => { throw new AnkiProfileError('unreachable') }
        throw Error('network request failed')
    }
    click(el,'Save Setup'); await settle()
    assert.ok(row(el,'No connection to Anki'))
    assert.ok(!el.all().some(item => item.text === 'Save Setup'))
    assert.equal(saved,undefined)
    modal.close()
})
test('another settings edit during Quick Start keeps its value and requires a fresh draft', async () => {
    const plugin = freshSetup({Defaults:{Deck:'Default'},CUSTOM_REGEXPS:{}}, () => assert.fail('stale write'))
    const modal = modals.at(-1), el = modal.contentEl
    await settle()
    await addLegacyRule(el); click(modals.at(-1).contentEl,'Save rule'); await settle()
    plugin.settings.CUSTOM_REGEXPS.Other = 'Q=(.+)'
    click(el,'Save Setup'); await settle()
    assert.ok(el.all().some(item => item.text?.startsWith('The setup changed while Quick Start was open.')))
    assert.equal(plugin.settings.CUSTOM_REGEXPS.Other,'Q=(.+)')
    assert.equal(plugin.settings.QUICK_START_STATUS,undefined)
    modal.close()
})
test('rule editor adds one rule and cancels a later edit without touching existing regex or metadata', async () => {
    const settings = { CUSTOM_REGEXPS: { Basic: '', Other: 'Q=(.+)' }, FILE_LINK_FIELDS: { Basic: 'Front', Other: 'Q' } }
    let writes = 0
    const plugin = { settings, fields_dict: schema.fields, saveAllData: async () => { writes++ } }
    const container = new Element()
    installNoteTypeRules(container, plugin)
    await addLegacyRule(container)
    for (const format of ['page', 'section']) {
        const editor = modals.at(-1).contentEl
        select(editor, 'Card format', format)
        const pattern = row(editor, 'Markdown marker').parent
        assert.equal(pattern.all().find(el => el.tag === 'code').text, '#anki-' + format)
    }
    assert.equal(row(modals.at(-1).contentEl, 'Card format').children[0].options.includes('knowledge'), false)
    select(modals.at(-1).contentEl, 'Card format', 'remnote')
    assert.ok(modals.at(-1).contentEl.all().some(el => el.text?.startsWith('RemNote accepts question and answer lines')))
    assert.equal(writes, 0)
    select(modals.at(-1).contentEl, 'Card format', 'qa')
    select(modals.at(-1).contentEl, 'File link field', 'Source')
    click(modals.at(-1).contentEl, 'Save rule'); await settle()
    assert.equal(writes, 1)
    assert.equal(settings.CUSTOM_REGEXPS.Basic, cardFormatPresets.find(p => p.id === 'qa').expression)
    assert.deepEqual(settings.FILE_LINK_FIELDS, { Basic: 'Source', Other: 'Q' })
    const before = structuredClone(settings)
    click(container, 'Edit')
    select(modals.at(-1).contentEl, 'File link field', 'Back')
    click(modals.at(-1).contentEl, 'Cancel')
    assert.deepEqual(settings, before)
    assert.equal(writes, 1)
})

test('a custom rule requires an expression, keeps its preview in place while editing, and stages a valid rule', async () => {
    let saved
    freshSetup({Defaults:{}, CUSTOM_REGEXPS:{}}, data => { saved = data })
    const modal = modals.at(-1)
    await settle()
    await addLegacyRule(modal.contentEl)
    const editor = modals.at(-1)
    select(editor.contentEl, 'Card format', 'custom')
    const preview = editor.contentEl.all().find(item => item.cls === 'rudonium-rule-preview')
    const expression = row(editor.contentEl, 'Regular expression').children[0]
    assert.equal(expression.required, true)
    assert.equal(row(editor.contentEl,'Card format').children[0].required, true)
    assert.ok(!preview.hidden)
    assert.equal(preview.all().find(item => item.tag === 'pre').hidden, true)
    assert.equal(preview.all().find(item => item.attr.role === 'img').hidden, true)
    click(editor.contentEl,'Save rule'); await settle()
    assert.equal(row(editor.contentEl,'Enter a regular expression.').attr.role, 'alert')
    assert.equal(expression.getAttribute('aria-invalid'), 'true')
    assert.equal(expression.focused, true)
    assert.equal(modals.at(-1), editor)
    select(editor.contentEl, 'Regular expression', '@page')
    click(editor.contentEl, 'Save rule'); await settle()
    assert.ok(row(editor.contentEl, 'Select Whole page to use @page.'))
    for (const label of ['Rule tools', 'Test sample','Check current note'])
        assert.ok(!editor.contentEl.all().some(item => item.text === label))
    const wizardButton = row(editor.contentEl, 'Regular expression wizard')
    assert.ok(wizardButton.parent.parent.children.some(item => item.text === 'Save rule'))
    assert.ok(editor.contentEl.all().some(item => item.attr.role === 'img'))
    assert.ok(!preview.hidden)
    assert.ok(!editor.contentEl.all().some(item => item.text === '* Required fields'))
    assert.ok(preview.all().find(item => item.tag === 'pre').text.includes('Khokhloma'))
    assert.ok(!preview.all().some(item => item.tag === 'textarea'))
    select(editor.contentEl, 'Regular expression', '^(- .+) :: (.+)$')
    await new Promise(resolve => setTimeout(resolve,220))
    assert.ok(row(preview, '✓ 2 fields matched'))
    assert.ok(row(preview, 'Khokhloma'))
    select(editor.contentEl, 'Regular expression', '(')
    assert.ok(!preview.all().some(item => item.text === 'Khokhloma'))
    assert.equal(preview.all().find(item => item.attr.role === 'img').hidden, true)
    select(editor.contentEl, 'Regular expression', 'Something else: (.+)')
    await new Promise(resolve => setTimeout(resolve,220))
    assert.ok(row(preview, 'No card matched the sample. Open the wizard to try another example.'))
    assert.ok(!preview.all().some(item => item.text === 'Khokhloma'))
    select(editor.contentEl, 'Regular expression', '  ')
    assert.ok(!preview.hidden)
    assert.equal(preview.all().find(item => item.tag === 'pre').hidden, true)
    assert.equal(preview.all().find(item => item.attr.role === 'img').hidden, true)
    select(editor.contentEl, 'Regular expression', 'no captures')
    click(editor.contentEl, 'Save rule'); await settle()
    assert.ok(row(editor.contentEl, 'Add a capture group for the first Anki field.'))
    select(editor.contentEl, 'Regular expression', '^Q=(.+) A=(.+)$')
    click(editor.contentEl, 'Save rule'); await settle()
    assert.equal(saved, undefined)
    click(modal.contentEl, 'Save Setup'); await settle()
    assert.equal(saved.settings.CUSTOM_REGEXPS.Basic, '^Q=(.+) A=(.+)$')
})

const { openPageMigration, installPageMigrationSetting, registerPageMigrationCommand } = await import(modules['page-migration-ui'])
test('migration settings and palette reach one bilingual wizard with scoped preview, ZIP and explicit unlinked confirmation', async () => {
    const calls = []
    const checked = { model: 'Basic', scanned: 4, warnings: [], rows: [
        { path:'Cards/linked.md', source:'yanki', id:101, status:'ready', before:'old', after:'# New #anki-page' },
        { path:'Cards/new.md', source:'yanki', status:'ready', before:'old', after:'# New #anki-page' },
        { path:'Cards/ambiguous.md', source:'flashcards', status:'review', reason:'ambiguous' },
        { path:'Cards/converted.md', source:'Rudonium', status:'already' },
    ] }
    let command
    const plugin = { settings: { CUSTOM_REGEXPS: { Basic:'@page' }, INTERFACE_LANGUAGE:'ru' },
        fields_dict: { Basic:['Front','Back'], Other:['Q','A'] }, app: { vault:{} }, register() {},
        addCommand(spec) { command = spec },
        preview: async options => { calls.push(options); return checked },
        apply: async (plan, selected, directory, _signal, _progress, ack) => {
            calls.push({ paths:[...selected], directory, ack }); assert.equal(plan, checked)
            return { archive:'/backups/old/Obsidian.zip', converted:[...selected] }
        },
    }
    registerPageMigrationCommand(plugin)
    assert.equal(command.id, 'migrate-page-cards')
    assert.equal(command.name, 'Перенести карточки из файлов')
    const group = new Element()
    installPageMigrationSetting(group, plugin)
    click(group, 'Настроить перенос'); const modal = modals.at(-1)
    command.callback(); assert.equal(modals.filter(item => item === modal).length, 1)
    await settle()
    const sourcePicker = row(modal.contentEl, 'Yanki').parent
    sourcePicker.value='yanki'; sourcePicker.onchange()
    click(modal.contentEl, 'Всё хранилище')
    assert.ok(row(modal.contentEl, 'Всё хранилище, включая файлы Yanki без меток'))
    click(modal.contentEl, 'Папки с ID Yanki')
    modal.contentEl.all().find(item => item.attr['aria-label'] === 'Выбрать папку: Cards').onclick()
    click(modal.contentEl, 'Проверить файлы'); await settle()
    assert.deepEqual(calls, [{ model:'Basic', source:'yanki', folder:'Cards' }])
    assert.equal(row(modal.contentEl,'Создать копию и преобразовать').disabled, true)
    click(modal.contentEl, 'Выбрать только карточки с подтверждёнными ID')
    assert.equal(row(modal.contentEl,'Создать копию и преобразовать').disabled, false)
    const all = row(modal.contentEl, ' Выбрать все готовые карточки').parent.children[0]
    all.checked = true; all.onchange()
    assert.equal(row(modal.contentEl,'Создать копию и преобразовать').disabled, true)
    const comparison = row(modal.contentEl,'Сравнить Markdown').parent
    comparison.open = true; comparison.ontoggle(); assert.ok(row(comparison,'# New #anki-page'))
    const backup = row(modal.contentEl,'ZIP всего хранилища · папка для копии вне хранилища').parent.children.find(el => el.tag === 'input')
    assert.equal(backup.placeholder, '/backups/test vault'); backup.value='/outside'; backup.oninput()
    const ack = modal.contentEl.all().find(el => el.tag === 'span' && el.text?.includes('Включить карточки без')).parent.children[0]
    ack.checked=true; ack.onchange()
    assert.equal(row(modal.contentEl,'Создать копию и преобразовать').disabled, false)
    click(modal.contentEl,'Создать копию и преобразовать'); await settle()
    assert.deepEqual(calls[1], { paths:['Cards/linked.md','Cards/new.md'], directory:'/outside', ack:true })
    assert.ok(row(modal.contentEl,'/backups/old/Obsidian.zip')); modal.close()
})

test('an existing non-page regex can coexist with the preferred model for new pages; opening the wizard never edits it', async () => {
    const plugin = { settings: { PAGE_MODEL: 'Existing', CUSTOM_REGEXPS: { Existing: 'Q=(.+)' } },
        fields_dict: { Basic:['Front','Back'], Existing:['Q','A'] }, app: { vault:{} }, register() {} }
    openPageMigration(plugin)
    const modal = modals.at(-1)
    assert.equal(row(modal.contentEl, 'Preview files').disabled,false)
    assert.equal(row(modal.contentEl,'Default Anki note type for new cards').parent.children[1].value, 'Existing')
    assert.equal(plugin.settings.CUSTOM_REGEXPS.Existing, 'Q=(.+)')
    modal.close()
})

test('failed and interrupted conversions keep the wizard open for a fresh preview and display the recovery ZIP', async () => {
    let attempts = 0
    let scans = 0
    const plugin = { settings: { CUSTOM_REGEXPS:{} }, fields_dict:{ Basic:['Front','Back'] }, app:{ vault:{} }, register() {},
        preview: async () => {
            scans++
            return { model:'Basic', scanned:1, warnings:[], rows:[
                { path:'Cards/A.md', source:'yanki', id:101, status:scans === 3 ? 'already' : 'ready' },
            ] }
        },
        apply: async () => {
            if (++attempts === 1) throw new Error('File changed. Refresh the preview.')
            return { archive:'/backups/interrupted.zip', converted:['Cards/A.md'], stopped:'Stopped by user.' }
        },
    }
    openPageMigration(plugin)
    const modal = modals.at(-1)
    click(modal.contentEl,'Preview files'); await settle()
    click(modal.contentEl,'Back up and convert'); await settle()
    assert.ok(row(modal.contentEl,'File changed. Refresh the preview.'))
    click(modal.contentEl,'Refresh preview'); await settle()
    click(modal.contentEl,'Back up and convert'); await settle()
    assert.ok(row(modal.contentEl,'Migration stopped'))
    assert.ok(row(modal.contentEl,'/backups/interrupted.zip'))
    click(modal.contentEl,'Check again'); await settle()
    assert.ok(row(modal.contentEl,'Already supported (1)'))
    assert.equal(row(modal.contentEl,'Back up and convert').hidden,true)
    assert.equal(row(modal.contentEl,'Full vault ZIP · backup folder outside the vault').parent.classList.contains('rudonium-hidden'), true)
    modal.close()
})

test('20,000 preview rows show 25 file comparisons per page and select verified IDs across all pages', async () => {
    const rows = Array.from({length:20000}, (_, index) => ({path:'Cards/'+index+'.md', source:'yanki',
        id:index % 2 ? undefined : index+1, status:'ready', before:'Old text', after:'# New #anki-page'}))
    let submitted
    const plugin = {settings:{CUSTOM_REGEXPS:{}}, fields_dict:{Basic:['Front','Back']}, app:{vault:{}}, register(){},
        preview:async () => ({model:'Basic', scanned:rows.length, warnings:[], rows}),
        apply:async (_plan,paths) => { submitted = paths; return {archive:'/outside/backup.zip', converted:[...paths]} },
    }
    openPageMigration(plugin)
    const modal = modals.at(-1)
    click(modal.contentEl,'Preview files'); await settle()
    assert.equal(modal.contentEl.all().filter(el => el.tag === 'details').length,25)
    assert.equal(modal.contentEl.all().filter(el => el.tag === 'pre').length,0)
    click(modal.contentEl,'Next page')
    assert.ok(row(modal.contentEl,' 26–50 / 20000 '))
    click(modal.contentEl,'Select only cards with verified IDs')
    click(modal.contentEl,'Back up and convert'); await settle()
    assert.equal(submitted.size,10000)
    assert.ok(submitted.has('Cards/19998.md'))
    assert.ok(!submitted.has('Cards/19999.md'))
    assert.equal(modal.contentEl.all().filter(el => el.tag === 'li').length,25)
    modal.close()
})

test('migration looks up absent IDs only on request, keeps the folder and requires separate confirmation', async () => {
    const calls = []
    const plugin = { settings:{CUSTOM_REGEXPS:{}}, fields_dict:{Basic:['Front','Back']}, app:{vault:{}}, register(){},
        preview:async options => {
            calls.push(options)
            const known = {path:'Cards/Linked.md', source:'anki-forge', id:12, status:'ready'}
            const lost = {path:'Cards/Lost.md', source:'anki-forge', status:'unchecked'}
            return {model:'Basic', scanned:2, warnings:[], rows:[known, options.checkMissingIds
                ? {...lost, status:'link', link:{id:34, model:'Basic', deck:'D', front:'Q', back:'A'}} : lost]}
        },
    }
    openPageMigration(plugin)
    const modal = modals.at(-1), view = modal.contentEl
    click(view, 'Entire vault')
    view.all().find(item => item.attr['aria-label'] === 'Choose folder: Cards').onclick()
    assert.equal(calls.length, 0)
    click(view,'Preview files'); await settle()
    assert.equal(calls.length, 1)
    assert.equal(calls[0].checkMissingIds, undefined)
    assert.ok(row(view,'Not checked (1)'))
    let all = row(view,' Select all ready cards').parent.children[0]
    all.checked = false; all.onchange()
    click(view,'Check cards without an ID'); await settle()
    assert.deepEqual(calls[1], {...calls[0], checkMissingIds:true})
    assert.equal(calls[1].folder, 'Cards')
    assert.equal(row(view,' Link to this note').parent.children[0].checked, false)
    assert.equal(row(view,'Back up and convert').disabled, true)
    assert.ok(!view.all().some(el => el.text === 'Check cards without an ID'))
    click(view,'Change selection criteria')
    click(view,'Preview files'); await settle()
    assert.deepEqual(calls[2], calls[0])
    modal.close()
})

test('recovery shows real Anki fields and records consent per path and ID across pages', async () => {
    const rows = Array.from({length: 30}, (_, i) => ({
        path: 'Cards/Q' + i + '.md', source: 'rudonium', status: 'link',
        before: 'old Q', after: 'new Q', link: {id: 700 + i, front: 'Remote Q' + i, back: 'Remote A' + i, model: 'Basic', deck: 'Cities'},
    }))
    rows.unshift({path:'Cards/Known.md', source:'anki-forge', id:2000, status:'ready'})
    let applied
    const plugin = {settings:{CUSTOM_REGEXPS:{}}, fields_dict:{Basic:['Front','Back']}, app:{vault:{}}, register(){},
        preview:async () => ({model:'Basic', scanned:rows.length, warnings:[], rows}),
        apply:async (_plan,selected,_dir,_signal,_progress,ack,links) => {
            applied = { paths:[...selected], ack, links:[...links] }
            return {archive:'/outside/backup.zip', converted:[...selected]}
        },
    }
    openPageMigration(plugin)
    const modal = modals.at(-1), view = modal.contentEl
    for (const source of ['Anki Forge','Anki Bridge','Anki AST Sync','Anki Exporter','Spaced Repetition']) {
        assert.ok(view.all().some(el => el.tag === 'option' && el.text === source))
    }
    for (const native of ['Rudonium (@page)', 'Obsidian_to_Anki']) assert.ok(!view.all().some(el => el.tag === 'option' && el.text === native))
    click(view,'Preview files'); await settle()
    const choices = () => view.all().filter(el => el.tag === 'input' && el.attr['aria-label']?.startsWith('Link '))
    assert.equal(choices().length, 24)
    assert.ok(choices().every(choice => !choice.checked))
    const groupCheck = row(view, ' Select all ready cards').parent.children[0]
    groupCheck.checked = false
    groupCheck.onchange()
    assert.equal(row(view,'Back up and convert').disabled,true)
    groupCheck.checked = true
    groupCheck.onchange()
    assert.ok(choices().every(choice => !choice.checked))
    const filter = row(view,'Exact Anki match (30)').parent
    filter.value = 'link'; filter.onchange()
    const detail = row(view,'Anki ID 700 · Remote Q0').parent
    detail.open = true; detail.ontoggle()
    assert.ok(row(detail,'Remote Q0')); assert.ok(row(detail,'Remote A0'))
    assert.ok(row(view,'Note type · Basic   /   Deck · Cities'))
    choices()[0].checked = true; choices()[0].onchange()
    click(view,'Next page')
    choices()[2].checked = true; choices()[2].onchange()
    click(view,'Previous page')
    assert.equal(choices()[0].checked,true)
    choices()[0].checked = false; choices()[0].onchange()
    click(view,'Back up and convert'); await settle()
    assert.deepEqual(applied, {paths:['Cards/Known.md','Cards/Q27.md'],ack:false,links:[['Cards/Q27.md',727]]})
    modal.close()
})

test('a fresh preview resets individual recovery consent even when the file path stays the same', async () => {
    let remoteId = 10, requested
    const plugin = {settings:{CUSTOM_REGEXPS:{}, INTERFACE_LANGUAGE:'ru'}, fields_dict:{Basic:['Front','Back']}, app:{vault:{}}, register(){},
        preview:async () => ({model:'Basic',scanned:1,warnings:[],rows:[{path:'A.md',source:'anki-bridge',status:'link',
            link:{id:remoteId,model:'Basic',deck:'Vienna',front:'Вопрос',back:'Ответ'}}]}),
        apply:async (_plan,paths,_dir,_signal,_progress,allow,links) => {
            requested = {paths:[...paths],allow,links:[...links]}
            return {archive:'/outside/backup.zip',converted:[...paths]}
        },
    }
    openPageMigration(plugin)
    const modal = modals.at(-1), view = modal.contentEl
    click(view,'Проверить файлы'); await settle()
    const commit = () => row(view,'Создать копию и преобразовать')
    assert.equal(commit().hidden,false); assert.equal(commit().disabled,true)
    const checkbox = () => row(view,' Связать с этой записью').parent.children[0]
    checkbox().checked = true; checkbox().onchange()
    assert.equal(commit().disabled,false)
    click(view,'Изменить условия поиска')
    remoteId = 20
    click(view,'Проверить файлы'); await settle()
    assert.equal(commit().disabled,true); assert.equal(checkbox().checked,false)
    assert.equal(checkbox().attr['aria-label'],'Связать A.md с записью Anki 20')
    checkbox().checked = true; checkbox().onchange()
    click(view,'Создать копию и преобразовать'); await settle()
    assert.deepEqual(requested,{paths:['A.md'],allow:false,links:[['A.md',20]]})
    modal.close()
})

test('20,000 exact matches stay opt-in and only the displayed page renders Anki excerpts', async () => {
    const rows = Array.from({length:20000}, (_, index) => ({path:'Notes/' + index + '.md', source:'rudonium', status:'link',
        link:{id:index + 1, model:'Basic', deck:'Knowledge', front:'Q' + index, back:'A' + index}}))
    let consent
    const plugin = {settings:{CUSTOM_REGEXPS:{}}, fields_dict:{Basic:['Front','Back']}, app:{vault:{}}, register(){},
        preview:async () => ({model:'Basic',scanned:rows.length,warnings:[],rows}),
        apply:async (_plan,paths,_dir,_signal,_progress,allow,links) => {
            consent = {size:paths.size,allow,links:[...links]}
            return {archive:'/outside/backup.zip',converted:[...paths]}
        },
    }
    openPageMigration(plugin)
    const modal = modals.at(-1), view = modal.contentEl
    click(view,'Preview files'); await settle()
    assert.ok(row(view,'Exact Anki match (20000)'))
    assert.equal(view.all().filter(el => el.tag === 'summary').length,25)
    assert.equal(row(view,'Back up and convert').disabled,true)
    click(view,'Next page')
    const check = view.all().find(el => el.attr['aria-label'] === 'Link Notes/49.md to Anki note 50')
    check.checked = true; check.onchange()
    click(view,'Back up and convert'); await settle()
    assert.deepEqual(consent,{size:1,allow:false,links:[['Notes/49.md',50]]})
    modal.close()
})

test('registering the startup check defers vault reads until layout and preserves existing settings', () => {
    const settings = { Defaults: { Deck: 'Cities' }, CUSTOM_REGEXPS: { Basic: '' }, INTERFACE_LANGUAGE: 'en' }
    const snapshot = structuredClone(settings), before = modals.length
    const plugin = { settings, fields_dict:schema.fields, app:{workspace:{onLayoutReady(){}}, get vault(){throw Error('early vault read')}} }
    setupCommand(plugin)
    assert.deepEqual(settings,snapshot)
    assert.equal(modals.length,before)
})
test('Anki may enumerate models in a different order between preview and verification', async () => {
    const connection = {names:[...schema.names].reverse(), fields:schema.fields, decks:['Cities'], profile:'Default profile'}
    await verifyFirstConnection(connection,'Cities')
})

test('Quick Start generates a four-field literal-colon rule from a live sample and pins field order', async () => {
    let saved
    schema.names.push('Vocabulary')
    schema.fields.Vocabulary = ['Question','Translation','Example','Language']
    try {
        freshSetup({Defaults:{}, CUSTOM_REGEXPS:{}}, data => { saved=data })
        const parent=modals.at(-1)
        await settle()
        await addLegacyRule(parent.contentEl)
        const editor = modals.at(-1)
        select(editor.contentEl,'Anki note type','Vocabulary')
        click(editor.contentEl,'Regular expression wizard')
        const wizard = modals.at(-1)
        select(wizard.contentEl,'Number of fields','4')
        const sample='- Wirtshaus : трактир : Ein altes Haus : de_DE'
        select(wizard.contentEl,'Sample Markdown line',sample.slice(0,sample.lastIndexOf(':')))
        assert.equal(row(wizard.contentEl,'Use this format').disabled,false)
        select(wizard.contentEl,'Sample Markdown line',sample)
        assert.deepEqual(wizard.contentEl.all().filter(el=>el.tag==='dt').map(x=>x.text),schema.fields.Vocabulary)
        assert.deepEqual(wizard.contentEl.all().filter(el=>el.tag==='dd').map(x=>x.text),['Wirtshaus','трактир','Ein altes Haus','de_DE'])
        click(wizard.contentEl,'Use this format')
        assert.equal(modals.at(-1),editor)
        assert.equal(saved,undefined)
        assert.equal(editor.contentEl.all().find(item => item.tag === 'pre' && item.attr['aria-label'] === 'Sample Markdown').text,sample)
        click(editor.contentEl,'Save rule'); await settle()
        assert.equal(saved,undefined)
        click(parent.contentEl,'Save Setup'); await settle()
        assert.deepEqual(saved.settings.REGEXP_WIZARD_FIELDS.Vocabulary,schema.fields.Vocabulary)
        const pattern=saved.settings.CUSTOM_REGEXPS.Vocabulary
        assert.deepEqual(new RegExp(pattern,'gm').exec(sample).slice(1),['Wirtshaus','трактир','Ein altes Haus','de_DE'])
    } finally {schema.names.pop();delete schema.fields.Vocabulary}
})

test('rule editor keeps edits local; wizard reopens with saved count and literal separator', async () => {
    const settings = {CUSTOM_REGEXPS:{}}, fields = {Basic:['Front','Back','Extra']}
    let saves=0
    const container=new Element()
    installNoteTypeRules(container,{app:{}, settings,fields_dict:fields,saveAllData:async()=>{saves++}})
    await addLegacyRule(container)
    click(modals.at(-1).contentEl, 'Regular expression wizard')
    let wizard=modals.at(-1)
    select(wizard.contentEl,'Field separator','||');select(wizard.contentEl,'Number of fields','3')
    click(wizard.contentEl,'Use this format')
    assert.equal(saves,0)
    click(modals.at(-1).contentEl, 'Save rule');await settle()
    assert.deepEqual(settings.REGEXP_WIZARD_FIELDS.Basic,fields.Basic)
    const before=structuredClone(settings)
    click(container,'Edit');click(modals.at(-1).contentEl, 'Regular expression wizard')
    wizard=modals.at(-1)
    assert.equal(row(wizard.contentEl,'Field separator').children[0].value,'||')
    assert.equal(row(wizard.contentEl,'Number of fields').children[0].value,'3')
    row(wizard.contentEl,'Field separator').children[0].setValue('.').change('.')
    const { replies } = await import(modules['dialog-confirmation'])
    replies.push(false)
    wizard.close(); await settle()
    assert.equal(modals.at(-1), wizard)
    assert.equal(row(wizard.contentEl, 'Field separator').children[0].value, '.')
    replies.push(true)
    click(wizard.contentEl, 'Cancel'); await settle()
    assert.notEqual(modals.at(-1), wizard)
    click(modals.at(-1).contentEl, 'Cancel'); await settle()
    assert.deepEqual(settings,before)
    assert.equal(saves,1)
})

test('generated regexes keep literal punctuation, exact capture count and native tags/ID suffixes', async () => {
    const {delimitedRule,readDelimitedRule}=await import(modules['delimited-rule'])
    for (const separator of [':','::','|','||','.*','(','\\',')','🙂','$','--','[Q]']) {
        const pattern=delimitedRule(4,separator)
        const four=['Вопрос','Ответ','Пример','de_DE']
        const line=four.join(' '+separator+' ')
        assert.deepEqual(readDelimitedRule(pattern),{count:4,separator})
        assert.equal(readDelimitedRule(pattern+'.'),undefined)
        assert.deepEqual(new RegExp(pattern,'gm').exec(line).slice(1),four)
        assert.equal(new RegExp(pattern,'gm').exec(line+' '+separator+' лишнее'),null)
        const extended = new RegExp(pattern+'\\r?\\nTags: (.+)\\r?\\n<!--ID: (\\d+)-->','gm')
        assert.deepEqual(extended.exec(line+'\r\nTags: abc\r\n<!--ID: 1234-->').slice(1),four.concat(['abc','1234']))
    }
    const single=new RegExp(delimitedRule(2,':'),'gm')
    for(const text of ['<!--ID: 12345-->','ID: 12345','-  : B','Q:\nB','x'.repeat(200000)]) assert.equal(single.exec(text),null)
    assert.equal(delimitedRule(2,'\n'),undefined)
    assert.equal(delimitedRule(1,':'),undefined)
})

test('rule wizard previews multiline Markdown and reopens its layout and leaves directive examples unmatched', async () => {
    const settings = { CUSTOM_REGEXPS: { Basic: '' } }, fields = { Basic: ['Question','Translation','Example'] }
    const plugin={settings,fields_dict:fields,app:{},saveAllData:async()=>{}}
    const container=new Element()
    installNoteTypeRules(container,plugin)
    await addLegacyRule(container)
    click(modals.at(-1).contentEl, 'Regular expression wizard')
    const wizard=modals.at(-1)
    select(wizard.contentEl,'Sample Markdown line','Tags: geography')
    assert.equal(wizard.contentEl.all().filter(item => item.tag === 'dd').length, 0)
    assert.equal(row(wizard.contentEl,'Use this format').disabled,false)
    select(wizard.contentEl,'Answer layout','block')
    assert.equal(row(wizard.contentEl,'Field separator').children[0].disabled,true)
    select(wizard.contentEl,'Number of fields','3')
    select(wizard.contentEl,'Sample Markdown block',':::anki\nWirtshaus : inn\nA paragraph.\n\nAnother paragraph.\n:::')
    assert.deepEqual(wizard.contentEl.all().filter(x=>x.tag==='dd').map(x=>x.text),['Wirtshaus','inn','A paragraph.\n\nAnother paragraph.'])
    click(wizard.contentEl,'Use this format');click(modals.at(-1).contentEl, 'Save rule');await settle()
    assert.deepEqual(settings.REGEXP_WIZARD_FIELDS.Basic,fields.Basic)
    click(container,'Edit');click(modals.at(-1).contentEl, 'Regular expression wizard')
    assert.equal(row(modals.at(-1).contentEl,'Answer layout').children[0].value,'block')
    click(modals.at(-1).contentEl,'Cancel');click(modals.at(-1).contentEl, 'Cancel')
})

test('manual wizard copies the current pattern and can apply it when the example has one extra field', async t => {
    const settings = {CUSTOM_REGEXPS:{}}, fields = {Basic:['Front','Back','Extra']}
    const container = new Element()
    installNoteTypeRules(container, {app:{}, settings, fields_dict:fields, saveAllData:async()=>{}})
    await addLegacyRule(container)
    const editor = modals.at(-1)
    click(editor.contentEl, 'Regular expression wizard')
    const wizard = modals.at(-1).contentEl
    const code = wizard.all().find(item => item.cls === 'rudonium-wizard-expression')
    const original = Object.getOwnPropertyDescriptor(navigator, 'clipboard')
    let copied, deny = false
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {async writeText(value) {
        if (deny) throw Error('Clipboard unavailable')
        copied = value
    }}})
    t.after(() => original ? Object.defineProperty(navigator, 'clipboard', original) : delete navigator.clipboard)
    select(wizard,'Field separator','')
    assert.ok(row(wizard, 'Use this format').disabled)
    assert.ok(row(wizard, 'Copy expression').disabled)
    select(wizard,'Field separator',':')
    select(wizard,'Sample Markdown line','Question : Answer : Extra')
    assert.ok(wizard.all().some(item => item.text?.includes('Fields in sample: 3. Selected: 2.')))
    assert.equal(row(wizard, 'Use this format').disabled, false)
    await click(wizard, 'Copy expression')
    assert.equal(copied, code.value)
    assert.ok(code.readOnly && code.value)
    deny = true
    await click(wizard, 'Copy expression')
    assert.ok(code.selected)
    click(wizard, 'Use this format')
    assert.equal(modals.at(-1), editor)
    assert.equal(row(editor.contentEl, 'Regular expression').children[0].value, copied)
    click(editor.contentEl, 'Save rule'); await settle()
    assert.equal(settings.CUSTOM_REGEXPS.Basic, copied)
    assert.deepEqual(settings.REGEXP_WIZARD_FIELDS.Basic, ['Front','Back'])
})

test('wizard uses the currently typed custom expression when launched without rerendering settings', async () => {
    const settings = {CUSTOM_REGEXPS:{Basic:''}}, fields={Basic:['One','Two','Three']}
    const container=new Element(), plugin={settings,fields_dict:fields,app:{},saveAllData:async()=>{}}
    const {delimitedRule}=await import(modules['delimited-rule'])
    installNoteTypeRules(container,plugin)
    await addLegacyRule(container)
    select(modals.at(-1).contentEl, 'Card format','custom')
    select(modals.at(-1).contentEl, 'Regular expression',delimitedRule(3,'||'))
    click(modals.at(-1).contentEl, 'Regular expression wizard')
    const wizard=modals.at(-1)
    assert.equal(row(wizard.contentEl,'Field separator').children[0].value,'||')
    assert.equal(row(wizard.contentEl,'Number of fields').children[0].value,'3')
    click(wizard.contentEl,'Cancel');click(modals.at(-1).contentEl, 'Cancel')
})

test('settings and Quick Start display the same compact Markdown rules and actions', async () => {
    const { knowledgeBulletExpression } = await import(modules['card-format-presets'])
    const settings = { INTERFACE_LANGUAGE:'ru', Syntax:{'Begin Note':'!--','End Note':'!---'},
        CUSTOM_REGEXPS:{EnDic26:'', Knowledge:knowledgeBulletExpression}, NOTE_TYPE_RULE_MODELS:['EnDic26','Knowledge'],
        MARKDOWN_RULES:[
            {model:'Deutsch',marker:'@лексика',format:'table',fields:[]},
            {model:'Deutsch',marker:'@словарь',format:'block',fields:[]},
        ] }
    const plugin = {settings,fields_dict:{EnDic26:['-FW','-NW'], Knowledge:['Front','Back'], Deutsch:['Word','Translation']}}
    const settingsView = new Element(), quick = new Element()
    installNoteTypeRules(settingsView, plugin)
    renderQuickStartNoteTypeRules(quick, plugin, plugin.fields_dict, () => settings, () => {},
        () => quick.createDiv({cls:'rudonium-quick-start-links'}))
    for (const view of [settingsView, quick]) {
        const group = row(view,'Правила Markdown').parent
        assert.equal(group.tag,'fieldset')
        const list = group.children.find(el => el.cls === 'rudonium-rule-list')
        assert.deepEqual(list.children.map(el => el.tag), ['div','div','details'])
        for (const [model,format] of [['EnDic26','!-- / !---'],['Knowledge','R, F=, B=']]) {
            const direct = row(group,model).parent
            assert.equal(direct.parent,list)
            assert.equal(row(direct,format).cls,'rudonium-legacy-format')
            assert.equal(row(direct,'Изменить').tag,'button')
            assert.equal(row(direct,'…').tag,'summary')
            assert.equal(direct.all().some(el => el.cls === 'rudonium-marker-format' || el.cls === 'setting-item-description'),false)
        }
        const details = list.children.at(-1)
        assert.equal(details.open,false)
        assert.equal(row(details,'Deutsch').parent.tag,'summary')
        assert.ok(row(details,'2 правила'))
        assert.ok(row(row(details,'@лексика').parent,'Таблица'))
        assert.ok(row(row(details,'@словарь').parent,'Блок текста'))
        const add = row(view,'Добавить правило')
        assert.equal(add.parent.cls,'rudonium-rule-actions')
        assert.equal(group.all().includes(add),false)
        assert.ok(view.all().indexOf(add) > view.all().indexOf(details))
    }
    assert.ok(settingsView.all().some(el => Object.hasOwn(el.attr,'data-anki-note-type-refresh')))
})

test('rule label falls back to the model, displays Knowledge syntax and previews an unsaved draft', async () => {
    const {knowledgeBulletExpression} = await import(modules['card-format-presets'])
    const settings = {CUSTOM_REGEXPS: {Knowledge:knowledgeBulletExpression}, INTERFACE_LANGUAGE:'ru'}
    let saves=0
    const plugin = {settings, fields_dict: {Knowledge:['Front','Back','Add Reverse','FrontLang','BackLang']},
        saveAllData: async () => { saves++ }}
    const view = new Element()
    installNoteTypeRules(view,plugin)
    assert.ok(row(view, 'Knowledge')); assert.ok(row(view, 'R, F=, B='))
    click(view,'Изменить')
    select(modals.at(-1).contentEl, 'Название правила (необязательно)','Основное')
    select(modals.at(-1).contentEl, 'Регулярное выражение','^- (.+?) :: (Хохлома) :: (Значение 3)$')
    const editor = modals.at(-1).contentEl
    assert.equal(row(editor,'Формат карточки').children[0].options.includes('knowledge'), false)
    await new Promise(resolve => setTimeout(resolve,240))
    assert.ok(row(editor,'✓ 3 поля распознаны'))
    assert.ok(row(editor,'Хохлома'))
    assert.ok(row(editor,'Поле 3 · Add Reverse'))
    assert.ok(row(editor,'Значение 3'))
    assert.equal(saves,0)
    click(modals.at(-1).contentEl, 'Сохранить правило'); await settle()
    assert.equal(settings.NOTE_TYPE_RULE_NAMES.Knowledge,'Основное')
    assert.ok(row(view,'Основное')); assert.ok(row(view,'Knowledge'))
})


test('new note types open in a separate editor, show the complete RemNote example and retain a failed save for retry', async () => {
    const container = new Element()
    let fail = true
    const plugin = { app: {}, settings: {CUSTOM_REGEXPS:{}}, fields_dict: schema.fields,
        saveAllData: async () => { if (fail) throw new Error('write failed') } }
    installNoteTypeRules(container, plugin)
    const body = container.all().find(item => Object.hasOwn(item.attr, 'data-anki-note-type-refresh')).parent
    assert.equal(body.children.at(-1).attr['data-anki-note-type-refresh'], '')
    await addLegacyRule(container)
    const editor = modals.at(-1)
    assert.equal(container.all().some(el => el.text === 'Card format'), false)
    assert.deepEqual(row(editor.contentEl, 'Anki note type').children[0].options, ['Basic', 'Other'])
    select(editor.contentEl, 'Anki note type', 'Other')
    select(editor.contentEl, 'Card format', 'remnote')
    const rows = editor.contentEl.all()
    assert.ok(rows.some(el => el.attr['aria-label'] === 'Copy RemNote regular expression'))
    assert.ok(rows.some(el => el.tag === 'pre' && el.text?.includes('red berries and golden leaves') && el.text.includes(' :: Khokhloma')))
    assert.ok(row(editor.contentEl, 'Front'))
    assert.ok(row(editor.contentEl, 'Back'))
    assert.ok(row(editor.contentEl, 'Khokhloma'))
    assert.ok(rows.some(el => el.attr.role === 'img' && el.attr['aria-label']?.includes('red berries and golden leaves')))
    select(editor.contentEl, 'File link field', 'A')
    click(editor.contentEl, 'Save rule'); await settle()
    assert.equal(modals.at(-1), editor)
    assert.ok(row(editor.contentEl, 'write failed'))
    assert.deepEqual(plugin.settings, {CUSTOM_REGEXPS:{}})
    fail = false
    click(editor.contentEl, 'Save rule'); await settle()
    assert.equal(plugin.settings.FILE_LINK_FIELDS.Other, 'A')
    assert.ok(row(container, 'Other'))
})

test('changing collection opens one Quick Start, keeps drafts isolated and restores each collection after reload', async t => {
    const original = profile.read
    t.after(() => { profile.read = original })
    let active = 'Languages'
    profile.read = async () => active
    let saved, fail = false
    const marker = {model:'Basic',marker:'@words',format:'block',useAnkiNames:true,fields:[{anki:'Front',markdown:'Question'}]}
    const plugin = { manifest:{id}, app:{}, register(){}, note_types:[...schema.names], fields_dict:schema.fields,
        added_media:['audio.mp3'], file_hashes:{'a.md':'hash'},
        settings:{ ACTIVE_SETUP_PROFILE:'Languages', Defaults:{Deck:'Cities'}, QUICK_START_STATUS:'complete',
            CUSTOM_REGEXPS:{Basic:'', Other:''}, MARKDOWN_RULES:[marker], NOTE_TYPE_RULE_MODELS:['Basic'], FILE_LINK_FIELDS:{Basic:'Source'},
            CONTEXT_FIELDS:{}, FOLDER_DECKS:{Courses:'Cities'} },
        async saveAllData() { if (fail) throw Error('disk unavailable'); saved = JSON.stringify(this.settings) } }
    setupCommand(plugin)
    active = '__proto__'
    assert.throws(() => plugin.checkSetupProfile(active), {reason:'setup'})
    assert.equal(plugin.isProfileSetupOpen(),false)
    plugin.openProfileSetup()
    const first = modals.at(-1)
    assert.throws(() => plugin.checkSetupProfile(active), {reason:'setup'})
    assert.equal(modals.at(-1), first)
    await settle()
    assert.equal(row(first.contentEl,'Anki deck').children[0].value,'Default')
    assert.equal(first.contentEl.all().some(el => el.text === 'Basic'),false)
    assert(!first.contentEl.all().some(el => el.text === '@words'))
    await addLegacyRule(first.contentEl)
    const editor = modals.at(-1)
    select(editor.contentEl,'Anki note type','Other')
    click(editor.contentEl,'Save rule'); await settle()
    fail = true
    click(first.contentEl,'Save Setup'); await settle()
    assert.equal(plugin.settings.ACTIVE_SETUP_PROFILE,'Languages')
    assert.deepEqual(plugin.added_media,['audio.mp3'])
    assert.deepEqual(plugin.settings.FOLDER_DECKS,{Courses:'Cities'})
    fail = false
    click(first.contentEl,'Save Setup'); await settle()
    assert.equal(plugin.settings.ACTIVE_SETUP_PROFILE,active)
    assert.deepEqual(plugin.settings.NOTE_TYPE_RULE_MODELS,['Other'])
    assert.deepEqual(plugin.settings.MARKDOWN_RULES,[])
    assert.deepEqual(plugin.added_media,[])
    assert.deepEqual(plugin.file_hashes,{})
    assert.deepEqual(plugin.settings.FOLDER_DECKS,{})
    assert.ok(row(first.contentEl,'Anki note type: Other'))
    click(first.contentEl,'Done')
    plugin.settings = JSON.parse(saved)
    active = 'Languages'
    assert.throws(() => plugin.checkSetupProfile(active), {reason:'setup'})
    assert.equal(plugin.isProfileSetupOpen(),false)
    plugin.openProfileSetup()
    const second = modals.at(-1); await settle()
    assert.equal(row(second.contentEl,'Anki deck').children[0].value,'Cities')
    assert.ok(row(second.contentEl,'Basic'))
    assert.equal(second.contentEl.all().some(el => el.text === 'Other'),false)
    click(second.contentEl,'Save Setup'); await settle()
    assert.equal(plugin.settings.ACTIVE_SETUP_PROFILE,'Languages')
    assert.deepEqual(plugin.settings.MARKDOWN_RULES,[marker])
    assert.equal(plugin.settings.FILE_LINK_FIELDS.Basic,'Source')
    assert.deepEqual(plugin.settings.FOLDER_DECKS,{Courses:'Cities'})
    assert.equal(Object.hasOwn(plugin.settings.ANKI_PROFILE_SETUPS,'__proto__'),true)
    assert.deepEqual(plugin.settings.ANKI_PROFILE_SETUPS.__proto__.rules.NOTE_TYPE_RULE_MODELS,['Other'])
    assert.ok(row(second.contentEl,'Anki note type: Basic'))
    click(second.contentEl,'Done')
    assert.doesNotThrow(() => plugin.checkSetupProfile(active))
})

test('an imported vault with existing sync history and no recorded owner requires explicit confirmation', () => {
    const plugin = { app:{}, settings:{Defaults:{Deck:'Default'}}, fields_dict:{}, file_hashes:{'linked.md':'digest'} }
    setupCommand(plugin)
    for (const active of ['Second','Second','First']) {
        assert.throws(() => plugin.checkSetupProfile(active), {reason:'setup'})
        assert.equal(plugin.isProfileSetupOpen(),false)
        assert.equal(plugin.settings.ACTIVE_SETUP_PROFILE,undefined)
    }
})

test('custom preview leaves unmatched fields empty and displays real optional captures', async () => {
    const pattern = '^X=(a) (b) (c)(?: (d))?$'
    const fields = {Basic:['Front','Back','','Supplementary']}
    const plugin = {settings:{CUSTOM_REGEXPS:{Basic:pattern}}, fields_dict:fields, app:{}, saveAllData:async()=>{}}
    const view = new Element()
    installNoteTypeRules(view,plugin); click(view,'Edit')
    const modal = modals.at(-1), editor = modal.contentEl
    await settle()
    assert.ok(!editor.all().some(item => item.text === 'Field 3' || item.text === 'Field 4 · Supplementary'))
    assert.ok(row(editor,'No card matched the sample. Open the wizard to try another example.'))
    assert.ok(!editor.all().some(item => item.tag === 'textarea' && item.attr['aria-label'] === 'Sample Markdown'))
    select(editor,'Regular expression','^- (.+?) :: (Khokhloma) :: (Value 3) :: Value 4(?: (other))?$')
    await new Promise(resolve=>setTimeout(resolve,240))
    assert.ok(row(editor,'Field 3'))
    assert.ok(row(editor,'Field 4 · Supplementary'))
    assert.ok(row(editor,'Empty'))
    assert.ok(row(editor,'Value 3'))
    assert.ok(row(editor,'✓ 3 fields matched'))
    modal.close()

    const empty = new Element()
    installNoteTypeRules(empty,{...plugin, fields_dict:{Basic:[]}})
    click(empty,'Edit')
    const noFields = modals.at(-1).contentEl
    assert.ok(row(noFields,'Regular expression wizard').disabled)
    assert.ok(row(noFields,'Refresh note types in settings to load the fields for this model.'))
    assert.ok(!noFields.all().some(e=>e.text?.includes('undefined')))
    modals.at(-1).close()
})

test('saving an unchanged retired Knowledge rule preserves its expression and field metadata', async () => {
    const {knowledgeBulletExpression} = await import(modules['card-format-presets'])
    const fields = {Knowledge:['Front','Back','Add Reverse','FrontLang','BackLang']}
    const settings = {CUSTOM_REGEXPS:{Knowledge:knowledgeBulletExpression}, FILE_LINK_FIELDS:{Knowledge:'Front'},
        REGEXP_WIZARD_FIELDS:{Knowledge:['Front','Back']}}
    const view = new Element()
    installNoteTypeRules(view,{settings,fields_dict:fields,app:{},saveAllData:async()=>{}})
    click(view,'Edit')
    const editor = modals.at(-1).contentEl
    assert.equal(row(editor,'Card format').children[0].value, 'custom')
    click(editor,'Save rule'); await settle()
    assert.equal(settings.CUSTOM_REGEXPS.Knowledge,knowledgeBulletExpression)
    assert.deepEqual(settings.REGEXP_WIZARD_FIELDS.Knowledge,['Front','Back'])
    assert.equal(settings.FILE_LINK_FIELDS.Knowledge,'Front')
})

test('settings rule editor applies reviewed card changes once and only after persistence succeeds', async () => {
    const settings = {CUSTOM_REGEXPS:{Basic:'Q=(.+)'}}
    const events = []
    let failSave = true
    let failApply = true
    const plugin = {settings, app:{}, fields_dict:schema.fields,
        reviewRuleChanges: async () => {
            events.push('review')
            assert.equal(settings.CUSTOM_REGEXPS.Basic, 'Q=(.+)')
            return async () => {
                events.push('apply')
                assert.equal(settings.CUSTOM_REGEXPS.Basic, '@page')
                if (failApply) throw Error('Use the resume command.')
            }
        },
        saveAllData: async () => {
            events.push('save')
            assert.equal(settings.CUSTOM_REGEXPS.Basic,'@page')
            if (failSave) throw Error('Write rejected.')
        }}
    const view=new Element()
    installNoteTypeRules(view,plugin)
    click(view,'Edit')
    const editor=modals.at(-1), el=editor.contentEl
    select(el,'Card format','page')
    click(el,'Save rule'); await settle()
    assert.deepEqual(events,['review','save'])
    assert.equal(settings.CUSTOM_REGEXPS.Basic,'Q=(.+)')
    assert.ok(row(el,'Write rejected.'))
    failSave=false
    click(el,'Save rule'); await settle()
    assert.deepEqual(events,['review','save','review','save','apply'])
    assert.equal(settings.CUSTOM_REGEXPS.Basic,'@page')
    assert.ok(row(el,'Use the resume command.'))
    assert.deepEqual(el.all().filter(n=>n.tag==='button').map(n=>n.text),['Done'])
    click(el,'Done')
    assert.notEqual(modals.at(-1),editor)

    failApply=false
    settings.CUSTOM_REGEXPS.Basic='Q=(.+)'
    click(view,'Edit')
    const next=modals.at(-1)
    select(next.contentEl,'Card format','page')
    click(next.contentEl,'Save rule'); await settle()
    assert.notEqual(modals.at(-1),next)
    assert.deepEqual(events.slice(5),['review','save','apply'])
})

test('rule deletion waits for confirmation and returns focus to the list', async () => {
    const replies = []
    const settings = { CUSTOM_REGEXPS: { Basic: 'Q=(.+)' } }
    const calls = []
    let failSave = true
    const plugin = { settings, fields_dict: schema.fields,
        saveAllData: async () => { calls.push('save'); if (failSave) throw Error('Write rejected.') },
        reviewRuleChanges: async () => {
            if (!replies.shift()) throw Error('Cancelled')
            return async () => { calls.push('apply'); throw Error('Use the resume command.') }
        } }
    const container = new Element()
    installNoteTypeRules(container, plugin)
    assert.equal(row(container,'Edit').parent, row(container,'Delete').parent.parent)
    const previousModal = modals.at(-1)
    click(container, 'Edit')
    assert.ok(!modals.at(-1).contentEl.all().some(item => item.text === 'Delete'))
    modals.at(-1).close()
    replies.push(false)
    await click(container, 'Delete')
    assert.deepEqual(calls, [])
    assert.equal(row(container, '…').focused, true)
    assert.equal(settings.CUSTOM_REGEXPS.Basic, 'Q=(.+)')
    replies.push(true)
    await click(container, 'Delete')
    assert.deepEqual(calls, ['save'])
    assert.equal(settings.CUSTOM_REGEXPS.Basic, 'Q=(.+)')
    assert.ok(row(container,'Write rejected.'))
    failSave = false
    replies.push(true)
    await click(container, 'Delete')
    assert.equal(modals.at(-1), previousModal)
    assert.deepEqual(calls, ['save','save','apply'])
    assert.equal(settings.CUSTOM_REGEXPS.Basic ?? '', '')
    assert.ok(row(container,'Use the resume command.'))
    assert.equal(row(container, 'Add rule').focused, true)
})

test('automatic wizard detects the Markdown syntax as text changes, rejects ambiguity and reloads the literal prefix', async () => {
    const settings = {CUSTOM_REGEXPS:{}}, fields = {Basic:['Front','Back','Extra']}
    const container = new Element()
    installNoteTypeRules(container, {app:{}, settings, fields_dict:fields, saveAllData:async()=>{}})
    await addLegacyRule(container)
    click(modals.at(-1).contentEl,'Regular expression wizard')
    let wizard = modals.at(-1).contentEl
    select(wizard,'Detect format from sample',true)
    const sample = '- Какие ягоды на логотипе? :: Красные :: Хохлома'
    select(wizard,'Sample Markdown line', sample)
    assert.equal(row(wizard,'Field separator').children[0].value, '::')
    assert.equal(row(wizard,'Number of fields').children[0].value, '3')
    assert.deepEqual(wizard.all().filter(el => el.tag === 'dd').map(el => el.text), ['Какие ягоды на логотипе?', 'Красные', 'Хохлома'])
    for (const bad of ['- X || Y :: Z', '- Пример `X :: Y`.', '- <!-- X :: Y -->', '- X :: Y :: Z :: W', '- X :: ', 'Просто текст']) {
        select(wizard,'Sample Markdown line', bad)
        assert.equal(row(wizard,'Use this format').disabled, true, bad)
    }
    const block = ':::anki\nКакой стиль?\nХохлома\n\nЗолотые листья.\n:::'
    select(wizard,'Sample Markdown line',block)
    assert.deepEqual(wizard.all().filter(el => el.tag === 'dd').map(el => el.text), ['Какой стиль?', 'Хохлома\n\nЗолотые листья.'])
    select(wizard,'Sample Markdown block',sample)
    click(wizard,'Use this format')
    click(modals.at(-1).contentEl,'Save rule'); await settle()
    const expr = settings.CUSTOM_REGEXPS.Basic
    const rule = new RegExp(expr, 'm')
    assert.equal(rule.test(sample.slice(2)), false)
    assert.equal(rule.test(sample.replaceAll(' :: ', '::')), false)
    click(container,'Edit'); click(modals.at(-1).contentEl,'Regular expression wizard')
    wizard = modals.at(-1).contentEl
    assert.match(row(wizard,'Sample Markdown line').children[0].value, /^- /u)
    assert.equal(row(wizard,'Detect format from sample').children[0].value,true)
    assert.equal(wizard.all().find(el => el.cls === 'rudonium-wizard-expression').value, expr)
    click(wizard,'Cancel'); click(modals.at(-1).contentEl,'Cancel'); await settle()
})


test('Quick Start removes a rule from its list only after confirmation and reviews the change when saving setup', async () => {
    const settings = {Defaults:{Deck:'Default'}, NOTE_TYPE_RULE_MODELS:['Basic','Other'], CUSTOM_REGEXPS:{Basic:'Q=(.+)',Other:''}}
    const calls = []
    const plugin = freshSetup(settings, () => { calls.push('save') })
    plugin.reviewRuleChanges = async () => { calls.push('review'); return async () => { calls.push('apply') } }
    const {replies} = await import(modules['dialog-confirmation'])
    const modal = modals.at(-1), el = modal.contentEl
    try {
        await settle()
        const remove = row(el,'Basic').parent.parent.all().find(item => item.text === 'Delete')
        assert.equal(remove.parent.parent, row(el,'Edit').parent)
        replies.push(false)
        await remove.onclick()
        assert.ok(row(el,'Basic'))
        replies.push(true)
        await remove.onclick()
        assert.ok(!el.all().some(n => n.text === 'Basic'))
        assert.equal(settings.CUSTOM_REGEXPS.Basic,'Q=(.+)')
        assert.deepEqual(calls,[])
        click(el,'Save Setup'); await settle()
        assert.deepEqual(calls,['review','save','apply'])
        assert.equal(settings.CUSTOM_REGEXPS.Basic ?? '', '')
        assert.ok(settings.NOTE_TYPE_RULE_MODELS.includes('Other'))
        click(el,'Done')
    } finally { if (modals.at(-1) === modal) modal.close() }
})

test('rule editor groups eight templates and reopens a saved three-field template', async () => {
    const settings = {CUSTOM_REGEXPS:{}, FILE_LINK_FIELDS:{}}
    const plugin = {settings,fields_dict:{Basic:['Question','Answer','Example']},saveAllData:async()=>{}}
    const container = new Element()
    installNoteTypeRules(container,plugin)
    await addLegacyRule(container)
    let editor = modals.at(-1).contentEl
    const groups = row(editor, 'Card format').children[0].children
    assert.deepEqual(groups.map(group => group.attr.label), ['Main formats', 'With @ marker'])
    assert.deepEqual(groups[0].children.map(option => option.value), [...cardFormatPresets.map(preset => preset.id), 'custom', 'study-image'])
    assert.deepEqual(groups[1].children.map(option => option.value), ['marker-table','marker-block'])
    select(editor,'Card format','custom')
    const templates = row(editor, 'Template').children[0]
    assert.equal(templates.options.length, 9)
    assert.deepEqual(templates.options, ['', ...regexpTemplates.map(preset => preset.id)])
    for (const preset of regexpTemplates) {
        select(editor, 'Template', preset.id)
        assert.equal(row(editor, 'Regular expression').children[0].value, preset.expression)
        await settle()
        assert.ok(editor.all().some(item => item.text?.includes('fields matched')), preset.id)
    }
    select(editor,'Template','vocabulary-example')
    await settle()
    editor = modals.at(-1).contentEl
    assert.ok(editor.all().some(el=>el.text?.includes('Word: lacquer\nMeaning: a protective coating')))
    assert.ok(editor.all().some(el=>el.text==='The spoon is coated with lacquer.'))
    click(editor,'Save rule'); await settle()
    click(container,'Edit')
    editor = modals.at(-1).contentEl
    assert.equal(row(editor,'Card format').children[0].value,'custom')
    assert.equal(row(editor,'Template').children[0].value,'vocabulary-example')
    modals.at(-1).close()
})

test('table and block on one model stay independent after Quick Start Save and a fresh settings window', async t => {
    const originalNames = schema.names, originalFields = schema.fields
    schema.names = ['Deutsch']
    schema.fields = {Deutsch: ['Word', 'Translation', 'Example', 'Level', 'Tags']}
    t.after(() => { schema.names = originalNames; schema.fields = originalFields })
    let stored
    const plugin = freshSetup({Defaults:{Deck:'Default'}}, () => { stored = structuredClone(plugin.settings) })
    const wizard = modals.at(-1), view = wizard.contentEl
    await settle()
    const edit = (el, value) => { el.value = value; el.oninput() }
    click(view, 'Add rule')
    let editor = modals.at(-1), form = editor.contentEl
    select(form,'Card format','marker-table')
    assert.equal(modals.at(-1), editor)
    edit(row(form,'Marker').children[0], '@лексика')
    const example = () => form.all().find(el => el.tag === 'table').all().filter(el => el.tag === 'th').map(el => el.text)
    assert.deepEqual(example(), ['Word','Translation','Example','Level','Tags','ID Anki'])
    const removeTags = form.all().find(el => el.attr['aria-label'] === 'Remove field · Tags')
    removeTags.onclick()
    const useNames = () => row(form,'Use Anki field names').parent.parent.children[0]
    useNames().checked = false; useNames().onchange()
    form.all().find(el => el.attr['aria-label'] === 'Markdown name · Translation').onclick()
    edit(row(form,'Markdown name').children[0], 'Перевод')
    useNames().checked = true; useNames().onchange()
    assert.equal(example()[1], 'Translation')
    useNames().checked = false; useNames().onchange()
    assert.equal(example()[1], 'Перевод')
    const grip = form.all().find(el => el.attr['aria-label'] === 'Reorder Level')
    grip.onkeydown({altKey:true,key:'ArrowUp',preventDefault(){}})
    assert.deepEqual(example(), ['Word','Перевод','Level','Example','ID Anki'])
    const drag = () => form.all().find(el => el.attr['aria-label'] === 'Reorder Example')
    drag().ondragstart({dataTransfer:{setData(){}}})
    form.all().find(el => el.attr['aria-label'] === 'Reorder Level').parent.parent.ondrop({preventDefault(){}})
    assert.deepEqual(example(), ['Word','Перевод','Example','Level','ID Anki'])
    click(form,'Save rule'); await settle()
    assert.equal(modals.at(-1), wizard)
    assert.equal(plugin.settings.MARKDOWN_RULES, undefined)
    click(view, 'Add rule')
    editor = modals.at(-1); form = editor.contentEl
    select(form,'Card format','marker-block')
    edit(row(form,'Marker').children[0], '@ЛЕКСИКА')
    assert(row(form,'Save rule').disabled)
    edit(row(form,'Marker').children[0], '@словарь')
    assert.equal(row(form,'Save rule').disabled,false)
    const preview = form.all().find(el => el.tag === 'pre').text
    assert.match(preview,/^@словарь\nWord: Haus\nTranslation: house/)
    click(form,'Save rule'); await settle()
    assert.equal(plugin.settings.MARKDOWN_RULES, undefined)
    click(view,'Save Setup'); await settle()
    assert.equal(stored.MARKDOWN_RULES.length,2)
    assert.deepEqual(stored.MARKDOWN_RULES.map(rule => [rule.marker,rule.model,rule.format,rule.fields.length]),
        [['@лексика','Deutsch','table',4],['@словарь','Deutsch','block',5]])
    click(view,'Done')
    const settingsView = new Element()
    installNoteTypeRules(settingsView, {...plugin, settings:structuredClone(stored)})
    const summary = row(settingsView,'Deutsch').parent
    assert.deepEqual(summary.all().filter(el => ['Table','Text block'].includes(el.text)).map(el=>el.text), ['Table','Text block'])
    const group = summary.parent
    assert.equal(group.open,false)
    group.open=true;group.ontoggle()
    const target = row(group,'@словарь').parent
    click(target,'Edit')
    form = modals.at(-1).contentEl
    assert.equal(row(form,'Marker').children[0].value,'@словарь')
    click(form,'Cancel'); await settle()
})

test('empty @ marker follows its localized placeholder in preview, explicit Add, existing-rule edits and conflict checks', async () => {
    for (const ru of [true, false]) {
        const label = (en, russian) => ru ? russian : en
        const expected = label('@words', '@словарь')
        const settings = { INTERFACE_LANGUAGE: label('en','ru'), CUSTOM_REGEXPS: { Basic: '^Q (.+) A (.+)$' } }
        let writes = 0
        const ui = new Element()
        installNoteTypeRules(ui, { app: {}, settings, fields_dict: schema.fields, saveAllData: async () => { writes++ } })
        const add = label('Add rule', 'Добавить правило')
        const edit = label('Edit', 'Изменить')
        const save = label('Save rule', 'Сохранить правило')
        const markerName = label('Marker', 'Маркер')
        const before = modals.length
        click(ui, edit)
        const form = modals.at(-1).contentEl
        select(form, label('Card format','Формат карточки'), 'marker-table')
        await settle()
        assert.deepEqual(markerChoices(form).map(radio => radio.parent.children[1].text),
            [label('Table','Таблица'), label('Text block','Блок текста')])
        const input = row(form, markerName).children[0]
        assert.ok(!input.required)
        assert.equal(input.attr.placeholder, expected)
        assert.equal(input.value,'')
        assert.equal(form.all().find(el => el.tag === 'code').text,expected)
        assert.equal(row(form, add).disabled,false)
        chooseMarker(form,'block')
        assert.ok(form.all().find(el => el.tag === 'pre').text.startsWith(expected + '\n'))
        click(form, add)
        await settle()
        assert.equal(writes,1)
        assert.equal(settings.MARKDOWN_RULES[0].marker,expected)
        assert.equal(settings.MARKDOWN_RULES[0].format,'block')
        assert.equal(settings.CUSTOM_REGEXPS.Basic,'^Q (.+) A (.+)$')
        click(row(ui,expected).parent,edit)
        const existing = modals.at(-1).contentEl
        assert.ok(!existing.all().some(el => el.text === label('Main formats', 'Основные форматы')))
        const current = row(existing,markerName).children[0]
        current.value='   '
        current.oninput()
        chooseMarker(existing,'table')
        assert.equal(row(existing,save).disabled,false)
        click(existing,save)
        await settle()
        assert.equal(writes,2)
        assert.equal(settings.MARKDOWN_RULES.length,1)
        assert.equal(settings.MARKDOWN_RULES[0].marker,expected)
        assert.equal(settings.MARKDOWN_RULES[0].format,'table')
        click(ui, add)
        const duplicate = modals.at(-1).contentEl
        select(duplicate,label('Card format','Формат карточки'),'marker-block')
        await settle()
        assert.equal(row(duplicate,save).disabled,true)
        assert.ok(duplicate.all().some(el=>el.attr.role==='status' && /already has a rule|уже используется/.test(el.text)))
        click(duplicate,save)
        await settle()
        assert.equal(writes,2)
        const unique = row(duplicate,markerName).children[0]
        unique.value = '@cities'
        unique.oninput()
        assert.equal(row(duplicate,save).disabled,false)
        click(duplicate,label('Cancel','Отмена'))
        await settle()
        assert.equal(modals.length,before)
    }
})

test('Quick Start stages the default marker and radio choice only until confirmation', async () => {
    const settings = { Defaults:{Deck:'Default'}, INTERFACE_LANGUAGE:'ru', CUSTOM_REGEXPS:{} }
    let writes = 0
    freshSetup(settings, () => { writes++ })
    await settle()
    const view = modals.at(-1).contentEl
    click(view, 'Добавить правило')
    const form = modals.at(-1).contentEl
    select(form,'Формат карточки','marker-block')
    chooseMarker(form,'table')
    click(form,'Сохранить правило')
    await settle()
    assert.equal(writes,0)
    assert.equal(settings.MARKDOWN_RULES,undefined)
    assert.ok(row(view,'@словарь'))
    click(view,'Сохранить настройки')
    await settle()
    assert.equal(writes,1)
    assert.equal(settings.MARKDOWN_RULES[0].marker,'@словарь')
    assert.equal(settings.MARKDOWN_RULES[0].format,'table')
    click(view,'Готово')
})

test('settings loads the active schema when there is no cache, rechecks the owner and rolls back a failed save', async t => {
    const originalNames = schema.names, originalFields = schema.fields, previousRead = profile.read
    t.after(() => { schema.names = originalNames; schema.fields = originalFields; profile.read = previousRead })
    let active = 'Languages', fail = true
    profile.read = async () => active
    schema.names = ['Deutsch']; schema.fields = {Deutsch:['Word','Translation']}
    const plugin = {settings:{CUSTOM_REGEXPS:{}}, fields_dict:{}, note_types:[], app:{},
        saveAllData: async () => { if (fail) throw Error('disk full') }}
    const ui = new Element()
    installNoteTypeRules(ui, plugin)
    click(ui,'Add rule');await settle()
    const editor = modals.at(-1), form = editor.contentEl
    assert.equal(row(form,'Anki note type').children[0].value,'Deutsch')
    const input=row(form,'Marker').children[0]; input.value='@words';input.oninput()
    active='Other'
    click(form,'Save rule');await settle()
    assert.ok(row(form,'The Anki profile changed. Open Quick Start.'))
    assert.deepEqual(plugin.settings,{CUSTOM_REGEXPS:{}})
    active='Languages'
    click(form,'Save rule');await settle()
    assert.ok(row(form,'disk full'))
    assert.deepEqual(plugin.settings,{CUSTOM_REGEXPS:{}})
    assert.deepEqual(plugin.fields_dict,{})
    fail=false;click(form,'Save rule');await settle()
    assert.equal(plugin.settings.ACTIVE_SETUP_PROFILE,'Languages')
    assert.deepEqual(plugin.fields_dict,schema.fields)
    assert.deepEqual(plugin.settings.MARKDOWN_RULES[0].fields,[{anki:'Word',markdown:'Word'},{anki:'Translation',markdown:'Translation'}])
    assert.ok(row(ui,'@words'))
})

test('switching in place preserves separate marker and regexp drafts, while Cancel persists neither', async () => {
    const settings = { CUSTOM_REGEXPS: {}, FILE_LINK_FIELDS: {} }
    const before = structuredClone(settings)
    const container = new Element()
    installNoteTypeRules(container, { app: {}, settings, fields_dict: schema.fields, saveAllData: async () => assert.fail('unexpected save') })
    await addLegacyRule(container)
    const editor = modals.at(-1), form = editor.contentEl, count = modals.length
    const format = id => {
        if (form.all().some(el => el.cls === 'rudonium-marker-formats')) {
            if (id.startsWith('marker-')) chooseMarker(form, id.slice(7))
            else {
                click(form, 'Main formats')
                if (row(form, 'Card format').children[0].value !== id) select(form, 'Card format', id)
            }
        } else select(form, 'Card format', id)
        assert.equal(modals.length, count)
        assert.equal(modals.at(-1), editor)
        if (id.startsWith('marker-')) assert.equal(markerChoices(form).find(el=>el.checked).value, id.slice(7))
        else assert.equal(row(form, 'Card format').children[0].value, id)
        assert.ok(!form.all().some(item => item.text === 'Other formats…'))
    }
    const custom = '^Q=(.+) A=(.+)$'
    format('custom')
    select(form, 'Rule name (optional)', 'Question')
    select(form, 'Regular expression', custom)
    select(form, 'File link field', 'Source')
    select(form, 'Template', 'remnote-forward')
    select(form, 'Template', '')
    assert.equal(row(form, 'Regular expression').children[0].value, custom)
    format('marker-table')
    assert.ok(!form.all().some(item => ['Rule name (optional)', 'File link field', 'Template'].includes(item.text)))
    const marker = row(form, 'Marker').children[0]
    marker.value = '@lexicon'
    marker.oninput()
    form.all().find(item => item.attr['aria-label'] === 'Move up · Back').onclick()
    format('marker-block')
    assert.match(form.all().find(item => item.tag === 'pre').text, /^@lexicon\nBack: /)
    format('custom')
    await settle()
    assert.equal(row(form, 'Regular expression').children[0].value, custom)
    assert.equal(row(form, 'Rule name (optional)').children[0].value, 'Question')
    assert.equal(row(form, 'File link field').children[0].value, 'Source')
    format('page')
    format('marker-table')
    assert.equal(row(form, 'Marker').children[0].value, '@lexicon')
    assert.deepEqual(form.all().filter(item => item.tag === 'th').map(item => item.text), ['Back','Front','Source','ID Anki'])
    format('custom')
    select(form, 'Template', 'remnote-forward')
    select(form, 'Regular expression', '^(.+) >> (.+)$')
    assert.equal(row(form, 'Template').children[0].value, '')
    click(form, 'Cancel')
    await settle()
    assert.equal(modals.length, count - 1)
    assert.deepEqual(settings, before)
})

test('adding a marked rule to an already configured model does not replace its regular expression', async () => {
    const expression = '^Question (.+) Answer (.+)$'
    const settings = {CUSTOM_REGEXPS: { Basic: expression }, FILE_LINK_FIELDS: { Basic: 'Source' }}
    const container = new Element()
    installNoteTypeRules(container, {app: {}, fields_dict: schema.fields, settings, saveAllData: async () => {}})
    await addLegacyRule(container)
    const form = modals.at(-1).contentEl
    select(form, 'Anki note type', 'Basic')
    await settle()
    assert.ok(!form.all().some(el => el.text === 'Main formats'))
    chooseMarker(form, 'table')
    const marker = row(form, 'Marker').children[0]
    marker.value = '@basic'
    marker.oninput()
    click(form, 'Save rule')
    await settle()
    assert.equal(settings.MARKDOWN_RULES[0].model, 'Basic')
    assert.equal(settings.MARKDOWN_RULES[0].marker, '@basic')
    assert.equal(settings.CUSTOM_REGEXPS.Basic, expression)
    assert.equal(settings.FILE_LINK_FIELDS.Basic, 'Source')
})

test('Edit EnDic26 offers both @ formats in Quick Start and settings without replacing the main rule', async t => {
    const savedSchema = { names: schema.names, fields: schema.fields }
    schema.names = ['Other', 'EnDic26']
    schema.fields = { Other: ['Q', 'A'], EnDic26: ['-FW', '-NW', 'Source', 'Context'] }
    t.after(() => Object.assign(schema, savedSchema))
    for (const staged of [true, false]) {
        const expression = staged ? '' : '^Q (.+) A (.+)$'
        const settings = { Defaults: { Deck: 'Default' }, CUSTOM_REGEXPS: { EnDic26: expression },
            FILE_LINK_FIELDS: { EnDic26: 'Source' }, CONTEXT_FIELDS: { EnDic26: 'Context' },
            NOTE_TYPE_RULE_MODELS: ['EnDic26'], Syntax: { 'Begin Note': '!--', 'End Note': '!---' } }
        let writes = 0
        const plugin = { settings, app: {}, register() {}, fields_dict: schema.fields, saveAllData: async () => { writes++ } }
        const before = modals.length
        let host = new Element()
        if (staged) {
            setupCommand(plugin).callback()
            await settle()
            host = modals.at(-1).contentEl
        } else installNoteTypeRules(host, plugin)
        click(host, 'Edit')
        const editor = modals.at(-1), form = editor.contentEl
        const formats = () => row(form, 'Card format').children[0]
        const main = expression ? 'custom' : 'explicit'
        assert.equal(editor.titleEl.text, 'Edit note type · EnDic26')
        assert.equal(formats().value, main)
        assert.deepEqual(formats().children.map(group => group.attr.label), ['Main formats', 'With @ marker'])
        assert.deepEqual(formats().children[1].children.map(option => option.value), ['marker-table','marker-block'])
        if (staged) assert.equal(formats().children[0].children[0].text, '!-- / !---')
        else select(form, 'Regular expression', '^New (.+) (.+)$')
        select(form, 'Card format', 'marker-table')
        await settle()
        assert.equal(modals.at(-1), editor)
        assert.equal(row(form, 'Anki note type').children[0].value, 'EnDic26')
        assert.equal(row(form, 'Anki note type').children[0].disabled, true)
        assert.ok(markerChoices(form)[0].checked)
        assert.ok(row(form,'Main formats'))
        assert.ok(row(form, 'ID Anki'))
        const marker = row(form, 'Marker').children[0]
        marker.value = '@words'
        marker.oninput()
        chooseMarker(form, 'block')
        assert.match(form.all().find(el => el.tag === 'pre').text, /^@words\n-FW: /)
        click(form, 'Main formats')
        assert.equal(formats().value, main)
        assert.equal(row(form, 'File link field').children[0].value, 'Source')
        assert.equal(row(form, 'Context field').children[0].value, 'Context')
        if (!staged) assert.equal(row(form, 'Regular expression').children[0].value, '^New (.+) (.+)$')
        select(form, 'Card format', staged ? 'marker-table' : 'marker-block')
        assert.equal(row(form, 'Marker').children[0].value, '@words')
        click(form, 'Add rule')
        await settle()
        if (staged) {
            assert.equal(modals.at(-1).contentEl, host)
            assert.equal(writes, 0)
            assert.equal(settings.MARKDOWN_RULES, undefined)
            click(host, 'Save Setup')
            await settle()
            click(host, 'Done')
        } else {
            assert.equal(modals.at(-1), editor)
            assert.equal(row(form, 'Regular expression').children[0].value, '^New (.+) (.+)$')
            click(form, 'Cancel')
            await settle()
        }
        assert.equal(writes, 1)
        assert.equal(settings.CUSTOM_REGEXPS.EnDic26, expression)
        assert.equal(settings.FILE_LINK_FIELDS.EnDic26, 'Source')
        assert.equal(settings.CONTEXT_FIELDS.EnDic26, 'Context')
        assert.deepEqual(settings.MARKDOWN_RULES.map(rule => [rule.marker, rule.model, rule.format]),
            [['@words', 'EnDic26', staged ? 'table' : 'block']])
        assert.equal(modals.length, before)
    }
})

function starterFixture(t) {
    const previous = {...schema}
    t.after(() => {
        for (const key of Object.keys(schema)) delete schema[key]
        Object.assign(schema, previous)
    })
    const direct = {Front:'{{Вопрос}}', Back:'{{FrontSide}}<hr id="answer">{{Ответ}}'}
    const reverse = {Front:'{{Ответ}}', Back:'{{FrontSide}}<hr id="answer">{{Вопрос}}'}
    const image = '{{#Header}}<div>{{Header}}</div>{{/Header}}<div hidden>{{cloze:Occlusion}}</div><div id="image-occlusion-container">{{Image}}<canvas id="image-occlusion-canvas"></canvas></div><script>anki.imageOcclusion.setup();</script>'
    const fields = {
        Typing:['Вопрос','Ответ'],
        Optional:['Вопрос','Ответ','Add Reverse'],
        'Маски':['Occlusion','Image','Header','Back Extra','Comments'],
        'Пропуски':['Текст','Комментарий'],
        'Словарь':['Вопрос','Ответ'],
        'Обычная':['Вопрос','Ответ'],
    }
    const names = Object.keys(fields)
    const templates = {
        Typing:{Card:{Front:'{{Вопрос}}{{type:Ответ}}',Back:'{{FrontSide}}{{Ответ}}'}},
        Optional:{direct,reverse:{...reverse,Front:'{{#Add Reverse}}{{Ответ}}{{/Add Reverse}}'}},
        'Маски':{Card:{Front:image,Back:image+'{{#Back Extra}}{{Back Extra}}{{/Back Extra}}'}},
        'Пропуски':{Card:{Front:'{{cloze:Текст}}',Back:'{{cloze:Текст}}<br>{{Комментарий}}'}},
        'Словарь':{reverse,direct}, 'Обычная':{direct},
    }
    Object.assign(schema, {fields, names, ids:Object.fromEntries(names.map((name,i)=>[name,1030000000000+i])), templates})
}

test('Quick Start offers the four compatible localized models as editable drafts and commits their IDs only on Save', async t => {
    starterFixture(t)
    const settings = {Defaults:{Deck:'Default'}, QUICK_START_STATUS:'pending', CUSTOM_REGEXPS:{}}
    const {studyRule} = await import(modules['study-rules'])
    let writes = 0
    const plugin = freshSetup(settings, () => writes++)
    await settle()
    const modal = modals.at(-1), el = modal.contentEl
    for (const name of ['Обычная','Словарь','Пропуски','Маски']) assert.ok(row(el,name))
    for (const name of ['Typing','Optional']) assert.ok(!el.all().some(e=>e.text===name))
    assert.deepEqual(settings.CUSTOM_REGEXPS,{})
    assert.equal(writes,0)
    click(el,'Save Setup'); await settle()
    assert.equal(writes,1)
    assert.deepEqual(settings.NOTE_TYPE_RULE_MODELS,['Обычная','Словарь','Пропуски','Маски'])
    assert.deepEqual(settings.NOTE_TYPE_RULE_MODELS.map(m=>studyRule(settings.CUSTOM_REGEXPS[m]).kind),
        ['basic','reverse','cloze','image'])
    for (const model of settings.NOTE_TYPE_RULE_MODELS) {
        assert.equal(settings.STUDY_BINDINGS[model].id,schema.ids[model])
        assert.deepEqual(settings.STUDY_BINDINGS[model].fields,schema.fields[model])
    }
    click(el,'Done')
    assert.equal(plugin.settings.ACTIVE_SETUP_PROFILE,'Default profile')
})

test('Quick Start never silently picks a duplicate model, and a skipped choice stays skipped', async t => {
    starterFixture(t)
    schema.names.push('Второй словарь')
    schema.fields['Второй словарь']=['Вопрос','Ответ']
    schema.templates['Второй словарь']=schema.templates.Словарь
    schema.ids['Второй словарь']=2040000000000
    const settings={Defaults:{Deck:'Default'},QUICK_START_STATUS:'pending',CUSTOM_REGEXPS:{}}
    let writes=0
    const plugin=freshSetup(settings,()=>writes++)
    await settle()
    const first=modals.at(-1).contentEl
    const select=row(first,'Choose type…').parent
    assert.deepEqual(select.children.map(e=>e.value),['','Словарь','Второй словарь'])
    select.value='Второй словарь'
    select.onchange()
    assert.ok(!first.all().some(e=>e.text==='Choose type…'))
    assert.ok(row(first,'Второй словарь'))
    click(first,'Cancel');await settle()
    assert.equal(writes,0)
    plugin.openProfileSetup();await settle()
    const second=modals.at(-1).contentEl
    click(second,'Skip')
    assert.ok(!second.all().some(e=>e.text==='Choose type…'))
    click(second,'Save Setup');await settle()
    assert.equal(writes,1)
    assert.ok(!settings.CUSTOM_REGEXPS.Словарь && !settings.CUSTOM_REGEXPS['Второй словарь'])
    click(second,'Done')
    plugin.openProfileSetup();await settle()
    assert.ok(!modals.at(-1).contentEl.all().some(e=>e.text==='Choose type…'))
    modals.at(-1).close()
})

test('Quick Start never adds suggestions to existing profiles or profiles with saved rules', async t => {
    starterFixture(t)
    for (const original of [
        {QUICK_START_STATUS:'complete'}, {QUICK_START_STATUS:'dismissed'},
        {QUICK_START_STATUS:'pending',NOTE_TYPE_RULE_MODELS:['Typing']},
        {QUICK_START_STATUS:'pending',INACTIVE_CUSTOM_REGEXPS:{Lost:'legacy'}},
        {QUICK_START_STATUS:'pending',CUSTOM_REGEXPS:{Typing:'^a(.+)'}},
    ]) {
        const settings={Defaults:{Deck:'Default'},...original}
        const before=structuredClone(settings)
        freshSetup(settings,()=>assert.fail('Unexpected write'))
        await settle()
        const modal=modals.at(-1)
        assert.ok(!modal.contentEl.all().some(e=>e.text==='Обычная'))
        modal.close()
        assert.deepEqual(settings,before)
    }
})

test('Quick Start rejects a changed model ID or template even if ordered fields did not change', async t => {
    starterFixture(t)
    for (const change of ['id','template']) {
        const settings={Defaults:{Deck:'Default'},QUICK_START_STATUS:'pending',CUSTOM_REGEXPS:{}}
        freshSetup(settings,()=>assert.fail('Unexpected save'))
        await settle()
        const modal=modals.at(-1), el=modal.contentEl
        const direct=schema.templates.Обычная.direct
        if (change==='id') schema.ids.Обычная++
        else schema.templates.Обычная.direct={Front:'{{Ответ}}', Back:'{{Вопрос}}'}
        click(el,'Save Setup');await settle()
        assert.ok(el.all().some(e=>e.text?.includes('note type or template changed')))
        assert.deepEqual(settings.CUSTOM_REGEXPS,{})
        schema.templates.Обычная.direct=direct
        modal.close();await settle()
    }
})

test('a later rename in the same profile requires explicit confirmation, then preserves custom syntax and IDs', async t => {
    starterFixture(t)
    const {studyExpression} = await import(modules['study-rules'])
    const expression=studyExpression('reverse',{separator:'<=>'})
    const settings={Defaults:{Deck:'Default'},ACTIVE_SETUP_PROFILE:'Default profile',QUICK_START_STATUS:'complete',
        NOTE_TYPE_RULE_MODELS:['Старый словарь'],NOTE_TYPE_RULE_NAMES:{'Старый словарь':'Deutsch'},
        CUSTOM_REGEXPS:{'Старый словарь':expression},REGEXP_WIZARD_FIELDS:{'Старый словарь':['Вопрос','Ответ']},
        STUDY_BINDINGS:{'Старый словарь':{id:schema.ids.Словарь,kind:'reverse',fields:['Вопрос','Ответ']}}}
    let writes=0
    freshSetup(settings,()=>writes++)
    await settle()
    const modal=modals.at(-1), el=modal.contentEl
    assert.ok(row(el,'Старый словарь → Словарь'))
    click(el,'Use new name')
    assert.equal(writes,0)
    assert.equal(settings.CUSTOM_REGEXPS['Старый словарь'],expression)
    click(el,'Save Setup');await settle()
    assert.equal(writes,1)
    assert.equal(settings.CUSTOM_REGEXPS.Словарь,expression)
    assert.deepEqual(settings.NOTE_TYPE_RULE_MODELS,['Словарь'])
    assert.equal(settings.NOTE_TYPE_RULE_NAMES.Словарь,'Deutsch')
    assert.deepEqual(settings.REGEXP_WIZARD_FIELDS.Словарь,['Вопрос','Ответ'])
    assert.equal(settings.STUDY_BINDINGS.Словарь.id,schema.ids.Словарь)
    assert.ok(!Object.hasOwn(settings.STUDY_BINDINGS,'Старый словарь'))
    click(el,'Done')
})

test('Quick Start edits localized study formats in place and commits cloze, image and reverse options together', async t => {
    starterFixture(t)
    const settings = {Defaults:{Deck:'Default'}, QUICK_START_STATUS:'pending', CUSTOM_REGEXPS:{}}
    const {studyRule} = await import(modules['study-rules'])
    let writes = 0
    freshSetup(settings, () => writes++)
    await settle()
    const modal = modals.at(-1), root = modal.contentEl
    const edit = model => { click(row(root,model).parent,'Edit'); return modals.at(-1).contentEl }
    const save = async el => { click(el,'Save rule'); await settle(); assert.ok(modals.at(-1) === modal) }
    const cloze = edit('Пропуски')
    assert.equal(row(cloze,'Card format').children[0].value,'study-cloze')
    const box = cloze.all().find(n=>n.attr.role==='switch')
    box.checked = true
    box.onchange()
    await save(cloze)
    const image = edit('Маски')
    const modes = image.all().filter(n=>n.attr.type==='radio')
    modes[1].checked = true
    modes[1].onchange()
    const tool = image.all().find(n=>n.tag==='select'&&n.children.some(o=>o.value==='ellipse'))
    tool.value = 'ellipse'
    tool.onchange()
    await save(image)
    const reverse = edit('Словарь')
    const input = () => reverse.all().find(n=>n.tag==='input'&&n.attr.list)
    input().value = '<=>'
    input().oninput()
    select(reverse,'Card format','marker-block')
    click(reverse,'Main formats')
    assert.equal(row(reverse, 'Card format').children[0].value, 'study-reverse')
    assert.equal(input().value,'<=>')
    await save(reverse)
    assert.equal(writes,0)
    assert.deepEqual(settings.CUSTOM_REGEXPS,{})
    click(root,'Save Setup')
    await settle()
    assert.equal(writes,1)
    assert.equal(studyRule(settings.CUSTOM_REGEXPS.Пропуски).curly,true)
    assert.equal(studyRule(settings.CUSTOM_REGEXPS.Маски).hideAll,true)
    assert.equal(studyRule(settings.CUSTOM_REGEXPS.Маски).tool,'ellipse')
    assert.equal(studyRule(settings.CUSTOM_REGEXPS.Словарь).separator,'<=>')
    click(root,'Done')
})

test('Study editor does not accept a replacement model with a different ID but the same fields', async t => {
    starterFixture(t)
    const settings = {Defaults:{Deck:'Default'}, QUICK_START_STATUS:'pending', CUSTOM_REGEXPS:{}}
    freshSetup(settings, () => assert.fail('Unexpected write'))
    await settle()
    const modal = modals.at(-1)
    click(row(modal.contentEl,'Маски').parent,'Edit')
    const editor = modals.at(-1), el = editor.contentEl
    schema.ids.Маски++
    click(el,'Save rule')
    await settle()
    assert.ok(modals.at(-1) === editor)
    assert.ok(el.all().some(n=>n.text?.includes('template does not match')))
    assert.deepEqual(settings.CUSTOM_REGEXPS,{})
    click(el,'Cancel')
    await settle()
    modal.close()
})

test('Study editor rejects an empty separator, restores focus and allows discarding all changes', async t => {
    starterFixture(t)
    const settings = {Defaults:{Deck:'Default'}, QUICK_START_STATUS:'pending', CUSTOM_REGEXPS:{}}
    freshSetup(settings, () => assert.fail('Unexpected write'))
    await settle()
    const modal = modals.at(-1)
    click(row(modal.contentEl,'Обычная').parent,'Edit')
    const editor = modals.at(-1), el = editor.contentEl
    const input = el.all().find(n=>n.tag==='input'&&n.attr.list)
    input.value = ''
    input.oninput()
    click(el,'Save rule')
    await settle()
    assert.ok(modals.at(-1) === editor)
    assert.ok(input.focused)
    assert.equal(input.attr['aria-invalid'],'true')
    click(el,'Cancel')
    await settle()
    assert.ok(modals.at(-1) === modal)
    assert.deepEqual(settings.CUSTOM_REGEXPS,{})
    modal.close()
})

test('existing settings can add all four Anki formats individually without replacing a legacy rule', async t => {
    starterFixture(t)
    const { studyRule } = await import(modules['study-rules'])
    const settings = { ACTIVE_SETUP_PROFILE:'Default profile', QUICK_START_STATUS:'complete',
        CUSTOM_REGEXPS:{ Typing:'Q=(.+)' }, NOTE_TYPE_RULE_MODELS:['Typing'] }
    const container = new Element()
    let saves = 0
    installNoteTypeRules(container, { app:{}, settings, fields_dict:schema.fields, saveAllData:async()=>{ saves++ } })
    for (const [model, kind] of [['Обычная','basic'], ['Словарь','reverse'], ['Маски','image'], ['Пропуски','cloze']]) {
        await addLegacyRule(container)
        const editor = modals.at(-1), form = editor.contentEl
        select(form, 'Anki note type', model)
        select(form, 'Card format', 'study-' + kind)
        click(form, 'Save rule')
        await settle()
        assert.ok(modals.at(-1) !== editor, 'did not save ' + model)
        assert.equal(studyRule(settings.CUSTOM_REGEXPS[model]).kind, kind)
        assert.equal(settings.STUDY_BINDINGS[model].id, schema.ids[model])
        assert.equal(settings.CUSTOM_REGEXPS.Typing, 'Q=(.+)')
    }
    assert.equal(saves,4)
    assert.equal(Object.keys(settings.STUDY_BINDINGS).length,4)
})

test('built-in separators and custom delimited or RemNote rules cannot claim the same line in either order', async () => {
    const { ruleProblem } = await import(modules['note-type-rules'])
    const { studyExpression } = await import(modules['study-rules'])
    const { delimitedRule } = await import(modules['delimited-rule'])
    const remnote = cardFormatPresets.find(p => p.id === 'remnote').expression
    const fields = { A:['q','a'], B:['term','definition'] }
    const issue = (A, expression) => ruleProblem({CUSTOM_REGEXPS:{A}}, fields,
        {model:'B',expression,file:'',context:''}, en=>en)
    for (const [kind, legacy] of [['basic',remnote],['basic',delimitedRule(2,'::')],['reverse',delimitedRule(2,':::')]]) {
        const expression = studyExpression(kind)
        assert.match(issue(expression,legacy), /already handles this syntax/)
        assert.match(issue(legacy,expression), /already handles this syntax/)
    }
    assert.equal(issue(studyExpression('basic'), studyExpression('reverse')), '')
    assert.equal(issue(studyExpression('reverse'), remnote), '')
})

test('older bridges require an explicit choice without model IDs, even when only one template fits', async t => {
    starterFixture(t)
    delete schema.ids
    const settings = { Defaults:{Deck:'Default'}, QUICK_START_STATUS:'pending', CUSTOM_REGEXPS:{} }
    let writes = 0
    freshSetup(settings,()=>writes++)
    await settle()
    const el = modals.at(-1).contentEl
    assert.equal(el.all().filter(n=>n.text==='Choose type…').length,4)
    assert.equal(el.all().filter(n=>n.text==='Edit').length,0)
    assert.ok(row(el,'Anki did not return model IDs. Choose a type manually.'))
    const select = row(el,'Обычная').parent
    select.value = 'Обычная'
    select.onchange()
    click(el,'Skip')
    assert.equal(el.all().filter(n=>n.text==='Choose type…').length,2)
    assert.equal(writes,0)
    click(el,'Save Setup')
    await settle()
    assert.equal(writes,1)
    assert.deepEqual(settings.NOTE_TYPE_RULE_MODELS,['Обычная'])
    assert.deepEqual(settings.STUDY_BINDINGS,{})
    click(el,'Done')
})

test('collections with the same model names use independent bindings across profile changes', async t => {
    starterFixture(t)
    const previous = profile.read
    t.after(() => { profile.read = previous })
    let active = 'Default profile'
    profile.read = async () => active
    const settings = { Defaults:{Deck:'Default'}, QUICK_START_STATUS:'pending', CUSTOM_REGEXPS:{} }
    let writes = 0
    const plugin = freshSetup(settings,()=>writes++)
    const confirm = async () => {
        await settle()
        const el = modals.at(-1).contentEl
        click(el,'Save Setup')
        await settle()
        click(el,'Done')
        assert.equal(settings.ACTIVE_SETUP_PROFILE,active)
        assert.equal(settings.STUDY_BINDINGS.Обычная.id,schema.ids.Обычная)
    }
    await confirm()
    const first = structuredClone(settings.STUDY_BINDINGS)
    active = 'Second'
    const oldIds = schema.ids
    schema.ids = Object.fromEntries(Object.entries(oldIds).map(([m,id])=>[m,id+1000]))
    plugin.openProfileSetup()
    await confirm()
    assert.deepEqual(settings.ANKI_PROFILE_SETUPS['Default profile'].rules.STUDY_BINDINGS,first)
    const second = structuredClone(settings.STUDY_BINDINGS)
    assert.notDeepEqual(first,second)
    active = 'Default profile'
    schema.ids = oldIds
    plugin.openProfileSetup()
    await confirm()
    assert.deepEqual(settings.STUDY_BINDINGS,first)
    assert.deepEqual(settings.ANKI_PROFILE_SETUPS.Second.rules.STUDY_BINDINGS,second)
    assert.equal(writes,3)
})

test('Quick Start never saves a repeated model, model ID or overlapping syntax', async t => {
    starterFixture(t)
    const { studyExpression } = await import(modules['study-rules'])
    const { delimitedRule } = await import(modules['delimited-rule'])
    const { ruleSetProblem } = await import(modules['note-type-rules'])
    const binding = { id:42, fields:['Вопрос','Ответ'], kind:'basic' }
    for (const patch of [
        { NOTE_TYPE_RULE_MODELS:['Обычная','Обычная'] },
        { STUDY_BINDINGS:{'Обычная':binding,'Словарь':binding}, CUSTOM_REGEXPS:{'Обычная':'q=(.+)','Словарь':'a=(.+)'} },
        { CUSTOM_REGEXPS:{'Обычная':studyExpression('basic'),'Словарь':studyExpression('reverse',{separator:'::'})} },
        { CUSTOM_REGEXPS:{'Обычная':studyExpression('basic'),'Словарь':delimitedRule(2,'::')} }
    ]) {
        const settings = { Defaults:{Deck:'Default'}, QUICK_START_STATUS:'complete', ...patch }
        const original = structuredClone(settings)
        let writes = 0
        freshSetup(settings,()=>writes++)
        await settle()
        const modal = modals.at(-1), el = modal.contentEl
        click(el,'Save Setup')
        await settle()
        const issue = ruleSetProblem({...settings,CUSTOM_REGEXPS:Object.fromEntries(schema.names.map(name=>[name,settings.CUSTOM_REGEXPS?.[name]||'']))},en=>en)
        assert.ok(issue)
        assert.equal(writes,0)
        assert.deepEqual(settings,original)
        assert.ok(el.all().some(n=>n.text?.includes(issue)))
        modal.close()
    }
})

test('an unresolved starter proposal cannot overwrite a manually assigned format or its separator', async t => {
    starterFixture(t)
    schema.names.push('Ещё одна')
    schema.fields['Ещё одна']=['Вопрос','Ответ']
    schema.templates['Ещё одна']=schema.templates.Обычная
    schema.ids['Ещё одна']=2040000000000
    const settings = { Defaults:{Deck:'Default'}, QUICK_START_STATUS:'pending', CUSTOM_REGEXPS:{} }
    let writes = 0
    freshSetup(settings,()=>writes++)
    await settle()
    const modal = modals.at(-1), el = modal.contentEl
    const stale = row(el,'Choose type…').parent
    await addLegacyRule(el)
    const editor = modals.at(-1).contentEl
    select(editor,'Anki note type','Обычная')
    select(editor,'Card format','remnote')
    click(editor,'Save rule')
    await settle()
    assert.ok(modals.at(-1)===modal)
    assert.ok(!el.all().some(n=>n.text==='Choose type…'))
    stale.value='Обычная'
    stale.onchange()
    click(el,'Save Setup')
    await settle()
    assert.equal(writes,1)
    assert.equal(settings.CUSTOM_REGEXPS.Обычная,cardFormatPresets.find(p=>p.id==='remnote').expression)
    assert.ok(!settings.CUSTOM_REGEXPS['Ещё одна'])
    click(el,'Done')
})

function upstreamThreeRules(t, mode) {
    const savedSchema = {...schema}, original = {...profile}
    const base = modals.length
    t.after(() => {
        while(modals.length > base) modals.pop()
        for(const target of [schema, profile])for(const key of Object.keys(target)) delete target[key]
        Object.assign(profile, original)
        Object.assign(schema, savedSchema)
    })
    profile.names = async () => ['Other profile', 'Vocabulary']
    profile.read = async () => 'Vocabulary'
    const fields = {Basic:['Front','Back'], Knowledge:['Front','Back'], EnDic26:['-FW','-NW','File','Context']}
    schema.fields = structuredClone(fields)
    if (mode === 'changed') schema.fields.EnDic26 = ['-FW','-NW','Source','Notes']
    schema.names = Object.keys(schema.fields).reverse()
    schema.ids = {Basic:100,Knowledge:101,EnDic26:102}
    const settings = { UPSTREAM_REVIEW_PENDING:true, QUICK_START_STATUS:'pending',
        Defaults:{Deck:'Default'}, Syntax:{'Begin Note':'START','End Note':'END'},
        CUSTOM_REGEXPS:{Basic:'',Knowledge:'^(.+?) :: (.+)$',EnDic26:mode==='duplicate'?'^(.+?) :: (.+)$':'^(.+?) => (.+)$'},
        FILE_LINK_FIELDS:{Basic:'Front',EnDic26:'File'}, CONTEXT_FIELDS:{Basic:'Front',EnDic26:'Context'} }
    const writes=[]
    const plugin = {manifest:{id}, settings, fields_dict:fields, app:{}, note_types:Object.keys(fields),
        register(){}, async saveAllData(){writes.push(structuredClone(this.settings))},
        pickProfile:async()=>assert.fail('never select the first profile during transfer')}
    const launch=setupCommand(plugin)
    return {plugin,writes,launch,settings}
}

test('upstream transfer preserves Basic blocks and two custom separators across a reordered model list',async t=>{
    const {plugin,writes,launch,settings}=upstreamThreeRules(t)
    const previous=structuredClone(settings)
    assert.throws(()=>plugin.checkSetupProfile('Vocabulary'), {reason:'setup'})
    launch.callback(); await settle()
    const modal=modals.at(-1), body=modal.contentEl
    assert.equal(modal.titleEl.text,'Import from Obsidian_to_Anki')
    assert.equal(quickProfile(body).value,'Vocabulary')
    assert.equal(body.all().filter(n=>n.text==='Edit').length,3)
    assert.equal(row(body,'Add Rudonium default rules').parent.children[0].checked,false)
    assert.deepEqual(settings,previous)
    click(body,'Save Setup'); await settle()
    assert.equal(writes.length,1)
    assert.equal(settings.UPSTREAM_REVIEW_PENDING,false)
    assert.equal(settings.ACTIVE_SETUP_PROFILE,'Vocabulary')
    assert.deepEqual(settings.CUSTOM_REGEXPS,previous.CUSTOM_REGEXPS)
    assert.equal(settings.RULE_TRANSFER.bound.Basic.id,100)
    assert.equal(settings.RULE_TRANSFER.original.length,3)
    assert.equal(settings.RULE_TRANSFER.held.length,0)
    assert.doesNotThrow(()=>plugin.checkSetupProfile('Vocabulary'))
    click(body,'Done')
    launch.callback();await settle()
    assert.equal(modals.at(-1).contentEl.all().filter(n=>n.text==='Edit').length,3)
    click(modals.at(-1).contentEl,'Save Setup');await settle()
    assert.deepEqual(settings.RULE_TRANSFER,writes[0].RULE_TRANSFER)
    click(modals.at(-1).contentEl,'Done')
})

test('upstream transfer holds changed fields, keeps original mappings and matches only on confirmation',async t=>{
    const {launch,writes,settings}=upstreamThreeRules(t,'changed')
    launch.callback();await settle()
    const body=modals.at(-1).contentEl
    assert.equal(body.all().filter(n=>n.text==='Edit').length,2)
    click(body,'Match…')
    const dialog=modals.at(-1)
    assert.equal(row(dialog.contentEl,'Match').disabled,true)
    click(dialog.contentEl,'Keep disabled')
    assert.equal(writes.length,0)
    click(body,'Save Setup');await settle()
    assert.equal(writes.length,1)
    assert.equal(settings.CUSTOM_REGEXPS.EnDic26,'')
    assert.equal(settings.INACTIVE_CUSTOM_REGEXPS.EnDic26,'^(.+?) => (.+)$')
    assert.equal(settings.RULE_TRANSFER.held[0].file,'File')
    assert.equal(settings.RULE_TRANSFER.held[0].context,'Context')
    click(body,'Done')
    launch.callback();await settle()
    const again=modals.at(-1).contentEl
    click(again,'Match…')
    const match=modals.at(-1).contentEl
    const pick=(role,index)=>{
        const list=match.all().find(n=>n.tag==='select'&&n.attr['aria-label']===role)
        list.value=String(index);list.onchange()
    }
    pick('File link',2)
    assert.equal(row(match,'Match').disabled,true)
    pick('Context',3)
    assert.equal(row(match,'Match').disabled,false)
    click(match,'Match')
    assert.equal(settings.CUSTOM_REGEXPS.EnDic26,'')
    click(again,'Save Setup');await settle()
    assert.equal(writes.length,2)
    assert.equal(settings.CUSTOM_REGEXPS.EnDic26,'^(.+?) => (.+)$')
    assert.equal(settings.FILE_LINK_FIELDS.EnDic26,'Source')
    assert.equal(settings.CONTEXT_FIELDS.EnDic26,'Notes')
    assert.equal(settings.RULE_TRANSFER.held.length,0)
    assert.equal(settings.RULE_TRANSFER.original.find(r=>r.model==='EnDic26').file,'File')
    click(again,'Done')
})

test('upstream transfer rejects duplicate separators and recycled model IDs without any write',async t=>{
    const {launch,writes,settings}=upstreamThreeRules(t,'duplicate')
    const before=structuredClone(settings)
    launch.callback();await settle()
    const modal=modals.at(-1)
    click(modal.contentEl,'Save Setup'); await settle()
    assert.equal(writes.length,0)
    assert.deepEqual(settings,before)
    assert.ok(modal.contentEl.all().some(n=>n.text?.includes('::') && n.text.includes('Knowledge') && n.text.includes('EnDic26')))
    modal.close()
    settings.CUSTOM_REGEXPS.EnDic26='^(.+?) => (.+)$'
    launch.callback(); await settle()
    schema.ids.EnDic26=910
    click(modals.at(-1).contentEl,'Save Setup'); await settle()
    assert.equal(writes.length,0)
    assert.ok(modals.at(-1).contentEl.all().some(n=>n.text?.includes('Model IDs changed')))
    modals.at(-1).close()
})

test('upstream transfer rolls back original settings, status and field cache on a failed write',async t=>{
    const {launch,plugin,settings}=upstreamThreeRules(t,'changed')
    const before=structuredClone(settings),fields=plugin.fields_dict
    plugin.saveAllData=async()=>{throw new Error('disk full')}
    launch.callback();await settle()
    click(modals.at(-1).contentEl,'Save Setup');await settle()
    assert.deepEqual(settings,before)
    assert.equal(plugin.fields_dict,fields)
    assert.throws(()=>plugin.checkSetupProfile('Vocabulary'), {reason:'setup'})
    modals.at(-1).close()
})

test('card format menu keeps the ID and label of each option, places image after regex, and uses accessible icons', async t => {
    const saved = Object.getOwnPropertyDescriptor(globalThis,'CSS')
    t.after(() => saved ? Object.defineProperty(globalThis,'CSS',saved) : delete globalThis.CSS)
    for (const rich of [true,false]) for (const ru of [true,false]) for (const fieldCount of [2,4]) {
        Object.defineProperty(globalThis,'CSS',{configurable:true, value:{supports: (a,b) => rich && a === 'appearance' && b === 'base-select'}})
        const fields = ['Front','Back','File','Context'].slice(0,fieldCount)
        const settings = { INTERFACE_LANGUAGE: ru ? 'ru' : 'en', CUSTOM_REGEXPS:{EnDic26:''},
            NOTE_TYPE_RULE_MODELS:['EnDic26'], Syntax:{'Begin Note':'!--','End Note':'!---'} }
        const container = new Element()
        installNoteTypeRules(container, {settings, app:{},fields_dict:{EnDic26:fields},saveAllData:async()=>assert.fail()})
        click(container,ru?'Изменить':'Edit')
        const modal = modals.at(-1), form = modal.contentEl
        const title = ru ? 'Формат карточки' : 'Card format'
        const field = () => row(form, title)
        const menu = field().children[0]
        const [ordinary, marked] = menu.children
        assert.equal(menu.attr['aria-label'],title)
        assert.deepEqual(ordinary.children.slice(-2).map(o=>o.value), ['custom','study-image'])
        assert.equal(ordinary.children.at(-1).text,ru?'Маски на изображении':'Image masks')
        assert.deepEqual(marked.children.map(o=>o.value),['marker-table','marker-block'])
        const options = [...ordinary.children, ...marked.children]
        assert.equal(options.filter(o=>o.value==='study-image').length,1)
        assert.equal(options.some(o=>o.value==='study-cloze'), fieldCount===2)
        assert.equal(field().children.at(-1).icon,'brackets')
        for (const opt of options) {
            assert.ok(opt.text)
            assert.equal(opt.children.length,rich ? 1 : 0)
            if (rich) {
                const glyph = opt.children[0]
                assert.ok(glyph.icon)
                assert.equal(glyph.attr['aria-hidden'],'true')
                if (opt.value === 'study-image') assert.equal(glyph.icon,'image')
                if (opt.value === 'custom') assert.equal(glyph.icon,'regex')
                if (opt.value === 'remnote') assert.equal(glyph.icon,'align-left')
            }
        }
        select(form,title,'remnote')
        assert.equal(field().children[0].value,'remnote')
        assert.equal(field().children.at(-1).icon,'align-left')
        click(form,ru?'Отмена':'Cancel')
        assert.equal(settings.CUSTOM_REGEXPS.EnDic26,'')
    }
})
