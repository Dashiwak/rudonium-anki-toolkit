/*!
 * SPDX-License-Identifier: GPL-3.0-only
 * Rudonium Anki Toolkit, modified 2026-11-19. See NOTICE.md for component attribution and licenses.
 */
/**
 * Создаёт группы настроек и сохраняет их раскрытие при перерисовке. Стабильный идентификатор
 * группы позволяет восстановить выбор между открытиями окна.
 */
import type MyPlugin from '../main'
import type { UiText } from './interface-language'

type LayoutSettings = Pick<MyPlugin, 'settings'> & { app?: LayoutStorage }
export type LayoutStorage = MyPlugin['app'] & {
    loadLocalStorage?(key: string): unknown
    saveLocalStorage?(key: string, value: unknown): void
}
// Temporary search expansions must never be written to the user's section preferences.
const searchExpansions = new WeakSet<HTMLDetailsElement>()
const filters = new WeakMap<HTMLElement, { input: HTMLInputElement; restore: () => void }>()
const layoutKey = 'rudonium-anki-toolkit:settings-sections-v1'
const openGroups = new WeakMap<LayoutSettings, Map<string, boolean>>()

function remembered(plugin: LayoutSettings): Map<string, boolean> {
    let state = openGroups.get(plugin)
    if (state) return state
    state = new Map()
    try {
        const stored: unknown = plugin.app?.loadLocalStorage?.(layoutKey)
        if (stored && typeof stored === 'object' && !Array.isArray(stored)) {
            for (const [key, open] of Object.entries(stored)) if (typeof open === 'boolean') state.set(key, open)
        }
    } catch { /* Keep the layout in memory if local storage is unavailable. */ }
    openGroups.set(plugin, state)
    return state
}

function persist(plugin: LayoutSettings, groups: Map<string, boolean>): void {
    try { plugin.app?.saveLocalStorage?.(layoutKey, Object.fromEntries(groups)) }
    catch { /* The current session still retains these preferences. */ }
}

export function rememberGroup(details: HTMLDetailsElement, plugin: LayoutSettings, key: string, initial = false): void {
    if (details.getAttribute('data-rudonium-settings-group')) return
    details.setAttribute('data-rudonium-settings-group', key)
    const groups = remembered(plugin)
    if (!groups.has(key)) groups.set(key, initial)
    details.open = groups.get(key) ?? initial
    const previous = details.ontoggle
    details.ontoggle = event => {
        previous?.call(details, event)
        if (searchExpansions.has(details) || details.isConnected === false || (groups.get(key) ?? initial) === details.open) return
        groups.set(key, details.open)
        persist(plugin, groups)
    }
}

export function createSettingsGroup(container: HTMLElement, plugin: LayoutSettings, key: string,
    title: string, description?: string, open = false): HTMLElement {
    const details = container.createEl('details', { cls: ['rudonium-settings-group', 'anki-settings-disclosure'] })
    details.createEl('summary', { text: title })
    const body = details.createDiv({ cls: 'rudonium-settings-group-body' })
    if (description) body.createEl('p', { text: description })
    rememberGroup(details, plugin, key, open)
    return body
}

export function renderSettingsGroup(container: HTMLElement, plugin: LayoutSettings, key: string, title: string,
    render: (body: HTMLElement) => void, description?: string, open = false): HTMLElement {
    const body = createSettingsGroup(container, plugin, key, title, description, open)
    render(body)
    const heading = Array.from(body.querySelectorAll<HTMLElement>('.setting-item-heading, h3, h4'))
        .find(element => element.textContent?.trim() === title)
    heading?.remove()
    return body
}

export function finalizeSettingsLayout(container: HTMLElement, _plugin: LayoutSettings): void {
    container.classList.add('rudonium-settings-pane')
}

export function saveSettingsLayout(container: HTMLElement, plugin: LayoutSettings): void {
    const groups = remembered(plugin)
    let changed = false
    for (const details of Array.from(container.querySelectorAll<HTMLDetailsElement>('details[data-rudonium-settings-group]'))) {
        if (searchExpansions.has(details)) continue
        const key = details.getAttribute('data-rudonium-settings-group')
        if (key && (groups.get(key) ?? false) !== details.open) {
            groups.set(key, details.open)
            changed = true
        }
    }
    if (changed) persist(plugin, groups)
}

export function setAllSettingsGroupsOpen(container: HTMLElement, plugin: LayoutSettings, open: boolean): void {
    for (const details of Array.from(container.querySelectorAll<HTMLDetailsElement>('details'))) {
        if (details.closest?.('.rudonium-marker-actions-menu')) continue
        details.open = open
    }
    saveSettingsLayout(container, plugin)
}

