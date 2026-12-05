// SPDX-License-Identifier: GPL-3.0-only
const test = require('node:test')
const assert = require('node:assert/strict')
const { load } = require('./benchmark/migration-modules.cjs')

function fixture() {
    const listeners = new Set()
    let disconnected = false
    let observations = 0
    const document = { activeElement: null, defaultView: {
        MutationObserver: class {
            constructor(callback) { this.callback = callback }
            observe() { listeners.add(this.callback); ++observations }
            disconnect() { listeners.delete(this.callback); disconnected = true }
        }, requestAnimationFrame() {}, CSS: { supports: selector => selector === 'selector(select:open)' },
    } }
    class El {
        constructor(tag, { cls = [], text = '', attr = {} } = {}) {
            this.tag = tag
            this.ownerDocument = document
            this.children = []
            this.classes = new Set(Array.isArray(cls) ? cls : cls.split(' '))
            this.textContent = text
            this.attrs = { ...attr }
            this.handlers = new Map()
            this.classList = { contains: name => this.classes.has(name), add: name => this.classes.add(name), remove: name => this.classes.delete(name),
                toggle: (name, value) => value ? this.classes.add(name) : this.classes.delete(name) }
        }
        createEl(tag, props) { const el = new El(tag, props); this.appendChild(el); return el }
        createDiv(props) { return this.createEl('div', props) }
        appendChild(el) {
            if (el.parentElement) el.parentElement.children = el.parentElement.children.filter(item => item !== el)
            el.parentElement = this
            this.children.push(el)
        }
        insertBefore(el, before) {
            this.children = this.children.filter(item => item !== el)
            el.parentElement = this
            this.children.splice(this.children.indexOf(before), 0, el)
        }
        get childElementCount() { return this.children.length }
        get lastElementChild() { return this.children.at(-1) }
        get isConnected() { return this.ownerDocument.body?.contains(this) }
        closest(selector = '[hidden], [aria-hidden="true"]') {
            if (selector.startsWith('[hidden]') && (this.hidden || this.attrs['aria-hidden'] === 'true')) return this
            if (selector === '.modal-button-container' && this.classes.has('modal-button-container')) return this
            if (selector === 'button, .modal-close-button' && (this.tag === 'button' || this.classes.has('modal-close-button'))) return this
            if (selector === '[role="dialog"], [role="alertdialog"]' && ['dialog', 'alertdialog'].includes(this.attrs.role)) return this
            if (selector.startsWith('[aria-expanded=') && (this.attrs['aria-expanded'] === 'true' ||
                ['listbox', 'menu'].includes(this.attrs.role))) return this
            if (this.tag === 'select' && (selector === 'select' || selector === 'select:open' && this.pickerOpen)) return this
            return this.parentElement?.closest(selector)
        }
        addEventListener(type, cb) { this.handlers.set(type, cb) }
        click() { if (this.emit('click')) this.onclick?.() }
        emit(type, extra = {}) {
            let allowed = true
            const event = { type, target: this, preventDefault() { allowed = false }, stopImmediatePropagation() {}, ...extra }
            for (let el = this; el; el = el.parentElement) el.handlers.get(type)?.(event)
            return allowed
        }
        getClientRects() { return this.closest() ? [] : [{}] }
        contains(item) { return item === this || this.children.some(child => child.contains(item)) }
        setAttribute(name, val) { this.attrs[name] = val }
        getAttribute(name) { return this.attrs[name] ?? null }
        hasAttribute(name) { return Object.hasOwn(this.attrs, name) }
        setText(value) { this.textContent = value }
        empty() { this.children = [] }
        focus() { document.activeElement = this }
        querySelector(selector) { return this.querySelectorAll(selector)[0] }
        querySelectorAll(selector) {
            const matches = el => selector === '.modal-button-container button' ? el.tag === 'button' && el.closest('.modal-button-container') :
                selector === 'button[data-rudonium-close-action="true"]' ? el.tag === 'button' && el.attrs['data-rudonium-close-action'] === 'true' :
                selector === 'input.rudonium-sync-profiles-name' ? el.tag === 'input' && el.classes.has('rudonium-sync-profiles-name') :
                selector.startsWith('input[type="text"]') ? el.tag === 'textarea' || el.tag === 'input' && (!el.attrs.type || el.attrs.type === 'text') :
                selector.startsWith('.') ? el.classes.has(selector.slice(1)) :
                selector === 'button' ? el.tag === 'button' : el.tag === 'progress' || el.attrs['aria-busy'] === 'true' ||
                    el.attrs.role === 'progressbar' || el.classes.has('mod-cta') && el.disabled
            return this.children.flatMap(el => {
                const descendants = el.querySelectorAll(selector)
                return matches(el) ? [el, ...descendants] : descendants
            })
        }
    }
    document.body = new El('body')
    const modalEl = document.body.createDiv(), contentEl = modalEl.createDiv(), titleEl = modalEl.createDiv()
    const cross = modalEl.createEl('button', { cls: 'modal-close-button' })
    let closed = 0
    const modal = { modalEl, contentEl, titleEl, close() { ++closed } }
    return { modal, cross, tick: () => { for (const refresh of [...listeners]) refresh() }, disconnected: () => disconnected,
        observations: () => observations, closed: () => closed, document, El }
}

