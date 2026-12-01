// SPDX-License-Identifier: GPL-3.0-only
const assert = require('node:assert/strict')
const { test } = require('node:test')
const { load } = require('./benchmark/migration-modules.cjs')

test('checking a cloud folder visits only its subtree and detects files arriving during the read', async () => {
    class TFile {
        constructor(path) {
            this.path = path
            this.extension = path.split('.').at(-1)
            this.stat = { size: 12, ctime: 1, mtime: 1 }
        }
    }
    class TFolder {
        constructor(path, children) { this.path = path; this.children = children }
    }
    class MarkdownView {
        constructor(file) { this.file = file }
        getMode() { return 'source' }
        getViewData() { throw Error('Read an unrelated editor') }
    }
    const note = new TFile('Cloud/Nested/A.md')
    const nested = new TFolder('Cloud/Nested', [note, new TFile('Cloud/Nested/cover.png')])
    const selected = new TFolder('Cloud', [nested])
    const arrived = new TFile('Cloud/New.md')
    const traversed = [], reads = []
    const Vault = { recurseChildren(folder, visitor) {
        traversed.push(folder.path)
        for (const child of folder.children) {
            visitor(child)
            if (child instanceof TFolder) this.recurseChildren(child, visitor)
        }
    } }
    const api = { Vault, TFile, TFolder, MarkdownView, Modal: class {} }
    const modules = await load(['cloud-folder-check'], api)
    const app = {
        workspace: { getLeavesOfType: () => [{ view: new MarkdownView(new TFile('Private/Notes.md')) }] },
        vault: {
            getMarkdownFiles: () => assert.fail('Read the vault-wide file list'),
            getAbstractFileByPath: path => path === 'Cloud' ? selected : null,
            async read(file) { reads.push(file.path); selected.children.push(arrived); return 'sample' },
        },
    }
    const result = await modules['cloud-folder-check'].checkCloudFolder(app, 'Cloud', {
        expectedHash: () => undefined, pathRevision: () => 0, t: en => en,
    })
    assert.deepEqual(reads, [note.path])
    assert.deepEqual(traversed, ['Cloud', 'Cloud/Nested', 'Cloud', 'Cloud/Nested'])
    assert.equal(result.checked, 1)
    assert.equal(result.complete, false)
    assert.equal(result.unavailable[0].path, arrived.path)
})
