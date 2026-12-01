// SPDX-License-Identifier: GPL-3.0-only
const test = require('node:test')
const assert = require('node:assert/strict')
const { load } = require('./benchmark/migration-modules.cjs')

const link = '<a href="obsidian://open?vault=EnDic26&file=bbc2026_03_25%2B">bbc2026_03_25+</a>'
const escaped = link.replace('&file=', '&amp;file=')
const api = load(['anki-field-value'], {}).then(modules => modules['anki-field-value'])

test('Obsidian link separators and identical context text do not produce field differences', async () => {
    const { sameFieldValue: same } = await api
    assert.ok(same(link, escaped))
    const path = '3 Sources/BBC > Cards > IN EARLY **TRADING**'
    assert.ok(same(path.replaceAll('>', '&gt;'), path))
    assert.ok(same('<p>' + link + ' → A &gt; B</p>', '<p>' + escaped + ' → A > B</p>'))
    assert.ok(same('<a title="> href=x" href=\'obsidian://open?vault=V&amp;file=A\'>A</a>',
        '<a title="> href=x" href=\'obsidian://open?vault=V&file=A\'>A</a>'))
})

test('literal values, address changes, markup and ambiguous HTML stay distinguishable', async () => {
    const { sameFieldValue: same } = await api
    for (const [left, right] of [
        [link, escaped.replace('%2B', '%20')],
        [link, escaped.replace('EnDic26', 'OtherVault')],
        [link, escaped.replace('03_25+</a>', '04_01+</a>')],
        [link, escaped.replace('&amp;', '&amp;amp;')],
        [link, '<strong>' + escaped + '</strong>'],
        ['&lt;br&gt;', '<br>'],
        ['<code>&amp;gt;</code>', '<code>&gt;</code>'],
        ['<img src="first.jpg">', '<img src="second.jpg">'],
        ['[sound:x&gt;y.mp3]', '[sound:x>y.mp3]'],
        ['<style>a:after{content:"&gt;"}</style>', '<style>a:after{content:">"}</style>'],
        ['<!-- &gt; -->', '<!-- > -->'],
        ['<span title=unquoted&gt;>x</span>', '<span title=unquoted>>x</span>'],
        ['<a href="?x&amp;copy;">C</a>', '<a href="?x&copy;">C</a>'],
    ]) assert.equal(same(left, right), false, JSON.stringify([left, right]))
})
