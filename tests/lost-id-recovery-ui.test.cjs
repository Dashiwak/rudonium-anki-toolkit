// SPDX-License-Identifier: GPL-3.0-only
"use strict";
const createClassList = require('./dom-class-list.cjs');
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { setImmediate: settle } = require("node:timers/promises");
const { test } = require("node:test");
const { load } = require("./benchmark/migration-modules.cjs");
const overlay = require("../Build/overlay-source.cjs");
class Element {
    constructor(tag, opts = {}) { this.tag = tag; this.children = []; this.text = opts.text; this.classList = createClassList(); }
    empty() { this.children = []; }
    setAttribute() {}
    focus() {}
    addClass(name) { this.classList.add(name); }
    addEventListener() {}
    setText(value) { this.text = value; }
    createEl(tag, opts) { const child = new Element(tag, opts); this.children.push(child); return child; }
    createDiv(opts) { return this.createEl("div", opts); }
    createSpan(opts) { return this.createEl("span", opts); }
    all() { return [this, ...this.children.flatMap(child => child.all())]; }
}
function auditSummary(unlinked) {
    const result = { deck: "Knowledge", ankiProfile: { active: "Original" }, counts: { unlinkedNotes: unlinked }, ankiDeckKind: "ordinary",
        ankiInventoryComplete: true, vaultInventoryComplete: true, vaultName: "Vault" };
    for (const key of ["duplicateIds", "obsidianOnly", "ankiOnly", "unverifiedSourceIds", "outsideAnkiDeck", "outsideObsidianScope",
        "differences", "filteredCards", "deckAssignments", "fileErrors", "ankiErrors", "unlinked", "pendingDeletions", "unparsedIds"]) result[key] = [];
    return result;
}

test("opening or repeating the read-only audit only suggests the check; the explicit action performs one scan and applies only the chosen ID", async () => {
    const open = [], notices = [], scans = [], applied = [], commands = [], plugin = {
        app: {}, settings: { Defaults: { Deck: "Knowledge" }, BIDIRECTIONAL_SYNC: true }, register() {}, addCommand(c) { commands.push(c); } };
    let unlinked = 0;
    class ReviewModal {
        constructor(app) { this.app = app; this.modalEl = this.contentEl = new Element("div"); this.titleEl = new Element("h2"); }
        open() { open.push(this); this.onOpen(); }
        close() { open.splice(open.indexOf(this), 1); this.releaseReview(); }
    }
    const api = { AbortController, ReviewModal, AnkiProfileError: class extends Error {}, Notice: class { constructor(msg) { notices.push(msg); } },
        installModalLayout() {}, hasAuditAttachmentSources: () => false, syncScopeSignature: () => "work-folder", syncAuditDeckKey: x => x,
        auditCardRows: () => [], previewFieldText: (_doc, value) => value, uiFor: () => (_en, ru) => ru,
        auditPluginSync: () => auditSummary(unlinked),
        scanLostIds: async (_p, opts) => {
            scans.push({ ...opts });
            const row = { front: "Q", back: "A", path: "Dictionary.md", line: 2, model: "Basic", deck: "Knowledge" };
            return { unlinked: 4, unmatched: 1, profile: "Original", rows: [
                { ...row, key: "a", id: 1, status: "match" }, { ...row, key: "b", id: 2, status: "match", line: 4 },
                { ...row, key: "c", status: "review", line: 6, reason: "Uncertain" }] };
        },
        applyLostIds: async (_p, _plan, confirmed) => { applied.push([...confirmed]); return { restored: confirmed.size, archive: "/old.zip" }; },
    };
    const names = ["lost-id-recovery-ui", "sync-audit-ui"];
    const code = Object.fromEntries(names.map(n => [n, "import { AbortController } from './test-host';\n" + readFileSync(overlay.file(n + ".ts"), "utf8")]));
    const modules = await load([...names, "audit-card-status"], api, code);
    const current = () => open.at(-1).contentEl.all();
    const control = label => current().find(el => el.tag === "button" && el.text === label);
    modules["lost-id-recovery-ui"].registerLostIdRecoveryCommand(plugin);
    assert.equal(commands.length, 1); assert.equal(commands[0].id, "check-cards-without-id"); assert.equal(scans.length, 0);
    modules["sync-audit-ui"].openSyncAudit(plugin);
    await settle();
    assert.equal(control("Проверить карточки без ID"), undefined);
    unlinked = 4;
    assert.ok(control("Проверить снова"), current().map(el => el.text).filter(Boolean).join(" | "));
    control("Проверить снова").onclick();
    await settle();
    assert.equal(scans.length, 0, "Audit must not start a matching pass");
    assert.ok(control("Проверить карточки без ID"), current().map(el => el.text).join(" | "));
    control("Проверить карточки без ID").onclick();
    await settle();
    assert.deepEqual(scans, [{ deck: "Knowledge", profile: "Original", scopeSignature: "work-folder" }]);
    assert.equal(control("Восстановить выбранные ID").disabled, true);
    const groups = current().filter(el => el.tag === "details" && ["Можно восстановить", "Нужна ручная проверка"].includes(el.children[0]?.children[0]?.text));
    assert.deepEqual(groups.map(el => [el.children[0].children[1].text, el.open]), [["2", true], ["1", false]]);
    const boxes = current().filter(el => el.tag === "input");
    assert.equal(boxes.length, 2); assert.ok(boxes.every(box => !box.checked));
    boxes[1].checked = true; boxes[1].onchange();
    assert.ok(current().some(el => el.text === "Выбрано 1 из 2"));
    assert.equal(control("Восстановить выбранные ID").disabled, false);
    control("Восстановить выбранные ID").onclick();
    await settle();
    assert.equal(JSON.stringify(applied), JSON.stringify([[["b", 2]]]));
    control("Вернуться к аудиту").onclick();
    await settle();
    assert.equal(scans.length, 1);
    open.at(-1).close();
    commands[0].callback(); commands[0].callback();
    await settle();
    assert.deepEqual(scans, [{ deck: "Knowledge", profile: "Original", scopeSignature: "work-folder" }, {}]);
    assert.deepEqual(notices, []);
});

