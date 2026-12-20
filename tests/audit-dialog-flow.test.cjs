// SPDX-License-Identifier: GPL-3.0-only
const test = require('node:test')
const assert = require('node:assert/strict')
const { load } = require('./benchmark/migration-modules.cjs')
const tick = () => new Promise(resolve => setImmediate(resolve))

async function auditHost(ids = [], showCardStatuses = false, patch = {}, beforeAudit) {
    let lastRead, lastDeck, lastSource, lastRepair, modal, focus, audits = 0, exports = 0, repair = 'cancel'
    class Element {
        constructor(tag, options = {}) {
            this.tag = tag
            this.text = options.text
            this.attrs = { ...options.attr }
            this.ownerDocument = { defaultView: { setTimeout, clearTimeout } }
            this.value = options.value ?? ''
            this.children = []
            this.classList = { add() {} }
        }
        createEl(tag, options) {
            const node = new Element(tag, options)
            node.parent = this
            this.children.push(node)
            return node
        }
        createDiv(options) { return this.createEl('div', options) }
        createSpan(options) { return this.createEl('span', options) }
        all() { return [this, ...this.children.flatMap(child => child.all())] }
        get isConnected() { return modal.opened && modal.contentEl.all().includes(this) }
        empty() { this.children = [] }
        addClass() {}
        setText(value) { this.text = value }
        setAttribute(name, value) { this.attrs[name] = value }
        removeAttribute(name) { delete this.attrs[name] }
        insertBefore(node, anchor) {
            this.children = this.children.filter(child => child !== node)
            this.children.splice(this.children.indexOf(anchor), 0, node)
        }
        querySelector(selector) { return this.all().find(child => child.tag === selector) }
        focus() { focus = this }
    }
    class ReviewModal {
        constructor(app) {
            this.app = app
            this.contentEl = new Element('div')
            this.modalEl = new Element('div')
            this.titleEl = new Element('h2')
        }
        open() { modal = this; this.opened = true; this.onOpen() }
        close() { this.opened = false; this.releaseReview() }
    }
    const plugin = { app: {}, settings: { Defaults: { Deck: 'Deck' } } }
    const snapshot = () => {
        const empty = Object.fromEntries(['outsideObsidianScope', 'outsideAnkiDeck', 'unverifiedSourceIds', 'filteredCards',
            'unverifiedAnkiDeckIds', 'pendingDeletions', 'unparsedIds', 'fileErrors', 'ankiErrors', 'deckAssignments', 'missingDecks',
            'unmatchedFiles', 'markdownWarnings', 'unverifiedCards', 'unlinked', 'differences', 'duplicateIds', 'obsidianOnly'].map(k => [k, []]))
        return { ...empty, deck: 'Deck', vaultName: 'Vault', ankiDeckKind: 'ordinary', ankiDeckExists: true, counts: {filesScanned: 113},
            comparisonComplete: true, ankiProfile: { active: 'P' }, vaultInventoryComplete: true, ankiInventoryComplete: true,
            ankiOnly: ids.map(id => ({ id, modelName: 'Basic', markers: ['vault-link'], metadataAvailable: true })), ...patch }
    }
    const modules = await load(['sync-audit-ui'], {
        setIcon() {}, exportCardIssueText: issue => issue.russianMessage ?? issue.message, isDuplicateFirstFieldErrorMessage: () => false,
        ReviewModal, Modal: ReviewModal, uiFor: () => (en, ru) => ru, installModalLayout() {},
        syncAuditDeckKey: s => s, expectedAnkiProfile: () => 'P', isAnkiProfileLockEnabled: () => true,
        syncScopeSignature: () => 'scope', resolveSyncScope: () => ({ label: 'Folder', paths: new Set(['A.md']), signature: 'scope' }),
        async auditPluginSync(_plugin, _progress, signal, _scope, _signature, _target, read) {
            audits++; lastRead = read; lastDeck = _scope.deck
            _progress({phase:'vault', completed: 8, total: 113})
            await beforeAudit?.(signal)
            return snapshot()
        },
        async scanVaultFast() { exports++; throw Error('A read-only check must never write to Anki') },
        auditFirstFieldDuplicates: () => [], hasAuditAttachmentSources: () => false, hasOtherAuditStatuses: () => showCardStatuses,
        auditCardRows: result => result.ankiOnly.map(note => ({ status: 'missing-source', id: note.id, caption: 'Card ' + note.id })),
        filterAuditCards: (rows, filter, search) => rows.filter(row => (!filter || row.status === filter) && row.caption.includes(search)),
        requireExpectedAnkiProfile: async () => 'P',
        async readAuditMarkerExcerpt(_plugin, location, id) { return '<!--ID: ' + id + '-->' },
        async openAuditSource(_app, source, origin) { lastSource = {source, origin} },
        async openSyncIssueRepair(_plugin, issue) {
            lastRepair = issue
            if (repair === 'fixed') ids = ids.filter(id => id !== issue.id)
            return repair
        },
    })
    const api = modules['sync-audit-ui']
    const nodes = () => modal.contentEl.all()
    const buttons = label => nodes().filter(n => n.tag === 'button' && n.text === label)
    return {
        pause: (signal, target, routedDeck = 'Deck') => api.openPausedSyncAudit(plugin, routedDeck, signal, target),
        get source() { return lastSource }, get read() { return lastRead }, get deck() { return lastDeck },
        start: () => api.startSyncAudit(plugin), report: () => api.openSyncAudit(plugin),
        nodes, buttons, get lastRepair() { return lastRepair }, get modal() { return modal }, get focus() { return focus }, get exports() { return exports },
        get audits() { return audits }, set repair(value) { repair = value }, set deck(name) { plugin.settings.Defaults.Deck = name },
    }
}

