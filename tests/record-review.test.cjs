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

class Element {
    constructor(tag, options = {}) {
        this.tag = tag;
        this.text = options.text || "";
        this.attributes = { ...options.attr };
        this.children = [];
        this.classList = createClassList();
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
    createEl(tag, options) { const el = new Element(tag, options); this.append(el); return el; }
    setAttribute(name, value) { this.attributes[name] = value; }
    createSpan(options) { return this.createEl("span", options); }
    createDiv(options) { return this.createEl("div", options); }
    setText(text) { this.textContent = text; }
    focus() { this.ownerDocument.focused = this; }
    empty() { this.text = ""; this.children = []; }
    match(predicate) { return predicate(this) ? this : this.children.map(child => child.match(predicate)).find(Boolean); }
    button(label) { return this.match(el => el.tag === "button" && el.text === label); }
}
const page = {
    createDocumentFragment: () => new Element("fragment"),
    createElement: tag => new Element(tag),
    defaultView: { focus() {}, requestAnimationFrame: callback => callback() },
};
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
    constructor(fragment, duration) { this.el = fragment; this.duration = duration; notices.push(this); }
    hide() { this.hidden = true; }
}

async function loadModules(search) {
    const names = ["sync-outcome", "obsidian-navigation", "export-review-ui", "sync-difference-ui", "audit-repair-ui", "bidirectional-ui"];
    const modules = new Map();
    const sourceTexts = new Map();
    for (const name of names) {
        const raw = readFileSync(overlay.file(name + ".ts"), "utf8");
        const code = stripTypeScriptTypes(raw, { mode: "transform" });
        sourceTexts.set("./" + name, code);
        modules.set("./" + name, new SourceTextModule(code));
    }
    const api = {
        Modal, ItemView, Notice, MarkdownView, TFile, uiFor: () => english, englishUi: english, uiDiagnostic: text => String(text),
        findIdMarkers(text) { return [...text.matchAll(/ID: (\d+)/g)].map(match => ({
            id: Number(match[1]), line: text.slice(0, match.index).split("\n").length,
            column: match.index - text.lastIndexOf("\n", match.index) - 1 })); },
        installModalLayout() {}, setIcon(el, name) { el.icon = name; },
        exportCardIssueText: issue => "Missing ID " + issue.id, localizeExportError: text => String(text),
        readPendingAuditRepairs: async () => [], searchAuditRepairMatches: async () => search,
        sameFieldValue: (a, b) => a === b,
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
        getLeavesOfType: type => leaves.filter(leaf => !leaf.detached && leaf.view?.getViewType?.() === type),
        revealLeaf: async () => {}, setActiveLeaf(leaf) { this.active = leaf; },
    };
    const plugin = { app, settings: {}, manifest: { id: setting.activeTab.id }, registerView(_, make) { makeView = make; }, register() {} };
    return { plugin, file, leaves };
}

test("missing-ID notice keeps the current record on Show, advances on Skip, and opens the audit for the current note’s deck", async () => {
    global.document = page;
    global.createFragment = () => page.createDocumentFragment();
    const modules = await loadModules();
    const { plugin, leaves } = makeHost();
    modules["./obsidian-navigation"].registerRecordReview(plugin);
    const report = modules["./export-review-ui"];
    const cards = [101, 102, 103].map(id => ({ path: "Test.md", issue: { id, line: 2, code: "missing-id", deck: "D" + id } }));
    let auditDeck;
    const show = () => report.showMissingAnkiCardNotice(plugin.app, cards, english, deck => { auditDeck = deck; });
    const click = (notice, label) => notice.el.button(label).onclick({ stopPropagation() {} });
    show();
    const first = notices.at(-1);
    assert.equal(first.duration, 0);
    assert.match(first.el.textContent, /Missing ID 101/);
    assert.doesNotMatch(first.el.textContent, /102|103|Other missing/);
    await click(first, "Show Note");
    assert.equal(first.hidden, undefined);
    assert.deepEqual(leaves[0].view.selection.from, { line: 1, ch: 4 });
    assert.equal(plugin.app.setting.containerEl.isConnected, false);
    leaves[1].view.contentEl.button("Return to settings").onclick();
    assert.equal(plugin.app.setting.opened, "rudonium-anki-toolkit");
    await click(first, "Skip");
    assert.equal(first.hidden, true);
    const second = notices.at(-1);
    assert.match(second.el.textContent, /Missing ID 102/);
    assert.equal(second.el.button("Review Repair"), undefined);
    await click(second, "Run Audit");
    assert.equal(auditDeck, "D102");
    show();
    for (const id of [101, 102, 103]) {
        const current = notices.at(-1);
        assert.match(current.el.textContent, new RegExp("Missing ID " + id));
        await click(current, "Skip");
    }
    assert.match(notices.at(-1).el, /Skipped 3 notes.*out of sync/);
});

