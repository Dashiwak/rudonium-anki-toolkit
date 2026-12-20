// SPDX-License-Identifier: GPL-3.0-only
'use strict'

const assert = require('node:assert/strict')
const { test } = require('node:test')
const { setImmediate: settle } = require('node:timers/promises')
const { load } = require('./benchmark/migration-modules.cjs')
const createClassList = require('./dom-class-list.cjs')

class Element {
    constructor(tag, options = {}) {
        this.tag = tag
        this.text = options.text
        this.attrs = options.attr ?? {}
        this.value = options.value ?? ''
        this.classList = createClassList()
        this.cssClass = options.cls
        this.style = {}
        this.scrollTop = 0
        this.clientTop = 1
        this.children = []
        this.ownerDocument = { defaultView: { getComputedStyle: () => ({ lineHeight: '20px' }) } }
        this.clientHeight = 80
    }
    setSelectionRange(start, end) { this.selectionStart = start; this.selectionEnd = end }
    empty() { this.children = [] }
    createEl(tag, options) {
        const child = new Element(tag, options)
        this.children.push(child)
        return child
    }
    createDiv(options) { return this.createEl('div', options) }
    createSpan(options) { return this.createEl('span', options) }
    setText(text) { this.text = text }
    setAttribute(key, val) { this.attrs[key] = val }
    focus() { this.focused = true }
    nodes() { return [this, ...this.children.flatMap(child => child.nodes())] }
}

const path = 'Dictionary/Внешний вид.md'
const block = '!--\nEnDic26\n-FW: LOOK YOUNG\nID: 1778136066587\n!---'
const ready = { id: 1778136066587, profile: 'Main', modelName: 'EnDic26', block, path, line: 22, maxLine: 22,
    fields: { '-FW': 'LOOK YOUNG', File: 'Obsidian' }, tags: [], suggestedPaths: [path], targetReason: 'file-link' }

async function fixture(plan, lang = 'en') {
    class TFile { constructor(name) { this.path = name; this.extension = 'md' } }
    const state = { plan, prepared: [], copied: [], commits: 0, restored: 0, opened: [] }
    class AnkiSourceRestoreError extends Error {
        constructor(code, msg) { super(msg); this.code = code }
    }
    class FuzzySuggestModal {
        constructor(app) { this.app = app; this.modalEl = new Element('div') }
        setPlaceholder(text) { this.placeholder = text }
        open() { state.picker = this }
        close() { this.onClose() }
        onClose() { state.picker = undefined }
    }
    class Modal {
        constructor(app) { this.app = app; this.modalEl = this.contentEl = new Element('main'); this.titleEl = new Element('h2') }
        open() { this.previousModal = state.modal; state.modal = this; this.onOpen() }
        close() { state.modal = this.previousModal; this.onClose?.() }
    }
    const api = {
        TFile, Modal, ItemView: class {}, FuzzySuggestModal, AnkiSourceRestoreError, installModalLayout() {}, uiDiagnostic: error => error.message,
        uiFor: () => (en, ru) => lang === 'en' ? en : ru, syncAuditDeckKey: deck => deck,
        isSyncAuditReportPath: path => path === 'report.md', setIcon: (button, icon) => { button.icon = icon },
        prepareAnkiSourceRestore: async (_plugin, _id, _profile, options) => {
            state.prepared.push(options.path)
            if (state.pendingRead) await state.pendingRead
            if (state.error) throw Error(state.error)
            return state.plan
        },
        restoreFileText: current => Array.from({ length: current.maxLine }, (_, i) => i + 1 < current.maxLine ? 'row ' + (i + 1) : '').join('\n'),
        openNoteTypeRuleSettings: (_plugin, done) => { state.rulesClosed = done },
        restoreInsertionContext: (current, line) => Number.isSafeInteger(line) && line > 0 && line <= current.maxLine
            ? { before: line > 1 ? [`previous ${line - 1}`] : [], after: line < current.maxLine ? [`following ${line}`] : [],
                blockLine: line === 1 ? 1 : line + 1 } : undefined,
        openAuditAnkiNote: async (id, profile) => state.opened.push([id, profile.active]),
        commitAnkiSourceRestore: async (_plugin, current, signal, edit) => {
            assert.equal(current, state.plan)
            state.commits++
            assert.equal(signal.aborted, false)
            state.saved = [edit.line, edit.block]
            if (state.commitError) throw new AnkiSourceRestoreError(state.commitError.code, state.commitError.message)
            return { path, line: 22 }
        },
    }
    const globals = { navigator: { clipboard: { writeText(text) {
        if (state.copyError) throw Error('Clipboard unavailable')
        state.copied.push(text)
    } } } }
    const modules = await load(['anki-source-restore-ui', 'obsidian-navigation', 'issue-badge', 'sync-outcome', 'status-notice', 'copy-block', 'note-type-rules'], api, {}, globals)
    const plugin = { app: { vault: { getMarkdownFiles: () => [new TFile(path), new TFile('Work/Other.md'), new TFile('report.md')] } }, fields_dict: { EnDic26: ['-FW'], Basic: ['Front', 'Back'] }, settings: { NOTE_TYPE_RULE_MODELS: ['EnDic26', 'Basic'] } }
    modules['anki-source-restore-ui'].openAnkiSourceRestore(plugin, ready.id, ready.profile, 'Dictionary',
        () => { state.restored++ }, () => {})
    await settle()
    const nodes = () => state.modal.contentEl.nodes()
    return { state, element: tag => nodes().find(el => el.tag === tag && !el.attrs.readonly), find: text => nodes().find(el => el.text === text || el.attrs['aria-label'] === text),
        button: label => nodes().find(el => el.tag === 'button' && (el.text === label || el.attrs['aria-label'] === label)) }
}