for (const exit of ['button', 'native close']) {
    test('one-click audit is read-only and can be cancelled via ' + exit, async () => {
        let signal, finish
        const h = await auditHost([], false, {}, async s => {
            signal = s
            await new Promise(resolve => { finish = resolve })
        })
        h.start()
        assert.equal(h.audits, 1)
        assert.equal(h.deck, 'Deck')
        assert.equal(h.exports, 0)
        assert.equal(h.nodes().filter(n => n.tag === 'select').length, 0)
        assert.equal(h.nodes().find(n => n.tag === 'progress').value, 8)
        h.start()
        assert.equal(h.audits, 1)
        if (exit === 'button') h.buttons('Отменить проверку')[0].onclick()
        else h.modal.close()
        assert.equal(signal.aborted, true)
        finish()
        await tick()
        assert.equal(h.exports, 0)
        assert.equal(h.modal.opened, false)
        assert.equal(h.nodes().length, 1)
    })
}

test('return from repair focuses the unchanged record, the next record, then the summary after the group is cleared', async () => {
    const h = await auditHost([41, 42])
    h.report()
    await tick()
    const original = h.buttons('Просмотреть запись Anki…')[0]
    original.onclick()
    await tick()
    assert.equal(h.focus, original)
    assert.equal(h.audits, 1)
    h.repair = 'fixed'
    original.onclick()
    await tick()
    assert.equal(h.audits, 2)
    assert.ok(h.focus.parent.parent.all().some(n => n.text?.includes('ID записи 42')))
    h.buttons('Просмотреть запись Anki…')[0].onclick()
    await tick()
    assert.equal(h.audits, 3)
    assert.equal(h.focus.attrs.tabindex, '-1')
    assert.ok(h.focus.all().some(n => n.text === 'Ошибок синхронизации не найдено'))
    assert.ok(!h.nodes().some(n => n.text === 'Запись только в Anki (Код ошибки: 1)'))
})

test('return from a filtered card status row preserves its filter and reopens the corresponding page', async () => {
    const h = await auditHost(Array.from({ length: 28 }, (_, i) => 100 + i), true)
    h.report()
    await tick()
    const details = h.nodes().find(n => n.text === 'Состояния карточек').parent
    details.open = true
    details.ontoggle()
    const search = details.all().find(n => n.tag === 'input')
    const filter = details.all().find(n => n.tag === 'select')
    search.value = 'Card'
    filter.value = 'missing-source'
    filter.onchange()
    h.buttons('Следующая страница')[0].onclick()
    h.repair = 'fixed'
    details.all().find(n => n.tag === 'button' && n.text === 'Просмотреть запись Anki…').onclick()
    await tick()
    const restored = h.nodes().find(n => n.text === 'Состояния карточек').parent
    assert.ok(restored.open)
    assert.equal(restored.all().find(n => n.tag === 'input').value, 'Card')
    assert.equal(restored.all().find(n => n.tag === 'select').value, 'missing-source')
    assert.ok(restored.all().some(n => n.text === 'Показано 26–27 из 27'))
    assert.ok(h.focus.parent.all().some(n => n.text?.includes('ID 126')))
})