test("the export notice opens only the requested repair after rechecking its profile, deck, scope and source", async () => {
    const plugin = { app: {}, settings: { Defaults: { Deck: "Other" } } };
    const repairs = [], checks = [];
    let result = auditSummary(0), modal;
    class ReviewModal {
        constructor() { this.modalEl = this.contentEl = new Element("div"); this.titleEl = new Element("h2"); }
        open() { modal = this; this.onOpen(); }
        close() { this.releaseReview(); }
    }
    const host = { AbortController, ReviewModal, setIcon() {}, waitForFastScanIdle: async () => {}, installModalLayout() {},
        uiFor: () => en => en, hasAuditAttachmentSources: () => false, auditCardRows: () => [], syncAuditDeckKey: x => x,
        auditPluginSync: async (_plugin, _progress, _signal, scope, signature, target) => {
            checks.push([scope.deck, signature, target.profile]);
            return result;
        },
        openAuditRepair: (_plugin, reviewed, _back, id) => repairs.push([id, reviewed.obsidianOnly.map(g => g.id).join(",")]),
    };
    const code = "import { AbortController } from './test-host';\n" + readFileSync(overlay.file("sync-audit-ui.ts"), "utf8");
    const { "sync-audit-ui": audit } = await load(["sync-audit-ui", "audit-card-status"], host, { "sync-audit-ui": code });
    const target = { id: 82, path: "Dictionary.md", profile: "Original", scopeSignature: "folders-v1" };
    result.obsidianOnly = [71,82].map(id => ({ id, occurrences: [{ id, path: "Dictionary.md" }] }));
    await audit.openAuditForExportIssue(plugin, "Knowledge", target);
    await settle();
    assert.deepEqual(checks, [["Knowledge", "folders-v1", "Original"]]);
    assert.deepEqual(repairs, [[82, "82"]], modal.contentEl.all().map(e => e.text).filter(Boolean).join(" "));
    result = auditSummary(0);
    await audit.openAuditForExportIssue(plugin, "Knowledge", target);
    await settle();
    assert.equal(repairs.length, 1);
    assert.ok(modal.contentEl.all().some(el => el.text?.includes("Could not confirm missing ID 82 at Dictionary.md")));
});

