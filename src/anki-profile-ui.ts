/*!
 * SPDX-License-Identifier: GPL-3.0-only
 * Rudonium Anki Toolkit, modified 2026-11-19. See NOTICE.md for component attribution and licenses.
 */
/**
 * Отображает состояние подключения и привязку к профилю. Проверка фактически открытой коллекции
 * перед операцией находится в anki-profile.
 */
import { Modal, Setting } from 'obsidian'
import type MyPlugin from '../main'
import { activateAnkiProfile, AnkiProfileError, hasUnownedAnkiSetup, readAnkiProfiles, expectedAnkiProfile, isAnkiProfileLockEnabled, profileProblemText, readActiveAnkiProfile,
    requireExpectedAnkiProfile, savedAnkiProfile } from './anki-profile'
import { hasPendingAnkiWrite, hasPendingBidirectionalWrite } from './anki-transport'
import { savePluginDataInOrder, withFastScanReadLock } from './scan-state'
import { uiDiagnostic, uiFor } from './interface-language'
import type { UiText } from './interface-language'
import { installModalLayout } from './modal-layout'
import { addStatusIcon, showStatusNotice } from './status-notice'

type ProblemStage = 'before-write' | 'in-progress'
const problemDialogs = new WeakMap<MyPlugin, Modal>()
const settingsDialogs = new WeakMap<MyPlugin, Modal>()
const refreshSettingsProfile = new WeakMap<MyPlugin, (profile: string) => void>()

type ProfileSettingsChange = Partial<Pick<MyPlugin['settings'], 'REQUIRE_ANKI_PROFILE' | 'EXPECTED_ANKI_PROFILE' | 'ACTIVE_SETUP_PROFILE'>>

async function writeProfileSettings(plugin: MyPlugin, change: ProfileSettingsChange): Promise<void> {
    await plugin.saveData({
        settings: { ...plugin.settings, ...change },
        'Added Media': plugin.added_media,
        'File Hashes': plugin.file_hashes,
        fields_dict: plugin.fields_dict,
    })
    Object.assign(plugin.settings, change)
}

function errorText(error: unknown, t: UiText): string {
    if (error instanceof AnkiProfileError) return profileProblemText(error, t)
    return uiDiagnostic(error, t)
}

function waitingForAnki(error: unknown): boolean {
    return error instanceof AnkiProfileError && (error.reason === 'unreachable' || error.reason === 'unavailable')
}

function addStatus(container: HTMLElement): HTMLElement {
    const status = container.createDiv({ attr: { role: 'status', 'aria-live': 'polite', 'aria-atomic': 'true' } })
    status.classList.add('rudonium-wrap-anywhere')
    return status
}

function showStatus(status: HTMLElement, message: string, error = false): void {
    status.classList.toggle('rudonium-text-error', Boolean(error))
    status.setText(message)
}

function profileNames(t: UiText, expected?: string, active?: string): string {
    return t(`Expected · ${expected ?? 'None selected'}\nActive in Anki · ${active ?? 'Unconfirmed'}`,
        `Профиль хранилища · ${expected ?? 'Не выбран'}\nОткрыт в Anki · ${active ?? 'Не подтверждён'}`)
}

function profileModeText(plugin: MyPlugin, t: UiText): string {
    const saved = savedAnkiProfile(plugin)
    if (isAnkiProfileLockEnabled(plugin)) {
        return t(`Expected · ${saved ?? 'None selected'}`, `Профиль хранилища · ${saved ?? 'Не выбран'}`)
    }
    const automatic = t('Automatic · uses the profile open in Anki', 'Автоматически · используется открытый профиль Anki')
    return saved ? `${automatic}\n${t(`Saved selection · ${saved}`, `Сохранённый выбор · ${saved}`)}` : automatic
}

function automaticProfileText(plugin: MyPlugin, t: UiText, active: string): string {
    return `${profileModeText(plugin, t)}\n${t(`Active in Anki · ${active}`, `Открыт в Anki · ${active}`)}`
}

