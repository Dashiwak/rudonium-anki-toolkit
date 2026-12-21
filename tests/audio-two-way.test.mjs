// SPDX-License-Identifier: GPL-3.0-only
// Real two-way planner, merge, writer and on-disk checkpoint format. Only
// AnkiConnect, filesystem, host UI and forward Markdown rendering are simulated.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import overlay from '../Build/overlay-source.cjs'
import { loadSync } from './benchmark/load-sync.mjs'
import { TFile, useHost } from './benchmark/host.mjs'

const id = 1795150951806
const profile = 'Test'
const localAudio = 'Audio/дом 1.mp3'
const remoteName = 'дом 1.mp3'
const outgoing = 'House ![[' + localAudio + ']]'
const imported = 'Attachments/Anki/Audio/'
const payload = Buffer.from([73, 68, 51, 0, 7, 0, 4, 2, 0, 255, 67, 25])
const other = Buffer.from([73, 68, 51, 0, 8, 3, 5, 14])

async function fixture(t) {
    const runtime = await loadSync(overlay.directory)
    t.after(() => runtime.dispose())
    const file = { path: 'Cards.md', text: '', stat: { mtime: 1, ctime: 1, size: 0 } }
    const note = { noteId: id, modelName: 'Basic', fields: { Front: { order: 0, value: 'Дом' },
        Back: { order: 1, value: 'House' } }, tags: [], cards: [id + 1] }
    const store = new Map(), files = new Map([[file.path, file]]), media = new Map()
    const counts = { send: 0, receive: 0, fields: 0 }
    const hooks = {}
    const put = (path, data) => files.set(path, Object.assign(new TFile(), { name: path.split('/').pop(), path, extension: path.split('.').pop(),
        stat: { mtime: 1, ctime: 1, size: data.length }, data }))
    const events = {}
    function write(text) {
        file.text = text
        file.stat.size = Buffer.byteLength(text)
        file.stat.mtime++
        events.modify?.(file)
    }
    const local = text => write('## Cards\r\n- Дом :: ' + text + '\r\n<!--ID: ' + id + ' -->\r\n')
    local('House')
    const vault = {
        configDir: '.obsidian', getName: () => 'Vault', getMarkdownFiles: () => [file],
        getAbstractFileByPath: path => files.get(path), getFiles: () => [...files.values()].filter(f => f.extension),
        adapter: { exists: async p => store.has(p) || files.has(p), read: async p => store.get(p), write: async (p,v) => { store.set(p,v) } },
        async createFolder(path) {
            assert(!files.has(path)); files.set(path, { path }); events.create?.(files.get(path))
        },
        async createBinary(path, bytes) {
            assert(!files.has(path)); counts.receive++; put(path, Buffer.from(bytes)); events.create?.(files.get(path))
            hooks.afterCreate?.()
        },
        readBinary: async f => Uint8Array.from(f.data).buffer,
        on(name, fn) { events[name] = fn },
        read: async f => f.text, process: async (f, fn) => write(fn(f.text))
    }
    const host = { runtime, expressions: {}, mixed: true, metrics: { parses: 0 }, notices: [], dialog: null,
        decorateFields(n) {
            const { replaceAudioRefs, audioRefs, audioName } = runtime.audio
            for (const [key,value] of Object.entries(n.fields)) n.fields[key] =
                replaceAudioRefs(value, audioRefs(value), ref => '[sound:' + audioName(ref.link) + ']')
        },
        request: async (action, params) => {
            if (action === 'multi' && params.actions[0].action === 'modelTemplates') {
                return [{result:{ Basic: {Front: '{{Front}}', Back:'{{Back}} {{Audio}}'} },error:null}]
            }
            if (action === 'getActiveProfile') return hooks.profile ?? profile
            if (action === 'guiSelectedNotes') return []
            if (action === 'areSuspended') return params.cards.map(() => false)
            if (action === 'notesInfo') return structuredClone(params.notes.map(n => n===id ? note : {}))
            if (action === 'retrieveMediaFile') return media.get(params.filename)?.toString('base64') ?? false
            if (action === 'storeMediaFile') {
                assert.equal(params.deleteExisting, false)
                assert(!media.has(params.filename))
                counts.send++
                media.set(params.filename, Buffer.from(params.data,'base64'))
                if (hooks.afterStore) hooks.afterStore()
                return params.filename
            }
            if (action === 'updateNoteFields') {
                assert.equal(params.note.id, id)
                if (hooks.beforeFields) hooks.beforeFields()
                counts.fields++
                for (const [field, value] of Object.entries(params.note.fields)) note.fields[field].value = value
                return null
            }
            throw new Error('Unexpected request: '+action)
        } }
    const plugin = { app: { vault, metadataCache: { getCache: () => null, getFirstLinkpathDest: path => files.get(path) },
            workspace: {getLeavesOfType: () => [],on() {},onLayoutReady(fn){fn()},getActiveFile:()=>file} },
        offerAudioResume:(files,p,names)=>{hooks.resume={files,p,names}},
        added_media: [], file_hashes: {}, manifest: {id:'rudonium-anki-toolkit'},
        addCommand() {},registerEvent() {},registerView() {},register() {},
        settings: { BIDIRECTIONAL_SYNC:true, BIDIRECTIONAL_PREVIEW:true, SKIP_SYNC_ERRORS:true, EXPECTED_ANKI_PROFILE:profile,
            REQUIRE_ANKI_PROFILE:true, Defaults:{Deck:'Knowledge'},CUSTOM_REGEXPS:{},Syntax:{} },
        fields_dict:{Basic:['Front','Back']} }
    useHost(host)
    const preview = async () => {
        host.dialog = null
        await runtime.previewBidirectionalSync(plugin, {currentOnly:true})
        assert.ok(host.dialog, host.notices.join('\n'))
        assert.deepEqual(host.dialog.preview.issues,[])
        return host.dialog
    }
    const apply = async (choice) => {
        const d=await preview()
        assert.ok(d.apply,JSON.stringify(d.preview.rows))
        return d.apply(new Map(choice ? [[id + ':back', choice]] : []))
    }
    await apply()
    const run = async scheduled => {
        host.dialog = null
        await runtime.runBidirectionalSync(plugin, {currentOnly:true,scheduled})
        return host.dialog
    }
    return { file, note, files, media, counts, hooks, put, local, preview, apply, plugin, run }
}