test('edits, copies, previews the chosen line, opens the verified Anki note and adds exactly once', async () => {
    const { state, find, element, button } = await fixture({ ...ready, tags: ['2col', 'vocabulary'] })
    assert.deepEqual(state.modal.titleEl.children.map(node => node.nodes().map(child => child.text).join('')), ['Note only in Anki', 'Error code: 1', 'Restore Note in Obsidian'])
    assert.equal(element('select').value, 'EnDic26')
    assert.ok(find('Tags · 2col, vocabulary'))
    assert.ok(find('Destination · ' + path))
    const input = element('input')
    assert.equal(input.value, '22')
    assert.ok(find('End of file · block starts on line 23'))
    input.value = '7'
    input.oninput()
    const fileView = find('Destination file contents')
    assert.ok(fileView.value.startsWith('row 1\n'))
    assert.equal(fileView.selectionStart, fileView.value.indexOf('row 7'))
    assert.equal(fileView.selectionEnd, fileView.selectionStart)
    const marker = state.modal.contentEl.nodes().find(child => child.cssClass === 'rudonium-restore-file-caret')
    assert.equal(marker.hidden, false)
    assert.equal(marker.style.height, '20px')
    assert.ok(fileView.scrollTop > 0)
    fileView.scrollTop = 100
    fileView.onscroll()
    assert.equal(marker.style.top, '20px')
    input.value = '23'
    input.oninput()
    assert.equal(button('Add to file').disabled, true)
    assert.ok(find('Enter a line from 1 to 22.'))
    assert.equal(marker.hidden, true)
    input.value = '2'
    input.oninput()
    const draft = element('textarea')
    const edited = block.replace('LOOK YOUNG', 'look young #2col')
    draft.value = edited
    draft.oninput()
    button('Copy Markdown').onclick()
    await button('Open in Anki').onclick()
    assert.deepEqual(state.opened, [[ready.id, ready.profile]])
    assert.deepEqual(state.copied, [edited])
    assert.equal(state.commits, 0)
    const add = button('Add to file')
    assert.equal(add.disabled, false)
    add.onclick()
    add.onclick()
    await settle()
    assert.deepEqual(state.saved, [2, edited])
    assert.equal(state.commits, 1)
    assert.equal(state.restored, 1)
    assert.ok(button('Open in Obsidian'))
})

test('manual review keeps editable Markdown and clipboard fallback; no tags label when empty', async () => {
    const { state, element, find, button } = await fixture({ ...ready, manualReason: 'Проверьте поле «-L».', manualFields: ['-L'] }, 'ru')
    assert.deepEqual(state.modal.titleEl.children.map(node => node.nodes().map(child => child.text).join('')), ['Запись только в Anki', 'Код ошибки: 1', 'Восстановить запись в Obsidian'])
    assert.equal(find('Проверьте поле «-L».').attrs.role, 'status')
    assert.equal(element('details'), undefined)
    assert.equal(element('select').value, 'EnDic26')
    assert.ok(!state.modal.contentEl.nodes().some(el => el.text?.startsWith('Теги')))
    assert.equal(element('textarea').value, block)
    assert.equal(button('Добавить в файл').disabled, false)
    state.copyError = true
    button('Скопировать Markdown').onclick()
    await settle()
    assert.ok(find('Выделите текст выше и скопируйте его вручную.'))
    const input = element('input')
    input.value = '1'
    input.oninput()
    assert.ok(find('Перед строкой 1 · начало блока на строке 1'))
    button('В конец файла').onclick()
    assert.equal(input.value, '22')
    state.commitError = { code: 'draft', message: 'ID записи изменён.' }
    button('Добавить в файл').onclick()
    await settle()
    assert.ok(find('ID записи изменён.'))
    assert.equal(button('Добавить в файл').disabled, false)
    assert.equal(state.restored, 0)
})

