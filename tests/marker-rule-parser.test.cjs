// SPDX-License-Identifier: GPL-3.0-only
'use strict'
const assert = require('node:assert/strict')
const { test } = require('node:test')
const { readFileSync } = require('node:fs')
const { load } = require('./benchmark/migration-modules.cjs')
const overlay = require('../Build/overlay-source.cjs')
const file = readFileSync(overlay.file('file.ts'), 'utf8').replace(/import \* as AnkiConnect from '.\/anki'/u, '')
const modules = load(['file', 'note', 'constants', 'marker-rule-settings', 'marker-rule-parser', 'anki-id-marker',
    'markdown-pipeline', 'card-export-diagnostics', 'duplicate-markers', 'anki-transport', 'linked-bullets', 'section-cards',
    'page-card', 'portable-parser', 'deck-routes', 'export-recovery', 'card-preview-metadata', 'bidirectional-blocks', 'bidirectional-markdown', 'page-field-insertion', 'anki'],
    { FormatConverter: class { format(s) { return s } format_note_with_frozen_fields() {} } }, { file, anki:'export {}' })
const model = ['Front','Back','Level','Example','Extra']
const labels = ['Вопрос','Ответ','Уровень','Пример','Дополнительно']
function rule(marker, format, count = 4) {
    return { marker, model:'Deutsch', format, useAnkiNames:false, fields:model.slice(0,count).map((anki,i)=>({anki, markdown:labels[i]})) }
}
const rules = [rule('@словарь','block'),rule('@лексика','table',5),rule('@лексика2','table',5)]
async function scan(text, ids = [], opts = {}) {
    const { AllFile } = (await modules).file
    const never = /(?!)()/gm
    const s = new AllFile(text, 'Слова.md', '', {custom_regexps:{},markdown_rules:rules,fields_dict:{Deutsch:model},
        template:{ fields:{}, deckName:'Слова', modelName:'',tags:[],options:{} },comment:true,id_date:true,
        EXISTING_IDS:ids,NOTE_REGEXP:never,INLINE_REGEXP:never,EMPTY_REGEXP:never,DECK_REGEXP:never,TAG_REGEXP:never,FROZEN_REGEXP:never,...opts}, {})
    s.previewCandidates = []; s.auditNoteRanges = []
    await s.scanFile()
    return s
}
const headers = '| ID Anki | Уровень | Вопрос | Ответ | Пример | Дополнительно |'
const delimiter = '| --- | :---: | --- | --- | --- | --- |'
const dataRow = '|  | A1 | eins | один | eins \\| zwei |  |'
const block = ['@словарь','Ответ: ратуша','Вопрос: Rathaus','Пример: Das Rathaus.','Уровень: A1']
test('structured table and block use independent same-model rules and write confirmed IDs at exact cell / block offsets', async () => {
    for (const eol of ['\n','\r\n']) for (const idDate of [false,true]) {
        const text = [...block,'','@лексика','',headers,delimiter,dataRow,dataRow.replace('eins','zwei'),'',
            '@лексика2',headers,delimiter,dataRow.replace('eins','drei')].join(eol)
        const s = await scan(text, [], { id_date:idDate })
        assert.deepEqual(Array.from(s.all_notes_to_add, n => n.fields.Front),['Rathaus','eins','zwei','drei'])
        assert.equal(s.all_notes_to_add[1].fields.Example,'eins | zwei')
        assert.deepEqual(Array.from(s.markerRuleIssues),[])
        s.note_ids = [710,711,712,713]; s.writeIDs()
        const dated = s.file.match(/<!--ID: 710(.*?)-->/u)[1]
        assert.equal(!!dated,idDate)
        assert(s.file.includes('Уровень: A1'+eol+'<!--ID: 710'+dated+'-->'+eol+eol+'@лексика'))
        assert(s.file.includes('<!--ID: 711'+dated.replace(' | ',' ')+'-->'))
        const markers = (await modules)['duplicate-markers'].findIdMarkers(s.file)
        assert.deepEqual(Array.from(markers, m=>m.id),[710,711,712,713])
        const again = await scan(s.file, [710,711,712,713],{ id_date:idDate })
        assert.equal(again.all_notes_to_add.length,0)
        assert.deepEqual(Array.from(again.notes_to_edit,n=>[n.identifier,n.note.fields.Front]),
            [[710,'Rathaus'],[711,'eins'],[712,'zwei'],[713,'drei']])
        assert.equal(again.markerRuleIssues.length,0)
    }
})
test('unmarked and quoted tables, inline prose, comments, fenced examples, and YAML do not create cards',async()=>{
    const table=['@лексика',headers,delimiter,dataRow]
    const text=['---','@лексика','---','слово @словарь',headers,delimiter,dataRow,'',
        '<!--',...table,'-->','','~~~md',...table,'~~~','',...block,'','```md',...table].join('\n')
    const s=await scan(text); assert.equal(s.all_notes_to_add.length,1);assert.equal(s.all_notes_to_add[0].fields.Front,'Rathaus')
})
test('invalid headers, ID loss, duplicate labels, separated block ID, and wrong cell counts only block affected records',async()=>{
    const badHeader=headers.replace('Ответ','Значение')
    const text=['@лексика',badHeader,delimiter,dataRow,'','@лексика',headers.replace('ID Anki','?'),delimiter,dataRow,'',
        ...block,'Ответ: ещё','','@лексика',headers,delimiter,'|  | лишнее |',dataRow,'',...block,'','<!--ID: 711 | 2026-12-03-->','',...block].join('\n')
    const s=await scan(text,[711]); assert.equal(s.all_notes_to_add.length,2)
    assert.equal(s.notes_to_edit.length,0); assert.equal(s.markerRuleIssues.length,5)
    assert(s.markerRuleIssues[0].russianMessage.includes('Ответ'))
    assert(s.markerRuleIssues.some(d=>d.id===711))
    s.note_ids=[720,721];s.writeIDs()
    assert(s.file.includes('Уровень: A1\n\n<!--ID: 711 | 2026-12-03-->'), 'writing unrelated new IDs must preserve malformed source for manual confirmation')
})
test('table IDs remain associated after reordering rows and columns; failed creations get no ID',async()=>{
    const text=['@лексика',headers,delimiter,dataRow,dataRow.replace('eins','zwei')].join('\n')
    const s=await scan(text,[],{id_date:false});s.note_ids=[null,864];s.writeIDs()
    const table=s.file.split('\n'),moved=[table[0],...[table[1],table[2],table[4],table[3]].map(r=>{
        const cells=r.split(/(?<!\\)\|/u);[cells[1],cells[3]]=[cells[3],cells[1]];return cells.join('|')
    })].join('\n')
    const again=await scan(moved,[864])
    assert.equal(again.notes_to_edit.length,1);assert.equal(again.notes_to_edit[0].identifier,864);assert.equal(again.notes_to_edit[0].note.fields.Front,'zwei')
    assert.equal(again.all_notes_to_add.length,1);assert.equal(again.all_notes_to_add[0].fields.Front,'eins')
})

