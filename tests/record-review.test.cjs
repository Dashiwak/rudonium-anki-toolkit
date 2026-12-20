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
    if (!noticesOnly) names.push("obsidian-navigation", "sync-difference-ui", "audit-repair-ui", "audio-utils", "audio-field", "audio-ui", "audio-editor", "bidirectional-ui", "duplicate-review-ui");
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
    assert.match(first.el.textContent, /Note only in Obsidian.*Missing ID 101/);
    const buttons = first.el.match(el => el.classList.contains("rudonium-notice-actions")).children;
    assert.deepEqual(buttons.slice(0, 2).map(b => b.text), ["", "Audit"]);
    assert.ok(buttons[2].button("Skip"));
    assert.equal(buttons[2].match(el => el.attributes.role === "menu").hidden, true);
    assert.ok(buttons[0].button("Unlink missing note").classList.contains("mod-cta"));
    assert.ok(buttons[0].button("Review card link…"));
    await click(first, "Unlink missing note");
    assert.equal(await initial, false, "the current plan is invalid once the source has been repaired");
    assert.deepEqual(fixed, [101]);
    const secondRun = show();
    await click(notices.at(-1), "Skip");
    const second = notices.at(-1);
    assert.match(second.el.textContent, /Missing ID 102/);
    await click(second, "Audit");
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
    await click(first, "Skip errors of this type for this run");
    assert.deepEqual(seen, [101, 102]);
    assert.deepEqual(once, ["obsidianOnly"]);
    assert.deepEqual(saved, []);
    const third = notices.at(-1);
    assert.match(third.el.textContent, /Missing ID 103/);
    arrowFor(third.el).onclick({ stopPropagation() {} });
    await click(third, "Always skip errors of this type");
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
    await click(previous, "Skip errors of this type for this run");
    assert.equal(notices.at(-1), current);
    assert.equal(current.hidden, undefined);
    await click(current, "Skip");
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
    assert.match(tree.textContent, /To Obsidian: 1 · Skipped: 1/);
    assert.doesNotMatch(tree.textContent, /Unresolved conflicts: 0|To Anki: 0/);
    button("Front", fromObsidian).onclick();
    assert.equal(button("Front", fromObsidian).attributes["aria-pressed"], "true");
    assert.equal(button("Front", fromAnki).attributes["aria-pressed"], "false");
    assert.match(tree.textContent, /To sync: 1 note/);
    assert.match(tree.textContent, /Both ways: 1/);
    assert.doesNotMatch(tree.textContent, /To sync: 2|To Anki: 1|To Obsidian: 1/);
    assert.doesNotMatch(tree.textContent, /Unresolved conflicts: 0|Skipped:/);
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
    assert.equal(tree.button("Apply Sync"), undefined);
    assert.ok(tree.button("Close"));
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

test("compact preview shows one precise Russian finding with access to full details and preferences", async () => {
    const { "./bidirectional-ui": ui } = await loadModules();
    const app = {}, ru = (_en, text) => text;
    let restored = false, preference, opened = 0;
    const row = { id: 1795150951806, path: "Base/История/Крепостные укрепления.md", line: 2, endLine: 3, markerLine: 3,
        changes: [], issues: ["Маркер ID и его дату можно оставить."], issueHint: "Восстановите пробелы вокруг разделителя ::." };
    const preview = { scopeLabel: "Всё хранилище", profile: "1-й пользователь", rows: [row], scanned: 19, canApply: false,
        mountPreference: parent => { preference = parent; return () => { restored = true; }; },
        previewNewCard: async () => { opened++; } };
    ui.openBidirectionalPreview(app, preview, async () => assert.fail("not actionable"), ru);
    const tree = app.modal.contentEl;
    assert.ok(app.modal.modalEl.classList.contains("rudonium-audit-window"));
    assert.match(tree.textContent, /Профиль Anki · 1-й пользователь · Всё хранилище/);
    assert.match(tree.textContent, /Нужно проверить 1 запись/);
    assert.match(tree.textContent, /Проверено 19 записей/);
    assert.doesNotMatch(tree.textContent, /В Anki: 0|В Obsidian: 0|конфликтов: 0|Применить/);
    const card = tree.match(n => n.classList.contains("rudonium-audit-section"));
    assert.ok(card.open);
    assert.match(card.textContent, /Крепостные укрепления.md · строка 2 ID 1795150951806/);
    const details = card.match(n => n.text === "Подробности").parent;
    assert.ok(!details.open);
    assert.match(details.textContent, /Маркер ID/);
    assert.ok(!details.contains(card.match(n => n.text === row.issueHint)));
    assert.ok(card.button("Открыть в Obsidian") && card.button("Открыть в Anki"));
    assert.ok(!preference.open && preference.textContent.includes("Параметры предпросмотра"));
    tree.button("Новая карточка под курсором…").onclick();
    assert.equal(opened, 1);
    tree.button("Закрыть").onclick();
    assert.ok(restored);
});

