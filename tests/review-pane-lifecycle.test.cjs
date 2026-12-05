// SPDX-License-Identifier: GPL-3.0-only
const test = require('node:test')
const assert = require('node:assert/strict')
const { load } = require('./benchmark/migration-modules.cjs')

async function fixture() {
    const actions = [], stack = [], released = [], leaves = [], disposed = [], focus = [], resumed = []
    const document = { defaultView: { focus() {} }, createComment: () => new El() }
    class El {
        constructor() { this.children = []; this.ownerDocument = document; this.scrollLeft = this.scrollTop = 0 }
        classList = { add() {}, remove() {} }
        append(...nodes) {
            for (const node of nodes) {
                if (node.parent) node.parent.children = node.parent.children.filter(c => c !== node)
                node.parent = this
                this.children.push(node)
            }
        }
        empty() { this.children = [] }
        createEl(_tag, props = {}) { const n = new El(); n.text = props.text; this.append(n); return n }
        createSpan(props) { return this.createEl('span', props) }
        remove() { if (this.parent) this.parent.children = this.parent.children.filter(c => c !== this); this.parent = undefined }
        contains(node) { return this === node || this.children.some(c => c.contains(node)) }
        before(node) { node.parent = this.parent; this.parent.children.splice(this.parent.children.indexOf(this), 0, node) }
        replaceWith(node) { node.remove(); this.before(node); this.remove() }
    }
    class Modal {
        constructor(app) {
            this.app = app; this.modalEl = new El(); this.titleEl = new El(); this.contentEl = new El()
            this.modalEl.append(this.titleEl, this.contentEl)
        }
        open() { stack.push(this); this.onOpen?.() }
        close() {
            if (stack.length) assert.equal(this, stack.pop(), 'release keyboard scopes in reverse opening order')
            this.onClose()
        }
    }
    class ItemView {
        constructor(leaf) { this.app = leaf.app; this.leaf = leaf; this.contentEl = new El() }
    }
    class TFile { path = 'Deck.md' }
    class MarkdownView {
        containerEl = { isConnected: true, ownerDocument: document }
        getMode() { return 'source' }
        addAction(icon, label, callback) {
            const button = new El()
            this.actions ??= new El()
            this.actions.append(button)
            actions.push({button, label, callback})
            return button
        }
        editor = { focus() { focus.push('editor') } }
    }
    const nav = (await load(['obsidian-navigation'], { Modal, ItemView, TFile, MarkdownView, uiFor: () => (en, ru) => ru,
        resumeModalLayout: modal => resumed.push(modal) }))['obsidian-navigation']
    class Form extends nav.ReviewModal {
        constructor(app, name, parent) { super(app); this.name = name; this.parentReview = parent }
        get guardTabClose() { return !!this.pending }
        onOpen() { if (!this.resumingReview) this.contentEl.empty() }
        close() {
            this.closeRequests = (this.closeRequests || 0) + 1
            if (!this.pending) super.close()
        }
        releaseReview() { assert.ok(!released.includes(this.name)); released.push(this.name) }
    }
    const file = new TFile(), app = { vault: { getAbstractFileByPath: () => file } }
    let factory
    const plugin = { app, manifest: { id: 'toolkit' }, settings: {}, registerView(_id, make) { factory = make }, register(callback) { disposed.push(callback) } }
    app.workspace = {
        getLeavesOfType(type) { return leaves.filter(l => !l.detached && l.view?.getViewType?.() === type) },
        getActiveViewOfType() { return undefined },
        getLeaf() {
            const leaf = { app, view: new MarkdownView(), openFile: async f => { leaf.view.file = f }, getViewState: () => ({ state: { source: true } }) }
            leaves.push(leaf); return leaf
        },
        getRightLeaf(split) {
            assert.equal(split, false, 'keep new review tabs in the same group')
            const leaf = { app, async setViewState() { this.view = factory(this); await this.view.onOpen() },
                async detach() { this.detached = true; await this.view.onClose() } }
            leaves.push(leaf); return leaf
        },
        revealLeaf() {}, setActiveLeaf() { assert.deepEqual(stack, []); focus.push('workspace') },
    }
    nav.registerRecordReview(plugin)
    const open = (name, parent) => { const f = new Form(app, name, parent); f.open(); return f }
    const navigate = (f, returnAction) => nav.openObsidianFile(app, file.path, { modal: f, isClosed: () => released.includes(f.name), returnAction }, () => {})
    return { actions, open, navigate, stack, released, focus, disposed, resumed, workspace: app.workspace }
}

test('nested review moves the original fields and scroll offsets out of every modal scope, then closes once', async () => {
    const f = await fixture()
    const audit = f.open('audit'), repair = f.open('repair', audit), receipt = f.open('receipt', repair)
    const forms = [audit, repair, receipt], fields = []
    for (const [i, form] of forms.entries()) {
        const input = form.contentEl.createEl('textarea')
        input.value = 'draft' + i
        fields.push(input)
        form.contentEl.scrollTop = 100 + i
        form.contentEl.scrollLeft = 10 + i
    }
    await f.navigate(receipt)
    assert.deepEqual(f.stack, [])
    assert.deepEqual(f.focus, ['workspace', 'editor'])
    assert.equal(new Set(forms.map(x => x.dock.leaf)).size, 3)
    for (const [i, form] of forms.entries()) {
        assert.deepEqual(form.dock.contentEl.children, [form.titleEl, form.contentEl])
        assert.equal(form.contentEl.children[0], fields[i])
        assert.equal(fields[i].value, 'draft' + i)
        assert.equal(form.dock.contentEl.scrollTop, 100 + i)
        assert.equal(form.dock.contentEl.scrollLeft, 10 + i)
    }
    const parentView = audit.dock
    await parentView.leaf.detach()
    assert.notEqual(audit.dock, parentView)
    assert.deepEqual(f.released, [])
    await receipt.dock.leaf.detach()
    receipt.close()
    await repair.dock.leaf.detach()
    audit.close()
    assert.deepEqual(f.released, ['receipt', 'repair', 'audit'])
})

