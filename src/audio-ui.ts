// SPDX-License-Identifier: GPL-3.0-only
import type { App } from 'obsidian'
import type { UiText } from './interface-language'
import type { BidirectionalPreviewChange as Change, BidirectionalChoice } from './bidirectional-ui'
import { audioRefs, removedAudioNames, safeName } from './audio-field'
import { audioLimit } from './audio-utils'
import { checkPinnedAnkiProfile } from './anki-profile'
import { renderVaultAudio } from './audio-editor'
import { readAnkiMediaBytes } from './media-sync'

export function remotePlayer(parent: HTMLElement, name: string, profile: string, signal: AbortSignal, t: UiText): void {
    if (!profile || !safeName(name)) return
    const load = parent.createEl('button',{ text:t('Listen in Anki', 'Прослушать из Anki'),attr:{type:'button'} })
    load.onclick = async () => {
        if (signal.aborted || load.disabled) return
        load.disabled=true
        try {
            await checkPinnedAnkiProfile(profile,signal)
            const data = await readAnkiMediaBytes(name,signal,audioLimit)
            if (!data?.byteLength) throw Error()
            await checkPinnedAnkiProfile(profile,signal)
            if (signal.aborted || !parent.isConnected) return
            const player = parent.createEl('audio',{cls:'rudonium-audio-native',attr:{'aria-label':'Anki · '+name}})
            const ext = name.split('.').pop()!.toLowerCase()
            const types: Record<string,string> = {mp3:'mpeg',m4a:'mp4',oga:'ogg',opus:'ogg',wma:'x-ms-wma'}
            const url=URL.createObjectURL(new Blob([data],{type:'audio/'+(types[ext]||ext)}))
            const release=()=>{player.pause();player.removeAttribute('src');URL.revokeObjectURL(url)}
            signal.addEventListener('abort',release,{once:true})
            player.onplay=()=>{for(const sound of Array.from(parent.closest('.modal-content')?.querySelectorAll('audio.rudonium-audio-native')??[])) {
                if (sound !== player) (sound as HTMLAudioElement).pause()
            }}
            player.onerror=()=>{
                player.onerror=null
                if(!signal.aborted) parent.createEl('small',{text:t('Playback unavailable on this device.','Устройство не поддерживает воспроизведение.')})
                release()
            }
            player.controls=true
            player.src=url
            load.remove()
            void player.play().catch(()=>{ /* The browser may require a second gesture. Native controls remain. */ })
        } catch {
            if (!signal.aborted) { load.setText(t('Could not load. Retry','Не удалось загрузить. Повторить'));load.disabled=false }
        }
    }
}

export function previewAudio(parent: HTMLElement, app:App, source:string, change:Change, profile:string, signal:AbortSignal, t:UiText): void {
    const conflict = change.audioConflict
    const local=audioRefs(change.obsidian), remote=audioRefs(change.anki)
    if (!conflict && !local.length && !remote.length) return
    const line=parent.createDiv({cls:'rudonium-audio-preview'})
    const seen = new Set<string>()
    const add=(side:string, path:string, anki:boolean)=>{
        if(seen.has(side+'\n'+path))return
        seen.add(side+'\n'+path)
        const box=line.createDiv()
        box.createEl('small',{text:side+' · '+path})
        if(anki) remotePlayer(box,path,profile,signal,t)
        else renderVaultAudio(box,app,source,path,t)
    }
    for (const ref of local) add('Obsidian', ref.name === conflict?.remoteName ? conflict.localPath : ref.path, false)
    for (const ref of remote) add('Anki', change.audioRemoteNames?.get(ref.name) ?? ref.name, true)
    if (conflict) {
        parent.createDiv({cls:'rudonium-audio-hint',text:t('Choose which version to link. Original files will be kept.',
            'Выберите версию для ссылки. Оба исходных файла сохранятся.')})
    }
}

export function audioAction(change:Change, choice:BidirectionalChoice|undefined, t:UiText):string {
    if (change.audioConflict) return t('Two audio versions','Две версии аудио')
    const from = audioRefs(change.obsidian), to=audioRefs(change.anki)
    const source=choice??change.decision
    if ((!from.length&&!to.length)||source==='skip') return ''
    if (source==='merge'||source==='conflict')return t('Audio','Аудио')
    const [before,after]=source==='obsidian'?[to,from]:[from,to]
    if (removedAudio(change,choice).length) {
        return after.some(x=>!before.some(y=>y.name===x.name))?t('Replace audio','Заменить аудио'):t('Unlink audio','Убрать ссылку')
    }
    if(after.length>before.length)return source==='obsidian'?t('Add audio','Добавить аудио'):t('Receive audio','Получить аудио')
    return ''
}

export function removedAudio(change:Change, choice:BidirectionalChoice|undefined):string[]{
    const from=choice??change.decision
    if (from==='skip'||from==='conflict'||change.audioConflict) return []
    if (from === 'merge') return [...new Set([...removedAudioNames(change.obsidian,change.merged??''),
        ...removedAudioNames(change.anki,change.merged??'')])]
    return from === 'anki' ? removedAudioNames(change.obsidian,change.anki) : removedAudioNames(change.anki,change.obsidian)
}