test('recheck uses current settings with no intermediary dialog and keeps the empty state compact', async () => {
    const h = await auditHost()
    h.start()
    await tick()
    assert.ok(h.nodes().some(n => n.text === 'Ошибок синхронизации не найдено'))
    assert.ok(!h.nodes().some(n => n.attrs.type === 'search'))
    assert.ok(!h.nodes().find(n => n.text === 'Другие результаты').parent.open)
    h.deck = 'Updated'
    h.buttons('Проверить снова')[0].onclick()
    await tick()
    assert.equal(h.deck, 'Updated')
    assert.equal(h.exports, 0)
    assert.equal(h.audits, 2)
})

test('one format finding shows a short reason and collapsible details with the exact ID and path', async () => {
    const card = {id: 42, path: 'Folder/Entry.md', line: 9, formatIssue: {code: 'unrecognized-block', line: 9,
        message: 'Restore the spaces around the field separator ::.'}}
    const h = await auditHost([], false, {unparsedIds:[card]})
    h.start()
    await tick()
    assert.ok(!h.nodes().some(n => n.attrs.type === 'search'))
    assert.ok(h.nodes().some(n => n.text === 'Код 5'))
    assert.ok(h.nodes().some(n => n.text === 'Восстановите пробелы у разделителя ::.'))
    assert.ok(h.nodes().some(n => n.tag === 'a' && n.attrs['aria-label'] === 'Folder/Entry.md, строка 9'))
    const details = h.nodes().find(n => n.text === 'Подробности').parent
    assert.ok(!details.open)
    assert.ok(details.all().some(n => n.text?.includes('ID записи 42') && n.text.includes('Folder/Entry.md')))
    h.buttons('Проверить формат…')[0].onclick()
    await tick()
    assert.equal(h.lastRepair.kind, 'format')
    assert.equal(h.lastRepair.id, 42)
})

test('a late paused finding stays visible on page one without counting it twice', async () => {
    const h = await auditHost(Array.from({length: 21}, (_, i) => 100 + i))
    const result = h.pause(new AbortController().signal, {profile:'P', scopeSignature:'scope', issue:{kind:'ankiOnly', id:119}})
    await tick()
    assert.ok(h.nodes().find(n => n.tag === 'li').all().some(n => n.text?.includes('ID записи 119')))
    assert.ok(h.nodes().some(n => n.text === 'Найдена 21 ошибка'))
    h.buttons('Показать ещё 13')[0].onclick()
    const ids = h.nodes().filter(n => n.attrs['aria-label']?.startsWith('Открыть запись Anki '))
    assert.equal(new Set(ids.map(n => n.attrs['aria-label'])).size, 21)
    h.modal.close()
    assert.equal(await result, 'back')
})

test('an unfinished local check shows the first specific cause and keeps other checks collapsed', async () => {
    const h = await auditHost([], false, {vaultInventoryComplete: false, fileErrors:[
        {path: 'Folder/A.md', message:'The editor has unsaved changes. Save the note and recheck.'}]})
    h.start()
    await tick()
    assert.ok(h.nodes().some(n => n.text === 'Проверка неполная'))
    assert.ok(h.nodes().some(n => n.text?.startsWith('Folder/A.md · В редакторе есть несохранённые правки')))
    assert.ok(!h.nodes().some(n => n.text === 'Ошибок синхронизации не найдено'))
    const other = h.nodes().find(n => n.text === 'Другие результаты').parent
    assert.ok(!other.open)
    assert.ok(other.all().some(n => n.text === 'Не проверено'))
})