test('file picker searches full paths; choosing a file keeps the draft and defaults to the end of that file', async () => {
    const noFile = { ...ready, path: undefined, line: undefined, maxLine: undefined }
    const { state, find, element, button } = await fixture(noFile)
    assert.equal(button('Add to file').disabled, true)
    const edited = block.replace('YOUNG', 'OLD')
    element('textarea').value = edited
    element('textarea').oninput()
    button('Choose File').onclick()
    const files = state.picker.getItems()
    assert.deepEqual(files.map(file => state.picker.getItemText(file)), [path, 'Work/Other.md'])
    state.plan = ready
    state.picker.onChooseItem(files[0])
    await settle()
    assert.deepEqual(state.prepared, [undefined, path])
    assert.equal(element('textarea').value, edited)
    element('input').value = '2'
    element('input').oninput()
    button('Choose Another File').onclick()
    state.plan = { ...ready, path: 'Work/Other.md', line: 11, maxLine: 11 }
    state.picker.onChooseItem(files[1])
    await settle()
    assert.ok(find('Destination · Work/Other.md'))
    assert.equal(element('input').value, '11')
    assert.equal(element('textarea').value, edited)
    assert.equal(state.commits, 0)
})

test('stale preview blocks saving; edited Markdown survives a failed refresh and retry', async () => {
    const { state, find, element, button } = await fixture(ready)
    const edited = block.replace('YOUNG', 'WELL')
    element('textarea').value = edited
    element('textarea').oninput()
    state.commitError = { code: 'stale', message: 'File changed.' }
    button('Add to file').onclick()
    await settle()
    assert.ok(find('File changed.'))
    assert.equal(button('Add to file'), undefined)
    const secondEdit = edited.replace('WELL', 'OLDER')
    element('textarea').value = secondEdit
    element('textarea').oninput()
    state.error = 'Anki offline'
    button('Refresh Preview').onclick()
    await settle()
    assert.ok(find('Anki offline'))
    assert.equal(element('textarea').value, secondEdit)
    assert.equal(button('Add to file'), undefined)
    state.error = undefined
    state.commitError = undefined
    button('Refresh Preview').onclick()
    await settle()
    assert.equal(element('textarea').value, secondEdit)
    button('Add to file').onclick()
    await settle()
    assert.deepEqual(state.saved, [22, secondEdit])
    assert.equal(state.restored, 1)
})

test('refresh adopts updated Anki fields when the user has not edited the draft', async () => {
    const { state, element, button } = await fixture(ready)
    state.commitError = { code: 'stale', message: 'Anki note changed.' }
    button('Add to file').onclick()
    await settle()
    state.error = 'Anki offline'
    button('Refresh Preview').onclick()
    await settle()
    assert.equal(element('textarea').value, block)
    state.error = undefined
    state.plan = { ...ready, block: block.replace('LOOK YOUNG', 'CURRENT IN ANKI') }
    button('Refresh Preview').onclick()
    await settle()
    assert.equal(element('textarea').value, state.plan.block)
})


test('selecting a cursor line in the full file viewer preserves the draft and updates the insertion point', async () => {
    const { state, element, find, button } = await fixture(ready)
    const editor = element('textarea')
    editor.value = block + ' draft change'
    editor.oninput()
    button('Open Current File').onclick()
    assert.equal(state.modal.titleEl.text, 'Внешний вид.md')
    assert.ok(find('Dictionary/'))
    const full = find('Destination file contents')
    full.selectionStart = full.selectionEnd = full.value.indexOf('row 11') + 3
    full.onkeyup()
    assert.ok(find('Cursor · line 11'))
    assert.ok(state.modal.contentEl.children.at(-1).children.includes(find('Cursor · line 11')))
    button('Use This Line').onclick()
    assert.equal(element('input').value, '11')
    assert.equal(element('textarea').value, editor.value)
    const small = find('Destination file contents')
    const original = small.value
    small.selectionStart = small.selectionEnd = small.value.indexOf('row 2') + 3
    small.onclick()
    assert.equal(element('input').value, '2')
    assert.equal(small.selectionStart, original.indexOf('row 2'))
    assert.equal(small.selectionStart, small.selectionEnd)
    assert.equal(small.attrs.readonly, 'readonly')
    assert.equal(small.value, original)
    button('Copy Note ID').onclick()
    await settle()
    assert.deepEqual(state.copied, [String(ready.id)])
    assert.equal(state.commits, 0)
})

