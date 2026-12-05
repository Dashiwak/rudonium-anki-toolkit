// SPDX-License-Identifier: GPL-3.0-only
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { createHash } = require('node:crypto')
const { load } = require('./benchmark/migration-modules.cjs')

const id = 1775366306156, card = id + 1, model = 'EnDic26'
const path = '3 Sources/BBC/2603/bbc2026_03_25+.md'
const oldLink = '<br><a href="obsidian://open?vault=Vault&amp;file=' + encodeURIComponent(path) + '" class="obsidian-link">Obsidian</a>'
const text = ['### IN EARLY **TRADING**', '!--', model, '-FW: IN EARLY **TRADING**', '-NW: в начале торгов',
    '-L: ссылка', 'ID: ' + id, '!--- 2026_03_25', '[внешний текст](outside.md)'].join('\n')
const syntax = { 'Begin Note':'!--', 'End Note':'!---', 'Begin Inline Note':'STARTI', 'End Inline Note':'ENDI',
    'Delete Note Line':'DELETE', 'Target Deck Line':'TARGET DECK', 'File Tags Line':'FILE TAGS', 'Frozen Fields Line':'FROZEN' }
const fieldNames = ['-FW', '-NW', '-L', 'File', 'Context']

async function fixture() {
    let row
    const modules = await load(['setting-to-data', 'portable-parser', 'file', 'format', 'constants', 'note',
        'card-export-diagnostics', 'duplicate-markers', 'anki-id-marker', 'markdown-pipeline', 'linked-bullets',
        'suspend-marker', 'page-card', 'export-recovery', 'anki-delta', 'anki-card-impact', 'anki-field-value', 'oneway-history',
        'anki-transport', 'card-preview-metadata', 'deck-routes', 'archived-card', 'custom-regexp-worker', 'export-rules',
        'bidirectional-blocks', 'card-source-links', 'card-source-link-fields', 'anki', 'sync-audit', 'anki-study-state', 'audit-card-status'], {
        activeExportRules: () => [], Md5: { hashStr: value => createHash('md5').update(value).digest('hex') },
        renderAnkiMarkdown: value => value.trim().replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>'),
        update: (id, fields) => ({action:'updateNoteFields',params:{note:{id,fields}}}),
        transport: async (action, params) => {
            if (action === 'deckNamesAndIds') return { [model]:1 }
            if (action === 'getDeckConfig') return { dyn:0 }
            if (action === 'getDecks') return { [model]:[card] }
            if (action === 'findCards') return [card]
            if (action === 'cardsToNotes' || action === 'findNotes') return [id]
            if (action === 'cardsInfo') return [{ cardId:card, note:id, deckName:model }]
            if (action === 'notesInfo') return [row]
            throw Error(action)
        },
    }, {anki: "import { update, transport } from './host'; export const updateNoteFields = update; export const invoke = transport;"})
    const app = { vault:{getName:()=>'Vault'}, metadataCache:{getCache:()=>({
        headings:[{level:3,heading:'IN EARLY **TRADING**',position:{start:{offset:0}}}],
    })} }
    const parse = async (options = {}) => {
        const { block = text, link = 'File', context = 'Context', enabled = true } = options
        const data = await modules['setting-to-data'].settingToData(app, {Syntax:syntax, Defaults:{
            Deck:model,Tag:'','Add File Link':enabled,'Add Context':enabled}, FOLDER_DECKS:{}, FOLDER_TAGS:{},
            CUSTOM_REGEXPS:{}, FILE_LINK_FIELDS:{[model]:link}, CONTEXT_FIELDS:{[model]:context}}, {[model]:fieldNames}, [id])
        const file = {path,stat:{ctime:1,mtime:1,size:Buffer.byteLength(block)}}
        const parsed = await modules['portable-parser'].parsePortableMarkdown(app,data,file,block,[id],{audit:true,syntax})
        const [edit] = parsed.notes_to_edit
        if (!edit) return parsed.all_notes_to_add[0]
        return {id,path,fields:edit.note.fields,tags:[],modelName:model,deck:model,sourceFields:parsed.linkedSourceFields.get(id)}
    }
    const audit = async source => {
        const result = await modules['sync-audit'].runSyncAudit({vaultName:'Vault',deck:model,exportTag:'',filesScanned:1,
            sources:[{id,path,line:2,assignedDeck:model,expected:source}]})
        assert.equal(result.ankiInventoryComplete,true, result.ankiErrors.join('\n'))
        assert.equal(result.counts.comparedIds,1, result.ankiErrors.join('\n'))
        return Array.from(result.differences, entry => Array.from(entry.fields, f => [f.name,f.expected,f.actual])).flat()
    }
    const plan = async (source, history) => {
        const receipts = [], conflicts = [], errors = []
        const changes = await modules['anki-delta'].prepareExistingNoteChanges([source], (_p,error)=>errors.push(error),
            new Map([[id,row]]), undefined, {history, allowDeckMoves:false, capture:r=>receipts.push(r), onFieldConflict:c=>conflicts.push(c.name)})
        return {changes:Array.from(changes.values()).flat().map(r=>({...r.params.note.fields})),receipts,conflicts,errors}
    }
    const setActual = fields => {
        row = {noteId:id,modelName:model,tags:[],cards:[card],
            fields:Object.fromEntries(Object.entries(fields).map(([name,value],order)=>[name,{value,order}]))}
    }
    return {parse,plan,audit,setActual, history:await modules['oneway-history'].OneWayHistory.open({exists:async()=>false},'sync','Default')}
}

