// SPDX-License-Identifier: GPL-3.0-only
// Run the actual recovery coordinator against an isolated Anki tag inventory.
const assert = require('node:assert/strict')
const test = require('node:test')
const { readFileSync } = require('node:fs')
const { join } = require('node:path')
const { stripTypeScriptTypes } = require('node:module')
const { SourceTextModule, SyntheticModule } = require('node:vm')

async function openRecovery(initial, configure = () => {}) {
    const source = stripTypeScriptTypes(readFileSync(join(__dirname, '../src/fast-scan.ts'), 'utf8'), { mode: 'transform' })
    const plugin = { app: {}, settings: {} }
    const queue = [...initial], removed = [], journal = [], messages = []
    const tags = new Map(initial.map(item => [item.noteId, [item.tag]]))
    const result = { queue, tags, removed, journal, messages, profile: 'Main', failAt: undefined }
    const states = new WeakMap([[plugin, { recovery: {
        records: () => [], cleanupRecords: () => queue,
        confirmCleanup: entries => journal.push(...entries.map(item => item.noteId)),
    } }]])
    const host = {
        states, uiFor: () => en => en, localizeExportError: text => text, isRecord: value => !!value && typeof value === 'object',
        withFastScanReadLock: (_plugin, job) => job(),
        requireExpectedAnkiProfile: async (_plugin, expected) => {
            if (expected && expected !== result.profile) throw Error('Profile changed')
            return result.profile
        },
        auditRead: async (method, { notes }) => {
            assert.equal(method, 'notesInfo')
            if (notes.includes(result.failAt)) throw Error('Disconnected')
            return notes.map(noteId => ({ noteId, tags: tags.get(noteId) ?? [] }))
        },
        hasPendingAnkiWrite: () => false, hasPendingBidirectionalWrite: () => false,
        removeTags: ([id], tag) => ({ id, tag }),
        sendExportBatches: async (actions, _send, _stop, before) => {
            await before()
            for (const { id, tag } of actions) {
                removed.push(id)
                tags.set(id, tags.get(id).filter(current => current !== tag))
            }
        },
        openExportRecovery: (_app, _rows, _recheck, actions) => { result.actions = actions },
        showStatusNotice: message => messages.push(message),
    }
    configure(host, plugin, states.get(plugin))
    const imports = new Map([['./anki', new Set(['invoke', 'removeTags'])]])
    for (const [, bindings, path] of source.matchAll(/\b(?:import|export)\s*\{([^{}]*)\}\s*from\s*'([^']+)'/g)) {
        const keys = imports.get(path) ?? new Set()
        for (const binding of bindings.split(',').map(key => key.trim()).filter(Boolean)) keys.add(binding.split(/\s+as\s+/)[0])
        imports.set(path, keys)
    }
    const mod = new SourceTextModule(source)
    await mod.link(path => {
        const names = [...imports.get(path)]
        return new SyntheticModule(names, function () {
            for (const key of names) this.setExport(key, host[key] ?? (() => { throw Error('Unexpected call: ' + key) }))
        })
    })
    await mod.evaluate()
    await mod.namespace.showPendingCreations(plugin)
    assert.deepEqual(messages, [])
    result.scan = control => mod.namespace.scanVaultFast(plugin, true, false, undefined, undefined, control)
    return result
}

const tag = noteId => ({ noteId, tag: 'recover-' + noteId })
test('recovery cleanup applies only the displayed profile and tags even if the queue changes after preview', async () => {
    const run = await openRecovery([tag(1), tag(2)])
    assert.equal(run.actions.cleanupProfile, 'Main')
    assert.equal(run.actions.cleanupCount, 2)
    run.queue.push(tag(3))
    run.tags.set(3, [tag(3).tag])
    run.profile = 'Other'
    await assert.rejects(run.actions.cleanup(), /Profile changed/)
    assert.deepEqual(run.removed, [])
    run.profile = 'Main'
    assert.equal(await run.actions.cleanup(), 2)
    assert.deepEqual(run.removed, [1, 2])
    assert.deepEqual(run.journal, [1, 2])
    assert.deepEqual(run.tags.get(3), [tag(3).tag])
})

test('interrupted cleanup counts the confirmed batch before reporting the remaining tag', async () => {
    const run = await openRecovery(Array.from({ length: 101 }, (_, index) => tag(index + 1)))
    run.failAt = 101
    await assert.rejects(run.actions.cleanup(), /Tags confirmed absent: 100. Unconfirmed: 1. Disconnected/)
    assert.equal(run.journal.length, 100)
    assert.equal(run.removed.length, 100)
    assert.deepEqual(run.tags.get(101), [tag(101).tag])
})

test('one stopped scan has exactly one receipt, owned by the audit host or by the standalone export', async () => {
    for (const inAudit of [false, true]) {
        const abort = new AbortController()
        const reports = []
        const run = await openRecovery([], (host, plugin, state) => {
            const files = ['A.md', 'B.md'].map(path => ({ path }))
            Object.assign(plugin, { register() {}, addCommand() {}, fields_dict: {} })
            Object.assign(plugin.app, { workspace: {}, vault: { getName: () => 'Vault',
                adapter: { write: (_path, content) => reports.push(JSON.parse(content)) } } })
            plugin.settings.Defaults = {}
            Object.assign(state, { loaded: true, entries: new Map(), modified: new Map() })
            Object.assign(host, {
                hasActiveLegacyPlugin: () => false, requireSettledZipImport() {}, prepareInitialSchema: () => true,
                ensureScanState: () => state, registerRecordReview() {}, dismissMissingCardReview() {},
                expectedAnkiProfile: () => 'Main', isAnkiProfileLockEnabled: () => true, readBackupSettings: () => ({}),
                onlySkippedExportIssues: () => false, SyncOutcome: class { message() { return '' } }, syncHistoryEnabled: () => false,
                indexPath: () => 'export/index.json',
                resolveSyncScope: () => ({ files, allFiles: files, contains: () => true }),
                scanProfileFreeSettings: value => value, settingsWithoutAuditMode: value => value,
                isSyncAuditReportPath: () => false, changedMediaNotes() {},
                saveOpenEdits: () => {
                    // Both files remain in the selection. Neither was sent to Anki.
                    abort.abort()
                    return { pending: new Set(files.map(item => item.path)), expected: new Map() }
                },
            })
        })
        const completions = [], updates = []
        const outcome = await run.scan({ signal: abort.signal, onProgress: update => updates.push(update),
            onStopped: inAudit ? update => completions.push(update) : undefined })
        assert.equal(outcome, 'stopped')
        assert.deepEqual(updates.at(-1), { total: 2, confirmed: 0, pending: 2, stage: 'Stopped' })
        assert.equal(reports.length, 1)
        assert.deepEqual(reports[0].files.map(file => file.path), ['A.md', 'B.md'])
        assert.equal(reports[0].confirmed, 0)
        assert.equal(reports[0].outcome, 'stopped')
        if (inAudit) {
            assert.deepEqual(completions, [updates.at(-1)])
            assert.deepEqual(run.messages, [])
        } else {
            assert.deepEqual(completions, [])
            assert.deepEqual(run.messages, ['Export stopped. Files confirmed: 0 of 2 selected. Details are in the last export report.'])
        }
    }
})
