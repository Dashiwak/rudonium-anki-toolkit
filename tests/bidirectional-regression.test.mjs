// SPDX-License-Identifier: GPL-3.0-only
import createClassList from './dom-class-list.cjs'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { test } from 'node:test'
import overlay from '../Build/overlay-source.cjs'
import { fileURLToPath } from 'node:url'

for (const layout of ['split', 'dense', 'remnote']) {
    test('bidirectional command, checkpoints and retries · ' + layout, () => {
        const directory = fileURLToPath(new URL('..', import.meta.url))
        const command = ['tests/benchmark/single-sync.mjs', overlay.directory, '20', '1']
        if (layout !== 'split') command.push('--one-file')
        if (layout === 'remnote') command.push('--plain-remnote')
        if (layout === 'dense') command.push('--browse-collision')
        const run = JSON.parse(execFileSync(process.execPath, command, { cwd: directory, encoding: 'utf8' }))
        assert.equal(run.files, layout === 'split' ? 20 : 1)
        if (layout === 'remnote') assert.equal(run.runs[0].regexpFiles, 1)
        if (layout === 'split') {
            const afterCurrent = run.runs.find(row => row.scenario === 'vault.afterCurrent')
            assert.equal(afterCurrent.reads, 1)
            assert.equal(afterCurrent.parses, 1)
        }
    })
}

async function previewHarness() {
    const { load } = await import('./benchmark/migration-modules.cjs').then(module => module.default)
    const notices = [], dialogs = []
    class Element {
        classList = createClassList()
        children = []
        constructor(text) { this.text = text }
        setText(text) { this.text = text }
        createEl(_tag, options = {}) {
            const child = new Element(options.text)
            this.children.push(child)
            return child
        }
        setAttribute(name, value) { this[name] = value }
        createDiv() { return this.createEl('div') }
        empty() { this.children = [] }
        find(text) { return (text instanceof RegExp ? text.test(this.text ?? '') : this.text === text) ? this : this.children.map(child => child.find(text)).find(Boolean) }
    }
    class Modal {
        contentEl = new Element()
        modalEl = new Element()
        titleEl = new Element()
        constructor(app) { this.app = app }
        open() { dialogs.push(this); this.onOpen() }
        close() { this.closes = (this.closes ?? 0) + 1; this.onClose() }
    }
    const api = { Modal, Notice: class { constructor(message) { notices.push(message) } }, installModalLayout() {}, renderFieldComparison() {} }
    const { 'bidirectional-ui': ui } = await load(['bidirectional-ui', 'interface-language'], api)
    const app = {}
    const preview = {scopeLabel:'Vault',profile:'Default',scanned:1,rows:[],canApply:true}
    return { ui, app, preview, notices, dialogs }
}

test('the preview closes once after a completed apply; partial writes and failures retain the report', async () => {
    const { ui, app, preview, notices, dialogs } = await previewHarness()
    for (const result of ['success','partial','throw','closed-during-apply']) {
        let finish, count=0
        const callback = (_choices, onPartial) => new Promise((resolve, reject) => {
            count++
            finish = () => {
                if (result === 'partial') onPartial()
                if (result === 'throw') reject(Error('Failed to sync'))
                else resolve('Summary')
            }
        })
        ui.openBidirectionalPreview(app,preview,callback)
        const modal=dialogs.at(-1), button=modal.contentEl.find('Apply Sync'), prior=notices.length
        button.onclick(); button.onclick()
        assert.equal(count,1)
        assert.equal(modal.closes,undefined)
        if (result === 'closed-during-apply') modal.close()
        finish(); await new Promise(resolve=>setImmediate(resolve))
        if (result === 'partial' || result === 'throw') {
            assert.equal(modal.closes,undefined)
            assert.ok(modal.contentEl.find(result === 'partial' ? 'Summary' : /Failed to sync.*refresh the preview/))
            modal.close()
        } else {
            assert.equal(modal.closes,1)
            assert.deepEqual(notices.slice(prior),['Summary'])
        }
    }
})

