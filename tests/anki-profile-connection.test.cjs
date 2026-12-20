// SPDX-License-Identifier: GPL-3.0-only
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { load } = require('./benchmark/migration-modules.cjs')

class Element {
    constructor(tag = 'div', options = {}) {
        this.tag = tag
        this.text = options.text ?? ''
        this.children = []
        this.value = options.value ?? ''
        this.attrs = { ...options.attr }
        this.isConnected = true
        const classes = new Set()
        this.classList = { add: (...names) => names.forEach(name => classes.add(name)), contains: name => classes.has(name),
            toggle: (name, state) => state ? classes.add(name) : classes.delete(name) }
    }
    createDiv(options) { return this.createEl('div', options) }
    createSpan(options) { return this.createEl('span', options) }
    createEl(tag, options) {
        const el = new Element(tag, options)
        el.parent = this
        el.classes = options?.cls
        this.children.push(el)
        return el
    }
    empty() { this.children = []; this.text = '' }
    setAttribute(name, value) { this.attrs[name] = value }
    setText(text) { this.empty(); this.text = text }
    focus() { this.focused = true }
    nodes() { return [this, ...this.children.flatMap(el => el.nodes())] }
}

async function fixture(settings = {}, lang = 'en') {
    const calls = []
    const host = { read: () => { throw Error('failed to issue request') } }
    const stack = []
    class Modal {
        constructor() { this.titleEl = new Element('h2'); this.contentEl = new Element(); this.modalEl = new Element() }
        open() { stack.push(this); host.modal = this; this.onOpen() }
        close() { stack.splice(stack.indexOf(this), 1); host.modal = stack.at(-1); this.onClose() }
    }
    const api = {
        invoke: async (action, params) => { calls.push(action); return host.read(action, params) },
        withFastScanReadLock: (_plugin, action) => action(), savePluginDataInOrder: (_plugin, action) => action(),
        Setting: class {
            constructor(parent) { this.settingEl = parent.createDiv(); this.descEl = this.settingEl.createDiv(); this.controlEl = this.settingEl.createDiv() }
            setName(label) { this.settingEl.label = label; return this }
            setDesc() { return this }
            addToggle(install) {
                const toggleEl = this.controlEl.createEl('switch')
                install({ toggleEl, setValue(value) { toggleEl.value = value; return this },
                    setDisabled(value) { toggleEl.disabled = value; return this },
                    onChange(action) { toggleEl.change = action; return this } })
                return this
            }
        },
        setIcon(el, id) { el.icon = id },
        Modal, installModalLayout() {}, uiFor: () => (en, ru) => lang === 'ru' ? ru : en,
        uiDiagnostic: error => String(error),
    }
    const mods = await load(['anki', 'anki-transport', 'anki-profile', 'anki-profile-ui', 'status-notice'], api, {
        anki: "import { invoke } from './anki-mock'; export { invoke }",
    }, { window: { setTimeout: (fn, ms) => setTimeout(fn, Math.min(ms, 40)), clearTimeout } })
    const plugin = { settings, app: {} }
    const check = (pinned, signal) => mods['anki-profile'].requireExpectedAnkiProfile(plugin, pinned, signal)
    async function openProblem(stage = 'before-write', details) {
        const problem = await check().then(() => assert.fail('expected a profile error'), error => error)
        mods['anki-profile-ui'].showAnkiProfileProblem(plugin, problem, stage, details)
    }
    const buttons = () => host.modal?.contentEl.nodes().filter(el => el.tag === 'button') ?? []
    const text = () => [host.modal.titleEl.text, ...host.modal.contentEl.nodes().map(el => el.text)].join('\n')
    return { host, calls, check, openProblem, buttons, text, plugin, mods, AnkiProfileError: mods['anki-profile'].AnkiProfileError }
}