test('saved types open in the shared editor; a different model cannot claim a verified note ID until rechecked', async () => {
    const { state, element, button } = await fixture(ready)
    const model = element('select')
    assert.deepEqual(model.children.map(el => el.value), ['EnDic26', 'Basic'])
    model.value = 'Basic'
    model.onchange()
    assert.equal(button('Add to file').disabled, true)
    button('Note Type Settings').onclick()
    state.rulesClosed()
    await settle()
    assert.equal(button('Add to file').disabled, true)
    state.plan = { ...ready, modelName: 'Basic', block: 'START\nBasic\nFront: X\nID: 1778136066587\nEND' }
    button('Recheck Note Type').onclick()
    await settle()
    assert.equal(button('Add to file').disabled, false)
    assert.equal(element('textarea').value, state.plan.block)
    assert.equal(state.commits, 0)
})

test('a failed refresh preserves the chosen insertion line when the same file is available again', async () => {
    const {state, element, button} = await fixture(ready)
    const line = element('input')
    line.value = '5'
    line.oninput()
    state.commitError = {code: 'stale', message: 'Anki note changed.'}
    button('Add to file').onclick()
    await settle()
    state.error = 'Anki offline'
    button('Refresh Preview').onclick()
    await settle()
    state.error = undefined
    state.commitError = undefined
    button('Refresh Preview').onclick()
    await settle()
    assert.equal(element('input').value, '5')
    button('Add to file').onclick()
    await settle()
    assert.equal(state.saved[0], 5)
})

test('a refreshed note and a manually edited draft are both shown before choosing the saved text', async () => {
    const {state, element, find, button} = await fixture(ready)
    const editor = element('textarea')
    const mine = block.replace('LOOK YOUNG', 'my edits')
    editor.value = mine
    editor.oninput()
    state.commitError = {code: 'stale', message: 'Anki note changed.'}
    button('Add to file').onclick()
    await settle()
    state.commitError = undefined
    const updated = block.replace('LOOK YOUNG', 'updated in Anki')
    state.plan = {...ready, block: updated}
    button('Refresh Preview').onclick()
    await settle()
    assert.equal(element('textarea').value, mine)
    assert.equal(button('Add to file').disabled, true)
    assert.ok(find(updated))
    button('Keep Edited Draft').onclick()
    assert.equal(button('Add to file').disabled, false)
    button('Add to file').onclick()
    await settle()
    assert.equal(state.saved[1], mine)
})

test('a changed Anki note type keeps the previous edits available to copy before using the fresh draft', async () => {
    const {state, element, button} = await fixture(ready)
    const mine = block.replace('LOOK YOUNG', 'keep my changes')
    element('textarea').value = mine
    element('textarea').oninput()
    const select = element('select')
    select.value = 'Basic'
    select.onchange()
    const fresh = 'START\nBasic\nFront: new in Anki\nID: 1778136066587\nEND'
    state.plan = {...ready, modelName: 'Basic', block: fresh}
    button('Recheck Note Type').onclick()
    await settle()
    assert.equal(element('textarea').value, mine)
    assert.equal(button('Add to file').disabled, true)
    assert.equal(button('Keep Edited Draft'), undefined)
    button('Copy Markdown').onclick()
    await settle()
    assert.deepEqual(state.copied, [mine])
    button('Use Refreshed Draft').onclick()
    assert.equal(element('textarea').value, fresh)
    assert.equal(button('Add to file').disabled, false)
})

test('a stale Add control cannot submit again after the completed write', async () => {
    const {state, button} = await fixture(ready)
    const add = button('Add to file')
    add.onclick()
    await settle()
    add.onclick()
    await settle()
    assert.equal(state.commits, 1)
    assert.equal(state.restored, 1)
})

test('closing a restore window ignores a delayed response to a new destination request', async () => {
    const {state, button} = await fixture(ready)
    const modal = state.modal
    let finishRead
    state.pendingRead = new Promise(resolve => { finishRead = resolve })
    button('Choose Another File').onclick()
    state.picker.onChooseItem(state.picker.getItems()[1])
    assert.equal(state.prepared.at(-1), 'Work/Other.md')
    button('Cancel').onclick()
    finishRead()
    await settle()
    assert.equal(state.modal, undefined)
    assert.deepEqual(modal.contentEl.children, [])
    assert.equal(state.commits, 0)
})

test('undoing all local draft edits lets a refresh use the current Anki fields', async () => {
    const {state, element, button} = await fixture(ready)
    const editor = element('textarea')
    editor.value = block + ' accidental edit'
    editor.oninput()
    editor.value = block
    editor.oninput()
    state.commitError = {code: 'stale', message: 'Anki note changed.'}
    button('Add to file').onclick()
    await settle()
    const fresh = block.replace('LOOK YOUNG', 'updated in Anki')
    state.plan = {...ready, block: fresh}
    button('Refresh Preview').onclick()
    await settle()
    assert.equal(element('textarea').value, fresh)
    assert.equal(button('Add to file').disabled, false)
})
