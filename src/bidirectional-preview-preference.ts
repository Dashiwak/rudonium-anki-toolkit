// SPDX-License-Identifier: GPL-3.0-only
/**
 * Создаёт переключатель предпросмотра с общим сохранённым значением. Подключайте его при изменении
 * поведения как из настроек, так и из окна самого предпросмотра.
 */
import { Notice, Setting } from 'obsidian'
import type { ToggleComponent } from 'obsidian'
import type MyPlugin from '../main'
import { withFastScanReadLock } from './scan-state'
import { uiDiagnostic, uiFor } from './interface-language'

type Surface = 'settings' | 'preview'
interface PreferenceControls {
    busy: boolean
    settingsEnabled?: boolean
    settings?: ToggleComponent
    preview?: ToggleComponent
}
const controls = new WeakMap<MyPlugin, PreferenceControls>()

export function addPreviewPreference(container: HTMLElement, plugin: MyPlugin, surface: Surface,
    bindMode?: (refresh: (enabled: boolean) => void) => void): () => void {
    const t = uiFor(plugin.settings)
    const state: PreferenceControls = controls.get(plugin) ?? { busy: false }
    controls.set(plugin, state)
    const render = () => {
        const checked = plugin.settings.BIDIRECTIONAL_PREVIEW === true
        state.settings?.setValue(checked).setDisabled(state.busy || state.settingsEnabled === false)
        state.preview?.setValue(checked).setDisabled(state.busy)
    }
    let mounted: ToggleComponent | undefined
    if (surface === 'settings') state.settingsEnabled = true
    const row = new Setting(container).setName(t('Preview every sync', 'Предпросмотр при каждом запуске'))
        .setDesc(t('When off, changes sync in the background. Open the preview manually to review skipped fields or confirm deletions.',
            'Если выключено, изменения применяются в фоне. Чтобы посмотреть пропущенные поля или подтвердить удаления, откройте предпросмотр вручную.'))
        .addToggle(toggle => {
            mounted = state[surface] = toggle
            render()
            const save = async (value: boolean) => {
                if (state.busy || (surface === 'settings' && state.settingsEnabled === false) || value === (plugin.settings.BIDIRECTIONAL_PREVIEW === true)) return
                state.busy = true
                for (const item of [state.settings, state.preview]) item?.setDisabled(true)
                try {
                    await withFastScanReadLock(plugin, async () => {
                        const previous = plugin.settings.BIDIRECTIONAL_PREVIEW
                        plugin.settings.BIDIRECTIONAL_PREVIEW = value
                        try { await plugin.saveAllData() } catch (error) {
                            if (previous === undefined) delete plugin.settings.BIDIRECTIONAL_PREVIEW
                            else plugin.settings.BIDIRECTIONAL_PREVIEW = previous
                            throw error
                        }
                    })
                } catch (error) {
                    new Notice(uiDiagnostic(error, t))
                } finally {
                    state.busy = false
                    render()
                }
            }
            toggle.onChange(value => { void save(value) })
        })
    if (bindMode) {
        row.settingEl.classList.add('rudonium-preview-preference')
        bindMode(enabled => {
            if (state.settings !== mounted) return
            state.settingsEnabled = enabled
            row.settingEl.classList.toggle('is-inactive', plugin.settings.BIDIRECTIONAL_SYNC !== true)
            render()
        })
    }
    return () => { if (state[surface] === mounted) delete state[surface] }
}
