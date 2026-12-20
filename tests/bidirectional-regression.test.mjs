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
            this.append(child)
            return child
        }
        append(child) {
            if (child.parent) child.parent.children = child.parent.children.filter(el => el !== child)
            this.children.push(child)
            child.parent = this
        }
        remove() {
            if (this.parent) this.parent.children = this.parent.children.filter(child => child !== this)
            this.parent = undefined
        }
        setAttribute(name, value) { this[name] = value }
        createDiv(options) { return this.createEl('div',options) }
        createSpan(options) { return this.createEl('span', options) }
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
    const api = { Modal, Notice: class { constructor(message) { notices.push(message) } }, installModalLayout() {},
        renderFieldComparison(parent, before, after) { parent.createSpan({text: before}); parent.createSpan({text: after}) } }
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

test('changing a title refreshes the generated Context in the summary and the expanded comparison', async () => {
    const { ui, app, preview, dialogs } = await previewHarness()
    const title = {key:'17:front',field:'Question',obsidian:'Local',anki:'Remote',decision:'conflict',canChooseDirection:true}
    const source = value => ({key:'17:source:Context',field:'Context',obsidian:'Card > ' + value,anki:'Card > Old',decision:'obsidian'})
    const example = {key:'17:extra:Example',field:'Example',obsidian:'One',anki:'Two',decision:'anki'}
    const row = {id:17,path:'Card.md',changes:[title,source('Local'),example],impact(choices) {
        const side = choices.get(title.key)
        const generated = side === 'skip' ? [] : [source(side === 'anki' ? 'Remote' : 'Local')]
        return {anki:generated.length > 0, obsidian:true, text:true, pause:false, deletion:false, generated}
    }}
    ui.openBidirectionalPreview(app, {...preview,rows:[row]}, async () => {})
    const root = dialogs.at(-1).contentEl
    const incoming = root.find('Obsidian ← Anki')
    assert.ok(!root.find(/^Card > /), 'no generated write until the conflict is resolved')
    incoming.onclick()
    assert.ok(root.find('Question, Example, Context'))
    assert.ok(root.find('Card > Remote'))
    assert.ok(!root.find('Card > Local'))
    root.find('Skip').onclick()
    assert.ok(root.find('Example'))
    assert.ok(!root.find(/Context|^Card > /))
    root.find('Obsidian → Anki').onclick()
    assert.ok(root.find('Card > Local'))
    assert.ok(!root.find('Card > Remote'))
    assert.equal(root.find('Obsidian ← Anki'), incoming, 'direction controls keep their identity')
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
        assert.ok(find('Skipped: 1'))
        assert.equal(find(/To Anki: 0|To Obsidian: 0|Unresolved conflicts: 0/), undefined)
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
    constructor(parent) { this.controls=[]; this.controlEl=new Group(); this.settingEl=new Group(); this.nameEl=new Group(); parent.rows.push(this) }
    setName(name) { this.name=name;return this }
    setDesc(hint) { this.hint=hint;return this }
    setHeading() { return this }
    addText(fn) { fn({inputEl: new Group()}); return this }
    addButton(fn) {
        const button = {buttonEl:{},setDisabled(v){this.disabled=v;return this},setButtonText(v){this.text=v;return this},onClick(callback){this.run=callback;return this}}
        this.controls.push(button); fn(button); return this
    }
    addDropdown(fn) {
        const list = {
            selectEl: new Group(), options: new Map(),
            addOption(id, label) { this.options.set(id, label); return this },
            setValue(value) { this.value = value; return this },
            setDisabled(value) { this.disabled = value; return this },
            onChange(callback) { this.callback = callback; return this },
            async change(value) {
                if (this.disabled) return
                this.setValue(value); this.callback(value)
                await new Promise(resolve => setImmediate(resolve))
            },
        }
        this.controls.push(list); fn(list); return this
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
            async change(value) {
                if (this.disabled) return
                this.setValue(value)
                await this.pending
                // Obsidian invokes change handlers synchronously. Wait for in-flight saves to render.
                await new Promise(resolve => setImmediate(resolve))
            },
        }
        this.controls.push(toggle); fn(toggle); return this
    }
}
class Group {
    constructor(tag = 'div', text = '') { this.tag=tag; this.text=text; this.rows=[]; this.attributes={}; this.classList = createClassList(); this.value = '' }
    createEl(tag, options = {}) {
        const child = Object.assign(new Group(tag, options.text), options, { parentElement: this })
        this.rows.push(child)
        return child
    }
    createDiv(options) { return this.createEl('div',options) }
    createSpan(options) { return this.createEl('span',options) }
    querySelector(tag) { return this.rows.find(child => child.tag === tag) }
    addClass(cls) { this.classList.add(cls) }
    empty() { this.rows=[] }
    setText(text) { this.textContent=text }
    removeAttribute(key) { delete this.attributes[key] }
    getAttribute(key) { return this.attributes[key] }
    setAttribute(key, value) { this.attributes[key]=value }
}

