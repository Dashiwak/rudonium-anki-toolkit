// SPDX-License-Identifier: GPL-3.0-only
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { load } = require('./benchmark/migration-modules.cjs')

const ru = (_, translation) => translation
function deferred() {
    let resolve, reject
    const promise = new Promise((ok, fail) => { resolve = ok; reject = fail })
    return { resolve, reject, promise }
}
async function until(condition) {
    for (let i = 0; i < 400; i++) {
        if (condition()) return
        await new Promise(resolve => setTimeout(resolve, 5))
    }
    assert.fail('Timed out waiting for the dialog')
}
class Element {
    constructor(tag, { cls = [], text = '', attr = {} } = {}) {
        this.tag = tag
        this.attrs = { ...attr }
        this.text = text
        this.children = []
        const classes = new Set(Array.isArray(cls) ? cls : [cls])
        this.classList = { add: name => classes.add(name), remove: name => classes.delete(name),
            contains: name => classes.has(name), toggle: (name, value) => value ? classes.add(name) : classes.delete(name) }
    }
    createEl(tag, props) {
        const el = new Element(tag, props)
        this.children.push(el)
        el.parent = this
        return el
    }
    insertBefore(el, before) {
        this.children = this.children.filter(other => other !== el)
        this.children.splice(this.children.indexOf(before), 0, el)
    }
    createDiv(props) { return this.createEl('div', props) }
    createSpan(props) { return this.createEl('span', props) }
    empty() { this.children = [] }
    setText(value) { this.text = value }
    setAttribute(key, value) { this.attrs[key] = value }
    focus() { this.focused = true }
    get isConnected() { return true }
    visible() { return this.hidden ? [] : [this, ...this.children.flatMap(el => el.visible())] }
    labelled(text) { return this.visible().find(el => el.text === text) }
    footer() { return this.visible().find(el => el.classList.contains('rudonium-dialog-footer')) }
    buttons() { return this.visible().filter(el => el.tag === 'button') }
    click(text) {
        const btn = this.labelled(text)
        assert.ok(btn && !btn.disabled, 'Expected enabled button: ' + text)
        btn.onclick()
    }
}
function host() {
    const modals = [], notices = []
    class Modal {
        constructor() { this.titleEl = new Element('h2'); this.contentEl = new Element('div') }
        open() { modals.push(this); this.onOpen() }
        close() { this.closed = true; this.onClose() }
    }
    return { modals, notices, api: { Modal, Notice: class { constructor(message) { notices.push(message) } },
        installModalLayout() {}, uiFor: () => ru } }
}
function checkFooter(body, labels, hasExit = true) {
    const buttons = body.footer().buttons()
    assert.deepEqual(buttons.map(b => b.text), labels)
    assert.equal(buttons.at(-1).attrs['data-rudonium-close-action'], hasExit ? 'true' : undefined)
    assert.ok(body.buttons().filter(b => b.classList.contains('mod-cta')).length <= 1)
}

async function pages() {
    const h = host(), scan = deferred(), write = deferred()
    const rows = Array.from({ length: 26 }, (_, i) => ({ status: 'ready', source: 'yanki', path: 'card' + i + '.md', id: 1700000000000 + i }))
    let previewSignal, applySignal, progress, writes = 0
    const plugin = { settings: {}, fields_dict: { Basic: ['Question', 'Answer'] }, app: { vault: {} }, register() {} }
    const modules = await load(['page-migration-ui'], { ...h.api, detectMigrationFolders: async () => [],
        createFolderTree: () => ({ focus() {} }), vaultFolderEntries: () => [],
        previewPageMigration: async (_plugin, _options, signal) => { previewSignal = signal; await scan.promise; return { scanned: rows.length, model: 'Basic', rows, warnings: [] } },
        migrationBackupDirectory: async () => '/backup',
        applyPageMigration: (_p, _plan, _selected, _dir, signal, onProgress) => {
            writes++; applySignal = signal; progress = onProgress; return write.promise
        },
    })
    const open = () => modules['page-migration-ui'].openPageMigration(plugin)
    open()
    const modal = h.modals[0], body = modal.contentEl
    const review = async () => {
        body.click('Проверить файлы')
        scan.resolve()
        await until(() => body.labelled('Создать копию и преобразовать'))
    }
    return { h, open, modal, body, scan, write, review, signals: () => [previewSignal, applySignal],
        writes: () => writes, progress: (...args) => progress(...args) }
}