async function setup(api = {}, prepare = () => {}) {
    const { 'modal-layout': { installModalLayout, resumeModalLayout } } = await load(['modal-layout'], { setIcon: (el, icon) => { el.icon = icon }, ...api })
    const fx = fixture()
    prepare(fx)
    installModalLayout(fx.modal, (_en, ru) => ru)
    return { ...fx, resume: () => resumeModalLayout(fx.modal) }
}

test('standard window exit delegates to the native close without triggering the primary command or moving focus', async () => {
    const f = await setup({}, fx => fx.cross.setAttribute('aria-label', 'Close dialog'))
    const { contentEl, modalEl } = f.modal
    const footer = modalEl.querySelector('.rudonium-shell-footer')
    const nativeCross = modalEl.querySelector('.modal-close-button')
    f.tick()
    assert.equal(footer.hidden, true)
    const preview = contentEl.createEl('p', { text: 'Найдено 2 записи' })
    preview.focus()
    const save = contentEl.createEl('button', { cls: 'mod-cta', text: 'Применить' })
    save.onclick = () => assert.fail('Generic close must never apply any changes')
    f.tick()
    assert.equal(footer.hidden, false)
    assert.equal(footer.children[0].textContent, 'Закрыть')
    assert.equal(nativeCross.attrs['aria-label'], 'Закрыть')
    footer.children[0].onclick()
    assert.equal(f.closed(), 1)
    assert.equal(f.document.activeElement, preview)
    assert.equal(nativeCross, f.cross)
    contentEl.scrollTop = 73
    contentEl.scrollLeft = 5
    modalEl.querySelector('.anki-modal-size').onclick()
    assert.equal(contentEl.scrollTop, 73)
    assert.equal(contentEl.scrollLeft, 5)
    assert.equal(modalEl.querySelector('.anki-modal-size').attrs['aria-pressed'], 'true')
})

test('coexistence with nested commands, explicit footer, keyboard order, focus and both hide/stop choices', async () => {
    const f = await setup(), { contentEl, modalEl } = f.modal
    const footer = modalEl.querySelector('.rudonium-shell-footer')
    const tools = contentEl.createDiv({ cls: 'modal-button-container' })
    tools.createEl('button', { text: 'Удалить' })
    const actions = contentEl.createDiv({ cls: 'modal-button-container' })
    const cancel = actions.createEl('button', { text: 'Отмена' })
    const apply = actions.createEl('button', { text: 'Сохранить', cls: 'mod-cta' })
    cancel.focus()
    f.tick()
    assert.equal(footer.hidden, true)
    assert.deepEqual(actions.children, [apply, cancel])
    assert.equal(f.document.activeElement, cancel)
    assert.equal(tools.classes.has('rudonium-legacy-window-commands'), false)
    const custom = contentEl.createDiv({ cls: 'rudonium-dialog-footer' })
    const stop = custom.createEl('button', { text: 'Остановить после текущего пакета' })
    const hide = custom.createEl('button', { text: 'Скрыть' })
    f.tick()
    assert.deepEqual(custom.children, [stop, hide])
    assert.equal(actions.classes.has('rudonium-legacy-window-commands'), false)
    assert.equal(footer.hidden, true)
})

