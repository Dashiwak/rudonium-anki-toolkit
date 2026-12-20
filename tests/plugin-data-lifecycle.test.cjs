// SPDX-License-Identifier: GPL-3.0-only
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { stripTypeScriptTypes } = require("node:module");
const { test } = require("node:test");

async function loadPlugin(host = {}) {
    const notices = [], errors = [];
    const context = vm.createContext({ console: { log() {}, error(...args) { errors.push(args); } } });
    const source = stripTypeScriptTypes(fs.readFileSync(path.join(__dirname, "../main.ts"), "utf8"), { mode: "transform" });
    const entry = new vm.SourceTextModule(source, { context });
    const {load} = require("./benchmark/migration-modules.cjs");
    const { "sync-profiles": profiles, "status-notice": result, "anki-profile": ankiProfiles } = await load(["sync-profiles", "status-notice", "anki", "anki-profile"], {}, { anki: "export function invoke() { throw Error('unexpected Anki call') }" });
    const supplied = {
        defaultResultSeconds: result.defaultResultSeconds,
        hasUnownedAnkiSetup: ankiProfiles.hasUnownedAnkiSetup,
        ...host,
        importUpstreamSettings: profiles.importUpstreamSettings,
        Plugin: host.Plugin ?? class {},
        Notice: class { constructor(message) { notices.push(message); } },
        uiFor: () => (_en, ru) => ru,
    };
    await entry.link(id => {
        if (id === "multimatch")
            return new vm.SyntheticModule(["default"], function () { this.setExport("default", () => { throw Error("unexpected scan"); }); }, {context});
        const names = [...source.matchAll(/import\s*\{([^}]+)\}\s*from\s*'([^']+)'/g)]
            .filter(match => match[2] === id).flatMap(match => match[1].split(",").map(name => name.trim()));
        return new vm.SyntheticModule(names, function () {
            for (const name of names) this.setExport(name, supplied[name]);
        }, { context });
    });
    await entry.evaluate();
    const plugin = new entry.namespace.default();
    return { plugin, errors, notices };
}

test("construction preserves settings supplied by the Obsidian Plugin base class", async () => {
    const initialSettings = { INTERFACE_LANGUAGE: "ru" };
    class DesktopPlugin {
        settings = initialSettings;
    }
    const { plugin } = await loadPlugin({ Plugin: DesktopPlugin });
    assert.equal(plugin.settings, initialSettings);
});

test("startup waits for migration and a disabled plugin cannot register late commands", async () => {
    let finishMigration;
    const pending = new Promise(resolve => { finishMigration = resolve; });
    const { plugin, notices, errors } = await loadPlugin({ pauseForMigration: () => pending });
    let initialized = 0;
    plugin.initializeRudonium = async () => { initialized++; };
    assert.equal(plugin.onload(), undefined);
    assert.equal(initialized, 0);
    plugin.onunload();
    finishMigration(false);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(initialized, 0);
    assert.deepEqual(notices, []);
    assert.deepEqual(errors, []);
});

test("startup displays a migration error once and supports migration-free initialization", async () => {
    const error = new Error("settings could not be migrated");
    const failed = await loadPlugin({ pauseForMigration: async () => { throw error; } });
    failed.plugin.onload();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(failed.errors.length, 1);
    assert.equal(failed.errors[0][1], error);
    assert.deepEqual(failed.notices, ["Не удалось запустить Rudonium. Подробности в консоли."]);

    const ready = await loadPlugin({ pauseForMigration: async () => false });
    let initialized = 0;
    ready.plugin.initializeRudonium = async () => { initialized++; };
    ready.plugin.onload();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(initialized, 1);
    assert.deepEqual(ready.errors, []);
});

