// SPDX-License-Identifier: GPL-3.0-only
// The audit is read-only. Only a separate, explicit action can create a missing file.
import type { App } from 'obsidian'
import type MyPlugin from '../main'
import type { UiText } from './interface-language'
import type { AuditAttachmentIssue } from './audit-attachment-check'
import { audioLimit, audioName, audioFolder, audioExtensions, isAudioFile } from './audio-utils'
import { audioRefs, safePath, safeName } from './audio-field'
import { readAnkiMediaBytes } from './media-sync'
import { remotePlayer } from './audio-ui'
import { imageHash } from './image-optimizer'
import { requireExpectedAnkiProfile } from './anki-profile'
import { withFastScanReadLock } from './scan-state'
import { confirmDialog } from './dialog-confirmation'
import { recordSyncChanges } from './sync-change-history'
import { requireSettledZipImport } from './zip-import-guard'

export async function saveMissingAudio(app: App, path: string, bytes: ArrayBuffer, verify: () => Promise<void>): Promise<void> {
    if (!safePath(path) || !isAudioFile(path) || !bytes.byteLength || bytes.byteLength > audioLimit) throw new Error('Invalid attachment.')
    const parts=path.split('/')
    const expected=await imageHash(bytes)
    for (let i=1;i<parts.length;i++) {
        const name = parts.slice(0,i).join('/')
        const existing=app.vault.getAbstractFileByPath(name)
        if(existing && 'extension' in existing) throw new Error('Invalid destination.')
        if(!existing) {
            await verify()
            await app.vault.createFolder(name)
        }
    }
    await verify()
    if (await app.vault.adapter.exists(path) || app.vault.getAbstractFileByPath(path)) throw new Error('Destination occupied.')
    // Obsidian createBinary refuses to replace an existing vault file.
    await verify()
    const file=await app.vault.createBinary(path, bytes)
    if (file.path!==path || await imageHash(await app.vault.readBinary(file))!==expected) throw new Error('Check the local copy.')
}

export function attachAudioRecovery(parent:HTMLElement, plugin:MyPlugin, issue:AuditAttachmentIssue, profile:string,
    remote: string | undefined, t:UiText, signal:AbortSignal, canWrite:boolean, active:()=>boolean) {
    const link=issue.name
    const note=issue.sources[0]
    const app=plugin.app
    if (!note || !safePath(link) || !isAudioFile(link)) return
    const folder=plugin.settings.AUDIO_IMPORT_FOLDER || audioFolder
    const path=link.includes('/')?link:folder+'/'+link
    if(!safePath(path))return
    const controls=parent.createDiv({cls:'rudonium-audio-recovery'})
    if(remote && safeName(remote))remotePlayer(controls,remote,profile,signal,t)
    if(!canWrite)return
    const info=parent.createDiv({attr:{role:'status'},cls:'rudonium-audit-note'})
    const restored=t('File restored. Run the audit again.','Файл восстановлен. Повторите аудит.')
    const failed=t('The file, source or profile may have changed. Check the path and run the audit again.',
        'Не удалось подтвердить восстановление. Проверьте путь, профиль и повторите аудит.')
    let busy=false
    const restore=async (chosen?:File)=>{
        if(busy || !active() || signal.aborted)return
        busy=true
        const current=async()=>{
            if (!active() || signal.aborted || (plugin.settings.AUDIO_IMPORT_FOLDER||audioFolder)!==folder ||
                (!chosen && plugin.settings.AUDIO_FROM_ANKI===false)) throw Error()
            await requireExpectedAnkiProfile(plugin,profile,signal)
            const file=app.vault.getFileByPath(note)
            if(!file || file.path!==note || app.metadataCache.getFirstLinkpathDest(link,note))throw Error()
            if(!audioRefs(await app.vault.read(file)).some(r=>r.path===link) || !active() || signal.aborted) throw Error()
        }
        try {
            if(chosen && (!isAudioFile(chosen.name) || chosen.size>audioLimit ||
                chosen.name.split('.').pop()?.toLowerCase()!==audioName(link).split('.').pop()?.toLowerCase())) {
                info.setText(t('Select a file of the same format, up to 32 MiB.','Укажите файл того же формата размером до 32 МиБ.'))
                return
            }
            const origin=chosen?.name??('Anki · '+remote)
            if(!await confirmDialog(app,t,{
                title:t('Restore audio?','Восстановить аудио?'),
                message:origin+' → '+path+'\n'+t('Create a missing file in the vault. The note will not be edited.',
                    'В хранилище будет создан отсутствующий файл. Текст заметки сохранится.'),
                accept:t('Restore','Восстановить'),cancel:t('Cancel','Отмена'),signal
            }))return
            await withFastScanReadLock(plugin,async()=>{
                await requireSettledZipImport(plugin)
                await current()
                const bytes=chosen?await chosen.arrayBuffer():await readAnkiMediaBytes(remote!,signal,audioLimit)
                if(!bytes)throw Error()
                await saveMissingAudio(app,path,bytes,current)
            })
            controls.empty()
            info.setText(restored)
            await recordSyncChanges(plugin,[{mode:plugin.settings.BIDIRECTIONAL_SYNC?'two-way':'one-way',action:'media',
                direction:chosen?'local':'to-obsidian',path:note,profile,audioPath:path,title:audioName(path),detail:restored}])
        } catch { if(!signal.aborted)info.setText(failed) }
        finally { busy=false }
    }
    if (remote && safeName(remote) && plugin.settings.AUDIO_FROM_ANKI!==false) {
        controls.createEl('button',{text:t('Restore from Anki…','Восстановить из Anki…')}).onclick=()=>void restore()
    }
    const pick=controls.createEl('input',{attr:{type:'file',accept:audioExtensions.join(',')}})
    pick.hidden=true
    pick.onchange=()=>{
        const file=pick.files?.[0]
        pick.value='' // Allow another attempt with the same file after cancellation.
        if(file)void restore(file)
    }
    controls.createEl('button',{text:t('Choose file…','Указать файл…')}).onclick=()=>pick.click()
}