test('General has one live profile picker, a deck row, and a single pin control with explicit confirmation', async () => {
    const { host, calls, mods, plugin, AnkiProfileError } = await fixture({ ACTIVE_SETUP_PROFILE: 'A', Defaults: { Deck: 'Original' } }, 'ru')
    let active = 'A', connected = 0, refreshes = 0, report
    const saved = []
    plugin.saveData = async data => saved.push(structuredClone(data))
    host.read = (name, args) => {
        if (name === 'getProfiles') return ['A', 'B']
        if (name === 'getActiveProfile') return active
        if (name === 'deckNames') return ['Default']
        if (name === 'loadProfile') { active = args.name; return true }
        assert.fail(name)
    }
    const pane = new Element()
    mods['anki-profile-ui'].installAnkiProfileSettings(pane, plugin, {
        connected: () => connected++,
        mountDeck: onStatus => {
            report = onStatus
            pane.createDiv().label = 'Колода по умолчанию'
            return async () => { refreshes++; report(active) }
        },
    })
    await new Promise(setImmediate)
    report(active)
    assert.deepEqual(pane.children.map(n => n.label), ['Профиль Anki', 'Колода по умолчанию', 'Закрепить профиль за хранилищем'])
    const find = tag => pane.nodes().filter(el => el.tag === tag)
    assert.equal(find('select').length, 1)
    const [chooser] = find('select'), [refresh, confirm] = find('button'), [pin] = find('switch')
    assert.equal(chooser.value, 'A')
    assert.equal(refresh.icon, 'refresh-cw')
    assert.equal(refresh.attrs['aria-label'], 'Обновить список профилей Anki')
    assert.equal(confirm.hidden, true)
    assert.equal(pin.value, false)
    assert.equal(saved.length, 0)
    refresh.onclick()
    await new Promise(setImmediate)
    assert.equal(refreshes, 1)
    assert.equal(calls.filter(name => name === 'getProfiles').length, 2)
    await pin.change(true)
    assert.equal(pin.value, true)
    assert.equal(plugin.settings.EXPECTED_ANKI_PROFILE, undefined)
    assert.equal(confirm.hidden, false)
    plugin.settings.EXPECTED_ANKI_PROFILE = 'A'
    report(active)
    assert.equal(confirm.hidden, true)
    report(undefined, new AnkiProfileError('mismatch', 'A', 'B'))
    assert.equal(confirm.hidden, false)
    assert.ok(pane.nodes().some(el => /Профиль хранилища · A\nОткрыт в Anki · B/.test(el.text)))
    chooser.value = 'B'
    const pending = chooser.onchange()
    assert.equal(pin.disabled, true)
    await pending
    assert.equal(connected, 1)
    assert.equal(plugin.settings.EXPECTED_ANKI_PROFILE, 'B')
    assert.equal(plugin.settings.ACTIVE_SETUP_PROFILE, 'A')
    assert.equal(plugin.settings.Defaults.Deck, 'Original')
    assert.equal(calls.filter(name => name === 'loadProfile').length, 1)
    assert.equal(pin.disabled, false)
    plugin.saveData = async () => { throw Error('Storage unavailable') }
    await pin.change(false)
    assert.equal(pin.value, true)
    assert.equal(plugin.settings.REQUIRE_ANKI_PROFILE, true)
    assert.ok(pane.nodes().some(el => el.text.includes('Storage unavailable')))
})

test('offline has priority in automatic, bound and unconfigured modes; each check makes just one read', async () => {
    for (const settings of [{}, { REQUIRE_ANKI_PROFILE: true, EXPECTED_ANKI_PROFILE: 'Main' }, { REQUIRE_ANKI_PROFILE: true }]) {
        const { host, calls, check } = await fixture(Object.freeze(settings))
        await assert.rejects(check(), { reason: 'unreachable' })
        host.read = () => new Promise(() => {})
        await assert.rejects(check(), { reason: 'unreachable' })
        assert.deepEqual(calls, ['getActiveProfile', 'getActiveProfile'])
    }
})

