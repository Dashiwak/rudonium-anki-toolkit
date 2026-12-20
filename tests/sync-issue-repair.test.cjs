/*! SPDX-License-Identifier: GPL-3.0-only */
"use strict";
const assert = require("node:assert/strict");
const { test } = require("node:test");
const { load } = require("./benchmark/migration-modules.cjs");

const id = 1780035605752;
const syntax = { "Begin Note": "!--", "End Note": "!---" };
const first = ["!--", "EnDic26", "-FW: A", "ID: " + id, "!--- 2026_05_28"].join("\r\n");
const second = first.replace("-FW: A", "-FW: B");
const markdown = "before\r\n" + first + "\r\n[private](other.md)\r\n" + second + "\r\nafter";
class TFile {
    constructor(path) { this.path = path; this.extension = "md"; }
}
class MarkdownView {}
const snap = value => ({ modelName: "EnDic26", cards: [23], tags: ["keep"], fields: {
    "-FW": { value, order: 0 }, File: { value: "private-service", order: 1 },
}});
class Element {
    constructor(tag, opts = {}) {
        this.tag = tag; this.text = opts.text ?? ""; this.children = [];
        this.attributes = { ...opts.attr };
        this.classList = { add() {}, remove() {} };
    }
    createEl(tag, opts) { const el = new Element(tag, opts); el.parent = this; this.children.push(el); return el; }
    createDiv(opts) { return this.createEl("div", opts); }
    createSpan(opts) { return this.createEl("span", opts); }
    empty() { this.children = []; }
    remove() { if (this.parent) this.parent.children = this.parent.children.filter(child => child !== this); }
    setAttribute(key, value) { this.attributes[key] = value; }
    querySelector() { return null; }
    get lastElementChild() { return this.children.at(-1); }
    set textContent(value) { this.text = value; }
    setText(text) { this.text = text; }
    focus() { this.focused = true; }
    dispatchEvent(event) { if (event.type === "input") this.oninput?.(event); }
    all() { return [this, ...this.children.flatMap(el => el.all())]; }
}
let modal;
class ReviewModal {
    constructor(app) { this.app = app; this.modalEl = new Element("div"); this.contentEl = new Element("div"); this.titleEl = new Element("h2"); modal = this; }
    open() { this.onOpen(); }
    close() { this.releaseReview(); }
}

async function setup(realMarkers = false, inspectLinkedSeparators, suggestSeparatorSpacing) {
    const file = new TFile("a.md");
    const s = { disk: markdown, remote: snap("A"), profile: "One", writes: 0, remoteWrites: 0, views: [],
        missing: false, failNextFile: false, ignoreRemote: false, preflightCount: 0 };
    const plugin = { register(fn) { s.unload = fn; }, fields_dict: { EnDic26: ["-FW", "File"] }, settings: {
        Syntax: syntax, FILE_LINK_FIELDS: { EnDic26: "File" }, CONTEXT_FIELDS: {}, language: "en",
    }, app: { workspace: {getLeavesOfType: () => s.views}, metadataCache: { getCache: () => null }, vault: {
        getAbstractFileByPath: path => path === file.path ? file : undefined, getMarkdownFiles: () => [file],
        read: async () => s.disk,
        process: async (_file, edit) => {
            if (s.failNextFile) { s.failNextFile = false; throw Error("disk full"); }
            s.disk = edit(s.disk); s.writes++;
        },
    }}};
    const api = {
        TFile, MarkdownView, ReviewModal,
        addCopyButton(parent, value, label) { parent.createEl("button", { text: label }).onclick = () => { s.copied = value(); }; },
        setIcon(el, name) { el.icon = name; },
        confirmDialog: async (_app, _t, options) => { s.lastConfirmation = options; return s.confirmation !== false; },
        uiFor: () => (en, ru) => plugin.settings.language === "ru" ? ru : en,
        requireExpectedAnkiProfile: async (_plugin, pinned) => {
            if (s.readGate) await s.readGate;
            if (pinned && s.profile !== pinned) throw Error("Profile changed"); return s.profile;
        },
        inspectLinkedSeparators, suggestSeparatorSpacing, scanProfileFreeSettings: x => x, settingToData: async (_app, settings) => ({custom_regexps: settings.CUSTOM_REGEXPS}), editorPreviewMetadata: () => null,
        parsePortableMarkdown: async (_app, _data, file, text) => ({ previewCandidates: s.parse?.(text) ?? s.candidates ?? [
            { start: 8, end: 8 + first.length, identifier: id, note: {modelName: "EnDic26", fields: {"-FW":"A"}, deckName: "EnDic26"} },
        ]}),
        escapeRegex: raw => raw,
        exportCardSourceDigest: value => value,
        findIdMarkers: text => text.split(/\r?\n/).flatMap((line, i) => (line === "ID: " + id || line === "<!--ID: " + id + "-->") ? [{id, line: i + 1}] : []),
        indexVaultIds: async () => ({ complete: true, errors: [], duplicates: new Map([[id, [
            {path: "a.md", line: 5}, {path: "a.md", line: 11}, ...(s.extraOwner ? [{path:"elsewhere.md",line:2}] : [])]]]) }),
        readReviewedNoteSnapshots: async ids => {
            if (s.readFails) throw Error("notesInfo unavailable");
            return new Map(ids.flatMap(i => !s.remote || s.missing ? [] : [[i, structuredClone(s.remote)]]));
        },
        snapshotKey: note => JSON.stringify([note.modelName, note.cards, note.tags, note.fields]),
        snapshotFields: note => Object.entries(note.fields).map(([field, entry]) => [field, entry.value]),
        hasPendingAnkiWrite: () => false, hasPendingBidirectionalWrite: () => Boolean(s.pending),
        findOpenNotesForUpdate: async () => new Set(),
        updateNoteFields: (id, fields) => ({ action: "updateNoteFields", params: { note: {id, fields} }}),
        withAnkiDeadline: async op => op(),
        withAnkiWriteDeadline: async (_scope, op) => op(),
        invoke: async (action, params) => {
            if (action === "findNotes") { if (s.searchFails) throw Error("offline"); return s.missing ? [] : [id]; }
            if (action === "notesInfo") return s.missing ? [{}] : [{ noteId: id }];
            assert.equal(action, "updateNoteFields");
            s.remoteWrites++;
            for (const [field, value] of Object.entries(params.note.fields)) {
                if (!s.ignoreRemote) s.remote.fields[field].value = value;
            }
            return null;
        },
        installModalLayout: () => {}, uiDiagnostic: error => error.message,
        DuplicatePreflight: class {
            async check(targets) {
                s.preflightCount++;
                return new Map([[targets[0], { ankiCandidates: [{ id }] }]]);
            }
        },
    };
    const modules = await load([...(realMarkers ? ["duplicate-markers"] : []), "sync-issue-repair", "sync-issue-repair-data", "anki-id-marker", "markdown-pipeline", "bidirectional-blocks", "issue-badge", "sync-difference-ui"], api, {}, { Event });
    return { s, plugin, data: modules["sync-issue-repair-data"], ui: modules["sync-issue-repair"] };
}
const sources = [{path:"a.md", line: 5, markerLine: 5}];
const collision = { kind:"collision", id, sources, fields: ["-FW"], profile:"One" };
const duplicate = { kind:"duplicateId", id, sources, profile:"One" };
const settle = () => new Promise(resolve => setImmediate(resolve));

