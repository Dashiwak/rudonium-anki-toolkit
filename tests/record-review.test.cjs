// SPDX-License-Identifier: GPL-3.0-only
// Exercise production review controllers with a small desktop host and isolated Anki data.
"use strict";
const createClassList = require('./dom-class-list.cjs');
const assert = require("node:assert/strict");
const overlay = require("../Build/overlay-source.cjs");
const { readFileSync } = require("node:fs");
const { stripTypeScriptTypes } = require("node:module");
const { SourceTextModule, SyntheticModule } = require("node:vm");
const { test } = require("node:test");
const english = text => text;

class Element extends EventTarget {
    constructor(tag, options = {}) {
        super();
        this.tag = tag;
        this.nodeType = 1;
        this.text = options.text || "";
        this.attributes = { ...options.attr };
        this.children = [];
        this.classList = createClassList();
        this.classList.add(...(Array.isArray(options.cls) ? options.cls : (options.cls || "").split(/\s+/).filter(Boolean)));
        this.ownerDocument = page;
        this.disabled = false;
        this.isConnected = true;
    }
    get textContent() { return this.text + this.children.map(child => child.textContent).join(" "); }
    set textContent(text) { this.text = text; this.children = []; }
    append(...children) {
        for (const child of children) {
            if (child.parent) child.parent.children = child.parent.children.filter(item => item !== child);
            child.parent = this;
            this.children.push(child);
        }
    }
    get childNodes() { return this.children; }
    replaceChildren(...children) { this.empty(); this.append(...children); }
    remove() { if (this.parent) this.parent.children = this.parent.children.filter(item => item !== this); this.parent = undefined; }
    createEl(tag, options) { const el = new Element(tag, options); this.append(el); return el; }
    setAttribute(name, value) { this.attributes[name] = value; }
    removeAttribute(name) { delete this.attributes[name]; }
    createSpan(options) { return this.createEl("span", options); }
    createDiv(options) { return this.createEl("div", options); }
    setText(text) { this.textContent = text; }
    focus() { this.ownerDocument.focused = this; }
    empty() { this.text = ""; this.children = []; }
    match(predicate) { return predicate(this) ? this : this.children.map(child => child.match(predicate)).find(Boolean); }
    contains(node) { return this.match(element => element === node) !== undefined; }
    button(label) { return this.match(el => el.tag === "button" && el.text === label); }
}
const page = {
    createDocumentFragment: () => new Element("fragment"),
    createElement: tag => new Element(tag),
    defaultView: { focus() {}, requestAnimationFrame: callback => callback() },
};
page.body = new Element("body");
function arrowFor(root, menuLabel = "More skip options") {
    return root.match(el => el.tag === "button" && el.attributes["aria-label"] === menuLabel);
}
class TFile { constructor(path) { this.path = path; } }
class MarkdownView {
    containerEl = new Element("editor");
    editor = {
        getValue: () => "Question :: Answer\n<!--ID: 101-->",
        lineCount: () => 2, getLine: line => line === 0 ? "Question :: Answer" : "<!--ID: 101-->",
        setSelection: (from, to) => { this.selection = { from, to }; }, scrollIntoView() {}, focus() {},
    };
    getMode() { return "source"; }
}
class Modal {
    constructor(app) {
        this.app = app;
        this.modalEl = new Element("modal");
        this.titleEl = this.modalEl.createDiv();
        this.contentEl = this.modalEl.createDiv();
    }
    open() { this.app.modal = this; this.onOpen?.(); }
    close() { this.app.modal = undefined; this.onClose?.(); }
}
class ItemView {
    constructor(leaf) { this.leaf = leaf; this.app = leaf.app; this.contentEl = new Element("pane"); }
}
const notices = [];
class Notice {
    constructor(fragment, duration) {
        this.containerEl = new Element("div", { cls: "notice" });
        this.messageEl = this.containerEl.createDiv({ cls: "notice-message" });
        this.messageEl.append(fragment);
        this.el = fragment;
        this.duration = duration;
        notices.push(this);
    }
    setMessage(fragment) { this.messageEl.empty(); this.messageEl.append(fragment); this.el = fragment; return this; }
    hide() { this.hidden = true; }
}

async function loadModules(search, noticesOnly = false, overrides = {}) {
    const names = ["sync-outcome", "export-review-ui", "issue-badge", "dialog-confirmation", "dialog-confirmation-core", "status-notice"];
    if (!noticesOnly) names.push("obsidian-navigation", "sync-difference-ui", "audit-repair-ui", "bidirectional-ui", "duplicate-review-ui");
    const modules = new Map();
    const sourceTexts = new Map();
    for (const name of names) {
        const raw = readFileSync(overlay.file(name + ".ts"), "utf8");
        const code = stripTypeScriptTypes(raw, { mode: "transform" });
        sourceTexts.set("./" + name, code);
        modules.set("./" + name, new SourceTextModule(code));
    }
    const api = {
        Modal, ReviewModal: Modal, ItemView, Notice, MarkdownView, TFile, uiFor: () => english, englishUi: english, uiDiagnostic: text => String(text),
        findIdMarkers(text) { return [...text.matchAll(/ID: (\d+)/g)].map(match => ({
            id: Number(match[1]), line: text.slice(0, match.index).split("\n").length,
            column: match.index - text.lastIndexOf("\n", match.index) - 1 })); },
        installModalLayout() {}, setIcon(el, name) { el.icon = name; },
        exportCardIssueText: issue => "Missing ID " + issue.id, localizeExportError: text => String(text),
        readPendingAuditRepairs: async () => [], searchAuditRepairMatches: async () => search,
        sameFieldValue: (a, b) => a === b, ...overrides,
    };
    const imports = new Map([["./anki", new Set()]]);
    for (const source of sourceTexts.values()) {
        for (const [, bindings, path] of source.matchAll(/\bimport\s*\{([^}]+)\}\s*from\s*'([^']+)'/g)) {
            if (modules.has(path)) continue;
            const keys = imports.get(path) || new Set();
            for (const key of bindings.split(",").map(k => k.trim()).filter(Boolean)) keys.add(key);
            imports.set(path, keys);
        }
    }
    for (const [path, names] of imports) {
        modules.set(path, new SyntheticModule([...names], function() {
            for (const key of names) this.setExport(key, api[key] ?? (() => { throw new Error("Unexpected host call: " + key); }));
        }));
    }
    for (const mod of modules.values()) {
        if (mod.status === "unlinked") await mod.link(path => { assert.ok(modules.has(path), path); return modules.get(path); });
        if (mod.status === "linked") await mod.evaluate();
    }
    return Object.fromEntries([...modules.entries()].filter(([id]) => sourceTexts.has(id)).map(([id, mod]) => [id, mod.namespace]));
}