test('Audio goes to Anki only at Apply and a subsequent unlink preserves both files',async t=>{
    const f=await fixture(t)
    f.put(localAudio,payload);f.local(outgoing)
    const d=await f.preview()
    assert.equal(d.preview.rows[0].changes[0]?.decision,'obsidian',JSON.stringify(d.preview.rows))
    assert.equal(f.counts.send,0)
    await d.apply(new Map())
    assert.equal(f.note.fields.Back.value,'House [sound:'+remoteName+']')
    assert.deepEqual(f.media.get(remoteName),payload)
    assert.equal((await f.preview()).preview.rows.length,0)
    f.local('House')
    await f.apply()
    assert.equal(f.note.fields.Back.value,'House')
    assert.deepEqual(f.media.get(remoteName),payload)
    assert.deepEqual(f.files.get(localAudio).data,payload)
    assert.deepEqual(f.counts,{send:1,receive:0,fields:2})
})
test('Import from Anki is read-only in preview, deduplicates repeated tokens and preserves CRLF',async t=>{
    const f=await fixture(t)
    f.media.set(remoteName,payload)
    f.note.fields.Back.value='House [sound:'+remoteName+'] [sound:'+remoteName+']'
    const d=await f.preview()
    assert.equal(d.preview.rows[0].changes[0]?.decision,'anki',JSON.stringify(d.preview.rows))
    assert.equal(f.counts.receive,0)
    await d.apply(new Map())
    const ref='![['+imported+remoteName+']]'
    assert.equal(f.file.text,'## Cards\r\n- Дом :: House '+ref+' '+ref+'\r\n<!--ID: '+id+' -->\r\n')
    assert.deepEqual(f.files.get(imported+remoteName).data,payload)
    assert.deepEqual(f.counts,{send:0,receive:1,fields:0})
    assert.equal((await f.preview()).preview.rows.length,0)
    f.note.fields.Back.value='House'
    await f.apply()
    assert.ok(!f.file.text.includes('![['))
    assert.ok(f.files.has(imported+remoteName))
})
test('An interrupted audio upload resumes by verifying the existing bytes',async t=>{
    const f=await fixture(t)
    f.put(localAudio,payload);f.local(outgoing)
    f.hooks.afterStore=()=>{throw Error('ack lost')}
    await f.apply().catch(()=>{})
    assert.equal(f.note.fields.Back.value,'House')
    assert.equal(f.counts.send,1)
    f.hooks.afterStore=undefined
    await f.apply()
    assert.equal(f.note.fields.Back.value,'House [sound:'+remoteName+']')
    assert.equal(f.counts.send,1)
})
for(const side of ['anki','obsidian']) test('Same filename, different bytes. Explicit '+side+' choice forks safely',async t=>{
    const f=await fixture(t)
    f.put(localAudio,payload);f.local(outgoing)
    await f.apply()
    f.media.set(remoteName,other)
    const d=await f.preview()
    const change=d.preview.rows[0].changes[0]
    assert.equal(change.decision,'conflict')
    assert.equal(change.recommendedSide,undefined)
    assert.equal(change.audioConflict.localPath,localAudio)
    await d.apply(new Map([[id+':back',side]]))
    assert.deepEqual(f.media.get(remoteName),other)
    assert.deepEqual(f.files.get(localAudio).data,payload)
    assert.ok(f.file.text.includes(imported),f.file.text)
    if(side==='obsidian')assert.match(f.note.fields.Back.value,/rudonium-audio-/u)
    else assert.deepEqual(f.files.get(imported+remoteName).data,other)
    assert.equal((await f.preview()).preview.rows.length,0)
})
test('Stale local media is rejected before the first note write',async t=>{
    const f=await fixture(t)
    f.put(localAudio,payload);f.local(outgoing)
    const d=await f.preview()
    f.put(localAudio,other)
    await d.apply(new Map()).catch(()=>{})
    assert.deepEqual(f.counts,{send:0,receive:0,fields:0})
})
test('Traversal and invalid media cannot turn a sound tag into a filesystem write',async t=>{
    const f=await fixture(t)
    for(const name of ['../../vault.mp3','https://x/y.ogg','hi.txt','C:\\temp\\evil.wav','CON.opus','%2e%2e.mp3']) {
        f.media.set(name,payload)
        f.note.fields.Back.value='House [sound:'+name+']'
        const d=await f.preview()
        assert.ok(d.preview.rows[0].issues?.length,name)
        assert.ok(!d.preview.rows[0].changes.length)
    }
    assert.deepEqual(f.counts,{send:0,receive:0,fields:0})
})