test('a completed sync opens a read-only audit in the default deck and captured profiles after the scan unlocks', async () => {
    const checks = [], notices = [], profileChecks = [];
    let release, modal;
    let active = 'Original', folders = 'Study folders';
    const lock = new Promise(resolve => { release = resolve; });
    const plugin = { app: {}, settings: { Defaults: { Deck: 'Study deck' } } };
    class ReviewModal {
        constructor() { this.modalEl = this.contentEl = new Element('div'); this.titleEl = new Element('h2'); }
        open() { modal = this; this.onOpen(); }
        close() { this.releaseReview(); }
    }
    class AnkiProfileError extends Error {}
    const host = { ReviewModal, AnkiProfileError, waitForFastScanIdle: () => lock,
        Notice: class { constructor(message) { notices.push(message); } }, uiFor: () => en => en,
        syncScopeSignature: () => folders, syncAuditDeckKey: s => s.toLowerCase(), installModalLayout() {},
        auditCardRows: () => [], hasAuditAttachmentSources: () => false,
        requireExpectedAnkiProfile: async (_plugin, profile) => {
            profileChecks.push(profile);
            if (active !== profile) throw new AnkiProfileError('Wrong profile');
        },
        profileProblemText: error => error.message,
        auditPluginSync: async (_p, _progress, _signal, { deck }, signature, target) => {
            checks.push([deck, signature, target.profile]);
            return { ...auditSummary(0), deck };
        },
    };
    const { 'sync-audit-ui': audit } = await load(['sync-audit-ui', 'audit-card-status'], host);
    const context = { decks: ['Words::En', 'words::en'], scopeSignature: folders, profile: active };
    const opening = audit.openCompletedSyncAudit(plugin, context);
    assert.deepEqual(checks, []);
    assert.deepEqual(profileChecks, []);
    release();
    await opening;
    await settle();
    assert.equal(checks.length, 1);
    assert.equal(checks[0][0], 'Study deck');
    assert.deepEqual(checks[0].slice(1), ['Study folders', 'Original']);
    folders = 'Other folders';
    // The audit engine revalidates the pinned context when the report is refreshed.
    modal.contentEl.all().find(el => el.text === 'Recheck').onclick();
    await settle();
    assert.deepEqual(checks[1], checks[0]);
    await audit.openCompletedSyncAudit(plugin, context);
    assert.equal(checks.length, 2);
    assert.match(notices.pop(), /Select the folder profile/);
    folders = context.scopeSignature;
    active = 'Other user';
    await audit.openCompletedSyncAudit(plugin, context);
    assert.equal(checks.length, 2);
    assert.equal(notices.pop(), 'Wrong profile');
});

test('summary audits with mixed or unknown affected decks open the current default without enumerating Anki decks', async () => {
    let modal, activeFolder = 'Study', remoteLists = 0;
    const checks = [], notices = [];
    class Modal {
        constructor() {
            this.modalEl = this.contentEl = new Element('div');
            this.titleEl = new Element('h2');
        }
        open() { modal = this; this.onOpen(); }
        close() { this.onClose(); }
    }
    class ReviewModal extends Modal { onClose() { this.releaseReview(); } }
    const host = { Modal, ReviewModal, Notice: class { constructor(message) { notices.push(message); } },
        waitForFastScanIdle: async () => {}, requireExpectedAnkiProfile: async () => 'A', uiFor: () => en => en,
        syncAuditDeckKey: s => s.toLowerCase(), installModalLayout() {}, syncScopeSignature: () => activeFolder,
        auditCardRows: () => [], hasAuditAttachmentSources: () => false,
        readSyncAuditDeckNames: async () => { remoteLists++; return ['Remote']; },
        auditPluginSync: async (_p, _progress, _signal, scope, signature, target) => {
            checks.push([scope.deck, signature, target.profile]); return { ...auditSummary(0), deck: scope.deck };
        },
    };
    const { 'sync-audit-ui': audit } = await load(['sync-audit-ui', 'sync-deck-picker', 'audit-card-status'], host);
    const plugin = { app: {}, settings: { Defaults: { Deck: 'Default' } } };
    const open = async decks => {
        await audit.openCompletedSyncAudit(plugin, { profile: 'A', scopeSignature: 'Study', decks });
        await settle();
    };
    await open(['G', 'F', 'G']);
    await open(['F', undefined]);
    await open([]);
    assert.deepEqual(checks, Array(3).fill(['Default', 'Study', 'A']));
    assert.equal(remoteLists, 0);
    activeFolder = 'Other';
    await open(['F']);
    assert.equal(checks.length, 3);
    assert.match(notices[0], /Select the folder profile/);
});