function makeHost() {
    const file = new TFile("Test.md");
    const leaves = [];
    const setting = {
        containerEl: new Element("settings"), activeTab: { id: "rudonium-anki-toolkit", containerEl: new Element("tab") },
        close() { this.containerEl.isConnected = this.activeTab.containerEl.isConnected = false; },
        open() { this.containerEl.isConnected = this.activeTab.containerEl.isConnected = true; }, openTabById(id) { this.opened = id; },
    };
    const app = { vault: { getAbstractFileByPath: path => path === file.path ? file : null }, setting };
    let makeView;
    app.workspace = {
        getLeaf() {
            const view = new MarkdownView();
            const leaf = { view, openFile: async file => { view.file = file; }, getViewState: () => ({ state: { source: true } }) };
            leaves.push(leaf);
            return leaf;
        },
        getRightLeaf() {
            const leaf = {
                app, async setViewState() { this.view = makeView(this); await this.view.onOpen(); },
                detach() { this.detached = true; void this.view.onClose(); },
            };
            leaves.push(leaf);
            return leaf;
        },
        getActiveViewOfType(Type) { return this.active?.view instanceof Type ? this.active.view : null; },
        getLeavesOfType: type => leaves.filter(leaf => !leaf.detached && leaf.view?.getViewType?.() === type),
        revealLeaf: async () => {}, setActiveLeaf(leaf) { this.active = leaf; },
    };
    const plugin = { app, settings: {}, manifest: { id: setting.activeTab.id }, registerView(_, make) { makeView = make; }, register() {} };
    return { plugin, file, leaves };
}

test("numbered issue notice opens the selected repair, or advances to the next card and audits its deck", async () => {
    global.document = page;
    global.createFragment = () => page.createDocumentFragment();
    const modules = await loadModules(undefined, true);
    const { plugin } = makeHost();
    const report = modules["./export-review-ui"];
    const cards = [101, 102, 103].map(id => ({ path: "Test.md", issue: { id, line: 2, code: "missing-id", deck: "D" + id } }));
    const fixed = [];
    let auditDeck;
    const show = () => report.showMissingAnkiCardNotice(plugin.app, cards, english, deck => { auditDeck = deck; }, undefined,
        { repair: async card => { fixed.push(card.issue.id); return "fixed"; }, persist: async () => {} });
    const click = async (notice, label) => {
        notice.el.button(label).onclick({ stopPropagation() {} });
        await new Promise(setImmediate);
    };
    const initial = show();
    const first = notices.at(-1);
    assert.equal(first.duration, 0);
    assert.match(first.el.textContent, /Error code: 2.*Missing ID 101/);
    const buttons = first.el.match(el => el.classList.contains("rudonium-notice-actions")).children;
    assert.deepEqual(buttons.slice(0, 2).map(b => b.text), ["", "Run Audit"]);
    assert.ok(buttons[2].button("Skip this record"));
    assert.equal(buttons[2].match(el => el.attributes.role === "menu").hidden, true);
    assert.ok(buttons[0].button("Unlink missing note").classList.contains("mod-cta"));
    assert.ok(buttons[0].button("Review card link…"));
    await click(first, "Unlink missing note");
    assert.equal(await initial, false, "the current plan is invalid once the source has been repaired");
    assert.deepEqual(fixed, [101]);
    const secondRun = show();
    await click(notices.at(-1), "Skip this record");
    const second = notices.at(-1);
    assert.match(second.el.textContent, /Missing ID 102/);
    await click(second, "Run Audit");
    assert.equal(auditDeck, "D102");
    assert.equal(await secondRun, false);
});

test("Skip this type applies only to its kind in this scan and a stale notice cannot affect a new scan", async () => {
    global.createFragment = () => page.createDocumentFragment();
    const modules = await loadModules(undefined, true);
    const app = makeHost().plugin.app;
    const { showMissingAnkiCardNotice } = modules["./export-review-ui"];
    const cards = ["missing-id", "missing-id", "unmatched-id"].map((code, index) =>
        ({ path: index + ".md", issue: { id: 101 + index, line: 1, code } }));
    const seen = [], once = [], saved = [];
    const show = batch => showMissingAnkiCardNotice(app, batch, english, undefined, undefined,
        { onSkip: card => seen.push(card.issue.id), skipType: type => once.push(type), persist: async type => { saved.push(type); } });
    const click = async (notice, label) => {
        notice.el.button(label).onclick({ stopPropagation() {} });
        await new Promise(setImmediate);
    };
    const initial = show(cards);
    const first = notices.at(-1);
    arrowFor(first.el).onclick({ stopPropagation() {} });
    await click(first, "Skip errors of this type (Error code: 2) for this run");
    assert.deepEqual(seen, [101, 102]);
    assert.deepEqual(once, ["obsidianOnly"]);
    assert.deepEqual(saved, []);
    const third = notices.at(-1);
    assert.match(third.el.textContent, /Missing ID 103/);
    arrowFor(third.el).onclick({ stopPropagation() {} });
    await click(third, "Always skip errors of this type (Error code: 7)");
    assert.equal(page.focused.text, "No");
    assert.deepEqual(saved, []);
    app.modal.contentEl.button("Yes").onclick();
    await new Promise(setImmediate);
    assert.equal(await initial, true);
    assert.deepEqual(saved, ["marker"]);
    assert.deepEqual(seen, [101, 102, 103]);
    assert.match(notices.at(-1).el.textContent, /Skipped 3 notes\./);
    const restarted = show(cards);
    const previous = notices.at(-1);
    const last = show([cards[2]]);
    const current = notices.at(-1);
    assert.equal(await restarted, false);
    await click(previous, "Skip errors of this type (Error code: 2) for this run");
    assert.equal(notices.at(-1), current);
    assert.equal(current.hidden, undefined);
    await click(current, "Skip this record");
    assert.equal(await last, true);
});

test("a visible settings tab without a shell provides a return path and a hidden cached tab is ignored", async () => {
    const modules = await loadModules();
    const nav = modules["./obsidian-navigation"];
    const { plugin, file, leaves } = makeHost();
    const settings = plugin.app.setting;
    delete settings.containerEl;
    const tab = settings.activeTab.containerEl;
    let open = true, closes = 0;
    tab.getClientRects = () => open ? [{}] : [];
    settings.open = () => { open = true; };
    settings.close = () => { open = false; closes++; };
    nav.registerRecordReview(plugin);
    await nav.openObsidianFile(plugin.app, file.path);
    assert.equal(closes, 1);
    assert.ok(leaves[1].view.contentEl.button("Return to settings"));
    await nav.openObsidianFile(plugin.app, file.path);
    assert.equal(closes, 1);
    assert.equal(leaves.length, 2);
});

