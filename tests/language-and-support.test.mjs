// SPDX-License-Identifier: GPL-3.0-only
import assert from 'node:assert/strict'
import overlay from '../Build/overlay-source.cjs'
import installer from '../Build/install.cjs'
import { readFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import { test } from 'node:test'

const asModule = code => 'data:text/javascript;base64,' + Buffer.from(code).toString('base64')
const readModule = name => stripTypeScriptTypes(
    readFileSync(overlay.file(name + '.ts'), 'utf8'), { mode: 'transform' })
const languageModule = asModule(readModule('interface-language'))
const identityModule = asModule(readModule('plugin-identity'))
const hostModule = asModule(`
    export class Notice {}
    export function setIcon(element, icon) { element.icon = icon }
    export class Setting {
        constructor(host) { host.setting = this }
        setName(label) { this.label = label; return this }
        setDesc() { return this }
        setHeading() { this.heading = true; return this }
        addDropdown(configure) {
            const row = this
            configure({
                selectEl: { setAttribute() {}, classList: { add() {} } },
                addOption() { return this },
                setValue(value) { row.value = value; return this },
                setDisabled() { return this },
                onChange(handler) { row.change = handler; return this },
            })
            return this
        }
    }
`)
const { uiFor } = await import(languageModule)
const { supportUrl } = await import(identityModule)
const source = readModule('interface-settings-ui')
    .replace("'obsidian'", JSON.stringify(hostModule))
    .replace("'./interface-language'", JSON.stringify(languageModule))
    .replace("'./plugin-identity'", JSON.stringify(identityModule))
    .replace("'./settings-layout'", JSON.stringify(asModule(readModule('settings-layout'))))
const { installSettingsHelp, installInterfaceLanguage, installProjectInfo, registerSupportCommand, legacySettingLabel, legacySettingDescription } = await import(asModule(source))
const release = JSON.parse(readFileSync(new URL('../manifest.json', import.meta.url), 'utf8'))

test('Fresh and legacy settings without a language show English. Explicit Russian is preserved.', () => {
    for (const settings of [undefined, {}, { INTERFACE_LANGUAGE: 'unsupported' }]) {
        assert.equal(uiFor(settings)('English', 'Русский'), 'English')
    }
    assert.equal(uiFor({ INTERFACE_LANGUAGE: 'ru' })('English', 'Русский'), 'Русский')
})

test('Help and the language selector are available in English and Russian', async () => {
    const generated = installer.patchInterfaceSettings("containerEl.createEl('h2', {text: 'Obsidian_to_Anki settings'})\nthis.setup_workflows()")
    assert.match(generated, /installSettingsHelp\(containerEl,/)
    assert.doesNotMatch(generated, /Obsidian_to_Anki settings/)
    const actual = readFileSync(new URL('../src/settings.ts', import.meta.url), 'utf8')
    assert.doesNotMatch(actual, /For more information check the wiki|Rudonium Anki Toolkit settings/)
    assert.match(generated, /installInterfaceLanguage\(info,[^\n]*\n\s*installProjectInfo\(info, \(this as any\)\.plugin, RUDONIUM_BUILD_VERSION\)/)
    for (const [initial, next, label, linkText] of [
        [undefined, 'ru', 'Interface Language', 'Rudonium help on GitFlic'],
        ['ru', 'en', 'Язык интерфейса', 'Помощь по Rudonium на GitFlic'],
    ]) {
        let saved, redrawn, link
        const root = { createEl(tag, options) { if (tag === 'a') link = { tag, ...options }; return {} },
            createDiv() { return this },
            querySelectorAll() { return [] }, querySelector() { return null } }
        const plugin = { settings: { INTERFACE_LANGUAGE: initial }, async saveAllData() { saved = this.settings.INTERFACE_LANGUAGE } }
        installSettingsHelp(root, plugin)
        assert.deepEqual(link, { tag: 'a', cls: 'rudonium-settings-help', text: linkText, attr: { href: supportUrl } })
        installInterfaceLanguage(root, plugin, () => { redrawn = true })
        assert.equal(root.setting.label, label)
        assert.equal(root.setting.value, initial ?? 'en')
        await root.setting.change(next)
        assert.equal(saved, next)
        assert.ok(redrawn)
    }
})

test('About and public guides use GitFlic Issues, and the existing GitFlic help command is preserved', t => {
    const elements = []
    const root = {
        createEl(tag, options = {}) { elements.push({ tag, ...options }); return this },
        createDiv() { return this },
        createSpan(options) { return this.createEl('span', options) },
    }
    const expected = 'https://gitflic.ru/project/dashiwak/rudonium-anki-toolkit/issue'
    assert.equal(supportUrl, expected)
    const previous = Object.getOwnPropertyDescriptor(globalThis, 'window')
    let destination
    Object.defineProperty(globalThis, 'window', { configurable: true, value: { open(url) { destination = url } } })
    t.after(() => previous ? Object.defineProperty(globalThis, 'window', previous) : delete globalThis.window)
    for (const [language, about, commandName, issueLabel] of [
        ['en', 'About the plugin', 'Get help on GitFlic', 'Questions and bug reports on GitFlic'],
        ['ru', 'О плагине', 'Обратиться за помощью на GitFlic', 'Вопросы и сообщения об ошибках на GitFlic'],
    ]) {
        elements.length = 0
        destination = undefined
        let command
        const plugin = { settings: { INTERFACE_LANGUAGE: language }, manifest: { version: '1.6.6' }, addCommand(value) { command = value } }
        installProjectInfo(root, plugin, release.version)
        assert.ok(elements.some(el => el.tag === 'h3' && el.text === about))
        assert.ok(elements.some(el => el.text === 'Rudonium Anki Toolkit ' + release.version))
        assert.ok(elements.some(el => el.text?.includes('manifest.json') && el.text.includes('1.6.6')))
        assert.ok(elements.some(el => el.text?.includes('Obsidian to Anki') &&
            el.attr.href === 'https://github.com/ObsidianToAnki/Obsidian_to_Anki'))
        assert.ok(elements.some(el => el.text?.includes('dashiwak')))
        assert.ok(elements.some(el => el.tag === 'a' && el.attr?.href === supportUrl && el.text === issueLabel))
        assert.ok(elements.every(el => !el.attr?.href?.startsWith('mailto:') && !el.text?.includes('@')))
        assert.equal(elements.filter(el => el.attr?.href === expected).length, 1)
        installSettingsHelp(root, plugin)
        assert.equal(elements.filter(el => el.attr?.href === expected).length, 2)
        assert.ok(elements.some(el => el.text === 'GNU GPLv3'))
        registerSupportCommand(plugin)
        assert.equal(command.id, 'open-gitverse-support')
        assert.equal(command.name, commandName)
        command.callback()
        assert.equal(destination, expected)
    }
    for (const file of ['README.md', 'README.ru.md', 'CONTRIBUTING.md', 'docs/en/quick-start.md', 'docs/ru/quick-start.md']) {
        assert.ok(readFileSync(new URL('../' + file, import.meta.url), 'utf8').includes(supportUrl), file)
    }
    assert.equal(JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).bugs.url, supportUrl)
})

test('SettingsTab shares five tabs, sync actions and audit between native settings and the ribbon in both languages', async () => {
    const { load } = await import('./benchmark/migration-modules.cjs').then(module => module.default)
    const raw = readFileSync(new URL('../src/settings.ts', import.meta.url), 'utf8')
    const noop = () => {}, dialogs = [], calls = []
    const { Setting, setIcon } = await import(hostModule)
    class Row extends Setting {
        constructor(parent) {
            super(parent)
            this.settingEl = new Element('div')
            this.controlEl = new Element('div')
            this.descEl = new Element('div')
            this.children = [this.controlEl, this.descEl]
        }
        addButton(cb) {
            const row = this
            cb({
                setButtonText(label) { row.buttonLabel = label; return this },
                onClick(handler) { row.click = handler; return this },
            })
            return this
        }
        addText(cb) { cb({}); return this }
        addToggle() { return this }
    }
    class Element {
        children = []
        classList = { add: noop, remove: noop, contains: () => false }
        constructor(tag, options) {
            this.tag = tag
            Object.assign(this, options)
            this.attrs = new Map(Object.entries(options?.attr ?? {}))
        }
        empty() { this.children.length = 0 }
        contains(node) {
            const visit = el => el === node || (el.children ?? []).some(visit)
            return visit(this)
        }
        focus() {}
        scrollIntoView() {}
        setText(value) { this.textContent = value }
        createDiv(options) { return this.createEl('div', options) }
        createSpan(options) { return this.createEl('span', options) }
        createEl(tag, options) {
            const node = new Element(tag, options)
            this.children.push(node)
            node.parentElement = this
            return node
        }
        set setting(row) { this.children.push(row) }
        setAttribute(key, value) { this.attrs.set(key, value) }
        getAttribute(key) { return this.attrs.get(key) }
        removeAttribute(key) { this.attrs.delete(key) }
        querySelectorAll(selector) {
            const walk = nodes => nodes.flatMap(node => [node, ...walk(node.children ?? [])])
            const all = walk(this.children)
            if (selector === 'details') return all.filter(node => node.tag === 'details')
            if (selector === 'details[data-rudonium-settings-group]') return all.filter(node => node.getAttribute?.('data-rudonium-settings-group'))
            const field = selector.match(/^\[data-rudonium-value="(\w+)"\]$/)
            if (field) return all.filter(node => node.getAttribute?.('data-rudonium-value') === field[1])
            return []
        }
        querySelector() { return null }
    }
    const { 'card-lifecycle-settings': { isLifecycleSyntax } } = await load(['card-lifecycle-settings'], {})
    const { settings: { SettingsTab }, 'settings-layout': layout } = await load(['settings', 'settings-layout', 'interface-settings-ui', 'first-connection', 'card-format-presets'], {
        PluginSettingTab: class {
            update() {
                this.containerEl.empty()
                for (const definition of this.getSettingDefinitions()) definition.render({ settingEl: this.containerEl.createDiv() })
            }
            hide() {}
        }, Setting: Row, Modal: class {
            modalEl = new Element('modal')
            contentEl = new Element('content')
            open() { dialogs.push(this.constructor.name); if (this.constructor.name === 'Modal') this.onOpen() }
            close() { this.onClose() }
        },
        uiFor, interfaceLanguage: settings => settings.INTERFACE_LANGUAGE ?? 'en', supportUrl, setIcon, isLifecycleSyntax, bindSyntaxEdit: noop,
        needsFormatSetup: () => true, dismissProfileDialogs: noop, installBidirectionalSettings: noop, installSkipIssueSettings: noop, installSyncHistorySetting: noop, installNoteTypeRules: noop,
        installIgnoredFilesSetting: noop, installDefaultDeckSetting: noop, installNoteTypeRefresh: noop,
        installFolderTagSettings: noop, installCardLifecycleSettings: noop, installAnkiProfileSettings: noop,
        installSyncProfileSettings: noop, installDeckRoutingSettings: noop, installIdMarkerSettings: (body, _, actions) => actions.defaults(body),
        previewVaultExport: async () => calls.push('preview'), startSyncAudit: () => calls.push('audit'),
        installSyncResultSettings: noop, installZipImportSettings: noop, installImageOptimizationSettings: noop, installAudioSettings: noop,
        installEditorSettings: noop, installCommandSettings: noop, installModalLayout: noop,
        invokeRudoniumAction: (_, id) => calls.push(id), readSyncProfiles: () => ({ activeId: '', profiles: [] }),
    }, { settings: raw.replace('declare const RUDONIUM_BUILD_VERSION: string', 'const RUDONIUM_BUILD_VERSION = ' + JSON.stringify(release.version)) })
    const root = new Element('root')
    const storage = new Map()
    const app = {
        loadLocalStorage(key) { return structuredClone(storage.get(key)) },
        saveLocalStorage(key, value) { storage.set(key, structuredClone(value)) },
    }
    const plugin = { app, settings: { Defaults: { Deck: 'Deutsch', 'Add Date to Anki IDs': true }, Syntax: { 'Frozen Fields Line': 'SHARED', 'End Note': 'END', 'Delete Note Line': 'DEL',
        'Suspend Line': 'PAUSE', 'Suspend Line Aliases': '[]' } }, fields_dict: {}, manifest: release, register: noop, saveAllData: async () => {}, scanVault: async () => { calls.push('sync') } }
    const tab = new SettingsTab(app, plugin)
    tab.containerEl = root
    tab.update()
    const section = key => root.querySelectorAll('details').find(node => node.getAttribute('data-rudonium-settings-group') === key)
    const byTab = (name, container = root) => container.children.filter(el => el.getAttribute('data-rudonium-tab') === name)
    const selected = () => root.getAttribute('data-rudonium-selected-tab')
    assert.equal(selected(), 'home')
    for (const [language, about, first, end, next, names] of [
        ['Interface Language', 'About the plugin', 'Quick Start', 'End Note', 'ru', ['General', 'Cards', 'Sync', 'Tools', 'Interface']],
        ['Язык интерфейса', 'О плагине', 'Быстрый старт', 'Конец блока карточки', 'en', ['Основные', 'Карточки', 'Синхронизация', 'Инструменты', 'Интерфейс']],
    ]) {
        const [header, nav] = root.children[0].children
        const [, brand, controls, help] = header.children
        assert.equal(help.attr.href, supportUrl)
        assert.equal(brand.text, 'Rudonium Anki Toolkit')
        assert.deepEqual(nav.children.map(button => button.text), names)
        nav.children[0].onkeydown({ key: 'ArrowRight', preventDefault: noop })
        assert.equal(selected(), 'cards')
        assert.equal(nav.children[1].getAttribute('aria-selected'), 'true')
        assert.equal(byTab('home').length, 1, 'General contains only connection and profile settings')
        const headings = [...byTab('tools'), ...byTab('interface')].flatMap(el => el.children
            .filter(row => row.heading).map(row => row.label))
        assert.deepEqual(headings, next === 'ru'
            ? ['Archives and transfer', 'Checks and recovery', 'Maintenance', 'Notifications', 'Editor']
            : ['Архивы и перенос', 'Проверка и восстановление', 'Обслуживание', 'Уведомления', 'Редактор'])
        const [connection] = byTab('home')
        const quickStart = connection.children[0].children[1]
        assert.equal(quickStart.text, first)
        if (!dialogs.length) {
            quickStart.onclick()
            assert.deepEqual(dialogs, ['FirstConnectionModal'])
        }
        const [mode, scope, audio, audit, errors, reports] = byTab('sync')
        assert.deepEqual([mode, scope, audio, audit, errors, reports].map(el => el.getAttribute('data-rudonium-search-title')), next === 'ru'
            ? ['Bidirectional sync', 'Sync scope', 'Audio attachments', 'Sync audit', 'Error handling', 'Logs and reports']
            : ['Двусторонняя синхронизация', 'Область синхронизации', 'Аудиовложения', 'Аудит синхронизации', 'Обработка ошибок', 'Журналы и отчёты'])
        const primary = scope.children.at(-1).children
        assert.deepEqual(primary.map(control => control.cls), [undefined, 'mod-cta'])
        assert.deepEqual(primary.map(control => control.text), next === 'ru'
            ? ['Preview', 'Synchronize'] : ['Предпросмотр', 'Синхронизировать'])
        for (const control of primary) control.onclick()
        assert.equal(audit.children.length, 1, 'direct current deck audit without a second picker')
        assert.match(audit.children[0].descEl.textContent, /Deutsch/)
        audit.children[0].click()
        byTab('tools')[0].children.at(-1).onclick()
        assert.deepEqual(calls.splice(0), ['preview', 'sync', 'audit', 'migrate-page-cards'])
        const sectionNames = Array.from(tab.getSettingDefinitions(), definition => definition.name)
        assert.deepEqual(sectionNames.slice(1, 4), next === 'ru'
            ? ['Anki Connection', 'Note type rules', 'Fields, links and tags']
            : ['Подключение к Anki', 'Правила типов записей', 'Поля, ссылки и теги'])
        assert.ok(section('syntax').children[1].children.some(row => row.label === end))
        const defaults = section('defaults')
        assert.ok(!defaults.open)
        assert.ok(byTab('cards')[3].children.some(row => ['Дата рядом с ID Anki', 'Add Date to Anki IDs'].includes(row.label)))
        assert.equal(plugin.settings.Defaults['Add Date to Anki IDs'], true)
        const nested = defaults.children[1].createEl('details')
        const query = defaults.children[1].createEl('input', { value: 'Base', attr: { type: 'search' } })
        const [expand, collapse] = controls.children
        assert.deepEqual(controls.children.map(button => [button.tag, button.attr.type, button.icon]), [
            ['button', 'button', 'chevrons-up-down'], ['button', 'button', 'chevrons-down-up']])
        assert.deepEqual(controls.children.map(button => button.attr['aria-label']), next === 'ru'
            ? ['Expand all sections', 'Collapse all sections'] : ['Развернуть все разделы', 'Свернуть все разделы'])
        expand.onclick()
        assert.ok(root.querySelectorAll('details').every(group => group.open) && nested.open)
        collapse.onclick()
        assert.ok(root.querySelectorAll('details').every(group => !group.open) && !nested.open)
        assert.equal(query.value, 'Base')
        const selector = byTab('interface')[0].children[0]
        const info = section('plugin-info').children[1].children[0]
        assert.equal(selector.label, language)
        assert.equal(info.children[0].cls, 'rudonium-brand-mark')
        assert.equal(info.children[1].cls, 'rudonium-about-copy')
        assert.equal(info.children[1].children[0].tag, 'h3')
        assert.equal(info.children[1].children[0].text, about)
        nav.children[4].onclick()
        await selector.change(next)
        assert.equal(selected(), 'interface', 'language change preserves the current tab')
    }
    section('sync-scope').open = true
    section('syntax').open = true
    section('syntax').ontoggle({})
    // Close before the native toggle event for "sync-scope" is dispatched.
    tab.hide()
    root.empty()
    const restarted = { ...plugin, settings: { ...plugin.settings, INTERFACE_LANGUAGE: 'ru' } }
    const reopened = new SettingsTab(app, restarted)
    reopened.containerEl = root
    reopened.update()
    assert.ok(section('sync-scope').open && section('syntax').open)
    assert.equal(section('defaults').open, false)
    const example = section('defaults').createEl('details')
    layout.rememberGroup(example, restarted, 'id-markers-example')
    layout.setAllSettingsGroupsOpen(root, restarted, true)
    example.open = false
    example.ontoggle({})
    section('syntax').open = false
    reopened.hide()
    root.empty()
    const again = { ...restarted }
    const last = new SettingsTab(app, again)
    last.containerEl = root
    last.update()
    const newExample = section('defaults').createEl('details')
    layout.rememberGroup(newExample, again, 'id-markers-example')
    assert.equal(newExample.open, false)
    assert.equal(section('syntax').open, false)
    assert.equal(section('defaults').open, true)
    layout.setAllSettingsGroupsOpen(root, again, false)
    last.hide()
    const fresh = new SettingsTab(app, { ...again })
    fresh.containerEl = new Element('root')
    fresh.update()
    assert.ok(fresh.containerEl.querySelectorAll('details').every(group => !group.open))
    assert.equal(storage.size, 1)
    fresh.containerEl.empty()
    const definitions = fresh.getSettingDefinitions()
    assert.equal(definitions[1].name, 'Подключение к Anki')
    assert.ok(definitions.find(row => row.name === 'Подключение к Anki').aliases.includes('AnkiConnect'))
    assert.ok(definitions.find(row => row.name === 'Двусторонняя синхронизация').aliases.includes('Режим и запуск'))
    assert.ok(definitions.find(row => row.name === 'Область синхронизации').aliases.includes('Синхронизировать'))
    assert.ok(definitions.find(row => row.name === 'Двусторонняя синхронизация').aliases.includes('Конфликт правок'))
    assert.ok(definitions.find(row => row.name === 'Обработка ошибок').aliases.includes('Непривязанный или повреждённый маркер ID (Код ошибки: 7)'))
    assert.ok(definitions.find(row => row.name === 'Маркеры ID Anki').aliases.includes('Дата рядом с ID Anki'))
    assert.ok(definitions.find(row => row.name === 'Область синхронизации').aliases.includes('Шаблоны исключения файлов'))
    assert.equal(fresh.containerEl.children.length, 0, 'search indexing must not render controls')
    assert.equal(Object.hasOwn(SettingsTab.prototype, 'display'), false)
    const offTab = new Element('div')
    definitions[3].render({ settingEl: offTab })
    assert.equal(offTab.getAttribute('data-rudonium-tab'), 'cards')
    fresh.openInModal()
    assert.equal(byTab('sync', fresh.dialog.contentEl).length, 6)
    assert.equal(byTab('interface', fresh.dialog.contentEl)[0].children[0].label, 'Язык интерфейса')
    fresh.dialog.close()
    assert.equal(fresh.dialog, undefined)
})

test('autoscan control shows minutes and manual mode in both languages', () => {
    const key = 'Scheduling Interval'
    assert.equal(legacySettingLabel(key, uiFor()), 'Auto-scan interval (minutes)')
    assert.equal(legacySettingLabel(key, uiFor({ INTERFACE_LANGUAGE: 'ru' })), 'Интервал автосканирования (минуты)')
    assert.match(legacySettingDescription(key, '', uiFor()), /0 to scan manually/)
    assert.match(legacySettingDescription(key, '', uiFor({ INTERFACE_LANGUAGE: 'ru' })), /0 для ручного запуска/)
})

test('saved automatic scans restart on load, use one interval, stop at zero and cannot restart after unload', async t => {
    const { load } = await import('./benchmark/migration-modules.cjs').then(m => m.default)
    const timers = new Map()
    const clock = {
        next: 0,
        setInterval(fn, delay) { timers.set(++this.next, { fn, delay }); return this.next },
        clearInterval(id) { timers.delete(id) },
    }
    let cleanup, sliderChanged, sliderValue, scans = 0
    class Row {
        setName() { return this }
        setDesc() { return this }
        setHeading() { return this }
        addToggle() { return this }
        addText() { return this }
        addDropdown(install) {
            install({ addOption() { return this }, setValue(value) { sliderValue = Number(value); return this },
                onChange(fn) { sliderChanged = fn; return this } })
            return this
        }
    }
    const raw = readFileSync(new URL('../src/settings.ts', import.meta.url), 'utf8')
    const { 'scan-state': { savePluginDataInOrder } } = await load(['scan-state'], {})
    const { settings: { SettingsTab } } = await load(['settings'], { PluginSettingTab: class {}, Setting: Row,
        uiFor: () => en => en, legacySettingLabel: key => key, legacySettingDescription: () => '',
        savePluginDataInOrder, Notice: class {}, uiDiagnostic: String,
        installDefaultDeckSetting() {}, createSettingsGroup: container => container.createDiv(), clock,
    }, { settings: "import { clock } from 'test-clock'\nconst window = clock\n" + raw })
    const plugin = { settings: { Defaults: { 'Scheduling Interval': 5 } }, register(fn) { cleanup = fn },
        async saveData() {}, async scanVault() { scans++ } }
    const tab = new SettingsTab({}, plugin)
    t.after(() => cleanup())
    tab.containerEl = { createDiv() { return {} } }
    assert.equal(timers.size, 1)
    const timer = [...timers.values()][0]
    assert.equal(timer.delay, 300000)
    timer.fn()
    assert.equal(scans, 1)
    tab.setup_defaults()
    const settle = () => new Promise(resolve => setImmediate(resolve))
    sliderChanged(10)
    await settle()
    assert.equal(timers.size, 1)
    assert.equal([...timers.values()][0].delay, 600000)
    const writes = []
    plugin.saveData = async data => {
        const value = data.settings.Defaults['Scheduling Interval']
        writes.push(value)
        if (value === 25) throw Error('Disk full')
    }
    sliderChanged(20)
    sliderChanged(25)
    await settle()
    assert.deepEqual(writes, [20, 25])
    assert.equal(sliderValue, 20)
    assert.equal(plugin.settings.Defaults['Scheduling Interval'], 20)
    assert.equal([...timers.values()][0].delay, 1200000)
    sliderChanged(0)
    await settle()
    assert.equal(timers.size, 0)
    let saved
    plugin.saveData = () => new Promise(resolve => { saved = resolve })
    sliderChanged(15)
    await new Promise(resolve => setImmediate(resolve))
    cleanup()
    saved()
    await settle()
    assert.equal(timers.size, 0)
})

test('imported ignore patterns remain editable after clearing and recover from a failed save', async () => {
    const { load } = await import('./benchmark/migration-modules.cjs').then(module => module.default)
    const events = {}, notices = []
    let area
    class Row {
        setName() { return this }
        setDesc() { return this }
        addTextArea(render) {
            area = {
                setValue(value) { this.value = value; return this },
                getValue() { return this.value },
                setDisabled(value) { this.disabled = value; return this },
                inputEl: { addEventListener(key, handler) { events[key] = handler } },
            }
            render(area)
        }
    }
    const { 'settings-search': { installIgnoredFilesSetting } } = await load(['settings-search'], {
        uiFor, Setting: Row, Notice: class { constructor(value) { notices.push(value) } }, uiDiagnostic: String,
        createSettingsGroup() { return {} }, withFastScanReadLock: (_plugin, task) => task(),
    })
    let writes = 0, fail = false
    const plugin = { settings: {}, async saveAllData() { writes++; if (fail) throw Error('Storage failure') } }
    const blur = async value => { area.value = value; events.blur(); await new Promise(resolve => setImmediate(resolve)) }
    installIgnoredFilesSetting({}, plugin)
    assert.equal(area, undefined)
    plugin.settings.LEGACY_IGNORED_FILE_GLOBS = ['Templates/**']
    installIgnoredFilesSetting({}, plugin)
    assert.equal(area.value, 'Templates/**')
    await blur('**/*.tmp\n\nDrafts/**')
    assert.equal(writes, 1)
    assert.deepEqual([...plugin.settings.LEGACY_IGNORED_FILE_GLOBS], ['**/*.tmp', 'Drafts/**'])
    fail = true
    await blur('')
    assert.equal(area.value, '**/*.tmp\nDrafts/**')
    assert.equal(notices.length, 1)
    fail = false
    await blur('')
    assert.deepEqual([...plugin.settings.LEGACY_IGNORED_FILE_GLOBS], [])
    area = undefined
    installIgnoredFilesSetting({}, plugin)
    assert.equal(area.value, '')
})

test('Quick Start resumes once per visit to its own settings tab until explicitly saved or dismissed', async () => {
    const { load } = await import('./benchmark/migration-modules.cjs').then(module => module.default)
    let opens = 0
    const noop = () => {}
    const { settings: {SettingsTab} } = await load(['settings','note-type-rules','card-format-presets'], {
        PluginSettingTab:class { hide() {} }, uiFor, createSettingsGroup:body=>body, installFirstRunSetting:noop,
        installPageMigrationSetting:noop, saveSettingsLayout:noop, clearSettingsFilter:noop, openSetup(){ opens++ },
    })
    let nextFrame
    const document = { defaultView:{requestAnimationFrame(callback){ nextFrame=callback }} }
    const owner = {ownerDocument:document, isConnected:true, getClientRects:()=>[{}],
        classList:{remove:noop}, contains:body=>body===owner }
    const plugin = {settings:{Defaults:{}, QUICK_START_STATUS:'pending'}, fields_dict:{}, register() {}}
    const tab = new SettingsTab({},plugin)
    tab.containerEl=owner
    tab.setup_connection({ownerDocument:document}); nextFrame()
    assert.equal(opens,0,'search result outside tab')
    tab.setup_connection()
    tab.hide()
    nextFrame()
    assert.equal(opens,0,'a pending frame from the closed tab cannot open Quick Start')
    tab.setup_connection(); nextFrame()
    tab.setup_connection(); nextFrame()
    assert.equal(opens,1,'redraw while reading settings')
    tab.hide(); tab.setup_connection(); nextFrame()
    assert.equal(opens,2,'returned from another settings tab')
    for (const status of ['dismissed','complete']) {
        tab.hide(); nextFrame=undefined; plugin.settings.QUICK_START_STATUS=status
        tab.setup_connection()
        assert.equal(nextFrame,undefined)
    }
})

test('settings search opens matching sections and restores layout on clear, redraw and exit', async () => {
    const { installSettingsFilter, clearSettingsFilter, createSettingsGroup, saveSettingsLayout } =
        await import(asModule(readModule('settings-layout')))
    class Node {
        children = []
        open = false
        value = ''
        constructor(tag, { cls, text = '', attr = {} } = {}) {
            this.tag = tag
            this.cls = cls
            this.text = text
            this.attrs = new Map(Object.entries(attr))
        }
        createEl(tag, options) {
            const node = new Node(tag, options)
            node.parentElement = this
            this.children.push(node)
            return node
        }
        createDiv(options) { return this.createEl('div', options) }
        get textContent() { return this.text + ' ' + this.children.map(node => node.textContent).join(' ') }
        set textContent(value) { this.text = value }
        setAttribute(key, value) { this.attrs.set(key, value) }
        removeAttribute(key) { this.attrs.delete(key) }
        getAttribute(key) { return this.attrs.get(key) }
        get hidden() { return this.attrs.has('data-rudonium-search-hidden') }
        contains(node) { return node === this || this.children.some(child => child.contains(node)) }
        closest(tag) { return this.tag === tag || tag === '.' + this.cls ? this : this.parentElement?.closest(tag) }
        querySelector(selector) {
            if (selector === ':scope > summary') return this.children.find(node => node.tag === 'summary')
        }
        querySelectorAll(selector) {
            const accept = node => {
                if (selector === 'details') return node.tag === 'details'
                if (selector === 'details[data-rudonium-settings-group]') return node.attrs.has('data-rudonium-settings-group')
                if (selector === '[data-rudonium-search-title]') return node.attrs.has('data-rudonium-search-title')
                if (selector === '.setting-item:not(.rudonium-errors-master, .setting-item-heading)') return node.cls === 'setting-item'
                if (selector.startsWith('input[type="text"]')) return ['input', 'textarea', 'select'].includes(node.tag)
                throw Error(selector)
            }
            return this.children.flatMap(node => [...(accept(node) ? [node] : []), ...node.querySelectorAll(selector)])
        }
    }
    const pane = new Node('main')
    let stored
    const plugin = { settings: { INTERFACE_LANGUAGE: 'ru' }, app: { saveLocalStorage(_key, value) { stored = value } } }
    const render = () => {
        pane.children = []
        const header = pane.createDiv()
        installSettingsFilter(header, pane, plugin, uiFor(plugin.settings))
        const section = (key, title, aliases = '') => {
            const el = pane.createDiv({ attr: { 'data-rudonium-search-title': title, 'data-rudonium-search-aliases': aliases } })
            return { el, body: createSettingsGroup(el, plugin, key, title) }
        }
        const sync = section('sync', 'Настройки синхронизации', 'Обмен')
        const heading = sync.el.createDiv({ cls: 'setting-item setting-item-heading', text: 'Настройки синхронизации' })
        const journal = createSettingsGroup(sync.body, plugin, 'journal', 'Журнал изменений')
        const report = journal.createDiv({ cls: 'setting-item', text: 'Создать отчёт' })
        const actions = report.createEl('details', { cls: 'rudonium-marker-actions-menu' })
        actions.createEl('summary', { text: '…' })
        actions.createEl('button', { text: 'Удалить' })
        report.createEl('input').value = 'История'
        const policy = sync.body.createDiv({ cls: 'setting-item', text: 'Конфликт правок' })
        const defaults = section('defaults', 'Параметры по умолчанию')
        const [input, status] = header.children[0].children
        return { input, status, sync, defaults, journal: journal.parentElement, report, policy, actions, heading }
    }
    let ui = render()
    const search = text => { ui.input.value = text; ui.input.oninput() }
    ui.defaults.body.parentElement.open = true
    saveSettingsLayout(pane, plugin)
    assert.equal(ui.input.getAttribute('aria-label'), 'Поиск по всем настройкам')
    search('ОТЧЕТ Истор')
    assert.ok(ui.sync.body.parentElement.open && ui.journal.open)
    assert.equal(ui.actions.open, false, 'search must not open the delete menu of a matching rule')
    assert.ok(!ui.report.hidden && ui.policy.hidden && ui.defaults.el.hidden)
    assert.equal(ui.heading.hidden, false, 'a visible setting keeps its section heading')
    ui.journal.ontoggle({})
    saveSettingsLayout(pane, plugin)
    assert.equal(stored.journal, false, 'search expansions are temporary')
    search('конфликт')
    assert.ok(!ui.policy.hidden && ui.report.hidden && ui.journal.hidden)
    search('обмен')
    assert.ok(!ui.report.hidden && !ui.policy.hidden && !ui.sync.el.hidden)
    search('XYZ')
    assert.ok(ui.sync.el.hidden && ui.defaults.el.hidden)
    assert.equal(ui.status.textContent.trim(), 'Подходящие настройки не найдены.')
    ui = render()
    await Promise.resolve()
    assert.equal(ui.input.value, 'XYZ')
    assert.ok(ui.defaults.el.hidden)
    ui.input.onkeydown({ key: 'Escape', preventDefault() {}, stopPropagation() {} })
    assert.equal(ui.input.value, '')
    assert.ok(!ui.sync.el.hidden && !ui.defaults.el.hidden && !ui.policy.hidden && !ui.report.hidden)
    assert.ok(ui.defaults.body.parentElement.open && !ui.journal.open && !ui.sync.body.parentElement.open)
    search('журнал')
    assert.ok(!ui.report.hidden && ui.journal.open)
    clearSettingsFilter(pane)
    assert.equal(ui.input.value, '')
    assert.equal(ui.journal.open, false)
})

test('settings results highlight the complete phrase, separate terms, Cyrillic variants and literal punctuation', async () => {
    const {settingsSearchPattern} = await import(asModule(readModule('settings-layout')))
    const text = 'Быстрый старт. Другой быстрый. СТАРТ ещё раз. foo[1] ⋅ Foo1.'
    assert.deepEqual([...text.matchAll(settingsSearchPattern(['быстрый', 'старт']))].map(m => m[0]),
        ['Быстрый старт', 'быстрый', 'СТАРТ'])
    assert.deepEqual([...text.matchAll(settingsSearchPattern(['еще', 'foo[1]']))].map(m => m[0]), ['ещё', 'foo[1]'])
})
