// SPDX-License-Identifier: GPL-3.0-only
import createClassList from './dom-class-list.cjs'
// Реальные временные файлы, исходный код переноса и модель окна Obsidian.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, existsSync, rmSync, symlinkSync } from 'node:fs';
import { createRequire, stripTypeScriptTypes } from 'node:module';
import { tmpdir } from 'node:os';
import overlay from '../Build/overlay-source.cjs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout } from 'node:timers/promises';

const kit = overlay.directory;
const temporary = mkdtempSync(join(tmpdir(), 'rudonium-id-migration-'));
const require = createRequire(import.meta.url);
globalThis.require = require;
const monitors = new Map();
let nextMonitor = 0;
globalThis.window = {
    setInterval(callback) { monitors.set(++nextMonitor, callback); return nextMonitor; },
    clearInterval(timer) { monitors.delete(timer); },
};
const tick = () => { for (const check of monitors.values()) check(); };

const hostFile = join(temporary, 'obsidian.mjs');
const linkedFile = join(temporary, 'image-receipts.mjs');
writeFileSync(linkedFile, 'export const setImageReceiptDirectory = (app, folder) => { app.receiptDirectory = folder };');
writeFileSync(hostFile, `
import { readFile } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
const createClassList = ${createClassList}
export const getLanguage = () => globalThis.testObsidianLanguage ?? 'en';
export const modals = [];
export const notices = [];
export class FileSystemAdapter {
    constructor(root) { this.root = root; this.reads = []; }
    getBasePath() { return this.root; }
    read(path) {
        if (isAbsolute(path) || path.split('/').includes('..')) throw new Error('Expected a vault-relative path');
        this.reads.push(path);
        return readFile(join(this.root, path), 'utf8');
    }
}
class Element {
    constructor(tag, attr = {}) { this.tag = tag; this.attr = attr; this.children = []; this.classList = createClassList(); this.text = attr.text ?? ''; }
    get textContent() { return this.text + this.children.map(child => child.textContent).join(''); }
    setText(text) { this.text = text; }
    empty() { this.children.length = 0; }
    createEl(tag, attr) { const el = new Element(tag, attr); this.children.push(el); return el; }
    createDiv(attr) { return this.createEl('div', attr); }
    createSpan(attr) { return this.createEl('span', attr); }
    insertBefore(el, before) { this.children.splice(this.children.indexOf(el), 1); this.children.splice(this.children.indexOf(before), 0, el); }
    focus() { this.focused = true; }
    querySelector() {}
    setAttribute() {}
}
export class Notice { constructor(message) { notices.push(message); } }
export const setIcon = () => {};
export class Modal {
    constructor() { this.titleEl = new Element('title'); this.modalEl = new Element('modal'); this.contentEl = new Element('content'); }
    open() { this.onOpen?.(); modals.push(this); }
    close() { this.onClose?.(); const index = modals.indexOf(this); if (index >= 0) modals.splice(index, 1); }
}`);
for (const name of ['status-notice','copy-block','desktop-io','plugin-migration','plugin-identity','interface-language','modal-layout','dialog-confirmation-core','card-format-presets','mask-codec','delimited-rule','study-rules','note-type-rules']) {
    const code = stripTypeScriptTypes(readFileSync(join(kit, name + '.ts'), 'utf8'), { mode: 'transform' })
        .replaceAll("from 'obsidian'", "from './obsidian.mjs'")
        .replaceAll("from './export-image-replacement'", "from './image-receipts.mjs'")
        .replace(/from '(\.\/[a-z0-9-]+)'/g, "from '$1.mjs'");
    writeFileSync(join(temporary, name + '.mjs'), code);
}
const { FileSystemAdapter, modals, notices } = await import(pathToFileURL(hostFile));
const { pauseForMigration } = await import(pathToFileURL(join(temporary,'plugin-migration.mjs')));
const { configuredModels, readRule } = await import(pathToFileURL(join(temporary,'note-type-rules.mjs')));
const previousError = console.error;
// Контролируемые отказы видны в проверяемом Notice. При неожиданном исключении сохраняем стек.
console.error = (...args) => {
    if (typeof args[0] === 'string' && /Migration error|Could not verify migration/.test(args[0])) return;
    previousError(...args);
};
const oldId = 'obsidian-to-anki-plugin';
const previous = 'rupos-anki-toolkit';
const id = 'rudonium-anki-toolkit';
const sourceState = {
    settings: { CUSTOM_REGEXPS: {}, Syntax: {}, Defaults: {} }, 'Added Media': [], 'File Hashes': { 'note.md': 'md5' },
    fields_dict: { Basic: ['Front', 'Back'] },
};
const digest = value => createHash('sha256').update(value).digest('hex');

