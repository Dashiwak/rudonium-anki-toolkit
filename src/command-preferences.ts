// SPDX-License-Identifier: GPL-3.0-only
/** One action catalogue shared by the Obsidian palette, settings, ribbon and editor. */
import { Menu, Modal, Notice, Setting, setIcon } from 'obsidian'
import type { Command, Editor, MarkdownFileInfo, MarkdownView } from 'obsidian'
import type MyPlugin from '../main'
import { cursorContext, watchCustomCardContext } from './command-context'
import { uiFor } from './interface-language'
import type { UiText } from './interface-language'
import { installModalLayout } from './modal-layout'

type Mode = NonNullable<MyPlugin['settings']['COMMAND_PALETTE_MODE']>
type View = MarkdownView | MarkdownFileInfo
interface Catalogue {
    actions: Map<string, Command>
    enabled: Set<string>
    register: (command: Command) => Command
    saving?: boolean
    modal?: Modal
    menu?: Menu
}

const catalogues = new WeakMap<MyPlugin, Catalogue>()
const basic = ['anki-scan-vault', 'anki-scan-current-note', 'anki-sync-audit-default-deck',
    'anki-preview-current-card', 'anki-open-current-card']
const resume = 'resume-note-format-changes'
const groups = [
    { en: 'Sync and audit', ru: 'Синхронизация и аудит', ids:
        ['anki-scan-vault', 'anki-scan-current-note', 'anki-preview-export', 'anki-sync-audit-default-deck'] },
    { en: 'Cards and notes', ru: 'Карточки и заметки', ids:
        ['anki-create-study-card', 'anki-preview-current-card', 'anki-open-current-card', 'edit-shared-fields', 'add-anki-page-field', 'move-this-page-id'] },
    { en: 'Archives and transfer', ru: 'Архивы и перенос', ids:
        ['phone-zip-exchange', 'prepare-phone-package', 'import-zip-changes', 'migrate-page-cards'] },
    { en: 'Maintenance and IDs', ru: 'Обслуживание и ID', ids:
        ['anki-scan-vault-full', 'anki-review-duplicate-ids', 'check-cards-without-id', 'anki-check-cloud-folder',
            'anki-last-export-report', 'anki-export-operation-journal', 'anki-recover-creations',
            'move-vault-page-ids', 'convert-anki-ids-to-comments', 'convert-anki-ids-to-plain'] },
    { en: 'Setup and help', ru: 'Настройка и помощь', ids: ['ankiconnect-first-run', 'open-gitverse-support'] },
]

function title(t: UiText, action: Command): string {
    switch (action.id) {
        case 'anki-scan-current-note': return t('Sync current note', 'Синхронизировать текущую заметку')
        case 'anki-preview-export': return t('Preview sync', 'Предпросмотр синхронизации')
        case 'edit-shared-fields': return t('Shared note fields', 'Общие поля заметки')
        case 'add-anki-page-field': return t('Add page field…', 'Добавить поле страницы…')
        case 'move-this-page-id': return t('Move page ID', 'Перенести ID страницы')
        default: return action.name
    }
}

function markdown(plugin: MyPlugin): boolean {
    return plugin.app.workspace.getActiveFile()?.extension.toLowerCase() === 'md'
}

function available(plugin: MyPlugin, id: string, editor: Editor, view: View): boolean {
    if (view.file?.extension.toLowerCase() !== 'md') return false
    if (id === 'anki-create-study-card') return true
    const context = cursorContext(plugin, editor)
    switch (id) {
        case 'anki-preview-current-card': return !!context.card
        case 'anki-open-current-card': return !!context.linked
        case 'move-this-page-id': return !!context.pageLinked
        case 'add-anki-page-field': return !!context.page
        default: return true
    }
}

function paletteEntry(plugin: MyPlugin, action: Command): Command {
    // Obsidian can prefix both id and name during registration. Never mutate the canonical action.
    const copy = { ...action, name: title(uiFor(plugin.settings), action) }
    const { id, editorCallback, callback } = action
    if (editorCallback) {
        delete copy.editorCallback
        copy.editorCheckCallback = (checking, editor, view) => {
            if (!available(plugin, id, editor, view)) return false
            if (!checking) editorCallback(editor, view)
            return true
        }
    } else if (callback && (id === 'anki-scan-current-note' || id === 'edit-shared-fields')) {
        delete copy.callback
        copy.checkCallback = checking => {
            if (!markdown(plugin)) return false
            if (!checking) callback()
            return true
        }
    }
    return copy
}

