// SPDX-License-Identifier: GPL-3.0-only
"use strict";
const assert = require("node:assert/strict");
const { test } = require("node:test");
const pageFile = require("./benchmark/page-file.cjs");
const { load } = require("./benchmark/migration-modules.cjs");

const real = [
    "page-migration", "migration-records", "page-migration-router", "page-migration-context", "migrate-rudonium-page",
    "migrate-yanki", "migrate-flashcards", "migrate-deck", "migrate-forge-bridge", "migrate-ast-exporter",
    "migration-markdown", "page-card", "card-format-presets", "portable-parser", "audit-repair-match",
    "markdown-pipeline", "duplicate-markers", "id-marker-literals", "anki-id-marker", "card-preview-metadata",
    "export-recovery", "bidirectional-markdown", "bidirectional-blocks", "bidirectional-fields", "linked-bullets",
    "export-rules", "deck-routes", "card-source-link-fields", "card-export-diagnostics", "interface-language",
    "constants", "anki", "file",
];
// Data models belong to this test collection, including layouts whose first field is a service key.
const layouts = {
    Basic: ["Front", "Back"], Archive: ["Front", "Back", "Source"],
    Forge: ["ForgeKey", "Context", "Front", "Back"], Bridge: ["CardKey", "Question", "Answer", "Context"],
    "Yanki - Basic": ["Front", "Back"], "Obsidian-basic": ["Front", "Back"],
    "ob-deck-basic": ["ob-deck-id", "ob-deck-front", "ob-deck-back"],
};
function pairFor(model) {
    if (model === "ob-deck-basic") return ["ob-deck-front", "ob-deck-back"];
    return model === "Bridge" ? ["Question", "Answer"] : ["Front", "Back"];
}
function remote(id, model, deck, front, back, tags = ["retained"]) {
    const [frontName, backName] = pairFor(model);
    const fields = Object.fromEntries(layouts[model].map((name, order) => [name, {
        order, value: name === frontName ? front : name === backName ? back : "unchanged service data",
    }]));
    return { deck, note: { noteId: id, modelName: model, fields, tags, cards: [id + 1000] } };
}
const base = { template: { deckName: "Knowledge", tags: [] }, folder_tags: {}, folder_decks: {}, add_file_link: false,
    add_context: false, NOTE_REGEXP: /(?!)/g, INLINE_REGEXP: /(?!)/g, EMPTY_REGEXP: /(?!)/g };

// Obsidian supplies YAML parsing; this fixture uses only its documented scalar and string-array properties.
function parseYaml(raw) {
    const props = {};
    for (const line of raw.trim().split(/\r?\n/u).filter(Boolean)) {
        const match = /^([\w-]+):\s*(.*?)\s*$/u.exec(line);
        assert.ok(match, "Unexpected fixture YAML " + line);
        props[match[1]] = match[2].startsWith("[") || match[2].startsWith('"') ? JSON.parse(match[2]) : match[2];
    }
    return props;
}