test('when Anki responds, distinguish closed collection, unsupported add-on, missing binding, changed settings and wrong pinned profile', async () => {
    const settings = { REQUIRE_ANKI_PROFILE: true }
    const { host, check, calls } = await fixture(settings)
    host.read = () => null
    await assert.rejects(check(), { reason: 'unavailable' })
    host.read = () => { throw Error('collection is not available') }
    await assert.rejects(check(), { reason: 'unavailable' })
    host.read = () => { throw Error('unsupported action') }
    await assert.rejects(check(), { reason: 'unsupported' })
    host.read = () => 'Other'
    await assert.rejects(check(), { reason: 'unconfigured', actual: 'Other' })
    host.read = () => { settings.EXPECTED_ANKI_PROFILE = 'Main'; return 'Other' }
    await assert.rejects(check(), { reason: 'changed' })
    host.read = () => 'Other'
    await assert.rejects(check(), { reason: 'mismatch', expected: 'Main', actual: 'Other' })
    settings.REQUIRE_ANKI_PROFILE = false
    await assert.rejects(check('Main'), { reason: 'mismatch', expected: 'Main', actual: 'Other' })
    assert.equal(await check(), 'Other')
    assert.deepEqual(calls, Array(8).fill('getActiveProfile'))
})

test('offline → online and unbound in Russian: offer binding only after a verified response', async () => {
    const { host, openProblem, buttons, calls, text } = await fixture(Object.freeze({ REQUIRE_ANKI_PROFILE: true }), 'ru')
    await openProblem()
    assert.equal(host.modal.titleEl.text, 'Нет соединения с Anki')
    assert.match(text(), /Запустите Anki на компьютере/)
    assert.doesNotMatch(text(), /Не выбран|Не подтверждён|настройки профиля/i)
    assert.deepEqual(buttons().map(el => el.text), ['Проверить соединение', 'Закрыть'])
    host.read = () => 'Main'
    await buttons()[0].onclick()
    assert.equal(host.modal.titleEl.text, 'Настройте профиль Anki')
    assert.match(text(), /Открыт в Anki · Main/)
    assert.deepEqual(buttons().map(el => el.text), ['Открыть настройки профиля', 'Проверить соединение', 'Закрыть'])
    assert.deepEqual(calls, ['getActiveProfile', 'getActiveProfile'])
})

test('offline → mismatch → offline → online: retry updates actions and preserves interrupted-operation details without resuming writes', async () => {
    const { host, openProblem, buttons, calls, text } = await fixture(Object.freeze({ REQUIRE_ANKI_PROFILE: true, EXPECTED_ANKI_PROFILE: 'Main' }))
    await openProblem('in-progress', 'Two requests had already been submitted.')
    assert.deepEqual(buttons().map(el => el.text), ['Check Connection', 'Close'])
    host.read = () => 'Other'
    await buttons()[0].onclick()
    assert.match(text(), /Expected · Main\nActive in Anki · Other/)
    assert.deepEqual(buttons().map(el => el.text), ['Open Profile Settings', 'Check Connection', 'Close'])
    host.read = () => { throw Error('failed to issue request') }
    await buttons().find(button => button.text === 'Check Connection').onclick()
    assert.deepEqual(buttons().map(el => el.text), ['Check Connection', 'Close'])
    assert.doesNotMatch(text(), /Other|Expected ·/)
    host.read = () => 'Main'
    await buttons()[0].onclick()
    assert.equal(host.modal.titleEl.text, 'Connected to Anki')
    assert.ok(host.modal.contentEl.nodes().some(el => el.classList.contains('is-connected')))
    assert.match(text(), /Two requests had already been submitted/)
    assert.match(text(), /run the operation again/)
    assert.deepEqual(buttons().map(el => el.text), ['Close'])
    assert.deepEqual(calls, Array(4).fill('getActiveProfile'))
})