test('An existing vault file with matching name and content is reused',async t=>{
    const f=await fixture(t)
    f.put(localAudio,payload)
    f.media.set(remoteName,payload)
    f.note.fields.Back.value='House [sound:'+remoteName+']'
    await f.apply()
    assert.ok(f.file.text.includes(outgoing))
    assert.equal(f.counts.receive,0)
})
test('Import collision preserves the occupied path and uses a stable destination',async t=>{
    const f=await fixture(t)
    f.put(imported+remoteName,other)
    f.media.set(remoteName,payload)
    f.note.fields.Back.value='House [sound:'+remoteName+']'
    await f.apply()
    assert.match(f.file.text,/Attachments\/Anki\/Audio\/[a-f0-9]{64}\/дом 1\.mp3/u)
    assert.deepEqual(f.files.get(imported+remoteName).data,other)
    assert.equal(f.counts.receive,1)
    assert.equal((await f.preview()).preview.rows.length,0)
})
test('Disabled directions never cause an automatic unlink or copy',async t=>{
    const f=await fixture(t)
    f.put(localAudio,payload);f.local(outgoing)
    f.plugin.settings.AUDIO_TO_ANKI=false
    const to=await f.preview()
    assert.ok(to.preview.rows[0].issues?.length || to.preview.rows[0].changes[0].decision==='conflict')
    await to.apply?.(new Map()).catch(()=>{})
    assert.ok(f.file.text.includes(outgoing))
    assert.equal(f.note.fields.Back.value,'House')
    f.local('House')
    f.plugin.settings.AUDIO_TO_ANKI=true
    f.plugin.settings.AUDIO_FROM_ANKI=false
    f.note.fields.Back.value='House [sound:anki.mp3]'
    f.media.set('anki.mp3',other)
    const from=await f.preview()
    assert.ok(from.preview.rows[0].issues?.length || from.preview.rows[0].changes[0].decision==='conflict')
    await from.apply?.(new Map()).catch(()=>{})
    assert.ok(!f.file.text.includes('![['))
    assert.equal(f.note.fields.Back.value,'House [sound:anki.mp3]')
    assert.deepEqual(f.counts,{send:0,receive:0,fields:0})
})
test('Obsidian comments are never transferred to Anki as audio',async t=>{
    const f=await fixture(t)
    f.put(localAudio,payload)
    for (const text of ['House %% ![['+localAudio+']] %%',outgoing+' %% ![['+localAudio+']] %%']) {
        f.local(text)
        const d=await f.preview()
        assert.ok(!d.preview.rows[0]?.changes.length)
        assert.deepEqual(f.counts,{send:0,receive:0,fields:0})
    }
})
test('An interrupted import resumes after re-checking the local file',async t=>{
    const f=await fixture(t)
    f.media.set(remoteName,payload)
    f.note.fields.Back.value='House [sound:'+remoteName+']'
    f.hooks.afterCreate=()=>{throw Error('interrupted')}
    await f.apply().catch(()=>{})
    assert.ok(!f.file.text.includes('![['))
    f.hooks.afterCreate=undefined
    await f.apply()
    assert.ok(f.file.text.includes(imported+remoteName))
    assert.deepEqual(f.counts,{send:0,receive:1,fields:0})
})
test('A pending transfer cannot resume against silently substituted bytes',async t=>{
    const f=await fixture(t)
    f.put(localAudio,payload);f.local(outgoing)
    f.hooks.afterStore=()=>{throw Error('ack lost')}
    await f.apply().catch(()=>{})
    f.hooks.afterStore=undefined
    f.media.set(remoteName,other);f.put(localAudio,other)
    const d=await f.preview()
    assert.ok(d.preview.rows[0].issues?.length)
    assert.deepEqual(f.counts,{send:1,receive:0,fields:0})
})
test('An explicit additional Audio field synchronizes both ways',async t=>{
    const f=await fixture(t)
    f.note.fields.Audio={order:2,value:''}
    f.plugin.fields_dict.Basic.push('Audio')
    f.plugin.settings.BIDIRECTIONAL_FIELDS=[{model:'Basic',field:'Audio',direction:'both'}]
    f.local('House :: X[Audio]=')
    await f.apply()
    f.put(localAudio,payload);f.local('House :: X[Audio]=![['+localAudio+']]')
    const d=await f.preview()
    assert.equal(d.preview.rows[0]?.changes[0]?.field,'Audio',JSON.stringify(d.preview.rows))
    await d.apply(new Map([[id+':extra:Audio','obsidian']]))
    assert.equal(f.note.fields.Audio.value,'[sound:'+remoteName+']')
    f.media.set('other.ogg',other)
    f.note.fields.Audio.value='[sound:other.ogg]'
    await f.apply()
    assert.ok(f.file.text.includes('X[Audio]=![['+imported+'other.ogg]]'))
    assert.deepEqual(f.files.get(imported+'other.ogg').data,other)
    assert.deepEqual(f.counts,{send:1,receive:1,fields:1})
})