function shouldRegister(plugin: MyPlugin, id: string): boolean {
    if (id === resume) return !!plugin.pendingRuleChange
    const { COMMAND_PALETTE_MODE: mode, COMMAND_PALETTE_CUSTOM: picked } = plugin.settings
    return mode === 'all' || (mode === 'custom' && picked ? picked : basic).includes(id)
}

export function registerRudoniumAction(plugin: MyPlugin, action: Command, register: Catalogue['register']): Command {
    let catalogue = catalogues.get(plugin)
    if (!catalogue) {
        catalogue = { actions: new Map(), enabled: new Set(), register }
        catalogues.set(plugin, catalogue)
        plugin.register(() => {
            const previous = catalogues.get(plugin)
            catalogues.delete(plugin)
            previous?.modal?.close()
            previous?.menu?.hide()
        })
    }
    catalogue.actions.set(action.id, action)
    if (!shouldRegister(plugin, action.id) || catalogue.enabled.has(action.id)) return action
    const command = register(paletteEntry(plugin, action))
    catalogue.enabled.add(action.id)
    return command
}

export function refreshCommandPalette(plugin: MyPlugin): void {
    const catalogue = catalogues.get(plugin)
    if (!catalogue) return
    for (const [id, action] of catalogue.actions) {
        const enabled = shouldRegister(plugin, id)
        if (enabled === catalogue.enabled.has(id)) continue
        if (enabled) {
            catalogue.register(paletteEntry(plugin, action))
            catalogue.enabled.add(id)
        } else {
            plugin.removeCommand(id)
            catalogue.enabled.delete(id)
        }
    }
}

export function invokeRudoniumAction(plugin: MyPlugin, id: string): void {
    const action = catalogues.get(plugin)?.actions.get(id)
    if ((id === 'edit-shared-fields' || id === 'anki-scan-current-note') && !markdown(plugin)) return
    action?.callback?.()
}

export async function saveCommandPreferences(plugin: MyPlugin, mode: Mode, selected?: readonly string[]): Promise<boolean> {
    const catalogue = catalogues.get(plugin)
    if (!catalogue || catalogue.saving) return false
    const settings = plugin.settings
    const previousMode = settings.COMMAND_PALETTE_MODE, previousCustom = settings.COMMAND_PALETTE_CUSTOM
    catalogue.saving = true
    try {
        settings.COMMAND_PALETTE_MODE = mode
        if (selected) settings.COMMAND_PALETTE_CUSTOM = [...new Set(selected)]
        await plugin.saveAllData()
        if (catalogues.get(plugin) !== catalogue) return false
        refreshCommandPalette(plugin)
        return true
    } catch {
        settings.COMMAND_PALETTE_MODE = previousMode
        settings.COMMAND_PALETTE_CUSTOM = previousCustom
        if (catalogues.get(plugin) === catalogue) {
            new Notice(uiFor(settings)('Could not save command settings.', 'Не удалось сохранить настройки команд.'))
        }
        return false
    } finally { catalogue.saving = false }
}

function showMenu(catalogue: Catalogue, menu: Menu, event: MouseEvent | KeyboardEvent): void {
    catalogue.menu?.hide()
    catalogue.menu = menu
    menu.onHide(() => { if (catalogue.menu === menu) catalogue.menu = undefined })
    if ('clientX' in event) menu.showAtMouseEvent(event)
    else menu.showAtPosition({ x: (event.view ?? window).innerWidth / 2, y: (event.view ?? window).innerHeight / 2 })
}

function fillEditorMenu(plugin: MyPlugin, menu: Menu, editor: Editor, view: View): void {
    const t = uiFor(plugin.settings), file = view.file
    const add = (id: string, icon: string, label?: string) => {
        const command = catalogues.get(plugin)?.actions.get(id)
        if (!command || command.editorCallback && !available(plugin, id, editor, view)) return
        menu.addItem(item => item.setIcon(icon).setTitle(label ?? title(t, command)).onClick(() => {
            if (!catalogues.has(plugin) || view.file !== file || plugin.app.workspace.getActiveFile() !== file) return
            if (!command.editorCallback) invokeRudoniumAction(plugin, id)
            else if (available(plugin, id, editor, view)) command.editorCallback(editor, view)
        }))
    }
    add('anki-create-study-card', 'square-plus')
    add('anki-preview-current-card', 'eye', t('Preview card', 'Предпросмотр карточки'))
    add('anki-open-current-card', 'external-link', t('Open card in Anki', 'Открыть карточку в Anki'))
    add('anki-scan-current-note', 'refresh-cw', t('Sync note', 'Синхронизировать заметку'))
    menu.addSeparator()
    add('edit-shared-fields', 'list')
    add('add-anki-page-field', 'square-plus')
    add('move-this-page-id', 'move')
}

