/**
 * Связывает элементы настроек двусторонней синхронизации с сохранёнными параметрами. Здесь
 * размещаются переключатели и действия, а выбор направления каждого изменения выполняет механизм
 * синхронизации.
 */
import { issueKinds, setIssuePreference, skipsIssue, type SyncIssueKind } from './sync-outcome'
/*!
 * SPDX-License-Identifier: GPL-3.0-only
 * Rudonium Anki Toolkit, modified 2026-11-19. See NOTICE.md for component attribution and licenses.
 */
import { Notice, Setting, type ToggleComponent } from 'obsidian'
import type MyPlugin from '../main'
import { openSyncChangeHistory } from './sync-change-history-ui'
import { addPreviewPreference } from './bidirectional-preview-preference'
import { withFastScanReadLock } from './fast-scan'
import { uiDiagnostic, uiFor } from './interface-language'
import { createSettingsGroup } from './settings-layout'

export function installBidirectionalSettings(container: HTMLElement, plugin: MyPlugin, installFolderOptions?: (parent: HTMLElement) => void): void {
    const t = uiFor(plugin.settings)
    const options = createSettingsGroup(container, plugin, 'bidirectional-settings', t('Sync settings', 'Настройки синхронизации'))
    const mode = new Setting(options).setName(t('Bidirectional sync', 'Двусторонняя синхронизация'))
        .setDesc(t('Syncs linked fields between Obsidian and Anki. Depending on your collection, a full vault sync can take about 10 times as long as a one-way export.',
            'Синхронизирует связанные поля между Obsidian и Anki. В зависимости от коллекции синхронизация всего хранилища может занять примерно в 10 раз больше времени, чем односторонний экспорт.'))
    type Option = 'SYNC_CHANGE_HISTORY' | 'BIDIRECTIONAL_SYNC' | 'BIDIRECTIONAL_CONFLICT_POLICY'
    const toggleRow = <K extends Option>(row: Setting, key: K, on: MyPlugin['settings'][K], off: MyPlugin['settings'][K],
        changed?: () => void) => row.addToggle(toggle => {
        const isOn = () => (plugin.settings[key] ?? (key === 'BIDIRECTIONAL_CONFLICT_POLICY' ? 'latest' : false)) === on
        toggle.setValue(isOn()).onChange(async value => {
            if (value === isOn()) return
            toggle.setDisabled(true)
            try {
                await withFastScanReadLock(plugin, async () => {
                    const previous = plugin.settings[key]
                    plugin.settings[key] = value ? on : off
                    try { await plugin.saveAllData() } catch (error) {
                        if (previous === undefined) delete plugin.settings[key]
                        else plugin.settings[key] = previous
                        throw error
                    }
                })
            } catch (error) {
                toggle.setValue(isOn())
                new Notice(uiDiagnostic(error, t))
            } finally {
                toggle.setDisabled(false)
                changed?.()
            }
        })
    })
    addPreviewPreference(options, plugin, 'settings')
    toggleRow(new Setting(options)
        .setName(t('Apply the newer edit', 'Применять более позднюю правку'))
        .setDesc(t('When both sides change the same field, use the later edit. If the timestamps fall in the same second or cannot reliably identify the later field edit, choose a version in the preview. Turn this off to review every conflict.',
            'Если одно поле изменилось с обеих сторон, применяется более поздняя правка. Если обе правки сделаны в одну секунду или их порядок неясен, выберите версию в предпросмотре. Выключите, чтобы разбирать все конфликты вручную.')),
        'BIDIRECTIONAL_CONFLICT_POLICY', 'latest', 'skip')
    installSkipIssueSettings(options, plugin)
    installFolderOptions?.(options)
    const history = new Setting(options)
        .setName(t('Sync change history', 'Журнал изменений синхронизации'))
        .setDesc(t('Save recent sync operations and field values in this vault for debugging. Long values are shortened.',
            'Сохранять в этом хранилище последние операции и значения полей до и после синхронизации. Длинные значения сокращаются.'))
        .addButton(button => button.setButtonText(t('Open history', 'Открыть журнал')).onClick(() => openSyncChangeHistory(plugin)))
    toggleRow(history, 'SYNC_CHANGE_HISTORY', true, false)
    let syncButton: HTMLButtonElement | undefined
    mode.addButton(button => {
        syncButton = button.buttonEl
        button.setButtonText(t('Sync now', 'Синхронизировать')).onClick(() => plugin.scanVault())
    })
    const update = () => {
        const disabled = plugin.settings.BIDIRECTIONAL_SYNC !== true
        if (syncButton) syncButton.disabled = disabled
    }
    toggleRow(mode, 'BIDIRECTIONAL_SYNC', true, false, update)
    update()
}

function installSkipIssueSettings(options: HTMLElement, plugin: MyPlugin): void {
    const t = uiFor(plugin.settings)
    const title = t('Skip all sync errors', 'Пропускать все ошибки синхронизации')
    const masterRow = new Setting(options).setName(title)
    let master!: ToggleComponent
    const details = options.createEl('details')
    details.createEl('summary', { text: t('Choose error types', 'Выбрать типы ошибок') })
    const toggles = new Map<SyncIssueKind, ToggleComponent>()

    // Obsidian invokes onChange for setValue transitions, including initial display and rollback.
    let saving = false
    const refresh = () => {
        let selected = 0
        for (const [kind, toggle] of toggles) {
            const checked = skipsIssue(plugin.settings, kind)
            if (checked) selected++
            toggle.setValue(checked).setDisabled(false)
        }
        const all = selected === toggles.size
        const mixed = selected > 0 && !all
        master.setValue(all).setDisabled(false)
        master.toggleEl.setAttribute('aria-checked', mixed ? 'mixed' : String(all))
        masterRow.setDesc(mixed ? t(`Selected types: ${selected} of ${toggles.size}`,
            `Выбрано типов: ${selected} из ${toggles.size}`) : '')
    }

    const save = async (kind: SyncIssueKind | 'all', value: boolean) => {
        if (saving) return
        saving = true
        master.setDisabled(true)
        for (const toggle of toggles.values()) toggle.setDisabled(true)
        try {
            await withFastScanReadLock(plugin, () =>
                setIssuePreference(plugin.settings, kind, value, () => plugin.saveAllData()))
        } catch (error) {
            new Notice(uiDiagnostic(error, t))
        } finally {
            refresh()
            saving = false
        }
    }

    masterRow.addToggle(toggle => {
        master = toggle
        master.toggleEl.classList.add('rudonium-skip-all')
        master.toggleEl.setAttribute('role', 'checkbox')
        master.toggleEl.setAttribute('aria-label', title)
    })
    for (const kind of Object.keys(issueKinds) as SyncIssueKind[]) {
        const name = t(issueKinds[kind][0], issueKinds[kind][1])
        new Setting(details).setName(name).addToggle(toggle => { toggles.set(kind, toggle) })
    }
    refresh()
    master.onChange(value => save('all', value))
    for (const [kind, toggle] of toggles) toggle.onChange(value => save(kind, value))
}
