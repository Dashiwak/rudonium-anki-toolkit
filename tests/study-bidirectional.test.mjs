// SPDX-License-Identifier: GPL-3.0-only
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import overlay from '../Build/overlay-source.cjs'
import { loadSync } from './benchmark/load-sync.mjs'
import vmModules from './benchmark/migration-modules.cjs'
import { useHost } from './benchmark/host.mjs'

globalThis.require = createRequire(import.meta.url)
const { 'study-rules': { studyExpression, readStudyRow, studyRule } } = await vmModules.load(['study-rules'], {})
const id = 1750000000001
async function fixture(t, options) {
    const runtime = await loadSync(overlay.directory); t.after(runtime.dispose)
    const { names, body, values, rule } = options
    const optionsForRow = studyRule(rule)
    const [question, answer] = names.map(name => '{{' + name + '}}')
    const templates = { Card: { Front: question, Back: '{{FrontSide}}<hr>' + answer } }
    if (optionsForRow.kind === 'reverse') templates.Card2 = { Front: answer, Back: question }
    if (optionsForRow.kind === 'cloze') {
        const cloze = '{{cloze:' + names[0] + '}}'
        templates.Card = { Front: cloze, Back: cloze + '<br>' + answer }
    }
    if (optionsForRow.kind === 'image') {
        const io = '<div id="image-occlusion-container">{{cloze:' + names[0] + '}}' + answer + '</div>'
        templates.Card = { Front: io, Back: '{{FrontSide}}' }
    }
    const file = { path: 'Dictionary.md', text: '## City\r\n' + body + '\r\n<!--ID: ' + id + ' -->\r\n\r\nDraft',
        stat: { ctime: 1, mtime: 1, size: 1 } }
    const notes = { modelName: 'Basic', noteId: id, tags: [], cards: [id + 60], fields: Object.fromEntries(names.map((key, index) =>
        [key, { order: index, value: values[index] }])) }
    let onModify
    function edit(text) { file.text = text; file.stat.size = Buffer.byteLength(text); file.stat.mtime++; onModify?.(file) }
    const store = new Map()
    const host = { plain: true, runtime, capturedFields: names, metrics: { parses: 0, regexpFiles: 0 },
        templates, modelId: 836001, expressions: { Basic: rule }, notices: [], dialog: null, requests: [], writes: [], fail: false, trash: false,
        backup: async () => file.text,
        request: async (action, params) => {
            host.requests.push(action)
            if (action === 'getActiveProfile') return 'QA'
            if (action === 'guiSelectedNotes') return []
            if (action === 'modelFieldNames') return [...plugin.fields_dict[params.modelName]]
            if (action === 'modelNamesAndIds') return { Basic: host.modelId, Other: 999777 }
            if (action === 'modelTemplates') return params.modelName === 'Basic' ? host.templates : {
                One: { Front: '{{Front}}', Back: '{{Back}}' }, Two: { Front: '{{Back}}', Back: '{{Front}}' } }
            if (action === 'notesInfo') return structuredClone(params.notes.map(key => key === id && !host.trash ? notes : {}))
            if (action === 'findNotes') return host.trash ? [] : [id]
            if (action === 'areSuspended') return params.cards.map(() => false)
            if (action === 'multi') return Promise.all(params.actions.map(async op => ({ result: await host.request(op.action, op.params), error: null })))
            if (action === 'updateNoteFields') {
                host.writes.push(params.note)
                for (const [name, value] of Object.entries(params.note.fields)) notes.fields[name].value = value
                return null
            }
            throw Error(action)
        } }
    const leaves = []
    const media = { path: 'media/Дом.png', stat: { ctime: 1, mtime: 1, size: 125 } }
    const plugin = { manifest: { id: 'rudonium' }, app: { vault: { configDir: '.obsidian', getName: () => 'QA',
        getMarkdownFiles: () => [file], getAbstractFileByPath: path => path === file.path ? file : null,
        read: async () => file.text, process: async (_, cb) => { if (host.fail) throw Error('simulated disk full'); edit(cb(file.text)) },
        on(name, fn) { if (name === 'modify') onModify = fn },
        adapter: { exists: async path => store.has(path), read: async path => store.get(path), write: async (path, v) => { store.set(path, v) } } },
        workspace: { getActiveFile: () => file, getLeavesOfType: () => leaves, on() {}, onLayoutReady(cb) { cb() } },
        metadataCache: { getCache: () => null, getFirstLinkpathDest: source => source === media.path ? media : null } }, addCommand() {}, registerEvent() {}, registerView() {}, register() {},
        settings: { BIDIRECTIONAL_SYNC: true, REQUIRE_ANKI_PROFILE: true, EXPECTED_ANKI_PROFILE: 'QA', SKIP_SYNC_ERRORS: true,
            ACTIVE_SETUP_PROFILE: 'QA', STUDY_BINDINGS: { Basic: { id: host.modelId, kind: optionsForRow.kind, fields: [...names] } },
            AFTER_DELETE_MODE: 'remove', Syntax: {}, CUSTOM_REGEXPS: host.expressions, Defaults: { Deck: 'Knowledge' } },
        fields_dict: { Basic: names } }
    const preview = async () => {
        useHost(host); host.dialog = null
        await runtime.previewBidirectionalSync(plugin, { currentOnly: true })
        assert.ok(host.dialog, host.notices.join('\n'))
        return host.dialog
    }
    // The test boundary renders the image embed like Anki's Markdown renderer.
    // The sync planner, custom regex worker, local scans and recovery state are production code.
    host.decorateRegexNote = note => {
        const [q, a] = names.map(name => note.fields[name])
        const line = ['basic', 'reverse'].includes(optionsForRow.kind) ? q + ' ' + optionsForRow.separator + ' ' + a :
            optionsForRow.kind === 'image' ? '@image ' + q + ' ' + a :
            (optionsForRow.curly ? '@cloze ' : '') + q + (a ? ' || ' + a : '')
        const [front, back] = readStudyRow(optionsForRow, line)
        note.fields[names[0]] = front
        note.fields[names[1]] = optionsForRow.kind === 'image' ?
            '<img src="' + back.slice(3, -2).split('/').pop() + '" alt="Дом.png">' : back
    }
    const start = await preview()
    assert.ok(start.preview.canApply, JSON.stringify(start.preview))
    assert.deepEqual(start.preview.rows.flatMap(row => row.issues ?? []), [])
    await start.apply(new Map())
    return { file, edit, fields: notes.fields, host, plugin, preview, media }
}

