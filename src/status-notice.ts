/*! SPDX-License-Identifier: GPL-3.0-only */
import { Notice } from 'obsidian'
import type { SkippedRun } from './skipped-run'
import type { UiText } from './interface-language'

export type StatusKind = 'success' | 'warning' | 'error' | 'info'

const glyphs: Record<StatusKind, string> = { success: '✓', warning: '!', error: '×', info: 'i' }

/** The neighboring message describes the result in words, including in high-contrast mode. */
export function addStatusIcon(parent: HTMLElement, kind: StatusKind): HTMLElement {
    return parent.createSpan({ text: glyphs[kind], cls: ['rudonium-status-icon', 'is-' + kind],
        attr: { 'aria-hidden': 'true' } })
}

const noticeStacks = new WeakMap<HTMLElement, MutationObserver>()

/** Only enlarge Obsidian's shared stack while it contains notices requiring that space. */
export function updateNoticeStack(notice: HTMLElement | undefined): void {
    const stack = notice?.parentElement?.closest<HTMLElement>('.notice-container')
    const host = stack?.ownerDocument.defaultView
    if (!stack || !host?.MutationObserver) return
    const refresh = () => {
        const active = !!stack.querySelector('.rudonium-native-notice')
        stack.classList.toggle('rudonium-notice-stack', active)
        stack.classList.toggle('rudonium-wide-notice-stack', !!stack.querySelector('.rudonium-native-issue, .rudonium-native-summary'))
        if (!active) {
            noticeStacks.get(stack)?.disconnect()
            noticeStacks.delete(stack)
        }
    }
    if (!noticeStacks.has(stack)) {
        const observer = new host.MutationObserver(refresh)
        observer.observe(stack, { childList: true })
        noticeStacks.set(stack, observer)
    }
    refresh()
}

interface StatusActions {
    /** Only final sync/export summaries opt in. Decision and progress notices use their own lifecycle. */
    resultFor?: SyncResultHost
    skippedRun?: SkippedRun
    skippedRunComplete?: boolean
    duration?: number
    audit?: () => void
    duplicates?: () => void
    fields?: () => void
}

interface ResultSettings {
    SYNC_RESULT_AUTO_CLOSE?: boolean
    SYNC_RESULT_SECONDS?: number
}

export interface SkippedResultDisplay {
    run: SkippedRun
    message: string
    t: UiText
    content: HTMLElement
    actions: HTMLElement
    hold: (open: boolean) => void
}

export interface SyncResultHost {
    renderSkippedResult?(display: SkippedResultDisplay): () => void
    settings: ResultSettings
    saveAllData(): Promise<void>
    register?(cleanup: () => void): void
}

interface ResultState {
    saving: boolean
    current?: { hide(): void; refresh(): void }
    panel?: () => void
}

const resultStates = new WeakMap<SyncResultHost, ResultState>()
export const defaultResultSeconds = 5
export const maxResultSeconds = 300

export function syncResultSeconds(settings: ResultSettings): number {
    const value = settings.SYNC_RESULT_SECONDS
    return Number.isInteger(value) && value >= 1 && value <= maxResultSeconds ? value : defaultResultSeconds
}

function stateFor(plugin: SyncResultHost): ResultState {
    let state = resultStates.get(plugin)
    if (!state) {
        state = { saving: false }
        resultStates.set(plugin, state)
        plugin.register?.(() => {
            state.current?.hide()
            state.panel = undefined
            resultStates.delete(plugin)
        })
    }
    return state
}

export function mountSyncResultPreferences(plugin: SyncResultHost, refresh: (saving: boolean) => void): () => void {
    const state = stateFor(plugin)
    const panel = () => refresh(state.saving)
    state.panel = panel
    panel()
    return () => { if (state.panel === panel) state.panel = undefined }
}

export async function saveSyncResultPreference<K extends keyof ResultSettings>(
    plugin: SyncResultHost, key: K, value: ResultSettings[K], t: UiText,
): Promise<void> {
    const state = stateFor(plugin)
    if (state.saving || plugin.settings[key] === value) return
    const previous = plugin.settings[key]
    state.saving = true
    plugin.settings[key] = value
    const refresh = () => { state.current?.refresh(); state.panel?.() }
    refresh()
    try { await plugin.saveAllData() }
    catch {
        if (previous === undefined) delete plugin.settings[key]
        else plugin.settings[key] = previous
        new Notice(t('Could not save the notification setting. Try again.',
            'Не удалось сохранить настройку уведомлений. Попробуйте ещё раз.'))
    } finally { state.saving = false; refresh() }
}