test("duplicate ID repair shows each whole block in one file and preserves CRLF and material outside the delimiters", async () => {
    const { data, ui, s, plugin } = await setup();
    const draft = await data.readRepairDraft(plugin, duplicate);
    assert.deepEqual(Array.from(draft.files[0].blocks, b=>b.value), [first, second]);
    const [a,b] = draft.files[0].blocks;
    a.value = a.value.replace("A", "A1");
    b.value = ui.unlinkRepairId(b.value,id).replace("B", "B2");
    await data.saveRepairDraft(plugin, duplicate, draft);
    assert.equal(s.disk, "before\r\n" + first.replace("A", "A1") + "\r\n[private](other.md)\r\n" +
        second.replace("ID: " + id + "\r\n", "").replace("B", "B2") + "\r\nafter");
    assert.equal(s.writes, 1);
    assert.equal(s.remoteWrites, 0);
});

test("incomplete fields are never fabricated, and a missing note is independently confirmed", async () => {
    const { data, s, plugin } = await setup();
    await assert.rejects(data.readRepairDraft(plugin,{...collision,kind:"obsidianOnly"}), /changed/);
    s.missing = true;
    const missing = await data.readRepairDraft(plugin,{...collision,kind:"obsidianOnly"});
    assert.equal(missing.notes.length,0); assert.equal(missing.files.length,1);
    const broken = await data.readRepairDraft(plugin,{kind:"ankiRead",id});
    assert.deepEqual(Array.from(broken.unavailable),[]); assert.deepEqual(Array.from(broken.missing),[id]); assert.equal(broken.notes.length,0);
    s.missing = false;
    await assert.rejects(data.saveRepairDraft(plugin,{...collision,kind:"obsidianOnly"},missing),/changed/);
    assert.equal(s.writes + s.remoteWrites,0);
});

test("duplicate first field resolves remote candidate and omits the generated file-link field", async () => {
    const { data, s, plugin } = await setup();
    const draft = await data.readRepairDraft(plugin,{ kind:"duplicateFirstField",sources });
    assert.equal(s.preflightCount,1);
    assert.deepEqual(Array.from(draft.notes[0].fields.keys()),["-FW"]);
    assert.equal(draft.notes[0].id,id);
});

test("concurrent card edits, wrong profiles and unsaved Obsidian editors abort before either write", async () => {
    for (const problem of ["file","remote","editor","profile"]) {
        const { data, s, plugin } = await setup();
        const draft = await data.readRepairDraft(plugin,collision);
        draft.notes[0].fields.set("-FW","merged");
        draft.files[0].blocks[0].value += "x";
        if (problem === "file") s.disk = "changed";
        if (problem === "remote") s.remote.fields["-FW"].value = "changed";
        if (problem === "editor") s.views = [{view: Object.assign(new MarkdownView(), {file: draft.files[0].file,
            getMode: () => "source", getViewData: () => "unsaved"})}];
        if (problem === "profile") s.profile = "Two";
        await assert.rejects(data.saveRepairDraft(plugin,collision,draft));
        assert.equal(s.writes + s.remoteWrites,0);
    }
});

test("retry after a partial repair verifies both sides and does not repeat the successful Anki write", async () => {
    const { data, s, plugin } = await setup();
    const draft = await data.readRepairDraft(plugin,collision);
    draft.files[0].blocks[0].value = first.replace("A","merged");
    draft.notes[0].fields.set("-FW","merged");
    s.failNextFile = true;
    await assert.rejects(data.saveRepairDraft(plugin,collision,draft), /disk full/);
    assert.equal(s.remote.fields["-FW"].value,"merged"); assert.equal(s.writes,0);
    await data.saveRepairDraft(plugin,collision,draft);
    assert.equal(s.remoteWrites,1); assert.equal(s.writes,1);
    await data.saveRepairDraft(plugin,collision,draft);
    assert.equal(s.remoteWrites,1); assert.equal(s.writes,1);
});

test("a successful transport reply that did not update Anki prevents the dependent Markdown write", async () => {
    const { data, s, plugin } = await setup();
    const draft = await data.readRepairDraft(plugin,collision);
    draft.files[0].blocks[0].value += "changed";
    draft.notes[0].fields.set("-FW","different");
    s.ignoreRemote = true;
    await assert.rejects(data.saveRepairDraft(plugin,collision,draft),/changed/);
    assert.equal(s.writes,0);
});

