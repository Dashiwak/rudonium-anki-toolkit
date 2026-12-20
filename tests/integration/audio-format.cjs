// SPDX-License-Identifier: GPL-3.0-only
// Run the actual field converter and Marked renderer. Syntax highlighting itself
// is outside the scope of audio detection, so code blocks use a literal highlighter.
const assert = require('node:assert/strict')
const { test } = require('node:test')
const fs = require('node:fs')
const overlay = require('../../Build/overlay-source.cjs')
const { load } = require('../benchmark/migration-modules.cjs')

async function fixture() {
    const { Marked, Renderer } = require('marked')
    const renderer = fs.readFileSync(overlay.file('anki-markdown-renderer.ts'), 'utf8')
        .replace("import hljs from 'highlight.js'", "const hljs = { getLanguage: () => false, highlightAuto: value => ({ value }) }")
    return load(['format', 'constants', 'markdown-pipeline', 'anki-markdown-renderer', 'audio-field', 'audio-utils'],
        { Marked, Renderer }, { 'anki-markdown-renderer': renderer })
}

const original = '![[Audio/secret.mp3]]'
const cache = { embeds: [{ original, link: 'Audio/secret.mp3' }] }

test('private comments, code, math, escaped examples and ordinary links cannot enqueue a sound even with cached embeds', async () => {
    const { format, 'audio-utils': audio } = await fixture()
    for (const raw of [
        '<!-- ' + original + ' -->', '%% ' + original + ' %%', '%%\n' + original + '\n%%', '<!--\n' + original,
        '<code>' + original + '</code>', '<PRE>\n' + original + '\n</PRE>', '<i title="' + original + '">demo</i>',
        '\x60' + original + '\x60', '~~~md\n' + original + '\n~~~', '\x60\x60\x60\n' + original, '    ' + original,
        '$' + original + '$', '$$\n' + original + '\n$$', '\\(' + original + '\\)', '\\[' + original + '\\]',
        '\\' + original, '[[Audio/secret.mp3]]', '[play](Audio/secret.mp3)', '![](https://example.test/secret.mp3)'
    ]) {
        const f = new format.FormatConverter(cache, 'Vault')
        assert.equal(audio.audioRefs(raw).length, 0, raw)
        assert.doesNotMatch(f.format(raw, false, false), /\[sound:/, raw)
        assert.deepEqual([...f.detectedMedia], [], raw)
    }
})

test('literal and real occurrences are distinguished by offset for both one-way and two-way conversions', async () => {
    const { format, 'audio-field': field } = await fixture()
    const f = new format.FormatConverter(cache, 'Vault')
    const input = [original, '\\' + original, '\x60' + original + '\x60', '<!--' + original + '-->', original].join(' ')
    const output = f.format(input, false, false)
    assert.equal(output.match(/\[sound:secret.mp3\]/g).length, 2)
    assert.deepEqual([...f.detectedMedia], ['Audio/secret.mp3'])
    assert.equal(field.writeAudioText(input, v => v).match(/\[sound:secret.mp3\]/g).length, 2)
    const mixed = '%%' + original + '%% ' + original
    assert.equal(f.getAndFormatMedias(mixed), '%%' + original + '%% [sound:secret.mp3]')
    assert.equal(f.format('\\\\' + original, false, false), '\\[sound:secret.mp3]')
})

test('fresh edits work without metadata and keep filenames exact through Markdown, cloze and math processing', async () => {
    const { format, 'audio-utils': audio } = await fixture()
    const f = new format.FormatConverter({}, 'Vault')
    for (const extension of audio.audioExtensions) {
        const name = 'Пример $B$ ... (2)' + extension.toUpperCase()
        const text = 'RudoniumAudioEmbed0X ![[Audio/' + name + '|Читать]]'
        assert.equal(f.format(text, true, true), 'RudoniumAudioEmbed0X [sound:' + name + ']')
        assert.ok(f.detectedMedia.has('Audio/' + name))
    }
    assert.equal(f.format('![sound](Audio/%D0%94%201.mp3) ![](<Audio/2 (1).wav>)', false, false), '[sound:Д 1.mp3] [sound:2 (1).wav]')
    assert.equal(f.format('{Haus} ![[Audio/Haus.opus]]', true, true), '{{c1::Haus}} [sound:Haus.opus]')
})

test('all paths use the same safe segment policy including byte limits and traversal', async () => {
    const { format, 'audio-field': fields, 'audio-utils': audio } = await fixture()
    for (const link of ['../A.mp3', './A.mp3', 'A\\B.mp3', 'A/.private/B.mp3', '/A.mp3', 'A/CON.mp3',
        'A/%2e%2e/B.mp3', 'a:secret.mp3', 'x&y.mp3', 'A#B.mp3', 'a==b.mp3', 'я'.repeat(119) + '.mp3']) {
        const markup = '![[' + link + ']]'
        assert.equal(fields.safePath(link), false, link)
        assert.equal(audio.safeAudioPath(link), false, link)
        assert.equal(fields.audioRefs(markup).length, 0, link)
        const f = new format.FormatConverter({ embeds: [{ original: markup, link: 'A.mp3' }] }, 'Vault')
        assert.doesNotMatch(f.format(markup, false, false), /\[sound:/)
        assert.deepEqual([...f.detectedMedia], [])
    }
    assert.equal(fields.safeName('я'.repeat(118) + '.mp3'), true)
    assert.equal(fields.safeName('folder/A.mp3'), false)
    assert.equal(audio.audioRefs('![](%2e%2e/A.mp3)').length, 0)
})

test('images and text-only fields still use the standard renderer', async () => {
    const { format } = await fixture()
    const f = new format.FormatConverter({ embeds: [{ original: '![[tree.png]]', link: 'tree.png', displayText: 'Tree' }] }, 'Vault')
    assert.equal(f.format('**Tree**', false, false), '<strong>Tree</strong>')
    assert.deepEqual([...f.detectedMedia], [])
    assert.match(f.format('![[tree.png]]', false, false), /<img src="tree.png" alt="Tree">/)
    assert.deepEqual([...f.detectedMedia], ['tree.png'])
})