test("mixed and folded previews preserve safe work, paging, known locations and read-only protection", async () => {
    const { "./bidirectional-ui": ui } = await loadModules();
    const app = {};
    const rows = Array.from({length: 26}, (_, index) => ({id: index + 10, path: "Row" + index + ".md",
        changes: [], line: 0, markerLine: 1, issues: ["Keep this diagnostic " + index]}));
    rows[0].foldIssue = true;
    const preview = { scopeLabel: "Vault", profile: "Default", rows, scanned: 26, canApply: true, foldRecoverable: true };
    ui.openBidirectionalPreview(app, preview, async () => {});
    const tree = app.modal.contentEl;
    assert.ok(!tree.button("Apply Sync").disabled);
    assert.match(tree.textContent, /Review 25 notes/);
    assert.match(tree.textContent, /Cards skipped: 1/);
    assert.doesNotMatch(tree.textContent, /Row0.md|line 0|Row25.md/);
    tree.button("Show More").onclick();
    assert.match(tree.textContent, /Row25.md · line 1/);
    const fold = tree.match(n => n.text.startsWith("Cards skipped:")).parent;
    fold.open = true; fold.ontoggle();
    const card = fold.match(n => n.tag === "details" && n !== fold);
    card.open = true; card.ontoggle();
    assert.match(card.textContent, /Keep this diagnostic 0/);
    ui.openBidirectionalPreview(app, preview);
    assert.ok(!app.modal.contentEl.button("Apply Sync"));
    assert.match(app.modal.contentEl.textContent, /Read-only/);
});

test("the plan counts five and ten unique editable notes, moves an edited row and never counts a blocked sibling", async () => {
    const { "./bidirectional-ui": ui } = await loadModules();
    const ru = (_en, text) => text;
    for (const count of [5, 10]) {
        const app = {};
        const rows = Array.from({length: count}, (_, i) => {
            const id = 100 + i;
            const change = (field, decision) => ({ key: id + ":" + field.toLowerCase(), field, decision,
                obsidian: "Из заметки", anki: "Из Anki", canChooseDirection: true });
            return { id, path: "База/Слова.md", line: i + 2, endLine: i + 2, caption: "Слово " + i,
                changes: i === 4 ? [change("Front", "obsidian"), change("Back", "anki")] :
                    [change("Back", i % 2 ? "anki" : "obsidian")] };
        });
        rows.push({id: 300, path: "База/Укрепления.md", changes: [], issues: ["Нужны пробелы."]});
        ui.openBidirectionalPreview(app, { scopeLabel: "Всё хранилище", profile: "Тест", scanned: 19, rows, canApply: true }, async () => {}, ru);
        const tree = app.modal.contentEl;
        const summary = tree.match(n => n.classList.contains("rudonium-audit-summary"));
        assert.ok(summary.textContent.includes("К синхронизации: " + count + " записей"));
        assert.match(summary.textContent, /В обе стороны: 1 · Проверить: 1/);
        if (count === 5) assert.match(summary.textContent, /В Anki: 2 · В Obsidian: 2/);
        assert.match(tree.textContent, /Front, Back/);
        const ready = tree.match(n => n.classList.contains("rudonium-audit-groups"));
        assert.equal(ready.children.length, count);
        const detail = ready.children[0];
        assert.equal(detail.open, false);
        detail.open = true; detail.ontoggle();
        assert.match(detail.textContent, /ID 100/);
        assert.match(detail.textContent, /Из\s+заметки/);
        assert.match(detail.textContent, /Из\s+Anki/);
        detail.button("Пропустить").onclick();
        assert.equal(ready.children.length, count - 1);
        assert.ok(summary.textContent.includes(count === 5 ? "К синхронизации: 4 записи" : "К синхронизации: 9 записей"));
        detail.button("Obsidian ← Anki").onclick();
        assert.equal(ready.children.length, count);
        assert.ok(ready.contains(detail) && detail.open);
        assert.ok(summary.textContent.includes("К синхронизации: " + count + " записей"));
    }
});