function addProfileField(list: HTMLDListElement, label: string): HTMLElement {
    const field = list.createDiv()
    field.classList.add('rudonium-anki-profile-field')
    field.createEl('dt', { text: label }).classList.add('rudonium-text-muted')
    const value = field.createEl('dd')
    value.classList.add('rudonium-anki-profile-value')
    return value
}

export function dismissProfileDialogs(plugin: MyPlugin): void {
    problemDialogs.get(plugin)?.close()
    settingsDialogs.get(plugin)?.close()
}

export function openAnkiProfileSettings(plugin: MyPlugin, onConnected?: () => void): void {
    if (settingsDialogs.has(plugin)) return
    if (!onConnected) problemDialogs.get(plugin)?.close()
    const modal = new AnkiProfileSettingsModal(plugin, onConnected)
    settingsDialogs.set(plugin, modal)
    modal.open()
}

// A change of collection uses the same queue as export. Persist the binding only
// after Anki confirms it and retain the outgoing rules until Quick Start saves.
export async function connectAnkiProfileSelection(plugin: MyPlugin, name: string, signal?: AbortSignal, firstDefault = false): Promise<void> {
    const t = uiFor(plugin.settings)
    const locked = isAnkiProfileLockEnabled(plugin)
    const expected = savedAnkiProfile(plugin)
    const owner = plugin.settings.ACTIVE_SETUP_PROFILE
    const newSetup = () => plugin.settings.QUICK_START_STATUS === 'pending' && !(locked && expected) && hasUnownedAnkiSetup(plugin)
    const check = () => {
        signal?.throwIfAborted()
        if (firstDefault && (!newSetup() || expected)) throw new AnkiProfileError('changed', name)
        if (locked !== isAnkiProfileLockEnabled(plugin) || expected !== savedAnkiProfile(plugin) ||
            owner !== plugin.settings.ACTIVE_SETUP_PROFILE) throw new AnkiProfileError('changed', expected)
    }
    await withFastScanReadLock(plugin, async () => {
        check()
        if (hasPendingAnkiWrite(plugin.app) || hasPendingBidirectionalWrite(plugin.app)) {
            throw new Error(t('Wait for the previous Anki write to finish, then choose the profile again.',
                'Дождитесь завершения записи в Anki, затем выберите профиль ещё раз.'))
        }
        const previous = await activateAnkiProfile(name, signal)
        await savePluginDataInOrder(plugin, async () => {
            check()
            if (await readActiveAnkiProfile(signal) !== name) throw new AnkiProfileError('changed', name)
            check()
            const change: ProfileSettingsChange = {}
            const fresh = newSetup()
            if ((locked || (fresh && !firstDefault)) && expected !== name) change.EXPECTED_ANKI_PROFILE = name
            const outgoing = owner || (locked && expected) || (!fresh && previous)
            if (!owner && outgoing && outgoing !== name) change.ACTIVE_SETUP_PROFILE = outgoing
            if (Object.keys(change).length) await writeProfileSettings(plugin, change)
        })
    })
}