const text = '{{c1::Вена}} — столица {{c2::Австрии::страна}}.'
const cloze = { names: ['Текст', 'Подсказка'], body: text, values: [text, ''], rule: studyExpression('cloze') }
const masks = '{{c1::image-occlusion:rect:left=.1:top=.2:width=.3:height=.4}} {{c2::image-occlusion:rect:left=.6:top=.2:width=.2:height=.1}}'
const image = { names: ['Маски', 'Фото', 'Заголовок', 'Примечание'], body: '@image ' + masks + ' ![[media/Дом.png]]',
    values: [masks.replace('}} {{', '}}<br>{{'), '<img src="Дом.png">', 'Только Anki', 'Комментарий'], rule: studyExpression('image') }

async function apply(h) {
    const next = await h.preview()
    assert.ok(next.preview.canApply, JSON.stringify(next.preview))
    assert.deepEqual(next.preview.rows.flatMap(row => row.issues ?? []), [], JSON.stringify(next.preview))
    await next.apply(new Map())
}
async function settled(h) {
    const next = await h.preview()
    assert.equal(next.preview.canApply, false, JSON.stringify(next.preview))
    assert.deepEqual(next.preview.rows.flatMap(row => row.issues ?? []), [], JSON.stringify(next.preview))
}
test('Cloze merges two directions, inserts and clears the optional field and leaves the ID and CRLF intact', async t => {
    const h = await fixture(t, cloze)
    const source = h.file.text
    h.edit(source.replace('Вена', 'Вена!'))
    h.fields.Подсказка.value = 'Пример'
    await apply(h)
    assert.equal(h.file.text, source.replace(text, text.replace('Вена', 'Вена!') + ' || Пример'))
    assert.deepEqual(h.host.writes.map(write => write.fields), [{ Текст: text.replace('Вена', 'Вена!') }])
    h.fields.Подсказка.value = '<br>'
    h.fields.Текст.value = text
    await apply(h)
    assert.equal(h.file.text, source)
    await settled(h)
})

test('Aliases keep their source until an Anki edit is explicitly selected in a conflict', async t => {
    const body = '@cloze {Вена} — столица ==Австрии::страна==.'
    const h = await fixture(t, { ...cloze, body, rule: studyExpression('cloze', { curly: true, highlights: true }) })
    assert.equal(h.file.text.split('\r\n')[1], body)
    h.edit(h.file.text.replace('Вена', 'Локально'))
    h.fields.Текст.value = text.replace('Вена', 'Удалённо')
    const conflict = await h.preview()
    const change = conflict.preview.rows.flatMap(row => row.changes).find(item => item.decision === 'conflict')
    assert.ok(change, JSON.stringify(conflict.preview))
    assert.equal(conflict.preview.rows[0].caption, 'Локально — столица Австрии.')
    await conflict.apply(new Map())
    assert.ok(h.file.text.includes('Локально'))
    await (await h.preview()).apply(new Map([[change.key, 'anki']]))
    assert.equal(h.file.text.split('\r\n')[1], '@cloze ' + h.fields.Текст.value)
    await settled(h)
})

