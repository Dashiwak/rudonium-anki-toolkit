// SPDX-License-Identifier: GPL-3.0-only
/** Local playback and Markdown editing. Never assign a URL from a note or an Anki template
 * to a player. Only the host's resource URL for a resolved vault file is allowed. */
import { FuzzySuggestModal, Notice, setIcon } from 'obsidian'
import type { App, CachedMetadata, TFile } from 'obsidian'
import type { UiText } from './interface-language'
import { isAudioFile, safeAudioPath, audioRefs, type AudioEmbed } from './audio-utils'
import { readDelimitedRule, formattedWizardSample } from './delimited-rule'
import type { DelimitedFormat } from './delimited-rule'
import { regexpTemplates } from './card-format-presets'

export type SoundRef = AudioEmbed
function localAudio(link: string): boolean {
    return isAudioFile(link) && safeAudioPath(link)
}

export function editorSounds(value: string): SoundRef[] {
    return audioRefs(value)
}

function attachment(app: App, source: string, link: string) {
    if (!localAudio(link)) return
    const f = link.includes('/') ? app.vault.getFileByPath?.(link) ?? app.metadataCache.getFirstLinkpathDest(link,source) :
        app.metadataCache.getFirstLinkpathDest(link,source) ?? app.vault.getFileByPath?.(link)
    if (f && localAudio(f.path) && (!link.includes('/') || f.path === link || f.path.endsWith('/' + link))) return f
}

export function stopVaultAudio(parent: HTMLElement): void {
    for (const media of parent.querySelectorAll?.<HTMLAudioElement>('audio.rudonium-audio-native') ?? []) {
        media.pause()
        media.removeAttribute('src')
        media.load()
    }
}

export function renderVaultAudio(parent: HTMLElement, app: App, source: string, link: string, t: UiText): HTMLAudioElement | undefined {
    const file = attachment(app, source, link)
    if (!file) {
        parent.createEl('small', {cls:'rudonium-text-warning', text:t('Audio not found','Аудиофайл не найден') + ' · ' + link})
        return
    }
    const audio = parent.createEl('audio',{cls:'rudonium-audio-native',attr:{'aria-label':t('Play','Воспроизвести')+' '+file.name}})
    audio.controls = true
    audio.preload = 'none'
    audio.onplay = () => {
        for (const other of audio.closest('.modal-content')?.querySelectorAll<HTMLAudioElement>('audio.rudonium-audio-native') ?? []) {
            if (other !== audio) other.pause()
        }
    }
    audio.onerror = () => {
        if (!audio.hasAttribute('src')) return
        audio.onerror = null
        parent.createEl('small',{cls:'rudonium-text-warning',text:t('Audio playback unavailable', 'Не удалось воспроизвести аудио') + ' · ' + file.name})
    }
    audio.src = app.vault.getResourcePath(file)
    return audio
}

/** Use the exact source spelling and change only the selected occurrence, even for repeats. */
export function editSound(value:string, ref?: SoundRef, file?:string) {
    if (file !== undefined && !localAudio(file)) return
    const embed = file ? '![[' + file + ']]' : ''
    if (!ref) return value + (value && !/\s$/u.test(value) && embed ? ' ' : '') + embed
    if (value.slice(ref.start,ref.end) !== ref.original) return
    const before = value.slice(0,ref.start), after = value.slice(ref.end)
    if (file && ref.original.startsWith('![[')) {
        const alias=ref.original.indexOf('|')
        if (alias!==-1) return before+'![['+file+ref.original.slice(alias)+after
    } else if (file) {
        const close=ref.original.indexOf('](')
        if (close<0) return
        const url=file.split('/').map(segment=>encodeURIComponent(segment).replaceAll('(','%28').replaceAll(')','%29')).join('/')
        return before+ref.original.slice(0,close+2)+url+')'+after
    }
    if (!file && !after.trim()) return before.trimEnd() + after
    return before + embed + after
}

