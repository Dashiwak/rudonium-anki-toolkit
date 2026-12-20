// SPDX-License-Identifier: GPL-3.0-only
/**
 * Показывает обычные колоды открытого профиля и сохраняет выбор по умолчанию. Список
 * перечитывается из Anki при обновлении.
 */
import { Setting, setIcon } from 'obsidian'
import type MyPlugin from '../main'
import { AnkiProfileError, expectedAnkiProfile, profileProblemText, requireExpectedAnkiProfile } from './anki-profile'
import { uiFor } from './interface-language'
import { readSyncAuditDeckNames } from './sync-audit'

export function installDefaultDeckSetting(parent: HTMLElement, plugin: MyPlugin,
    report?: (profile?: string, error?: unknown) => void, deckChanged?: () => void,
    refreshProfiles?: () => void): () => Promise<void> {
    const t = uiFor(plugin.settings)
    const title = t('Default deck', 'Колода по умолчанию')
    const row = new Setting(parent).setName(title)
    row.settingEl.classList.add('rudonium-home-selection')
    const status = row.descEl.createDiv({ attr: { role: 'status' } })
    const hint = t('For notes without a deck assignment.', 'Для записей без назначенной колоды.')
    const list = row.controlEl.createEl('select', { cls: 'dropdown', attr: {
        'aria-label': title, 'aria-description': hint, title: hint,
    } })
    list.classList.add('rudonium-default-deck-setting-list')
    const refreshText = t('Refresh Anki decks', 'Обновить список колод Anki')
    const refresh = row.controlEl.createEl('button', { cls: 'clickable-icon', attr: {
        type: 'button', 'aria-label': refreshText, title: refreshText,
    } })
    setIcon(refresh, 'refresh-cw')

    let decks: string[] = []
    let profile: string | undefined
    let generation = 0
    const populate = () => {
        const current = plugin.settings.Defaults.Deck
        list.empty()
        if (!decks.includes(current)) {
            const retained = list.createEl('option', { value: current, text: current || t('Choose a deck', 'Выберите колоду') })
            retained.disabled = true
        }
        for (const deck of decks) list.createEl('option', { value: deck, text: deck })
        list.value = current
    }
    const unavailable = (error: unknown) => {
        report?.(undefined, error)
        profile = undefined
        decks = []
        populate()
        list.disabled = true
        if (error instanceof AnkiProfileError && error.reason !== 'unreachable') {
            status.setText(error.reason === 'mismatch' && !expectedAnkiProfile(plugin)
                ? t('Anki profile changed. Refresh the deck list.', 'Профиль Anki сменился. Обновите список колод.')
                : profileProblemText(error, t))
        } else {
            status.setText(t('Decks unavailable. Open Anki, check AnkiConnect, then refresh.',
                'Колоды недоступны. Откройте Anki, проверьте AnkiConnect и обновите список.'))
        }
    }
    const load = async () => {
        const request = ++generation
        const live = () => request === generation && row.settingEl.isConnected
        refresh.disabled = true
        list.disabled = true
        status.setText(t('Loading decks from Anki…', 'Загрузка колод из Anki…'))
        try {
            const active = await requireExpectedAnkiProfile(plugin)
            if (!live()) return
            const names = await readSyncAuditDeckNames(undefined, 5000)
            await requireExpectedAnkiProfile(plugin, active)
            if (!live()) return
            report?.(active)
            profile = active
            decks = [...new Set(names)].sort((a, b) => a.localeCompare(b))
            populate()
            list.disabled = !decks.length
            const current = plugin.settings.Defaults.Deck
            status.setText(!decks.length ? t('This Anki profile has no decks.', 'В этом профиле Anki нет колод.')
                : current && !decks.includes(current) ? t('Saved deck missing from this profile. Choose a deck.',
                    'Сохранённой колоды нет в этом профиле. Выберите колоду.') : '')
        } catch (error) {
            if (live()) unavailable(error)
        } finally {
            if (request === generation) refresh.disabled = false
        }
    }
    list.onchange = async () => {
        const chosen = list.value
        const previous = plugin.settings.Defaults.Deck
        if (list.disabled || !profile || !decks.includes(chosen) || previous === chosen) return
        const request = ++generation
        list.disabled = true
        refresh.disabled = true
        try {
            await requireExpectedAnkiProfile(plugin, profile)
            if (request !== generation || !row.settingEl.isConnected || plugin.settings.Defaults.Deck !== previous) return
            plugin.settings.Defaults.Deck = chosen
            try {
                await plugin.saveAllData()
                deckChanged?.()
                if (request === generation) status.setText('')
            } catch {
                if (plugin.settings.Defaults.Deck === chosen) plugin.settings.Defaults.Deck = previous
                if (request === generation) status.setText(t('Could not save the default deck. Select it again.',
                    'Не удалось сохранить колоду. Выберите её ещё раз.'))
                else void load()
            }
        } catch (error) {
            if (request === generation) unavailable(error)
        } finally {
            if (request === generation) {
                list.value = plugin.settings.Defaults.Deck
                list.disabled = !decks.length
                refresh.disabled = false
            }
        }
    }
    populate()
    refresh.onclick = () => { refreshProfiles?.(); return load() }
    void load()
    return load
}
