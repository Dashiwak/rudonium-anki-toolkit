/**
 * Связывает элементы настроек двусторонней синхронизации с сохранёнными параметрами. Здесь
 * размещаются переключатели и действия, а выбор направления каждого изменения выполняет механизм
 * синхронизации.
 */
import { bulkSkipLabel, conflictSettingLabel, issueSettingLabel, recordIssueKinds, enabledSkipTypesLabel, onIssuePreferencesChange, setIssuePreference, skipsIssue, type SyncIssueKind } from './sync-outcome'
/*!
 * SPDX-License-Identifier: GPL-3.0-only
 * Rudonium Anki Toolkit, modified 2026-11-19. See NOTICE.md for component attribution and licenses.
 */
import { Notice, Setting, type DropdownComponent, type ToggleComponent } from 'obsidian'
import type MyPlugin from '../main'
import { openSyncChangeHistory } from './sync-change-history-ui'
import { addPreviewPreference } from './bidirectional-preview-preference'
import { withFastScanReadLock } from './fast-scan'
import { uiDiagnostic, uiFor } from './interface-language'
import { createSettingsGroup } from './settings-layout'
import { documentationBaseUrl } from './plugin-identity'

// A mode change may still be saving when Obsidian remounts the settings tab.
const pendingModeChanges = new WeakSet<MyPlugin>()
const refreshConflictPolicy = new WeakMap<MyPlugin, () => void>()

