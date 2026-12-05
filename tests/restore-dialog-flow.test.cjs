// SPDX-License-Identifier: GPL-3.0-only
const test = require('node:test')
const assert = require('node:assert/strict')
const { load } = require('./benchmark/migration-modules.cjs')

const tick = () => new Promise(resolve => setImmediate(resolve))

async function restoreHost({ pauseWrite = false, dockWhenOpened = false } = {}) {
    let docked
    const stack = []
    let writes = 0, finished = 0, dismissed = 0, opened, resumed
    class El {
        constructor(tag, opts = {}) {
            this.tag = tag
            this.text = opts.text
            this.attrs = opts.attr ?? {}
            this.children = []
            this.style = {}
            this.value = opts.value ?? ''
            this.classList = { add() {} }
            this.ownerDocument = { defaultView: { getComputedStyle: () => ({}) } }
        }
        createEl(tag, opts) { const el = new El(tag, opts); this.children.push(el); return el }
        createDiv(opts) { return this.createEl('div', opts) }
        createSpan(opts) { return this.createEl('span', opts) }
        empty() { this.children = [] }
        setText(text) { this.text = text }
        setAttribute(k, v) { this.attrs[k] = v }
        setSelectionRange() {}
        get isConnected() { return stack.some(modal => modal.contentEl.all().includes(this)) }
        focus() { this.focused = true }
        all() { return [this, ...this.children.flatMap(child => child.all())] }
    }
    class Modal {
        constructor(app) { this.app = app; this.titleEl = new El('h2'); this.modalEl = new El('div'); this.contentEl = new El('div') }
        open() { stack.push(this); this.onOpen() }
        close() { if (stack.includes(this)) { stack.splice(stack.indexOf(this), 1); this.onClose?.() } }
    }
    class Picker extends Modal {
        setPlaceholder(value) { this.placeholder = value }
        onOpen() {}
        onClose() { this.cleaned = true }
    }
    const plan = { path: 'Notes.md', maxLine: 3, line: 2, tags: [], modelName: 'Basic', suggestedPaths: [],
        block: 'Question :: Answer\nID: 42' }
    const modules = await load(['anki-source-restore-ui', 'dialog-confirmation', 'dialog-confirmation-core', 'issue-badge', 'status-notice', 'obsidian-navigation'], {
        Modal, ItemView: class {}, Notice: class {}, FuzzySuggestModal: Picker, installModalLayout() {},
        uiFor: () => (en, ru) => ru, uiDiagnostic: String, addCopyButton() {},
        configuredModels: () => ['Basic'], readRule: () => ({}), prepareAnkiSourceRestore: async () => plan,
        syncAuditDeckKey: s => s, restoreFileText: () => 'First\nLast', restoreInsertionContext: (_p, n) => ({ blockLine: n }),
        openAuditSource: async (_app, source, origin) => {
            opened = source
            if (!dockWhenOpened) return
            // Match the navigation contract: ordinary modals close, review modals move.
            if (!(origin.modal instanceof modules['obsidian-navigation'].ReviewModal)) { origin.modal.close(); return }
            origin.modal.moveTo({ contentEl: new El('div'), mount(review) { docked = review },
                release() { const review = docked; docked = undefined; review.dock = undefined; review.onClose() }, leaf: { detach() {} } })
        },
        async commitAnkiSourceRestore(_plugin, expected, signal, selection) {
            assert.equal(expected, plan)
            assert.equal(signal.aborted, false)
            assert.equal(selection.line, 2)
            assert.match(selection.block, /ID: 42/)
            writes++
            if (pauseWrite) await new Promise(resolve => { resumed = resolve })
            return { id: 42, path: 'Notes.md', line: 2 }
        },
    })
    const plugin = { app: {}, settings: {}, fields_dict: {} }
    const controller = new AbortController()
    modules['anki-source-restore-ui'].openAnkiSourceRestore(plugin, 42, 'Default', 'Deck',
        () => { finished++; controller.abort() }, undefined, controller.signal, () => { dismissed++ })
    await tick()
    const find = (label, tag = 'button') => (stack.at(-1) ?? docked)?.contentEl.all().find(n =>
        n.tag === tag && (n.text === label || n.attrs['aria-label'] === label))
    const click = label => { const button = find(label); assert.ok(button, label); assert.ok(!button.disabled); button.onclick() }
    return { stack, click, find, controller, get writes() { return writes }, get finished() { return finished },
        get dismissed() { return dismissed }, get opened() { return opened }, resume: () => resumed() }
}