function installProfileSelector(container: HTMLElement, plugin: MyPlugin, onConnected: (name: string) => void,
    signal?: AbortSignal, setWriting?: (value: boolean) => boolean): () => Promise<void> {
    const t = uiFor(plugin.settings)
    const row = new Setting(container).setName(t('Connect to Anki profile', 'Подключиться к профилю Anki'))
        .setDesc(t('The selected profile opens immediately in desktop Anki.',
            'Выбранный профиль сразу откроется в настольной Anki.'))
    const status = addStatus(row.descEl)
    const select = row.controlEl.createEl('select', { attr: { 'aria-label': t('Choose Anki profile', 'Выбрать профиль Anki') } })
    const refresh = row.controlEl.createEl('button', { text: t('Refresh list', 'Обновить список') })
    const empty = () => {
        select.empty()
        select.createEl('option', { value: '', text: t('Choose a profile…', 'Выберите профиль…') })
        select.value = ''
    }
    empty()
    let loading = false
    let switching = false
    let loaded = false
    let generation = 0
    const render = () => {
        select.disabled = loading || switching
        refresh.disabled = loading || switching
    }
    const load = async () => {
        if (signal?.aborted || switching) return
        const current = ++generation
        const live = () => current === generation && !signal?.aborted
        loading = true
        loaded = false
        render()
        showStatus(status, t('Reading profiles from Anki…', 'Получаем список профилей Anki…'))
        try {
            let names: string[] = []
            let listUnavailable = false
            try { names = await readAnkiProfiles(signal) }
            catch (error) {
                if (!(error instanceof AnkiProfileError) || error.reason !== 'profileList') throw error
                listUnavailable = true
            }
            if (!live()) return
            let active: string | undefined
            try { active = await readActiveAnkiProfile(signal) }
            catch (error) {
                if (!(error instanceof AnkiProfileError) || error.reason !== 'unavailable') throw error
            }
            if (!live()) return
            empty()
            if (active && !names.includes(active)) names.push(active)
            for (const name of names) select.createEl('option', { value: name, text: name })
            select.value = active ?? ''
            loaded = names.length > 0
            showStatus(status, listUnavailable ? profileProblemText(new AnkiProfileError('profileList'), t) : '')
        } catch (error) {
            if (!live()) return
            empty()
            if (waitingForAnki(error)) {
                showStatus(status, t('Start Anki, open a profile and choose “Refresh list”.',
                    'Запустите Anki, откройте профиль и нажмите «Обновить список».'))
            } else showStatus(status, errorText(error, t), true)
        } finally {
            if (live()) { loading = false; render() }
        }
    }

    select.onfocus = () => { if (!loaded) void load() }
    refresh.onclick = () => { void load() }
    select.onchange = async () => {
        const name = select.value
        if (!name || loading || switching || signal?.aborted) return
        if (setWriting && !setWriting(true)) { void load(); return }
        switching = true
        render()
        showStatus(status, t(`Opening “${name}” in Anki…`, `Открываем профиль «${name}» в Anki…`))
        try {
            await connectAnkiProfileSelection(plugin, name, signal)
            if (signal?.aborted) return
            showStatus(status, t(`Connected to “${name}”.`, `Соединение с профилем «${name}» установлено.`))
            onConnected(name)
        } catch (error) {
            if (!signal?.aborted) {
                select.value = ''
                loaded = false
                showStatus(status, errorText(error, t), true)
            }
        } finally { switching = false; render(); setWriting?.(false) }
    }
    void load()
    return load
}

class AnkiProfileSettingsModal extends Modal {
    private writing = false
    private readonly abort = new AbortController()

    constructor(private readonly plugin: MyPlugin, private readonly onConnected?: () => void) {
        super(plugin.app)
    }

    close(): void { if (!this.writing) super.close() }