test('paused audit shows findings, preserves unverified results and omits verified empty groups', async () => {
    const h = await auditHost([], false, {ankiInventoryComplete: false})
    const read = () => { throw Error('A borrowed read lock is used by the inventory, never by writes') }
    const result = h.pause(new AbortController().signal, {profile: 'P', scopeSignature: 'scope', read, issue: {kind: 'ankiOnly', id: 1778136066587}})
    await tick()
    assert.equal(h.read, read)
    const headings = h.nodes().filter(n => n.tag === 'summary' && n.attrs['aria-label']?.includes('(Код ошибки:'))
    assert.deepEqual(headings.map(n => n.attrs['aria-label']), ['Запись только в Anki (Код ошибки: 1)'])
    assert.ok(h.nodes().some(n => n.text === 'Синхронизация приостановлена'))
    assert.ok(h.nodes().some(n => n.text === 'Найдена 1 ошибка'))
    assert.ok(h.nodes().some(n => n.text === 'Проверено 113 файлов.'))
    assert.ok(h.nodes().some(n => n.text?.includes('Обнаружено при синхронизации · ID записи 1778136066587')))
    const unverified = h.nodes().filter(n => n.text === 'Не проверено').map(n => n.parent.children[0].text)
    assert.ok(unverified.includes('Запись только в Obsidian (Код ошибки: 2)'))
    assert.ok(!h.nodes().some(n => n.text === 'Дубликат ID (Код ошибки: 4)'))
    assert.equal(h.buttons('Просмотреть запись Anki…').length, 0)
    assert.equal(h.buttons('Закрыть').length, 0)
    h.buttons('Продолжить синхронизацию')[0].onclick()
    assert.equal(await result, 'continue')
    const confirmed = await auditHost([41])
    const again = confirmed.pause(new AbortController().signal, {profile: 'P', scopeSignature: 'scope', issue: {kind: 'ankiOnly', id: 41}})
    await tick()
    assert.equal(confirmed.nodes().filter(n => n.text?.includes('ID записи 41')).length, 1)
    confirmed.buttons('Остановить синхронизацию')[0].onclick()
    assert.equal(await again, 'stop')
})

test('a paused field conflict has its own unnumbered group and does not increase the error count', async () => {
    for (const ids of [[], [17]]) {
        const h = await auditHost(ids)
        const result = h.pause(new AbortController().signal, {
            profile: 'P', scopeSignature: 'scope', issue: {kind: 'collision', id: 21, path: 'Cards.md', line: 12},
        })
        await tick()
        const conflict = h.nodes().find(n => n.tag === 'summary' && n.text === 'Конфликт правок')
        assert.ok(conflict.parent.open)
        assert.ok(conflict.parent.all().some(n => n.text?.includes('ID записи 21')))
        const expected = ids.length ? 'Найдена 1 ошибка' : 'Конфликт правок'
        assert.ok(h.nodes().some(n => n.text === expected))
        assert.ok(!h.nodes().some(n => n.text?.includes('Конфликт правок (Код')))
        h.buttons('Продолжить синхронизацию')[0].onclick()
        assert.equal(await result, 'continue')
    }
})

test('a paused audit checks the configured deck without attributing another deck’s finding to it', async () => {
    const h = await auditHost()
    const result = h.pause(new AbortController().signal,
        {profile: 'P', scopeSignature: 'scope', issue: {kind: 'ankiOnly', id: 1778136066587}}, 'Routed')
    await tick()
    assert.equal(h.deck, 'Deck')
    assert.ok(!h.nodes().some(n => n.text?.includes('1778136066587')))
    h.buttons('Продолжить синхронизацию')[0].onclick()
    assert.equal(await result, 'continue')
})

test('paused audit returns on X, offers no write commands even without a borrowed lock and honors abort', async () => {
    const h = await auditHost([41])
    const target = {profile: 'P', scopeSignature: 'scope', issue: {kind: 'ankiOnly', id: 41}}
    const back = h.pause(new AbortController().signal, target)
    await tick()
    h.modal.close()
    assert.equal(await back, 'back')
    const review = h.pause(new AbortController().signal, target)
    await tick()
    assert.equal(h.buttons('Просмотреть запись Anki…').length, 0)
    h.buttons('Продолжить синхронизацию')[0].onclick()
    assert.equal(await review, 'continue')
    const stop = new AbortController()
    const aborted = h.pause(stop.signal, target)
    stop.abort()
    assert.equal(await aborted, 'stop')
    h.report()
    await tick()
    assert.equal(h.buttons('Продолжить синхронизацию').length, 0)
    assert.equal(h.buttons('Закрыть').length, 1)
})