test("the modal shows existing sides, uses the same Russian issue-code badge, and resolves skip/cancel without writes", async () => {
    const { ui, s, plugin } = await setup();
    plugin.settings.language = "ru";
    for (const [i, kind] of ["collision","ankiOnly","obsidianOnly","duplicateFirstField","duplicateId","format","ankiRead","marker"].entries()) {
        s.missing = kind === "obsidianOnly";
        if (kind === "marker") { s.disk = "Before\n<!--ID: " + id + "-->\nAfter"; s.candidates = []; }
        const done = ui.openSyncIssueRepair(plugin, {kind,id,sources: kind === "marker" ? [{path:"a.md",line:2}] : sources,restore() {}});
        await settle();
        const badge = modal.titleEl.all().find(el => el.text === "Код ошибки: ");
        assert.equal(badge?.children[0].text, kind === "collision" ? undefined : String(i));
        if (kind === "duplicateId") assert.ok(modal.titleEl.all().some(el => el.text.trimEnd() === "Дубликат ID"));
        const captions = ["Сохранить значения полей","Восстановить в Obsidian…","Убрать связь у карточки","Сохранить изменения карточек",
            "Сохранить связи ID","Сохранить формат карточки","Проверить и продолжить","Убрать маркер ID"];
        const primary = actionNamed(modal.contentEl.children.at(-1), captions[i]);
        assert.ok(primary, kind);
        assert.equal(primary.disabled, ["collision","duplicateFirstField","duplicateId","format"].includes(kind), kind);
        const heads = modal.contentEl.all().filter(el => el.tag === "h3").map(el => el.text);
        assert.deepEqual(heads,["Obsidian","Anki"]);
        const skip = modal.contentEl.all().find(el => el.tag === "button" && el.text === "Пропустить запись");
        if (kind === "collision") modal.close();
        else skip.onclick();
        assert.equal(await done, kind === "collision" ? "back" : "skip");
    }
    assert.equal(s.writes + s.remoteWrites,0);
});

test("the real modal saves edited fields and only reports fixed after the lock callback completes", async () => {
    const { ui, s, plugin } = await setup();
    let locks = 0;
    const done = ui.openSyncIssueRepair(plugin,{...collision, withWriteLock: async action => { locks++; await action(); }});
    await settle();
    const controls = modal.contentEl.all();
    const [md,remote] = controls.filter(el => el.tag === "textarea");
    const commands = modal.contentEl.children.at(-1).children.filter(child => child.tag === "button");
    assert.deepEqual(commands.map(action => action.text), ["Save field values", "Skip record", "Stop synchronization"]);
    assert.equal(md.value, "A");
    assert.equal(md.parent.children[0].text, "-FW · Markdown");
    assert.equal(remote.parent.children[0].text, "-FW · HTML");
    const localBadge = md.parent.children[0].children.find(el => el.text === "Edited");
    assert.equal(localBadge.hidden, true);
    md.value = "OK"; md.oninput();
    assert.equal(localBadge.hidden, false);
    assert.ok(controls.some(el => el.text === "Edited · Obsidian"));
    remote.value = "OK"; remote.oninput();
    assert.ok(controls.some(el => el.text === "Edited · Obsidian, Anki"));
    assert.equal(modal.guardTabClose, true);
    modal.resumingReview = true;
    modal.onOpen();
    modal.resumingReview = false;
    assert.ok(modal.contentEl.all().includes(remote));
    assert.equal(remote.value, "OK");
    controls.find(el => el.tag === "button" && el.text === "Save field values").onclick();
    assert.equal(await done,"fixed"); assert.equal(locks,1);
    assert.equal(s.remote.fields["-FW"].value,"OK");
    assert.ok(s.disk.includes("-FW: OK"));
});

test("the user can undo a previously saved field after the second side failed", async () => {
    const { data, s, plugin } = await setup();
    const draft = await data.readRepairDraft(plugin,collision);
    draft.files[0].blocks[0].value += "changed";
    draft.notes[0].fields.set("-FW","intermediate");
    s.failNextFile = true;
    await assert.rejects(data.saveRepairDraft(plugin,collision,draft), /disk full/);
    draft.notes[0].fields.set("-FW","A");
    await data.saveRepairDraft(plugin,collision,draft);
    assert.equal(s.remote.fields["-FW"].value,"A"); assert.equal(s.remoteWrites,2); assert.equal(s.writes,1);
});

test("cancelled scan, plugin unload and an unsettled two-way request prevent repair writes", async () => {
    for (const event of ["abort","unload","pending"]) {
        const { ui, data, s, plugin } = await setup();
        const controller = new AbortController();
        if (event === "pending") {
            const draft = await data.readRepairDraft(plugin,collision);
            draft.notes[0].fields.set("-FW","unsafe");
            s.pending = true;
            await assert.rejects(data.saveRepairDraft(plugin,collision,draft),/pending/);
        } else {
            const done = ui.openSyncIssueRepair(plugin,{...collision,signal:controller.signal});
            await settle();
            const btn = modal.contentEl.all().find(el => el.tag === "button" && el.text === "Save field values");
            if (event === "abort") controller.abort();
            else s.unload();
            btn.onclick();
            assert.equal(await done,"cancel");
        }
        assert.equal(s.writes + s.remoteWrites,0);
    }
});

test("repair refuses to save a duplicate-ID fix while both Markdown blocks still claim the ID", async () => {
    const { data, s, plugin } = await setup();
    const draft = await data.readRepairDraft(plugin,duplicate);
    draft.files[0].blocks[0].value += "unrelated";
    await assert.rejects(data.saveRepairDraft(plugin,duplicate,draft), /more than one/);
    assert.equal(s.writes + s.remoteWrites,0);
});

test("Anki read errors keep the real ID available for navigation without offering an empty editable note", async () => {
    const { ui, s, plugin } = await setup();
    s.readFails = true;
    const done = ui.openSyncIssueRepair(plugin,{kind:"ankiRead",id});
    await settle();
    const nodes = modal.contentEl.all();
    assert.ok(nodes.some(n => n.text === "Open in Anki"));
    assert.ok(nodes.every(n => n.tag !== "textarea"));
    assert.ok(nodes.every(n => n.text !== "Verify and continue"));
    modal.close(); assert.equal(await done,"back");
});

test("restoring an Anki-only note resumes only after confirmation from the restore editor", async () => {
    const { ui, plugin } = await setup();
    let confirm, childSignal, finished = false;
    const done = ui.openSyncIssueRepair(plugin,{kind:"ankiOnly",id,
        restore(profile, onRestored, signal) { assert.equal(profile,"One"); confirm = onRestored; childSignal = signal; }
    });
    void done.then(() => { finished = true; });
    await settle();
    modal.contentEl.all().find(n => n.text === "Restore in Obsidian…").onclick();
    await settle();
    assert.equal(typeof confirm,"function"); assert.equal(finished,false);
    confirm(); assert.equal(await done,"fixed"); assert.equal(childSignal.aborted,true);
});

function actionNamed(parent, name) {
    return parent.all().find(node => node.tag === "button" && node.all().some(child => child.text === name));
}