test('repeat clicks and closing during retry issue one read and do not reopen or mutate the dialog', async () => {
    const { host, openProblem, buttons, calls } = await fixture()
    await openProblem()
    let reply
    host.read = () => new Promise(resolve => { reply = resolve })
    const check = buttons()[0]
    const pending = check.onclick()
    assert.ok(host.modal.contentEl.nodes().some(el => el.classList.contains('is-checking')))
    await check.onclick()
    await new Promise(setImmediate)
    host.modal.close()
    reply('Main')
    await pending
    assert.deepEqual(buttons(), [])
    assert.deepEqual(calls, ['getActiveProfile', 'getActiveProfile'])
})

test('an empty schema on first export preserves the typed connection failure for the calling command', async () => {
    const notices = [], log = []
    class AnkiProfileError extends Error {}
    const problem = new AnkiProfileError()
    const { 'scan-state': scan } = await load(['scan-state'], {
        AnkiProfileError, Notice: class { constructor(text) { notices.push(text) } }, uiFor: () => en => en,
    })
    const plugin = { settings: {}, fields_dict: {} }
    scan.states.set(plugin, { refreshInitialSchema: async () => { throw problem } })
    await assert.rejects(scan.prepareInitialSchema(plugin, async line => log.push(line)), error => error === problem)
    assert.deepEqual(notices, [])
    assert.deepEqual(log, [])
})

test('closed Anki → profile picker → unrelated profile → previous profile stays in one read-only dialog', async () => {
    const { host, calls, openProblem, buttons, text, plugin, AnkiProfileError } = await fixture({
        ACTIVE_SETUP_PROFILE: 'First', EXPECTED_ANKI_PROFILE: '', REQUIRE_ANKI_PROFILE: false,
    })
    let setups = 0
    plugin.openProfileSetup = () => { setups++ }
    plugin.checkSetupProfile = actual => {
        if (actual !== 'First') throw new AnkiProfileError('setup', 'First', actual)
    }
    await openProblem()
    const original = host.modal
    await openProblem()
    assert.equal(host.modal,original)
    host.read = () => null
    await buttons()[0].onclick()
    assert.match(text(), /collection|profile/i)
    host.read = () => 'Second'
    await buttons()[0].onclick()
    assert.equal(host.modal,original)
    assert.equal(host.modal.titleEl.text,'Different Anki Profile')
    assert.match(text(), /First[\s\S]*Second/)
    assert.equal(setups,0)
    host.read = () => 'First'
    await buttons().find(button => button.text === 'Check Connection').onclick()
    assert.equal(host.modal.titleEl.text,'Connected to Anki')
    assert.deepEqual(calls,Array(5).fill('getActiveProfile'))
    assert.equal(setups,0)
})

test('profile menu uses the live list, waits for the collection, and never loads an already active profile', async () => {
    const names = ['Основной', 'Deutsch', 'Deutsch']
    const reads = ['Main', 'Main', null, 'Deutsch', 'Deutsch']
    const calls = []
    const { 'anki-profile': profiles } = await load(['anki', 'anki-profile'], {
        withAnkiDeadline: fn => fn(),
        invoke: async (action, params) => {
            calls.push([action, params])
            if (action === 'getProfiles') return names
            if (action === 'getActiveProfile') return reads.length ? reads.shift() : 'Deutsch'
            if (action === 'deckNames') return ['Default']
            if (action === 'loadProfile') return true
            assert.fail(action)
        },
    }, { anki: "import { invoke } from './anki-mock'; export { invoke }" }, { window: { setTimeout: fn => setTimeout(fn, 0) }, performance })
    assert.deepEqual([...await profiles.readAnkiProfiles()], ['Основной', 'Deutsch'])
    assert.equal(await profiles.activateAnkiProfile('Deutsch'), 'Main')
    assert.equal(await profiles.activateAnkiProfile('Deutsch'), 'Deutsch')
    assert.equal(calls.filter(([action]) => action === 'loadProfile').length, 1)
    assert.equal(calls.find(([action]) => action === 'loadProfile')[1].name, 'Deutsch')
})

