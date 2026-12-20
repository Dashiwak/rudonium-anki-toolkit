// SPDX-License-Identifier: GPL-3.0-only
// Exercise the real notice renderer without opening Obsidian or writing an Anki collection.
const assert = require('node:assert/strict')
const test = require('node:test')
const { readFileSync } = require('node:fs')
const { resolve } = require('node:path')
const { stripTypeScriptTypes } = require('node:module')
const vm = require('node:vm')

class Element {
    constructor(tag, options = {}) {
        this.tag = tag
        this.children = []
        this.text = options.text
        this.classes = new Set([options.cls ?? []].flat())
        this.attributes = { ...options.attr }
        this.classList = { add: (...classes) => classes.forEach(cls => this.classes.add(cls)) }
    }
    createEl(tag, options) {
        const el = new Element(tag, options)
        this.children.push(el)
        return el
    }
    createDiv(options) { return this.createEl('div', options) }
    createSpan(options) { return this.createEl('span', options) }
    setText(text) { this.text = text }
    focus() { this.focused = true }
    empty() { this.children = []; this.text = '' }
    setAttribute(name, value) { this.attributes[name] = value }
    addEventListener(name, callback) { this['on' + name] = callback }
    contains(node) { return node === this || this.children.some(child => child.contains(node)) }
    find(predicate) {
        if (predicate(this)) return this
        for (const child of this.children) {
            const result = child.find(predicate)
            if (result) return result
        }
    }
}

async function setup(preview = false, window = {}) {
    const notices = [], dialogs = []
    class Notice {
        constructor(fragment, duration) {
            this.containerEl = new Element('div', { cls: 'notice' })
            this.messageEl = this.containerEl.createDiv({ cls: 'notice-message' })
            this.fragment = fragment
            this.duration = duration
            notices.push(this)
        }
        hide() { this.hidden = true }
    }
    const context = vm.createContext({ window, AbortController, createFragment: () => new Element('fragment') })
    const api = (exports) => new vm.SyntheticModule(Object.keys(exports), function () {
        for (const [k,v] of Object.entries(exports)) this.setExport(k,v)
    }, { context })
    const fromSource = name => new vm.SourceTextModule(stripTypeScriptTypes(
        readFileSync(resolve(__dirname, '../src/' + name + '.ts'), 'utf8'), { mode: 'transform' }), { context })
    const noop = () => {}
    class Modal {
        titleEl = new Element('h1')
        modalEl = new Element('section')
        contentEl = new Element('div')
        constructor(app) { this.app = app }
        open() { dialogs.push(this); this.onOpen() }
        close() { this.onClose() }
    }
    const status = fromSource('status-notice')
    const modules = new Map([
        ['obsidian', api({ Notice, Modal })], ['./status-notice', status], ['./sync-outcome', fromSource('sync-outcome')],
        ['./interface-language', api({ englishUi: en => en, uiDiagnostic: error => error.message })],
        ['./sync-difference-ui', api({ openAuditSource: noop, openAuditAnkiNote: noop, renderFieldComparison: noop })],
        ['./modal-layout', api({ installModalLayout: noop })],
        ['./audio-ui', api({ audioAction: noop, previewAudio: noop, removedAudio: () => [] })],
        ['./audio-editor', api({ stopVaultAudio: noop })], ['./dialog-confirmation', api({ confirmDialog: noop })],
    ])
    const module = preview ? fromSource('bidirectional-ui') : status
    await module.link(id => { assert.ok(modules.has(id), id); return modules.get(id) })
    await module.evaluate()
    return { ...module.namespace, notices, dialogs }
}
const russian = (_en, ru) => ru
test('status notices distinguish success, warnings, failures and progress by glyph and accessible message', async () => {
    const { showStatusNotice } = await setup()
    for (const [kind, glyph, role] of [['success', '✓', 'status'], ['warning', '!', 'status'], ['error', '×', 'alert'], ['info', 'i', 'status']]) {
        const notice = showStatusNotice('Первая строка\nВторая строка', russian, kind, { duration: 0 })
        assert.equal(notice.duration, 0)
        assert.ok(notice.containerEl.classes.has('rudonium-native-status'))
        assert.ok(notice.messageEl.classes.has('rudonium-notice-message'))
        const [row] = notice.fragment.children
        assert.equal(row.attributes.role, role)
        const [icon, description] = row.children
        assert.ok(icon.classes.has('is-' + kind))
        assert.equal(icon.text, glyph)
        assert.equal(icon.attributes['aria-hidden'], 'true')
        assert.equal(description.text, 'Первая строка\nВторая строка')
        assert.equal(notice.fragment.children.length, 1)
    }
})