test('closing a running audit first drains its read, then resumes the paused writer once', async () => {
    let finishRead, auditSignal, resumes = 0
    const h = await auditHost([], false, {}, async signal => {
        auditSignal = signal
        return new Promise(resolve => { finishRead = resolve })
    })
    const after = h.pause(new AbortController().signal, {profile: 'P', scopeSignature: 'scope'})
        .then(answer => { resumes++; return answer })
    await tick()
    h.buttons('Продолжить синхронизацию')[0].onclick()
    assert.equal(auditSignal.aborted, true)
    await tick()
    assert.equal(resumes, 0)
    finishRead()
    assert.equal(await after, 'continue')
    assert.equal(resumes, 1)
    assert.equal(h.exports, 0)
})

test('the seventh audit group offers direct marker removal with the reported path, line and ID', async () => {
    const source = {id:1796278064844, line:51, markerLine:51, path:'Instructions.md'}
    const h = await auditHost([], false, {unparsedIds:[source]})
    h.report()
    await tick()
    const section = h.nodes().find(n=>n.tag === 'details' && n.children[0]?.attrs['aria-label']?.includes('Код ошибки: 7'))
    const fix = section.all().find(n=>n.tag === 'button' && n.text === 'Убрать маркер ID')
    fix.onclick()
    await tick()
    assert.equal(h.lastRepair.kind,'marker')
    assert.equal(h.lastRepair.primary,true)
    assert.equal(h.lastRepair.id,source.id)
    assert.equal(h.lastRepair.sources[0].path,source.path)
    assert.equal(h.lastRepair.sources[0].line,51)
})

for (const mode of ['standalone', 'paused']) {
    test(mode + ' audit opens the precise source line with a route back and keeps the original opened section', async () => {
        const card = {id: 1796278064844, path: 'Folder/My note.md', line: 51, markerLine: 51}
        const h = await auditHost([], false, {unparsedIds: [card]})
        let decisions = 0
        const pause = mode === 'paused' && h.pause(new AbortController().signal, {
            profile: 'P', scopeSignature: 'scope', read: () => { throw Error('Navigation obtained a write lock') },
            issue: {kind: 'marker', ...card},
        }).then(answer => { decisions++; return answer })
        if (!pause) h.report()
        await tick()
        const section = h.nodes().find(item => item.tag === 'details' && item.children[0]?.attrs['aria-label']?.includes('Код ошибки: 7'))
        assert.ok(section.open)
        const link = section.all().find(item => item.tag === 'a')
        assert.equal(link.text, 'My note.md, строка 51')
        assert.equal(link.attrs['aria-label'], 'Folder/My note.md, строка 51')
        assert.equal(link.attrs.title, undefined)
        assert.ok(section.all().some(n => n.text === 'Folder/'))
        const preview = section.all().find(n=>n.tag === 'button' && n.text === 'Посмотреть маркер')
        assert.ok(preview)
        await preview.onclick()
        const excerpt = section.all().find(n=>n.tag === 'pre')
        assert.equal(excerpt.hidden, false)
        assert.equal(excerpt.text, '<!--ID: 1796278064844-->')
        await preview.onclick()
        assert.equal(excerpt.hidden, true)
        assert.equal(link.attrs.href, '#')
        let prevented = false
        await link.onclick({preventDefault() { prevented = true }})
        assert.ok(prevented)
        assert.equal(h.source.source.id, card.id)
        assert.equal(h.source.source.markerLine, 51)
        assert.equal(h.source.origin.modal, h.modal)
        assert.equal(h.source.origin.isClosed(), false)
        assert.equal(h.source.origin.returnAction.label, 'Вернуться к аудиту')
        assert.equal(h.source.origin.returnAction.trigger, link)
        assert.ok(section.open)
        assert.equal(h.audits, 1)
        if (pause) {
            assert.equal(decisions, 0)
            assert.equal(h.buttons('Убрать маркер ID').length, 0)
            h.buttons('Продолжить синхронизацию')[0].onclick()
            assert.equal(await pause, 'continue')
            assert.equal(decisions, 1)
        } else h.modal.close()
    })
}

test('duplicate ID report provides distinct link targets in the same file and remote-only rows stay unlinked', async () => {
    const locations = [12, 72].map(line => ({id: 31337, path: 'Folder/A.md', line, markerLine: line}))
    const h = await auditHost([65], false, {duplicateIds: [{id: 31337, occurrences: locations}]})
    h.report()
    await tick()
    const group = code => h.nodes().find(n => n.tag === 'details' && n.children[0]?.attrs['aria-label']?.includes('Код ошибки: ' + code))
    assert.equal(group(1).all().filter(n => n.tag === 'a').length, 0)
    const details = group(4)
    details.open = true
    details.ontoggle()
    const links = details.all().filter(n => n.tag === 'a')
    assert.deepEqual(links.map(n => n.text), ['A.md, строка 12', 'A.md, строка 72'])
    await links[1].onclick({preventDefault() {}})
    assert.equal(h.source.source.line, 72)
    h.modal.close()
})