    onOpen(): void {
        const t = uiFor(this.plugin.settings)
        this.titleEl.setText(t('Anki Profile Settings', 'Настройки профиля Anki'))
        this.modalEl.classList.add('rudonium-modal-38rem', 'rudonium-profile-window')
        installModalLayout(this, t)
        const picker = this.contentEl.createDiv()
        const profileList = this.contentEl.createEl('dl')
        profileList.classList.add('rudonium-anki-profile-profile-list')
        const savedName = addProfileField(profileList, t('Saved for This Vault', 'Привязан к хранилищу'))
        const activeName = addProfileField(profileList, t('Active in Anki', 'Открыт в Anki'))
        const status = addStatus(this.contentEl)
        const profileActions = this.contentEl.createDiv({ cls: 'rudonium-wrap-controls' })
        const recheck = profileActions.createEl('button', { text: t('Check Again', 'Проверить ещё раз') })
        const confirm = profileActions.createEl('button')
        const footer = this.contentEl.createDiv({ cls: ['modal-button-container', 'rudonium-dialog-footer'] })
        const close = footer.createEl('button', { text: t('Close', 'Закрыть'), attr: { 'data-rudonium-close-action': 'true' } })
        close.onclick = () => this.close()

        const signal = this.abort.signal
        let locked = isAnkiProfileLockEnabled(this.plugin)
        let expected = savedAnkiProfile(this.plugin)
        let active: string | undefined
        let busy = false
        const selectionStillCurrent = () => locked === isAnkiProfileLockEnabled(this.plugin) &&
            expected === savedAnkiProfile(this.plugin)
        const render = () => {
            const saved = savedAnkiProfile(this.plugin)
            savedName.setText(saved ?? t('None selected', 'Не выбран'))
            activeName.setText(active ?? t('Unconfirmed', 'Не подтверждён'))
            confirm.setText(saved ? t('Confirm Profile Change', 'Подтвердить смену профиля')
                : t('Confirm Profile', 'Подтвердить профиль'))
            close.disabled = this.writing
            recheck.disabled = busy || this.writing
            confirm.hidden = !locked || !active || active === saved
            confirm.disabled = busy || this.writing || confirm.hidden || !selectionStillCurrent()
        }
        const check = async () => {
            if (busy || signal.aborted) return
            busy = true
            active = undefined
            locked = isAnkiProfileLockEnabled(this.plugin)
            expected = savedAnkiProfile(this.plugin)
            render()
            showStatus(status, t('Checking the active profile in Anki…', 'Проверяем открытый профиль Anki…'))
            try {
                const live = await readActiveAnkiProfile(signal)
                if (signal.aborted) return
                if (!selectionStillCurrent()) throw new AnkiProfileError('changed', expected)
                active = live
                if (!locked) showStatus(status, t('Automatic mode uses the profile open in Anki. Turn on Expected Anki Profile in the plugin settings to choose a fixed profile.',
                    'В автоматическом режиме используется открытый профиль Anki. Чтобы закрепить профиль, включите переключатель в настройках плагина.'))
                else if (live === expected) showStatus(status, t('Profile verified. This vault is linked to the open profile.',
                    'Профиль проверен. Хранилище связано с открытым профилем.'))
                else if (expected) showStatus(status,
                    t('A different profile is open. To keep the saved profile, switch to it in Anki and check again. Confirm a change only if this vault should export to the open profile.',
                        'В Anki открыт другой профиль. Чтобы сохранить привязку, переключите профиль в Anki и повторите проверку. Подтвердите смену, если хотите экспортировать в открытый профиль.'))
                else showStatus(status, t('Confirm the active profile to enable export from this vault.',
                    'Подтвердите открытый профиль, чтобы включить экспорт из этого хранилища.'))
            } catch (error) {
                if (!signal.aborted) showStatus(status, errorText(error, t), !waitingForAnki(error))
            } finally {
                busy = false
                if (!signal.aborted) render()
            }
        }
        const refreshList = installProfileSelector(picker, this.plugin, name => {
            refreshSettingsProfile.get(this.plugin)?.(name)
            super.close()
            if (this.onConnected) this.onConnected()
            else this.plugin.openProfileSetup?.()
        }, signal, value => {
            if (value && this.writing) return false
            this.writing = value
            if (!signal.aborted) render()
            return true
        })
        confirm.onclick = async () => {
            const selected = active
            if (confirm.disabled || !selected || signal.aborted) return
            busy = this.writing = true
            render()
            showStatus(status, t('Confirming and saving the profile…', 'Проверяем и сохраняем профиль…'))
            try {
                let saved = false
                await withFastScanReadLock(this.plugin, () => savePluginDataInOrder(this.plugin, async () => {
                    if (signal.aborted) return
                    if (!selectionStillCurrent()) throw new AnkiProfileError('changed', expected)
                    const live = await readActiveAnkiProfile(signal)
                    if (signal.aborted) return
                    if (!selectionStillCurrent()) throw new AnkiProfileError('changed', expected)
                    if (live !== selected) {
                        throw new Error(t(`Anki opened “${live}” after your check. Check again and confirm the intended profile.`,
                            `После проверки в Anki открыт профиль «${live}». Повторите проверку и подтвердите нужный профиль.`))
                    }
                    // Remember whose settings are still live until Quick Start commits the new selection.
                    const owner = this.plugin.settings.ACTIVE_SETUP_PROFILE || expected
                    await writeProfileSettings(this.plugin, { EXPECTED_ANKI_PROFILE: selected,
                        ...(owner ? { ACTIVE_SETUP_PROFILE: owner } : {}) })
                    saved = true
                }))
                if (saved) {
                    refreshSettingsProfile.get(this.plugin)?.(selected)
                    showStatusNotice(t(`Anki profile “${selected}” saved. Review its deck and note types in Quick Start.`,
                        `Профиль Anki «${selected}» сохранён. Проверьте колоду и типы записей в быстром старте.`), t, 'success')
                    if (!signal.aborted) {
                        super.close()
                        if (this.onConnected) this.onConnected()
                        else this.plugin.openProfileSetup?.()
                    }
                }
            } catch (error) {
                active = undefined
                if (!signal.aborted) showStatus(status, errorText(error, t), true)
            } finally {
                busy = this.writing = false
                if (!signal.aborted) render()
            }
        }
        recheck.onclick = () => { void check(); void refreshList() }
        void check()
    }

