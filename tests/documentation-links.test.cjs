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

test('both error guides use the same issue numbers and names as the plugin', async () => {
    const { load } = require('./benchmark/migration-modules.cjs')
    const modules = await load(['sync-outcome'], {})
    const { issueKinds, issuePrimaryLabel, issueReviewLabel, issueCode, recordIssueKinds } = modules['sync-outcome']
    const entries = Array.from(recordIssueKinds, kind => issueKinds[kind])
    for (const [language, index] of [['en', 0], ['ru', 1]]) {
        const name = 'docs/' + language + '/sync-errors.md'
        const guide = readFileSync(path.join(root, name), 'utf8')
        const rows = guide.split('\n').filter(line => /^\| \d+ \|/u.test(line)).map(line => line.split('|').slice(1, -1).map(cell => cell.trim()))
        assert.deepEqual(rows.slice(0, entries.length).map(row => row[0] + '. ' + row[1]), entries.map(labels => labels[index]), name)
        const translate = (en, ru) => index === 0 ? en : ru
        const actions = Array.from(recordIssueKinds).map(kind => [String(issueCode(kind)), '**' + issuePrimaryLabel(kind, translate) + '**',
            '**' + issueReviewLabel(kind, translate) + '**' + (kind === 'marker' ? ', **' + translate(
                'Remove all unlinked ID markers in this file', 'Убрать все непривязанные маркеры ID в этом файле') + '**, **' + translate(
                'Remove all unlinked ID markers in this sync', 'Убрать все непривязанные маркеры ID в этой синхронизации') + '**' : '')])
        assert.deepEqual(rows.slice(entries.length).map(row => row.slice(0, 3)), actions, name)
        assert.ok(readFileSync(path.join(root, 'docs/README.md'), 'utf8').includes('?file=' + name))
    }
})