test('closing a tab while its write or discard decision is pending preserves its live view', async () => {
    const f = await fixture(), form = f.open('repair')
    const editor = form.contentEl.createEl('textarea')
    editor.value = 'unsaved edit'
    form.pending = true
    await f.navigate(form)
    const old = form.dock
    old.contentEl.scrollTop = 211
    await old.leaf.detach()
    assert.equal(form.closeRequests, 1)
    assert.notEqual(form.dock, old)
    assert.equal(form.dock.contentEl.scrollTop, 211)
    assert.equal(form.contentEl.children[0], editor)
    assert.equal(editor.value, 'unsaved edit')
    assert.deepEqual(f.released, [])
    assert.deepEqual(f.stack, [])
    form.pending = false
    form.close()
    assert.deepEqual(f.released, ['repair'])
})

test('plugin unload frees docked parents and children without reopening pending UI', async () => {
    const f = await fixture(), audit = f.open('audit'), repair = f.open('repair', audit)
    repair.pending = true
    await f.navigate(repair)
    f.disposed.forEach(fn => fn())
    assert.equal(audit.dock, undefined)
    assert.equal(repair.dock, undefined)
    assert.deepEqual(f.released.sort(), ['audit', 'repair'])
})

test('a hidden sidebar restores scroll after reveal and subsequent navigations keep the user’s new position', async () => {
    const f = await fixture(), form = f.open('audit')
    form.contentEl.scrollTop = 218
    const create = f.workspace.getRightLeaf.bind(f.workspace)
    let visible = false
    f.workspace.getRightLeaf = split => {
        const leaf = create(split), mount = leaf.setViewState
        leaf.setViewState = async function (state) {
            await mount.call(this, state)
            let top = 0
            Object.defineProperty(this.view.contentEl, 'scrollTop', {
                get: () => top, set: value => { top = visible ? value : 0 },
            })
        }
        return leaf
    }
    f.workspace.revealLeaf = () => { visible = true }
    await f.navigate(form)
    assert.equal(form.dock.contentEl.scrollTop, 218)
    form.dock.contentEl.scrollTop = 73
    await f.navigate(form)
    assert.equal(form.dock.contentEl.scrollTop, 73)
    assert.deepEqual(f.stack, [])
})

test('a failed sidebar allocation uses a workspace tab and failure of both reopens the original guarded modal', async () => {
    const f = await fixture(), form = f.open('repair')
    form.pending = true
    const input = form.contentEl.createEl('textarea')
    input.value = 'unfinished'
    await f.navigate(form)
    const first = form.dock
    const makePane = f.workspace.getRightLeaf.bind(f.workspace, false)
    f.workspace.getRightLeaf = () => { throw Error('Sidebar unavailable') }
    f.workspace.getLeaf = makePane
    await first.leaf.detach()
    assert.ok(form.dock && form.dock !== first)
    f.workspace.getLeaf = () => { throw Error('No workspace tab available') }
    await form.dock.leaf.detach()
    assert.equal(form.dock, undefined)
    assert.deepEqual(f.stack, [form])
    assert.deepEqual(f.resumed, [form])
    assert.equal(form.modalEl.children[1], form.contentEl)
    assert.equal(form.contentEl.children[0], input)
    assert.equal(input.value, 'unfinished')
    assert.deepEqual(f.released, [])
    f.disposed.forEach(fn => fn())
    assert.deepEqual(f.stack, [])
    assert.deepEqual(f.released, ['repair'])
})

test('Return to audit in the editor reopens the same live audit, preserving focus, controls and scroll', async () => {
    const f = await fixture(), form = f.open('audit')
    const section = form.contentEl.createEl('details')
    section.open = true
    const input = section.createEl('input')
    input.value = 'Filter'
    const link = section.createEl('a')
    let focused = false
    link.isConnected = true
    link.focus = () => { focused = true }
    form.contentEl.scrollTop = 264
    await f.navigate(form, {label: 'Вернуться к аудиту', trigger: link})
    assert.equal(f.actions.length, 1)
    assert.equal(f.actions[0].button.children[0].text, 'Вернуться к аудиту')
    assert.deepEqual(f.stack, [])
    const dock = form.dock
    assert.deepEqual(f.released, [])
    f.actions[0].callback()
    assert.equal(f.actions[0].button.parent, undefined)
    assert.equal(dock.leaf.detached, true)
    assert.deepEqual(f.stack, [form])
    assert.equal(form.contentEl.children[0], section)
    assert.equal(section.open, true)
    assert.equal(input.value, 'Filter')
    assert.equal(form.contentEl.scrollTop, 264)
    assert.deepEqual(f.released, [])
    assert.equal(focused, true)
    await f.navigate(form, {label: 'Вернуться к аудиту', trigger: link})
    form.close()
    assert.equal(f.actions[1].button.parent, undefined)
    assert.deepEqual(f.released, ['audit'])
})