test('the result preserves specific audit, duplicate review and field review actions and handles double-click once', async () => {
    const { showStatusNotice } = await setup()
    for (const [key, text] of [['audit', 'Провести аудит'], ['duplicates', 'Посмотреть повторения'], ['fields', 'Проверить поля']]) {
        let calls = 0
        const notice = showStatusNotice('Нужна проверка.', russian, 'warning', { [key]: () => calls++ })
        const [, actions] = notice.fragment.children
        assert.equal(actions.children.length, 1)
        const [button] = actions.children
        assert.equal(button.text, text)
        const event = { stopPropagation() {} }
        button.onclick(event)
        button.onclick(event)
        assert.equal(calls, 1)
        assert.equal(notice.hidden, true)
    }
})


test('actual two-way preview reports successful, skipped, partial and failed writes with their own status', async () => {
    const { openBidirectionalPreview, notices, dialogs } = await setup(true)
    for (const [outcome, hide, icon] of [
        ['complete', false, '✓'], ['complete', true, '✓'], ['skipped', true, '!'],
        ['partial', false, '×'], ['partial', true, '×'], ['failed', false, '×'], ['failed', true, '×'],
    ]) {
        const app = {}, emitted = notices.length
        let finish, calls = 0
        openBidirectionalPreview(app, { scopeLabel: 'Vault', profile: 'Default', scanned: 1, rows: [], canApply: true,
            resultNeedsReview: () => outcome === 'skipped' }, (_choices, onPartial) => {
            calls++
            return new Promise((resolve, reject) => {
                finish = () => {
                    if (outcome === 'failed') { reject(new Error('Anki disconnected')); return }
                    if (outcome === 'partial') onPartial()
                    resolve('Summary')
                }
            })
        })
        const modal = dialogs.at(-1), submit = modal.contentEl.find(el => el.text === 'Apply Sync')
        const cancel = modal.contentEl.find(el => el.text === 'Cancel')
        assert.equal(cancel.attributes['data-rudonium-close-action'], 'true')
        submit.onclick(); submit.onclick()
        assert.equal(calls, 1)
        const exit = modal.contentEl.find(el => el.text === 'Hide')
        assert.equal(exit, cancel)
        assert.equal(submit.hidden, true)
        if (hide) {
            exit.onclick()
            const before = dialogs.length
            openBidirectionalPreview(app, { scopeLabel: 'Vault', profile: 'Default', scanned: 0, rows: [], canApply: false })
            assert.equal(dialogs.length, before, 'a pending write still owns this preview')
            notices.pop()
        }
        finish()
        await new Promise(resolve => setImmediate(resolve))
        const inModal = !hide && (outcome === 'partial' || outcome === 'failed')
        assert.equal(notices.length - emitted, inModal ? 0 : 1)
        const root = inModal ? modal.contentEl : notices.at(-1).fragment
        assert.equal(root.find(el => el.classes.has('rudonium-status-icon')).text, icon)
        if (inModal) {
            assert.equal(modal.contentEl.find(el => el.text === 'Close'), cancel)
            assert.equal(submit.hidden, true)
        }
    }
})