function isSubmenuFactory(value: unknown): value is () => unknown {
    return typeof value === 'function'
}

export function installCommandMenus(plugin: MyPlugin, ribbon: HTMLElement, openSettings: () => void): void {
    const catalogue = catalogues.get(plugin)
    if (!catalogue) return
    watchCustomCardContext(plugin)
    plugin.registerEvent(plugin.app.workspace.on('editor-menu', (menu, editor, view) => {
        if (view.file?.extension.toLowerCase() !== 'md') return
        menu.addItem(item => {
            const name = 'Rudonium Anki Toolkit'
            item.setIcon('rudonium-anki-sync').setTitle(name)
            // Older versions lack native submenus. A regular item opens the same accessible list.
            if ('setSubmenu' in item && isSubmenuFactory(item.setSubmenu)) {
                const child = item.setSubmenu()
                if (child instanceof Menu) {
                    fillEditorMenu(plugin, child, editor, view)
                    return
                }
            }
            item.setTitle(name + '  ›').onClick(event => {
                if (!catalogues.has(plugin)) return
                const child = new Menu()
                fillEditorMenu(plugin, child, editor, view)
                showMenu(catalogue, child, event)
            })
        })
    }))
    // Handle the menu before any other ribbon listener on this same element.
    plugin.registerDomEvent(ribbon, 'contextmenu', event => {
        event.preventDefault()
        event.stopImmediatePropagation()
        const t = uiFor(plugin.settings), menu = new Menu()
        const add = (id: string, icon: string, label: string) => {
            menu.addItem(item => item.setTitle(label).setIcon(icon).onClick(() => invokeRudoniumAction(plugin, id)))
        }
        if (markdown(plugin)) add('anki-scan-current-note', 'refresh-cw', t('Sync note', 'Синхронизировать заметку'))
        add('anki-preview-export', 'eye', t('Preview sync', 'Предпросмотр синхронизации'))
        add('anki-sync-audit-default-deck', 'clipboard-check', t('Run audit', 'Провести аудит'))
        add('anki-export-operation-journal', 'notebook-text', t('Open journal', 'Открыть журнал'))
        menu.addSeparator()
        menu.addItem(item => item.setTitle(t('Rudonium settings', 'Настройки Rudonium')).setIcon('settings').onClick(openSettings))
        showMenu(catalogue, menu, event)
    }, { capture: true })
}

function selectionCount(t: UiText, count: number, total: number): string {
    return t(`Selected ${count} of ${total}`, `Выбрано ${count} из ${total}`)
}

function paletteTitle(t: UiText): string {
    return t('Commands in the Obsidian palette', 'Команды в палитре Obsidian')
}

function chosen(plugin: MyPlugin): Set<string> {
    return new Set(plugin.settings.COMMAND_PALETTE_CUSTOM ?? basic)
}