function fixture(withOld = true, onStart, configDir = '.obsidian') {
    const root = mkdtempSync(join(temporary, 'vault-'));
    const config = join(root, configDir);
    const target = join(config, 'plugins', id);
    const source = join(config, 'plugins', oldId);
    mkdirSync(target, { recursive: true });
    if (withOld) {
        mkdirSync(source);
        writeFileSync(join(source, 'data.json'), JSON.stringify(sourceState));
    }
    const plugin = { manifest: { id, dir: configDir + '/plugins/' + id }, app: { vault: { configDir, adapter: new FileSystemAdapter(root) } },
        register(dispose) { this.disposeMigration = dispose }, addCommand() {},
        addRibbonIcon(icon, name, open) {
            this.migrationRibbon = { icon, name, open, classList: { add() {} }, removed: false, remove() { this.removed = true } };
            return this.migrationRibbon;
        } };
    let starts = 0;
    return { target, source, config, plugin, pause: () => pauseForMigration(plugin, async () => { starts++; await onStart?.(starts); }),
        starts: () => starts, enabled: (...ids) => writeFileSync(join(config, 'community-plugins.json'), JSON.stringify(ids)) };
}
const current = () => modals.at(-1);
function findAction(label, root = current()?.contentEl) {
    if (!root || root.hidden) return;
    if ((root.tag === 'button' || root.tag === 'a') && root.text === label) return root;
    for (const child of root.children) {
        const match = findAction(label, child);
        if (match) return match;
    }
}
function click(label) {
    const button = findAction(label);
    assert.ok(button && !button.disabled, label);
    button.onclick();
}
async function dismissReceipt(fixture, label = 'Done') {
    await until(() => fixture.starts() === 1 && findAction(label));
    click(label);
    assert.equal(current(), undefined);
}
async function until(predicate) {
    for (let index = 0; index < 500; index++) {
        if (predicate()) return;
        await setTimeout(10);
    }
    assert.ok(predicate(), 'expected change before timeout');
}