test("Skip All closes this scan's missing-ID queue and stale controls cannot advance a later scan", async () => {
    global.createFragment = () => page.createDocumentFragment();
    const modules = await loadModules();
    const app = makeHost().plugin.app;
    const { showMissingAnkiCardNotice } = modules["./export-review-ui"];
    const cards = [101, 102, 103].map(id => ({ path: id + ".md", issue: { id, line: 1, code: "missing-id" } }));
    const show = batch => showMissingAnkiCardNotice(app, batch, english);
    const click = (notice, label) => notice.el.button(label).onclick({ stopPropagation() {} });
    show(cards);
    await click(notices.at(-1), "Skip");
    const second = notices.at(-1);
    const count = notices.length;
    await click(second, "Skip All");
    assert.equal(second.hidden, true);
    assert.equal(notices.length, count + 1);
    assert.match(notices.at(-1).el, /Skipped 3 notes.*out of sync/);
    show(cards);
    const nextScan = notices.at(-1);
    assert.match(nextScan.el.textContent, /Missing ID 101/);
    await click(second, "Skip");
    assert.equal(notices.at(-1), nextScan);
    assert.equal(nextScan.hidden, undefined);
    show([cards[2]]);
    const single = notices.at(-1);
    assert.equal(nextScan.hidden, true);
    await click(nextScan, "Skip All");
    assert.equal(single.hidden, undefined);
    await click(single, "Skip All");
    assert.equal(single.hidden, true);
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
    assert.ok(content.button("Back to Records"));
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
    show([repair(1)]).button("Sync").onclick();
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
    const modules = await loadModules();
    const { plugin } = makeHost();
    const review = modules["./export-review-ui"];
    const card = (id, code) => ({ path: "Test.md", issue: { id, code, line: 2 } });
    let saved;
    const writing = new Promise(resolve => { saved = resolve; });
    const first = review.showMissingAnkiCardNotice(plugin.app, [card(1, "missing-id"), card(2, "unmatched-id")],
        english, undefined, undefined, { persist: () => writing });
    const click = (notice, label) => notice.el.button(label).onclick({ stopPropagation() {} });
    const clicked = click(notices.at(-1), "Always skip this type");
    const second = review.showMissingAnkiCardNotice(plugin.app, [card(3, "missing-id")], english);
    const fresh = notices.at(-1);
    saved();
    await clicked;
    assert.equal(notices.at(-1), fresh, "a pending save for the first notice must never draw over the next scan");
    assert.equal(await first, false);
    await click(fresh, "Skip");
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
    workspace.activeLeaf = existing;
    modules["./obsidian-navigation"].registerRecordReview(plugin);
    await modules["./obsidian-navigation"].openObsidianFile(plugin.app, file.path, undefined, editor => {
        assert.equal(editor.getValue(), "New line in the active editor");
    });
    assert.equal(workspace.active, existing);
    assert.equal(leaves.filter(leaf => leaf.view instanceof MarkdownView).length, 1);
});
