/*!
 * SPDX-License-Identifier: GPL-3.0-only
 * Rudonium Anki Toolkit, modified 2026-11-19. See NOTICE.md for component attribution and licenses.
 */
/**
 * Открывает нужное место в файле Obsidian и учитывает окно, из которого пользователь перешёл.
 * Номера строк и смещения следует брать из актуальной версии файла.
 */
import { ItemView, MarkdownView, Modal, TFile } from 'obsidian'
import type { App, Editor, WorkspaceLeaf } from 'obsidian'
import type MyPlugin from '../main'
import { uiFor } from './interface-language'
import { resumeModalLayout } from './modal-layout'
import type { UiText } from './interface-language'

export interface NavigationOrigin {
    modal: Modal
    isClosed: () => boolean
    returnAction?: { label: string; trigger: HTMLElement }
}

type SettingsDialog = {
    close: () => void | Promise<void>
    open?: () => void
    openTabById?: (id: string) => unknown
    activeTab?: { id?: string; containerEl?: HTMLElement }
    containerEl?: HTMLElement
}

const reviewType = 'rudonium-anki-record-review'
const owners = new WeakMap<App, MyPlugin>()
const recovered = new WeakMap<App, Set<ReviewModal>>()
const navigation = new WeakMap<App, Promise<void>>()
const editorTabs = new WeakMap<App, { leaf: WorkspaceLeaf; path: string }>()

function openSettingsDialog(app: App): SettingsDialog | undefined {
    const settings = (app as App & { setting?: SettingsDialog }).setting
    if (!settings || typeof settings.close !== 'function') return
    // Obsidian versions expose either the dialog shell or the current settings tab.
    // A cached tab can stay mounted in a hidden container after settings were dismissed.
    const shown = (el?: HTMLElement) => el?.isConnected && !el.hidden &&
        (typeof el.getClientRects !== 'function' || el.getClientRects().length > 0)
    return shown(settings.activeTab?.containerEl) || shown(settings.containerEl) ? settings : undefined
}

// Obsidian owns the modal keyboard scope. Closing its shell releases that scope before
// moving the original title and content nodes (including all controls) into a workspace leaf.
export abstract class ReviewModal extends Modal {
    dock?: RecordReviewView
    private parent?: ReviewModal
    private readonly children = new Set<ReviewModal>()
    private sourceReturn?: HTMLElement
    private released = false
    protected resumingReview = false
    protected get guardTabClose(): boolean { return false }
    get needsTabGuard(): boolean { return this.guardTabClose || this.children.size > 0 }
    private anchors?: { title: Comment; content: Comment }
    protected abstract releaseReview(): void

    get parentReview(): ReviewModal | undefined { return this.parent }
    set parentReview(parent: ReviewModal | undefined) {
        this.parent?.children.delete(this)
        this.parent = parent
        parent?.children.add(this)
    }

    onClose(): void {
        if (this.dock || this.released) return
        this.sourceReturn?.remove()
        this.sourceReturn = undefined
        this.released = true
        recovered.get(this.app)?.delete(this)
        this.parentReview = undefined
        this.releaseReview()
    }

    moveTo(view: RecordReviewView): void {
        if (this.dock === view || this.released) return
        const previous = this.dock
        const scroller = previous?.contentEl ?? this.contentEl
        const position = { top: scroller.scrollTop, left: scroller.scrollLeft }
        this.dock = view
        this.shouldRestoreSelection = false
        if (previous) previous.unmount()
        else {
            const doc = this.contentEl.ownerDocument
            if (doc.createComment) {
                this.anchors?.title.remove(); this.anchors?.content.remove()
                this.anchors = { title: doc.createComment(''), content: doc.createComment('') }
                this.titleEl.before(this.anchors.title)
                this.contentEl.before(this.anchors.content)
            }
            recovered.get(this.app)?.delete(this)
            super.close()
        }
        view.mount(this, position)
    }

    offerSourceReturn(view: MarkdownView, action: NonNullable<NavigationOrigin['returnAction']>): void {
        if (!this.dock || this.released) return
        this.sourceReturn?.remove()
        const button = view.addAction('list-checks', action.label, () => {
            const dock = this.dock
            if (!dock || this.released) return
            if (this.children.size) {
                void this.app.workspace.revealLeaf(dock.leaf)
                return
            }
            this.restoreWindow(dock)
            dock.leaf.detach()
            if (action.trigger.isConnected) action.trigger.focus({preventScroll: true})
        })
        button.createSpan({ text: action.label })
        button.classList.add('rudonium-audit-return')
        this.sourceReturn = button
    }