/** The modal owns the picker and validates file identity and revision just before the editor write. */
export class DraftAudio {
    private chosen = new Map<string,{file:TFile;mtime:number;size:number}>()
    private picker?: FuzzySuggestModal<TFile>
    constructor(private readonly app:App, private readonly path:string, private readonly t: UiText, private readonly signal:AbortSignal) {
        signal.addEventListener('abort',()=>this.picker?.close(),{once:true})
    }
    private choose(value:string, ref:SoundRef|undefined, apply:(next:string)=>void) {
        const {t,app,signal}=this
        const write = (file:TFile) => {
            if (signal.aborted) return
            const next=editSound(value,ref,file.path)
            if (next===undefined || attachment(app,this.path,file.path)!==file) {
                new Notice(t('Choose a local audio file with a valid Markdown path.', 'Выберите аудиофайл с допустимым путём в хранилище.'))
                return
            }
            this.chosen.set(file.path,{file,mtime:file.stat.mtime,size:file.stat.size})
            apply(next)
        }
        class PickSound extends FuzzySuggestModal<TFile> {
            getItems() {return this.app.vault.getFiles().filter(f=>localAudio(f.path))}
            getItemText(item:TFile) {return item.path}
            onChooseItem(item:TFile) {write(item)}
        }
        this.picker=new PickSound(app)
        this.picker.setPlaceholder(t('Choose audio in the vault…','Выберите аудио в хранилище…'))
        this.picker.open()
    }
    check(value:string) {
        const paths=new Set(editorSounds(value).map(ref=>ref.link))
        for (const [link,entry] of this.chosen) {
            if (!paths.has(link)) continue
            const f=attachment(this.app,this.path,link)
            if (!f || f!==entry.file || f.path!==link || f.stat.mtime!==entry.mtime || f.stat.size!==entry.size)
                throw new Error(this.t('Audio changed. Select the file again.', 'Аудиофайл изменился. Выберите его заново.'))
        }
    }
    attach(header:HTMLElement, body:HTMLElement, read:()=>string, write:(v:string)=>void) {
        const {t}=this
        const label=t('Audio','Аудио')
        const add=header.createEl('button',{cls:'rudonium-audio-action',attr:{type:'button','aria-label':t('Attach audio','Прикрепить аудио')}})
        setIcon(add.createSpan(),'music')
        add.createSpan({text:label})
        const pick=(value:string,ref?:SoundRef)=>this.choose(value,ref,next=>{
            if (read()===value && !this.signal.aborted) write(next)
        })
        add.onclick=()=>pick(read())
        const render=()=>{
            stopVaultAudio(body)
            body.empty()
            const value=read()
            for (const ref of editorSounds(value)) {
                const panel=body.createDiv({cls:'rudonium-audio-attachment'})
                const head=panel.createDiv({cls:'rudonium-study-line'})
                head.createSpan({text:ref.link.split('/').pop(),cls:'rudonium-audio-name',attr:{'aria-label':ref.link}})
                head.createEl('button',{text:t('Replace','Заменить'),cls:'rudonium-audio-action',attr:{type:'button'}}).onclick=()=>pick(value,ref)
                const remove=head.createEl('button',{cls:'rudonium-audio-action',attr:{type:'button','aria-label':
                    t('Remove link only','Убрать только ссылку')+' · '+ref.link}})
                setIcon(remove,'x')
                remove.onclick=()=>{
                    if (this.signal.aborted || value!==read()) return
                    const next=editSound(value,ref)
                    if (next!==undefined) write(next)
                }
                renderVaultAudio(panel,this.app,this.path,ref.link,t)
            }
        }
        return render
    }
    preview(parent: HTMLElement, raw:string) {
        let start=0
        for (const ref of editorSounds(raw)) {
            if (ref.start>start) parent.createSpan({text:raw.slice(start,ref.start)})
            renderVaultAudio(parent,this.app,this.path,ref.link,this.t)
            start=ref.end
        }
        if (raw.length>start) parent.createSpan({text:raw.slice(start)})
    }
}

/** Add cache entries for newly inserted audio before the preview parser sees the unsaved line. */
export function supplyAudioEmbeds(metadata:CachedMetadata, source:string, at:number, line:string) {
    const refs=editorSounds(line)
    if (!refs.length) return
    const head=source.slice(0,at)
    const row=head.split('\n').length-1, col=head.length-head.lastIndexOf('\n')-1
    const pos=(n:number)=>({offset:at+n,line:row,col:col+n})
    const embeds=(metadata.embeds ?? []).filter(e=>!e.position || e.position.start.offset<at || e.position.start.offset>=at+line.length || !isAudioFile(e.link))
    metadata.embeds=embeds.concat(refs.map(r=>({original:r.original,link:r.link,displayText:r.link.split('/').pop(),
        position:{start:pos(r.start),end:pos(r.end)}})))
}

/** One compatible custom model: three authored fields with Audio in position three.
 * Only regenerate known single-line expressions. Never execute arbitrary user regexps in the modal. */
export interface AudioRule {
    kind:'audio-field'
    expression:string
    fields:string[]
    layout?:DelimitedFormat
}
export function audioRule(expression:string,fields:string[]|undefined):AudioRule|undefined {
    if (!fields || fields.length!==3 || !/^audio$/iu.test(fields[2]) || !expression) return
    const layout=readDelimitedRule(expression)
    if (layout?.count===3 && !layout.multiline || regexpTemplates.some(p=>p.id==='tsv-triple' && p.expression===expression))
        return {kind:'audio-field',expression,fields,layout}
}
export function readAudioRow(rule:AudioRule, value:string): [string,string,string]|undefined {
    if (value.length>16384 || /[\r\n]|<!--|-->|%%|(?:^|\s)ID:\s*\d+/iu.test(value)) return
    const m=new RegExp(rule.expression,'u').exec(value)
    if (m && m[0]===value && m.length===4) return [m[1],m[2],m[3]]
}
export function formatAudioRow(rule:AudioRule, values:string[], original?:string):string {
    const invalidRow = () => new Error('Check the three fields and separators. / Проверьте три поля и разделители.')
    const m=original ? new RegExp(rule.expression,'du').exec(original) : undefined
    let line=rule.layout ? formattedWizardSample(rule.layout,values) : values.join('\t')
    if (original && m && m.indices) {
        line=original
        for (let i=3;i>0;i--) {
            const span: unknown = m.indices[i]
            if (!Array.isArray(span) || typeof span[0] !== 'number' || typeof span[1] !== 'number')
                throw invalidRow()
            line=line.slice(0,span[0])+values[i-1]+line.slice(span[1])
        }
    }
    const round=readAudioRow(rule,line)
    if (!round || values.length!==3 || round.some((v,i)=>v!==values[i]))
        throw invalidRow()
    return line
}