test('Verified upload followed by a failed field write offers manual resume once',async t=>{
    const f=await fixture(t)
    f.put(localAudio,payload);f.local(outgoing)
    f.hooks.beforeFields=()=>{throw Error('offline')}
    await f.apply().catch(()=>{})
    assert.deepEqual(f.hooks.resume,{files:['Cards.md'],p:profile,names:[remoteName]})
    assert.equal(f.note.fields.Back.value,'House')
    f.hooks.beforeFields=undefined
    f.hooks.resume=undefined
    await f.apply()
    assert.equal(f.hooks.resume,undefined)
    assert.equal(f.note.fields.Back.value,'House [sound:'+remoteName+']')
    assert.deepEqual(f.counts,{send:1,receive:0,fields:1})
})
test('Concurrent remote replacement prevents removal of the last audio reference',async t=>{
    const f=await fixture(t)
    f.put(localAudio,payload);f.local(outgoing)
    await f.apply()
    f.local('House')
    const d=await f.preview()
    f.media.set(remoteName,other)
    await d.apply(new Map()).catch(()=>{})
    assert.equal(f.note.fields.Back.value,'House [sound:'+remoteName+']')
    assert.deepEqual(f.media.get(remoteName),other)
    assert.equal(f.hooks.resume,undefined)
})