    restoreWindow(view: RecordReviewView): void {
        if (this.dock !== view || this.released) return
        this.sourceReturn?.remove()
        this.sourceReturn = undefined
        view.unmount()
        this.dock = undefined
        const { scrollTop, scrollLeft } = view.contentEl
        if (this.anchors && this.modalEl.contains(this.anchors.title) && this.modalEl.contains(this.anchors.content)) {
            this.anchors.title.replaceWith(this.titleEl)
            this.anchors.content.replaceWith(this.contentEl)
            this.anchors = undefined
        } else this.modalEl.append(this.titleEl, this.contentEl)
        this.titleEl.classList.remove('rudonium-docked-title')
        this.contentEl.classList.remove('rudonium-docked-content')
        recovered.get(this.app)?.add(this)
        this.resumingReview = true
        try { super.open() } finally { this.resumingReview = false }
        resumeModalLayout(this)
        this.contentEl.scrollTop = scrollTop
        this.contentEl.scrollLeft = scrollLeft
    }

    unloadRecovery(): void { super.close() }

    dismissFromTab(): void {
        // A live child still owns its parent's result or draft.
        if (!this.children.size) this.close()
    }

    close(): void {
        if (this.released) return
        const dock = this.dock
        if (!dock) { super.close(); return }
        dock.release()
        if (!dock.closing) dock.leaf.detach()
    }
}

class RecordReviewView extends ItemView {
    private review?: ReviewModal
    closing = false
    reserved = false
    private position?: { top: number; left: number }
    private resize?: ResizeObserver
    private settingsButton?: HTMLButtonElement
    private readonly t: UiText

    constructor(leaf: WorkspaceLeaf, private readonly plugin: MyPlugin) {
        super(leaf)
        this.t = uiFor(plugin.settings)
    }

    getViewType(): string { return reviewType }
    getDisplayText(): string { return this.t('Anki review', 'Проверка Anki') }
    getIcon(): string { return 'list-checks' }
    get available(): boolean { return !this.closing && !this.reserved && this.review === undefined }

    async onOpen(): Promise<void> {
        const Observer = this.contentEl.ownerDocument.defaultView?.ResizeObserver
        if (Observer) {
            this.resize = new Observer(() => { if (this.contentEl.clientHeight) this.restorePosition(true) })
            this.resize.observe(this.contentEl)
        }
        this.contentEl.createEl('p', { text: this.t('Open a record from an audit to view its report here.',
            'Откройте запись из аудита, чтобы видеть отчёт рядом с заметкой.') })
        this.offerSettings()
    }

    mount(review: ReviewModal, position: { top: number; left: number }): void {
        this.review = review
        this.contentEl.empty()
        this.settingsButton = undefined
        this.contentEl.append(review.titleEl, review.contentEl)
        review.titleEl.classList.add('rudonium-docked-title')
        review.contentEl.classList.add('rudonium-docked-content')
        this.position = position
        this.restorePosition()
    }

    restorePosition(visible = false): void {
        if (!this.position) return
        this.contentEl.scrollTop = this.position.top
        this.contentEl.scrollLeft = this.position.left
        if (visible || this.contentEl.scrollTop === this.position.top && this.contentEl.scrollLeft === this.position.left) this.position = undefined
    }

    offerSettings(dialog?: SettingsDialog): void {
        const settings = dialog ?? (this.app as App & { setting?: SettingsDialog }).setting
        if (typeof settings?.open !== 'function' || typeof settings.openTabById !== 'function') return
        const id = dialog?.activeTab?.id ?? this.plugin.manifest.id
        const top = dialog?.activeTab?.containerEl?.scrollTop ?? 0
        const button = this.settingsButton ?? this.contentEl.createEl('button', {
            text: this.t('Return to settings', 'Вернуться к настройкам'),
        })
        this.settingsButton = button
        button.onclick = () => {
            settings.open?.()
            settings.openTabById?.(id)
            const tab = settings.activeTab?.containerEl
            if (tab && top) tab.ownerDocument.defaultView?.requestAnimationFrame(() => { tab.scrollTop = top })
        }
    }