test('closed Anki, unsupported actions, refusals, cancellation and pending profile switches have distinct results', async () => {
    let list, active = 'A', response = false, calls = 0, clock = 0
    const { 'anki-profile': profiles } = await load(['anki', 'anki-profile'], {
        withAnkiDeadline: fn => fn(),
        invoke: async action => {
            if (action === 'getProfiles') { if (list instanceof Error) throw list; return list }
            if (action === 'deckNames') return ['Default']
            if (action === 'getActiveProfile') return active
            if (action === 'loadProfile') { calls++; if (response instanceof Error) throw response; return response }
            assert.fail(action)
        },
    }, { anki: "import { invoke } from './anki-mock'; export { invoke }" }, { window: { setTimeout: fn => setTimeout(fn, 0) }, performance: { now: () => (clock += 6000) } })
    for (const invalid of [[], ['A', 1], [' '], new Error('unsupported action')]) {
        list = invalid
        await assert.rejects(profiles.readAnkiProfiles(), { reason: 'profileList' })
    }
    list = new Error('failed to issue request')
    await assert.rejects(profiles.readAnkiProfiles(), { reason: 'unreachable' })
    await assert.rejects(profiles.activateAnkiProfile('B'), { reason: 'loadRefused' })
    response = new Error('unsupported action')
    await assert.rejects(profiles.activateAnkiProfile('B'), { reason: 'loadUnsupported' })
    response = true; active = null
    await assert.rejects(profiles.activateAnkiProfile('B'), { reason: 'loadTimeout' })
    const before = calls
    await assert.rejects(profiles.activateAnkiProfile('B', AbortSignal.abort()), { name: 'AbortError' })
    assert.equal(calls, before)
})

test('the picker switches profiles only after a readable collection confirms its name, then returns to the same setup', async () => {
    const {host, plugin, mods, calls} = await fixture({REQUIRE_ANKI_PROFILE: true, EXPECTED_ANKI_PROFILE: 'A', Defaults: { Deck: 'Old' }});
    let active = 'A', returned = 0, persisted, releaseDeck;
    const pending = new Promise(resolve => { releaseDeck = resolve });
    host.read = (action, params) => {
        if (action === 'getProfiles') return ['A','B'];
        if (action === 'getActiveProfile') return active;
        if (action === 'loadProfile') { active = params.name; return true }
        if (action === 'deckNames') return pending;
        assert.fail(action);
    };
    plugin.saveData = async data => { persisted = structuredClone(data) };
    mods['anki-profile-ui'].openAnkiProfileSettings(plugin, () => returned++);
    await new Promise(setImmediate);
    const select = host.modal.contentEl.nodes().find(el => el.tag === 'select');
    assert.deepEqual(select.children.map(el => el.value),['','A','B']);
    select.value = 'B';
    const switchRequest = select.onchange();
    await new Promise(setImmediate);
    const picker = host.modal
    assert.equal(picker.contentEl.nodes().find(el => el.text === 'Close').disabled, true)
    picker.close()
    assert.equal(host.modal, picker)
    await select.onchange()
    assert.equal(plugin.settings.EXPECTED_ANKI_PROFILE,'A'); assert.equal(persisted,undefined);
    releaseDeck(['New deck']); await switchRequest;
    assert.equal(persisted.settings.EXPECTED_ANKI_PROFILE, 'B');
    assert.equal(plugin.settings.ACTIVE_SETUP_PROFILE,'A'); assert.equal(plugin.settings.Defaults.Deck,'Old');
    assert.equal(calls.filter(action=>action==='loadProfile').length,1); assert.equal(returned,1);
});