test('final results default to five seconds, pause for reading and honor saved preferences from settings', async () => {
    const timers = new Map(), writes = [], observed = []
    let next = 0, unload, audits = 0
    const clock = {
        setTimeout(run, delay) { timers.set(++next, { run, delay }); return next },
        clearTimeout(id) { timers.delete(id) },
    }
    const { showStatusNotice, mountSyncResultPreferences, saveSyncResultPreference, syncResultSeconds } = await setup(false, clock)
    const host = { settings: {}, saveAllData: async () => { writes.push({...host.settings}) }, register(callback) { unload = callback } }
    const show = () => showStatusNotice('Пропущено 17 записей.', russian, 'warning', { resultFor: host, audit: () => { audits++ } })
    const edit = (key, value) => saveSyncResultPreference(host, key, value, russian)
    mountSyncResultPreferences(host, busy => observed.push([host.settings.SYNC_RESULT_AUTO_CLOSE !== false, busy]))
    let notice = show()
    const close = notice.fragment.find(el => el.text === 'Закрыть')
    const audit = notice.fragment.find(el => el.text === 'Провести аудит')
    assert.deepEqual(notice.fragment.children[1].children, [audit, close])
    assert.equal(notice.fragment.find(el => el.tag === 'input'), undefined)
    assert.equal(notice.fragment.find(el => el.text === 'Результат синхронизации').tag, 'strong')
    assert.equal(close.classes.has('mod-cta'), true)
    assert.equal(notice.containerEl.classes.has('rudonium-native-summary'), true)
    assert.equal(notice.duration, 0)
    assert.equal([...timers.values()][0].delay, 5000)
    notice.containerEl.onpointerenter()
    assert.equal(timers.size, 0)
    notice.containerEl.onfocusin()
    notice.containerEl.onpointerleave()
    assert.equal(timers.size, 0, 'focus still holds the result')
    notice.containerEl.onfocusout({ relatedTarget: notice.messageEl })
    assert.equal(timers.size, 0)
    notice.containerEl.onfocusout({ relatedTarget: null })
    assert.equal([...timers.values()][0].delay, 5000)
    await edit('SYNC_RESULT_AUTO_CLOSE', false)
    assert.deepEqual(observed.at(-1), [false, false])
    assert.equal(timers.size, 0)
    assert.equal(Boolean(notice.hidden), false)
    close.onclick({stopPropagation() {}})
    assert.equal(notice.hidden, true)
    assert.equal(audits, 0)
    await edit('SYNC_RESULT_SECONDS', 10)
    notice = show()
    assert.equal(timers.size, 0, 'explicit manual mode survives later results')
    await edit('SYNC_RESULT_AUTO_CLOSE', true)
    assert.equal([...timers.values()][0].delay, 10000)
    const old = notice
    notice = show()
    assert.equal(old.hidden, true)
    assert.equal(timers.size, 1)
    await edit('SYNC_RESULT_SECONDS', 2)
    const timer = [...timers.values()][0]
    assert.equal(timer.delay, 2000)
    timer.run()
    assert.equal(timers.size, 0)
    assert.equal(notice.hidden, true)
    notice = show()
    const button = notice.fragment.find(el => el.text === 'Провести аудит')
    button.onclick({stopPropagation() {}})
    button.onclick({stopPropagation() {}})
    assert.equal(audits, 1)
    assert.equal(timers.size, 0)
    notice = show(); unload()
    assert.equal(timers.size, 0)
    assert.equal(notice.hidden, true)
    assert.equal(writes.length, 4)
    for (const value of [undefined, '9', 0, -10, 4.5, 301]) assert.equal(syncResultSeconds({SYNC_RESULT_SECONDS: value}), 5)
    assert.equal(syncResultSeconds({SYNC_RESULT_SECONDS: 300}), 300)
})