test('normal portable pipeline maps a new row after a suspended block back to raw CRLF coordinates', async () => {
    const { parsePortableMarkdown } = (await modules)['portable-parser']
    const app = { metadataCache: {getCache: () => ({})}, vault:{getName:()=>'Vault'} }
    const empty = await scan('')
    const data = {...empty.data, folder_decks:{}, folder_tags:{}, vault_name:'Vault', export_rules:[]}
    const text = [...block,'SUSPEND','<!--ID: 800 | 2026-12-03-->','','@лексика',headers,delimiter,dataRow,
        '',...block,'<!--ID: incorrect-->','',...block].join('\r\n')
    const scanned = await parsePortableMarkdown(app,data,{path:'a.md'},text,[800],{audit:true,bullets:[]})
    assert.equal(scanned.all_notes_to_add.length,2)
    assert.equal(scanned.notes_to_edit[0].identifier,800)
    assert.equal(scanned.markerRuleIssues[0].line,text.split('\r\n').indexOf('<!--ID: incorrect-->')+1)
    assert.equal(scanned.original_file.slice(scanned.markerRuleIssues[0].start,scanned.markerRuleIssues[0].end),'<!--ID: incorrect-->')
    scanned.note_ids=[801,802]
    scanned.writeIDs()
    assert(scanned.file.includes('SUSPEND\r\n<!--ID: 800 | 2026-12-03-->'))
    assert(scanned.file.includes('<!--ID: 801 '))
    assert(scanned.file.endsWith('-->'))
    assert.deepEqual(Array.from((await modules)['duplicate-markers'].findIdMarkers(scanned.file), m=>m.id),[800,801,802])
})

test('enabling dates after linked table rows exist updates only the ID cell, with/without an outer pipe, and preserves earlier dates',async()=>{
    const api=await modules
    const index=text=>api['duplicate-markers'].findIdMarkers(text)
    const {dateLinkedMarkers}=api['anki-id-marker']
    for (const outer of [true,false]) for (const idFirst of [true,false]) {
        const header=['ID Anki','Уровень','Вопрос','Ответ','Пример','Дополнительно']
        const values=['<!--ID: 900-->','A1','eins','один','Eins.','extra']
        const render=cells=>(outer?'| ':'')+cells.join(' | ')+(outer?' |':'')
        if(!idFirst){header.push(header.shift());values.push(values.shift())}
        const linked=['@лексика',render(header),render(header.map(()=> '---')),render(values)].join('\n')
        const s=await scan(linked,[900],{id_date:true})
        assert.equal(s.notes_to_edit.length,1,linked)
        const ids=new Set([900])
        const dates=dateLinkedMarkers(linked,index(linked),ids,'2026-12-11',undefined,s.markerTableIds)
        assert.equal(dates,linked.replace('<!--ID: 900-->','<!--ID: 900 2026-12-11-->'))
        assert.equal(dateLinkedMarkers(dates,index(dates),ids,'2026-12-12',undefined,s.markerTableIds),dates)
        const again=await scan(dates,[900]);assert.equal(again.markerRuleIssues.length,0);assert.equal(again.notes_to_edit[0].identifier,900)
    }
})
