/*!
 * SPDX-License-Identifier: GPL-3.0-only
 * Rudonium Anki Toolkit, modified 2026-11-19. See NOTICE.md for component attribution and licenses.
 */
/**
 * Добавляет к окну общую кнопку изменения размера. Состояние прокрутки и доступное название кнопки
 * обновляются вместе с видимым размером.
 */
import { setIcon } from 'obsidian'
import { openDialogConfirmation } from './dialog-confirmation-core'
import type { Modal } from 'obsidian'
import type { UiText } from './interface-language'

let nextTitleId = 0
const pausedCommands = new WeakMap<Modal, () => void>()

/** Reconnect the original command observer after a docked form returns to its modal. */
export function resumeModalLayout(modal: Modal): void {
    const resume = pausedCommands.get(modal)
    if (!resume || !modal.modalEl.contains(modal.contentEl)) return
    pausedCommands.delete(modal)
    resume()
}

/** Preserve original close handlers. Programmatic closes after saving, plugin
 * unload and docking are deliberately outside these user-input handlers. */
function watchLegacyTextDraft(modal: Modal, t: UiText): () => void {
    const { modalEl, titleEl, contentEl } = modal
    const container = modal.containerEl ?? modalEl
    const host = modalEl.ownerDocument.defaultView
    if (!host || typeof container.addEventListener !== 'function') return () => {}
    const profileTitles = [t('Edit Sync Profile', 'Редактирование профиля папок'), t('New Sync Profile', 'Новый профиль папок')]
    const exportPrefix = t('Export Rules · ', 'Правила экспорта · ')
    let screen = '', initial: string[] = [], touched = false
    let recentField: HTMLInputElement | HTMLTextAreaElement | undefined
    let prompting: AbortController | undefined
    let replay = false

    const inspect = () => {
        const name = titleEl.textContent?.trim() ?? ''
        const profile = profileTitles.includes(name)
        if (!(profile || name.startsWith(exportPrefix)) || contentEl.querySelector('.rudonium-dialog-footer')) {
            screen = ''; touched = false; recentField = undefined
            return
        }
        const label = profile ? t('Save Profile', 'Сохранить профиль') : t('Save Rules', 'Сохранить правила')
        const save = Array.from(contentEl.querySelectorAll<HTMLButtonElement>('.modal-button-container button'))
            .find(button => button.textContent?.trim() === label)
        if (!save) { screen = ''; touched = false; recentField = undefined; return }
        const selector = profile ? 'input.rudonium-sync-profiles-name' : 'input[type="text"], input:not([type]), textarea'
        const fields = Array.from(contentEl.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>(selector))
            .filter(field => !field.readOnly && !field.closest('[hidden], [aria-hidden="true"]'))
        if (!fields.length) return
        const values = fields.map(field => field.value)
        if (screen !== name) { screen = name; initial = values; touched = false; recentField = undefined }
        return { fields, values, save }
    }
    const beforeEdit = () => { inspect() }
    const edited = (event: Event) => {
        const current = inspect()
        const field = current?.fields.find(input => input === event.target)
        if (field) { touched = true; recentField = field }
    }
    const exitGesture = (event: Event) => {
        if (!touched || replay || !modalEl.contains(contentEl)) return
        const target = event.target as HTMLElement | null
        if (!target || typeof target.closest !== 'function') return
        let action: HTMLElement | null = null
        if (event.type === 'keydown') {
            const key = event as KeyboardEvent
            if (key.key !== 'Escape' || key.defaultPrevented || key.isComposing ||
                target.closest('[aria-expanded="true"], [role="listbox"], [role="menu"]')) return
            // An opened native picker owns Escape. A closed select is just
            // another field and must still protect the draft if Escape bubbles.
            if (target.closest('select') && host.CSS?.supports('selector(select:open)') && target.closest('select:open')) return
        } else if (event.type === 'mousedown') {
            if (!target.classList.contains('modal-bg')) return
        } else {
            const control = target.closest<HTMLElement>('button, .modal-close-button')
            if (!control || !control.classList.contains('modal-close-button') &&
                !(control.closest('.modal-button-container') &&
                    [t('Cancel', 'Отмена'), t('Close', 'Закрыть')].includes(control.textContent?.trim() ?? ''))) return
            action = control
        }
        const current = inspect()
        if (!current ||
            current.values.length === initial.length && current.values.every((value, i) => value === initial[i])) return
        const hold = () => { event.preventDefault(); event.stopImmediatePropagation() }
        if (prompting || event.type === 'keydown' && (event as KeyboardEvent).repeat) { hold(); return }
        hold()
        const pending = prompting = new AbortController()
        const active = () => modalEl.isConnected && modalEl.contains(contentEl) && contentEl.contains(current.save)
        const guard = new host.MutationObserver(() => { if (!active()) pending.abort() })
        // A prompt is transient; stop watching as soon as either surface closes.
        guard.observe(modalEl.ownerDocument.body, { childList: true, subtree: true })
        void openDialogConfirmation(modal.app, t, {
            title: t('Discard unsaved edits?', 'Выйти без сохранения?'),
            message: t('The changes in this form have not been saved.', 'Изменения в этой форме ещё не сохранены.'),
            accept: t('Discard edits', 'Не сохранять'), cancel: t('Keep editing', 'Продолжить редактирование'),
            destructive: true, signal: pending.signal,
        }, installModalLayout).then(discard => {
            if (!active() || pending.signal.aborted) return
            if (discard) {
                if (!action) { modal.close(); return }
                if (!modalEl.contains(action)) return
                replay = true
                try { action.click() } finally { replay = false }
            } else if (recentField && contentEl.contains(recentField)) recentField.focus({ preventScroll: true })
        }).finally(() => { guard.disconnect(); prompting = undefined })
    }
    container.addEventListener('focusin', beforeEdit, true)
    container.addEventListener('beforeinput', beforeEdit, true)
    container.addEventListener('input', edited, true)
    container.addEventListener('click', exitGesture, true)
    container.addEventListener('mousedown', exitGesture, true)
    container.addEventListener('keydown', exitGesture, true)
    return beforeEdit
}