    unmount(): void {
        this.review = undefined
        this.position = undefined
    }

    release(): void {
        const review = this.review
        if (!review) return
        this.unmount()
        review.dock = undefined
        review.onClose()
    }

    async onClose(): Promise<void> {
        if (this.closing) return
        this.closing = true
        this.resize?.disconnect()
        const review = this.review
        if (!review) return
        if (!owners.has(this.app)) { this.release(); return }
        const protectedTab = review.needsTabGuard
        if (!protectedTab) review.dismissFromTab()
        if (this.review !== review) return
        // ItemView.onClose cannot veto Obsidian's tab removal. Keep a pending
        // discard decision or write on a live surface until its owner resolves it.
        let replacement: Awaited<ReturnType<typeof reserveReviewPane>>
        try { replacement = await reserveReviewPane(this.app) }
        catch {
            if (!owners.has(this.app)) { this.release(); return }
            review.restoreWindow(this)
            if (protectedTab) review.dismissFromTab()
            return
        }
        try {
            if (this.review !== review || !owners.has(this.app)) {
                if (replacement.created) replacement.view.leaf.detach()
                if (!owners.has(this.app)) this.release()
                return
            }
            const settings = this.settingsButton
            review.moveTo(replacement.view)
            if (settings) { replacement.view.contentEl.append(settings); replacement.view.settingsButton = settings }
            if (protectedTab) review.dismissFromTab()
        } finally { replacement.view.reserved = false }
    }
}

export function registerRecordReview(plugin: MyPlugin): void {
    plugin.registerView(reviewType, leaf => new RecordReviewView(leaf, plugin))
    owners.set(plugin.app, plugin)
    recovered.set(plugin.app, new Set())
    plugin.register(() => {
        owners.delete(plugin.app)
        for (const review of recovered.get(plugin.app) ?? []) review.unloadRecovery()
        recovered.delete(plugin.app)
        editorTabs.delete(plugin.app)
        for (const leaf of plugin.app.workspace.getLeavesOfType(reviewType)) leaf.detach()
    })
}

async function reserveReviewPane(app: App): Promise<{view: RecordReviewView; created: boolean}> {
    const workspace = app.workspace
    const spare = workspace.getLeavesOfType(reviewType).map(leaf => leaf.view)
        .find((view): view is RecordReviewView => view instanceof RecordReviewView && view.available)
    if (spare) { spare.reserved = true; return { view: spare, created: false } }
    const prepare = async (leaf: WorkspaceLeaf) => {
        try {
            await leaf.setViewState({ type: reviewType, active: false })
            await (leaf as WorkspaceLeaf & { loadIfDeferred?: () => Promise<void> }).loadIfDeferred?.()
            if (!(leaf.view instanceof RecordReviewView)) throw new Error('Could not open the Anki review pane.')
            leaf.view.reserved = true
            return { view: leaf.view, created: true }
        } catch (error) { leaf.detach(); throw error }
    }
    // Keep nested reviews in separate tabs of the same right-hand tab group.
    try {
        const right = workspace.getRightLeaf(false)
        if (right) return await prepare(right)
    } catch { /* The sidebar can disappear while Obsidian is loading a workspace. */ }
    return prepare(workspace.getLeaf('tab'))
}

async function showReviewAlongside(app: App, origin: NavigationOrigin | undefined, settings?: SettingsDialog): Promise<void> {
    const review = origin?.modal instanceof ReviewModal ? origin.modal : undefined
    if (!owners.has(app) || !review && !settings) {
        if (origin) { origin.modal.shouldRestoreSelection = false; origin.modal.close() }
        return
    }
    const workspace = app.workspace
    const chain: ReviewModal[] = []
    for (let current = review; current && !chain.includes(current); current = current.parentReview) chain.push(current)
    const slots: { view: RecordReviewView; created: boolean }[] = []
    let mounted = false
    try {
        for (const form of chain.length ? chain : [undefined]) {
            slots.push(form?.dock ? { view: form.dock, created: false } : await reserveReviewPane(app))
        }
        if (origin?.isClosed() || !owners.has(app)) return
        // Release modal scopes from the top of the stack down before focusing the editor.
        chain.forEach((form, index) => form.moveTo(slots[index].view))
        mounted = true
    } finally {
        for (const { view, created } of slots) {
            view.reserved = false
            if (!mounted && created) view.leaf.detach()
        }
    }
    const view = slots[0].view
    if (!review && origin) { origin.modal.shouldRestoreSelection = false; origin.modal.close() }
    if (settings) view.offerSettings(settings)
    await Promise.resolve(workspace.revealLeaf(view.leaf))
    view.restorePosition(true)
}