test('migrated EnDic26 service fields stay out of audit, preview and first export; the dated end closes the source', async () => {
    const {parse,plan,audit,setActual,history} = await fixture()
    const source = await parse()
    assert.deepEqual([...source.sourceFields.authored],[])
    assert.match(source.fields.File,/obsidian:\/\/anki-card\?/)
    assert.equal(source.fields.Context,path+' > IN EARLY **TRADING**')
    assert.ok(Object.values(source.fields).every(value=>!value.includes('outside.md')))
    const actual = {...source.fields,File:oldLink,Context:source.fields.Context.replace(' > ',' &gt; ')}
    setActual(actual)
    assert.deepEqual(await audit(source),[])
    for (let pass=0; pass<2; pass++) {
        const result=await plan(source,history)
        assert.deepEqual([result.changes,result.errors,result.conflicts],[[],[],[]])
        history.apply(result.receipts)
    }
    const fresh = await parse({block:text.replace('ID: '+id+'\n','')})
    assert.match(fresh.fields.File, /obsidian:\/\/open\?/)
    assert.equal(fresh.fields.Context, source.fields.Context)
    // A confirmed change to generated heading context still belongs to the exporter.
    const renamed = {...source, fields:{...source.fields, Context:path+' > Changed heading'},
        sourceFields:{...source.sourceFields,suffixes:{...source.sourceFields.suffixes,Context:path+' > Changed heading'}}}
    assert.deepEqual((await plan(renamed,history)).changes,[{Context:path+' > Changed heading'}])
    const edited = await parse({block:text.replace('в начале торгов','изменение ответа')})
    delete actual.File
    actual.Context = 'prior plugin context'
    setActual(actual)
    assert.deepEqual(await audit(edited),[['-NW','изменение ответа','в начале торгов']])
    const result = await plan(edited,history)
    assert.deepEqual([result.changes,result.errors,result.conflicts],[[{'-NW':'изменение ответа'}],[],[]])
    const disabled = await parse({enabled:false})
    assert.equal(disabled.fields.Context,'')
    assert.deepEqual(await audit(disabled),[])
})

test('mixed source fields preserve authored changes and the old link; model field names alone confer no exemption', async () => {
    const {parse,plan,audit,setActual,history} = await fixture()
    const source = await parse({ link:'-FW', context:'-FW' })
    assert.deepEqual([...source.sourceFields.authored],['-FW'])
    const body = 'IN EARLY <strong>TRADING</strong>'
    const suffix = path + ' &gt; IN EARLY **TRADING**' + oldLink
    setActual({...source.fields, '-FW':body+suffix})
    assert.deepEqual(await audit(source),[])
    const initial = await plan(source,history)
    assert.deepEqual([initial.changes,initial.errors,initial.conflicts],[[],[],[]])
    history.apply(initial.receipts)
    const edited = await parse({link:'-FW',context:'-FW',enabled:false,block:text.replace('-FW: IN EARLY **TRADING**','-FW: revised')})
    assert.deepEqual(await audit(edited),[['-FW','revised',body]])
    const result = await plan(edited,history)
    assert.deepEqual([result.changes,result.errors],[[{'-FW':'revised'+suffix}],[]])
    const explicit = await parse({block:text.replace('ID: ','File: My annotation\nID: ')})
    setActual({...explicit.fields,File:'Other annotation'+oldLink})
    assert.deepEqual(await audit(explicit),[['File','My annotation','Other annotation']])
    assert.deepEqual((await plan(explicit)).changes,[{File:'My annotation'+oldLink}])
    const inline = await parse({block:'STARTI [EnDic26] -FW: A -NW: B File: <!--ID: '+id+'--> ENDI'})
    assert.deepEqual([...inline.sourceFields.authored], ['File'])
    setActual({...inline.fields,File:'Manually added prefix'+oldLink})
    assert.deepEqual(await audit(inline),[['File','','Manually added prefix']])
    assert.deepEqual((await plan(inline)).changes,[{File:oldLink}])
    const manual = await parse({link:'-L',context:'-L',block:text.replace('ID: ','File: My annotation\nContext: Explanation\nID: ')})
    setActual({...manual.fields,File:'Other annotation',Context:'Other explanation'})
    assert.deepEqual(await audit(manual),[['File','My annotation','Other annotation'],['Context','Explanation','Other explanation']])
    assert.deepEqual((await plan(manual)).changes,[{File:'My annotation',Context:'Explanation'}])
})