test('folder chooser consumes the first dismissal; cancelling the file check never writes', async () => {
    const p = await pages()
    checkFooter(p.body, ['Проверить файлы', 'Отмена'])
    p.body.click('Всё хранилище')
    p.modal.close()
    assert.ok(!p.modal.closed)
    p.body.click('Проверить файлы')
    p.body.click('Отмена')
    assert.equal(p.modal.closed, true)
    assert.equal(p.signals()[0].aborted, true)
    p.scan.resolve()
    await new Promise(setImmediate)
    assert.equal(p.writes(), 0)
})

for (const outcome of ['before backup', 'partial', 'complete']) {
    test('file migration reports the confirmed outcome: ' + outcome, async () => {
        const p = await pages()
        await p.review()
        checkFooter(p.body, ['Создать копию и преобразовать', 'Отмена'])
        assert.ok(p.body.labelled('Предыдущая страница').disabled)
        p.body.click('Следующая страница')
        assert.ok(p.body.labelled('Следующая страница').disabled)
        p.body.click('Создать копию и преобразовать')
        checkFooter(p.body, ['Остановить после текущей операции'])
        if (outcome !== 'complete') {
            p.modal.close()
            assert.ok(p.body.labelled('Остановить после текущей операции').disabled)
            assert.ok(p.signals()[1].aborted)
            p.progress(2, 4)
            assert.ok(p.body.labelled('Остановка после текущей операции…'))
            p.open()
            assert.equal(p.h.modals.length, 1)
        }
        if (outcome === 'before backup') p.write.reject(new DOMException('Migration cancelled', 'AbortError'))
        else p.write.resolve({ converted: ['one.md'], archive: '/backup/Obsidian.zip', stopped: outcome === 'partial' ? 'Перенос остановлен по вашему запросу.' : undefined })
        await until(() => p.body.labelled('Готово'))
        checkFooter(p.body, ['Готово'])
        assert.ok(p.body.labelled(outcome === 'complete' ? 'Перенос завершён' : 'Перенос остановлен'))
        assert.ok(p.body.labelled('Преобразовано файлов: ' + Number(outcome !== 'before backup') + '.'))
        assert.equal(!!p.body.labelled('/backup/Obsidian.zip'), outcome !== 'before backup')
        assert.equal(p.writes(), 1)
        p.body.click('Готово')
        assert.equal(p.modal.closed, true)
    })
}

async function settings(t, { upstream = false, fault, onRead, checkProfile, backup, start } = {}) {
    const h = host()
    const root = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'rudonium-migration-'))
    t.after(() => fs.promises.rm(root, { force: true, recursive: true }))
    const plugins = path.join(root, '.obsidian', 'plugins')
    const source = path.join(plugins, upstream ? 'old-upstream' : 'old-fork'), target = path.join(plugins, 'rudonium')
    await fs.promises.mkdir(source, { recursive: true })
    await fs.promises.mkdir(target)
    const sourceData = JSON.stringify({ settings: { Syntax: {}, Defaults: {}, CUSTOM_REGEXPS: {} },
        fields_dict: {}, 'File Hashes': {}, 'Added Media': [] })
    await fs.promises.writeFile(path.join(source, 'data.json'), sourceData)
    await fs.promises.writeFile(path.join(source, 'last-export-report.json'), '{}')
    let starts = 0, onRibbon
    const plugin = { manifest: { id: 'rudonium' }, register() {}, addCommand() {},
        addRibbonIcon(_name, _label, click) { onRibbon = click; return { remove() {}, classList: { add() {} } } },
        app: { vault: { configDir: '.obsidian', adapter: {
            getBasePath: () => root, read: async relative => {
                if (onRead) await onRead(relative)
                return fs.promises.readFile(path.join(root, relative), 'utf8')
            },
        } } } }
    const desktop = { ...fs, promises: { ...fs.promises, copyFile: async (from, to, flags) => {
        if (fault) await fault(from, to)
        return fs.promises.copyFile(from, to, flags)
    } } }
    const modules = await load(['plugin-migration','copy-block'], { setIcon() {}, ...h.api, getLanguage: () => 'ru', previousRudoniumId: 'old-fork',
        upstreamPluginId: 'old-upstream', rudoniumPluginId: 'rudonium', setImageReceiptDirectory() {},
        activeLegacyPlugins: () => [], hasActiveLegacyPlugin: () => false, legacyPluginName: id => id,
        uiDiagnostic: error => String(error), AnkiProfileError: class extends Error {}, profileProblemText: () => 'Выберите исходный профиль.',
        readActiveAnkiProfile: checkProfile || (async () => 'Study'), createLegacyMigrationBackup: backup,
    }, { 'desktop-io': 'export const files = globalThis.testFiles, paths = require("node:path"), hashes = require("node:crypto"), fileErrorCode = error => error?.code' },
    { testFiles: desktop, console: { error() {}, warn() {} } })
    await modules['plugin-migration'].pauseForMigration(plugin, async (...args) => { starts++; if (start) await start(...args) })
    assert.equal(h.modals.length, 1)
    const modal = h.modals[0], body = modal.contentEl
    return { h, target, modal, body, reopen: () => onRibbon(), starts: () => starts }
}