test('failed save restores manual timing and leaves the result open', async () => {
    const {showStatusNotice, saveSyncResultPreference, notices} = await setup(false, {setTimeout() {throw Error('unexpected timer')}, clearTimeout() {}})
    const host = {settings: {SYNC_RESULT_AUTO_CLOSE: false}, saveAllData: async () => {throw Error('disk full')}}
    const result = showStatusNotice('Готово', russian, 'success', {resultFor: host})
    await saveSyncResultPreference(host, 'SYNC_RESULT_AUTO_CLOSE', true, russian)
    assert.equal(host.settings.SYNC_RESULT_AUTO_CLOSE, false)
    assert.equal(Boolean(result.hidden), false)
    assert.match(notices.at(-1).fragment, /Не удалось сохранить/)
})

test('the settings toggle and numeric field edit preferences and disable seconds in manual mode', async () => {
    const { load } = require('./benchmark/migration-modules.cjs')
    const notices = []
    let toggle, enabled = false
    class Setting {
        constructor(parent) { this.controlEl = parent.createDiv() }
        setName() { return this }
        setDesc() { return this }
        addToggle(install) {
            toggle = {
                setValue(value) { enabled = value; return this },
                setDisabled() { return this },
                onChange(update) { this.update = update; return this },
            }
            install(toggle)
            return this
        }
    }
    const modules = await load(['sync-result-settings', 'status-notice'], {
        Setting, Notice: class {constructor(text) { notices.push(text) }},
        uiFor: () => russian,
    })
    let saves = 0
    const host = {settings: {}, saveAllData: async () => { saves++ }}
    const parent = new Element('div')
    modules['sync-result-settings'].installSyncResultSettings(parent, host)
    const input = parent.find(el => el.tag === 'input')
    assert.deepEqual([input.value, input.attributes.min, input.attributes.max], ['5', '1', '300'])
    for (const invalid of [NaN, 0, 301, 1.5]) {
        input.valueAsNumber = invalid
        input.onchange()
        assert.equal(input.value, '5')
    }
    assert.equal(saves, 0)
    assert.equal(notices.length, 4)
    input.valueAsNumber = 23; input.onchange()
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(host.settings.SYNC_RESULT_SECONDS, 23)
    assert.equal(input.value, '23')
    toggle.update(true)
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(enabled, true)
    assert.equal(host.settings.SYNC_RESULT_AUTO_CLOSE, true)
    await modules['status-notice'].saveSyncResultPreference(host, 'SYNC_RESULT_AUTO_CLOSE', false, russian)
    assert.equal(enabled, false)
    assert.equal(input.disabled, true)
    assert.equal(saves, 3)
})