/** Legacy dialogs also use modal-button-container for record tools and pagination.
 * Only recognize an explicit exit in the last command group. Its original handler,
 * including any return-to-parent or stop behavior, stays in charge. */
function installWindowCommands(modal: Modal, t: UiText): void {
    const { modalEl, contentEl } = modal
    const host = modalEl.ownerDocument?.defaultView
    if (!host?.MutationObserver) return

    const snapshotForm = watchLegacyTextDraft(modal, t)
    const dialog = modalEl.closest<HTMLElement>('[role="dialog"], [role="alertdialog"]') ?? modalEl
    if (!dialog.hasAttribute('role')) dialog.setAttribute('role', 'dialog')
    if (!dialog.hasAttribute('aria-modal')) dialog.setAttribute('aria-modal', 'true')
    const cross = modalEl.querySelector<HTMLElement>('.modal-close-button')
    const defaultName = t('Close', 'Закрыть')
    let lastDeclaredName: string | undefined
    const nameNativeClose = (button?: HTMLButtonElement) => {
        if (!cross) return
        const declared = button?.textContent?.trim() || button?.getAttribute('aria-label')?.trim()
        const existing = cross.getAttribute('aria-label')
        // A window can also label the native close directly, including while its
        // final buttons are absent. Only reset a label we supplied for an old step.
        const label = declared || (existing && existing !== lastDeclaredName ? existing : defaultName)
        if (existing !== label) cross.setAttribute('aria-label', label)
        if (cross.hasAttribute('title')) cross.removeAttribute('title')
        lastDeclaredName = declared
    }
    const footer = modalEl.createDiv({ cls: ['modal-button-container', 'rudonium-dialog-footer', 'rudonium-shell-footer'] })
    const exit = footer.createEl('button', { text: defaultName, attr: { type: 'button' } })
    footer.hidden = true
    exit.onclick = () => modal.close()

    const finalLabels = new Set([
        t('Close', 'Закрыть'), t('Cancel', 'Отмена'), t('Done', 'Готово'),
        t('Hide', 'Скрыть'), t('Stop', 'Остановить'), t('Back to audit', 'Вернуться к аудиту'),
        t('Stop export', 'Остановить экспорт'), t('Stop synchronization', 'Остановить синхронизацию'),
        t('Stop after the current batch', 'Остановить после текущего пакета'),
        t('Stop after the current operation', 'Остановить после текущей операции'),
    ])
    const visible = (el: HTMLElement) => !el.closest('[hidden], [aria-hidden="true"]') &&
        el.getClientRects().length > 0
    const show = (enabled: boolean, declared?: HTMLButtonElement) => {
        contentEl.classList.toggle('rudonium-body-with-footer',
            !!contentEl.querySelector(':scope > .rudonium-dialog-footer, :scope > .rudonium-legacy-window-commands'))
        if (footer.hidden === enabled) footer.hidden = !enabled
        nameNativeClose(declared ?? (enabled ? exit : undefined))
    }
    let legacy: HTMLElement | undefined
    const markLegacy = (group?: HTMLElement) => {
        if (group === legacy) return
        legacy?.classList.remove('rudonium-legacy-window-commands')
        legacy = group
        legacy?.classList.add('rudonium-legacy-window-commands')
    }
    const refresh = () => {
        if (!modalEl.contains(contentEl)) {
            observer.disconnect()
            pausedCommands.set(modal, observeCommands)
            return
        }
        if (modal.titleEl.textContent?.trim() && !dialog.hasAttribute('aria-label') && !dialog.hasAttribute('aria-labelledby')) {
            if (!modal.titleEl.id) modal.titleEl.id = 'rudonium-dialog-title-' + (++nextTitleId)
            dialog.setAttribute('aria-labelledby', modal.titleEl.id)
        }
        snapshotForm()
        const declaredExits = Array.from(contentEl.querySelectorAll<HTMLButtonElement>(
            'button[data-rudonium-close-action="true"]')).filter(visible)
        const declaredExit = declaredExits.length === 1 ? declaredExits[0] : undefined
        const ownCommands = Array.from(contentEl.querySelectorAll<HTMLElement>('.rudonium-dialog-footer'))
        if (ownCommands.some(visible)) { markLegacy(); show(false, declaredExit); return }
        const groups = contentEl.querySelectorAll<HTMLElement>('.modal-button-container')
        let last: HTMLElement | undefined
        for (let i = groups.length - 1; i >= 0; --i) {
            if (visible(groups[i])) { last = groups[i]; break }
        }
        const exits = last ? Array.from(last.querySelectorAll<HTMLButtonElement>('button'))
            .filter(button => finalLabels.has(button.textContent?.trim() ?? '') && visible(button)) : []
        if (last && exits.length) {
            const terminal = last.parentElement === contentEl && last === contentEl.lastElementChild
            markLegacy(terminal ? last : undefined)
            const safe = exits[0]
            // Only reorder a direct, final Close/Cancel in an ordinary footer.
            // Stop/Hide, nested record tools and navigation keep the author's order.
            const label = safe.textContent?.trim()
            if (exits.length === 1 && (label === defaultName || label === t('Cancel', 'Отмена')) &&
                terminal && safe.parentElement === last && safe !== last.lastElementChild) {
                const focused = modalEl.ownerDocument.activeElement === safe
                last.appendChild(safe)
                if (focused) safe.focus({ preventScroll: true })
            }
            show(false, declaredExit)
            return
        }
        markLegacy()
        // A working screen already owns its stop/hide behavior. Never give a busy
        // or initializing screen a new way to finish a step.
        const busy = Array.from(contentEl.querySelectorAll<HTMLElement>(
            'progress, [role="progressbar"], [aria-busy="true"], button.mod-cta:disabled')).some(visible)
        show(!busy && contentEl.childElementCount > 0, declaredExit)
    }
    const observer = new host.MutationObserver(refresh)
    const observeCommands = () => {
        observer.observe(modalEl, {
            subtree: true, childList: true, characterData: true, attributes: true,
            attributeFilter: ['hidden', 'aria-hidden', 'aria-busy', 'disabled', 'aria-label', 'data-rudonium-close-action'],
        })
        // Wait until the first or restored screen is in the DOM before measuring.
        host.requestAnimationFrame(refresh)
    }
    observeCommands()
}