test("Run Audit from an export notice checks the current configured deck directly, and leaves deck selection to the explicit picker command", async () => {
    const plugin = { app: {}, settings: { Defaults: { Deck: "Old" } } };
    const checks = [], pickers = [], notices = [];
    class ReviewModal {
        constructor() { this.modalEl = this.contentEl = new Element("div"); this.titleEl = new Element("h2"); }
        open() { this.onOpen(); }
        close() { this.releaseReview(); }
    }
    class SyncAuditDeckPicker {
        constructor(_app, choose, _localDecks, dismiss) { this.choose = choose; this.close = dismiss; }
        open() { pickers.push(this); }
    }
    const host = { AbortController, ReviewModal, SyncAuditDeckPicker, Notice: class { constructor(text) { notices.push(text); } }, waitForFastScanIdle: async () => {},
        uiFor: () => en => en, installModalLayout() {}, hasAuditAttachmentSources: () => false, auditCardRows: () => [],
        syncScopeSignature: () => "current-folder", syncAuditDeckKey: deck => deck,
        auditPluginSync: async (_plugin, _update, _signal, scope, signature) => {
            checks.push([scope.deck, signature]);
            return { ...auditSummary(0), deck: scope.deck };
        },
    };
    const code = "import { AbortController } from './test-host';\n" + readFileSync(overlay.file("sync-audit-ui.ts"), "utf8");
    const { "sync-audit-ui": audit } = await load(["sync-audit-ui", "audit-card-status"], host, { "sync-audit-ui": code });
    for (const reported of [undefined, "Folder override"]) {
        const opening = audit.openAuditForExportIssue(plugin, reported);
        plugin.settings.Defaults.Deck = "Knowledge::Languages";
        await opening;
        await settle();
    }
    assert.equal(pickers.length, 0);
    assert.deepEqual(checks, Array(2).fill(["Knowledge::Languages", "current-folder"]));
    plugin.settings.Defaults.Deck = " ";
    await audit.openAuditForExportIssue(plugin, "Only deck in export");
    await settle();
    await audit.openAuditForExportIssue(plugin);
    assert.equal(checks.length, 2);
    assert.equal(pickers.length, 0);
    assert.equal(notices.length, 2);
    assert.match(notices[0], /Choose a default deck/);
    audit.openSyncAuditDeckPicker(plugin);
    assert.equal(pickers.length, 1);
});

async function cardStatusView(total = 912) {
    const rows = Array.from({ length: total }, (_, i) => ({
        status: "new", caption: "Entry " + i, candidate: { modelName: "Basic", deckName: "Deck", fields: { Front: String(i) } },
    }));
    const result = { differences: [], duplicateIds: [], ankiProfile: { active: "Original" } };
    const { "audit-card-status": cards } = await load(["audit-card-status"], {});
    let scans = 0, finish, scheduled;
    const window = { clearTimeout() { scheduled = undefined; }, setTimeout(fn) { scheduled = fn; return 1; } };
    class Controls extends Element {
        constructor(tag, opts) {
            super(tag, opts);
            this.ownerDocument = { defaultView: window };
            this.value = "";
        }
        createEl(tag, opts) {
            const child = new Controls(tag, opts);
            this.children.push(child);
            return child;
        }
    }
    const api = { ReviewModal: class {}, auditCardRows: () => rows, rememberCheckedDuplicates: cards.rememberCheckedDuplicates,
        filterAuditCards(...args) { scans++; return cards.filterAuditCards(...args); },
        withFastScanReadLock: (_plugin, fn) => fn(),
        checkAuditNewCards: current => new Promise(resolve => {
            finish = () => { for (const row of current) row.status = "ready"; resolve(current.length); };
        }),
        checkedCount: n => String(n),
    };
    const code = readFileSync(overlay.file("sync-audit-ui.ts"), "utf8") + "\nexport { SyncAuditModal }\n";
    const { "sync-audit-ui": audit } = await load(["sync-audit-ui"], api, { "sync-audit-ui": code });
    const modal = Object.assign(Object.create(audit.SyncAuditModal.prototype), {
        contentEl: new Controls("div"), t: en => en, renderedSnapshot: result,
    });
    modal.showCardStatuses(result);
    const details = modal.contentEl.children[0];
    details.open = true;
    details.ontoggle();
    const find = label => details.all().find(el => el.text === label);
    const byTag = tag => details.all().find(el => el.tag === tag);
    return { rows, details, find, byTag, scans: () => scans, finish: () => finish(), type(query) {
        const search = byTag("input");
        search.value = query;
        search.oninput();
    }, flush: () => scheduled?.() };
}