test("all duplicate blocks are on the Obsidian side and deletion is marked locally, confirmed by path and reversible before saving", async () => {
    const { ui, s, plugin } = await setup();
    plugin.settings.language = "ru";
    const done = ui.openSyncIssueRepair(plugin, { ...duplicate, origin: "audit" });
    await settle();
    const sides = modal.contentEl.all().filter(node => node.attributes["data-repair-side"]);
    const actions = modal.contentEl.children.at(-1).children.filter(child => child.tag === "button");
    assert.deepEqual(actions.map(action => action.text), ["Сохранить связи ID", "Отмена"]);
    assert.deepEqual(sides.map(node => node.attributes["data-repair-side"]), ["obsidian", "anki"]);
    const [left, right] = sides;
    assert.ok(left.children[0].all().some(child => child.text === "2 блока"));
    assert.ok(right.children[0].all().some(child => child.text === "1 запись"));
    assert.equal(left.children.length, 3);
    assert.equal(right.children.length, 2);
    const secondCard = left.children[2];
    const remove = actionNamed(secondCard, "Удалить блок");
    assert.equal(remove.children[0].icon, "trash-2");
    assert.ok(actionNamed(secondCard, "Открыть в Obsidian"));
    assert.ok(actionNamed(secondCard, "Убрать связь у карточки"));
    remove.onclick(); await settle();
    assert.equal(s.writes, 0);
    assert.ok(actionNamed(secondCard, "Оставить блок"));
    remove.onclick(); await settle();
    assert.ok(actionNamed(secondCard, "Удалить блок"));
    remove.onclick(); await settle();
    s.confirmation = false;
    actionNamed(modal.contentEl, "Удалить отмеченные блоки…").onclick(); await settle();
    assert.ok(s.lastConfirmation.message.includes("a.md"));
    assert.equal(s.writes + s.remoteWrites, 0);
    s.confirmation = true;
    actionNamed(modal.contentEl, "Удалить отмеченные блоки…").onclick();
    assert.equal(await done, "fixed");
    assert.equal(s.disk, "before\r\n" + first + "\r\n[private](other.md)\r\nafter");
    assert.equal(s.remoteWrites, 0);
});

test("duplicate first-field repair removes a verified whole card and retains the other card and its surrounding text", async () => {
    const { data, plugin, s } = await setup();
    const req = { kind:"duplicateFirstField", sources: [...sources, {path:"a.md", line:11}], profile:"One" };
    const draft = await data.readRepairDraft(plugin, req);
    draft.files[0].blocks[0].remove = true;
    await data.saveRepairDraft(plugin, req, draft);
    assert.equal(s.disk, "before\r\n[private](other.md)\r\n" + second + "\r\nafter");
});

test("deletion requires verified bounds and never removes every owner of a duplicated ID", async () => {
    const { data, plugin, s } = await setup();
    const d = await data.readRepairDraft(plugin, duplicate);
    for (const block of d.files[0].blocks) block.remove = true;
    await assert.rejects(data.saveRepairDraft(plugin, duplicate, d), /Keep the original ID/);
    const source = { startColumn:0,endColumn:1,path:"a.md",line:4,digest:"-" };
    const partial = {kind:"duplicateFirstField",sources:[source]};
    const separate = await data.readRepairDraft(plugin, partial);
    assert.equal(separate.files[0].blocks[0].wholeCard,false);
    separate.files[0].blocks[0].remove = true;
    await assert.rejects(data.saveRepairDraft(plugin,partial,separate),/Unverified/);
    assert.equal(s.writes + s.remoteWrites,0);
});

test("Anki-only edits stay in the draft when the user cancels the destination picker", async () => {
    const { ui, plugin, s } = await setup();
    let dismiss, edits;
    const done = ui.openSyncIssueRepair(plugin, {kind:"ankiOnly", id, origin:"audit",
        restore(_profile,_complete,_signal,closeChild,_parent,pending){dismiss=closeChild; edits=pending;}});
    await settle();
    const fields = modal.contentEl.all().filter(n => n.tag === "textarea");
    assert.ok(fields.length && fields.every(n=>!n.readOnly));
    fields[0].value = "new"; fields[0].oninput();
    actionNamed(modal.contentEl, "Copy Note ID").onclick();
    assert.equal(s.copied, String(id));
    actionNamed(modal.contentEl,"Restore in Obsidian…").onclick(); await settle();
    assert.equal(fields[0].readOnly, true);
    assert.equal(edits.fields["-FW"], "new");
    assert.equal(edits.original.fields["-FW"].value, "A");
    assert.equal(typeof edits.apply, "function");
    dismiss();
    assert.equal(fields[0].readOnly, false);
    actionNamed(modal.contentEl,"Cancel").onclick();
    assert.equal(await done,"cancel");
    assert.equal(s.writes + s.remoteWrites,0);
});

test("closing a dirty repair keeps the draft when the user declines discard", async () => {
    const { ui, plugin, s } = await setup();
    const done = ui.openSyncIssueRepair(plugin, { ...collision,origin:"export" });
    await settle();
    const edit = modal.contentEl.all().find(n=>n.tag==="textarea");
    edit.value+="x";edit.oninput();
    s.confirmation=false;modal.close();await settle();
    assert.equal(edit.value.endsWith("x"),true);
    assert.equal(s.lastConfirmation.cancel,"Continue editing");
    s.confirmation=true;actionNamed(modal.contentEl,"Stop export").onclick();
    assert.equal(await done,"cancel");
    assert.equal(s.writes + s.remoteWrites,0);
});

test("new duplicate in a different Markdown file after opening the repair aborts before either write", async () => {
    const { data, plugin, s } = await setup();
    const draft = await data.readRepairDraft(plugin, duplicate);
    draft.files[0].blocks[1].remove = true;
    draft.notes[0].fields.set("-FW", "merged");
    s.extraOwner = true;
    await assert.rejects(data.saveRepairDraft(plugin,duplicate,draft), /changed/);
    assert.equal(s.writes + s.remoteWrites, 0);
});

test("queue skip is available while an Anki read is still pending and releases the repair exactly once", async () => {
    const { ui, plugin, s } = await setup();
    let resume;
    s.readGate = new Promise(resolve => { resume = resolve; });
    const result = ui.openSyncIssueRepair(plugin, { ...duplicate, origin: "export" });
    actionNamed(modal.contentEl, "Skip record").onclick();
    assert.equal(await result, "skip");
    resume();
    await settle();
    assert.equal(modal.contentEl.children.length, 0);
    assert.equal(s.writes + s.remoteWrites, 0);
});

