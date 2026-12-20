// SPDX-License-Identifier: GPL-3.0-only
import { FuzzySuggestModal, Notice, Setting, TFolder } from 'obsidian'
import type MyPlugin from '../main'
import { audioExtensions, audioFolder } from './audio-utils'
import { safePath } from './audio-field'
import { uiFor, uiDiagnostic } from './interface-language'
import { savePluginDataInOrder } from './fast-scan'

export function installAudioSettings(panel: HTMLElement, plugin: MyPlugin): void {
    const t = uiFor(plugin.settings)
    panel.classList.add('rudonium-compact-panel')
    const save = async (delta: Partial<MyPlugin['settings']>) => {
        await savePluginDataInOrder(plugin, async () => {
            const settings = { ...plugin.settings, ...delta }
            await plugin.saveData({ settings, 'Added Media':plugin.added_media, 'File Hashes':plugin.file_hashes, fields_dict:plugin.fields_dict })
            Object.assign(plugin.settings, delta)
        })
    }
    const option = (key: 'AUDIO_TO_ANKI' | 'AUDIO_FROM_ANKI', title: string) => {
        new Setting(panel).setName(title).addToggle(toggle => toggle.setValue(plugin.settings[key] !== false).onChange(async value => {
            toggle.setDisabled(true)
            try { await save({ [key]:value }) }
            catch (err) { toggle.setValue(plugin.settings[key] !== false); new Notice(uiDiagnostic(err,t)) }
            finally { toggle.setDisabled(false) }
        }))
    }
    option('AUDIO_TO_ANKI',t('Send audio to Anki','Передавать аудио в Anki'))
    option('AUDIO_FROM_ANKI',t('Receive audio from Anki','Получать аудио из Anki'))
    const current = () => plugin.settings.AUDIO_IMPORT_FOLDER || audioFolder
    let field: HTMLInputElement
    const commit = async () => {
        const path = field.value.trim().replace(/\/+$/u,'') || audioFolder
        field.value = current()
        if (path === current()) return
        const occupied = plugin.app.vault.getAbstractFileByPath(path)
        if (!safePath(path) || (occupied && !(occupied instanceof TFolder))) {
            new Notice(t('Choose a folder inside the vault.', 'Выберите папку внутри хранилища.'))
            return
        }
        try { await save({ AUDIO_IMPORT_FOLDER:path }); field.value = current() }
        catch (err) { field.value = current(); new Notice(uiDiagnostic(err,t)) }
    }
    class Pick extends FuzzySuggestModal<TFolder> {
        getItems() { return plugin.app.vault.getAllLoadedFiles().filter((f):f is TFolder => f instanceof TFolder && safePath(f.path)) }
        getItemText(f:TFolder) { return f.path }
        onChooseItem(f:TFolder) { field.value=f.path; void commit() }
    }
    new Setting(panel).setName(t('Folder for new files from Anki','Папка для файлов из Anki'))
        .addText(input => {
            input.setValue(current())
            field = input.inputEl
            field.addEventListener('change', () => void commit())
            field.addEventListener('keydown', e => { if (e.key === 'Enter') field.blur() })
        }).addExtraButton(button => button.setIcon('folder-open').setTooltip(t('Choose folder','Выбрать папку'))
            .onClick(()=>new Pick(plugin.app).open()))
    const options = panel.createEl('details',{ cls:'rudonium-audio-formats' })
    options.createEl('summary',{ text:t('Audio formats','Форматы аудио') })
    options.createEl('p',{ text: audioExtensions.map(e=>e.slice(1).toUpperCase()).join(', ') })
    options.createEl('small',{ text:t('Playback depends on your device. Two-way transfer supports files up to 32 MiB.',
        'Воспроизведение зависит от устройства. Для двустороннего обмена размер файла ограничен 32 МиБ.') })
    panel.createDiv({cls:'rudonium-audio-hint',text:t('Removing a link keeps the audio file.', 'При удалении ссылки аудиофайл сохранится.')})
}