test("card status pages reuse the filtered 912-row result while the search and status stay the same", async () => {
    const view = await cardStatusView();
    view.type("Entry");
    view.flush();
    const baseline = view.scans();
    for (let page = 0; page < 4; page++) view.find("Next Page").onclick();
    view.find("Previous Page").onclick();
    assert.ok(view.find("Showing 76–100 of 912"));
    assert.equal(view.byTag("ul").children.length, 25);
    assert.equal(view.scans() - baseline, 0, "five page changes must not scan all rows again");
    const filter = view.byTag("select");
    filter.value = "blocked";
    filter.onchange();
    assert.ok(view.find("No cards match the search."));
});

test("the filter lists only current statuses with counts and falls back to All when its last row changes state", async () => {
    const view = await cardStatusView(2);
    const filter = view.byTag("select");
    const options = () => filter.children.map(option => option.text);
    assert.deepEqual(options(), ["All statuses", "Not linked · creation not checked · 2"]);
    filter.value = "new";
    filter.onchange();
    const pending = view.find("Check New Cards on This Page").onclick();
    view.finish();
    await pending;
    assert.equal(filter.value, "");
    assert.deepEqual(options(), ["All statuses", "Ready to create in Anki · 2"]);
    assert.ok(view.find("Showing 1–2 of 2"));
});

test("late readiness results update row status without reporting on a different audit page", async () => {
    const view = await cardStatusView();
    const filter = view.byTag("select");
    filter.value = "new";
    filter.onchange();
    const pending = view.find("Check New Cards on This Page").onclick();
    view.find("Next Page").onclick();
    view.finish();
    await pending;
    assert.ok(view.find("Showing 26–50 of 887"));
    assert.equal(view.details.all().filter(el => el.text?.includes("No writes.")).length, 0);
    assert.ok(view.rows.slice(0, 25).every(row => row.status === "ready"));
    view.type("Entry 911");
    assert.equal(view.find("Check New Cards on This Page").disabled, true, "the pending search still shows the old page");
    view.flush();
    assert.ok(view.find("Showing 1–1 of 1"));
    assert.equal(view.find("Check New Cards on This Page").disabled, false);
});