test('manual preview keeps explicit Skip distinct from an unresolved conflict and restores direction on reopening', async () => {
    const { ui, app, preview, dialogs } = await previewHarness()
    const key = '17:front'
    const accepted = []
    const open = (decision, recommendedSide, allowedSide) => {
        const change = { key, field: 'Front', obsidian: 'local', anki: 'remote', decision,
            canChooseDirection: !allowedSide, canSkip: true, recommendedSide, allowedSide }
        ui.openBidirectionalPreview(app, { ...preview, canApply: decision !== 'conflict',
            rows: [{ id: 17, path: 'History.md', changes: [change] }] }, async choices => {
            accepted.push(choices.get(key))
            return 'Done'
        })
        const modal = dialogs.at(-1)
        return text => modal.contentEl.find(text)
    }
    for (const [decision, recommended] of [['conflict', 'anki'], ['obsidian'], ['anki'], ['conflict']]) {
        const find = open(decision, recommended)
        assert.equal(find('Skip')['aria-pressed'], 'false')
        assert.equal(find('Apply Sync').disabled, decision === 'conflict' && !recommended)
        find('Obsidian → Anki').onclick()
        find('Obsidian ← Anki').onclick()
        find('Skip').onclick()
        assert.equal(find('Skip')['aria-pressed'], 'true')
        assert.ok(find(/To Anki: 0 · To Obsidian: 0.*Unresolved conflicts: 0 · Skipped: 1/))
        assert.equal(find('Apply Sync').disabled, false)
        find('Apply Sync').onclick()
        await new Promise(resolve => setImmediate(resolve))
        assert.equal(accepted.at(-1), 'skip')
        assert.equal(dialogs.at(-1).closes, 1)
    }
    for (const [decision, allowed, forbidden] of [['anki', 'Obsidian ← Anki', 'Obsidian → Anki'], ['obsidian', 'Obsidian → Anki', 'Obsidian ← Anki']]) {
        const find = open(decision, undefined, decision)
        assert.equal(find(forbidden), undefined)
        assert.equal(find(allowed)['aria-pressed'], 'true')
        find('Skip').onclick()
        find('Apply Sync').onclick()
        await new Promise(resolve => setImmediate(resolve))
        assert.equal(accepted.at(-1), 'skip')
    }
    const find = open('conflict', undefined, 'anki')
    assert.equal(find('Obsidian → Anki'), undefined)
    find('Skip').onclick()
    find('Obsidian ← Anki').onclick()
    assert.equal(find('Skip')['aria-pressed'], 'false')
    find('Apply Sync').onclick()
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(accepted.at(-1), 'anki')
})

class Row {
    constructor(parent) { this.controls=[]; this.controlEl=new Group(); this.settingEl=new Group(); parent.rows.push(this) }
    setName(name) { this.name=name;return this }
    setDesc(hint) { this.hint=hint;return this }
    setHeading() { return this }
    addText(fn) { fn({inputEl: new Group()}); return this }
    addButton(fn) {
        const button = {buttonEl:{},setDisabled(v){this.disabled=v;return this},setButtonText(v){this.text=v;return this},onClick(callback){this.run=callback;return this}}
        this.controls.push(button); fn(button); return this
    }
    addToggle(fn) {
        // Obsidian invokes onChange for programmatic value transitions too.
        const toggle = {
            value: false, toggleEl: new Group(),
            setValue(value) {
                if (value !== this.value) {
                    this.value = value
                    this.pending = this.callback?.(value)
                }
                return this
            },
            onChange(callback) { this.callback = callback; return this },
            setDisabled(value) { this.disabled = value; return this },
            change(value) { if (!this.disabled) { this.setValue(value); return this.pending } },
        }
        this.controls.push(toggle); fn(toggle); return this
    }
}
class Group {
    constructor(tag = 'div', text = '') { this.tag=tag; this.text=text; this.rows=[]; this.attributes={}; this.classList = createClassList(); this.value = '' }
    createEl(tag, options = {}) {
        const child = Object.assign(new Group(tag, options.text), options)
        this.rows.push(child)
        return child
    }
    createDiv() { return this.createEl('div') }
    addClass(cls) { this.classList.add(cls) }
    empty() { this.rows=[] }
    setText(text) { this.textContent=text }
    removeAttribute(key) { delete this.attributes[key] }
    getAttribute(key) { return this.attributes[key] }
    setAttribute(key, value) { this.attributes[key]=value }
}