test('Image Occlusion synchronizes geometry, preserving embeds, extra fields and existing card identifiers', async t => {
    const h = await fixture(t, image)
    const source = h.file.text
    const remote = masks.replace('left=.1', 'left=.15')
    h.fields.Маски.value = remote
    const plan = await h.preview()
    assert.equal(plan.preview.rows[0].caption, 'Дом.png')
    await plan.apply(new Map())
    assert.equal(h.file.text, source.replace(masks, remote))
    h.edit(source)
    await apply(h)
    assert.deepEqual(h.host.writes.map(w => w.fields), [{ Маски: masks }])
    assert.deepEqual(Object.values(h.fields).slice(1).map(f => f.value), image.values.slice(1))
    await settled(h)
})

test('Image mismatch, unsupported HTML and changes in ordinal IDs require review without writing either side', async t => {
    for (const [options, name, value] of [
        [image, 'Фото', '<img src="other.png">'],
        [image, 'Фото', '<img src="https://example.com/Дом.png">'],
        [image, 'Маски', masks.replace('c2::', 'c5::')],
        [image, 'Маски', masks.replace('rect:', 'triangle:')],
        [cloze, 'Текст', text.replace('c2::', 'c3::')],
        [cloze, 'Текст', '<i>' + text + '</i>'],
    ]) {
        const h = await fixture(t, options)
        const source = h.file.text
        h.fields[name].value = value
        const review = await h.preview()
        assert.ok(review.preview.rows.some(row => row.issues?.length), JSON.stringify(review.preview))
        assert.equal(review.preview.canApply, false)
        await review.apply(new Map())
        assert.equal(h.file.text, source)
        assert.deepEqual(h.host.writes, [])
    }
})
test('A replacement image invalidates an open preview even when the file name is unchanged', async t => {
    const h = await fixture(t, image)
    h.edit(h.file.text.replace('left=.1', 'left=.15'))
    const ready = await h.preview()
    assert.ok(ready.preview.canApply, JSON.stringify(ready.preview))
    h.media.stat.mtime++
    await assert.rejects(ready.apply(new Map()))
    assert.deepEqual(h.host.writes, [])
    h.edit(h.file.text.replace('media/Дом.png', 'two/Дом.png'))
    h.media.path = 'two/Дом.png'
    const review = await h.preview()
    assert.equal(review.preview.canApply, false, JSON.stringify(review.preview))
    assert.ok(review.preview.rows.some(row => row.issues?.length))
})
test('Study pair rules sync renamed fields independently, including a custom separator', async t => {
    for (const [kind, separator] of [['basic','::'], ['reverse',':::'], ['reverse','<=>']]) {
        const rule = studyExpression(kind, { separator })
        const h = await fixture(t, { rule, body: 'Город ' + separator + ' Вена', names: ['Вопрос', 'Ответ'], values: ['Город', 'Вена'] })
        h.edit(h.file.text.replace('Вена', 'Прага'))
        h.fields.Вопрос.value = 'Столица'
        await apply(h)
        assert.equal(h.file.text.split('\r\n')[1], 'Столица ' + separator + ' Прага')
        assert.deepEqual(h.host.writes.map(w => w.fields), [{ Ответ: 'Прага' }])
        await settled(h)
    }
})
test('Pinned Basic rechecks the model ID, field order and template before Apply', async t => {
    const h = await fixture(t, { rule: studyExpression('basic'), body: 'City :: Vienna', names: ['Front', 'Back'], values: ['City', 'Vienna'] })
    h.edit(h.file.text.replace('Vienna', 'Prague'))
    h.fields.Front.value = 'Capital'
    const source = h.file.text
    for (const change of ['id', 'templates', 'fields']) {
        h.host.requests.length = 0
        const plan = await h.preview()
        assert.ok(plan.preview.canApply, JSON.stringify(plan.preview))
        const counts = () => ['modelNamesAndIds', 'modelFieldNames', 'modelTemplates'].map(a => h.host.requests.filter(k => k === a).length)
        assert.deepEqual(counts(), [1, 1, 1])
        if (change === 'id') h.host.modelId++
        if (change === 'templates') h.host.templates.Card2 = { Front: '{{Back}}', Back: '{{Front}}' }
        if (change === 'fields') h.plugin.fields_dict.Basic.reverse()
        await assert.rejects(plan.apply(new Map()), /Basic/u)
        if (change !== 'fields') assert.deepEqual(counts(), [2, 2, 2])
        if (change === 'id') h.host.modelId--
        if (change === 'templates') delete h.host.templates.Card2
        if (change === 'fields') h.plugin.fields_dict.Basic.reverse()
        assert.equal(h.file.text, source)
        assert.deepEqual(h.host.writes, [])
    }
    await apply(h)
    assert.equal(h.file.text, source.replace('City ::', 'Capital ::'))
    assert.deepEqual(h.host.writes.map(w => w.fields), [{ Back: 'Prague' }])
    await settled(h)
})