test('running and docked windows do not acquire a second exit or trigger a write', async () => {
    const f = await setup(), { contentEl, modalEl } = f.modal
    const progress = contentEl.createEl('progress')
    f.tick()
    const footer = modalEl.querySelector('.rudonium-shell-footer')
    assert.equal(footer.hidden, true)
    progress.hidden = true
    const writing = contentEl.createEl('button', { cls: 'mod-cta', text: 'Добавить в файл' })
    writing.disabled = true
    f.tick()
    assert.equal(footer.hidden, true)
    writing.disabled = false
    f.tick()
    assert.equal(footer.hidden, false)
    const dock = new f.El('div')
    dock.appendChild(contentEl)
    f.tick()
    assert.equal(f.disconnected(), true)
    assert.equal(dock.querySelector('.rudonium-shell-footer'), undefined)
    assert.equal(contentEl.hasAttribute('aria-modal'), false)
    assert.equal(contentEl.hasAttribute('role'), false)
    assert.equal(contentEl.handlers.has('keydown'), false)
    assert.equal(f.closed(), 0)
})

test('a report restored from a closed tab resumes its original commands once per return', async () => {
    const f = await setup(), { modalEl, contentEl } = f.modal
    const draft = contentEl.createEl('textarea')
    draft.value = 'Сохранённый в форме черновик'
    const footer = contentEl.createDiv({ cls: 'rudonium-dialog-footer' })
    const exit = footer.createEl('button', { text: 'Скрыть', attr: { 'data-rudonium-close-action': 'true' } })
    const expand = modalEl.querySelector('.anki-modal-size')
    expand.onclick()
    contentEl.scrollTop = 73
    contentEl.scrollLeft = 5
    f.tick()
    assert.equal(f.cross.attrs['aria-label'], 'Скрыть')
    const dock = f.document.body.createDiv()
    for (const [i, label] of ['Вернуться к аудиту', 'Готово'].entries()) {
        dock.appendChild(contentEl)
        f.tick()
        f.resume()
        assert.equal(f.observations(), i + 1)
        exit.setText(label)
        f.tick()
        assert.notEqual(f.cross.attrs['aria-label'], label)
        modalEl.appendChild(contentEl)
        draft.focus()
        f.resume(); f.resume(); f.tick()
        assert.equal(f.observations(), i + 2)
        assert.equal(f.cross.attrs['aria-label'], label)
        assert.equal(f.document.activeElement, draft)
    }
    assert.equal(draft.value, 'Сохранённый в форме черновик')
    assert.equal(contentEl.scrollTop, 73)
    assert.equal(contentEl.scrollLeft, 5)
    assert.equal(expand.attrs['aria-pressed'], 'true')
    assert.equal(modalEl.querySelectorAll('.anki-modal-size').length, 1)
    assert.equal(modalEl.querySelectorAll('.rudonium-shell-footer').length, 1)
    assert.equal(f.closed(), 0)
})