test("unlink operates on just the selected live block and can be undone by editing the draft", async () => {
    const { ui, plugin, s } = await setup();
    const done = ui.openSyncIssueRepair(plugin, { ...duplicate, origin: "audit" });
    await settle();
    const local = modal.contentEl.all().find(n => n.attributes["data-repair-side"] === "obsidian");
    const [original, copy] = local.children.slice(1).map(card => card.all().find(n => n.tag === "textarea"));
    const tools = local.children[2];
    actionNamed(tools, "Unlink this card").onclick();
    await settle();
    assert.equal(copy.value.includes(String(id)), false);
    assert.ok(original.value.includes(String(id)));
    assert.ok(actionNamed(tools, "Link removed"));
    assert.equal(copy.focused, true);
    assert.equal(s.writes + s.remoteWrites, 0);
    copy.value = second;
    copy.oninput();
    assert.ok(actionNamed(tools, "Unlink this card"));
    actionNamed(modal.contentEl, "Cancel").onclick();
    assert.equal(await done, "cancel");
});

test("a conflict with two editable fields preserves verified spans, original line endings and the ID", async () => {
    const { ui, plugin, s } = await setup();
    s.disk = "before\r\n" + ["!--", "EnDic26", "Front: Q", "Back: Long answer", "ID: " + id, "!---"].join("\r\n") + "\r\nafter";
    plugin.fields_dict.EnDic26 = ["Front", "Back"];
    s.remote.fields = { Front: { value: "F", order: 0 }, Back: { value: "B", order: 1 } };
    const done = ui.openSyncIssueRepair(plugin, { ...collision, sources: [{path:"a.md", line:6, markerLine:6}], fields:["Front","Back"] });
    await settle();
    const editors = modal.contentEl.all().filter(n => n.tag === "textarea");
    assert.deepEqual(editors.map(n => n.value), ["Q","Long answer","F","B"]);
    for (const [index,value] of ["A longer question", "Two\nlines", "A longer question", "Two<br>lines"].entries()) {
        editors[index].value = value;
        editors[index].oninput();
    }
    actionNamed(modal.contentEl, "Save field values").onclick();
    assert.equal(await done, "fixed");
    assert.equal(s.disk, "before\r\n" + ["!--","EnDic26","Front: A longer question","Back: Two","lines","ID: " + id,"!---"].join("\r\n") + "\r\nafter");
    assert.equal(s.remote.fields.Back.value, "Two<br>lines");
});

test("the restore step writes its frozen Anki values and a later attempt can undo a prior write", async () => {
    const { ui, plugin, s } = await setup();
    let pending, dismiss;
    const done = ui.openSyncIssueRepair(plugin, {kind:"ankiOnly", id, origin:"audit",
        restore(_profile,_complete,_signal,closeChild,_parent,edits) { pending=edits; dismiss=closeChild; }});
    await settle();
    const [field] = modal.contentEl.all().filter(n => n.tag === "textarea");
    field.value = "staged"; field.oninput();
    actionNamed(modal.contentEl, "Restore in Obsidian…").onclick();
    await settle();
    // Simulate a stale event from a previously docked editor even though it is read-only.
    field.value = "later"; field.oninput();
    await pending.apply();
    assert.equal(s.remote.fields["-FW"].value, "staged");
    assert.equal(s.remoteWrites, 1);
    dismiss();
    field.value = "A"; field.oninput();
    actionNamed(modal.contentEl, "Restore in Obsidian…").onclick();
    await settle();
    assert.equal(pending.original.fields["-FW"].value, "staged");
    await pending.apply();
    assert.equal(s.remote.fields["-FW"].value, "A");
    assert.equal(s.remoteWrites, 2);
    dismiss();
    actionNamed(modal.contentEl, "Cancel").onclick();
    assert.equal(await done, "cancel");
});

test("one primary click removes only the orphan marker; confirmed absence and unreadable fields remain distinct", async () => {
    const {ui,s,plugin} = await setup();
    s.candidates = [];
    const marker = "<!--ID: " + id + "-->";
    for (const state of ["absent","present","unreadable","unknown"]) {
        s.disk = "Instruction with an example :: in prose.\r\n" + marker + "\r\nIndependent paragraph";
        s.missing = state === "absent";
        s.readFails = state === "unreadable" || state === "unknown";
        s.searchFails = state === "unknown";
        const done = ui.openSyncIssueRepair(plugin,{kind:"marker",id,profile:"One",origin:"audit",sources:[{path:"a.md",line:2}]});
        await settle();
        const remove = actionNamed(modal.contentEl.children.at(-1), "Remove ID marker");
        assert.equal(remove.disabled, false);
        assert.equal(modal.contentEl.all().find(n=>n.tag==="textarea").value,marker);
        const remote = modal.contentEl.all().find(n=>n.attributes["data-repair-side"] === "anki");
        assert.equal(remote.all().some(n=>n.text==="No matching note"), state === "absent");
        assert.equal(remote.all().some(n=>n.text==="Could not verify the note in Anki"), state === "unknown");
        assert.equal(remote.all().some(n=>n.text==="Could not read note fields"), state === "unreadable");
        assert.equal(!!actionNamed(remote,"Open in Anki"), state === "present" || state === "unreadable");
        remove.onclick();
        assert.equal(await done,"fixed");
        assert.equal(s.disk,"Instruction with an example :: in prose.\r\nIndependent paragraph");
        assert.equal(s.remoteWrites,0);
    }
});

test("orphan repair rejects a stale marker location before offering a Markdown edit", async () => {
    const {data,s,plugin}=await setup();
    const req={kind:"marker",id,profile:"One",sources:[{path:"a.md",line:2}]};
    s.candidates=[];
    s.disk = "Instruction\nA new paragraph now occupies this line.\n<!--ID: " + id + "-->";
    await assert.rejects(data.readRepairDraft(plugin,req),/changed/);
    assert.equal(s.writes+s.remoteWrites,0);
});