test('two-way settings place the mode first inside the collapsed group in both languages and roll back a failed toggle', async () => {
    const { load } = await import('./benchmark/migration-modules.cjs').then(module => module.default)
    const notices = []
    const api = { Modal: class {}, Notice:class {constructor(message){notices.push(message)}}, Setting:Row,
        withFastScanReadLock: async (_plugin,task) => task()}
    const { 'bidirectional-field-settings': ui, 'bidirectional-preview-preference': preference } = await load(
        ['bidirectional-field-settings','bidirectional-preview-preference','interface-language','settings-layout'],api)
    for (const [lang,label,preview] of [['en','Bidirectional sync','Preview every sync'],['ru','Двусторонняя синхронизация','Предпросмотр при каждом запуске']]) {
        let scans = 0
        const plugin={settings:{INTERFACE_LANGUAGE:lang},saveAllData:async()=>{},scanVault:async()=>{scans++}}
        const top = new Group()
        ui.installBidirectionalSettings(top,plugin)
        assert.equal(top.rows.length, 1)
        const [disclosure] = top.rows
        assert.equal(disclosure.tag, 'details')
        assert.equal(disclosure.open, false)
        const [summary, options] = disclosure.rows
        assert.equal(summary.text, lang === 'ru' ? 'Настройки синхронизации' : 'Sync settings')
        const [mode] = options.rows
        assert.equal(mode.name, label)
        assert.match(mode.hint, lang === 'ru'
            ? /всего хранилища.*примерно в 10 раз.*односторонний экспорт/u
            : /full vault sync.*about 10 times as long as a one-way export/u)
        const sync = mode.controls.find(control => control.text === (lang === 'ru' ? 'Синхронизировать' : 'Sync now'))
        const modeToggle = mode.controls.find(control => control.change)
        const previewButton = options.rows.flatMap(row => row.controls ?? []).find(control => control.text === (lang === 'ru' ? 'Открыть предпросмотр' : 'Preview now'))
        assert.equal(sync.buttonEl.disabled, true)
        assert.equal(previewButton, undefined)
        assert.equal(modeToggle.value, false)
        const policyName = lang === 'ru' ? 'Применять более позднюю правку' : 'Apply the newer edit'
        const policy = options.rows.find(row => row.name === policyName).controls[0]
        assert.equal(policy.value, true)
        await policy.change(false)
        assert.equal(plugin.settings.BIDIRECTIONAL_CONFLICT_POLICY, 'skip')
        const restored = new Group()
        ui.installBidirectionalSettings(restored, {...plugin,settings:{...plugin.settings}})
        const [, restoredOptions] = restored.rows[0].rows
        assert.equal(restoredOptions.rows.find(row => row.name === policyName).controls[0].value, false)
        await policy.change(true)
        assert.equal(plugin.settings.BIDIRECTIONAL_CONFLICT_POLICY, 'latest')
        await modeToggle.change(true)
        assert.equal(scans, 0)
        assert.equal(sync.buttonEl.disabled, false)
        await sync.run()
        assert.equal(scans, 1)
        const toggle=options.rows.find(row=>row.name===preview).controls[0]
        assert.equal(toggle.value,false)
        const dialog = {rows:[]}
        const unmount = preference.addPreviewPreference(dialog, plugin, 'preview')
        const onDialog = dialog.rows[0].controls[0]
        await onDialog.change(true)
        assert.equal(toggle.value,true)
        await toggle.change(false)
        assert.equal(onDialog.value,false)
        await toggle.change(true)
        assert.equal(plugin.settings.BIDIRECTIONAL_PREVIEW,true)
        plugin.saveAllData=async()=>{throw Error('Could not save / Ошибка сохранения')}
        await toggle.change(false)
        assert.equal(plugin.settings.BIDIRECTIONAL_PREVIEW,true)
        assert.equal(toggle.value,true)
        assert.equal(onDialog.value,true)
        await policy.change(false)
        assert.equal(plugin.settings.BIDIRECTIONAL_CONFLICT_POLICY,'latest')
        assert.equal(policy.value,true)
        await modeToggle.change(false)
        assert.equal(plugin.settings.BIDIRECTIONAL_SYNC,true)
        assert.equal(sync.buttonEl.disabled,false)
        unmount()
    }
    assert.equal(notices.length,6)
})