try {
    const clean = fixture(false);
    assert.equal(await clean.pause(), false);
    assert.equal(clean.plugin.app.receiptDirectory, '.obsidian/plugins/' + id);
    assert.deepEqual(readdirSync(clean.target), []);
    console.log('PASS fresh startup performs no migration writes');


    const imported = fixture();
    const migratedSettings = { ...sourceState.settings, Defaults: { Deck: 'Lesson' },
        ACTIVE_SETUP_PROFILE: 'First', VAULT_BACKUP: { directory: '/chosen' } };
    writeFileSync(join(imported.source,'data.json'),JSON.stringify({...sourceState,settings:migratedSettings}));
    writeFileSync(join(imported.source,'manifest.json'), JSON.stringify({id:oldId,name:'Obsidian_to_Anki',version:'3.6.0'}));
    assert.equal(await imported.pause(),true);
    assert.equal(current().titleEl.textContent,'Copy settings from Obsidian_to_Anki 3.6.0?');
    assert.match(current().contentEl.textContent,/card syntax, field mappings and sync data/);
    click('Copy settings');
    await until(() => findAction('Done'));
    assert.equal(findAction('Create backup'),undefined);
    assert.deepEqual(readFileSync(join(imported.source,'data.json')),readFileSync(join(imported.target,'data.json')));
    await dismissReceipt(imported);
    console.log('PASS first launch copies upstream settings without a backup or Anki connection');

    const freshDefaults = fixture(); await freshDefaults.pause(); click('Start with defaults');
    await dismissReceipt(freshDefaults);
    assert.ok(!existsSync(join(freshDefaults.target,'data.json')));
    console.log('PASS default setup proceeds without a backup or Anki connection');

    for (const hasOld of [true,false]) {
        const loading = fixture(hasOld);
        const inspection = loading.pause();
        assert.equal(typeof loading.plugin.disposeMigration,'function');
        loading.plugin.disposeMigration();
        assert.equal(await inspection,true);
        assert.equal(loading.starts(),0);
        assert.equal(current(),undefined);
        assert.deepEqual(readdirSync(loading.target),[]);
    }
    console.log('PASS unloading during initial asynchronous inspection suppresses normal initialization and migration UI for both fresh and upgraded vaults');

    const configDir = '.obsidian test';
    const regular = fixture(true, undefined, configDir);
    const legacyDictionary = {
        ...sourceState,
        settings: { CUSTOM_REGEXPS: { Basic: '', Reversed: '', EnDic26: '' },
            Defaults: { 'Add File Link': true, 'Add Context': true, Deck: 'English' },
            Syntax: { 'Begin Note': '!--', 'End Note': '!---' },
            FILE_LINK_FIELDS: { Basic: 'Front', Reversed: 'Q', EnDic26: 'File' },
            CONTEXT_FIELDS: { Basic: 'Front', EnDic26: 'Context' } },
        fields_dict: { Basic: ['Front', 'Back'], Reversed: ['Q', 'A'], EnDic26: ['-FW', '-NW', 'File', 'Context'] },
    };
    writeFileSync(join(regular.source, 'data.json'), JSON.stringify(legacyDictionary));
    const names = ['data.json', 'fast-scan-index.json', 'pending-new-notes.json.0',
        'one-way-history.json.' + 'a'.repeat(32) + '.1', 'bidirectional-sync.json.' + 'b'.repeat(32) + '.staged',
        ...['0', '1', 'staged'].map(slot => 'bidirectional-sync.json.' + 'b'.repeat(32) + '.journal.' + slot),
        'audit-repair-intent-' + 'c'.repeat(32) + '.json', 'last-export-report.json',
        'image-replacements/' + 'd'.repeat(64) + '.json'];
    mkdirSync(join(regular.source, 'image-replacements'));
    for (const path of names.slice(1)) writeFileSync(join(regular.source, path),
        path === 'fast-scan-index.json' ? JSON.stringify({ idsByPath: [['note.md', [1, 2, 3, [123, 456]]] ] }) : path);
    writeFileSync(join(regular.source, 'unrelated.txt'), 'stay behind');
    regular.enabled(oldId, id);
    assert.equal(await regular.pause(), true);
    assert.match(current().contentEl.textContent, /Turn off Obsidian to Anki/);
    assert.doesNotMatch(current().contentEl.textContent, /Rupos|Export to Anki|previous Rudonium/);
    assert.equal(regular.plugin.migrationRibbon.name, 'Switch to Rudonium');
    const blocker = current();
    tick();
    await setTimeout(20);
    assert.equal(current(), blocker);
    click('Open Obsidian to Anki');
    assert.equal(current(), undefined);
    assert.deepEqual(readdirSync(regular.target), []);
    regular.enabled(id);
    tick();
    await until(() => findAction('Copy settings'));
    assert.deepEqual(readdirSync(regular.target), []);
    assert.equal(monitors.size, 0);
    assert.equal(current().titleEl.textContent, 'Copy settings from Obsidian to Anki?');
    assert.deepEqual(new Set(regular.plugin.app.vault.adapter.reads), new Set([
        configDir + '/community-plugins.json', configDir + '/plugins/' + oldId + '/data.json',
    ]));
    assert.ok(!findAction('Check again'));
    assert.ok(!current().contentEl.children.some(el => el.tag === 'details'));
    current().close();
    regular.plugin.migrationRibbon.open();
    await until(() => !!current());
    click('Copy settings');
    await dismissReceipt(regular);
    assert.equal(regular.plugin.migrationRibbon.removed, true);
    for (const path of names) assert.deepEqual(readFileSync(join(regular.target, path)), readFileSync(join(regular.source, path)));
    assert.equal(existsSync(join(regular.target, 'unrelated.txt')), false);
    assert.equal(await regular.pause(), false);
    const copied = JSON.parse(readFileSync(join(regular.target, 'data.json'), 'utf8'));
    assert.deepEqual(configuredModels(copied.settings, copied.fields_dict), ['EnDic26']);
    assert.deepEqual(readRule(copied.settings, 'EnDic26'),
        { model: 'EnDic26', expression: '', file: 'File', context: 'Context' });
    assert.deepEqual(copied.settings.Syntax, legacyDictionary.settings.Syntax);
    console.log('PASS legacy-enabled guard and read-only preview followed by explicit bytes-verified import');

    for (const bothEnabled of [false, true]) {
        const switched = fixture();
        const staleFork = join(switched.config, 'plugins', previous);
        mkdirSync(staleFork);
        writeFileSync(join(staleFork, 'data.json'), JSON.stringify({ ...sourceState, oldFork: true }));
        switched.enabled(...(bothEnabled ? [previous, oldId, id] : [oldId, id]));
        assert.equal(await switched.pause(), true);
        if (bothEnabled) {
            switched.enabled(oldId, id);
            tick();
            await until(() => !current()?.contentEl.textContent.includes('rupos-anki-toolkit'));
        }
        switched.enabled(id);
        tick();
        const expectedId = bothEnabled ? previous : oldId;
        await until(() => findAction('Copy settings'));
        assert.ok(current().titleEl.textContent.includes(expectedId === oldId ? 'Obsidian to Anki' : previous));
        click('Copy settings');
        await dismissReceipt(switched);
        assert.deepEqual(readFileSync(join(switched.target, 'data.json')),
            readFileSync(join(switched.config, 'plugins', expectedId, 'data.json')));
    }
    console.log('PASS the single active exporter wins over stale settings, while two active exporters retain the original priority');

    for (const [manifest, sourceName] of [
        [{id:oldId, name:'Obsidian_to_Anki', version:'3.6.1-beta.2+local'}, 'Obsidian_to_Anki 3.6.1-beta.2+local'],
        [{id:oldId, name:'Obsidian_to_Anki', version:'version unknown'}, 'Obsidian_to_Anki'],
        [{id:oldId, name:'', version:'03.6.1'}, 'Obsidian to Anki'],
        [{id:previous, name:'Wrong source', version:'3.6.1'}, 'Obsidian to Anki'],
    ]) {
        const labelled = fixture();
        writeFileSync(join(labelled.source,'manifest.json'), JSON.stringify(manifest));
        await labelled.pause();
        assert.equal(current().titleEl.textContent,'Copy settings from ' + sourceName + '?');
        assert.deepEqual(readdirSync(labelled.target),[]);
        labelled.plugin.disposeMigration();
        assert.equal(current(),undefined);
    }
    console.log('PASS source names and versions come from the selected manifest with graceful fallback');

    const retry = fixture(true, attempt => { if (attempt === 1) throw new Error('temporary settings read failure'); });
    await retry.pause();
    click('Copy settings');
    await until(() => current()?.contentEl.textContent.includes('temporary settings read failure'));
    assert.equal(retry.plugin.migrationRibbon.removed, false);
    assert.deepEqual(readFileSync(join(retry.source, 'data.json')), readFileSync(join(retry.target, 'data.json')));
    click('Start Rudonium');
    await until(() => retry.starts() === 2 && !current());
    assert.equal(retry.plugin.migrationRibbon.removed, true);
    console.log('PASS an initialization failure after transfer retries without copying settings again');

    const stale = fixture();
    assert.equal(await stale.pause(), true);
    writeFileSync(join(stale.source, 'data.json'), JSON.stringify({ ...sourceState, 'File Hashes': { 'other.md': 'new' } }));
    click('Copy settings');
    await until(() => current().contentEl.textContent.includes('Migration could not finish'));
    assert.deepEqual(readdirSync(stale.target), []);
    current().close();
    console.log('PASS changed source is rejected before copying');

    const resumed = fixture();
    const settings = readFileSync(join(resumed.source, 'data.json'));
    const index = '{}';
    writeFileSync(join(resumed.source, 'fast-scan-index.json'), index);
    writeFileSync(join(resumed.target, 'data.json'), settings);
    writeFileSync(join(resumed.target, 'rupos-migration-pending.json'), JSON.stringify({
        version: 1, files: [{ path: 'data.json', hash: digest(settings) }, { path: 'fast-scan-index.json', hash: digest(index) }],
    }));
    assert.equal(await resumed.pause(), true);
    click('Resume migration');
    await dismissReceipt(resumed);
    assert.deepEqual(readFileSync(join(resumed.target, 'data.json')), settings);
    assert.equal(readFileSync(join(resumed.target, 'fast-scan-index.json'), 'utf8'), index);
    assert.equal(existsSync(join(resumed.target,'rupos-migration-pending.json')), false);
    assert.equal(existsSync(join(resumed.target,'rudonium-migration-complete.json')), true);
    assert.equal(await resumed.pause(),false);
    console.log('PASS interrupted import resumes with verified files and preserves the existing copy');

    const existing = fixture();
    writeFileSync(join(existing.target, 'data.json'), 'installed settings');
    assert.equal(await existing.pause(), false);
    assert.equal(readFileSync(join(existing.target, 'data.json'), 'utf8'), 'installed settings');
    console.log('PASS subsequent activation leaves preexisting settings alone');

    const fromFork = fixture();
    const predecessor = join(fromFork.config, 'plugins', previous);
    mkdirSync(predecessor);
    const metadata = { ...sourceState, customExtra: { configured: true } };
    writeFileSync(join(predecessor, 'data.json'), JSON.stringify(metadata));
    const uuid = '55443322-abcd-1abc-9fff-012345678901';
    const folders = ['zip-transfer-packages', 'zip-imports/'+uuid, 'id-marker-conversions/'+uuid];
    for (const folder of folders) mkdirSync(join(predecessor, folder), {recursive:true});
    const deep = ['export-operation-journal.json.0','export-operation-journal.json.1',
        'zip-imports/pending.json','zip-imports/receipts.json','zip-imports/'+uuid+'/transaction.json',
        'zip-imports/'+uuid+'/0.before','zip-imports/'+uuid+'/0.after',
        'id-marker-conversions/'+uuid+'/Obsidian.zip','id-marker-conversions/'+uuid+'/conversion.json',
        'zip-transfer-packages/'+'b'.repeat(32)+'.json','zip-transfer-packages/archive-'+'c'.repeat(64)+'.json'];
    for (const [index, name] of deep.entries()) writeFileSync(join(predecessor, name), Buffer.from([0,255,index]));
    for (const name of ['manifest.json','main.js','styles.css','unrelated.txt']) writeFileSync(join(predecessor, name), 'do not copy');
    writeFileSync(join(predecessor,'rupos-migration-complete.json'), JSON.stringify({ version:1, mode:'copied' }));
    writeFileSync(join(predecessor,'rupos-migration-pending.json'), JSON.stringify({ member:'old upstream plan' }));
    assert.equal(await fromFork.pause(), true);
    assert.match(current().titleEl.textContent, /rupos-anki-toolkit/);
    click('Copy settings');
    await dismissReceipt(fromFork);
    assert.deepEqual(JSON.parse(readFileSync(join(fromFork.target,'data.json'))),metadata);
    for (const name of deep) assert.deepEqual(readFileSync(join(fromFork.target,name)),readFileSync(join(predecessor,name)));
    for (const name of ['manifest.json','main.js','styles.css','unrelated.txt']) assert.equal(existsSync(join(fromFork.target,name)),false);
    assert.equal(JSON.parse(readFileSync(join(fromFork.target,'rudonium-migration-complete.json'))).sourceId,previous);
    console.log('PASS previous fork wins over upstream; settings extras, operation journals, receipts, archive baselines and binary backups are retained');

    const partial = fixture();
    const old = join(partial.config,'plugins',previous); mkdirSync(old);
    const settingsBytes = JSON.stringify(metadata);
    writeFileSync(join(old,'data.json'),settingsBytes);
    writeFileSync(join(old,'export-operation-journal.json.0'),'op');
    writeFileSync(join(partial.target,'rupos-migration-pending.json'),JSON.stringify({version:2,sourceId:previous,
        files:[{path:'data.json',hash:digest(settingsBytes)},{path:'export-operation-journal.json.0',hash:digest('op')}]}));
    writeFileSync(join(partial.target,'data.json'),settingsBytes);
    assert.equal(await partial.pause(),true);click('Resume migration');
    await dismissReceipt(partial);
    assert.equal(readFileSync(join(partial.target,'export-operation-journal.json.0'),'utf8'),'op');
    console.log('PASS resumed new checkpoint stays attached to the chosen fork even when upstream exists');

    const orphan = fixture();
    const dropped = join(orphan.config,'plugins',previous);mkdirSync(dropped);
    writeFileSync(join(dropped,'rupos-migration-pending.json'),'{}');
    assert.equal(await orphan.pause(),true);
    assert.match(notices.at(-1),/interrupted migration/i);
    assert.deepEqual(readdirSync(orphan.target),[]);
    console.log('PASS incomplete migration in the previous fork cannot silently fall back to upstream');

    const conflicted = fixture();
    writeFileSync(join(conflicted.target,'export-operation-journal.json.1'),'preserve');
    assert.equal(await conflicted.pause(),true);
    assert.deepEqual(readdirSync(conflicted.target),['export-operation-journal.json.1']);
    assert.equal(readFileSync(join(conflicted.target,'export-operation-journal.json.1'),'utf8'),'preserve');
    console.log('PASS existing destination journal outside the incoming plan is protected');

    const dual = fixture(false);
    dual.plugin.app.plugins={enabledPlugins:new Set([previous]),plugins:{}};
    assert.equal(await dual.pause(),true);
    assert.match(current().contentEl.textContent,/Turn off Rudonium \(rupos-anki-toolkit\)/);
    assert.doesNotMatch(current().contentEl.textContent, /Obsidian to Anki/);
    assert.deepEqual(readdirSync(dual.target),[]);
    dual.plugin.app.plugins.enabledPlugins.clear();tick();
    await until(()=>dual.starts()===1&&!current());
    assert.equal(monitors.size, 0);

    const waiting = fixture();
    waiting.enabled(oldId, id);
    await waiting.pause();
    const staleCheck = [...monitors.values()][0];
    waiting.plugin.disposeMigration();
    waiting.enabled(id);
    staleCheck();
    await setTimeout(20);
    assert.equal(waiting.starts(), 0);
    assert.equal(current(), undefined);
    assert.equal(monitors.size, 0);
    console.log('PASS unloading a waiting plugin cancels background checks and ignores late callbacks');
    console.log('PASS a live prior plugin blocks startup even when the configuration file has not been written yet');

    const misplaced=fixture(false);
    mkdirSync(misplaced.source);
    misplaced.plugin.manifest.dir='.obsidian/plugins/'+oldId;
    assert.equal(await misplaced.pause(),true);
    assert.match(notices.at(-1),/cannot be verified/);
    assert.deepEqual(readdirSync(misplaced.source),[]);
    console.log('PASS installing the new manifest in the former folder stops before writing');

    const cleanChoice=fixture();
    assert.equal(await cleanChoice.pause(),true);click('Start with defaults');
    await dismissReceipt(cleanChoice);
    assert.equal(JSON.parse(readFileSync(join(cleanChoice.target,'rudonium-migration-complete.json'))).mode,'fresh');
    assert.equal(existsSync(join(cleanChoice.target,'data.json')),false);
    assert.equal(await cleanChoice.pause(),false);
    console.log('PASS explicitly choosing fresh settings skips copying and does not reopen migration on restart');

    const interruptedSource = fixture();
    writeFileSync(join(interruptedSource.target,'rupos-migration-pending.json'),JSON.stringify({version:2, sourceId:previous,
        files:[{path:'data.json',hash:digest(JSON.stringify(sourceState))}]}));
    assert.equal(await interruptedSource.pause(),true);
    assert.match(notices.at(-1),/selected source is missing/);
    assert.equal(existsSync(join(interruptedSource.target,'data.json')),false);
    console.log('PASS lost source of a partial transfer cannot be silently replaced by a different plugin');

    const forged = fixture();
    writeFileSync(join(forged.target,'rupos-migration-pending.json'),JSON.stringify({version:2, sourceId:oldId,
        files:[{path:'data.json',hash:digest(JSON.stringify(sourceState))},{path:'../escape',hash:digest('bad')}]}));
    assert.equal(await forged.pause(),true);
    assert.match(notices.at(-1),/checkpoint is damaged/);
    assert.deepEqual(readdirSync(forged.target),['rupos-migration-pending.json']);
    console.log('PASS a checkpoint path outside the allowed state files is rejected before copying');

    const fallback = fixture();
    const fsp = require('node:fs').promises;
    const originalLink = fsp.link;
    try {
        fsp.link = async () => { throw Object.assign(new Error('unsupported'),{code:'ENOTSUP'}); };
        assert.equal(await fallback.pause(),true);click('Copy settings');
        await dismissReceipt(fallback);
        assert.deepEqual(readFileSync(join(fallback.source,'data.json')),readFileSync(join(fallback.target,'data.json')));
        console.log('PASS an unsupported hard-link operation falls back to verified exclusive copy');
    } finally { fsp.link = originalLink; }

    const halted = fixture();
    let intercepted = false;
    const originalCopyFile = fsp.copyFile;
    assert.equal(await halted.pause(),true);
    try {
        fsp.copyFile = async (...args) => {
            const result = await originalCopyFile(...args);
            if (!intercepted && args[0]===join(halted.source,'data.json')) { intercepted=true; halted.plugin.disposeMigration(); }
            return result;
        };
        click('Copy settings');
        await until(()=>intercepted&&!current());
        await until(()=>!readdirSync(halted.target).some(file=>file.includes('migration-stage-')));
        assert.equal(halted.starts(),0);
        assert.deepEqual(readdirSync(halted.target),['rudonium-migration-pending.json']);
        console.log('PASS unloading during copy leaves a resumable checkpoint and does not publish unfinished state');
    } finally { fsp.copyFile = originalCopyFile; }
    assert.equal(await halted.pause(),true);click('Resume migration');await dismissReceipt(halted);

    const withCards = fixture();
    assert.equal(await withCards.pause(), true);
    assert.ok(!current().contentEl.children.some(el => el.tag === 'label'));
    click('Copy settings');
    await dismissReceipt(withCards);
    assert.ok(existsSync(join(withCards.target,'data.json')));
    console.log('PASS native settings import starts the plugin without offering to convert existing cards');

    const localized = fixture();
    writeFileSync(join(localized.source,'data.json'),JSON.stringify({...sourceState,settings:{...sourceState.settings,INTERFACE_LANGUAGE:'ru'}}));
    assert.equal(await localized.pause(),true);
    assert.match(current().titleEl.textContent,/Скопировать настройки из плагина Obsidian to Anki/);click('Скопировать настройки');
    await dismissReceipt(localized, 'Готово');
    console.log('PASS the migration preview uses a saved Russian language preference');

    globalThis.testObsidianLanguage = 'ru-RU';
    const upstreamRussianHost = fixture();
    assert.equal(await upstreamRussianHost.pause(),true);
    assert.equal(current().titleEl.textContent, 'Скопировать настройки из плагина Obsidian to Anki?');
    assert.match(current().contentEl.textContent,/синтаксис карточек, привязки полей/);
    click('Скопировать настройки');
    await dismissReceipt(upstreamRussianHost, 'Готово');
    assert.deepEqual(readdirSync(upstreamRussianHost.target).sort(), ['data.json', 'rudonium-migration-complete.json']);
    delete globalThis.testObsidianLanguage;
    console.log('PASS upstream settings without a language use the actual Obsidian locale');

    for (const mode of ['fresh','copied']) {
        const upgraded = fixture();
        const completed = JSON.stringify({version:1, mode, sourceId:oldId});
        writeFileSync(join(upgraded.target,'rupos-migration-complete.json'), completed);
        writeFileSync(join(upgraded.target,'rupos-migration-pending.json'), '{}');
        if (mode === 'copied') writeFileSync(join(upgraded.target,'data.json'), 'existing local configuration');
        for (let restart = 0; restart < 2; restart++) {
            assert.equal(await upgraded.pause(), false);
            assert.equal(current(),undefined);
            assert.equal(readFileSync(join(upgraded.target,'rudonium-migration-complete.json'),'utf8'),completed);
            assert.ok(!readdirSync(upgraded.target).some(name=>name.startsWith('rupos-')));
            if (mode === 'copied') assert.equal(readFileSync(join(upgraded.target,'data.json'),'utf8'),'existing local configuration');
        }
    }
    console.log('PASS previous completed and fresh markers are upgraded once, preserving destination settings and source files');

    const conflictingPlans = fixture();
    for (const [prefix, payload] of [['rupos','first'], ['rudonium','second']]) {
        writeFileSync(join(conflictingPlans.target, prefix+'-migration-pending.json'), JSON.stringify({version:2,
            sourceId:oldId, files:[{path:'data.json',hash:digest(payload)}]}));
    }
    assert.equal(await conflictingPlans.pause(),true);
    assert.match(notices.at(-1),/different transfers/);
    assert.equal(existsSync(join(conflictingPlans.target,'data.json')),false);
    assert.equal(readdirSync(conflictingPlans.target).length,2);
    console.log('PASS conflicting active plans cannot silently replace one another');

    const external = fixture();
    const unrelated = join(temporary, 'external.json');
    writeFileSync(unrelated, 'outside plugin');
    rmSync(join(external.source, 'data.json'));
    let symlinkSupported = true;
    try { symlinkSync(unrelated, join(external.source, 'data.json'), 'file'); }
    catch (error) {
        if (!['EPERM','EACCES','ENOTSUP'].includes(error.code)) throw error;
        symlinkSupported = false;
        console.log('SKIP source symbolic link: file system does not permit creating a symlink');
    }
    if (symlinkSupported) {
        assert.equal(await external.pause(), true);
        assert.match(notices.at(-1), /Could not verify plugin files/);
        assert.deepEqual(readdirSync(external.target), []);
        assert.deepEqual(external.plugin.app.vault.adapter.reads, []);
        console.log('PASS a symbolic link in old state stops migration before reading the external file or writing settings');
    }
} finally {
    console.error = previousError;
    rmSync(temporary, { recursive: true, force: true });
}