test("retyping a different orphan number cannot silently resolve a marker issue", async () => {
    const {data,s,plugin}=await setup();
    s.disk = "Instruction\n<!--ID: " + id + "-->";
    s.candidates = [];
    const req={kind:"marker",id,profile:"One",sources:[{path:"a.md",line:2}]};
    const draft=await data.readRepairDraft(plugin,req);
    draft.files[0].blocks[0].value="<!--ID: 987-->";
    await assert.rejects(data.saveRepairDraft(plugin,req,draft),/does not identify/);
    assert.equal(s.writes+s.remoteWrites,0);
});

test("missing link primary removes just the stale link and rechecks Anki before writing", async () => {
    for (const reappears of [false, true]) {
        const {ui, s, plugin} = await setup();
        s.missing = true;
        const done = ui.openSyncIssueRepair(plugin, {...collision, kind:"obsidianOnly", origin:"audit"});
        await settle();
        const unlink = actionNamed(modal.contentEl.children.at(-1), "Unlink this card");
        assert.equal(unlink.disabled, false);
        s.missing = !reappears;
        unlink.onclick(); await settle();
        if (reappears) {
            assert.equal(s.disk, markdown);
            assert.ok(modal.contentEl.all().some(n=>n.attributes.role === "alert"));
            modal.close(); assert.equal(await done, "cancel");
        } else {
            assert.equal(await done, "fixed");
            assert.equal(s.disk, markdown.replace("ID: " + id + "\r\n", ""));
        }
        assert.equal(s.remoteWrites, 0);
    }
});

test("the marker action preserves inline prose, custom comment metadata and unrelated YAML", async () => {
    const {ui, s, plugin} = await setup(true);
    s.candidates = [];
    const examples = [
        ["Text <!--ID: " + id + "--> after.", 1, "Text  after."],
        ["<!--ID: " + id + " private metadata-->", 1, "<!-- private metadata-->"],
        ["Heading\nID: " + id + " retained annotation\nEnd", 2, "Heading\n retained annotation\nEnd"],
        ["---\r\nanki-page-ID: '" + id + "' # keep this\r\ntags: [personal]\r\n---\r\nBody", 2,
         "---\r\n# keep this\r\ntags: [personal]\r\n---\r\nBody"],
    ];
    for (const [source, line, expected] of examples) {
        s.disk = source;
        const done = ui.openSyncIssueRepair(plugin, {kind:"marker", id, sources:[{path:"a.md", line}], origin:"audit"});
        await settle();
        const remove = actionNamed(modal.contentEl.children.at(-1), "Remove ID marker");
        assert.ok(remove && !remove.disabled, source + " " + modal.contentEl.all().map(el => el.text).join(" "));
        remove.onclick();
        await settle();
        assert.equal(s.disk, expected);
        assert.equal(await done, "fixed");
    }
    assert.equal(s.remoteWrites, 0);
});

test("removing a marker refuses a concurrent edit and leaves both copies intact", async () => {
    const {ui, s, plugin} = await setup();
    s.candidates = [];
    s.disk = "Before\n<!--ID: " + id + "-->\nAfter";
    const done = ui.openSyncIssueRepair(plugin, {kind:"marker", id, sources:[{path:"a.md", line:2}], origin:"audit"});
    await settle();
    const remove = actionNamed(modal.contentEl.children.at(-1), "Remove ID marker");
    s.disk = "New text in another editor";
    remove.onclick(); await settle();
    assert.equal(s.writes + s.remoteWrites, 0);
    assert.ok(modal.contentEl.all().some(n=>n.attributes.role === "alert"));
    modal.close(); assert.equal(await done,"cancel");
});

test('notice primary removes only the addressed orphan without opening a review or writing to Anki', async () => {
    const {ui, s, plugin} = await setup(true);
    const previousModal = modal;
    s.candidates = [];
    s.disk = "Before\r\n<!--ID: " + id + "-->\r\nAfter";
    s.readFails = s.searchFails = true;
    const request = {kind: "marker", primary: true, profile: "One", id, sources: [{path:"a.md",line:2}]};
    let locked = 0;
    request.withWriteLock = async commit => { locked++; await commit(); };
    assert.equal(await ui.openSyncIssueRepair(plugin, request), "fixed");
    assert.equal(s.disk, "Before\r\nAfter");
    assert.equal(s.writes, 1); assert.equal(s.remoteWrites, 0); assert.equal(locked, 1);
    assert.equal(modal, previousModal);
    await assert.rejects(ui.openSyncIssueRepair(plugin, request), /changed/);
    s.disk = "Instruction\n<!--ID: " + id + "-->";
    s.candidates = [{start:0,end:11,identifier:id}];
    await assert.rejects(ui.openSyncIssueRepair(plugin, request), /changed/);
    s.candidates = [];
    s.disk = "<!--ID: " + id + "-->\n<!--ID: " + id + "-->";
    await assert.rejects(ui.openSyncIssueRepair(plugin, request), /changed/);
    s.profile = "Different";
    await assert.rejects(ui.openSyncIssueRepair(plugin, request), /Profile changed/);
    assert.equal(s.writes, 1);
});

test('audit marker preview is local, follows the editor and does not display text at a stale location', async () => {
    const {plugin, data, s} = await setup(true);
    const location = {path:'a.md', line:2, markerLine:2};
    const marker = '<!--ID: ' + id + '-->';
    s.disk = 'First manuscript\r\n' + marker + '\r\nEnd\r\nAnother';
    s.readFails = s.searchFails = true;
    assert.equal(await data.readAuditMarkerExcerpt(plugin, location, id), 'First manuscript\n' + marker + '\nEnd');
    const view = Object.assign(new MarkdownView(), {file:plugin.app.vault.getAbstractFileByPath('a.md'),
        getMode: () => 'source', getViewData: () => 'Edited manuscript\n'+marker+'\nEdited end'});
    s.views = [{view}];
    assert.equal(await data.readAuditMarkerExcerpt(plugin, location, id), 'Edited manuscript\n' + marker + '\nEdited end');
    view.getViewData = () => 'Header\nUnrelated text\n'+marker;
    await assert.rejects(data.readAuditMarkerExcerpt(plugin, location, id), /changed/);
    assert.equal(s.writes + s.remoteWrites, 0);
});