test('picker refresh recovers after closed Anki, and a refused selection leaves the vault binding intact', async () => {
    const {host, plugin, mods, buttons, text} = await fixture({REQUIRE_ANKI_PROFILE:true, EXPECTED_ANKI_PROFILE:'A'},'ru');
    let returned = 0;
    plugin.saveData = async () => assert.fail('unexpected settings write');
    mods['anki-profile-ui'].openAnkiProfileSettings(plugin,()=>returned++);
    await new Promise(setImmediate);
    assert.match(text(),/Запустите Anki/);
    host.read = action => ({getProfiles:['A','B'],getActiveProfile:'A',loadProfile:false})[action];
    buttons().find(el=>el.text==='Обновить список').onclick();
    await new Promise(setImmediate);
    const select = host.modal.contentEl.nodes().find(el=>el.tag==='select');
    select.value = 'B'; await select.onchange();
    assert.match(text(),/отклонила запрос/); assert.equal(plugin.settings.EXPECTED_ANKI_PROFILE,'A');
    assert.equal(returned,0); assert.equal(select.disabled,false);
    host.modal.close();
});

test('profile warning keeps retry and close in the footer and restores the warning when its picker is dismissed', async () => {
    const { host, plugin, openProblem, buttons } = await fixture({ REQUIRE_ANKI_PROFILE: true, EXPECTED_ANKI_PROFILE: 'Main' })
    host.read = action => action === 'getProfiles' ? ['Main', 'Other'] : 'Other'
    await openProblem()
    const warning = host.modal
    const footer = buttons().find(button => button.text === 'Close').parent
    assert.deepEqual(footer.children.map(button => button.text), ['Check Connection', 'Close'])
    buttons().find(button => button.text === 'Open Profile Settings').onclick()
    await new Promise(setImmediate)
    const close = buttons().find(button => button.text === 'Close')
    assert.deepEqual(close.parent.children.map(button => button.text), ['Close'])
    close.onclick()
    assert.equal(host.modal, warning)
    host.read = () => 'Main'
    await buttons().find(button => button.text === 'Check Connection').onclick()
    assert.equal(buttons()[0].focused, true)
    assert.equal(plugin.settings.EXPECTED_ANKI_PROFILE, 'Main')
})

test('the first profile can open before any collection; explicit choices take precedence and keep imported rules unowned until saved', async () => {
    const { host, calls, plugin, mods } = await fixture({ QUICK_START_STATUS: 'pending', Defaults: { Deck: 'Imported' } })
    let active
    host.read = (action, params) => {
        if (action === 'getActiveProfile') return active
        if (action === 'loadProfile') { active = params.name; return true }
        if (action === 'deckNames') return ['Default']
        assert.fail(action)
    }
    const writes = []
    plugin.saveData = async data => { writes.push(data.settings) }
    const connect = mods['anki-profile-ui'].connectAnkiProfileSelection
    await connect(plugin, 'Zeta', undefined, true)
    assert.equal(active, 'Zeta')
    assert.equal(writes.length, 0)
    await connect(plugin, 'Alpha')
    await connect(plugin, 'Beta')
    assert.equal(active, 'Beta')
    assert.equal(plugin.settings.ACTIVE_SETUP_PROFILE, undefined)
    assert.equal(plugin.settings.EXPECTED_ANKI_PROFILE, 'Beta')
    assert.equal(plugin.settings.Defaults.Deck, 'Imported')
    await assert.rejects(connect(plugin, 'Zeta', undefined, true), { reason: 'changed' })
    assert.equal(calls.filter(action => action === 'loadProfile').length, 3)
})

test('refresh clears an offline status and ignores a late failed list request', async () => {
    const { host, buttons, plugin, mods } = await fixture({})
    mods['anki-profile-ui'].openAnkiProfileSettings(plugin)
    await new Promise(setImmediate)
    const offline = host.modal.contentEl.nodes().find(el => el.text.includes('Refresh list”.'))
    assert.ok(offline)
    assert.equal(offline.classList.contains('rudonium-text-error'), false)
    const refresh = buttons().find(el => el.text === 'Refresh list')
    const select = host.modal.contentEl.nodes().find(el => el.tag === 'select')
    let fail
    host.read = action => action === 'getProfiles' ? new Promise((_, no) => { fail = no }) : 'Zeta'
    refresh.onclick()
    await new Promise(setImmediate)
    host.read = action => action === 'getProfiles' ? ['Zeta', 'Beta'] : 'Zeta'
    refresh.onclick()
    await new Promise(setImmediate)
    fail(Error('failed to issue request'))
    await new Promise(setImmediate)
    assert.equal(select.value, 'Zeta')
    assert.deepEqual(select.children.map(option => option.value), ['', 'Zeta', 'Beta'])
    assert.equal(offline.text, '')
    host.modal.close()
})

