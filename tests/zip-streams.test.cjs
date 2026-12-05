// SPDX-License-Identifier: GPL-3.0-only
const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')
const { tmpdir } = require('node:os')
const { load } = require('./benchmark/migration-modules.cjs')

test('multi-chunk ZIP write, restore, cancellation and retry for stored and compressed entries', async t => {
    const root = await fs.mkdtemp(path.join(tmpdir(), 'rudonium-zip-streams-'))
    t.after(() => fs.rm(root, { recursive: true, force: true }))
    const vault = path.join(root, 'Vault'), archive = path.join(root, 'Vault.zip')
    const target = path.join(root, 'Restored')
    const markdown = 'Обсидиан и Anki\n'.repeat(40_000)
    const binary = Buffer.alloc(512 * 1024, 0xfd)
    await fs.mkdir(vault)
    await fs.writeFile(path.join(vault, 'Cards.md'), markdown)
    await fs.writeFile(path.join(vault, 'picture.png'), binary)
    let clock = 0
    class Clock extends Date { static now() { return clock += 250 } }
    const { 'vault-backup-zip': zip } = await load(['vault-backup-zip'], {}, {}, { Date: Clock })
    const { files, bytes } = await zip.writeVaultZip(vault, archive)
    assert.equal(files, 2)
    assert.equal(bytes, Buffer.byteLength(markdown) + binary.length)
    assert.ok((await fs.stat(archive)).size < bytes)
    for (const name of ['Cards.md', 'picture.png']) {
        const cancel = new AbortController()
        await assert.rejects(zip.restoreVaultZip(archive, target, progress => {
            if (progress.path === name && progress.phase === 'restore' && progress.bytes) cancel.abort()
        }, { signal: cancel.signal }), { name: 'AbortError' })
        await assert.rejects(fs.stat(target), { code: 'ENOENT' })
    }
    assert.equal((await zip.verifyVaultZip(archive)).files, 2)
    await zip.restoreVaultZip(archive, target)
    assert.equal(await fs.readFile(path.join(target, 'Cards.md'), 'utf8'), markdown)
    assert.deepEqual(await fs.readFile(path.join(target, 'picture.png')), binary)
})

test('vault backup verifies unchanged bytes after a timestamp touch and an atomic same-content save in an open Markdown file', async t => {
    const { utimesSync, writeFileSync, renameSync } = require('node:fs')
    const root = await fs.mkdtemp(path.join(tmpdir(), 'rudonium-open-note-'))
    t.after(() => fs.rm(root, { recursive: true, force: true }))
    const vault = path.join(root, 'vault'), archive = path.join(root, 'backup.zip'), restored = path.join(root, 'restored')
    await fs.mkdir(vault)
    const note = 'Без названия Новая версия.md', file = path.join(vault, note), body = '## Вопрос\nОтвет\n'.repeat(16000)
    await fs.writeFile(file,body)
    const opened = await fs.open(file,'r')
    try {
        let clock = 0, runs = 0, saved = false
        class Clock extends Date { static now() { return clock += 250 } }
        const { 'vault-backup-zip': zip } = await load(['vault-backup-zip'], {}, {}, {Date:Clock})
        await zip.writeVaultZip(vault, archive, progress => {
            if (progress.phase !== 'write') return
            if (progress.path === undefined && progress.files === 0) {
                runs++
                utimesSync(file,1000,1000)
            } else if (progress.path === note && progress.files === 0 && !saved) {
                saved = true
                const temp = path.join(vault,'temp.md')
                writeFileSync(temp,body)
                renameSync(temp,file)
            }
        })
        assert.equal(saved,true)
        assert.equal(runs,1)
        await zip.restoreVaultZip(archive,restored)
        assert.equal(await fs.readFile(path.join(restored,note),'utf8'),body)
    } finally { await opened.close() }
})

test('a concurrent autosave is retried and restores only the complete new Markdown version', async t => {
    const {writeFileSync,utimesSync} = require('node:fs')
    const root = await fs.mkdtemp(path.join(tmpdir(), 'rudonium-autosave-'))
    t.after(() => fs.rm(root, {recursive:true,force:true}))
    const vault = path.join(root,'vault'), archive = path.join(root,'backup.zip'), restored = path.join(root,'restored')
    await fs.mkdir(vault)
    const name = 'Без названия Новая версия.md', file = path.join(vault,name)
    const size = 800000, old = 'x'.repeat(size), latest = 'y'.repeat(size)
    await fs.writeFile(file,old)
    await fs.writeFile(path.join(vault,'Other.md'),'independent card')
    let changed = false, runs = 0, clock = 0
    class Clock extends Date { static now() { return clock += 250 } }
    const { 'vault-backup-zip': zip } = await load(['vault-backup-zip'], {}, {}, { Date:Clock })
    await zip.writeVaultZip(vault,archive,p => {
        if (p.phase !== 'write') return
        if (!p.path && p.files === 0) runs++
        if (changed || p.path !== name || p.bytes >= size) return
        changed = true
        writeFileSync(file,latest)
        utimesSync(file,1000,1000)
    })
    assert.equal(runs,2)
    assert.equal((await zip.verifyVaultZip(archive)).files,2)
    await zip.restoreVaultZip(archive,restored)
    assert.equal(await fs.readFile(path.join(restored,name),'utf8'),latest)
    assert.equal(await fs.readFile(path.join(restored,'Other.md'),'utf8'),'independent card')
})

test('persistent source changes produce a localized retryable error and no partial ZIP', async t => {
    const {writeFileSync,utimesSync} = require('node:fs')
    const root = await fs.mkdtemp(path.join(tmpdir(), 'rudonium-moving-source-'))
    t.after(() => fs.rm(root, {recursive:true,force:true}))
    const vault = path.join(root,'vault'), archive = path.join(root,'new.zip'), good = path.join(root,'old.zip')
    await fs.mkdir(vault)
    const name = 'Без названия Новая версия.md', file = path.join(vault,name)
    const body = 'a'.repeat(250000)
    await fs.writeFile(file,body)
    let clock = 0, attempts = 0, lastChanged = 0
    class Clock extends Date { static now() { return clock += 250 } }
    const { 'vault-backup-zip': zip, 'interface-language': language } = await load(['vault-backup-zip','interface-language'], {}, {}, { Date:Clock })
    await zip.writeVaultZip(vault,good)
    const old = await fs.readFile(good)
    await assert.rejects(zip.writeVaultZip(vault,archive,p => {
        if (p.phase !== 'write') return
        if (!p.path && p.files === 0) attempts++
        if (p.path === name && p.bytes < body.length && lastChanged < attempts) {
            lastChanged = attempts
            writeFileSync(file,String(attempts).repeat(body.length))
            utimesSync(file,1000,1000+attempts)
        }
    }), err => {
        assert.match(language.uiDiagnostic(err, (_en,ru)=>ru), /Файл «Без названия Новая версия.md» продолжает изменяться/)
        return true
    })
    assert.equal(lastChanged,3)
    await assert.rejects(fs.stat(archive),{code:'ENOENT'})
    assert.deepEqual(await fs.readFile(good),old)
})