test('audit sections use the settings labels for readable differences, format failures and per-note read errors', async () => {
    const { issueSettingLabel } = require('../src/sync-outcome.ts')
    const modules = await load(['sync-audit-ui', 'audit-card-status', 'card-export-diagnostics'], {
        ReviewModal: class {}, syncAuditDeckKey: value => value, isDuplicateFirstFieldErrorMessage: () => false,
    })
    const result = auditSummary(0)
    result.startedAt = new Date().toISOString()
    result.counts.filesScanned = 1
    const base = { path: 'EnDic26.md', fields: [], missingTags: [], extraTags: [], decks: [], complete: true }
    result.differences = [
        { ...base, id: 11, fields: [{ name: '-FW', kind: 'different' }] },
        { ...base, id: 12, fields: [{ name: '-NW', kind: 'missing' }] },
        { ...base, id: 13, model: { actual: 'Basic', expected: 'EnDic26' } },
    ]
    result.unparsedIds = [
        { id: 14, path: 'Unknown.md', line: 4, formatIssue: { line: 1, code: 'unknown-note-type', message: 'Unknown Anki note type “Missing”.' } },
        { id: 15, path: 'Loose.md', line: 1 },
    ]
    result.ankiErrors = ['notesInfo: invalid card list for note 16', 'getDecks: no response']
    for (const [language, t] of [[0, en => en], [1, (_en, ru) => ru]]) {
        const report = modules['sync-audit-ui'].formatSyncAuditMarkdown(result, false, undefined, t)
        for (const [kind, count] of [['format', 2], ['ankiRead', 2], ['marker', 1]]) {
            assert.ok(report.includes('## ' + issueSettingLabel(kind, t) + ' · ' + count), report)
        }
        assert.ok(report.includes((language ? 'Разные значения полей' : 'Different field values') + ' · 1'))
        assert.ok(report.includes(issueSettingLabel('collision', t) + ' · 0'))
        assert.ok(report.includes(language ? 'Проверка данных Anki не завершена · 1' : 'Anki verification incomplete · 1'))
        assert.ok(report.includes('16'))
    }
})

test('audit isolates a confirmed two-way collision and groups duplicate first values independently of duplicate IDs', async () => {
    const { issueSettingLabel } = require('../src/sync-outcome.ts')
    const modules = await load(['sync-audit-ui', 'audit-card-status'], {
        ReviewModal: class {}, syncAuditDeckKey: value => value, isDuplicateFirstFieldErrorMessage: () => false,
        OneWayHistory: { open: async () => ({ get: () => ({ fields: { Front: 'old', Back: 'before' } }) }) },
        BidirectionalState: { open: async () => ({ get: () => ({ base: { front: 'old', back: 'before', tags: [] },
            pairReceipt: { model: 'Basic', front: 'old', back: 'before' } }) }) },
        matchesConfirmedField: (hash, text) => hash === text, oneWayFieldDigest: text => text.normalize('NFC'),
    })
    const cards = modules['audit-card-status']
    for (const mode of [false, true]) {
        const result = auditSummary(2)
        result.ankiDeckExists = true
        result.startedAt = new Date().toISOString()
        result.differences = [{ id: 11, path: 'One.md', complete: true, decks: [], missingTags: [], extraTags: [], fields: [
            { name: 'Front', expected: 'left', actual: 'right', kind: 'different' },
            { name: 'Back', expected: 'before', actual: 'updated', kind: 'different' },
        ] }]
        cards.rememberAuditLinkedRows(result, [{ id: 11, path: 'One.md', model: 'Basic', status: 'different' }])
        await cards.classifyAuditFieldChanges({ settings: { BIDIRECTIONAL_SYNC: mode }, fields_dict: { Basic: ['Front', 'Back'] },
            app: { vault: { adapter: {} } }, manifest: { dir: 'plugin' } }, result, 'P')
        assert.deepEqual(Array.from(cards.auditCollisionFields(result, 11) ?? []), mode ? ['Front'] : [])
        const source = { path: 'Cards.md', count: 2, lines: [3, 10] }
        result.unlinked = [source]
        const budget = { count: 0, bytes: 2000 }
        for (const line of source.lines) cards.addAuditUnlinkedCard(source, line, 'Front', {
            modelName: 'Basic', deckName: 'Deck', fields: { Front: 'repeat', Back: String(line) } }, budget)
        const groups = cards.auditFirstFieldDuplicates(result)
        assert.equal(groups.length, 1)
        assert.deepEqual([groups[0].line, groups[0].otherSources[0].line], [3, 10])
        const report = modules['sync-audit-ui'].formatSyncAuditMarkdown(result, false, undefined, en => en)
        assert.ok(report.includes(issueSettingLabel('duplicateFirstField', en => en) + ' · 1'))
        assert.ok(report.includes(issueSettingLabel('duplicateId', en => en) + ' · 0'))
        assert.ok(report.includes(issueSettingLabel('collision', en => en) + (mode ? ' · 1' : ' · 0')))
    }
})