test('issue search finds all snapshot rows and locations beyond both preview limits, without changing card filters', async () => {
    const occurrences = Array.from({length: 10}, (_, i) => ({id: 31337, path: 'Folder/Entry-' + i + '.md', line: 42}))
    const h = await auditHost(Array.from({length:20}, (_, i) => 500+i), true, {
        duplicateIds: [{id: 31337, occurrences}],
    })
    h.report()
    await tick()
    const detail = h.nodes().find(n => n.text === 'Состояния карточек').parent
    detail.open = true
    detail.ontoggle()
    const cards = detail.all().find(n => n.tag === 'input')
    cards.value = 'Card 505'
    const search = h.nodes().find(n => n.attrs.type === 'search' && n !== cards)
    const groups = () => h.nodes().filter(n => n.tag === 'summary' && n.attrs['aria-label']?.includes('(Код ошибки:'))
    const find = value => { search.value = value; search.oninput() }
    find(' FOLDER/ENTRY-9.MD ')
    assert.deepEqual(groups().map(n => n.attrs['aria-label']), ['Дубликат ID (Код ошибки: 4)'])
    assert.equal(groups()[0].parent.open, true)
    assert.ok(groups()[0].parent.all().some(n => n.tag === 'a' && n.text.includes('Entry-9.md')))
    find('519')
    assert.deepEqual(groups().map(n => n.attrs['aria-label']), ['Запись только в Anki (Код ошибки: 1)'])
    assert.ok(groups()[0].parent.all().some(n => n.text?.includes('ID записи 519')))
    const inspect = h.buttons('Просмотреть запись Anki…')[0]
    inspect.onclick()
    await tick()
    assert.equal(h.lastRepair.id, 519)
    find('NoSuchSource.md')
    assert.equal(groups().length, 0)
    assert.ok(h.nodes().some(n => n.text === 'По этому запросу ошибок не найдено.'))
    find('')
    assert.equal(groups().length, 2)
    assert.equal(cards.value, 'Card 505')
    assert.equal(detail.open, true)
    assert.equal(h.audits, 1)
    h.modal.close()
})

test('a marker supplied only by the paused sync allows inline inspection without repair', async () => {
    const h = await auditHost()
    const result = h.pause(new AbortController().signal, {
        profile: 'P', scopeSignature: 'scope', issue: {kind: 'marker', id: 1796278064844, path: 'Folder/STArt.md', line: 51}
    })
    await tick()
    assert.equal(h.buttons('Посмотреть маркер').length, 1)
    assert.equal(h.buttons('Убрать маркер ID').length, 0)
    h.buttons('Остановить синхронизацию')[0].onclick()
    assert.equal(await result, 'stop')
})

test('a broken table header creates one actionable finding even with two affected IDs, without hiding independent errors', async () => {
    const path = 'Folder/Table.md'
    const issue = {code:'unrecognized-block',line:3,message:'Missing column: Translation',russianMessage:'Нет столбца Translation'}
    const unparsedIds = [51,52].map((id, i) => ({id, path, line:3, markerLine:5+i, formatIssue:{...issue,id}}))
    const h = await auditHost([], false, {formatProblems:[{path,line:3,issue}],unparsedIds})
    h.start()
    await tick()
    assert.equal(h.buttons('Проверить формат…').length,1)
    assert.equal(h.nodes().filter(n => n.text === issue.russianMessage).length,1)
    assert.ok(!h.nodes().some(n => n.attrs.type === 'search'))
    assert.ok(h.nodes().some(n => n.tag === 'a' && n.attrs['aria-label'] === path + ', строка 3'))
    const different = {...unparsedIds[0], path:'Folder/Other.md'}
    const more = await auditHost([], false, {formatProblems:[{path,line:3,issue}],unparsedIds:[...unparsedIds,different]})
    more.start()
    await tick()
    assert.ok(more.nodes().some(n => n.attrs.type === 'search'))
})