async function setup(files, collection, blocks = false) {
    const calls = [], backups = [], handlers = new Map();
    const platforms = new Set([".obsidian-anki-bridge/data.json", ".obsidian/plugins/anki-forge/data.json", ".obsidian/plugins/yanki/manifest.json"]);
    let revision = 0;
    const byPath = new Map(files.map(f => [f.path, f]));
    const vault = {
        configDir: ".obsidian", getName: () => "Vault", getMarkdownFiles: () => files, read: async f => f.text,
        getAbstractFileByPath: p => byPath.get(p), adapter: { exists: async p => platforms.has(p),
            read: async p => { assert.equal(p, ".obsidian/plugins/yanki/manifest.json"); return JSON.stringify({ id: "yanki" }); } },
        on(kind, handler) { const ref = { kind, handler }; handlers.set(ref, ref); return ref; },
        offref(ref) { handlers.delete(ref); },
        async process(f, modify) {
            assert.ok(backups.length, "Every file write must follow the backup");
            f.text = modify(f.text); revision++;
            for (const { kind, handler } of handlers.values()) if (kind === "modify") handler(f);
        },
    };
    const plugin = { fields_dict: layouts, settings: { CUSTOM_REGEXPS: { Basic: "other format" }, Defaults: { Deck: "Knowledge" }, Syntax: {} },
        saveAllData: async () => {}, app: { vault, metadataCache: { getCache: () => ({}) },
            workspace: { getLeavesOfType: () => [] }, plugins: { enabledPlugins: new Set() } } };
    if (blocks) plugin.settings.CUSTOM_REGEXPS = {}
    const api = {
        FormatConverter: class {
            format(s) { return s; }
            format_note_with_frozen_fields() {}
        },
        parseYaml, MarkdownView: class {}, hasPendingAnkiWrite: () => false, hasPendingBidirectionalWrite: () => false,
        settingsWithoutAuditMode: s => s, scanProfileFreeSettings: s => s, isSyncAuditReportPath: () => false,
        settingToData: (_app, s, fields) => ({ ...base, ...(blocks ? { NOTE_REGEXP:/^START[ \t]*\r?\n([\s\S]*?)^END[ \t]*(?=\r?$)/gmu, TAG_REGEXP:/(?!)()/u, DECK_REGEXP:/(?!)()/u, FROZEN_REGEXP:/(?!)/gu } : {}), fields_dict: fields, page_model: s.PAGE_MODEL, custom_regexps: s.CUSTOM_REGEXPS, page_id_location: s.PAGE_ID_LOCATION }),
        withFastScanReadLock: async (_p, fn) => fn(() => revision),
        requireExpectedAnkiProfile: async (_p, expected) => { if (expected) assert.equal(expected, "User"); return "User"; },
        createFullMigrationBackup: async () => { backups.push(files.map(f => f.text)); return "/verified/Obsidian.zip"; },
        async auditRead(action, params) {
            calls.push(action);
            if (action === "modelFieldNames") return layouts[params.modelName];
            if (action === "modelTemplates") {
                const pair = pairFor(params.modelName);
                return { Card: { Front: "{{" + pair[0] + "}}", Back: "{{FrontSide}}<hr>{{" + pair[1] + "}}" } };
            }
            if (action === "findNotes") return collection.map(({ note }) => note.noteId);
            if (action === "notesInfo") return params.notes.map(id => structuredClone(collection.find(r => r.note.noteId === id)?.note || null));
            if (action === "getDecks") {
                const groups = {};
                for (const card of params.cards) {
                    const { deck } = collection.find(r => r.note.cards.includes(card));
                    (groups[deck] ??= []).push(card);
                }
                return groups;
            }
            assert.fail("Unexpected or mutating AnkiConnect call " + action);
        },
    };
    // Execute the actual injected AllFile page methods. Replace only upstream RegexNote's HTML renderer.
    const modules = await load(blocks ? [...real, "note"] : real, api, {
        ...(blocks ? {} : {file: pageFile().replace("from './page-card.mjs'", "from './page-card'")}), anki: "export {}" });
    const engine = modules["page-migration"];
    return { plugin, backups, calls, engine, records: modules["migration-records"],
        preview: (folder, model = "Basic") => engine.previewPageMigration(plugin, { folder, model, checkMissingIds: true }),
        apply: (plan, paths, links) => engine.applyPageMigration(plugin, plan, new Set(paths), undefined, undefined, undefined, false, links),
        read: text => modules["page-card"].readPageCard(text, {}, undefined, plugin.settings.PAGE_MODEL),
        portable: f => modules["portable-parser"].parsePortableMarkdown(plugin.app, api.settingToData(null, plugin.settings, layouts), f, f.text,
            [modules["page-card"].readPageCard(f.text, {}, undefined, plugin.settings.PAGE_MODEL).id], { preview: true }),
    };
}
const file = (path, text) => ({ path, text });