type Option = 'SYNC_CHANGE_HISTORY' | 'BIDIRECTIONAL_SYNC'
function toggleRow(plugin: MyPlugin, row: Setting, key: Option, refresh?: () => void): void {
    const t = uiFor(plugin.settings)
    row.addToggle(toggle => {
        const isOn = () => plugin.settings[key] === true
        const save = async (value: boolean) => {
            if (value === isOn()) return
            toggle.setDisabled(true)
            if (key === 'BIDIRECTIONAL_SYNC') {
                pendingModeChanges.add(plugin)
                refreshConflictPolicy.get(plugin)?.()
            }
            try {
                await withFastScanReadLock(plugin, async () => {
                    const previous = plugin.settings[key]
                    plugin.settings[key] = value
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
                if (key === 'BIDIRECTIONAL_SYNC') {
                    pendingModeChanges.delete(plugin)
                    refresh?.()
                    refreshConflictPolicy.get(plugin)?.()
                }
            }
        }
        toggle.setValue(isOn()).onChange(value => { void save(value) })
    })
}

export function installSyncHistorySetting(options: HTMLElement, plugin: MyPlugin, compact = true): void {
    const t = uiFor(plugin.settings)
    const history = new Setting(options)
        .setName(compact ? t('Change history', 'Журнал изменений') : t('Sync change history', 'Журнал изменений синхронизации'))
        .setDesc(t('Save recent sync operations and field values in this vault for debugging. Long values are shortened.',
            'Сохранять в этом хранилище последние операции и значения полей до и после синхронизации. Длинные значения сокращаются.'))
        .addButton(button => button.setButtonText(t('Open history', 'Открыть журнал')).onClick(() => openSyncChangeHistory(plugin)))
    toggleRow(plugin, history, 'SYNC_CHANGE_HISTORY')
}

export function installBidirectionalSettings(container: HTMLElement, plugin: MyPlugin,
    panel?: { interval: (body: HTMLElement) => void; refresh: () => void }): () => void {
    const t = uiFor(plugin.settings)
    const options = panel ? container : createSettingsGroup(container, plugin, 'bidirectional-settings', t('Sync settings', 'Настройки синхронизации'))
    const mode = new Setting(options).setName(t('Bidirectional sync', 'Двусторонняя синхронизация'))
        .setDesc(t('Syncs linked fields between Obsidian and Anki. Depending on your collection, a full vault sync can take about 10 times as long as a one-way export.',
            'Синхронизирует связанные поля между Obsidian и Anki. В зависимости от коллекции синхронизация всего хранилища может занять примерно в 10 раз больше времени, чем односторонний экспорт.'))
    if (panel) mode.settingEl.classList.add('rudonium-sync-mode')
    const direction = panel && mode.infoEl.createDiv({ cls: 'rudonium-sync-direction', attr: { role: 'status' } })
    let refreshPreview: ((enabled: boolean) => void) | undefined
    type ConflictChoice = 'ask' | 'latest' | 'skip'
    const conflictLabel = panel ? t('Conflicting edits', 'При конфликте правок') : conflictSettingLabel(t)
    let policy!: DropdownComponent
    const conflictChoice = (): ConflictChoice => skipsIssue(plugin.settings, 'collision') ? 'skip'
        : plugin.settings.BIDIRECTIONAL_CONFLICT_POLICY === 'skip' ? 'ask' : 'latest'
    const policyRow = new Setting(options).setName(conflictLabel)
        .addDropdown(control => {
            policy = control
            control.selectEl.setAttribute('aria-label', conflictLabel)
            control.addOption('ask', panel ? t('Ask', 'Спрашивать') : t('Ask on conflict', 'Спрашивать при конфликте'))
                .addOption('latest', t('Apply the newer edit', 'Применять более позднюю правку'))
                .addOption('skip', t('Skip the conflicting field', 'Пропускать спорное поле'))
        })
    let saving = false
    const policyUnavailable = () => plugin.settings.BIDIRECTIONAL_SYNC !== true || pendingModeChanges.has(plugin)
    const displayPolicy = () => {
        const description = plugin.settings.BIDIRECTIONAL_SYNC === true ? t(
            'This rule applies only while bidirectional sync is on. Choose what to apply when a field changes on both sides. “Apply the newer edit” asks you if the order is unknown. “Skip” keeps both values and syncs the other fields.',
            'Правило действует только при включённой двусторонней синхронизации. Выберите действие для поля, изменённого с обеих сторон. Если порядок правок неизвестен, «Применять более позднюю правку» запросит решение. При пропуске сохраняются оба значения поля.') : t(
            'To use this rule, turn on “Bidirectional sync” under “Sync settings”. It applies when both Obsidian and Anki have edited the same field.',
            'Чтобы применить это правило, включите «Двусторонняя синхронизация» в разделе «Настройки синхронизации». Правило действует, когда одно поле изменили и в Obsidian, и в Anki.')
        policyRow.setDesc(panel && !plugin.settings.BIDIRECTIONAL_SYNC
            ? t('Turn on bidirectional sync to configure conflict handling.', 'Включите двустороннюю синхронизацию, чтобы выбрать действие при конфликте.') : description)
        if (panel) {
            direction?.setText(plugin.settings.BIDIRECTIONAL_SYNC ? 'Obsidian ↔ Anki' : 'Obsidian → Anki')
            refreshPreview?.(!policyUnavailable())
            policyRow.settingEl.classList.add('rudonium-policy-row')
            policyRow.settingEl.classList.toggle('is-inactive', !plugin.settings.BIDIRECTIONAL_SYNC)
        }
        policy.selectEl.setAttribute('aria-description', description)
        policy.setDisabled(saving || policyUnavailable())
    }
    refreshConflictPolicy.set(plugin, displayPolicy)
    const refreshPolicy = () => {
        policy.setValue(conflictChoice())
        displayPolicy()
    }
    const savePolicy = async (choice: ConflictChoice) => {
        if (saving || policyUnavailable() || choice === conflictChoice()) return
        saving = true
        displayPolicy()
        try {
            await withFastScanReadLock(plugin, async () => {
                if (policyUnavailable()) return
                const previous = plugin.settings.BIDIRECTIONAL_CONFLICT_POLICY
                if (choice !== 'skip') plugin.settings.BIDIRECTIONAL_CONFLICT_POLICY = choice === 'ask' ? 'skip' : 'latest'
                try {
                    await setIssuePreference(plugin.settings, 'collision', choice === 'skip', () => plugin.saveAllData())
                } catch (error) {
                    if (previous === undefined) delete plugin.settings.BIDIRECTIONAL_CONFLICT_POLICY
                    else plugin.settings.BIDIRECTIONAL_CONFLICT_POLICY = previous
                    throw error
                }
            })
        } catch (error) {
            new Notice(uiDiagnostic(error, t))
        } finally {
            saving = false
            refreshPolicy()
        }
    }
    refreshPolicy()
    policy.onChange(value => {
        if (value === 'latest' || value === 'ask' || value === 'skip') void savePolicy(value)
    })
    const unsubscribe = onIssuePreferencesChange(plugin.settings, () => { if (!saving) refreshPolicy() })
    const removePreview = addPreviewPreference(options, plugin, 'settings', panel ? refresh => {
        refreshPreview = refresh
        refresh(!policyUnavailable())
    } : undefined)
    panel?.interval(options)
    if (!panel) installSyncHistorySetting(options, plugin, false)
    toggleRow(plugin, mode, 'BIDIRECTIONAL_SYNC', panel?.refresh)
    return () => {
        unsubscribe()
        removePreview?.()
        if (refreshConflictPolicy.get(plugin) === displayPolicy) refreshConflictPolicy.delete(plugin)
    }
}

export function installSkipIssueSettings(container: HTMLElement, plugin: MyPlugin, compact = false): () => void {
    const t = uiFor(plugin.settings)
    const section = container.createDiv({ cls: 'rudonium-errors-section' })
    const details = createSettingsGroup(section, plugin, 'sync-errors', compact ? t('Error handling', 'Обработка ошибок') : t('Sync errors', 'Ошибки синхронизации'))
    const count = details.parentElement!.querySelector('summary')!.createSpan({ cls: 'rudonium-skip-count' })
    const title = bulkSkipLabel(t)
    // Keep the switch outside the native summary so operating it never toggles the disclosure.
    const masterRow = new Setting(compact ? details : section).setName(compact ? title : t('Skip', 'Пропускать'))
    masterRow.settingEl.classList.add('rudonium-errors-master')
    let master!: ToggleComponent
    const toggles = new Map<SyncIssueKind, ToggleComponent>()

    // Obsidian invokes onChange for setValue transitions, including initial display and rollback.
    let saving = false
    let rendering = false
    const refresh = () => {
        rendering = true
        let selected = 0
        for (const [kind, toggle] of toggles) {
            const checked = skipsIssue(plugin.settings, kind)
            if (checked) selected++
            toggle.setValue(checked).setDisabled(false)
        }
        const total = toggles.size
        const all = selected === total
        const mixed = selected > 0 && !all
        master.setValue(all).setDisabled(false)
        master.toggleEl.setAttribute('aria-checked', mixed ? 'mixed' : String(all))
        count.setText(compact
            ? selected === 0 ? t('No skips', 'Без пропусков') : t(`Skipping ${selected} of ${total}`, `Пропускать ${selected} из ${total}`)
            : mixed ? enabledSkipTypesLabel(plugin.settings, t) : '')
        master.toggleEl.setAttribute('aria-description', enabledSkipTypesLabel(plugin.settings, t))
        rendering = false
    }

    const save = async (kind: SyncIssueKind | 'recordErrors', value: boolean) => {
        if (saving || rendering) return
        saving = true
        master.setDisabled(true)
        for (const toggle of toggles.values()) toggle.setDisabled(true)
        try {
            await withFastScanReadLock(plugin, async () => {
                await setIssuePreference(plugin.settings, kind, value, () => plugin.saveAllData())
            })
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
    for (const kind of recordIssueKinds) {
        const name = issueSettingLabel(kind, t)
        const row = new Setting(details).setName(name)
        row.addToggle(toggle => {
            toggle.toggleEl.setAttribute('aria-label', name)
            toggles.set(kind, toggle)
        })
    }
    details.createEl('a', { text: t('Error descriptions and examples', 'Описание ошибок и примеры'),
        attr: { href: documentationBaseUrl + t('en', 'ru') + '/sync-errors.md' } })
    refresh()
    master.onChange(value => { void save('recordErrors', value) })
    for (const [kind, toggle] of toggles) toggle.onChange(value => { void save(kind, value) })
    return onIssuePreferencesChange(plugin.settings, () => { if (!saving) refresh() })
}