test('dirty legacy profile name confirms cancel and Escape, preserves edits and coalesces repeated exits', async () => {
    let prompts = 0, answer
    const f = await setup({ openDialogConfirmation(_app, _t, options) {
        ++prompts
        assert.equal(options.cancel, 'Продолжить редактирование')
        assert.equal(options.destructive, true)
        return new Promise(resolve => { answer = resolve })
    } })
    const { contentEl, titleEl } = f.modal
    titleEl.textContent = 'Новый профиль папок'
    const name = contentEl.createEl('input', { cls: 'rudonium-sync-profiles-name' })
    name.value = 'Исходный'
    const actions = contentEl.createDiv({ cls: 'modal-button-container' })
    const save = actions.createEl('button', { text: 'Сохранить профиль', cls: 'mod-cta' })
    const cancel = actions.createEl('button', { text: 'Отмена' })
    let dismissed = 0
    cancel.onclick = () => { ++dismissed }
    save.onclick = () => { assert.fail('guard must not save') }
    f.tick()
    assert.equal(name.emit('keydown', { key: 'Escape' }), true)
    name.value = 'Новый'; name.emit('input')
    name.value = 'Исходный'; name.emit('input')
    assert.equal(name.emit('keydown', { key: 'Escape' }), true)
    assert.equal(prompts, 0)
    name.value = 'Новый'; name.emit('input')
    save.disabled = true // validation can disable Save while the draft is still non-empty
    name.setAttribute('role', 'combobox')
    name.setAttribute('aria-expanded', 'true')
    assert.equal(name.emit('keydown', { key: 'Escape' }), true)
    assert.equal(prompts, 0)
    name.setAttribute('aria-expanded', 'false')
    assert.equal(name.emit('keydown', { key: 'Escape', isComposing: true }), true)
    assert.equal(name.emit('keydown', { key: 'Enter' }), true)
    const select = contentEl.createEl('select')
    select.pickerOpen = true
    assert.equal(select.emit('keydown', { key: 'Escape' }), true)
    assert.equal(prompts, 0)
    select.pickerOpen = false
    assert.equal(select.emit('keydown', { key: 'Escape' }), false)
    cancel.click()
    assert.equal(prompts, 1)
    assert.equal(dismissed, 0)
    answer(false)
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(name.value, 'Новый')
    assert.equal(f.document.activeElement, name)
    cancel.click()
    assert.equal(prompts, 2)
    answer(true)
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(dismissed, 1)
    assert.equal(f.closed(), 0)
})

test('one native cross follows an explicitly declared safe command through rerenders and never invokes it', async () => {
    const f = await setup(), { contentEl, modalEl, titleEl } = f.modal
    titleEl.setText('Отчёт экспорта')
    const actions = contentEl.createDiv({ cls: 'rudonium-dialog-footer' })
    const stop = actions.createEl('button', { text: 'Остановить экспорт' })
    const hide = actions.createEl('button', { text: 'Скрыть', attr: { 'data-rudonium-close-action': 'true' } })
    hide.onclick = stop.onclick = () => assert.fail('refresh must not run a command')
    f.tick()
    assert.equal(modalEl.attrs.role, 'dialog')
    assert.equal(modalEl.attrs['aria-modal'], 'true')
    assert.ok(titleEl.id)
    assert.equal(modalEl.attrs['aria-labelledby'], titleEl.id)
    assert.equal(f.cross.attrs['aria-label'], 'Скрыть')
    assert.equal(f.cross.hasAttribute('title'), false)
    hide.setText('Вернуться к аудиту')
    f.tick()
    assert.equal(f.cross.attrs['aria-label'], 'Вернуться к аудиту')
    hide.hidden = true
    f.tick()
    assert.equal(f.cross.attrs['aria-label'], 'Закрыть')
    f.cross.setAttribute('aria-label', 'Остановить синхронизацию')
    f.tick(); f.tick()
    assert.equal(f.cross.attrs['aria-label'], 'Остановить синхронизацию')
    assert.equal(modalEl.querySelectorAll('.modal-close-button').length, 1)
    assert.equal(f.closed(), 0)
})