test("repair review docks with live state, keeps page content, and closes with its workspace tab", async () => {
    global.document = page;
    global.createFragment = () => page.createDocumentFragment();
    global.DOMParser = class { parseFromString(text) { return { body: { textContent: text } }; } };
    const { plugin, leaves } = makeHost();
    const row = id => ({
        id, source: { id, path: "Test.md", line: 1, endLine: 2, markerLine: 2, fields: { Front: "Question" }, firstField: "Question" },
        candidates: [],
    });
    const rows = [row(101), row(102)];
    rows[1].source.wholePage = true;
    const modules = await loadModules({ rows, deck: "D", profile: "P" });
    modules["./obsidian-navigation"].registerRecordReview(plugin);
    const result = { deck: "D", ankiProfile: { active: "P" }, obsidianOnly: [] };
    modules["./audit-repair-ui"].openAuditRepair(plugin, result, () => {}, 101);
    await new Promise(resolve => setImmediate(resolve));
    const modal = plugin.app.modal;
    const content = modal.contentEl;
    assert.ok(content.textContent.includes("Record 1 of 2"));
    assert.ok(content.textContent.includes("No match in Anki"));
    assert.equal(content.button("Delete Card in Anki"), undefined);
    assert.ok(content.button("Delete Card in Obsidian"));
    await content.button("Show Record in Obsidian").onclick();
    assert.equal(plugin.app.modal, undefined);
    const dock = modal.dock;
    assert.ok(dock.contentEl.children.includes(content));
    assert.equal(plugin.app.workspace.active, leaves[0]);
    content.button("Next").onclick();
    assert.ok(content.textContent.includes("Record 2 of 2"));
    assert.equal(content.button("Delete Card in Obsidian"), undefined);
    content.button("Select multiple").onclick();
    assert.equal(content.button("Delete Card in Obsidian"), undefined);
    content.button("Review one record").onclick();
    content.button("Previous").onclick();
    content.button("Delete Card in Obsidian").onclick();
    assert.ok(content.button("Confirm Action"));
    assert.equal(page.focused, content.button("Back to Records"));
    modal.close();
    assert.equal(modal.dock, dock, "closing a confirmation returns to the records");
    assert.equal(content.button("Confirm Action"), undefined);
    content.button("Delete Card in Obsidian").onclick();
    content.button("Back to Records").onclick();
    await content.button("Show Record in Obsidian").onclick();
    assert.equal(leaves.length, 2);
    dock.leaf.detach();
    assert.equal(modal.dock, undefined);
    assert.equal(content.children.length, 0);
});

test("bidirectional preview requires a decision for each conflict, highlights edits and allows explicit skips", async () => {
    const { "./bidirectional-ui": ui } = await loadModules();
    const app = {};
    const front = { key: "42:front", field: "Front", decision: "conflict", recommendedSide: "anki",
        obsidian: "A🙂X middle Y!", anki: "A🙂1 middle 2!" };
    const back = { key: "42:back", field: "Back", decision: "conflict", obsidian: "Bahnhof", anki: "" };
    let result;
    ui.openBidirectionalPreview(app, {scopeLabel: "Vault", profile: "Default", scanned: 1, canApply: false,
        rows: [{id: 42, path: "Вокзал.md", changes: [front, back]}]}, async choices => { result = Object.fromEntries(choices); });
    const tree = app.modal.contentEl;
    const button = (field, action) => tree.match(el => el.tag === "button" && el.attributes["aria-label"] === field + " · " + action);
    const fromAnki = "Use the Anki value in Obsidian", fromObsidian = "Use the Obsidian value in Anki";
    const submit = tree.button("Apply Sync");
    assert.equal(button("Front", fromAnki).attributes["aria-pressed"], "true");
    assert.ok(submit.disabled);
    for (const edit of ["X", "1", "Y", "2", "∅"]) assert.ok(tree.match(el => el.tag === "mark" && el.text === edit), edit);
    button("Back", fromAnki).onclick();
    assert.equal(submit.disabled, false);
    button("Front", "Skip").onclick();
    assert.equal(button("Front", "Skip").attributes["aria-pressed"], "true");
    assert.equal(submit.disabled, false);
    assert.match(tree.textContent, /Unresolved conflicts: 0 · Skipped: 1/);
    button("Front", fromObsidian).onclick();
    assert.equal(button("Front", fromObsidian).attributes["aria-pressed"], "true");
    assert.equal(button("Front", fromAnki).attributes["aria-pressed"], "false");
    assert.match(tree.textContent, /To Anki: 1 · To Obsidian: 1 · Unresolved conflicts: 0/);
    submit.onclick();
    assert.deepEqual(result, {"42:front":"obsidian", "42:back":"anki"});
});

test("bidirectional preview can reverse a verified field, explain blocked rows and protect restricted directions", async () => {
    const { "./bidirectional-ui": ui } = await loadModules();
    const app = {}, common = { scopeLabel: "Vault", profile: "Default", scanned: 1 };
    let choices;
    const callback = async selected => { choices = Object.fromEntries(selected); };
    const row = {id: 21, path: "Card.md", changes: []};
    ui.openBidirectionalPreview(app, {...common, rows: [{...row, issues: ["Unknown field order"]}], canApply: false}, callback);
    let tree = app.modal.contentEl;
    assert.ok(tree.button("Apply Sync").disabled);
    assert.match(tree.textContent, /No safe changes to apply/);
    assert.ok(!tree.button("Obsidian ← Anki"));
    ui.openBidirectionalPreview(app, {...common, rows: [], canApply: false}, callback);
    assert.match(app.modal.contentEl.textContent, /No changes to apply/);
    ui.openBidirectionalPreview(app, {...common, canApply: true, rows: [{...row, changes: [
        {key:"21:front", field:"Front", decision:"obsidian", canChooseDirection:true, obsidian:"new", anki:"old"},
        {key:"21:source:File", field:"File", decision:"obsidian", obsidian:"file", anki:""},
        {key:"21:suspension", field:"Status", decision:"conflict", allowedSide:"anki", obsidian:"Active", anki:"Paused"},
    ]}]}, callback);
    tree = app.modal.contentEl;
    const button = (field, action) => tree.match(el => el.tag === "button" && el.attributes["aria-label"] === field + " · " + action);
    assert.ok(!button("File", "Use the Anki value in Obsidian"));
    assert.ok(!button("Status", "Use the Obsidian value in Anki"));
    const reverse = button("Front", "Use the Anki value in Obsidian");
    assert.equal(reverse.text, "Obsidian ← Anki");
    reverse.onclick();
    tree.button("Apply Sync").onclick();
    assert.deepEqual(choices, {"21:front":"anki"});
});