test('switches before upstream review never bind imported rules to the previously open collection', async () => {
    for (const { locked, history } of [{}, { history:true }, { locked:true, history:true }]) {
        const { host, plugin, mods } = await fixture({ UPSTREAM_REVIEW_PENDING:true,
            ...(history ? {} : { QUICK_START_STATUS:'pending' }),
            ...(locked ? { REQUIRE_ANKI_PROFILE:true, EXPECTED_ANKI_PROFILE:'A' } : {}),
            CUSTOM_REGEXPS:{ EnDic26:'^(.+?) => (.+)$', Basic:'' }, Defaults:{Deck:'Imported'} })
        plugin.file_hashes = history ? { 'existing.md':'abc' } : {}
        plugin.added_media = history ? ['pronunciation.mp3'] : []
        let active = 'A'
        host.read = (action, params) => {
            if (action === 'getActiveProfile') return active
            if (action === 'loadProfile') { active = params.name; return true }
            if (action === 'deckNames') return ['Default']
            assert.fail(action)
        }
        const writes = []
        plugin.saveData = async data => writes.push(structuredClone(data))
        const connect = mods['anki-profile-ui'].connectAnkiProfileSelection
        await assert.rejects(connect(plugin, 'First', undefined, true), {reason:'changed'})
        assert.equal(active, 'A')
        for (const name of ['Vocabulary', 'Second']) {
            await connect(plugin, name)
            assert.equal(active, name)
            assert.equal(plugin.settings.ACTIVE_SETUP_PROFILE, undefined)
            assert.equal(plugin.settings.UPSTREAM_REVIEW_PENDING, true)
            assert.deepEqual(plugin.settings.CUSTOM_REGEXPS, { EnDic26:'^(.+?) => (.+)$', Basic:'' })
            assert.equal(plugin.settings.Defaults.Deck, 'Imported')
            if (locked) {
                assert.equal(writes.at(-1).settings.EXPECTED_ANKI_PROFILE, name)
                assert.equal(writes.at(-1).settings.ACTIVE_SETUP_PROFILE, undefined)
            } else assert.equal(writes.length,0)
        }
    }
})

test('ordinary pre-Quick-Start vault still retains the outgoing owner on an explicit profile change', async () => {
    const { host, plugin, mods } = await fixture({ CUSTOM_REGEXPS:{ Vocabulary:'^(.+?) :: (.+)$' }, Defaults:{Deck:'Words'} })
    plugin.file_hashes = { 'existing.md':'abc' }
    let active = 'Languages'
    host.read = (action, params) => {
        if (action === 'getActiveProfile') return active
        if (action === 'loadProfile') { active = params.name; return true }
        if (action === 'deckNames') return ['Default']
        assert.fail(action)
    }
    const writes = []
    plugin.saveData = async data => writes.push(structuredClone(data))
    const connect = mods['anki-profile-ui'].connectAnkiProfileSelection
    await connect(plugin, 'Second')
    await connect(plugin, 'Third')
    assert.equal(active, 'Third')
    assert.equal(writes.length,1)
    assert.equal(writes[0].settings.ACTIVE_SETUP_PROFILE, 'Languages')
    assert.equal(plugin.settings.ACTIVE_SETUP_PROFILE,'Languages')
    assert.equal(plugin.settings.Defaults.Deck,'Words')
    assert.deepEqual(plugin.settings.CUSTOM_REGEXPS,{ Vocabulary:'^(.+?) :: (.+)$' })
})