async function ribbonFixture() {
    const hooks = ["installStudyCreator", "installCommandMenus", "registerFastScan", "registerRuleChangeRecovery", "registerSetupCommand", "registerCardPreview", "registerSupportCommand",
        "registerPageMigrationCommand", "registerLostIdRecoveryCommand", "registerFrozenFieldsCommand", "registerZipImport",
        "registerEditorCardWarnings", "registerEditorIdFolding", "registerArchivedCardDisplay", "registerIdMarkerConversion",
        "registerPageIdBulk", "registerPageFieldEditor", "registerOpenCardInAnki", "registerCardSourceLinks"];
    const icons = [], ribbons = [];
    const {plugin} = await loadPlugin({
        ...Object.fromEntries(hooks.map(name => [name, () => {}])),
        SettingsTab: class {}, addIcon: (name, svg) => icons.push([name, svg]), ANKI_ICON: "<svg></svg>",
    });
    let activate;
    plugin.addRibbonIcon = (name, label, callback) => {
        activate = callback;
        ribbons.push([name, label]);
        return { classList: { add(css) { assert.equal(css, 'rudonium-ribbon-action'); } } };
    };
    plugin.addCommand = () => {};
    plugin.addSettingTab = () => {};
    return {plugin, icons, ribbons, activate: event => activate(event)};
}

test("a settings read failure and concurrent migration retries register the sync ribbon once", async () => {
    const {plugin, icons, ribbons} = await ribbonFixture();
    plugin.loadSettings = async () => { throw Error("temporary read failure"); };
    await assert.rejects(plugin.startRudonium(), {name: "RudoniumSettingsReadError"});
    assert.deepEqual(ribbons, []);
    let reads = 0;
    plugin.loadSettings = async () => { reads++; return plugin.getDefaultSettings(); };
    await Promise.all([plugin.startRudonium(), plugin.startRudonium()]);
    await plugin.startRudonium();
    assert.equal(reads, 1);
    assert.deepEqual(icons.map(([name]) => name), ["rudonium-anki-sync", "rudonium-ribbon-sync"]);
    assert.deepEqual(ribbons, [["rudonium-ribbon-sync", "Rudonium — Синхронизировать хранилище с Anki"]]);
});

