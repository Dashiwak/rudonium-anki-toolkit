// SPDX-License-Identifier: GPL-3.0-only
const assert = require('node:assert/strict')
const { readFileSync, readdirSync } = require('node:fs')
const path = require('node:path')
const test = require('node:test')

const root = path.resolve(__dirname, '..')
const repository = '/dashiwak/rudonium-anki-toolkit'
const gitflicBlob = 'https://gitflic.ru/project' + repository + '/blob'
const mirror = 'https://github.com' + repository + '/blob/HEAD/'
const documents = new Set(['README.md', 'README.ru.md', 'CHANGELOG.md', 'CONTRIBUTING.md', 'PUBLISHING.md'])
for (const entry of readdirSync(path.join(root, 'docs'), { recursive: true })) {
    if (entry.endsWith('.md')) documents.add('docs/' + entry.split(path.sep).join('/'))
}

test('published documentation links open existing Rudonium guides on GitFlic from either mirror', () => {
    for (const file of documents) {
        const body = readFileSync(path.join(root, file), 'utf8')
            .replace(/^```[^\n]*\n[\s\S]*?^```[^\n]*$/gm, '')
        const targets = [...body.matchAll(/(?<!!)\[[^\]\n]*\]\(([^)\s]+)\)|^ {0,3}\[[^\]\n]+\]:\s*<?([^\s>]+)>?|<a\b[^>]*?\bhref=["']([^"']+)["']/gmi)]
            .map(match => match[1] ?? match[2] ?? match[3])
        if (file === 'README.md' || file === 'README.ru.md') {
            for (const [language, translation] of [['English', 'README.md'], ['Русский', 'README.ru.md']]) {
                const link = '[' + language + '](' + gitflicBlob + '?file=' + translation + ')'
                assert.ok(body.includes(link), file + ' → ' + translation)
            }
        }
        for (const target of targets) {
            if (target.startsWith('#')) continue
            // Resolve relative links as they would open when reading the GitHub mirror.
            const url = new URL(target, mirror + file)
            const context = file + ' → ' + target
            if (url.origin + url.pathname === gitflicBlob) {
                const name = url.searchParams.get('file')
                if (name?.endsWith('.md')) assert.ok(documents.has(name), context)
            }
            if (!['github.com', 'raw.githubusercontent.com'].includes(url.hostname)) continue
            if (!url.pathname.toLowerCase().startsWith(repository + '/')) continue
            const isGuide = /\/docs(?:\/|$)|\/wiki(?:\/|$)|\/(?:README(?:\.ru)?|CHANGELOG|CONTRIBUTING|PUBLISHING)\.md$/i.test(url.pathname)
            assert.ok(!isGuide, context + ' must open on GitFlic')
        }
    }
})