    onClose(): void {
        this.abort.abort()
        settingsDialogs.delete(this.plugin)
        this.contentEl.empty()
    }
}

export function installAnkiProfileSettings(container: HTMLElement, plugin: MyPlugin): void {
    const t = uiFor(plugin.settings)
    const setting = new Setting(container).setName(t('Expected Anki Profile', 'Профиль Anki для экспорта'))
        .setDesc(t('By default, export uses the profile open in Anki. Turn on this switch to use only a specific profile for this vault.',
            'По умолчанию экспорт использует открытый профиль Anki. Включите переключатель, чтобы закрепить профиль за этим хранилищем.'))
    const status = addStatus(setting.descEl)
    status.classList.add('rudonium-pre-line')
    let changing = false
    let updateBindingButton = () => {}
    const showMode = () => showStatus(status, profileModeText(plugin, t))
    setting.addToggle(toggle => {
        toggle.toggleEl?.setAttribute('aria-label', t('Require a specific Anki profile', 'Закрепить конкретный профиль Anki'))
        toggle.setValue(isAnkiProfileLockEnabled(plugin)).onChange(async enabled => {
            if (changing || enabled === isAnkiProfileLockEnabled(plugin)) return
            changing = true
            toggle.setDisabled?.(true)
            updateBindingButton()
            try {
                await withFastScanReadLock(plugin, () => savePluginDataInOrder(plugin,
                    () => writeProfileSettings(plugin, { REQUIRE_ANKI_PROFILE: enabled })))
                if (enabled && !savedAnkiProfile(plugin)) {
                    showStatus(status, `${profileModeText(plugin, t)}\n${t('Use Current Profile to choose a profile.',
                        'Нажмите «Привязать открытый профиль», чтобы выбрать профиль.')}`)
                } else showMode()
            } catch (error) {
                showStatus(status, `${profileModeText(plugin, t)}\n${errorText(error, t)}`, true)
            } finally {
                changing = false
                toggle.setValue(isAnkiProfileLockEnabled(plugin))
                toggle.setDisabled?.(false)
                updateBindingButton()
            }
        })
    })
    setting.addButton(button => {
        updateBindingButton = () => {
            button.setButtonText(savedAnkiProfile(plugin)
                ? t('Change Anki Profile', 'Сменить профиль Anki') : t('Use Current Profile', 'Привязать открытый профиль'))
            button.setDisabled(changing || !isAnkiProfileLockEnabled(plugin))
        }
        updateBindingButton()
        refreshSettingsProfile.set(plugin, profile => {
            updateBindingButton()
            if (!isAnkiProfileLockEnabled(plugin)) { showStatus(status, automaticProfileText(plugin, t, profile)); return }
            showStatus(status, `${profileNames(t, profile, profile)}\n${t('Profile saved.', 'Профиль сохранён.')}`)
        })
        button.onClick(() => openAnkiProfileSettings(plugin))
    })
    showMode()
    setting.addButton(button => button.setButtonText(t('Check Profile', 'Проверить профиль')).onClick(async () => {
        const locked = isAnkiProfileLockEnabled(plugin)
        const expected = expectedAnkiProfile(plugin)
        button.setDisabled(true)
        showStatus(status, t('Checking the active profile in Anki…', 'Проверяем открытый профиль Anki…'))
        try {
            const active = expected ? await requireExpectedAnkiProfile(plugin, expected) : await readActiveAnkiProfile()
            const updated = expectedAnkiProfile(plugin)
            if (locked !== isAnkiProfileLockEnabled(plugin) || updated !== expected) {
                showMode()
                return
            }
            if (!locked) {
                plugin.checkSetupProfile?.(active)
                showStatus(status, automaticProfileText(plugin, t, active))
                return
            }
            const hint = !updated ? t('Use Current Profile to confirm this profile.', 'Нажмите «Привязать открытый профиль», чтобы подтвердить выбор.')
                : updated === active ? t('Profile verified.', 'Профиль проверен.')
                : t('Open the expected profile in Anki and check again.', 'Откройте в Anki привязанный профиль и повторите проверку.')
            showStatus(status, `${profileNames(t, updated, active)}\n${hint}`, Boolean(updated && updated !== active))
        } catch (error) {
            if (locked !== isAnkiProfileLockEnabled(plugin) || expected !== expectedAnkiProfile(plugin)) {
                showMode()
                return
            }
            if (waitingForAnki(error)) {
                showStatus(status, errorText(error, t))
                return
            }
            const active = error instanceof AnkiProfileError ? error.actual : undefined
            const names = locked ? profileNames(t, expected, active) : profileModeText(plugin, t)
            showStatus(status, `${names}\n${errorText(error, t)}`, true)
        } finally {
            void refreshList()
            button.setDisabled(false)
        }
    }))
    const refreshList = installProfileSelector(container, plugin, name => {
        refreshSettingsProfile.get(plugin)?.(name)
        plugin.openProfileSetup?.()
    })

}