test('two-way settings place the conflict policy immediately after the mode in both languages and roll back a failed toggle', async () => {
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
        const modeToggle = mode.controls.find(control => control.change)
        const previewButton = options.rows.flatMap(row => row.controls ?? []).find(control => control.text === (lang === 'ru' ? 'Открыть предпросмотр' : 'Preview now'))
        assert.ok(mode.controls.every(control => !control.run))
        assert.equal(previewButton, undefined)
        assert.equal(modeToggle.value, false)
        const policyName = lang === 'ru' ? 'Конфликт правок' : 'Conflicting edits'
        assert.equal(options.rows[1].name, policyName)
        ui.installSkipIssueSettings(top,plugin)
        assert.equal(top.rows[1].rows[0].rows[0].text, lang === 'ru' ? 'Ошибки синхронизации' : 'Sync errors')
        const policyRow = options.rows[1]
        const policy = policyRow.controls[0]
        const offHint = policyRow.hint
        assert.ok(offHint.includes(label) && offHint.includes(summary.text))
        assert.equal(policy.selectEl.getAttribute('aria-description'), offHint)
        assert.equal(policy.disabled, true)
        await policy.change('ask')
        assert.equal(plugin.settings.BIDIRECTIONAL_CONFLICT_POLICY, undefined)
        const enabling = modeToggle.change(true)
        assert.equal(policy.disabled, true, 'disabled until the mode change is saved')
        await enabling
        assert.notEqual(policyRow.hint, offHint)
        assert.equal(policy.selectEl.getAttribute('aria-description'), policyRow.hint)
        assert.equal(policy.disabled, false)
        assert.equal(policy.value, 'latest')
        assert.deepEqual([...policy.options.keys()], ['ask', 'latest', 'skip'])
        await policy.change('ask')
        assert.equal(plugin.settings.BIDIRECTIONAL_CONFLICT_POLICY, 'skip')
        const restored = new Group()
        ui.installBidirectionalSettings(restored, {...plugin,settings:{...plugin.settings}})
        const [, restoredOptions] = restored.rows[0].rows
        assert.equal(restoredOptions.rows.find(row => row.name === policyName).controls[0].value, 'ask')
        const disabling = modeToggle.change(false)
        assert.equal(policy.disabled, true)
        await disabling
        assert.equal(policyRow.hint, offHint)
        await policy.change('latest')
        assert.equal(plugin.settings.BIDIRECTIONAL_CONFLICT_POLICY, 'skip')
        await modeToggle.change(true)
        assert.equal(policy.disabled, false)
        assert.equal(policy.value, 'ask')
        await policy.change('latest')
        assert.equal(plugin.settings.BIDIRECTIONAL_CONFLICT_POLICY, 'latest')
        assert.equal(scans, 0)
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
        await policy.change('ask')
        assert.equal(plugin.settings.BIDIRECTIONAL_CONFLICT_POLICY,'latest')
        assert.equal(policy.value,'latest')
        await modeToggle.change(false)
        assert.equal(plugin.settings.BIDIRECTIONAL_SYNC,true)
        assert.equal(policy.disabled, false)
        unmount()
    }
    assert.equal(notices.length,6)
})

test('opening sync settings during a scan cannot schedule a save or a busy notice', async () => {
    const { load } = await import('./benchmark/migration-modules.cjs').then(module => module.default)
    const notices = []
    let lockAttempts = 0
    const { 'bidirectional-field-settings': { installSkipIssueSettings } } =
        await load(['bidirectional-field-settings', 'interface-language', 'sync-outcome', 'plugin-identity', 'settings-layout'], {
            Setting: Row, Notice: class { constructor(message) { notices.push(message) } },
            addPreviewPreference() {},
            withFastScanReadLock() { lockAttempts++; throw Error('A sync is running') },
        })
    const plugin = { settings: { SKIP_SYNC_ERRORS: true, SKIP_SYNC_ISSUES: { collision: true } }, saveAllData() { assert.fail('unexpected save') } }
    const group = new Group()
    installSkipIssueSettings(group, plugin)
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(lockAttempts, 0)
    assert.deepEqual(notices, [])
    const master = group.rows[0].rows[1].controls[0]
    await master.change(false)
    assert.equal(lockAttempts, 1)
    assert.equal(notices.length, 1)
    assert.equal(master.value, true)
    assert.equal(plugin.settings.SKIP_SYNC_ERRORS, true)
})