test('Imported answer cannot introduce a competing :: rule into a ::: note', async t => {
    const h = await fixture(t, { rule: studyExpression('reverse'), body: 'City ::: Vienna', names: ['Front', 'Back'], values: ['City', 'Vienna'] })
    const source = h.file.text
    for (const bad of ['Vienna :: Wien', 'Vienna::Wien', 'Vienna ::: Wien']) {
        h.fields.Back.value = bad
        const plan = await h.preview()
        assert.equal(plan.preview.canApply, false, JSON.stringify(plan.preview))
        assert.ok(plan.preview.rows.some(row => row.issues?.length))
        await plan.apply(new Map())
        assert.equal(h.file.text, source)
        assert.deepEqual(h.host.writes, [])
    }
})
test('Two recognized row formats block a linked ID in either order, including ambiguity created by an incoming answer', async t => {
    for (const alternate of [studyExpression('reverse', { separator: '!!' }), '^(.+) !! (.+)$']) {
        for (const first of [true, false]) {
            const rule = studyExpression('basic', { separator: '=>' })
            const h = await fixture(t, { rule, body: 'City => Vienna', names: ['Front', 'Back'], values: ['City', 'Vienna'] })
            h.plugin.fields_dict.Other = ['Front', 'Back']
            h.host.expressions = h.plugin.settings.CUSTOM_REGEXPS = first ? { Basic: rule, Other: alternate } : { Other: alternate, Basic: rule }
            h.fields.Back.value = 'Vienna !! Wien'
            const source = h.file.text
            const incoming = await h.preview()
            assert.equal(incoming.preview.canApply, false, JSON.stringify(incoming.preview))
            assert.ok(incoming.preview.rows.some(row => row.issues?.length))
            await incoming.apply(new Map())
            assert.equal(h.file.text, source)
            h.edit(source.replace('Vienna', 'Vienna !! Wien'))
            h.fields.Back.value = 'Vienna'
            const outbound = await h.preview()
            assert.equal(outbound.preview.canApply, false, JSON.stringify(outbound.preview))
            assert.ok(outbound.preview.rows.some(row => row.issues?.some(message => message.includes('Basic') && message.includes('Other'))))
            await outbound.apply(new Map())
            assert.deepEqual(h.host.writes, [])
        }
    }
})
test('A duplicated separator or model ID introduced after preview cannot write to Anki or Obsidian', async t => {
    const h = await fixture(t, { rule: studyExpression('basic'), body: 'City :: Vienna', names: ['Front', 'Back'], values: ['City', 'Vienna'] })
    h.edit(h.file.text.replace('Vienna', 'Prague'))
    h.fields.Front.value = 'Capital'
    const source = h.file.text
    for (const clash of ['separator', 'id']) {
        const ready = await h.preview()
        assert.ok(ready.preview.canApply)
        h.host.expressions.Other = studyExpression('reverse', { separator: clash === 'separator' ? '::' : ':::' })
        h.plugin.settings.STUDY_BINDINGS.Other = { kind: 'reverse', id: clash === 'id' ? h.host.modelId : 999777, fields: ['Front', 'Back'] }
        await assert.rejects(ready.apply(new Map()), /Other/u)
        assert.deepEqual(h.host.writes, [])
        assert.equal(h.file.text, source)
        delete h.host.expressions.Other
        delete h.plugin.settings.STUDY_BINDINGS.Other
    }
})
test('A mixed :: and ::: row cannot fall through to another literal reader', async t => {
    const h = await fixture(t, { rule: studyExpression('basic'), body: 'City :: Vienna', names: ['Front', 'Back'], values: ['City', 'Vienna'] })
    h.host.expressions.Other = '^(.+) ::: (.+)$'
    h.plugin.fields_dict.Other = ['Front', 'Back']
    h.edit(h.file.text.replace('Vienna', 'Vienna ::: Wien'))
    const ready = await h.preview()
    assert.equal(ready.preview.canApply, false)
    assert.ok(ready.preview.rows.some(row => row.issues?.some(message => message.includes(':::'))), JSON.stringify(ready.preview))
    await ready.apply(new Map())
    assert.deepEqual(h.host.writes, [])
})