function openSelection(plugin: MyPlugin, updated: () => void): void {
    const catalogue = catalogues.get(plugin)
    if (!catalogue || catalogue.modal) return
    const t = uiFor(plugin.settings), draft = chosen(plugin)
    const modal = new Modal(plugin.app)
    catalogue.modal = modal
    modal.onClose = () => { catalogue.modal = undefined }
    modal.onOpen = () => {
        modal.titleEl.setText(paletteTitle(t))
        modal.modalEl.addClass('rudonium-command-dialog')
        const root = modal.contentEl
        const searchBar = root.createDiv('rudonium-command-search')
        setIcon(searchBar.createSpan(), 'search')
        const label = t('Search commands', 'Поиск команд')
        const search = searchBar.createEl('input', { type: 'search', placeholder: label, attr: { 'aria-label': label } })
        const status = root.createDiv('rudonium-command-count')
        const total = status.createSpan({ attr: { 'aria-live': 'polite' } })
        const filter = status.createEl('button', { type: 'button', cls: 'rudonium-command-link' })
        let onlySelected = false, filtering = false
        const list = root.createDiv('rudonium-command-list')
        const sections = groups.map((group, index) => {
            const details = list.createEl('details')
            const heading = details.createEl('summary')
            heading.createSpan({ text: t(group.en, group.ru) })
            const count = heading.createSpan()
            details.open = index < 2
            const rows = group.ids.flatMap(id => {
                const command = catalogue.actions.get(id)
                if (!command) return []
                const row = details.createEl('label')
                const check = row.createEl('input', { type: 'checkbox' })
                check.onchange = () => {
                    if (check.checked) draft.add(id)
                    else draft.delete(id)
                    update()
                }
                const text = title(t, command)
                const caption = row.createSpan({ text })
                return [{ row, check, id, caption, text }]
            })
            return { details, rows, count, expanded: details.open }
        })
        const empty = list.createDiv({ cls: 'rudonium-command-empty', text: t('No matching commands', 'Команды не найдены') })
        const footer = root.createDiv({ cls: ['modal-button-container', 'rudonium-dialog-footer'] })
        const reset = footer.createEl('button', { type: 'button', cls: 'rudonium-command-link', text: t('Restore basic', 'Вернуть основные') })
        const cancel = footer.createEl('button', { type: 'button', text: t('Cancel', 'Отмена') })
        const save = footer.createEl('button', { type: 'button', cls: 'mod-cta', text: t('Save', 'Сохранить') })
        function update(): void {
            const query = search.value.trim().toLowerCase()
            const filtered = !!query || onlySelected
            filter.setText(onlySelected ? t('Show all', 'Показать все') : t('Selected only', 'Только выбранные'))
            filter.setAttribute('aria-pressed', String(onlySelected))
            let checked = 0, size = 0, visible = 0
            for (const section of sections) {
                const { details, rows, count } = section
                let shown = 0, picked = 0
                for (const { id, row, check, text, caption } of rows) {
                    check.checked = draft.has(id)
                    if (check.checked) picked++
                    const start = text.toLowerCase().indexOf(query)
                    row.hidden = (onlySelected && !check.checked) || start < 0
                    if (row.hidden) continue
                    shown++
                    if (query) {
                        caption.setText(text.slice(0, start))
                        caption.createEl('mark', { text: text.slice(start, start + query.length) })
                        caption.append(text.slice(start + query.length))
                    } else caption.setText(text)
                }
                if (!filtering && filtered) section.expanded = details.open
                if (filtered || filtering) details.open = filtered || section.expanded
                details.hidden = !shown
                count.setText(t(`${picked} of ${rows.length}`, `${picked} из ${rows.length}`))
                checked += picked
                size += rows.length
                visible += shown
            }
            total.setText(selectionCount(t, checked, size))
            empty.hidden = !!visible
            filtering = filtered
        }
        search.oninput = update
        filter.onclick = () => { onlySelected = !onlySelected; update() }
        reset.onclick = () => {
            draft.clear()
            for (const id of basic) draft.add(id)
            search.value = ''
            onlySelected = false
            update()
        }
        cancel.onclick = () => modal.close()
        save.onclick = () => {
            save.disabled = true
            void saveCommandPreferences(plugin, 'custom', [...draft]).then(ok => {
                save.disabled = false
                if (!ok) return
                updated()
                if (catalogue.modal === modal) modal.close()
            })
        }
        update()
        installModalLayout(modal, t)
        search.focus()
    }
    modal.open()
}

export function installCommandSettings(parent: HTMLElement, plugin: MyPlugin): void {
    const t = uiFor(plugin.settings)
    const row = new Setting(parent).setName(paletteTitle(t)).setClass('rudonium-command-mode')
    let configure: HTMLButtonElement
    const render = () => {
        const mode = plugin.settings.COMMAND_PALETTE_MODE ?? 'basic'
        const available = catalogues.get(plugin)?.actions
        const ids = groups.flatMap(group => group.ids).filter(id => available?.has(id))
        const selected = chosen(plugin)
        configure.hidden = mode !== 'custom'
        row.setDesc(mode === 'basic' ? t('Five basic commands', 'Пять основных команд')
            : mode === 'all' ? t('All commands', 'Все команды')
            : selectionCount(t, ids.filter(id => selected.has(id)).length, ids.length))
    }
    row.addDropdown(control => {
        control.addOption('basic', t('Basic', 'Основные')).addOption('all', t('All', 'Все'))
            .addOption('custom', t('Custom', 'Пользовательские'))
            .setValue(plugin.settings.COMMAND_PALETTE_MODE ?? 'basic')
            .onChange(async mode => {
                if (mode !== 'basic' && mode !== 'all' && mode !== 'custom') return
                row.setDisabled(true)
                await saveCommandPreferences(plugin, mode)
                control.setValue(plugin.settings.COMMAND_PALETTE_MODE ?? 'basic')
                row.setDisabled(false)
                render()
            })
    }).addButton(button => {
        configure = button.buttonEl
        button.setButtonText(t('Configure…', 'Настроить…')).onClick(() => openSelection(plugin, render))
    })
    render()
}