test("one-way preview applies quiet separator repairs with selected notes and does not touch deselected siblings", async () => {
    const { "./export-review-ui": ui } = await loadModules();
    const app = {};
    const repair = id => ({ kind: "spacing", key: "spacing:" + id, id, values: [{ name: "Markdown", before: "A:: B", after: "A :: B" }] });
    const field = id => ({ kind: "field", key: "field:" + id, id, values: [{ name: "Back", before: "A", after: "B" }] });
    const row = operations => ({ path: "Cards.md", operations, added: 0, updated: 0, moved: 0, deleted: 0 });
    let submitted;
    const show = operations => {
        ui.openExportPreview(app, [row(operations)], value => { submitted = value; }, "", english);
        const tree = app.modal.contentEl;
        assert.doesNotMatch(tree.textContent, /spacing|A:: B/i);
        return tree;
    };
    show([repair(1)]).button("Export Changes").onclick();
    assert.deepEqual([...submitted.paths.get("Cards.md")], ["spacing:1"]);
    const tree = show([field(1), repair(1), field(2), repair(2), repair(3)]);
    const input = tree.match(el => el.tag === "input" && el.attributes["aria-label"]?.includes("Anki ID 2"));
    input.checked = false;
    input.onchange();
    tree.button("Export Changes").onclick();
    assert.deepEqual([...submitted.paths.get("Cards.md")], ["field:1", "spacing:1"]);
});

test("cancelling a skip preference save cannot replace a newer export notice or resume the previous scan", async () => {
    global.document = page;
    global.createFragment = () => page.createDocumentFragment();
    const modules = await loadModules(undefined, true);
    const { plugin } = makeHost();
    const review = modules["./export-review-ui"];
    const card = (id, code) => ({ path: "Test.md", issue: { id, code, line: 2 } });
    let saved;
    const writing = new Promise(resolve => { saved = resolve; });
    const first = review.showMissingAnkiCardNotice(plugin.app, [card(1, "missing-id"), card(2, "unmatched-id")],
        english, undefined, undefined, { persist: () => writing });
    const click = (notice, label) => notice.el.button(label).onclick({ stopPropagation() {} });
    arrowFor(notices.at(-1).el).onclick({ stopPropagation() {} });
    const clicked = click(notices.at(-1), "Always skip errors of this type (Error code: 2)");
    plugin.app.modal.contentEl.button("Yes").onclick();
    await new Promise(setImmediate);
    const second = review.showMissingAnkiCardNotice(plugin.app, [card(3, "missing-id")], english);
    const fresh = notices.at(-1);
    saved();
    await clicked;
    assert.equal(notices.at(-1), fresh, "a pending save for the first notice must never draw over the next scan");
    assert.equal(await first, false);
    await click(fresh, "Skip this record");
    assert.equal(await second, true);
});

test("opening a report selects the current unsaved editor without a second copy or disk reload", async () => {
    global.document = page;
    const modules = await loadModules();
    const { plugin, file, leaves } = makeHost();
    const workspace = plugin.app.workspace;
    const existing = workspace.getLeaf("tab");
    existing.view.file = file;
    existing.view.getViewType = () => "markdown";
    existing.view.editor.getValue = () => "New line in the active editor";
    existing.openFile = () => assert.fail("reloading an open file can discard the editor’s live contents");
    workspace.active = existing;
    modules["./obsidian-navigation"].registerRecordReview(plugin);
    await modules["./obsidian-navigation"].openObsidianFile(plugin.app, file.path, undefined, editor => {
        assert.equal(editor.getValue(), "New line in the active editor");
    });
    assert.equal(workspace.active, existing);
    assert.equal(leaves.filter(leaf => leaf.view instanceof MarkdownView).length, 1);
});