export function redrawSettingsPreservingLayout(container: HTMLElement, plugin: LayoutSettings, redraw: () => void): void {
    saveSettingsLayout(container, plugin)
    const queries = Array.from(container.querySelectorAll<HTMLInputElement>('input[type="search"]')).map(input => input.value)
    const scroll: Array<{ element: HTMLElement; top: number; left: number }> = []
    for (let element: HTMLElement | null = container; element; element = element.parentElement) {
        scroll.push({ element, top: element.scrollTop, left: element.scrollLeft })
    }
    redraw()
    const inputs = Array.from(container.querySelectorAll<HTMLInputElement>('input[type="search"]'))
    queries.forEach((query, index) => {
        const input = inputs[index]
        if (!input || input.value === query) return
        input.value = query
        input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    for (const { element, top, left } of scroll) { element.scrollTop = top; element.scrollLeft = left }
}

export function clearSettingsFilter(pane: HTMLElement): void {
    const current = filters.get(pane)
    if (current) {
        current.input.value = ''
        current.restore()
        filters.delete(pane)
    }
}

/** Keep users' punctuation literal and highlight adjacent query terms as one phrase. */
export function settingsSearchPattern(words: readonly string[]): RegExp {
    const escape = (word: string) => word.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&').replace(/[её]/giu, '[её]')
    const terms = [...new Set(words)].sort((a, b) => b.length - a.length).map(escape)
    const phrase = words.map(escape).join('\\s+')
    return new RegExp([phrase, ...terms].join('|'), 'giu')
}

function highlightSettingsMatches(section: HTMLElement, pattern: RegExp, marks: HTMLElement[]): void {
    const doc = section.ownerDocument
    if (!doc?.createTreeWalker) return
    const walker = doc.createTreeWalker(section, 4) // SHOW_TEXT in the owning window
    const nodes: Text[] = []
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        if (node.parentElement?.closest('input, textarea, select, [contenteditable=true], [data-rudonium-search-hidden]')) continue
        nodes.push(node as Text)
    }
    for (const node of nodes) {
        const matches = Array.from(node.data.matchAll(pattern))
        if (!matches.length) continue
        const parent = node.parentElement
        if (!parent || !parent.createEl) continue
        const fragment = doc.createDocumentFragment()
        let start = 0
        for (const match of matches) {
            fragment.append(node.data.slice(start, match.index))
            const mark = parent.createEl('mark', { cls: 'rudonium-settings-match', text: match[0] })
            fragment.append(mark)
            marks.push(mark)
            start = match.index + match[0].length
        }
        fragment.append(node.data.slice(start))
        node.replaceWith(fragment)
    }
}

export function installSettingsFilter(header: HTMLElement, pane: HTMLElement, plugin: LayoutSettings, t: UiText): void {
    const tools = header.createDiv({ cls: 'rudonium-pane-search-tools' })
    const label = t('Search all settings', 'Поиск по всем настройкам')
    const input = tools.createEl('input', { cls: 'rudonium-pane-search', attr: {
        type: 'search', placeholder: label, 'aria-label': label, autocomplete: 'off', spellcheck: 'false',
    } })
    const message = tools.createDiv({ cls: 'rudonium-search-result', attr: { role: 'status' } })
    const original = new Map<HTMLDetailsElement, boolean>()
    const hidden = new Set<HTMLElement>()
    const marks: HTMLElement[] = []
    let observer: MutationObserver | undefined
    const revealRows = () => {
        const parents = new Set<Node>()
        for (const mark of marks) {
            if (mark.parentNode) parents.add(mark.parentNode)
            mark.replaceWith(mark.textContent ?? '')
        }
        marks.length = 0
        for (const parent of parents) parent.normalize()
        for (const element of hidden) element.removeAttribute('data-rudonium-search-hidden')
        hidden.clear()
    }
    const restore = () => {
        pane.removeAttribute('data-rudonium-filtering')
        observer?.disconnect()
        observer = undefined
        revealRows()
        for (const [details, wasOpen] of original) {
            details.open = wasOpen
            searchExpansions.delete(details)
        }
        original.clear()
        message.textContent = ''
    }
    const hide = (element: HTMLElement) => {
        element.setAttribute('data-rudonium-search-hidden', '')
        hidden.add(element)
    }
    const normalize = (text: string) => text.toLocaleLowerCase().replace(/ё/g, 'е')
    const filter = () => {
        const words = normalize(input.value.trim()).split(/\s+/u).filter(Boolean)
        if (!words.length) { restore(); return }
        pane.setAttribute('data-rudonium-filtering', '')
        const matches = (text: string) => {
            const haystack = normalize(text)
            return words.every(word => haystack.includes(word))
        }
        observer?.disconnect()
        const pattern = settingsSearchPattern(words)
        if (!original.size) saveSettingsLayout(pane, plugin)
        revealRows()
        let found = false
        for (const section of Array.from(pane.querySelectorAll<HTMLElement>('[data-rudonium-search-title]'))) {
            const title = [section.getAttribute('data-rudonium-tab-name'), section.getAttribute('data-rudonium-search-title')].join(' ')
            const details = Array.from(section.querySelectorAll<HTMLDetailsElement>('details'))
                .filter(group => !group.closest?.('.rudonium-marker-actions-menu'))
            for (const group of details) if (!original.has(group)) {
                original.set(group, group.open)
                searchExpansions.add(group)
            }
            const namedGroups = details.filter(group => matches(group.querySelector(':scope > summary')?.textContent ?? ''))
            const rows = Array.from(section.querySelectorAll<HTMLElement>('.setting-item:not(.rudonium-errors-master)'))
            const matching = new Set(rows.filter(row => {
                const controls = Array.from(row.querySelectorAll<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>(
                    'input[type="text"], input:not([type]), textarea, select'))
                const values = controls.map(control => control.value).join(' ')
                return matches(title + ' ' + (row.textContent ?? '') + ' ' + values) ||
                    namedGroups.some(group => group.contains(row))
            }))
            const whole = matches(title) || (!matching.size && (
                matches(title + ' ' + (section.getAttribute('data-rudonium-search-aliases') ?? '')) ||
                matches(section.textContent ?? '')))
            if (!whole && !matching.size) { hide(section); continue }
            found = true
            for (const row of rows) if (!whole && !matching.has(row)) hide(row)
            for (const group of details) {
                const nested = group.parentElement?.closest('details')
                const hasMatch = namedGroups.some(named => group.contains(named)) || Array.from(matching).some(row => group.contains(row))
                if (!nested || hasMatch || (!rows.length && matches(group.textContent ?? ''))) group.open = true
                else {
                    group.open = original.get(group) ?? false
                    if (!whole) hide(group)
                }
            }
            highlightSettingsMatches(section, pattern, marks)
        }
        const result = found ? '' : t('No matching settings.', 'Подходящие настройки не найдены.')
        if (message.textContent !== result) message.textContent = result
        const Observer = pane.ownerDocument?.defaultView?.MutationObserver
        if (Observer) {
            observer ??= new Observer(filter)
            observer.observe(pane, { childList: true, characterData: true, subtree: true })
        }
    }
    const own = () => {
        if (!pane.contains(input)) return false
        const previous = filters.get(pane)
        if (previous?.input !== input) {
            const saved = previous?.input.value
            previous?.restore()
            if (saved && !input.value) input.value = saved
            filters.set(pane, { input, restore })
        }
        return true
    }
    input.oninput = () => { if (own()) filter() }
    input.onkeydown = event => {
        if (event.key !== 'Escape' || event.isComposing || !input.value) return
        event.preventDefault()
        event.stopPropagation()
        input.value = ''
        restore()
    }
    // Definitions may initially render off-tab (Obsidian's global search), or remount together on a language change.
    void Promise.resolve().then(() => { if (pane.contains(input) && own() && input.value) filter() })
}

export type PaneTab = 'home' | 'cards' | 'sync' | 'tools' | 'interface'

export function paneTabNames(t: UiText): Record<PaneTab, string> {
    return {
        home: t('General', 'Основные'), cards: t('Cards', 'Карточки'), sync: t('Sync', 'Синхронизация'),
        tools: t('Tools', 'Инструменты'), interface: t('Interface', 'Интерфейс'),
    }
}

// Keep the native SettingDefinitionItem rows intact. A search result rendered by Obsidian
// outside this pane must never be hidden by the user's current tab.
const lastTab = new WeakMap<LayoutSettings, PaneTab>()

export function installPaneTabs(header: HTMLElement, pane: HTMLElement, plugin: LayoutSettings, t: UiText): void {
    const names = paneTabNames(t)
    const keys = Object.keys(names) as PaneTab[]
    const nav = header.createDiv({ cls: 'rudonium-pane-tabs', attr: { role: 'tablist',
        'aria-label': t('Rudonium settings', 'Настройки Rudonium') } })
    const select = (key: PaneTab, fromUser: boolean) => {
        if (fromUser) {
            const filter = filters.get(pane)
            if (filter?.input.value) {
                filter.input.value = ''
                filter.restore()
            }
            lastTab.set(plugin, key)
        }
        pane.setAttribute('data-rudonium-selected-tab', key)
        for (const [index, control] of tabs.entries()) {
            const selected = key === keys[index]
            control.setAttribute('aria-selected', String(selected))
            control.tabIndex = selected ? 0 : -1
            if (selected && fromUser) {
                control.focus({ preventScroll: true })
                control.scrollIntoView({ block: 'nearest', inline: 'nearest' })
            }
        }
    }
    const tabs = keys.map((key, index) => {
        const button = nav.createEl('button', { type: 'button', text: names[key], cls: 'rudonium-pane-tab',
            attr: { role: 'tab', 'data-rudonium-target': key } })
        button.onclick = () => select(key, true)
        button.onkeydown = event => {
            const next = event.key === 'ArrowRight' ? (index + 1) % keys.length
                : event.key === 'ArrowLeft' ? (index + keys.length - 1) % keys.length
                : event.key === 'Home' ? 0 : event.key === 'End' ? keys.length - 1 : -1
            if (next < 0) return
            event.preventDefault()
            select(keys[next], true)
        }
        return button
    })
    if (pane.contains(header)) select(lastTab.get(plugin) ?? 'home', false)
    else void Promise.resolve().then(() => {
        if (pane.contains(header)) select(lastTab.get(plugin) ?? 'home', false)
    })
}