/** Consecutive clicks share one editor tab and cannot create competing review panes. */
export function openObsidianFile(app: App, path: string, origin?: NavigationOrigin,
    select?: (editor: Editor) => void): Promise<void> {
    const last = navigation.get(app)
    const open = () => navigateToFile(app, path, origin, select)
    const current = last ? last.then(open, open) : open()
    navigation.set(app, current)
    return current.finally(() => { if (navigation.get(app) === current) navigation.delete(app) })
}

async function navigateToFile(app: App, path: string, origin?: NavigationOrigin,
    select?: (editor: Editor) => void): Promise<void> {
    if (origin?.isClosed()) return
    const file = app.vault.getAbstractFileByPath(path)
    if (!(file instanceof TFile)) throw new Error(`${path} has moved or is missing. Recheck to update the source.`)

    const settings = openSettingsDialog(app)
    const settingsTab = settings?.activeTab
    const workspace: App['workspace'] & { revealLeaf?: (leaf: WorkspaceLeaf) => Promise<void> | void } = app.workspace
    const previous = editorTabs.get(app)
    const reusable = previous && previous.leaf.view instanceof MarkdownView &&
        previous.leaf.view.file?.path === previous.path && previous.leaf.view.containerEl.isConnected
    const hasFile = (leaf: WorkspaceLeaf | null | undefined): leaf is WorkspaceLeaf =>
        !!leaf && leaf.view instanceof MarkdownView && leaf.view.file?.path === path && leaf.view.containerEl.isConnected
    const active = workspace.getActiveViewOfType(MarkdownView)?.leaf
    const existing = hasFile(active) ? active : workspace.getLeavesOfType('markdown').find(hasFile)
    const leaf = existing ?? (reusable && previous ? previous.leaf : workspace.getLeaf('tab'))
    const source = { mode: 'source', source: true }
    if (!existing) await leaf.openFile(file, select ? { active: false, state: source } : { active: false })
    await (leaf as WorkspaceLeaf & { loadIfDeferred?: () => Promise<void> }).loadIfDeferred?.()
    if (select && leaf.view instanceof MarkdownView) {
        const state = leaf.getViewState()
        const saved: unknown = state.state
        const properties = typeof saved === 'object' && saved !== null && !Array.isArray(saved) ? saved : {}
        if (leaf.view.getMode() !== 'source' || !('source' in properties) || properties.source !== true) {
            await leaf.setViewState({ ...state, active: false, state: { ...properties, ...source } })
        }
    }
    const view = leaf.view
    if (!(view instanceof MarkdownView) || view.file?.path !== file.path || (select && view.getMode() !== 'source')) {
        throw new Error('The Markdown note could not be opened.')
    }
    if (origin?.isClosed()) return
    select?.(view.editor)
    await showReviewAlongside(app, origin, settings)
    if (origin?.isClosed() && origin.modal instanceof ReviewModal) return
    if (origin?.returnAction && origin.modal instanceof ReviewModal) origin.modal.offerSourceReturn(view, origin.returnAction)
    if (!existing || previous?.leaf === leaf) editorTabs.set(app, { leaf, path })
    if (settings && openSettingsDialog(app) === settings && settings.activeTab === settingsTab) {
        try {
            await settings.close?.()
        } catch (error) {
            console.warn('[Export to Anki] Could not close Obsidian settings', error)
        }
    }
    if (!hasFile(leaf)) return
    await Promise.resolve(workspace.revealLeaf?.(leaf))
    if (!hasFile(leaf) || leaf.view !== view) return
    view.containerEl?.ownerDocument.defaultView?.focus()
    workspace.setActiveLeaf?.(leaf, { focus: true })
    if (select) view.editor.focus()
}