test("Russian notices show seven error codes, an unnumbered conflict and three visible commands, including Anki-only ID copying", async t => {
    global.createFragment = () => page.createDocumentFragment();
    const modules = await loadModules(undefined, true);
    const { showSyncIssueDecision } = modules["./export-review-ui"];
    const app = makeHost().plugin.app, ru = (_en, russian) => russian;
    const types = ["bidi-collision", "anki-only", "missing-id", "duplicate-first-field", "duplicate-id", "unknown-note-type", "anki-note-read", "unmatched-id"];
    let copied = "";
    const original = Object.getOwnPropertyDescriptor(globalThis.navigator, "clipboard");
    Object.defineProperty(globalThis.navigator, "clipboard", { configurable: true, value: { writeText: async value => { copied = value; } } });
    t.after(() => { if (original) Object.defineProperty(globalThis.navigator, "clipboard", original); else delete globalThis.navigator.clipboard; });
    for (const [index, code] of types.entries()) {
        const card = { path: code === "anki-only" ? "" : "Первый.md", issue: { id: 1700000000001, line: 12, code, message: "x" } };
        if (code === "duplicate-id") card.locations = [{ path: "Первый.md", line: 12 }, { path: "Второй.md", line: 17 }];
        const calls = [];
        const choice = showSyncIssueDecision(app, card, ru, { repair: async (_signal, primary) => { calls.push(primary); return "back"; }, audit() {}, persist: async () => assert.fail() });
        const el = notices.at(-1).el;
        assert.ok(notices.at(-1).containerEl.classList.contains("rudonium-native-issue"));
        assert.ok(notices.at(-1).messageEl.classList.contains("rudonium-notice-message"));
        const badge = el.match(row => row.classList.contains("rudonium-issue-code"));
        if (code === "bidi-collision") {
            assert.equal(badge, undefined);
            assert.ok(!el.textContent.includes("Код ошибки:"));
        } else {
            assert.equal(badge.textContent, "Код ошибки: " + index);
            assert.equal(badge.attributes.title, undefined);
            assert.ok(badge.attributes["aria-description"].length > 20);
            assert.equal(badge.children[0].textContent, String(index));
        }
        const names = ["Конфликт правок", "Запись только в Anki", "Запись только в Obsidian", "Дубликат первого поля",
            "Дубликат ID", "Нераспознанный формат или тип записи", "Не удалось прочитать данные записи Anki", "Непривязанный или повреждённый маркер ID"];
        assert.equal(el.match(node => node.classList.contains("rudonium-issue-heading")).children[0].textContent, names[index]);
        const review = ["Сравнить правки…", "Просмотреть запись Anki…", "Проверить связь карточки…", "Сравнить первые поля…",
            "Сравнить связи ID…", "Проверить формат карточки…", "Проверить запись в Anki…", "Проверить маркер ID…"];
        for (const label of [review[index], "Провести аудит", "Пропустить эту запись", "▾"]) assert.ok(el.button(label));
        if (code === "anki-only") {
            await el.button("Скопировать ID").onclick({ stopPropagation() {} });
            assert.equal(copied, "1700000000001");
            assert.match(el.textContent, /ID скопирован/);
        }
        if (code === "duplicate-id") {
            assert.ok(el.match(row => row.attributes["aria-label"] === "Открыть в Obsidian · Первый.md · строка 12"));
            assert.ok(el.match(row => row.attributes["aria-label"] === "Открыть в Obsidian · Второй.md · строка 17"));
        }
        const fixes = arrowFor(el, "Другие варианты исправления");
        const primary = ["Выбрать значение поля…", "Восстановить в Obsidian…", "Убрать связь с отсутствующей записью",
            "Изменить первое поле…", "Выбрать владельца ID…", "Исправить формат карточки…", "Прочитать запись снова", "Убрать маркер ID"];
        await fixes.parent.button(primary[index]).onclick({ stopPropagation() {} });
        const secondary = fixes.parent.button(review[index]);
        assert.equal(secondary.attributes.role, "menuitem");
        await secondary.onclick({ stopPropagation() {} });
        assert.deepEqual(calls, [true]);
        fixes.onclick({ stopPropagation() {} });
        assert.equal(page.focused, secondary);
        await secondary.onclick({ stopPropagation() {} });
        assert.deepEqual(calls, [true, false]);
        const arrow = arrowFor(el, "Другие варианты пропуска"), menu = arrow.parent.match(row => row.attributes.role === "menu");
        arrow.onkeydown({ key: "ArrowUp", preventDefault() {}, stopPropagation() {} });
        const always = el.button(code === "bidi-collision" ? "Всегда пропускать спорные поля" : "Всегда пропускать ошибки данного типа (Код ошибки: " + index + ")");
        assert.equal(page.focused, el.button("Остановить синхронизацию"));
        menu.onkeydown({ key: "Escape", preventDefault() {}, stopPropagation() {} });
        assert.equal(page.focused, arrow);
        assert.equal(menu.hidden, true);
        arrow.onclick({ stopPropagation() {} });
        const rejected = always.onclick({ stopPropagation() {} });
        assert.equal(page.focused.text, "Нет");
        assert.ok(app.modal.contentEl.textContent.includes(code === "bidi-collision" ? "Настройки синхронизации → Конфликт правок" : "Ошибки синхронизации → " + names[index] + " (Код ошибки: " + index + ")"));
        app.modal.contentEl.button("Нет").onclick();
        await rejected;
        await el.button("Пропустить эту запись").onclick({ stopPropagation() {} });
        assert.equal(await choice, "skip");
    }
});

test("the split skip menu stays open for focus inside and closes without applying a choice when focus leaves", async () => {
    global.createFragment = () => page.createDocumentFragment();
    const modules = await loadModules(undefined, true);
    const review = modules["./export-review-ui"];
    const card = { path: "A.md", issue: { code: "missing-id", line: 1, id: 12, message: "x" } };
    const decision = review.showSyncIssueDecision(makeHost().plugin.app, card, english, { repair: async () => "fixed" });
    const notice = notices.at(-1), arrow = arrowFor(notice.el), split = arrow.parent;
    const menu = arrow.parent.match(el => el.attributes.role === "menu");
    const event = relatedTarget => Object.assign(new Event("focusout"), { relatedTarget });
    for (const outside of [notice.el.button("Review card link…"), null, new EventTarget()]) {
        arrow.onclick({ stopPropagation() {} });
        split.dispatchEvent(event(menu.children[0]));
        assert.equal(menu.hidden, false);
        assert.equal(arrow.attributes["aria-expanded"], "true");
        split.dispatchEvent(event(outside));
        assert.equal(menu.hidden, true);
        assert.equal(arrow.attributes["aria-expanded"], "false");
        assert.equal(notice.hidden, undefined);
    }
    await notice.el.button("Skip this record").onclick({ stopPropagation() {} });
    assert.equal(await decision, "skip");
});

test("the skip popup opens above a low notice, tracks its anchor and releases outside listeners on dismissal", async t => {
    global.createFragment = () => page.createDocumentFragment();
    const listeners = new Map(), values = new Map();
    let top = 260;
    Element.prototype.showPopover = function () { this.inTopLayer = true; };
    Element.prototype.hidePopover = function () { this.inTopLayer = false; };
    Element.prototype.getBoundingClientRect = function () {
        return this.attributes.role === "menu" ? { width: 290, height: 85 } : { right: 749, top, bottom: top + 32 };
    };
    page.addEventListener = (name, callback) => listeners.set(name, callback);
    page.removeEventListener = (name, callback) => { if (listeners.get(name) === callback) listeners.delete(name); };
    Object.assign(page.defaultView, { innerWidth: 750, innerHeight: 305 });
    t.after(() => {
        for (const key of ["showPopover", "hidePopover", "getBoundingClientRect"]) delete Element.prototype[key];
        delete page.addEventListener;
        delete page.removeEventListener;
        delete page.defaultView.innerWidth;
        delete page.defaultView.innerHeight;
    });
    const { "./export-review-ui": review } = await loadModules(undefined, true);
    const app = makeHost().plugin.app;
    const decision = review.showSyncIssueDecision(app,
        { path: "A.md", issue: { code: "missing-id", line: 1, id: 21 } }, english, { repair: async () => "fixed" });
    const notice = notices.at(-1), arrow = arrowFor(notice.el);
    const menu = arrow.parent.match(el => el.attributes.role === "menu");
    menu.style = { setProperty: (key, value) => values.set(key, value) };
    assert.equal(menu.attributes.popover, "manual");
    assert.equal(arrow.attributes["aria-controls"], menu.attributes.id);
    assert.equal(menu.hidden, true);
    arrow.onclick({ stopPropagation() {} });
    assert.equal(menu.inTopLayer, true);
    assert.equal(values.get("--rudonium-menu-x"), "452px");
    assert.equal(values.get("--rudonium-menu-y"), "171px");
    top = 10;
    listeners.get("scroll")();
    assert.equal(values.get("--rudonium-menu-y"), "46px");
    listeners.get("pointerdown")({ composedPath: () => [menu, arrow.parent] });
    assert.equal(menu.hidden, false);
    listeners.get("pointerdown")({ composedPath: () => [notice.containerEl] });
    assert.equal(menu.inTopLayer, false);
    assert.equal(arrow.attributes["aria-expanded"], "false");
    assert.equal(listeners.size, 0);
    arrow.onclick({ stopPropagation() {} });
    notice.hide();
    assert.equal(listeners.size, 0);
    assert.equal(menu.inTopLayer, false);
    assert.equal(app.modal, undefined);
    arrow.onclick({ stopPropagation() {} });
    await notice.surface.button("Stop sync").onclick({ stopPropagation() {} });
    assert.equal(await decision, "cancel");
});