test('missing-note shortcut, verified retry and direct restore follow the selected action', async () => {
    const {ui, s, plugin} = await setup();
    const previousModal = modal;
    const request = {...collision, primary: true, origin: "export", signal: new AbortController().signal};
    await assert.rejects(ui.openSyncIssueRepair(plugin, {...request, kind:'obsidianOnly'}), /changed/);
    s.missing = true;
    assert.equal(await ui.openSyncIssueRepair(plugin, {...request, kind:'obsidianOnly'}), 'fixed');
    assert.equal(s.disk, markdown.replace("ID: " + id + "\r\n", ""));
    s.missing = false;
    assert.equal(await ui.openSyncIssueRepair(plugin, {...request, sources:[], kind:'ankiRead'}), 'fixed');
    delete s.remote.fields.File;
    await assert.rejects(ui.openSyncIssueRepair(plugin, {...request, sources:[], kind:'ankiRead'}), /complete note/);
    for (const restore of [true,false]) {
        const answer = await ui.openSyncIssueRepair(plugin, {...request, kind:'ankiOnly',
            restore(profile, committed, signal, dismissed) {
                assert.equal(profile, 'One'); assert.equal(signal, request.signal);
                if (restore) committed();
                dismissed();
            }});
        assert.equal(answer, restore ? 'fixed' : 'back');
    }
    assert.equal(s.remoteWrites, 0); assert.equal(modal, previousModal);
});

test('guided primary lets the user choose the exact conflict value or keep the ID on a specific source', async () => {
    const {ui, s, plugin} = await setup();
    let chosen;
    const answer = ui.openSyncIssueRepair(plugin, {...collision, primary:true, conflictChoice:{
        field:'Front', obsidian:'My edit', anki:'Their edit', allowedSide:'anki', choose:side=>{ chosen=side; }
    }});
    assert.equal(actionNamed(modal.contentEl, "Use Obsidian value"), undefined);
    assert.ok(modal.contentEl.all().some(n=>n.text==='Their edit'));
    actionNamed(modal.contentEl, "Use Anki value").onclick();
    assert.equal(await answer, 'fixed'); assert.equal(chosen,'anki');
    const fixed = ui.openSyncIssueRepair(plugin, {...duplicate, primary:true});
    await settle();
    const choices = modal.contentEl.all().filter(n=>n.tag==='button' && n.lastElementChild?.text==="Keep ID on this card");
    assert.equal(choices.length, 2);
    choices[0].onclick(); await settle(); choices[1].onclick(); await settle();
    assert.equal(s.disk, markdown);
    actionNamed(modal.contentEl.children.at(-1), "Save ID links").onclick();
    assert.equal(await fixed, 'fixed');
    assert.equal(s.disk, markdown.replace("ID: " + id + "\r\n", ""));
    assert.equal(s.remoteWrites, 0);
});

test('primary opens the Markdown source ready to edit for duplicate first fields and invalid formats', async () => {
    const {ui, plugin} = await setup();
    for (const kind of ['duplicateFirstField','format']) {
        const done = ui.openSyncIssueRepair(plugin,{kind,primary:true,sources,origin:'export'});
        await settle();
        assert.ok(modal.contentEl.all().some(n => n.tag === 'textarea' && n.focused),kind);
        modal.close(); assert.equal(await done,'back');
    }
});

test('ambiguous missing link opens manual review after releasing the write lock', async () => {
    const {ui,s,plugin} = await setup();
    s.missing = true; s.candidates = [];
    let locked = false;
    const done = ui.openSyncIssueRepair(plugin,{...collision,kind:'obsidianOnly',primary:true,origin:'export',
        withWriteLock:async run => {
            assert.equal(locked,false);
            locked=true;
            try { await run(); } finally { locked=false; }
        }});
    await settle();
    assert.equal(locked,false);
    assert.ok(modal.contentEl.all().some(n => n.tag === 'textarea'));
    modal.close(); assert.equal(await done,'back');
    assert.equal(s.writes + s.remoteWrites,0);
});

test("bulk marker cleanup preserves live cards, ambiguous IDs and edited files, and retries safely", async () => {
    const {plugin, s, data} = await setup(true);
    const targets = [0, 1, 2, 3].map((n, i) => ({path: "a.md", line: i + 2, id: id + n}));
    s.disk = ["Words", ...targets.map(target => "<!--ID: " + target.id + "-->"), "<!--ID: " + (id + 3) + "-->", "Tail"].join("\r\n");
    s.candidates = [{identifier: id + 2}];
    const run = new data.MarkerRepairRun();
    await run.apply(plugin, targets, "One", () => {});
    assert.equal(run.removed, 2);
    assert.deepEqual(targets.map(target => run.needsReview(target)), [false, false, true, true]);
    assert.equal(s.disk, ["Words", "<!--ID: " + (id + 2) + "-->", "<!--ID: " + (id + 3) + "-->", "<!--ID: " + (id + 3) + "-->", "Tail"].join("\r\n"));
    await run.apply(plugin, targets, "One", () => {});
    assert.equal(s.writes, 1);
    assert.equal(s.remoteWrites, 0);
    const foreign = {path: "b.md", id: id+4, line: 1};
    await run.apply(plugin, [foreign], "One", () => {}, undefined, new Set([foreign.id]));
    assert.equal(run.needsReview(foreign), true);
    assert.equal(run.removed, 2);

    const editor = Object.assign(new MarkdownView(), {file: {path: "a.md"}, getMode: () => "source", getViewData: () => "Other text"});
    s.views = [{view: editor}];
    s.disk = "<!--ID: " + id + "-->";
    await new data.MarkerRepairRun().apply(plugin, [{path: "a.md", id, line: 1}], "One", () => {});
    assert.equal(s.writes, 1);
});

test("bulk cleanup checks scope inside each atomic source change", async () => {
    const {plugin, s, data} = await setup(true);
    s.candidates = [];
    s.disk = "<!--ID: " + id + "-->";
    let stale = false;
    const process = plugin.app.vault.process;
    plugin.app.vault.process = (file, edit) => { stale = true; return process(file, edit); };
    const run = new data.MarkerRepairRun();
    await assert.rejects(run.apply(plugin, [{path: "a.md", line: 1, id}], "One", () => {
        if (stale) throw Error("scope changed");
    }), /scope changed/);
    assert.equal(run.removed, 0);
    assert.equal(s.writes, 0);
});