test('saving keeps the receipt open, preserves the ID and settles the parent once on Done', async () => {
    const h = await restoreHost({ pauseWrite: true })
    const submit = h.find('Добавить в файл')
    submit.onclick()
    const form = h.stack.at(-1)
    assert.equal(form.needsTabGuard, true)
    form.resumingReview = true
    form.onOpen()
    form.resumingReview = false
    submit.onclick()
    h.stack.at(-1).close()
    assert.equal(h.stack.length, 1)
    assert.ok(h.find('Завершается запись…', 'p'))
    assert.equal(h.writes, 1)
    h.resume()
    await tick()
    assert.equal(h.finished, 0)
    assert.equal(form.needsTabGuard, false)
    form.resumingReview = true
    form.onOpen()
    form.resumingReview = false
    assert.ok(h.find('Запись добавлена в файл Notes.md, строка 2.', 'p'))
    h.click('Открыть в Obsidian')
    await tick()
    assert.deepEqual(h.opened, { id: 42, path: 'Notes.md', line: 2 })
    h.click('Готово')
    assert.equal(h.stack.length, 0)
    assert.equal(h.finished, 1)
    assert.equal(h.dismissed, 1)
})

test('line chooser and nested discard prompt can be cancelled without losing an edited draft', async () => {
    const h = await restoreHost()
    const editor = h.find('Черновик Markdown', 'textarea')
    editor.value = 'Edited question :: Answer\nID: 42'
    editor.oninput()
    const form = h.stack.at(-1)
    assert.equal(form.needsTabGuard, true)
    form.resumingReview = true
    form.onOpen()
    form.resumingReview = false
    assert.equal(h.find('Черновик Markdown', 'textarea'), editor)
    h.click('Открыть текущий файл')
    assert.equal(h.stack.length, 2)
    h.click('Отмена')
    assert.equal(h.stack.length, 1)
    assert.equal(h.find('Открыть текущий файл').focused, true)
    h.click('Отмена')
    assert.equal(h.stack.length, 2)
    h.click('Продолжить редактирование')
    await tick()
    assert.equal(h.stack.length, 1)
    assert.equal(h.find('Черновик Markdown', 'textarea').value, editor.value)
    h.click('Отмена')
    h.click('Не сохранять')
    await tick()
    assert.equal(h.stack.length, 0)
    assert.equal(h.dismissed, 1)
    assert.equal(h.finished, 0)
    assert.equal(h.writes, 0)
})

test('cancelling the native file chooser returns focus to the current file control and leaves the draft intact', async () => {
    const h = await restoreHost()
    const editor = h.find('Черновик Markdown', 'textarea')
    editor.value += ' edited'
    editor.oninput()
    const choose = h.find('Выбрать другой файл')
    choose.onclick()
    const picker = h.stack.at(-1)
    picker.close()
    assert.ok(picker.cleaned)
    assert.equal(h.stack.length, 1)
    assert.ok(choose.focused)
    assert.equal(h.find('Черновик Markdown', 'textarea').value, editor.value)
    assert.equal(h.writes, 0)
})

test('opening the restored source moves the live receipt to a pane without settling the repair before Done', async () => {
    const h = await restoreHost({ dockWhenOpened: true })
    h.click('Добавить в файл')
    await tick()
    h.click('Открыть в Obsidian')
    await tick()
    assert.equal(h.stack.length, 0)
    assert.equal(h.finished, 0)
    assert.equal(h.dismissed, 0)
    h.click('Готово')
    assert.equal(h.finished, 1)
    assert.equal(h.dismissed, 1)
    assert.equal(h.writes, 1)
})