test("the issue notice waits out repair without covering it, returns on Back, and resumes once after saving", async () => {
    global.createFragment = () => page.createDocumentFragment();
    const { "./export-review-ui": review } = await loadModules(undefined, true);
    const app = makeHost().plugin.app, moves = [];
    let decide, opens = 0, fixes = 0;
    const run = review.showMissingAnkiCardNotice(app, [{ path: "A.md", issue: { code: "missing-id", line: 12, id: 12 } }],
        english, undefined, undefined, {
            summary: false,
            repair(_card, signal) { assert.equal(signal.aborted, false); opens++; return new Promise(resolve => { decide = resolve; }); },
            onFixed() { fixes++; },
        });
    run.then(result => moves.push(result));
    const notice = notices.at(-1), fix = notice.el.button("Unlink missing note");
    const click = () => fix.onclick({ stopPropagation() {} });
    const first = click();
    assert.equal(notice.containerEl.hidden, true);
    assert.equal(notice.containerEl.inert, true);
    notice.hide(); // Host evicts the covered notice while the real repair is open.
    assert.equal(notice.surface.hidden, true);
    assert.equal(notice.surface.inert, true);
    assert.equal(app.modal, undefined);
    await click();
    assert.equal(opens, 1);
    decide("back"); await first;
    assert.equal(notice.surface.hidden, false);
    assert.equal(notice.surface.inert, false);
    assert.equal(page.focused, fix);
    assert.deepEqual(moves, []);
    const second = click();
    decide("fixed"); await second;
    assert.equal(await run, false);
    assert.equal(fixes, 1);
    assert.equal(notice.hidden, true);
});

test("a paused audit owns the screen and resumes, rechecks, or stops only on the chosen action", async () => {
    global.createFragment = () => page.createDocumentFragment();
    const { "./export-review-ui": review } = await loadModules(undefined, true);
    for (const [result, decision] of [["continue", "skip"], ["recheck", "fixed"], ["stop", "cancel"]]) {
        let resolveAudit;
        const wait = review.showSyncIssueDecision(makeHost().plugin.app, { path: "A.md", issue: { code: "missing-id", line: 2, id: 5 } },
            english, { repair: async () => "fixed", audit(signal) {
                assert.equal(signal.aborted, false);
                return new Promise(resolve => { resolveAudit = resolve; });
            } });
        const notice = notices.at(-1), button = notice.el.button("Run Audit");
        const click = () => button.onclick({stopPropagation() {}});
        const back = click(); assert.equal(notice.containerEl.hidden, true);
        resolveAudit("back"); await back;
        assert.equal(notice.containerEl.hidden, false);
        assert.equal(page.focused, button);
        const leave = click(); resolveAudit(result); await leave;
        assert.equal(await wait, decision);
        assert.equal(notice.hidden, true);
    }
});

test("one-record skip suppresses all queued problems for that note while another ID still gets its own choice", async () => {
    global.createFragment = () => page.createDocumentFragment();
    const { "./export-review-ui": review } = await loadModules(undefined, true);
    const cards = [["missing-id", 11], ["unmatched-id", 11], ["missing-id", 12]]
        .map(([code, id]) => ({ path: "A.md", issue: { code, id, line: id } }));
    const seen = [];
    const result = review.showMissingAnkiCardNotice(makeHost().plugin.app, cards, english, undefined, undefined,
        { summary: false, onSkip: (card, scope) => seen.push([card.issue.id, scope]) });
    await notices.at(-1).el.button("Skip this record").onclick({ stopPropagation() {} });
    await new Promise(setImmediate);
    assert.deepEqual(seen, [[11, "record"], [11, "record"]]);
    assert.match(notices.at(-1).el.textContent, /Missing ID 12/);
    await notices.at(-1).el.button("Skip this record").onclick({ stopPropagation() {} });
    assert.equal(await result, true);
});

test("skipping successive lines confirms the previous location in the same accessible issue notice", async () => {
    global.createFragment = () => page.createDocumentFragment();
    const { "./export-review-ui": review } = await loadModules(undefined, true);
    const app = makeHost().plugin.app, queue = {}, start = notices.length;
    const show = (path, line, code = "unknown-note-type", id) => review.showSyncIssueDecision(app, { path, issue: { code, line, id } },
        (_en, ru) => ru, { repair: async () => "back" }, queue);
    const click = (button) => button.onclick({ stopPropagation() {} });
    const status = () => queue.notice.surface.match(el => el.classList.contains("rudonium-skip-feedback"));
    const first = show("Словарь/Чувство и ощущение.md", 241);
    const skip = queue.notice.surface.button("Пропустить эту запись");
    assert.ok(skip);
    page.activeElement = skip;
    await click(skip);
    assert.equal(await first, "skip");
    assert.equal(status().attributes.role, "status");
    assert.equal(status().text, "Пропущена запись: Чувство и ощущение.md, строка 241.");
    page.activeElement = page.body;
    const second = show("Словарь/Чувство и ощущение.md", 254);
    assert.equal(status().attributes["aria-atomic"], "true");
    assert.match(status().text, /строка 241\. Следующая: Чувство и ощущение\.md, строка 254\./);
    assert.ok(page.focused.classList.contains("rudonium-issue-header"));
    const sourceEditor = new Element("textarea");
    page.activeElement = sourceEditor;
    sourceEditor.focus();
    await click(queue.notice.surface.button("Пропустить эту запись"));
    assert.equal(await second, "skip");
    const remote = show("", 1, "anki-only", 123);
    assert.match(status().text, /строка 254\. Следующая: ID 123\./);
    assert.equal(page.focused, sourceEditor);
    await click(queue.notice.surface.button("Пропустить эту запись"));
    assert.equal(await remote, "skip");
    assert.equal(status().text, "Пропущена запись: ID 123.");
    assert.equal(notices.length, start + 1);
    queue.notice.hide();
    delete page.activeElement;
});