export function showStatusNotice(message: string, t: UiText, kind: StatusKind, options: StatusActions = {}): Notice {
    const plugin = options.resultFor
    const duration = options.duration ?? (kind === 'success' || kind === 'info' ? 4500 : 15000)
    if (typeof createFragment !== 'function') {
        if (!plugin) return new Notice(message, duration)
        return new Notice(message, plugin.settings.SYNC_RESULT_AUTO_CLOSE !== false ? syncResultSeconds(plugin.settings) * 1000 : 0)
    }
    const run = options.skippedRun?.total ? options.skippedRun : undefined
    const interactive = !!run && typeof plugin?.renderSkippedResult === 'function'
    let reading = false
    let refreshTimer: (() => void) | undefined
    let dispose: (() => void) | undefined
    const fragment = createFragment()
    const row = fragment.createDiv({ cls: 'rudonium-status-row', attr: { role: kind === 'error' ? 'alert' : 'status' } })
    addStatusIcon(row, kind)
    const description = plugin ? row.createDiv() : row
    if (plugin) {
        // The summary's first line is an outcome supplied by the sync engine. Promote a confirmed
        // no-change outcome to the heading and keep the remaining lines, including skip counts, below.
        const firstBreak = message.indexOf('\n')
        const firstLine = firstBreak < 0 ? message : message.slice(0, firstBreak)
        const unchanged = kind !== 'error' && firstLine === t('No changes.', 'Изменений нет.')
        const title = unchanged ? t('No changes', 'Изменений нет')
            : run && options.skippedRunComplete && kind !== 'error'
                ? t('Sync complete with skipped notes', 'Синхронизация завершена с пропусками')
            : kind === 'success' ? t('Sync complete', 'Синхронизация завершена')
            : kind === 'error' ? t('Sync error', 'Ошибка синхронизации') : t('Sync result', 'Результат синхронизации')
        if (unchanged) message = firstBreak < 0 ? '' : message.slice(firstBreak + 1)
        description.createEl('strong', { text: title, cls: 'rudonium-sync-summary-title' })
    }
    if (message && !interactive) description.createDiv({ text: message, cls: 'rudonium-status-text' })
    let notice: Notice
    if (plugin || options.audit || options.duplicates || options.fields) {
        const actions = fragment.createDiv({ cls: 'rudonium-notice-actions' })
        const add = (name: string, run?: () => void, primary = false) => {
            if (!primary && !run) return
            const button = actions.createEl('button', { text: name, attr: { type: 'button' } })
            if (primary) button.classList.add('mod-cta')
            button.onclick = event => {
                event.stopPropagation()
                if (button.disabled) return
                button.disabled = true
                notice.hide()
                run?.()
            }
        }
        if (interactive) {
            dispose = plugin.renderSkippedResult({
                run, message, t, content: description, actions,
                hold: open => { reading = open; refreshTimer?.() },
            })
        }
        if (!plugin || !options.skippedRun || run) add(t('Run Audit', 'Провести аудит'), options.audit)
        add(t('Review Duplicates', 'Посмотреть повторения'), options.duplicates)
        add(t('Review fields', 'Проверить поля'), options.fields)
        if (plugin) add(t('Close', 'Закрыть'), undefined, true)
    }
    if (plugin) {
        const state = stateFor(plugin)
        state.current?.hide()
        let timer: number | undefined
        let closed = false
        let hovering = false
        let focused = false
        const clear = () => { if (timer !== undefined) window.clearTimeout(timer); timer = undefined }
        const refresh = () => {
            clear()
            if (closed || reading || hovering || focused || state.saving || plugin.settings.SYNC_RESULT_AUTO_CLOSE === false) return
            timer = window.setTimeout(() => notice.hide(), syncResultSeconds(plugin.settings) * 1000)
        }
        refreshTimer = refresh
        notice = new class extends Notice {
            hide(): void {
                if (closed) return
                closed = true
                clear()
                dispose?.()
                if (state.current?.refresh === refresh) state.current = undefined
                super.hide()
            }
        }(fragment, 0)
        state.current = { hide: () => notice.hide(), refresh }
        if (interactive) notice.containerEl?.classList.add('rudonium-skipped-summary')
        const el = notice.containerEl
        if (el) {
            el.classList.add('rudonium-native-summary')
            el.onpointerenter = () => { hovering = true; clear() }
            el.onpointerleave = () => { hovering = false; refresh() }
            el.addEventListener('focusin', () => { focused = true; clear() })
            el.addEventListener('focusout', event => { focused = el.contains(event.relatedTarget as Node | null); refresh() })
        }
        // Obsidian dismisses ordinary notices on click. Only actions should dismiss this one.
        notice.messageEl?.addEventListener('click', event => event.stopPropagation())
        refresh()
    } else notice = new Notice(fragment, duration)
    notice.containerEl?.classList.add('rudonium-native-notice', 'rudonium-native-status')
    updateNoticeStack(notice.containerEl)
    notice.messageEl?.classList.add('rudonium-notice-message')
    return notice
}