test('opening sync settings during a scan cannot schedule a save or a busy notice', async () => {
    const { load } = await import('./benchmark/migration-modules.cjs').then(module => module.default)
    const notices = []
    let lockAttempts = 0
    const { 'bidirectional-field-settings': { installBidirectionalSettings } } =
        await load(['bidirectional-field-settings', 'interface-language', 'sync-outcome'], {
            Setting: Row, Notice: class { constructor(message) { notices.push(message) } },
            createSettingsGroup: parent => parent, addPreviewPreference() {},
            withFastScanReadLock() { lockAttempts++; throw Error('A sync is running') },
        })
    const plugin = { settings: { SKIP_SYNC_ERRORS: true }, saveAllData() { assert.fail('unexpected save') } }
    const group = new Group()
    installBidirectionalSettings(group, plugin)
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(lockAttempts, 0)
    assert.deepEqual(notices, [])
    const master = group.rows.find(row => row.name === 'Skip all sync errors').controls[0]
    await master.change(false)
    assert.equal(lockAttempts, 1)
    assert.equal(notices.length, 1)
    assert.equal(master.value, true)
    assert.equal(plugin.settings.SKIP_SYNC_ERRORS, true)
})

test('native master switch and per-type toggles reflect persisted selections and roll back together in both languages', async () => {
    const { load } = await import('./benchmark/migration-modules.cjs').then(module => module.default)
    const notices = []
    const { 'bidirectional-field-settings': { installBidirectionalSettings }, 'sync-outcome': { issueKinds, skipsIssue } } =
        await load(['bidirectional-field-settings', 'interface-language', 'sync-outcome'], {
            Setting: Row, Notice: class { constructor(message) { notices.push(message) } },
            createSettingsGroup: parent => parent, addPreviewPreference() {},
            withFastScanReadLock: (_plugin, task) => task(),
        })
    const kinds = Object.keys(issueKinds)
    for (const language of ['en', 'ru']) {
        const settings = { INTERFACE_LANGUAGE: language, SKIP_SYNC_ERRORS: false, SKIP_SYNC_ISSUES: { format: true } }
        let snapshot = structuredClone(settings), saves = 0, reject = false
        const mount = data => {
            const parent = new Group()
            const plugin = { settings: data, async saveAllData() {
                if (reject) throw Error('Could not save / Ошибка сохранения')
                snapshot = structuredClone(data); saves++
            } }
            installBidirectionalSettings(parent, plugin)
            const label = language === 'ru' ? 'Пропускать все ошибки синхронизации' : 'Skip all sync errors'
            const row = parent.rows.find(item => item.name === label)
            const [master] = row.controls
            assert.equal(master.toggleEl.getAttribute('aria-label'), label)
            const details = parent.rows[parent.rows.indexOf(row) + 1]
            assert.equal(details.tag, 'details')
            const [summary, ...children] = details.rows
            assert.equal(summary.text, language === 'ru' ? 'Выбрать типы ошибок' : 'Choose error types')
            assert.deepEqual(children.map(item => item.name), kinds.map(kind => issueKinds[kind][language === 'ru' ? 1 : 0]))
            return { row, master, children: children.map(child => child.controls[0]) }
        }
        const { row, master, children } = mount(settings)
        const bulk = async () => {
            const saving = master.change(!master.value)
            assert.equal(master.disabled, true)
            assert.ok(children.every(child => child.disabled))
            await saving
            assert.equal(master.disabled, false)
            assert.ok(children.every(child => !child.disabled))
        }
        const expected = kinds.map(kind => skipsIssue(settings, kind))
        const enabled = expected.filter(Boolean).length
        assert.deepEqual(children.map(child => child.value), expected)
        assert.equal(master.toggleEl.getAttribute('aria-checked'), 'mixed')
        assert.equal(row.hint, language === 'ru' ? `Выбрано типов: ${enabled} из ${kinds.length}` : `Selected types: ${enabled} of ${kinds.length}`)
        assert.equal(saves, 0)
        await bulk()
        assert.equal(saves, 1)
        assert.equal(master.toggleEl.getAttribute('aria-checked'), 'true')
        assert.ok(children.every(child => child.value))
        const duplicate = kinds.indexOf('duplicate')
        await children[duplicate].change(false)
        assert.equal(master.toggleEl.getAttribute('aria-checked'), 'mixed')
        assert.equal(skipsIssue(settings, 'duplicate'), false)
        const restored = mount(structuredClone(snapshot))
        assert.equal(restored.master.toggleEl.getAttribute('aria-checked'), 'mixed')
        assert.equal(restored.children[duplicate].value, false)
        const previous = structuredClone(settings), before = notices.length
        reject = true
        await bulk()
        assert.deepEqual(structuredClone(settings), previous)
        assert.equal(master.toggleEl.getAttribute('aria-checked'), 'mixed')
        assert.deepEqual(children.map(child => child.value), kinds.map(kind => kind !== 'duplicate'))
        assert.equal(notices.length, before + 1)
        reject = false
        await bulk()
        await bulk()
        assert.ok(children.every(child => !child.value))
        assert.equal(master.toggleEl.getAttribute('aria-checked'), 'false')
        assert.ok(kinds.every(kind => !skipsIssue(snapshot, kind)))
        await children[duplicate].change(true)
        assert.equal(master.toggleEl.getAttribute('aria-checked'), 'mixed')
        assert.deepEqual(mount(structuredClone(snapshot)).children.map(child => child.value), kinds.map(kind => kind === 'duplicate'))
        for (const [index, child] of children.entries()) if (index !== duplicate) await child.change(true)
        assert.equal(master.toggleEl.getAttribute('aria-checked'), 'true')
    }
})