test("the ribbon R and star share the theme color, independently of the editor and full logo", async () => {
    const {plugin, icons, ribbons} = await ribbonFixture();
    plugin.loadSettings = () => plugin.getDefaultSettings();
    await plugin.startRudonium();
    const registered = new Map(icons);
    assert.equal(registered.get("rudonium-anki-sync"), "<svg></svg>");
    const glyph = registered.get(ribbons[0][0]);
    const paths = glyph.match(/<path\b[^>]*>/g);
    assert.equal(paths.length, 2);
    assert.match(paths[0], /stroke="currentColor"/);
    assert.match(paths[1], /fill="currentColor"/);
    assert.doesNotMatch(glyph, /#[0-9a-f]{3}|var\(|<image/i);
    const css = fs.readFileSync(path.join(__dirname, "../styles.css"), "utf8");
    assert.doesNotMatch(css, /\.rudonium-ribbon-action\s*(?:>\s*svg|::before)/);
    assert.match(css, /\.rudonium-brand-mark\b[^{]*\{\s*--rudonium-logo:/);
});

test("the sync ribbon only runs for a primary click, including keyboard activation", async () => {
    const {plugin, activate} = await ribbonFixture();
    plugin.loadSettings = () => plugin.getDefaultSettings();
    let scans = 0;
    plugin.scanVault = async () => { scans++; };
    await plugin.startRudonium();
    for (const [type, button] of [["contextmenu", 2], ["auxclick", 2], ["click", 2],
        ["contextmenu", 0], ["auxclick", 1], ["click", 1]]) {
        await activate({type, button});
        assert.equal(scans, 0, type + " button " + button);
    }
    await activate({type:"click", button:0, detail:1});
    assert.equal(scans, 1);
    await activate({type:"click", button:0, detail:0});
    assert.equal(scans, 2);
});

test("default settings wait for storage, and shutdown reports a failed queued write", async () => {
    const { plugin, errors, notices } = await loadPlugin();
    let accept, completed = false;
    const write = new Promise(resolve => { accept = resolve; });
    plugin.saveData = async data => {
        assert.deepEqual(Object.keys(data).sort(), ["Added Media", "File Hashes", "fields_dict", "settings"]);
        assert.equal(data.settings.SYNC_RESULT_AUTO_CLOSE, true);
        assert.equal(data.settings.SYNC_RESULT_SECONDS, 5);
        assert.equal(data.settings.BIDIRECTIONAL_SYNC, false);
        assert.equal(data.settings.BIDIRECTIONAL_PREVIEW, false);
        assert.equal(data.settings.BIDIRECTIONAL_CONFLICT_POLICY, "latest");
        assert.equal(data.settings.SKIP_SYNC_ERRORS, false);
        await write;
    };
    const result = plugin.saveDefault().then(() => { completed = true; });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(completed, false);
    accept();
    await result;
    assert.equal(completed, true);

    plugin.rudoniumInitialized = true;
    const failure = new Error("storage unavailable");
    plugin.saveAllData = async () => { throw failure; };
    await plugin.onunload();
    assert.equal(plugin.rudoniumStopped, true);
    assert.equal(errors.length, 1);
    assert.equal(errors[0][1], failure);
    assert.deepEqual(notices, ["Не удалось сохранить настройки Rudonium."]);
});

test("first startup saves the default preferences and reopening preserves explicit choices", async () => {
    const {plugin} = await loadPlugin();
    let saved;
    plugin.loadData = async () => saved;
    plugin.saveData = async data => { saved = data; };
    const fresh = await plugin.loadSettings();
    assert.equal(fresh.QUICK_START_STATUS, "pending");
    assert.equal(fresh.COMMAND_PALETTE_MODE, "basic");
    assert.equal(fresh.BIDIRECTIONAL_SYNC, false);
    assert.equal(fresh.BIDIRECTIONAL_CONFLICT_POLICY, "latest");
    assert.equal(fresh.SKIP_SYNC_ERRORS, false);
    assert.equal(saved.settings.SKIP_SYNC_ERRORS, false);
    assert.equal(fresh.SYNC_RESULT_SECONDS, 5);
    saved.settings = {...saved.settings, COMMAND_PALETTE_MODE: "custom", COMMAND_PALETTE_CUSTOM: ["anki-scan-vault"], SKIP_SYNC_ERRORS: true, BIDIRECTIONAL_CONFLICT_POLICY: "skip",
        SYNC_RESULT_AUTO_CLOSE: false, SYNC_RESULT_SECONDS: 10};
    const reopened = await plugin.loadSettings();
    assert.equal(reopened.COMMAND_PALETTE_MODE, "custom");
    assert.deepEqual([...reopened.COMMAND_PALETTE_CUSTOM], ["anki-scan-vault"]);
    assert.equal(reopened.SYNC_RESULT_SECONDS, 10);
    assert.equal(reopened.SYNC_RESULT_AUTO_CLOSE, false);
    assert.equal(reopened.SKIP_SYNC_ERRORS, true);
    assert.equal(reopened.BIDIRECTIONAL_CONFLICT_POLICY, "skip");
});

test("startup reads one consistent legacy snapshot and preserves newer settings and cache keys", async () => {
    const { plugin } = await loadPlugin();
    const snapshot = {
        settings: { CUSTOM_REGEXPS: {Basic: "@page"}, Defaults: {Tag: null, Deck: "A::B", "Scan Directory": "old"},
            Syntax: {"Begin Note": "BEGIN"}, FOLDER_TAGS: {Cards: "Mine"}, INTERFACE_LANGUAGE: "ru",
            CUSTOM_NEW_KEY: {version: 8}, BIDIRECTIONAL_SYNC: true, IGNORED_FILE_GLOBS: ["*.tmp"] },
        fields_dict: {Basic: ["Front", "Back"]}, "Added Media": ["clip.mp3"], "File Hashes": {"Cards.md": "abc"},
        "third-party": {enabled: true},
    };
    let reads = 0;
    plugin.loadData = async () => { reads++; return snapshot; };
    plugin.saveData = async () => { throw new Error("unexpected write"); };
    const settings = await plugin.loadSettings();
    assert.equal(reads, 1);
    assert.equal(settings.COMMAND_PALETTE_MODE, "all");
    assert.equal(settings.Defaults.Deck, "A::B");
    assert.equal(settings.Defaults.Tag, "");
    assert.equal(settings.Defaults["Scan Directory"], undefined);
    assert.equal(settings.IGNORED_FILE_GLOBS, undefined);
    assert.deepEqual([...settings.LEGACY_IGNORED_FILE_GLOBS], ["*.tmp"]);
    assert.equal(settings.ACTIVE_SYNC_FOLDER_PROFILE, settings.SYNC_FOLDER_PROFILES[0].id);
    assert.deepEqual([...settings.SYNC_FOLDER_PROFILES[0].folders], ["old"]);
    assert.equal(settings.Syntax["Begin Note"], "BEGIN");
    assert.equal(settings.Syntax["End Note"], "END");
    assert.equal(settings.BIDIRECTIONAL_SYNC, true);
    assert.equal(settings.BIDIRECTIONAL_PREVIEW, false);
    assert.equal(settings.BIDIRECTIONAL_CONFLICT_POLICY, "latest");
    assert.deepEqual(settings.CUSTOM_NEW_KEY, {version: 8});
    assert.equal(plugin.fields_dict, snapshot.fields_dict);
    assert.equal(plugin.added_media, snapshot["Added Media"]);
    assert.equal(plugin.file_hashes, snapshot["File Hashes"]);
    assert.equal(plugin.rudoniumDataExtras["third-party"], snapshot["third-party"]);
    plugin.loadData = async () => ({...snapshot, settings: {...snapshot.settings, BIDIRECTIONAL_CONFLICT_POLICY: "skip"}});
    assert.equal((await plugin.loadSettings()).BIDIRECTIONAL_CONFLICT_POLICY, "skip");
    for (const bad of [
        {...snapshot, "Added Media": [7]}, {...snapshot, "File Hashes": {bad: null}},
        {...snapshot, fields_dict: {Basic: [null]}}, {...snapshot, settings: {...snapshot.settings, BIDIRECTIONAL_SYNC: "false"}},
        {...snapshot, settings: {...snapshot.settings, CUSTOM_REGEXPS: {Basic: {}}}},
    ]) {
        plugin.loadData = async () => bad;
        await assert.rejects(plugin.loadSettings(), {name: "InvalidRudoniumPluginData"});
    }
});

test("block and regexp notes preserve custom field order, optional captures and separate mutable templates", async () => {
    const { load } = require("./benchmark/migration-modules.cjs");
    const { note: { Note, RegexNote, InlineNote, NOTE_TYPE_ERROR } } = await load(["note"], {});
    const formatter = {format: value => value, format_note_with_url(note, url, key) { note.fields[key] += url; }};
    const fields = { hasOwnProperty: ["Frage", "Antwort", "Quelle"] };
    const template = {deckName: "Default", modelName: "", fields: {}, options: {allowDuplicate: false, duplicateScope: "deck"}, tags: ["default"]};
    const data = { template, file_link_fields: {hasOwnProperty: "Quelle"}, context_fields: {}, add_obs_tags: false };
    const block = new Note("hasOwnProperty\nFrage: Bahn?\nAntwort: Bahnhof", fields, false, false, formatter);
    const result = block.parse("A::B", "file", {}, data, "");
    assert.equal(result.note.fields.Antwort, "Bahnhof");
    assert.equal(result.note.fields.Quelle, "file");
    result.note.tags.push("extra");
    result.note.options.allowDuplicate = true;
    const rx = new RegexNote(["full", "Bahn?", undefined, "link", "unused"], "hasOwnProperty", fields,
        false, false, false, false, formatter);
    const next = rx.parse("A::B", "", {}, data, "").note;
    assert.deepEqual(Object.keys(next.fields), fields.hasOwnProperty);
    assert.equal(next.fields.Antwort, "");
    assert.equal(next.fields.Quelle, "link");
    assert.deepEqual([...next.tags], ["default"]);
    assert.equal(next.options.allowDuplicate, false);
    assert.deepEqual(template.fields, {});
    const malformed = new InlineNote("Question without model", fields, false, false, formatter);
    assert.equal(malformed.parse("Default", "", {}, data, "").identifier, NOTE_TYPE_ERROR);
});


test("upstream settings keep their export behavior and field maps with optional Rudonium features off", async () => {
    const {plugin} = await loadPlugin();
    const source = { settings: {
        Defaults: {Deck:"EnDic26", Tag:"Vocab", "Scan Directory":"Words","Add File Link":true,"Add Context":true,
            "Scheduling Interval":25, CurlyCloze:true, "ID Comments":false,"Add Obsidian Tags":true},
        Syntax: {"Begin Note":"START", "End Note":"END", "File Tags Line":"TAGS"},
        FILE_LINK_FIELDS:{EnDic26:"File"}, CONTEXT_FIELDS:{EnDic26:"Context"}, CUSTOM_REGEXPS:{EnDic26:""},
        IGNORED_FILE_GLOBS:["Private/**"], FOLDER_DECKS:{Words:"Vocabulary"}, FOLDER_TAGS:{Words:"german"}
    }, fields_dict:{EnDic26:["Word","Translation","File","Context"]}, "Added Media":["image.png"],"File Hashes":{"Words/G.md":"hash"} };
    plugin.loadData = async () => source;
    const result = await plugin.loadSettings();
    for (const key of ["FILE_LINK_FIELDS","CONTEXT_FIELDS","CUSTOM_REGEXPS","FOLDER_DECKS","FOLDER_TAGS"])
        assert.deepEqual(result[key],source.settings[key]);
    for (const [key,value] of Object.entries(source.settings.Defaults)) {
        if (key !== "Scan Directory") assert.equal(result.Defaults[key],value);
    }
    for (const [key,value] of Object.entries(source.settings.Syntax)) assert.equal(result.Syntax[key],value);
    assert.equal(result.QUICK_START_STATUS,"complete");
    assert.equal(result.SKIP_SYNC_ERRORS, false);
    assert.equal(result.BIDIRECTIONAL_CONFLICT_POLICY, "latest");
    for (const key of ["EDITOR_CARD_WARNINGS","BIDIRECTIONAL_SYNC","BIDIRECTIONAL_PREVIEW","SYNC_CHANGE_HISTORY",
        "COLLAPSE_ANKI_IDS","CLEAN_DELETED_BLOCKS","MARK_DELETED_BLOCKS","TRASH_DELETED_PAGES"]) assert.equal(result[key],false,key);
    for (const key of ["enabled","includeAnki","includeDeck"]) assert.equal(result.VAULT_BACKUP[key],false,key);
    assert.deepEqual(result.LEGACY_IGNORED_FILE_GLOBS.slice().join(","),"Private/**");
    assert.equal(result.SYNC_FOLDER_PROFILES[0].folders[0],"Words");
    assert.deepEqual(plugin.fields_dict,source.fields_dict);
    assert.deepEqual(plugin.added_media,source["Added Media"]);
    assert.deepEqual(plugin.file_hashes,source["File Hashes"]);
    assert.equal(source.settings.QUICK_START_STATUS,undefined);

    const { load } = require("./benchmark/migration-modules.cjs");
    const { note: { Note }, "setting-to-data": { settingToData } } = await load(
        ["note", "setting-to-data", "card-format-presets", "page-id-location", "sync-profiles", "constants", "anki"], {},
        {anki: "export const invoke = () => { throw Error('Unexpected Anki request') }"});
    const config = await settingToData({ vault: { getName: () => "Vault" } }, result, plugin.fields_dict, [123456]);
    const formatter = { format: value => value, format_note_with_url(note, url, key) { note.fields[key] += url; } };
    const match = config.NOTE_REGEXP.exec("START\nEnDic26\nWord: Erde\nTranslation: Earth\n<!--ID: 123456-->\nEND");
    const parsed = new Note(match[1].trimEnd(), config.fields_dict, false, false, formatter)
        .parse(config.template.deckName, config.add_file_link ? "obsidian://open?vault=Vault" : "", {},
            config, config.add_context ? "Words/G.md > Vocabulary" : "");
    assert.equal(parsed.identifier,123456);
    assert.equal(parsed.note.fields.Word,"Erde");
    assert.equal(parsed.note.fields.Translation,"Earth");
    assert.equal(parsed.note.fields.File,"obsidian://open?vault=Vault");
    assert.equal(parsed.note.fields.Context,"Words/G.md > Vocabulary");
});

test("imported upstream export scope applies to vault sync and individual paths", async () => {
    class TFolder {}
    const {load} = require("./benchmark/migration-modules.cjs");
    const { "sync-profiles": scope } = await load(["sync-profiles"], {TFolder});
    const dir = new TFolder();
    const settings = { IGNORED_FILE_GLOBS: ["**/*.excalidraw.md"] };
    scope.importLegacyScanScope(settings, {"Scan Directory": "Cards"});
    const files = ["Cards/A.md","Cards/Deep/B.md","Cards/P.excalidraw.md","Other/C.md"].map(path => ({path}));
    const plugin = { settings, app: {vault: {getMarkdownFiles: () => files, getAbstractFileByPath: path => path === "Cards" ? dir : null}},
        matchIgnoredPaths(paths, patterns) {
            assert.deepEqual([...patterns], ["**/*.excalidraw.md"]);
            return paths.filter(path => path.endsWith(".excalidraw.md"));
        } };
    const resolved = scope.resolveSyncScope(plugin);
    assert.deepEqual([...resolved.paths], files.slice(0,2).map(file => file.path));
    for (const file of files) assert.equal(scope.describeSyncPath(plugin, file.path).included, resolved.contains(file.path));
    assert.equal(resolved.excludes("Cards/P.excalidraw.md"), true);
    const original = resolved.signature;
    settings.LEGACY_IGNORED_FILE_GLOBS = [];
    assert.notEqual(scope.syncScopeSignature(settings), original);
    assert.equal(scope.describeSyncPath(plugin, "Cards/P.excalidraw.md").included, true);
    plugin.app.vault.getAbstractFileByPath = () => null;
    assert.throws(() => scope.resolveSyncScope(plugin), /missing folders/);
});

test("the preview action limits export to the selected file and cursor target", async () => {
    const calls = [];
    const { plugin } = await loadPlugin({ previewVaultExport: async (...args) => { calls.push(args); } });
    const target = { id: 19, configuration: "selected card" };
    await plugin.previewCursorExport("Cards/Selected.md", target);
    assert.equal(calls.length, 1);
    const [owner, auditScope, paths, card] = calls[0];
    assert.equal(owner, plugin);
    assert.equal(auditScope, undefined);
    assert.deepEqual([...paths], ["Cards/Selected.md"]);
    assert.equal(card, target);
});

test("only a fresh upstream import without sync history or saved owner gets first-profile setup", async () => {
    const {plugin} = await loadPlugin()
    const source = { settings: { Defaults: { Deck: "Study", "Scan Directory": "" } }, fields_dict: {}, "File Hashes": {}, "Added Media": [] }
    plugin.loadData = async () => structuredClone(source)
    assert.equal((await plugin.loadSettings(true)).QUICK_START_STATUS, "pending")
    assert.equal((await plugin.loadSettings()).QUICK_START_STATUS, "complete")
    for (const [key, value] of [["ACTIVE_SETUP_PROFILE", "First"], ["EXPECTED_ANKI_PROFILE", "Second"], ["ANKI_PROFILE_SETUPS", { Study: {} }]]) {
        source.settings[key] = value
        assert.equal((await plugin.loadSettings(true)).QUICK_START_STATUS, "complete")
        delete source.settings[key]
    }
    source["File Hashes"] = { "Study.md": "hash" }
    assert.equal((await plugin.loadSettings(true)).QUICK_START_STATUS, "complete")
})
