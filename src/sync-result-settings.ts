// SPDX-License-Identifier: GPL-3.0-only
import { Notice, Setting, type ToggleComponent } from 'obsidian'
import type MyPlugin from '../main'
import { uiFor } from './interface-language'
import { maxResultSeconds, mountSyncResultPreferences, saveSyncResultPreference, syncResultSeconds } from './status-notice'

export function installSyncResultSettings(container: HTMLElement, plugin: MyPlugin, compact = false): () => void {
    const t = uiFor(plugin.settings)
    let control: ToggleComponent
    new Setting(container).setName(t('Automatically close sync results', 'Закрывать итог синхронизации автоматически'))
        .setDesc(t('Turn off to keep the result visible until you select Close.', 'Выключите, чтобы результат оставался на экране до нажатия «Закрыть».'))
        .addToggle(toggle => {
            control = toggle
            toggle.onChange(value => { void saveSyncResultPreference(plugin, 'SYNC_RESULT_AUTO_CLOSE', value, t) })
        })
    const delay = t('Display time (seconds)', 'Время показа (секунды)')
    const row = new Setting(container).setName(compact ? t('Display time', 'Время показа') : delay).setDesc(t(
        `For completed sync and export notifications. Choose 1–${maxResultSeconds} seconds.`,
        `Для итоговых плашек синхронизации и экспорта. Можно выбрать от 1 до ${maxResultSeconds} секунд.`))
    const input = row.controlEl.createEl('input', { type: 'number', attr: { min: '1', max: String(maxResultSeconds),
        step: '1', 'aria-label': delay }, cls: 'rudonium-result-seconds' })
    if (compact) {
        row.settingEl.classList.add('rudonium-timing')
        row.controlEl.createSpan({ text: t('seconds', 'секунд'), cls: 'rudonium-unit' })
    }
    input.onchange = () => {
        const value = input.valueAsNumber
        if (!Number.isInteger(value) || value < 1 || value > maxResultSeconds) {
            input.value = String(syncResultSeconds(plugin.settings))
            new Notice(t(`Enter a whole number between 1 and ${maxResultSeconds}.`, `Введите целое число от 1 до ${maxResultSeconds}.`))
            return
        }
        void saveSyncResultPreference(plugin, 'SYNC_RESULT_SECONDS', value, t)
    }
    return mountSyncResultPreferences(plugin, saving => {
        control.setValue(plugin.settings.SYNC_RESULT_AUTO_CLOSE !== false).setDisabled(saving)
        input.disabled = saving || plugin.settings.SYNC_RESULT_AUTO_CLOSE === false
        input.value = String(syncResultSeconds(plugin.settings))
    })
}
