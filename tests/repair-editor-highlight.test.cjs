/*! SPDX-License-Identifier: GPL-3.0-only */
const assert = require('node:assert/strict')
const { test } = require('node:test')
const { load } = require('./benchmark/migration-modules.cjs')

const runtime = load(['repair-editor-highlight', 'anki-id-marker'], {}).then(modules => modules['repair-editor-highlight'])
const id = 1715086412053
const marks = chunks => Array.from(chunks).filter(chunk => chunk.marked).map(chunk => chunk.text)

test('ID highlights follow Markdown ownership including CRLF, inline rules, YAML and signed page markers', async () => {
    const { repairIdChunks } = await runtime
    for (const [source, count, syntax] of [
        [['START', 'Basic', 'Front: ' + id, 'Back: Vienna', 'ID: ' + id + ' | 2026-03-19', 'END'].join('\r\n'), 1],
        ['- Q :: A\n<!--ID: ' + id + '-->\n\n```markdown\nID: ' + id + '\n```\n\nID: 99', 1],
        ["---\nanki-page-ID: '" + id + "'\n---\n# Vienna #anki-page\n\n" + id, 1],
        ['# Vienna #anki-page\n\nA capital\n\n<!--ID: ' + id + ' @page-->', 1],
        ['START_CUSTOM [Basic] Front: X END_CUSTOM ID: ' + id, 1,
            { 'Begin Inline Note': 'START_CUSTOM', 'End Inline Note': 'END_CUSTOM' }],
        ['Text ' + id + ' and ID: ' + id + '\n`<!--ID: ' + id + '-->`\n<!--ID: 98-->', 0],
    ]) {
        const chunks = repairIdChunks(source, id, syntax)
        assert.equal(Array.from(chunks, part => part.text).join(''), source)
        assert.deepEqual(marks(chunks), Array(count).fill(String(id)), source)
    }
})

class DomNode {
    constructor(doc, tag) { this.ownerDocument = doc; this.tag = tag; this.children = []; this.attributes = {}; this.events = {} }
    append(...children) {
        for (const child of children) {
            if (child.tag === 'fragment') { this.append(...child.children); continue }
            if (child.parent) child.parent.children = child.parent.children.filter(item => item !== child)
            child.parent = this
            this.children.push(child)
        }
    }
    createEl(tag, options = {}) {
        const node = this.ownerDocument.createElement(tag)
        node.textContent = options.text
        for (const [key, value] of Object.entries(options.attr ?? {})) node.setAttribute(key, value)
        this.append(node)
        return node
    }
    createSpan(options) { return this.createEl('span', options) }
    empty() { this.children = [] }
    insertBefore(child, reference) {
        this.children = this.children.filter(item => item !== child)
        this.children.splice(this.children.indexOf(reference), 0, child)
        child.parent = this
    }
    replaceChildren(fragment) { this.children = []; this.append(fragment) }
    setAttribute(name, value) { this.attributes[name] = value }
    addEventListener(event, listener) { this.events[event] = listener }
}

test('repainting only replaces decorative text, keeping the native input, caret and scroll position', async () => {
    const { repairHighlightEditor } = await runtime
    const doc = { createElement: tag => new DomNode(doc, tag), createDocumentFragment: () => new DomNode(doc, 'fragment'),
        createTextNode: text => Object.assign(new DomNode(doc, '#text'), { textContent: text }) }
    const label = doc.createElement('label')
    const input = doc.createElement('textarea')
    Object.assign(input, { value: '<b>literal</b> field', selectionStart: 2, selectionEnd: 5, scrollTop: 15, scrollLeft: 3 })
    label.append(input)
    const render = repairHighlightEditor(label, input)
    const [[mirror, editor]] = label.children.map(wrapper => wrapper.children)
    assert.equal(editor, input)
    assert.equal(mirror.attributes['aria-hidden'], 'true')
    render([{ text: '<b>literal</b>', marked: true }, { text: ' field', marked: false }])
    assert.equal(mirror.hidden, false)
    assert.deepEqual(mirror.children.map(child => [child.tag, child.textContent]), [['mark', '<b>literal</b>'], ['#text', ' field']])
    assert.deepEqual([input.value, input.selectionStart, input.selectionEnd], ['<b>literal</b> field', 2, 5])
    input.scrollTop = 42
    input.events.scroll()
    assert.deepEqual([mirror.scrollTop, mirror.scrollLeft], [42, 3])
    render([{ text: input.value, marked: false }])
    assert.equal(mirror.hidden, true)
    assert.deepEqual(mirror.children, [])
})