for (const location of ["heading", "yaml", "after-answer"]) test("preview, confirm, apply, export and rerun for seven foreign source plugins with ID in " + location, async () => {
    const bridgeDeck = name => "Obsidian Flashcards::Vault::Bridge::" + name;
    const uuid = "91abe107-bcfe-47ad-b008-775faff1f444";
    const source = [
        file("General/Native.md", "# Native Q #anki-page\r\n<!--rudonium-page-route: [\"Archive\",\"Personal::Saved\"]-->\r\n\r\nNative A\r\n"),
        file("General/Exporter.md", "<!-- anki-note-id:2002 -->\nExporter Q :: Exporter A\n"),
        file("General/AST.md", "---\nAnkiSync: on\ntarget_anki_deck: Cities\n---\n#### AST Q\n:::\nAST A\n<!--anki-id: " + uuid + "-->\n"),
        file("Forge/Word.md", "---\nanki-deck: Vocabulary\n---\nForge Q::Forge A\n^af-k3f8x2m1qz\n"),
        file("Bridge/Basic.md", "Bridge Q ⇢%%oab:basic:v1%% Bridge A\n"),
        file("Bridge/Dump.md", "Dump Q ⇢{%%oab:dump:v1%%\nOne line\nTwo lines\n}⇠%%oab:end:v1%%\n"),
        file("Other/Yanki.md", "---\nnoteId: 2007\naliases: [\"kept\"]\n---\nYanki Q\n\n---\n\nYanki A\n"),
        file("Other/Flashcards.md", "Flash Q::Flash A ^1700000000208\n"),
        file("Other/Deck.md", "---\ndeckType: card\ndeckID: 2009\n---\nDeck Q\n---\nDeck A\n"),
        file("Other/OTA.md", "START\nBasic\nFront: OTA Q\nBack: OTA A\n<!--ID: 2010 | 2026-11-19-->\nEND\n"),
    ];
    const collection = [
        remote(2001, "Archive", "Personal::Saved", "Native Q", "Native A"), remote(2002, "Archive", "Exports", "Exporter Q", "Exporter A"),
        remote(2003, "Basic", "Cities", "AST Q", "AST A"), remote(2004, "Forge", "Vocabulary", "Forge Q", "Forge A"),
        remote(2005, "Bridge", bridgeDeck("Basic"), "Bridge Q", "Bridge A"), remote(2006, "Bridge", bridgeDeck("Dump"), "Dump Q", "One line\nTwo lines"),
        remote(2007, "Yanki - Basic", "Cities", "Yanki Q", "Yanki A"),
        remote(1700000000208, "Obsidian-basic", "Cities", "Flash Q", "Flash A"),
        remote(2009, "ob-deck-basic", "Cities", "Deck Q", "Deck A"),
        remote(2010, "Basic", "Cities", "OTA Q", "OTA A"),
    ];
    const saved = structuredClone(collection);
    const h = await setup(source, collection);
    h.plugin.settings.PAGE_ID_LOCATION = location;
    for (const [scope, model] of [["General", "Basic"], ["Forge", "Forge"], ["Bridge", "Bridge"], ["Other", "Basic"]]) {
        const originals = source.map(f => f.text);
        const scoped = source.filter(f => f.path.startsWith(scope + "/"));
        const touched = scoped.filter(f => f !== source[0] && f !== source[9]);
        const plan = await h.preview(scope, model);
        assert.equal(plan.rows.length, scoped.length);
        for (const f of scoped.filter(f => !touched.includes(f))) assert.equal(plan.rows.find(r => r.path === f.path).status,"already");
        const links = new Map();
        for (const f of touched) {
            const index = source.indexOf(f), row = plan.rows.find(r => r.path === f.path);
            assert.equal(row.status, index === 1 || index >= 6 ? "ready" : "link", f.path + " — " + row.reason);
            if (row.link) { assert.equal(row.link.id, collection[index].note.noteId); links.set(f.path, row.link.id); }
        }
        if (links.size) await assert.rejects(h.apply(plan, touched.map(f => f.path)), /Confirm each proposed/);
        assert.deepEqual(source.map(f => f.text), originals);
        const result = await h.apply(plan, touched.map(f => f.path), links);
        assert.equal(result.stopped, undefined, result.stopped);
        assert.deepEqual([...result.converted], touched.map(f => f.path));
        assert.deepEqual(h.backups.at(-1), originals);
        for (const f of touched) {
            const { deck, note } = collection[source.indexOf(f)];
            const page = h.read(f.text);
            assert.equal(page.id, note.noteId);
            assert.equal(page.idLocation,location);
            assert.deepEqual({ ...page.linkedRoute }, { model: note.modelName, deck });
            assert.equal(f.text, plan.rows.find(row => row.path === f.path).after);
            if (location === "yaml") {
                assert.match(f.text, new RegExp("^anki-page-ID: ['\"]?" + String(note.noteId) + "['\"]?(?: #.*)?$", "m"));
                assert.doesNotMatch(f.text, /<!--ID:|^ID:/mu);
            } else assert.equal(f.text.match(/ID: \d+/gu)?.length, 1);
            const parsed = await h.portable(f);
            const edit = parsed.notes_to_edit;
            assert.equal(edit.length, 1);
            assert.equal(edit[0].identifier, page.id);
            const values = edit[0].note.fields;
            const wanted = pairFor(note.modelName).sort();
            assert.deepEqual(Object.keys(values).sort(), wanted);
            for (const name of wanted) assert.equal(values[name], note.fields[name].value);
            assert.ok(edit[0].note.tags.includes("retained"));
            assert.equal(parsed.all_notes_to_add.length, 0);
        }
        const second = await h.preview(scope, model);
        assert.ok(second.rows.every(row => row.status === "already"));
    }
    assert.equal(source[0].text, "# Native Q #anki-page\r\n<!--rudonium-page-route: [\"Archive\",\"Personal::Saved\"]-->\r\n\r\nNative A\r\n");
    assert.ok(source[6].text.includes('aliases: ["kept"]'));
    assert.match(source[9].text, /^START\n[\s\S]*<!--ID: 2010 \| 2026-11-19-->\nEND\n$/u);
    assert.match(source[3].text, /#anki-page \^af-k3f8x2m1qz/u);
    assert.deepEqual(collection, saved);
});

test("foreign Markdown and exact remote duplicates block linking in the integrated migration path", async () => {
    const ast = (q, id) => "---\nAnkiSync: on\ntarget_anki_deck: Cities\n---\n#### " + q + "\n:::\nA\n<!--anki-id: " + id + "-->\n";
    const candidates = [
        file("In/Occupied.md", ast("Occupied", "e1f28055-a4a7-415f-8a7e-4eda432829b3")),
        file("In/Ambiguous.md", ast("Ambiguous", "dfb2f81d-c437-40e7-a8b5-0ea97d433223")),
        file("Other/Owner.md", "<!-- anki-note-id:3101 -->\nOccupied :: A\n"),
    ];
    const collection = [remote(3101, "Basic", "Cities", "Occupied", "A"),
        remote(3102, "Basic", "Cities", "Ambiguous", "A"), remote(3103, "Basic", "Cities", "Ambiguous", "A")];
    const originals = candidates.map(f => f.text);
    const h = await setup(candidates, collection), p = await h.preview("In");
    assert.deepEqual([...p.rows].map(r => r.status), ["review", "review"]);
    assert.match(p.rows[0].reason, /another Markdown/i);
    assert.match(p.rows[1].reason, /multiple|unique|more than one|several/i);
    await assert.rejects(h.apply(p, [candidates[0].path], new Map([[candidates[0].path, 3101]])), /stale/i);
    assert.deepEqual(candidates.map(f => f.text), originals);
    assert.equal(h.backups.length, 0);
});

test("an archived ID remains occupied when its Anki note reappears after Undo", async () => {
    const { wrapArchivedCard } = (await load(["archived-card"], {}))["archived-card"];
    for (const mode of ["mark", "strike", "hidden"]) {
        const archived = wrapArchivedCard("- Former question :: A\n<!--ID: 3101-->", 3101, "Deleted from Anki", false, "\n", mode);
        const documents = [
            file("In/Relink.md", "---\nAnkiSync: on\ntarget_anki_deck: Cities\n---\n#### Occupied\n:::\nA\n<!--anki-id: e1f28055-a4a7-415f-8a7e-4eda432829b3-->\n"),
            file("Archive/Old.md", archived),
        ];
        const h = await setup(documents, [remote(3101, "Basic", "Cities", "Occupied", "A")]);
        const preview = await h.preview("In");
        assert.equal(preview.rows.length, 1);
        assert.equal(preview.rows[0].status, "review");
        assert.match(preview.rows[0].reason, /another Markdown/i);
        assert.equal(documents[1].text, archived);
        assert.deepEqual(h.backups, []);
    }
});

test("copied page IDs are reserved across the chosen folder, including existing and malformed pages", async () => {
    const docs = [
        file("In/Native.md", "---\nanki-page-ID: '2751'\n---\n# Original #anki-page\nAnswer\n"),
        file("In/Foreign.md", "<!-- anki-note-id:2751 -->\nOriginal :: Answer\n"),
        file("In/Invalid.md", "---\nanki-page-ID: invalid\n---\n# Broken #anki-page\nAnswer\n"),
        file("In/Orphan.md", "---\nanki-page-ID: '2752'\n---\n# Lost marker\nAnswer\n"),
        file("Elsewhere/Legacy.md", "# Copy #anki-page\nID: 2751\nAnswer\n"),
    ];
    const h = await setup(docs, [remote(2751, "Basic", "Original", "Original", "Answer")]);
    const original = docs.map(f => f.text);
    const preview = await h.preview("In");
    assert.equal(preview.rows.length, 4);
    for (const row of preview.rows) {
        assert.equal(row.status, "review", row.path + " " + row.reason);
        assert.ok(row.reason);
    }
    assert.deepEqual(h.calls, []);
    assert.deepEqual(docs.map(f => f.text), original);
    assert.deepEqual(h.backups, []);
});

test("native blocks containing local-notes boundaries remain untouched", async () => {
    const answer = "Vienna\n<!--rudonium-answer-end-->\nAnother paragraph to keep";
    const before = ["START", "Basic", "Front: Which city?", "Back: " + answer, "<!--ID: 2012-->", "END"].join("\n");
    const source = file("In/Old.md", before);
    const collection = [remote(2012, "Basic", "Cities", "Which city?", answer)];
    const snapshot = structuredClone(collection), h = await setup([source], collection);
    for (const placement of ["heading", "yaml", "after-answer"]) {
        h.plugin.settings.PAGE_ID_LOCATION = placement;
        const plan = await h.preview("In");
        assert.equal(plan.rows.length, 1);
        assert.equal(plan.rows[0].status, "already");
        assert.equal(plan.rows[0].after, undefined);
        await assert.rejects(h.apply(plan, [source.path]), /stale/i);
    }
    assert.equal(source.text, before);
    assert.deepEqual(collection, snapshot);
    assert.deepEqual(h.backups, []);
});


test("select and migrate independent linked and new records in one file, then rescan the remaining source", async () => {
    const crlf = "\r\n";
    const raw = ["---","topic: travel","---","Introduction", "<!-- anki-note-id:3001 -->","A? :: First", "",
        "Keep these paragraphs and [[a link]].", "New? :: Second", "", "```markdown", "Example? :: Literal", "```", ""].join(crlf);
    const doc = file("Lesson.md", raw);
    const h = await setup([doc],[remote(3001,"Basic","Knowledge","A?","First")], true);
    const preview = () => h.engine.previewPageMigration(h.plugin, {model:"Basic",source:"anki-exporter",checkMissingIds:true});
    let plan = await preview();
    assert.deepEqual([...plan.rows].map(r => [r.range.line, r.status, r.reason]), [[5,"ready",undefined],[9,"ready",undefined]]);
    const previewed = plan.rows[0], next = raw.replace("<!-- anki-note-id:3001 -->"+crlf+"A? :: First", previewed.after);
    let result = await h.engine.applyPageMigration(h.plugin, plan, new Set([previewed.key]));
    assert.equal(result.stopped, undefined); assert.equal(doc.text, next);
    assert.match(doc.text, /<!--ID: 3001-->/);
    plan = await preview();
    assert.equal(plan.rows.length, 1);
    assert.equal(plan.rows[0].id, undefined);
    await assert.rejects(h.engine.applyPageMigration(h.plugin,plan,new Set([plan.rows[0].key])), /Confirm the unlinked/);
    const expected = next.replace("New? :: Second",plan.rows[0].after);
    result = await h.engine.applyPageMigration(h.plugin,plan,new Set([plan.rows[0].key]),undefined,undefined,undefined,true);
    assert.equal(result.stopped, undefined); assert.equal(doc.text,expected);
    assert.deepEqual([...result.converted], ["Lesson.md"]);
    assert.deepEqual([...((await preview()).rows)].map(r => r.status), ["already"]);
});

test("multi-card apply backs up once, preserves siblings, and rejects a changed source without partial writes", async () => {
    const doc = file("Set.md", "Q1 :: A1\nQ2 :: A2\n");
    const h = await setup([doc], [], true);
    const preview = () => h.engine.previewPageMigration(h.plugin,{model:"Basic",source:"anki-exporter",checkMissingIds:true});
    let plan = await preview(); const keys = new Set(plan.rows.map(r => r.key));
    assert.equal(keys.size,2);
    doc.text += "Tail";
    await assert.rejects(h.engine.applyPageMigration(h.plugin,plan,keys,undefined,undefined,undefined,true), /stale/);
    assert.equal(h.backups.length,0);
    plan = await preview();
    const result = await h.engine.applyPageMigration(h.plugin,plan,new Set(plan.rows.map(r => r.key)),undefined,undefined,undefined,true);
    assert.equal(result.stopped,undefined);
    assert.deepEqual([...result.converted],["Set.md"]);
    assert.equal(h.backups.length,1);
    assert.equal(doc.text,"START\nBasic\nFront: Q1\nBack: A1\nEND\nSTART\nBasic\nFront: Q2\nBack: A2\nEND\nTail");
});

test("mixed-document adapters find complete sections, callouts, fences, IDs and SourceRange offsets", async () => {
    const { records } = await setup([], []);
    const span = (text, source) => [...records.inspectMigrationRecords("Cards/Lesson.md",text,{source,t:s=>s})]
        .map(({candidate,range}) => [candidate.front,candidate.back,range && text.slice(range.start,range.end),candidate.id,candidate.status]);
    const basic = "Q ⇢%%oab:basic:v1%%A", dump = "D ⇢{%%oab:dump:v1%%\nLine 1\n\nLine 2\n}⇠%%oab:end:v1%%";
    assert.deepEqual(span("Notes\n"+basic+"\nOther\n"+dump+"\nNotes","anki-bridge"),
        [["Q","A",basic,undefined,"candidate"],["D","Line 1\n\nLine 2",dump,undefined,"candidate"]]);
    const heading = "## Q #card\nA\n\n### Inner\nB", box = "> [!CARD] Other\n> Another", fence = "```flashcard\nfront: F\nback: G\n```";
    assert.deepEqual(span(heading+"\n\n## Plain\nIntro\n"+box+"\nEnd\n"+fence,"flashcards"),
        [["Q","A\n\n### Inner\nB",heading,undefined,"candidate"],["Other","Another",box,undefined,"candidate"],["F","G",fence,undefined,"candidate"]]);
    const ast = "---\nAnkiSync: on\n---\n#### Q1\n:::\nA1\n#### Q2\n:::\nA2\n## Notes\nKeep";
    assert.deepEqual(span(ast,"anki-ast-sync").map(v=>v.slice(0,2)), [["Q1","A1"],["Q2","A2"]]);
    const head = "---\ndeckType: head\ndeckLevel: 2\n---\n## Q1\nA1\n<!--ID: 22-->\n## Q2\nA2";
    assert.deepEqual(span(head,"deck-to-anki").map(v=>[v[0],v[1],v[3]]), [["Q1","A1",22],["Q2","A2",undefined]]);
    const list = "---\ndeckType: list\n---\n- Q1 ^23\n  A1\n- Q2\n  A2";
    assert.deepEqual(span(list,"deck-to-anki").map(v=>[v[0],v[1],v[3]]), [["Q1","A1",23],["Q2","A2",undefined]]);
    const sr = "Q1::A1 <!--SR:!2025-01-20,1,220-->\nQ2::A2";
    assert.deepEqual(span(sr,"spaced-repetition").map(v=>v.slice(0,2)), [["Q1","A1"],["Q2","A2"]]);
    const forge = "Q1::A1\n^af-key1\nQ2 #card\nA2\n\nMore\n^af-key2";
    assert.deepEqual(span(forge,"anki-forge").map(v=>v.slice(0,2)), [["Q1","A1"],["Q2","A2\n\nMore"]]);
    const code = "~~~\nQ::code\n~~~\n%%\nQ::hidden\n%%\n<!--\nQ::hidden\n-->\n    Q::indented\nQ::real";
    assert.deepEqual(span(code,"flashcards").map(v=>v.slice(0,2)), [["Q","real"]]);
});

test("a copied source ID within the same Markdown file cannot be applied", async () => {
    const f = file("Duplicate.md", "<!-- anki-note-id:33 -->\nQ1 :: A1\n<!-- anki-note-id:33 -->\nQ2 :: A2");
    const h = await setup([f],[],true);
    const plan = await h.engine.previewPageMigration(h.plugin,{model:"Basic",source:"anki-exporter"});
    assert.deepEqual([...plan.rows].map(r=>r.status),["review","review"]);
    await assert.rejects(h.engine.applyPageMigration(h.plugin, plan, new Set(plan.rows.map(r=>r.key))), /stale/);
    assert.equal(h.backups.length,0);
});

test("migrating a Deck To Anki list item keeps its Obsidian block link and numeric Anki note ID", async () => {
    const id = 1700000000023;
    const doc = file("Places.md", [
        "---", "deckType: list", "---",
        "- Capital of Austria? ^" + id, "  Vienna",
        "- Capital of Hungary?", "  Budapest",
        "See [[#^" + id + "]].",
    ].join("\n"));
    const h = await setup([doc], [remote(id, "ob-deck-basic", "Knowledge", "Capital of Austria?", "Vienna", [])], true);
    const plan = await h.engine.previewPageMigration(h.plugin, {model: "Basic", source: "deck-to-anki"});
    const row = plan.rows.find(r => r.id === id);
    assert.equal(row?.status, "ready", row?.reason);
    const result = await h.apply(plan, [row.key]);
    assert.equal(result.stopped, undefined);
    assert.ok(doc.text.includes("<!--ID: " + id + "-->\nEND\n^" + id + "\n- Capital of Hungary?\n  Budapest"));
    assert.ok(doc.text.endsWith("See [[#^" + id + "]]."));
});

test("an unknown Deck To Anki archive status leaves every list item for review", async () => {
    const doc = file("Uncertain.md", "---\ndeckType: list\ndeckStatus: archived\n---\n- Q1\n  A1\n- Q2\n  A2");
    const h = await setup([doc], [], true);
    const plan = await h.engine.previewPageMigration(h.plugin, {model: "Basic", source: "deck-to-anki", checkMissingIds: true});
    assert.deepEqual([...plan.rows].map(row => row.status), ["review"]);
    assert.deepEqual(h.calls, []);
});

for (const change of ["cancel", "enable source", "change settings"]) test("migration rechecks " + change + " at the Markdown write boundary", async () => {
    const original = "First :: One\nSecond :: Two\n";
    const doc = file("Cards.md", original);
    const h = await setup([doc], [], true);
    const plan = await h.engine.previewPageMigration(h.plugin, {model:"Basic", source:"anki-exporter", checkMissingIds:true});
    assert.deepEqual([...plan.rows].map(row => row.status), ["ready", "ready"]);
    const controller = new AbortController();
    const vault = h.plugin.app.vault, processFile = vault.process.bind(vault);
    vault.process = (f, transform) => processFile(f, current => {
        if (change === "cancel") controller.abort();
        else if (change === "enable source") h.plugin.app.plugins.enabledPlugins.add("anki-exporter");
        else h.plugin.settings.Defaults.Deck = "Other";
        return transform(current);
    });
    const result = await h.engine.applyPageMigration(h.plugin, plan, new Set(plan.rows.map(row => row.key)),
        undefined, controller.signal, undefined, true);
    assert.equal(doc.text, original);
    assert.deepEqual([...result.converted], []);
    assert.ok(result.stopped);
    assert.equal(h.backups.length, 1);
});

test("migration retains the user's change made while saving the page model and refuses the stale preview", async () => {
    const original = "<!-- anki-note-id:3050 -->\nA? :: One\n";
    const doc = file("Card.md", original), h = await setup([doc], [remote(3050,"Basic","Knowledge","A?","One")]);
    h.plugin.saveAllData = async () => { h.plugin.settings.Defaults.Deck = "New selection"; };
    const plan = await h.preview();
    assert.equal(plan.rows[0].status, "ready", plan.rows[0].reason);
    const result = await h.apply(plan, [doc.path]);
    assert.equal(doc.text, original);
    assert.match(result.stopped, /stale/i);
    assert.deepEqual([...result.converted], []);
    assert.equal(h.plugin.settings.PAGE_MODEL, undefined);
    assert.equal(h.plugin.settings.Defaults.Deck, "New selection");
});

test("migration rechecks the saved file once per phase when many records from that file are chosen", async () => {
    const count = 12, doc = file("Set.md", Array.from({length:count}, (_, i) => "Q" + i + " :: A" + i).join("\n"));
    const h = await setup([doc], [], true);
    const plan = await h.engine.previewPageMigration(h.plugin, {model:"Basic", source:"anki-exporter", checkMissingIds:true});
    assert.equal(plan.rows.length, count);
    let reads = 0;
    const vault = h.plugin.app.vault, read = vault.read.bind(vault);
    vault.read = f => { reads++; return read(f); };
    const result = await h.engine.applyPageMigration(h.plugin, plan, new Set(plan.rows.map(row => row.key)),
        undefined, undefined, undefined, true);
    assert.equal(result.stopped, undefined);
    assert.deepEqual([...result.converted], [doc.path]);
    assert.equal(reads, 2, "verify the selected file before and after backup");
});

test("Obsidanki linked Basic page keeps its nested deck, ID, tags, both fields and unrelated properties", async () => {
    const doc = file("Atlas/Austria.md", '\uFEFF---\r\ndeck: Europe/States\r\nanki-id: 4021\r\nanki-front: Capital?\r\ntags: places/europe capital\r\naliases: ["Wien"]\r\n---\r\n# Old title\r\n\r\nVienna\r\n');
    const before = doc.text;
    const h = await setup([doc], [remote(4021, "Basic", "Europe::States", "Capital?", "Vienna", ["original"])]);
    const preview = () => h.engine.previewPageMigration(h.plugin, {model:"Basic", source:"auto"});
    const plan = await preview();
    assert.equal(plan.rows.length, 1);
    const row = plan.rows[0];
    assert.equal(row.status, "ready", row.reason);
    assert.equal(row.source, "obsidanki"); assert.equal(row.range, undefined);
    const result = await h.apply(plan, [doc.path]);
    assert.equal(result.stopped, undefined);
    assert.ok(doc.text.startsWith('\uFEFF---\r\n'));
    assert.ok(doc.text.includes('aliases: ["Wien"]\r\n'));
    assert.ok(!doc.text.includes('anki-id:') && !doc.text.includes('deck: Europe'));
    const card = (await h.portable(doc)).previewCandidates[0];
    assert.equal(card.identifier, 4021); assert.equal(card.note.deckName, "Europe::States");
    assert.deepEqual([card.note.fields.Front, card.note.fields.Back], ["Capital?", "Vienna"]);
    assert.ok(["places::europe","capital","original"].every(tag => card.note.tags.includes(tag)));
    assert.equal((await preview()).rows[0].status, "already");
    assert.ok(h.backups.length === 1 && doc.text !== before);
});

test("Obsidanki distinguishes an explicitly selected new page from generic YAML, pending deletes and inline Cloze", async () => {
    const plain = file("Study/Filename.md", '---\ndeck: Knowledge\n---\n# Heading\n\nBody');
    const h = await setup([plain], []);
    const get = (text, source) => [...h.records.inspectMigrationRecords(plain.path, text, {source,t:s=>s})];
    assert.equal(get(plain.text,"auto").length, 0);
    const [page] = get(plain.text,"obsidanki");
    assert.equal(page.candidate.front,"Filename"); assert.equal(page.range,undefined);
    assert.equal(get(plain.text.replace("deck:", "anki-id: 1942-del\ndeck:"),"auto")[0].candidate.status,"review");
    assert.equal(get(plain.text+"\n|> [Cloze] A {{c1::B}} <|","obsidanki")[0].candidate.status,"review");
    assert.equal(get('|> [Custom] Context: One <|',"obsidanki")[0].candidate.status,"review");
    const plan = await h.engine.previewPageMigration(h.plugin,{model:"Basic",source:"obsidanki",checkMissingIds:true});
    assert.equal(plan.rows[0].status,"ready",plan.rows[0].reason);
    const result = await h.engine.applyPageMigration(h.plugin,plan,new Set([plain.path]),undefined,undefined,undefined,true);
    assert.equal(result.stopped,undefined); assert.equal(h.read(plain.text).front,"Filename");
    assert.equal(h.read(plain.text).back,"Body");
});

test("Spaced Repetition keeps reversible and cloze forms for review and replaces only the selected multiline paragraph", async () => {
    const local = "<!--SR:!2025-01-20,1,220-->";
    const section = "First line\r\nSecond line\r\n?\r\nAnswer one\r\nAnswer two "+local;
    const text = ["Intro",section,"Left:::Right","Reverse\r\n??\r\nBack","A {{c1::cloze}}", "Single::Answer","Tail"].join("\r\n\r\n");
    const doc = file("Mixed.md",text), h = await setup([doc],[],true);
    const preview = () => h.engine.previewPageMigration(h.plugin,{model:"Basic",source:"spaced-repetition",checkMissingIds:true});
    const rows = [...(await preview()).rows];
    assert.deepEqual(rows.map(row=>row.status),["ready","review","review","review","ready"]);
    const selected = rows[0], plan = await preview();
    const result = await h.engine.applyPageMigration(h.plugin,plan,new Set([selected.key]),undefined,undefined,undefined,true);
    assert.equal(result.stopped,undefined);
    assert.equal(doc.text,text.replace(section,["START","Basic","Front: First line","Second line","Back: Answer one","Answer two","END",local].join("\r\n")));
    assert.equal(h.backups.length,1);
});

test("Obsidanki applies only selected inline Basic records and leaves cloze, prose, code and another card verbatim", async () => {
    const source = "|> [Basic] Front: Capital? Back: Vienna <|";
    const text = ["Preface",source,"|> [Basic] River? Back: Danube <|","|> [Cloze] The {{c1::Danube}} <|",
        '~~~','|> [Basic] Example Back: Keep <|','~~~','End'].join("\n");
    const doc = file("Inline.md",text), h = await setup([doc],[],true);
    const plan = await h.engine.previewPageMigration(h.plugin,{model:"Basic",source:"obsidanki",checkMissingIds:true});
    const rows = [...plan.rows]; assert.deepEqual(rows.map(row=>row.status),["ready","ready","review"]);
    const result = await h.engine.applyPageMigration(h.plugin,plan,new Set([rows[0].key]),undefined,undefined,undefined,true);
    assert.equal(result.stopped,undefined);
    assert.equal(doc.text,text.replace(source,"START\nBasic\nFront: Capital?\nBack: Vienna\nEND"));
});

test("AST section inheritance keeps a custom note type out of Basic and isolates a sibling's hierarchical tags", async () => {
    const source = ["---","AnkiSync: on","---","## Languages #anki/noteType/Vocab","#### Word",":::","Translation",
        "#### Exception #anki/cardType/basic",":::","Simple","## Biology #exam","### Genetics","#### Trait",":::","Color"];
    const doc = file("Sections.md",source.join("\n")), h = await setup([doc],[],true);
    const plan = await h.engine.previewPageMigration(h.plugin,{model:"Basic",source:"anki-ast-sync",checkMissingIds:true});
    const rows = [...plan.rows]; assert.deepEqual(rows.map(row=>row.status),["review","ready","ready"]);
    assert.match(rows[0].reason,/inherited/);
    const result = await h.engine.applyPageMigration(h.plugin,plan,new Set([rows[2].key]),undefined,undefined,undefined,true);
    assert.equal(result.stopped,undefined);
    assert.ok(doc.text.includes("Tags: exam Biology::Genetics"));
    assert.ok(doc.text.includes("#### Word\n:::\nTranslation"));
    assert.ok(!doc.text.includes("Tags: anki"));
});