test("two duplicate-ID location buttons open their own current Markdown lines", async () => {
    global.createFragment = () => page.createDocumentFragment();
    const selections = [];
    const { "./export-review-ui": review } = await loadModules(undefined, true, {
        async openObsidianFile(_app, path, _origin, visit) {
            assert.equal(path, "Questions.md");
            visit({ getValue: () => "Austria\nID: 42\nAustralia\nID: 42",
                setCursor: position => selections.push(position), scrollIntoView() {} });
        },
    });
    const card = { path: "Questions.md", issue: { code: "duplicate-id", line: 2, id: 42 },
        locations: [{ path: "Questions.md", line: 2 }, { path: "Questions.md", line: 4 }] };
    const decision = review.showSyncIssueDecision(makeHost().plugin.app, card, english, { repair: async () => "fixed" });
    const el = notices.at(-1).el;
    for (const n of [2, 4]) {
        const link = el.match(row => row.attributes["aria-label"] === "Open in Obsidian · Questions.md · line " + n);
        assert.equal(link.children[0].icon, "file-text");
        assert.equal(link.children.at(-1).icon, "chevron-right");
        link.onclick({ stopPropagation() {} });
    }
    await new Promise(setImmediate);
    assert.deepEqual(selections.map(x => x.line), [1, 3]);
    await el.button("Skip this record").onclick({ stopPropagation() {} });
    assert.equal(await decision, "skip");
});

test("export windows keep file commands with their targets and only dispatch an explicitly selected scope", async () => {
    class Review extends Modal { onClose() { this.releaseReview(); } }
    const { "./export-review-ui": ui } = await loadModules(undefined, true, { ReviewModal: Review });
    const app = {};
    const file = (path, retryable) => ({ path, retryable, errors: ["Issue"], deck: path });
    const footer = tree => tree.match(el => el.classList.contains("rudonium-dialog-footer"));
    const labels = group => group.children.map(el => el.text);
    const report = { finishedAt: new Date().toISOString(), scope: "Vault", outcome: "stopped", total: 3, confirmed: 0,
        pending: 3, ankiProfile: "Main", files: [file("A.md", true), file("B.md", true), file("C.md", false)] };
    const calls = [];
    ui.openExportRunReport(app, report, paths => calls.push([...paths]), english, () => {});
    const tree = app.modal.contentEl;
    assert.deepEqual(labels(footer(tree)), ["Close"]);
    assert.equal(tree.button("Close").attributes["data-rudonium-close-action"], "true");
    const retry = tree.button("Retry Selected Files");
    assert.ok(retry.disabled);
    assert.equal(retry.parent, tree.button("Select Matching Files").parent);
    tree.button("Select Matching Files").onclick();
    const search = tree.match(el => el.attributes.type === "search");
    search.value = "C.md";
    search.oninput();
    assert.match(tree.textContent, /1 of 3 files shown · 2 selected/);
    retry.onclick(); retry.onclick();
    assert.deepEqual(calls, [["A.md", "B.md"]]);
    let applied = 0;
    const row = { path: "A.md", deck: "Deck", errors: ["Broken"], added: 0, deleted: 0, moved: 0, updated: 1,
        operations: [{ kind: "tags", key: "tags:1", values: [] }] };
    ui.openExportPreview(app, [row], () => applied++, "", english, () => {});
    const preview = app.modal.contentEl;
    assert.deepEqual(labels(footer(preview)), ["Export Changes", "Cancel"]);
    assert.equal(preview.button("Run Audit").parent.tag, "li");
    preview.button("Cancel").onclick();
    preview.button("Export Changes")?.onclick();
    assert.equal(applied, 0);
});

test("recovery shows the write scope and keeps one exit while cleanup is running", async () => {
    class Review extends Modal { onClose() { this.releaseReview(); } }
    const messages = [];
    const { "./export-review-ui": ui } = await loadModules(undefined, true, { ReviewModal: Review,
        showStatusNotice: message => messages.push(message) });
    let finish, started = 0, retried = 0;
    const app = {};
    ui.openExportRecovery(app, [{ path: "A.md", currentPath: "A.md", ankiProfile: "Main", slots: [] }],
        () => retried++, { cleanupProfile: "Main", cleanupCount: 2, cleanup: () => { started++; return new Promise(r => { finish = r; }); } });
    const tree = app.modal.contentEl, close = tree.button("Close");
    assert.match(tree.textContent, /Files to recheck: 1/);
    assert.match(tree.textContent, /Profile: Main. Recovery tags to check: 2/);
    const cleanup = tree.button("Clean Recovery Tags"), recheck = tree.button("Recheck and Recover");
    assert.ok(cleanup.parent !== close.parent);
    const run = cleanup.onclick();
    cleanup.onclick();
    recheck.onclick();
    assert.equal(started, 1);
    assert.equal(retried, 0);
    assert.equal(tree.button("Hide"), close);
    assert.equal(close.attributes["data-rudonium-close-action"], "true");
    finish(2);
    await run;
    assert.match(tree.textContent, /Finished cleanup for 2 recovery tags/);
    assert.equal(tree.button("Close"), close);
    assert.ok(cleanup.disabled);
    assert.equal(recheck.disabled, false);
    assert.equal(messages.length, 0);
});

test("hiding standalone export keeps it running and Stop requests one batch boundary", async () => {
    const { "./export-review-ui": ui } = await loadModules(undefined, true);
    const app = {}, progress = { total: 5, confirmed: 2, pending: 3, stage: "Checking" };
    let stopped = 0;
    for (const hide of ["Hide", "native"]) {
        const run = ui.openExportProgress(app, progress, () => stopped++);
        const tree = app.modal.contentEl, button = tree.button("Hide");
        assert.equal(button.attributes["data-rudonium-close-action"], "true");
        if (hide === "Hide") button.onclick(); else app.modal.close();
        run.update({ total: 5, confirmed: 3, pending: 2, stage: "Writing" });
        assert.equal(stopped, 0);
    }
    const run = ui.openExportProgress(app, progress, () => stopped++);
    const tree = app.modal.contentEl, stop = tree.button("Stop After Current Batch");
    stop.onclick(); stop.onclick();
    assert.equal(stopped, 1);
    run.update({ total: 5, confirmed: 4, pending: 1, stage: "Checking" });
    assert.match(tree.textContent, /Confirmed 4 of 5 files/);
    assert.match(tree.textContent, /80 %/);
    assert.match(tree.textContent, /1 pending/);
    const bar = tree.match(el => el.tag === "progress");
    assert.equal(bar.max, 5);
    assert.equal(bar.value, 4);
    assert.match(tree.textContent, /Stopping after the current batch/);
    run.close();
    const starting = ui.openExportProgress(app, { total: 0, confirmed: 0, pending: 0, stage: "Reading" }, () => {});
    const initial = app.modal.contentEl;
    assert.match(initial.textContent, /Preparing the file list/);
    assert.doesNotMatch(initial.textContent, /0 %/);
    assert.equal(initial.match(el => el.tag === "progress").value, undefined);
    starting.close();
});