test("a protected preview never promises writes and shows destructive work separately", async () => {
    const { "./bidirectional-ui": ui } = await loadModules();
    const app = {};
    const preview = { profile: "Test", scopeLabel: "Vault", scanned: 10, canApply: true,
        rows: [{id: 9, path: "A.md", changes: [{key: "9:delete", field: "Delete Anki note", decision: "obsidian", obsidian:"A", anki:"B"}]}] };
    ui.openBidirectionalPreview(app, preview);
    assert.doesNotMatch(app.modal.contentEl.textContent, /To sync:/);
    ui.openBidirectionalPreview(app, preview, async () => {});
    assert.match(app.modal.contentEl.textContent, /Deletion: 1/);
    assert.doesNotMatch(app.modal.contentEl.textContent, /To Anki: 1/);
    preview.rows[0].impact = () => { throw Error("Invalid destination"); };
    ui.openBidirectionalPreview(app, preview, async () => {});
    assert.ok(app.modal.contentEl.button("Apply Sync").disabled);
    assert.doesNotMatch(app.modal.contentEl.textContent, /To sync:/);
    assert.match(app.modal.contentEl.textContent, /Invalid destination/);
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

test("one-way preview exposes deletion impact, counts choices and requires individual approval", async () => {
    class Review extends Modal { onClose() { this.releaseReview(); } }
    const ui = (await loadModules(undefined, true, { ReviewModal: Review, renderReviewedCardImpact: parent => {
        parent.createSpan({ text: "Confirm separately" });
    } }))["./export-review-ui"];
    const app = {};
    const row = (path, operation) => ({ path, added: 0, updated: 0, moved: 0, deleted: operation.kind === "delete" ? 1 : 0,
        operations: [{ values: [], ...operation }] });
    const rows = [
        row("A.md", { kind: "media", key: "media:1", requiresExplicitSelection: true, mediaAliasSources: ["asset"] }),
        row("B.md", { kind: "delete", key: "delete:2", id: 2, cardImpact: { cardIds: [15] }, deletion: { local: "remove-block" } }),
    ];
    let result;
    ui.openExportPreview(app, rows, value => { result = value; }, "Vault", english, undefined, undefined, "Profile");
    const tree = app.modal.contentEl;
    assert.match(tree.textContent, /Anki profile · Profile · Vault/);
    assert.match(tree.textContent, /Files with changes: 2.*Selected operations: 0.*Proposed deletions: 1/);
    assert.ok(tree.match(el => el.tag === "details" && el.textContent.includes("B.md")).open);
    const block = tree.match(el => el.classList.contains("is-deletion"));
    assert.match(block.textContent, /Remove the Markdown card block.*Confirm separately/);
    const box = block.match(el => el.attributes.type === "checkbox");
    const apply = tree.button("Export Changes");
    assert.equal(box.checked, false);
    assert.equal(apply.disabled, true);
    apply.onclick();
    assert.equal(result, undefined);
    box.checked = true; box.onchange();
    assert.match(tree.textContent, /Selected operations: 1/);
    apply.onclick();
    assert.deepEqual([...result.paths.get("B.md")], ["delete:2"]);
    assert.equal(result.paths.get("A.md").size, 0);
    assert.equal(result.mediaAliasSources.size, 0);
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
    const clicked = click(notices.at(-1), "Always skip errors of this type");
    plugin.app.modal.contentEl.button("Yes").onclick();
    await new Promise(setImmediate);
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
    workspace.active = existing;
    modules["./obsidian-navigation"].registerRecordReview(plugin);
    await modules["./obsidian-navigation"].openObsidianFile(plugin.app, file.path, undefined, editor => {
        assert.equal(editor.getValue(), "New line in the active editor");
    });
    assert.equal(workspace.active, existing);
    assert.equal(leaves.filter(leaf => leaf.view instanceof MarkdownView).length, 1);
});

test("Russian issue prompts omit codes for all issue types while keeping the three actions, accessible detail and ID copying", async t => {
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
        assert.equal(badge, undefined);
        assert.ok(!el.textContent.includes("Код ошибки:"));
        assert.ok(!el.match(row => row.classList.contains("rudonium-location-label")));
        const heading = el.match(row => row.classList.contains("rudonium-issue-heading"));
        assert.ok(heading.attributes["aria-description"].length > 20);
        assert.equal(el.button("Пропустить").attributes["aria-label"],"Пропустить эту запись");
        assert.equal(el.button("Аудит").attributes["aria-label"],"Провести аудит");
        const names = ["Конфликт правок", "Запись только в Anki", "Запись только в Obsidian", "Дубликат первого поля",
            "Дубликат ID", "Нераспознанный формат или тип записи", "Не удалось прочитать данные записи Anki", "Непривязанный или повреждённый маркер ID"];
        assert.equal(el.match(node => node.classList.contains("rudonium-issue-heading")).children[0].textContent, names[index]);
        const review = ["Сравнить правки…", "Просмотреть запись Anki…", "Проверить связь карточки…", "Сравнить первые поля…",
            "Сравнить связи ID…", "Проверить формат карточки…", "Проверить запись в Anki…", "Проверить маркер ID…"];
        for (const label of [review[index], "Аудит", "Пропустить", "▾"]) assert.ok(el.button(label));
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
            "Изменить первое поле…", "Выбрать владельца ID…", "Исправить формат", "Прочитать запись снова", "Убрать маркер ID"];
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
        const always = el.button(code === "bidi-collision" ? "Всегда пропускать спорные поля" : "Всегда пропускать такие ошибки");
        assert.equal(page.focused, el.button("Остановить синхронизацию"));
        menu.onkeydown({ key: "Escape", preventDefault() {}, stopPropagation() {} });
        assert.equal(page.focused, arrow);
        assert.equal(menu.hidden, true);
        arrow.onclick({ stopPropagation() {} });
        const rejected = always.onclick({ stopPropagation() {} });
        assert.equal(page.focused.text, "Нет");
        assert.ok(app.modal.contentEl.textContent.includes(code === "bidi-collision" ? "Синхронизация → Двусторонняя синхронизация → При конфликте правок" : "Синхронизация → Обработка ошибок → " + names[index] + " (Код ошибки: " + index + ")"));
        app.modal.contentEl.button("Нет").onclick();
        await rejected;
        await el.button("Пропустить").onclick({ stopPropagation() {} });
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
    await notice.el.button("Skip").onclick({ stopPropagation() {} });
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
        const notice = notices.at(-1), button = notice.el.button("Audit");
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
    await notices.at(-1).el.button("Skip").onclick({ stopPropagation() {} });
    await new Promise(setImmediate);
    assert.deepEqual(seen, [[11, "record"], [11, "record"]]);
    assert.match(notices.at(-1).el.textContent, /Missing ID 12/);
    await notices.at(-1).el.button("Skip").onclick({ stopPropagation() {} });
    assert.equal(await result, true);
});

test("the issue close button stops the run, without skipping or invoking a repair", async () => {
    global.createFragment = () => page.createDocumentFragment();
    const { "./export-review-ui": review } = await loadModules(undefined, true);
    const app = makeHost().plugin.app, queue = {};
    const decision = review.showSyncIssueDecision(app, { path: "Term.md", issue: { code: "missing-id", line: 4, id: 12 } },
        english, { repair: async () => assert.fail("unexpected repair") }, queue);
    const stop = queue.notice.surface.match(el => el.classList.contains("rudonium-issue-stop"));
    assert.equal(stop.icon, "x");
    assert.equal(stop.attributes["aria-label"], "Stop sync");
    const count = notices.length;
    await stop.onclick({ stopPropagation() {} });
    await stop.onclick({ stopPropagation() {} });
    assert.equal(notices.length, count + 1);
    assert.equal(notices.at(-1).duration, 4500);
    assert.equal(notices.at(-1).el.match(el => el.classList.contains("rudonium-status-text")).textContent, "Sync cancelled.");
    assert.equal(await decision, "cancel");
    assert.equal(queue.notice.dismissed, true);
    assert.equal(queue.skippedByUser, undefined);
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
    const skip = queue.notice.surface.button("Пропустить");
    assert.ok(skip);
    page.activeElement = skip;
    await click(skip);
    assert.equal(await first, "skip");
    assert.equal(status().attributes.role, "status");
    assert.match(status().textContent, /Пропущено: 1/);
    assert.match(status().textContent, /Пропущена: Чувство и ощущение.md, строка 241/);
    page.activeElement = page.body;
    const second = show("Словарь/Чувство и ощущение.md", 254);
    assert.equal(status().attributes["aria-atomic"], "true");
    assert.ok(status().parent.classList.contains("rudonium-skip-with-source"));
    assert.ok(status().match(el => el.classList.contains("rudonium-sr-only")).textContent.includes("строка 241"));
    assert.equal(status().parent.match(el => el.classList.contains("rudonium-location-path")).textContent, "Чувство и ощущение.md");
    assert.match(status().textContent, /Тот же файл.*Пропущена: строка 241.*Сейчас: строка 254/);
    assert.ok(page.focused.classList.contains("rudonium-issue-header"));
    const sourceEditor = new Element("textarea");
    page.activeElement = sourceEditor;
    sourceEditor.focus();
    await click(queue.notice.surface.button("Пропустить"));
    assert.equal(await second, "skip");
    const remote = show("", 1, "anki-only", 123);
    assert.match(status().textContent, /Пропущено: 2.*строка 254.*Сейчас: ID 123/);
    assert.equal(page.focused, sourceEditor);
    await click(queue.notice.surface.button("Пропустить"));
    assert.equal(await remote, "skip");
    assert.match(status().textContent, /Пропущено: 3.*Пропущена: ID 123/);
    assert.equal(notices.length, start + 1);
    queue.notice.hide();
    delete page.activeElement;
});

test("skip feedback distinguishes identically named files and records with the same line", async () => {
    global.createFragment = () => page.createDocumentFragment();
    const { "./export-review-ui": review } = await loadModules(undefined, true);
    const app = makeHost().plugin.app, queue = {};
    const show = (path, id) => review.showSyncIssueDecision(app, { path, issue: { code: "missing-id", line: 4, id } },
        english, { repair: async () => "back" }, queue);
    const skip = () => queue.notice.surface.button("Skip").onclick({ stopPropagation() {} });
    const text = () => queue.notice.surface.match(el => el.classList.contains("rudonium-skip-feedback")).textContent;
    const first = show("A/Term.md", 17);
    await skip(); await first;
    const otherFile = show("B/Term.md", 18);
    assert.match(text(), /A\/Term\.md, line 4.*B\/Term\.md, line 4/);
    await skip(); await otherFile;
    const sameLine = show("B/Term.md", 19);
    assert.match(text(), /Same file.*line 4 · ID 18.*line 4 · ID 19/);
    await skip(); await sameLine;
    queue.notice.hide();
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
    await el.button("Skip").onclick({ stopPropagation() {} });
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

test("a single pending file shows its reason, opens the exact source and retries just that file", async () => {
    class Review extends Modal { onClose() { this.releaseReview(); } }
    const { load } = require("./benchmark/migration-modules.cjs");
    const { exportCardIssueText } = (await load(["card-export-diagnostics"], {}))["card-export-diagnostics"];
    const opened = [], attempts = [], audits = [], app = {};
    const ui = (await loadModules(undefined, true, { ReviewModal: Review, exportCardIssueText,
        openAuditSource: async (_app, location) => opened.push(location) }))["./export-review-ui"];
    const issue = { code: "unmatched-id", id: 1795150951806, line: 3, deck: "Anki::History",
        message: "No card matched the Markdown near Anki ID 1795150951806. Check the card format or Custom Regexp with Sync Audit." };
    const path = "Base/История/Крепостные укрепления.md";
    const report = { finishedAt: new Date().toISOString(), scope: "Всё хранилище", outcome: "completed", ankiProfile: "Профиль 1",
        total: 115, pending: 1, confirmed: 114, files: [{ path, deck: "Other", retryable: true, cardIssues: [issue], errors: [issue.message] }] };
    const open = () => {
        ui.openExportRunReport(app, report, paths => attempts.push([...paths]), (_, ru) => ru, deck => audits.push(deck));
        return app.modal.contentEl;
    };
    const tree = open();
    assert.match(tree.textContent, /Профиль 1 · Всё хранилище/);
    assert.match(tree.textContent, /Требует проверки/);
    assert.match(tree.textContent, /Файлов 115 · Подтверждено 114 · Осталось 1/);
    assert.match(tree.textContent, /Формат карточки не распознан.*ID 1795150951806/);
    assert.match(tree.textContent, /Подробности.*регулярное выражение/);
    assert.doesNotMatch(tree.textContent, /Выбрать найденные|Снять выделение|Нужна проверка/);
    assert.equal(tree.match(el => el.tag === "input"), undefined);
    tree.button("Крепостные укрепления.md").onclick();
    await new Promise(setImmediate);
    tree.button("Открыть строку 3").onclick();
    await new Promise(setImmediate);
    assert.deepEqual(opened.map(({path, line, id}) => [path, line, id]), [[path, undefined, undefined], [path, 3, issue.id]]);
    const closedRetry = tree.button("Повторить экспорт");
    tree.button("Провести аудит").onclick();
    assert.deepEqual(audits, [issue.deck]);
    closedRetry.onclick();
    assert.deepEqual(attempts, []);
    const retry = open().button("Повторить экспорт");
    retry.onclick(); retry.onclick();
    assert.deepEqual(attempts, [[path]]);
});

test("report search finds a localized heading or ID, retains explicit selection and never retries a filtered file implicitly", async () => {
    class Review extends Modal { onClose() { this.releaseReview(); } }
    const ui = (await loadModules(undefined, true, { ReviewModal: Review }))["./export-review-ui"];
    const app = {}, attempts = [];
    const files = Array.from({ length: 41 }, (_, i) => ({ path: "Folder/" + i + ".md", retryable: true, errors: [],
        cardIssues: [{ code: i === 40 ? "unrecognized-block" : "missing-id", line: 2, id: 700 + i, message: "problem" }] }));
    ui.openExportRunReport(app, { scope: "Vault", finishedAt: new Date().toISOString(), outcome: "failed", ankiProfile: "Main",
        total: 41, confirmed: 0, pending: 41, files }, paths => attempts.push([...paths]), (_, ru) => ru);
    const body = app.modal.contentEl;
    body.button("Показать ещё 1").onclick();
    const search = body.match(el => el.attributes.type === "search");
    const filter = value => { search.value = value; search.oninput(); };
    filter("формат карточки");
    assert.ok(body.match(el => el.classList.contains("rudonium-report-file")).open);
    assert.ok(body.button("Повторить выбранные").disabled);
    assert.equal(body.button("Повторить экспорт"), undefined);
    body.button("Выбрать найденные").onclick();
    filter("701");
    assert.match(body.textContent, /Показано 1 из 41 · Выбрано 1/);
    assert.equal(body.match(el => el.attributes.type === "checkbox").checked, false);
    body.button("Повторить выбранные").onclick();
    assert.deepEqual(attempts, [["Folder/40.md"]]);
});

test("a report never offers replay without a target profile or for files requiring recovery", async () => {
    class Review extends Modal { onClose() { this.releaseReview(); } }
    const ui = (await loadModules(undefined, true, { ReviewModal: Review }))["./export-review-ui"];
    const app = {};
    const file = (path, retryable) => ({ path, retryable, errors: ["Needs recovery"] });
    const open = options => {
        ui.openExportRunReport(app, { scope: "Vault", finishedAt: new Date().toISOString(), outcome: "completed",
            total: 1, confirmed: 1, pending: 0, files: [], ...options }, () => assert.fail("unexpected retry"), english);
        const el = app.modal.contentEl;
        assert.equal(el.match(node => node.attributes.type === "checkbox" || node.text.startsWith("Retry ")), undefined);
        return el;
    };
    assert.match(open({}).textContent, /Export completed/);
    assert.match(open({pending: 1, files: [file("A.md", true)]}).textContent, /expected Anki profile/);
    assert.match(open({ankiProfile: "Main", pending: 1, files: [file("A.md", false)]}).textContent, /Needs recovery/);
    const blocked = open({outcome: "blocked-profile", ankiProfile: "Main", submittedRequests: 4, answeredRequests: 2,
        pending: 2, files: [file("A.md", false), file("B.md", false)], warnings: ["Warning"], cardImpact: ["Impact"]});
    assert.match(blocked.textContent, /Stopped by the Anki profile check/);
    assert.match(blocked.textContent, /4 Anki write requests sent · 2 received a response/);
    assert.match(blocked.textContent, /Impact.*Warning/);
    assert.ok(blocked.match(node => node.attributes.type === "search"));
    assert.equal(blocked.button("Select Matching Files"), undefined);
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
    const counters = tree.match(el => el.classList.contains("rudonium-progress-counts"));
    assert.ok(tree.children.indexOf(bar) < tree.children.indexOf(counters));
    assert.match(counters.textContent, /Confirmed 4 of 5 files.*1 pending/);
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
                assert.ok(retained.button("Skip"));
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
            const button = notice.surface.button("Skip");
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
            await el.button("Пропустить").onclick({stopPropagation() {}});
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

test("the compact format prompt retains the source and specific advice and acknowledges only an explicit close", async () => {
    global.createFragment = () => page.createDocumentFragment();
    const separatorAdvice = "The linked card no longer matches its rule. Restore the spaces around the field separator ::.";
    const {load} = require("./benchmark/migration-modules.cjs");
    const api = (await load(["card-export-diagnostics"], {}))["card-export-diagnostics"];
    const review = (await loadModules(undefined, true, {formatPromptHint: api.formatPromptHint}))["./export-review-ui"];
    const translated = message => api.exportCardIssueText({code:"unrecognized-block",message},(_en,ru)=>ru);
    assert.equal(api.formatPromptHint({message:translated("Block card could not be parsed. Check its fields and closing marker.")}, english), "");
    assert.match(api.formatPromptHint({message:translated(separatorAdvice)}, english), /spaces around the :: separator/);
    const app = makeHost().plugin.app, ru = (_en, russian) => russian;
    const prompt = issue => review.showSyncIssueDecision(app, {path:"База/Крепость.md", issue: {code:"unrecognized-block", line:2, ...issue}},
        ru, { repair: async () => assert.fail("unexpected repair"), audit: () => assert.fail("unexpected audit") });
    const first = prompt({message:"Block card could not be parsed. Check its fields and closing marker."});
    const el = notices.at(-1).el;
    assert.equal(el.match(node => node.classList.contains("rudonium-issue-heading")).textContent, "Формат карточки не распознан");
    assert.equal(el.match(node => node.classList.contains("rudonium-issue-description")), undefined);
    assert.equal(el.match(node => node.classList.contains("rudonium-location-path")).textContent, "База/Крепость.md");
    assert.equal(el.match(node => node.classList.contains("rudonium-location-line")).textContent, "строка 2");
    assert.ok(el.button("Исправить формат"));
    const count = notices.length;
    const close = node => node.match(e => e.classList.contains("rudonium-issue-stop")).onclick({stopPropagation() {}});
    await close(el);
    assert.equal(await first, "cancel");
    assert.equal(notices.length, count+1);
    assert.equal(notices.at(-1).el.match(n => n.classList.contains("rudonium-status-text")).textContent, "Синхронизация отменена.");
    const second = prompt({message:separatorAdvice});
    assert.match(notices.at(-1).el.textContent, /пробелы вокруг разделителя ::/);
    const third = prompt({message:"Missing column",russianMessage:"Отсутствует столбец «Перевод»."});
    assert.equal(await second, "cancel");
    assert.match(notices.at(-1).el.textContent, /Отсутствует столбец «Перевод»/);
    review.dismissMissingCardReview(app);
    assert.equal(await third, "cancel");
    assert.equal(notices.length, count+3, "replacing or dismissing prompts never shows a false cancellation");
});

test("the format notice opens the reviewed Markdown together with its own ID in the live editor", async () => {
    global.createFragment = () => page.createDocumentFragment();
    const { load } = require("./benchmark/migration-modules.cjs");
    const { createHash } = require("node:crypto");
    const real = await load(["card-export-diagnostics", "linked-bullets", "card-format-presets", "duplicate-markers", "anki-id-marker", "markdown-pipeline", "anki"], {
        Md5: { hashStr: s => createHash("md5").update(s).digest("hex") },
    }, {anki: "export function invoke() {}"});
    const diagnostic = real["card-export-diagnostics"];
    const id = 1795150951806, path = "Base/История/Крепостные укрепления.md";
    const question = "- Каз1:: Сводчатые помещения внутри крепостных укреплений, защищённые от артиллерийского обстрела :: R";
    let lines;
    const selections = [];
    const editor = {
        getValue: () => lines.join("\n"), getLine: n => lines[n], lineCount: () => lines.length,
        setSelection: (from, to) => selections.push([from.line, from.ch, to.line, to.ch]), scrollIntoView() {},
    };
    const api = (await loadModules(undefined, true, {
        formatPromptHint: diagnostic.formatPromptHint, exportCardSourceDigest: diagnostic.exportCardSourceDigest,
        findIdMarkers: real["duplicate-markers"].findIdMarkers,
        openObsidianFile: async (_app, target, _origin, select) => { assert.equal(target, path); select(editor); },
    }))["./export-review-ui"];
    const app = makeHost().plugin.app;
    for (const suffix of [" | 2026-12-03", ""]) for (const eol of ["\r\n", "\n"]) {
        const marker = "<!--ID: " + id + suffix + "-->";
        const original = ["# Крепостные укрепления", question, marker, "Соседняя строка"];
        const [link] = await diagnostic.inspectLinkedSeparators(original.join(eol), {},
            {Knowledge: real["card-format-presets"].knowledgeBulletExpression}, () => "Knowledge");
        assert.ok(link);
        const issue = link.issue;
        assert.equal(diagnostic.isExportCardIssue(issue), true);
        assert.equal(diagnostic.isExportCardIssue({...issue, markerLine: 0}), false);
        assert.equal(issue.line, 2);
        assert.equal(issue.markerLine, 3);
        const wait = api.showSyncIssueDecision(app, {path, issue}, english, {repair: () => assert.fail()});
        const el = notices.at(-1).el;
        const button = el.match(node => node.classList.contains("rudonium-issue-location"));
        assert.equal(el.match(node => node.classList.contains("rudonium-location-line")).textContent, "line 2");
        const click = async content => {
            lines = content;
            selections.length = 0;
            button.onclick({stopPropagation() {}});
            await new Promise(setImmediate);
            return [...selections];
        };
        assert.deepEqual(await click(original), [[1, 0, 2, marker.length]]);
        assert.deepEqual(await click(["New heading", ...original]), [[2, 0, 3, marker.length]]);
        assert.deepEqual(await click(original.concat("Another card", marker)), []);
        assert.deepEqual(await click(["Heading", "Other question", marker]), []);
        assert.deepEqual(await click(["Heading", question, "No ID"]), []);
        assert.deepEqual(await click(["```markdown", question, marker, "```"]), []);
        api.dismissMissingCardReview(app);
        assert.equal(await wait, "cancel");
    }
});

test("Russian repair feedback distinguishes stale review, Anki profile change and connection failure", async () => {
    const { load } = require("./benchmark/migration-modules.cjs");
    const { uiDiagnostic, russianUi, englishUi } = (await load(["interface-language"], {}))["interface-language"];
    for (const [message, pattern] of [
        ["A file, Anki record, or the sync state changed. Preview the sync again.", /предпросмотр заново/],
        ["Cannot connect to Anki. Start desktop Anki.", /Нет связи с AnkiConnect/],
        ["net::ERR_CONNECTION_REFUSED", /Нет связи с AnkiConnect/],
        ["Expected Anki profile “One”, but Anki has “Другой” open. Switch profiles in Anki and try again.", /изменился профиль/],
    ]) {
        assert.match(uiDiagnostic(new Error(message), russianUi), pattern);
        assert.equal(uiDiagnostic(message, englishUi), message);
    }
});

test("Destructive prompts keep the alert and safe focus without a primary or solid red button", async () => {
    const { plugin: { app } } = makeHost();
    const { confirmDialog } = (await loadModules(undefined, true))["./dialog-confirmation"];
    for (const [destructive, accept] of [[true, false], [true, true], [false, true]]) {
        const response = confirmDialog(app, english, { title: "Check", message: "Check selected items",
            accept: "Continue", cancel: "Cancel", destructive });
        const root = app.modal.contentEl;
        const yes = root.button("Continue");
        const no = root.button("Cancel");
        assert.equal(page.focused, no);
        assert.equal(Boolean(root.match(n => n.attributes.role === "alert")), destructive);
        assert.equal(yes.classList.contains("rudonium-caution-action"), destructive);
        assert.equal(yes.classList.contains("mod-cta"), !destructive);
        assert.equal(yes.classList.contains("mod-warning"), false);
        (accept ? yes : no).onclick();
        assert.equal(await response, accept);
    }
});

test("Journal, image, rule and audit confirmation buttons share the same neutral theme", () => {
    for (const name of ["dialog-confirmation-core", "export-operation-journal-ui", "sync-change-history-ui",
        "rule-lifecycle", "local-image-optimization", "audit-repair-ui"]) {
        const source = readFileSync(overlay.file(name + ".ts"), "utf8");
        assert.ok(source.includes("rudonium-caution-action"), name);
        assert.ok(!source.includes("mod-warning"), name);
    }
    const css = readFileSync(overlay.file("../styles.css"), "utf8");
    assert.ok(!css.includes("#a4352d") && !css.includes("button.mod-warning"));
    for (const state of ["", ":enabled:hover", ":enabled:active", ":disabled"]) {
        assert.ok(css.includes("button:is(.rudonium-caution-action, .rudonium-form-remove, .rudonium-export-stop)" + state + " {"), state);
    }
});