export function showAnkiProfileProblem(plugin: MyPlugin, error: AnkiProfileError, stage?: ProblemStage, details?: string): void {
    if (plugin.isProfileSetupOpen?.() || problemDialogs.has(plugin) || settingsDialogs.has(plugin)) return
    const t = uiFor(plugin.settings)
    class ProfileProblemModal extends Modal {
        private readonly abort = new AbortController()

        onOpen(): void {
            this.modalEl.classList.add('rudonium-profile-problem')
            installModalLayout(this, t)
            const alert = this.contentEl.createDiv({ cls: 'rudonium-connection-status' })
            const icon = alert.createDiv({ cls: 'rudonium-connection-glyph' })
            const status = addStatus(alert)
            const names = this.contentEl.createDiv({ cls: 'rudonium-anki-profile-names' })
            if (details) this.contentEl.createEl('p', { text: details })
            const profileActions = this.contentEl.createDiv({ cls: 'rudonium-wrap-controls' })
            const footer = this.contentEl.createDiv({ cls: ['modal-button-container', 'rudonium-dialog-footer'] })
            footer.classList.add('rudonium-wrap-controls')
            const signal = this.abort.signal
            const indicate = (state: 'checking' | 'offline' | 'problem' | 'connected') => {
                for (const name of ['checking', 'offline', 'problem', 'connected']) alert.classList.toggle('is-' + name, name === state)
                icon.empty()
                const kind = { checking: 'info', offline: 'error', problem: 'warning', connected: 'success' } as const
                addStatusIcon(icon, kind[state])
            }
            const show = (problem: AnkiProfileError) => {
                const offline = problem.reason === 'unreachable'
                indicate(offline ? 'offline' : 'problem')
                const needsSelection = problem.reason === 'unconfigured'
                this.titleEl.setText(offline ? t('Cannot Connect to Anki', 'Нет соединения с Anki')
                    : problem.reason === 'setup' && problem.expected ? t('Different Anki Profile', 'Открыт другой профиль Anki')
                    : needsSelection || problem.reason === 'setup' ? t('Set Up Anki Profile', 'Настройте профиль Anki')
                    : stage === 'before-write' ? t('Export Stopped Before Writing', 'Экспорт остановлен до записи')
                    : t('Anki Profile Check Stopped the Operation', 'Операция остановлена при проверке профиля Anki'))
                names.empty()
                if (!offline && problem.actual) {
                    names.createEl('p', { text: profileNames(t, problem.expected ?? expectedAnkiProfile(plugin), problem.actual) })
                }
                showStatus(status, profileProblemText(problem, t))
                footer.empty()
                profileActions.empty()
                const check = footer.createEl('button', { cls: 'mod-cta', text: t('Check Connection', 'Проверить соединение') })
                const retry = async () => {
                    if (check.disabled || signal.aborted) return
                    check.disabled = true
                    indicate('checking')
                    showStatus(status, t('Connecting to Anki…', 'Проверяем соединение с Anki…'))
                    try {
                        const profile = await requireExpectedAnkiProfile(plugin, undefined, signal)
                        if (signal.aborted) return
                        this.titleEl.setText(t('Connected to Anki', 'Соединение с Anki установлено'))
                        indicate('connected')
                        names.empty()
                        names.createEl('p', { text: t(`Active in Anki · ${profile}`, `Открыт в Anki · ${profile}`) })
                        showStatus(status, t('Close this window and run the operation again.',
                            'Закройте окно и запустите операцию ещё раз.'))
                        profileActions.empty()
                        footer.empty()
                        const close = footer.createEl('button', { cls: 'mod-cta', text: t('Close', 'Закрыть'), attr: { 'data-rudonium-close-action': 'true' } })
                        close.onclick = () => this.close()
                        close.focus()
                    } catch (cause) {
                        if (signal.aborted) return
                        if (cause instanceof AnkiProfileError) show(cause)
                        else {
                            indicate('offline')
                            showStatus(status, errorText(cause, t))
                            check.disabled = false
                        }
                    }
                }
                check.onclick = retry
                if (problem.reason === 'setup') {
                    const setup = profileActions.createEl('button', { text: t('Set Up Open Profile', 'Настроить открытый профиль') })
                    setup.onclick = () => { this.close(); plugin.openProfileSetup?.() }
                }
                if (needsSelection || (problem.reason === 'mismatch' && isAnkiProfileLockEnabled(plugin))) {
                    const settings = profileActions.createEl('button', { text: t('Open Profile Settings', 'Открыть настройки профиля') })
                    settings.onclick = () => openAnkiProfileSettings(plugin, () => { void retry() })
                }
                footer.createEl('button', { text: t('Close', 'Закрыть'), attr: { 'data-rudonium-close-action': 'true' } }).onclick = () => this.close()
            }
            show(error)
        }

        onClose(): void {
            this.abort.abort()
            problemDialogs.delete(plugin)
            this.contentEl.empty()
        }
    }
    const modal = new ProfileProblemModal(plugin.app)
    problemDialogs.set(plugin, modal)
    modal.open()
}