test('opening the backup and image sections renders their saved toggles without acquiring the running scan lock', async () => {
    const { load } = await import('./benchmark/migration-modules.cjs').then(module => module.default)
    const calls = []
    const modules = await load(['backup-settings-ui', 'image-optimization-ui', 'image-optimizer', 'interface-language'], {
        Setting: Row, Modal: class {},
        readBackupSettings: value => value, readArchiveSettings: value => value,
        saveArchiveSettings: async () => calls.push('save archive'),
        withFastScanReadLock() { calls.push('lock'); throw Error('A sync is running') },
    })
    const plugin = { settings: {
        Defaults: { Deck: 'EnDic26' },
        VAULT_BACKUP: { enabled: true, includeAnki: true, includeDeck: true, intervalDays: 2, directory: '' },
        ARCHIVE_TRANSFER: { useForBackups: true, includeFolders: [], excludeFolders: [], includeAttachments: true },
        IMAGE_OPTIMIZATION: { enabled: true, saveCopy: true, checkChanges: true },
    } }
    const refresh = modules['backup-settings-ui'].installBackupSettings(new Group(), plugin)
    modules['image-optimization-ui'].installImageOptimizationSettings(new Group(), plugin)
    refresh()
    await new Promise(resolve => setImmediate(resolve))
    assert.deepEqual(calls, [])
})