test('native master switch and per-type toggles reflect persisted selections and roll back together in both languages', async () => {
    const { load } = await import('./benchmark/migration-modules.cjs').then(module => module.default)
    const notices = []
    const { 'bidirectional-field-settings': { installSkipIssueSettings, installBidirectionalSettings }, 'sync-outcome': { issueKinds, skipsIssue, setIssuePreference } } =
        await load(['bidirectional-field-settings', 'interface-language', 'sync-outcome', 'plugin-identity', 'settings-layout'], {
            Setting: Row, Notice: class { constructor(message) { notices.push(message) } },
            addPreviewPreference() {},
            withFastScanReadLock: (_plugin, task) => task(),
        })
    const kinds = Object.keys(issueKinds).filter(kind => kind !== 'collision')
    for (const language of ['en', 'ru']) {
        const settings = { INTERFACE_LANGUAGE: language, BIDIRECTIONAL_SYNC: true, SKIP_SYNC_ERRORS: false, SKIP_SYNC_ISSUES: { format: true } }
        let snapshot = structuredClone(settings), saves = 0, reject = false
        const mount = data => {
            const parent = new Group()
            const plugin = { settings: data, async saveAllData() {
                if (reject) throw Error('Could not save / Ошибка сохранения')
                snapshot = structuredClone(data); saves++
            } }
            const unmount = installSkipIssueSettings(parent, plugin)
            const label = language === 'ru' ? 'Пропускать ошибки синхронизации' : 'Skip sync errors'
            const [disclosure, row] = parent.rows[0].rows
            const [summary, body] = disclosure.rows
            const [master] = row.controls
            assert.equal(master.toggleEl.getAttribute('aria-label'), label)
            assert.equal(disclosure.open, false)
            disclosure.open = true
            disclosure.ontoggle({})
            assert.equal(master.value, kinds.every(kind => skipsIssue(data, kind)), 'expansion alone must not change policy')
            const elements = [...body.rows]
            const help = elements.pop()
            assert.equal(help.tag, 'a')
            assert.ok(help.attr.href.endsWith('docs/' + language + '/sync-errors.md'))
            const children = elements
            assert.deepEqual(children.map(item => item.name), kinds.map((kind, i) => issueKinds[kind][language === 'ru' ? 1 : 0].replace(/^\d+\. /, '') +
                (language === 'ru' ? ' (Код ошибки: ' : ' (Error code: ') + (i + 1) + ')'))
            const modeSection = new Group()
            installBidirectionalSettings(modeSection, plugin)
            const policy = modeSection.rows[0].rows[1].rows[1].controls[0]
            const details = disclosure
            return { count: summary.rows[0], details, unmount, master, policy, children: children.map(child => child.controls[0]) }
        }
        const { count, details, unmount, master, policy, children } = mount(settings)
        const bulk = async () => {
            const saving = master.change(!master.value)
            assert.equal(master.disabled, true)
            assert.ok(children.every(child => child.disabled))
            await saving
            assert.equal(master.disabled, false)
            assert.ok(children.every(child => !child.disabled))
            assert.equal(details.open, true, 'batch skip must not close or open the disclosure')
        }
        const expected = kinds.map(kind => skipsIssue(settings, kind))
        const enabled = expected.filter(Boolean).length
        assert.deepEqual(children.map(child => child.value), expected)
        assert.equal(master.toggleEl.getAttribute('aria-checked'), 'mixed')
        assert.equal(count.textContent, language === 'ru' ? `Включён ${enabled} из ${kinds.length} типов` : `${enabled} of ${kinds.length} types enabled`)
        assert.equal(saves, 0)
        await bulk()
        assert.equal(saves, 1)
        assert.equal(policy.value, 'latest')
        assert.equal(skipsIssue(settings, 'collision'), false)
        assert.equal(master.toggleEl.getAttribute('aria-checked'), 'true')
        assert.ok(children.every(child => child.value))
        const duplicate = kinds.indexOf('duplicateId')
        await children[duplicate].change(false)
        assert.equal(master.toggleEl.getAttribute('aria-checked'), 'mixed')
        assert.equal(skipsIssue(settings, 'duplicateId'), false)
        const restored = mount(structuredClone(snapshot))
        assert.equal(restored.master.toggleEl.getAttribute('aria-checked'), 'mixed')
        assert.equal(restored.children[duplicate].value, false)
        const previous = structuredClone(settings), before = notices.length
        reject = true
        await bulk()
        assert.deepEqual(structuredClone(settings), previous)
        assert.equal(master.toggleEl.getAttribute('aria-checked'), 'mixed')
        assert.deepEqual(children.map(child => child.value), kinds.map(kind => kind !== 'duplicateId'))
        assert.equal(notices.length, before + 1)
        reject = false
        await bulk()
        await bulk()
        assert.ok(children.every(child => !child.value))
        assert.equal(master.toggleEl.getAttribute('aria-checked'), 'false')
        assert.ok(kinds.every(kind => !skipsIssue(snapshot, kind)))
        await children[duplicate].change(true)
        assert.equal(master.toggleEl.getAttribute('aria-checked'), 'mixed')
        assert.deepEqual(mount(structuredClone(snapshot)).children.map(child => child.value), kinds.map(kind => kind === 'duplicateId'))
        for (const [index, child] of children.entries()) if (index !== duplicate) await child.change(true)
        assert.equal(master.toggleEl.getAttribute('aria-checked'), 'true')
        await policy.change('skip')
        assert.equal(skipsIssue(settings, 'collision'), true)
        assert.equal(master.toggleEl.getAttribute('aria-checked'), 'true')
        assert.equal(mount(structuredClone(snapshot)).policy.value, 'skip')
        await bulk()
        assert.equal(master.toggleEl.getAttribute('aria-checked'), 'false')
        assert.equal(policy.value, 'skip')
        assert.equal(skipsIssue(settings, 'collision'), true)
        await policy.change('ask')
        assert.equal(skipsIssue(settings, 'collision'), false)
        assert.equal(settings.BIDIRECTIONAL_CONFLICT_POLICY, 'skip')

        // A result notice can modify this same saved policy while the settings UI is mounted.
        const panelSaves = saves
        await setIssuePreference(settings, 'marker', true, async () => {})
        assert.equal(children.at(-1).value, true)
        assert.equal(master.toggleEl.getAttribute('aria-checked'), 'mixed')
        assert.equal(saves, panelSaves, 'reflecting an external change must not start another save')
        await assert.rejects(() => setIssuePreference(settings, 'recordErrors', false, async () => { throw Error('disk full') }))
        assert.equal(children.at(-1).value, true)
        unmount()
        await setIssuePreference(settings, 'marker', false, async () => {})
        assert.equal(children.at(-1).value, true, 'a closed settings panel is unsubscribed')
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

test('Create Backup Now offers a concise lock prompt, respects cancellation and reports when Anki can be reopened', async () => {
    const { load } = await import('./benchmark/migration-modules.cjs').then(module => module.default)
    const prompts = [], results = []
    let accept = false
    const modules = await load(['backup-settings-ui', 'interface-language'], {
        Setting: Row, Modal: class {},
        readBackupSettings: value => value, readArchiveSettings: value => value,
        storageStatus: (_el, message) => results.push(message),
        confirmDialog: async (_app, _t, options) => { prompts.push(options); return accept },
        createBackupNow: async (_plugin, release, signal) => {
            assert.equal(signal.aborted, false)
            await release('Коллекция')
            return '/backups/verified'
        },
    })
    const plugin = { app: {}, register() {}, settings: { INTERFACE_LANGUAGE: 'ru', Defaults: { Deck: 'Default' },
        VAULT_BACKUP: { enabled: false, includeAnki: true, includeDeck: false, intervalDays: 2, directory: '' },
        ARCHIVE_TRANSFER: { useForBackups: false } } }
    const panel = new Group()
    modules['backup-settings-ui'].installBackupSettings(panel, plugin)
    const create = panel.rows[0].rows.flatMap(row => row.controls ?? []).find(button => button.text === 'Создать резервную копию')
    await create.run()
    assert.equal(prompts[0].title, 'Коллекция Anki заблокирована')
    assert.equal(prompts[0].message, 'Чтобы продолжить копирование профиля «Коллекция», закройте Anki.')
    assert.equal(results.at(-1), 'Копирование отменено.')
    accept = true
    await create.run()
    assert.equal(results.at(-1), 'Резервная копия создана. /backups/verified\nТеперь можно открыть Anki.')
})