test('Inline Markdown, localized aliases and different audio extensions round-trip without rewriting syntax',async t=>{
    const f=await fixture(t)
    f.put(localAudio,payload)
    f.put('audio/second.OPUS',other)
    const text='House ![дом](Audio/дом%201.mp3) ![[audio/second.OPUS|слушать]]'
    f.local(text)
    await f.apply()
    assert.equal(f.note.fields.Back.value,'House [sound:'+remoteName+'] [sound:second.OPUS]')
    f.note.fields.Back.value='Changed [sound:'+remoteName+'] [sound:second.OPUS]'
    await f.apply()
    assert.ok(f.file.text.includes(text.replace('House','Changed')))
    assert.equal((await f.preview()).preview.rows.length,0)
    assert.deepEqual(f.counts,{send:2,receive:0,fields:1})
})
test('Choosing Skip never transfers a selected attachment',async t=>{
    const f=await fixture(t)
    f.put(localAudio,payload);f.local(outgoing)
    const d=await f.preview()
    await d.apply(new Map([[id+':back','skip']]))
    assert.deepEqual(f.counts,{send:0,receive:0,fields:0})
    assert.equal(f.note.fields.Back.value,'House')
    assert.ok(f.file.text.includes(outgoing))
})
test('A profile switch after preview aborts before transferring media',async t=>{
    const f=await fixture(t)
    f.put(localAudio,payload);f.local(outgoing)
    const d=await f.preview()
    f.hooks.profile='Different profile'
    await d.apply(new Map()).catch(()=>{})
    assert.deepEqual(f.counts,{send:0,receive:0,fields:0})
    assert.equal(f.hooks.resume,undefined)
})
test('A missing local or remote audio file requires review and never empties a field',async t=>{
    const f=await fixture(t)
    f.local(outgoing)
    assert.ok((await f.preview()).preview.rows[0].issues.length)
    f.local('House')
    f.note.fields.Back.value='House [sound:missing.flac]'
    assert.ok((await f.preview()).preview.rows[0].issues.length)
    assert.deepEqual(f.counts,{send:0,receive:0,fields:0})
    assert.equal(f.note.fields.Back.value,'House [sound:missing.flac]')
})


test('Plugin unload after upload leaves the note untouched and does not reopen dialogs',async t=>{
    const f=await fixture(t)
    f.put(localAudio,payload);f.local(outgoing)
    f.hooks.afterStore=()=>{f.plugin.syncStopped=true}
    await f.apply().catch(()=>{})
    assert.equal(f.note.fields.Back.value,'House')
    assert.equal(f.hooks.resume,undefined)
    assert.equal(f.counts.send,1)
    f.hooks.afterStore=undefined
    f.plugin.syncStopped=false
    await f.apply()
    assert.equal(f.note.fields.Back.value,'House [sound:'+remoteName+']')
    assert.deepEqual(f.counts,{send:1,receive:0,fields:1})
})
test('Concurrent local replacement prevents the remote conflict choice from changing the link',async t=>{
    const f=await fixture(t)
    f.put(localAudio,payload);f.local(outgoing)
    await f.apply()
    f.media.set(remoteName,other)
    const d=await f.preview()
    f.put(localAudio,Buffer.from('third local revision'))
    await d.apply(new Map([[id+':back','anki']])).catch(()=>{})
    assert.ok(f.file.text.includes(outgoing))
    assert.equal(f.counts.receive,0)
    assert.deepEqual(f.media.get(remoteName),other)
})


test('unattended sync holds an audio unlink and manual sync opens a fresh preview even when preview is normally off', async t=>{
    const f=await fixture(t)
    f.put(localAudio,payload)
    f.local(outgoing)
    await f.apply()
    f.plugin.settings.BIDIRECTIONAL_PREVIEW=false
    f.local('House')
    assert.equal(await f.run(true),null)
    assert.equal(f.note.fields.Back.value,'House [sound:'+remoteName+']')
    const dialog = await f.run(false)
    assert.ok(dialog?.apply)
    assert.equal(f.note.fields.Back.value,'House [sound:'+remoteName+']')
    await dialog.apply(new Map())
    assert.equal(f.note.fields.Back.value,'House')
    assert.deepEqual(f.media.get(remoteName),payload)
    assert.deepEqual(f.files.get(localAudio).data,payload)
})