test("duplicate ID report presents every source, docks on navigation, and retains the selected ID", async () => {
    const { plugin } = makeHost()
    const modules = await loadModules()
    modules["./obsidian-navigation"].registerRecordReview(plugin)
    const source = { path: "Test.md", preview: "Question", id: 101, line: 2, column: 4 }
    modules["./duplicate-review-ui"].openDuplicateReview(plugin.app, {
        scopeLabel: "Vault", initialId: 101,
        load: async () => ({ errors: [], checkedFiles: 1, conflicts: [
            { id: 101, occurrences: [source, { ...source, line: 1, preview: "Other Question" }] },
        ] }),
    })
    const modal = plugin.app.modal
    await new Promise(resolve => setImmediate(resolve))
    assert.ok(modal.titleEl.textContent.includes("Error code: 4"))
    assert.ok(modal.contentEl.textContent.includes("Line 2"))
    assert.ok(modal.contentEl.textContent.includes("Line 1"))
    await modal.contentEl.button("Open at line").onclick()
    assert.notEqual(modal.dock, undefined)
    assert.equal(modal.contentEl.match(el => el.tag === "select").value, "101")
    modal.contentEl.button("Close").onclick()
    assert.equal(modal.dock, undefined)
})

test("17 manual skips survive native notice eviction; stop and unload do not skip the pending sixth record", async () => {
    global.createFragment = () => page.createDocumentFragment();
    const { "./export-review-ui": review } = await loadModules(undefined, true);
    const cards = Array.from({ length: 17 }, (_, i) => ({
        path: "File" + i % 7 + ".md", issue: { code: "unmatched-id", id: 100 + i, line: i + 1 },
    }));
    for (const action of ["none", "continue", "stop", "unload"]) {
        const firstNotice = notices.length;
        const seen = [];
        const app = makeHost().plugin.app;
        const result = review.showMissingAnkiCardNotice(app, cards, english, undefined, undefined,
            { summary: false, onSkip: card => seen.push(card.issue.id) });
        const notice = notices.at(-1); let lastButton;
        for (let i = 0; i < cards.length; i++) {
            if (i === 5 && action !== "none") {
                notice.hide();
                assert.equal(app.modal, undefined);
                const retained = page.body.match(el => el.classList.contains("rudonium-retained-issue"));
                assert.ok(retained.button("Skip this record"));
                assert.equal(notice.messageEl.children.length, 0);
                assert.match(retained.textContent, /Missing ID 105/);
                for (let k = 0; k < 10; k++) notice.hide();
                assert.equal(page.body.children.filter(el => el.classList.contains("rudonium-retained-issue")).length, 1);
                if (action === "unload") { review.dismissMissingCardReview(app); break; }
                if (action === "stop") {
                    arrowFor(retained).onclick({ stopPropagation() {} });
                    await retained.button("Stop sync").onclick({ stopPropagation() {} });
                    break;
                }
            }
            assert.match(notice.surface.textContent, new RegExp("Missing ID " + (100 + i)));
            const button = notice.surface.button("Skip this record");
            if (lastButton) await lastButton.onclick({ stopPropagation() {} });
            await button.onclick({ stopPropagation() {} });
            lastButton = button;
            await new Promise(setImmediate);
        }
        const complete = action === "none" || action === "continue";
        assert.equal(await result, complete);
        assert.equal(notices.length - firstNotice, 1);
        assert.equal(page.body.match(el => el.classList.contains("rudonium-retained-issue")), undefined);
        assert.deepEqual(seen, cards.slice(0, complete ? 17 : 5).map(card => card.issue.id));
        assert.equal(notice.hidden, true);
        assert.equal(app.modal, undefined);
    }
});

test("the bulk marker menu offers file and sync scopes in order and waits for each result", async () => {
    global.createFragment = () => page.createDocumentFragment();
    const modules = await loadModules(undefined, true);
    const review = modules["./export-review-ui"];
    const app = makeHost().plugin.app, ru = (_en, russian) => russian;
    const fileLabel = "Убрать все непривязанные маркеры ID в этом файле";
    const syncLabel = "Убрать все непривязанные маркеры ID в этой синхронизации";
    for (const [code, label] of [["duplicate-id", fileLabel], ["unmatched-id", fileLabel], ["unmatched-id", syncLabel]]) {
        let release, writes = 0;
        const card = {path: "a.md", issue: {code, id: 12, line: 2, message: "x"}};
        const choice = review.showSyncIssueDecision(app, card, ru, {
            repair: async () => assert.fail(),
            repairMarkers: async (signal, path) => {
                assert.equal(path, label === fileLabel ? card.path : undefined);
                assert.equal(signal.aborted, false);
                await new Promise(resolve => { release = resolve; });
                writes++;
            },
        });
        const el = notices.at(-1).el;
        const arrow = arrowFor(el, "Другие варианты исправления");
        const bulk = arrow.parent.button(label);
        if (code === "duplicate-id") {
            assert.equal(bulk, undefined);
            assert.equal(arrow.parent.button(syncLabel), undefined);
            await el.button("Пропустить эту запись").onclick({stopPropagation() {}});
            assert.equal(await choice, "skip");
            continue;
        }
        const file = arrow.parent.button(fileLabel), sync = arrow.parent.button(syncLabel);
        assert.ok(file && sync && file.parent === sync.parent);
        assert.ok(file.parent.children.indexOf(file) < file.parent.children.indexOf(sync));
        await bulk.onclick({stopPropagation() {}});
        assert.equal(release, undefined);
        arrow.onclick({stopPropagation() {}});
        const saving = bulk.onclick({stopPropagation() {}});
        assert.equal(writes, 0);
        release();
        await saving;
        assert.equal(await choice, "fixed");
        assert.equal(writes, 1);
    }
});