test('structured summaries open that run, link its files, and share the seven real skip preferences', async () => {
    const { load } = require('./benchmark/migration-modules.cjs')
    const dialogs = [], opened = [], saves = [], timers = new Map()
    let handle = 0, rejectSave = false
    const clock = {
        setTimeout(fn) { timers.set(++handle, fn); return handle },
        clearTimeout(id) { timers.delete(id) },
    }
    class Review {
        constructor(app) { this.app = app; this.titleEl = new Element('h1'); this.contentEl = new Element('div') }
        open() { dialogs.push(this); this.onOpen() }
        close() { dialogs.pop(); this.releaseReview() }
    }
    const ui = await load(['skipped-result-ui'], {
        Notice: class {}, ReviewModal: Review, installModalLayout() {},
        withFastScanReadLock: (_plugin, action) => action(),
        openAuditSource: async (...args) => { opened.push(args) },
        uiDiagnostic: error => error.message,
    })
    const { showStatusNotice } = await setup(false, clock)
    const host = {
        app: {}, settings: { SKIP_SYNC_ISSUES: {marker:true, collision:true} },
        saveAllData: async () => { if (rejectSave) throw Error('disk full'); saves.push(host.settings.SKIP_SYNC_ISSUES) },
        renderSkippedResult(display) { return ui['skipped-result-ui'].renderSkippedResult(host, display) },
    }
    const entries = [
        {kind:'duplicateFirstField', key:'dup', path:'Cards/a.md', line:12, label:'Word'},
        ...Array.from({length:8}, (_, i) => ({kind:'marker', key:'id'+i, path:'Cards/b.md', id:100+i, line:10+i})),
    ]
    const options = {resultFor:host, skippedRun:{records:entries, total:9}, skippedRunComplete:true, audit() {}}
    const changes = 'Изменены 2 записи в Anki.\nВ Obsidian убрано маркеров ID: 3.'
    const notice = showStatusNotice(changes + '\nПропущено 9 записей из-за ошибок.', russian, 'warning', options)
    const byText = (root, value) => root.find(el => el.text === value)
    const region = (root, cls) => root.find(el => el.classes.has(cls))
    const groups = root => region(root, 'rudonium-run-records').children
    const allRecords = root => groups(root).flatMap(group => group.find(el => el.tag === 'ol').children)
    const {fragment} = notice
    assert.ok(byText(fragment, 'Синхронизация завершена с пропусками'))
    assert.ok(byText(fragment, changes))
    assert.ok(byText(fragment, 'Пропущено 9 записей:'))
    assert.equal(byText(fragment, 'Пропущено 9 записей из-за ошибок.'), undefined)
    const [duplicate, marker] = region(fragment, 'rudonium-run-causes').children.map(li => li.children[0])
    assert.equal(duplicate.children[0].text, 'Дубликат первого поля (Код ошибки: 3)')
    assert.equal(marker.children[1].text, '8 записей')
    marker.onclick()
    assert.equal(timers.size, 0)
    const modal = dialogs.at(-1), root = modal.contentEl
    assert.equal(root.find(el => el.tag === 'ol').children.length, 8)
    const sourceLink = byText(root, 'Cards/b.md, строка 10')
    sourceLink.onclick({preventDefault(){}})
    assert.deepEqual([opened[0][1].path, opened[0][1].id, opened[0][2].returnAction.trigger], ['Cards/b.md',100,sourceLink])
    const select = root.find(el => el.tag === 'select')
    duplicate.onclick()
    assert.equal(dialogs.length, 1)
    assert.equal(select.value, 'duplicateFirstField')
    assert.ok(select.focused)
    assert.deepEqual(root.find(el => el.tag === 'ol').children.map(li => li.children[1].text), ['Word'])
    const leaf = {}, revealed = []
    host.app.workspace = { async revealLeaf(value) { revealed.push(value) } }
    modal.dock = { leaf, contentEl: new Element('pane') }
    root.scrollTop = modal.dock.contentEl.scrollTop = 90
    byText(fragment, 'Посмотреть все пропущенные записи').onclick()
    assert.equal(select.value, '')
    assert.deepEqual(groups(root).map(group => region(group, 'rudonium-audit-count').text), ['1 запись', '8 записей'])
    assert.ok(groups(root).every(group => group.tag === 'details' && group.open))
    assert.equal(allRecords(root).length, 9)
    assert.equal(root.scrollTop, 0)
    assert.equal(modal.dock.contentEl.scrollTop, 0)
    assert.deepEqual(revealed, [leaf])
    marker.onclick()
    assert.equal(select.value, 'marker')
    assert.equal(root.find(el => el.tag === 'ol').children.length, 8)
    assert.equal(dialogs.length, 1)
    assert.deepEqual(revealed, [leaf, leaf])
    marker.isConnected = true
    byText(root, 'К результату синхронизации').onclick()
    assert.ok(marker.focused)
    assert.equal(timers.size, 1)
    byText(fragment, 'Посмотреть все пропущенные записи').onclick()
    assert.equal(allRecords(dialogs.at(-1).contentEl).length, 9)
    dialogs.at(-1).close()
    region(fragment, 'rudonium-run-configure').onclick()
    assert.equal(timers.size, 0)
    const menu = region(fragment, 'rudonium-run-preferences')
    assert.ok(byText(menu, 'Включён 1 из 7 типов'))
    const inputs = menu.children.filter(el => el.tag==='label').map(el => el.children[1])
    assert.deepEqual(inputs.map(i => i.checked), [false,true])
    inputs[0].checked = true; inputs[0].onchange()
    await new Promise(resolve => setImmediate(resolve))
    assert.ok(byText(menu, 'Включены 2 из 7 типов'))
    byText(menu, 'Включить все').onclick()
    await new Promise(resolve => setImmediate(resolve))
    assert.ok(byText(menu, 'Включено 7 из 7 типов'))
    byText(menu, 'Выключить все').onclick()
    await new Promise(resolve => setImmediate(resolve))
    assert.ok(byText(menu, 'Включено 0 из 7 типов'))
    assert.equal(host.settings.SKIP_SYNC_ISSUES.collision, true)
    assert.equal(saves.length,3)
    rejectSave = true
    inputs[1].checked = true; inputs[1].onchange()
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(inputs[1].checked, false)
    region(fragment, 'rudonium-run-configure').onclick()
    assert.equal(timers.size,1)
    const unchanged = showStatusNotice('Изменений нет.\nПропущено 9 записей.', russian, 'warning', options)
    assert.ok(byText(unchanged.fragment,'Изменений нет'))
    assert.equal(unchanged.fragment.find(el => el.classes.has('rudonium-status-text')),undefined)
    const clean = showStatusNotice('Изменений нет.',russian,'success',{...options,skippedRun:{total:0,records:[]}})
    assert.equal(byText(clean.fragment,'Провести аудит'),undefined)
    assert.equal(region(clean.fragment,'rudonium-run-causes'),undefined)
    assert.ok(byText(clean.fragment,'Закрыть'))
    const overlap = showStatusNotice('Изменений нет.\nПропущено 9 записей.', russian, 'warning', {
        ...options, skippedRun:{total:9, records:[{...entries[1], kind:'ankiRead', path:undefined}, ...entries]},
    })
    byText(overlap.fragment, 'Посмотреть все пропущенные записи').onclick()
    const combined = region(dialogs.at(-1).contentEl, 'rudonium-run-records')
    assert.equal(allRecords(combined).length,9)
    assert.ok(byText(combined,'Cards/b.md, строка 10'),'prefer the linked source even when an ID-only reason came first')
    const reasons = combined.find(el => el.text?.includes('Код ошибки: 6') && el.text?.includes('Код ошибки: 7'))
    assert.ok(reasons)
    dialogs.at(-1).close()
    const many = Array.from({length:28}, (_, i) => ({kind:'marker', key:'new'+i, path:'New.md', line:100+i}))
    const paged = showStatusNotice('Изменений нет.', russian, 'warning', {
        ...options, skippedRun:{total:29, records:[entries[0], ...many]},
    })
    marker.onclick()
    assert.equal(dialogs.length, 0, 'a previous run cannot reopen after its summary was replaced')
    const buttons = region(paged.fragment, 'rudonium-run-causes').children.map(li => li.children[0])
    buttons[1].onclick()
    const pagedRoot = dialogs.at(-1).contentEl
    byText(pagedRoot, 'Следующая страница').onclick()
    assert.ok(byText(pagedRoot, 'New.md, строка 125'))
    buttons[0].onclick()
    assert.equal(byText(pagedRoot, 'Следующая страница'), undefined)
    buttons[1].onclick()
    assert.equal(pagedRoot.find(el => el.tag === 'ol').attributes.start, '1')
    assert.ok(byText(pagedRoot, 'New.md, строка 100'))
    assert.equal(byText(pagedRoot, 'New.md, строка 125'), undefined)
    paged.hide()
    assert.equal(dialogs.length,0)
    assert.equal(timers.size,0)
})