test('host alert-dialog naming survives and nested record commands and process controls keep their order', async () => {
    const f = await setup({}, fx => {
        const container = fx.document.body.createDiv({ attr: { role: 'alertdialog', 'aria-label': 'Host title' } })
        container.appendChild(fx.modal.modalEl)
        fx.modal.containerEl = container
    })
    const { modalEl, titleEl, contentEl, containerEl } = f.modal
    titleEl.setText('Этап')
    const nested = contentEl.createDiv().createDiv({ cls: 'modal-button-container' })
    const nestedExit = nested.createEl('button', { text: 'Закрыть' })
    const record = nested.createEl('button', { text: 'Править запись' })
    f.tick()
    assert.equal(containerEl.attrs.role, 'alertdialog')
    assert.equal(containerEl.attrs['aria-label'], 'Host title')
    assert.equal(modalEl.hasAttribute('role'), false)
    assert.equal(containerEl.hasAttribute('aria-labelledby'), false)
    assert.deepEqual(nested.children, [nestedExit, record])
    assert.equal(nested.classes.has('rudonium-legacy-window-commands'), false)
    const running = contentEl.createDiv({ cls: 'modal-button-container' })
    const stop = running.createEl('button', { text: 'Остановить после текущего пакета' })
    const log = running.createEl('button', { text: 'Показать журнал' })
    f.tick()
    assert.deepEqual(running.children, [stop, log])
    assert.equal(f.cross.attrs['aria-label'], 'Закрыть')
})

test('legacy export rules ignore search and programmatic close; teardown of owner closes only its pending prompt', async () => {
    let prompts = 0, aborted = false
    const f = await setup({ openDialogConfirmation(_app, _t, options) {
        ++prompts
        return new Promise(resolve => options.signal.addEventListener('abort', () => { aborted = true; resolve(false) }, { once: true }))
    } })
    const { modalEl, contentEl, titleEl } = f.modal
    titleEl.textContent = 'Правила экспорта · Test'
    const search = contentEl.createEl('input', { attr: { type: 'search' } })
    const note = contentEl.createEl('input', { attr: { type: 'text' } })
    note.value = 'A'
    const controls = contentEl.createDiv({ cls: 'modal-button-container' })
    const save = controls.createEl('button', { text: 'Сохранить правила', cls: 'mod-cta' })
    f.tick()
    search.value = 'filter'; search.emit('input')
    assert.equal(search.emit('keydown', { key: 'Escape' }), true)
    note.value = 'B'; note.emit('input')
    save.onclick = () => f.modal.close()
    save.click()
    assert.equal(f.closed(), 1)
    assert.equal(prompts, 0)
    assert.equal(f.cross.emit('click'), false)
    assert.equal(prompts, 1)
    f.document.body.children = f.document.body.children.filter(node => node !== modalEl)
    f.tick()
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(aborted, true)
    assert.equal(f.closed(), 1)
    assert.equal(note.value, 'B')
})

test('cancelling a confirmation returns lost focus to its owner without stealing focus from the next step', async () => {
    const f = fixture()
    const trigger = f.modal.contentEl.createEl('button')
    const other = f.modal.contentEl.createEl('input')
    let active
    class Modal {
        constructor() {
            this.modalEl = f.document.body.createDiv()
            this.titleEl = this.modalEl.createDiv()
            this.contentEl = this.modalEl.createDiv()
        }
        open() { active = this; this.onOpen() }
        close() { this.onClose(); f.document.body.focus() }
    }
    const { 'dialog-confirmation-core': { openDialogConfirmation } } = await load(['dialog-confirmation-core'], { Modal })
    const ask = () => openDialogConfirmation({}, (_en, ru) => ru, {
        title: 'Выйти?', message: 'Введённый текст будет потерян.',
        accept: 'Не сохранять', cancel: 'Продолжить редактирование', destructive: true,
    }, () => {})
    trigger.focus()
    let result = ask()
    assert.equal(f.document.activeElement.textContent, 'Продолжить редактирование')
    active.close()
    assert.equal(await result, false)
    assert.equal(f.document.activeElement, trigger)

    result = ask(); active.close(); other.focus()
    assert.equal(await result, false)
    assert.equal(f.document.activeElement, other)

    result = ask(); active.close()
    f.modal.contentEl.empty()
    assert.equal(await result, false)
    assert.equal(f.document.activeElement, f.document.body)
})