export function installModalLayout(modal: Modal, t: UiText): void {
    const { modalEl, titleEl, contentEl } = modal
    modalEl.classList.add('rudonium-managed-window')
    contentEl.classList.add('rudonium-window-body')
    if (modalEl.querySelector('.anki-modal-size')) return

    const control = modalEl.createEl('button', {
        cls: ['clickable-icon', 'anki-modal-size'],
        attr: { type: 'button' },
    })
    const close = modalEl.querySelector('.modal-close-button')
    if (close?.parentElement === modalEl) modalEl.insertBefore(control, close)
    control.classList.add('rudonium-modal-layout-control')
    titleEl.classList.add('rudonium-modal-title')

    let expanded = false
    const update = () => {
        const label = expanded ? t('Restore Window Size', 'Восстановить размер окна')
            : t('Expand Window', 'Развернуть окно')
        control.setAttribute('aria-label', label)
        control.setAttribute('aria-pressed', String(expanded))
        setIcon(control, expanded ? 'minimize-2' : 'maximize-2')
    }
    control.onclick = () => {
        const { scrollTop, scrollLeft } = contentEl
        expanded = !expanded
        modalEl.classList.toggle('rudonium-modal-expanded', expanded)
        contentEl.scrollTop = scrollTop
        contentEl.scrollLeft = scrollLeft
        update()
    }
    update()
    installWindowCommands(modal, t)
}