test('selecting defaults keeps automatic Quick Start behind the receipt until Done', async t => {
    let closed
    const s = await settings(t, { upstream: true, start: async signal => { closed = signal } })
    s.body.click('Начать с настройками по умолчанию')
    await until(() => s.body.labelled('Готово'))
    assert.equal(closed.aborted, false)
    checkFooter(s.body, ['Готово'])
    s.body.click('Готово')
    assert.equal(closed.aborted, true)
    assert.equal(s.starts(), 1)
})

for (const hidden of [false, true]) {
    test('copied settings report confirmed files and block a second run, hidden=' + hidden, async t => {
        const hold = deferred()
        const s = await settings(t, { start: () => hold.promise })
        checkFooter(s.body, ['Скопировать настройки', 'Начать с настройками по умолчанию'], false)
        s.body.click('Скопировать настройки')
        checkFooter(s.body, ['Скрыть'])
        assert.ok(s.body.visible().some(el => el.text.includes('Можно скрыть окно')))
        if (hidden) s.body.click('Скрыть')
        s.reopen()
        assert.equal(s.h.modals.length, 1)
        await until(() => s.starts() === 1)
        const marker = JSON.parse(await fs.promises.readFile(path.join(s.target, 'rudonium-migration-complete.json')))
        assert.equal(marker.mode, 'copied')
        hold.resolve()
        const outcome = 'Настройки скопированы из old-fork.'
        await until(() => hidden ? s.h.notices.includes(outcome) : s.body.labelled('Готово'))
        if (!hidden) {
            checkFooter(s.body, ['Готово'])
            assert.ok(s.body.labelled(outcome))
            assert.ok(s.body.visible().some(el => el.classList.contains('rudonium-status-icon') && el.classList.contains('is-success')))
            s.body.click('Готово')
        }
        assert.equal(s.starts(), 1)
    })
}
test('interrupted settings copy reports verified files and resumes without replacing them', async t => {
    let fail = true
    const s = await settings(t, { fault(from) {
        if (fail && from.endsWith('last-export-report.json')) throw Error('Disk unavailable')
    } })
    s.body.click('Скопировать настройки')
    await until(() => s.body.labelled('Открыть перенос'))
    assert.ok(s.body.visible().some(el => el.text.includes('Подтверждено файлов: 1 из 2.') && el.text.includes('Disk unavailable')))
    checkFooter(s.body, ['Открыть перенос', 'Закрыть'])
    assert.equal(s.starts(), 0)
    fail = false
    s.body.click('Открыть перенос')
    await until(() => s.h.modals.length === 2)
    const resumed = s.h.modals[1].contentEl
    checkFooter(resumed, ['Продолжить перенос', 'Закрыть'])
    assert.ok(!resumed.labelled('Начать с настройками по умолчанию'))
    resumed.click('Продолжить перенос')
    await until(() => resumed.labelled('Готово'))
    assert.equal(s.starts(), 1)
})

test('a pending ribbon refresh cannot replace the wizard after a settings write starts', async t => {
    const reading = deferred(), inspected = deferred(), writing = deferred(), copied = deferred()
    let holdRead = false
    const s = await settings(t, { onRead: async () => {
        if (!holdRead) return
        holdRead = false
        reading.resolve()
        await inspected.promise
    }, fault: async () => { writing.resolve(); await copied.promise } })
    holdRead = true
    const refresh = s.reopen()
    await reading.promise
    s.body.click('Скопировать настройки')
    await writing.promise
    inspected.resolve()
    await refresh
    assert.equal(s.h.modals.length, 1)
    checkFooter(s.body, ['Скрыть'])
    copied.resolve()
    await until(() => s.starts() === 1 && s.body.labelled('Готово'))
})

for (const [command, imported] of [['Скопировать настройки', true], ['Начать с настройками по умолчанию', false]]) {
    test('upstream first launch starts offline without a backup: ' + command, async t => {
        let called
        const s = await settings(t, { upstream: true, start: async (...args) => { called = args },
            checkProfile: async () => assert.fail('unexpected profile check'), backup: async () => assert.fail('unexpected backup') })
        s.body.click(command)
        await until(() => s.body.labelled('Готово'))
        assert.equal(s.starts(), 1)
        assert.equal(called[1], imported)
        assert.equal(s.body.labelled('Создать резервную копию'), undefined)
    })
}