test('a late source replacement during storeMediaFile prevents a stale field write without relying on a vault event', async t=>{
    const f=await fixture(t)
    f.put(localAudio,payload)
    f.local(outgoing)
    const d=await f.preview()
    f.hooks.afterStore=()=>f.put(localAudio,other)
    await d.apply(new Map()).catch(()=>{})
    assert.equal(f.note.fields.Back.value,'House')
    assert.deepEqual(f.counts,{send:1,receive:0,fields:0})
    assert.deepEqual(f.files.get(localAudio).data,other)
    assert.deepEqual(f.media.get(remoteName),payload)
})

test('an occupied name that does not occur in the current Anki field cannot become its playback target', async t=>{
    const f=await fixture(t)
    f.put(localAudio,payload)
    f.local(outgoing)
    f.media.set(remoteName,other)
    f.media.set('different.mp3',payload)
    f.note.fields.Back.value='House [sound:different.mp3]'
    const d=await f.preview()
    const change=d.preview.rows[0].changes[0]
    assert.equal(change.decision,'conflict')
    assert.equal(change.audioConflict,undefined)
    assert.ok(change.anki.includes('different.mp3'))
    assert.deepEqual(f.counts,{send:0,receive:0,fields:0})
})

test('two confirmed one-way media aliases stay attached to the right recordings in both directions',async t=>{
    const {createHash}=await import('node:crypto')
    const digest=b=>createHash('sha256').update(b).digest('hex')
    const aliasFor=(path,data)=>'rudonium-media-'+digest(JSON.stringify([path,digest(data)]))+'.mp3'
    const f=await fixture(t)
    const second='B/second.mp3'
    const firstAlias=aliasFor(localAudio,payload), secondAlias=aliasFor(second,other)
    const links='![['+localAudio+']] ![['+second+']]'
    const tags='[sound:'+firstAlias+'] [sound:'+secondAlias+']'
    f.put(localAudio,payload);f.put(second,other)
    f.media.set(remoteName,other);f.media.set('second.mp3',payload)
    f.media.set(firstAlias,payload);f.media.set(secondAlias,other)
    f.local('House '+links)
    f.note.fields.Back.value='House '+tags
    const initial=await f.preview()
    assert.equal(initial.preview.rows.length,0,JSON.stringify(initial.preview.rows))
    await initial.apply(new Map())
    f.local('Updated '+links)
    const d=await f.preview()
    const field=d.preview.rows[0].changes[0]
    assert.equal(field.decision,'obsidian')
    assert.equal(field.audioRemoteNames.get(remoteName),firstAlias)
    assert.equal(field.audioRemoteNames.get('second.mp3'),secondAlias)
    await d.apply(new Map())
    assert.equal(f.note.fields.Back.value,'Updated '+tags)
    f.note.fields.Back.value='Returned '+tags
    await f.apply()
    assert.ok(f.file.text.includes('Returned '+links))
    assert.equal((await f.preview()).preview.rows.length,0)
    assert.deepEqual(f.counts,{send:0,receive:0,fields:1})
    f.local('Returned')
    await f.apply()
    assert.equal(f.note.fields.Back.value,'Returned')
    assert.equal(f.media.size,4)
    assert.deepEqual(f.media.get(remoteName),other)
    assert.deepEqual(f.media.get('second.mp3'),payload)
    assert.deepEqual(f.media.get(firstAlias),payload)
    assert.deepEqual(f.media.get(secondAlias),other)
})

test('an audio tag must still refer to the previewed recording when the surrounding text is edited',async t=>{
    const f=await fixture(t)
    f.put(localAudio,payload)
    f.local(outgoing)
    await f.apply()
    f.local(outgoing.replace('House','Updated'))
    const d=await f.preview()
    f.media.set(remoteName,other)
    await d.apply(new Map()).catch(()=>{})
    assert.equal(f.note.fields.Back.value,'House [sound:'+remoteName+']')
    assert.deepEqual(f.media.get(remoteName),other)
    assert.equal(f.counts.fields,1)
})