test("bulk marker counts reflect only this command's completed writes when a file changes or the run stops", async () => {
    for (const outcome of ["already removed", "disk full", "stopped after write"]) {
        const {plugin, s, data} = await setup(true);
        s.disk = "Before\n<!--ID: " + id + "-->\nAfter";
        s.candidates = [];
        const vault = plugin.app.vault;
        let reads = 0;
        const controller = new AbortController();
        if (outcome === "already removed") {
            vault.read = async () => {
                if (++reads === 2) s.disk = "Before\nAfter";
                return s.disk;
            };
        } else if (outcome === "disk full") s.failNextFile = true;
        else {
            const process = vault.process;
            vault.process = async (...args) => { await process(...args); controller.abort(); };
        }
        const target = {path: "a.md", line: 2, id};
        const run = new data.MarkerRepairRun();
        const apply = run.apply(plugin, [target], "One", () => {}, controller.signal);
        if (outcome === "stopped after write") await assert.rejects(apply, {name: "AbortError"});
        else await apply;
        const changed = outcome === "stopped after write";
        assert.equal(run.removed, changed ? 1 : 0, outcome);
        assert.equal(run.needsReview(target), !changed, outcome);
        assert.equal(s.writes, changed ? 1 : 0, outcome);
        assert.equal(run.confirmedSummary(en => en), changed ? "ID markers removed in Obsidian: 1." : "", outcome);
    }
});

test("an old orphan report cannot remove the dated ID of a linked card with a damaged separator", async () => {
    const mods = await load(["card-export-diagnostics", "linked-bullets", "anki-id-marker", "duplicate-markers", "markdown-pipeline", "card-format-presets", "anki"],
        {Md5: { hashStr: value => value }}, {anki: "export function invoke() {}"});
    const classify = mods["card-export-diagnostics"].inspectLinkedSeparators;
    const {plugin, s, data} = await setup(true, classify);
    plugin.settings.CUSTOM_REGEXPS = {Strict: mods["card-format-presets"].standardKnowledgeExpression, Permissive: mods["card-format-presets"].remNoteExpression};
    const marker = "<!--ID: " + id + " | 2026-12-03-->";
    s.disk = "- Казу4:: Ответ :: R\r\n" + marker + "\r\n";
    s.candidates = [];
    const original = s.disk;
    const target = {path: "a.md", id, line: 2};
    for (const primary of [true, false]) {
        await assert.rejects(data.readRepairDraft(plugin, {kind: "marker", primary, id, sources: [target], profile: "One"}), /changed/);
    }
    const run = new data.MarkerRepairRun();
    await run.apply(plugin, [target], "One", () => {});
    assert.equal(run.removed, 0);
    assert.equal(run.needsReview(target), true);
    assert.equal(s.disk, original);
    assert.equal(s.writes + s.remoteWrites, 0);
});

test('spacing suggestions follow the exact owner regexp and show the draft before a confirmed write', async () => {
    const mods = await load(['card-export-diagnostics', 'card-format-presets', 'delimited-rule'], {
        customRegexpKey: pattern => pattern.source,
        matchCustomRegexps: async (text, patterns) => new Map(patterns.map(p =>
            [p.source, [...text.matchAll(new RegExp(p.source, p.flags))]])),
    });
    const suggest = mods['card-export-diagnostics'].suggestSeparatorSpacing;
    const source = '- Каз1:: Сводчатые помещения :: R';
    const repaired = '- Каз1 :: Сводчатые помещения :: R';
    const custom = String.raw`^-[ \t]+([^:]+?)[ \t]+::[ \t]+([^:]+?)[ \t]+::[ \t]+(R)$`;
    assert.equal((await suggest(source, custom)).after, repaired);
    assert.equal(await suggest(repaired, custom), undefined);
    assert.equal(await suggest(source, mods['card-format-presets'].remNoteExpression), undefined);
    assert.equal(await suggest('- Блок с [[ссылкой::внутри]]:: Ответ :: R', custom), undefined);
    const asymmetric = String.raw`^- (а) +:: *(б)$`;
    assert.equal((await suggest('- а::б', asymmetric)).after, '- а ::б');
    assert.equal(await suggest('- а::б', String.raw`^- (а)(?: +:: *| *:: +)(б)$`), undefined);

    const wizardRule = mods['delimited-rule'].delimitedRule(3, '=>', false, {marker:'-', spaced:true});
    assert.equal((await suggest('- Wort=> дом => A1', wizardRule)).after, '- Wort => дом => A1');
    assert.equal(await suggest('- Wort => дом => A1', wizardRule), undefined);
    assert.equal(await suggest('- Wort=> дом => A1 => extra', wizardRule), undefined);

    const {plugin, s, ui} = await setup(true, undefined, suggest);
    plugin.settings.CUSTOM_REGEXPS = {EnDic26: custom};
    const marker = '<!--ID: ' + id + ' | 2026-12-03-->';
    const prefix = 'Заголовок\r\n', tail = '\r\n' + marker + '\r\nСледующий абзац';
    s.disk = prefix + source + tail;
    s.parse = text => text.includes(repaired) ? [{start:prefix.length, end: text.indexOf('\r\nСледующий'),
        identifier:id, note:{modelName:'EnDic26', fields:{'-FW':'Каз1'}}}] : [];
    const req = {kind:'format', id, profile:'One', primary:true, sources:[{path:'a.md', line:2, endLine:3}]};
    let done = ui.openSyncIssueRepair(plugin, req);
    await settle();
    let preview = actionNamed(modal.contentEl, 'Preview spacing fix');
    assert.ok(preview);
    assert.equal(actionNamed(modal.contentEl, 'Save card format').disabled, true);
    preview.onclick(); await settle();
    assert.ok(modal.contentEl.all().some(node => node.tag === 'mark' && node.text === '␣'));
    assert.equal(s.writes + s.remoteWrites, 0);
    modal.close(); await settle();
    assert.equal(await done, 'back');
    assert.equal(s.disk, prefix + source + tail);
    done = ui.openSyncIssueRepair(plugin, req);
    await settle();
    actionNamed(modal.contentEl, 'Preview spacing fix').onclick(); await settle();
    actionNamed(modal.contentEl, 'Save card format').onclick(); await settle();
    assert.equal(await done, 'fixed');
    assert.equal(s.disk, prefix + repaired + tail);
    assert.equal(s.writes, 1);
    assert.equal(s.remoteWrites, 0);
});
