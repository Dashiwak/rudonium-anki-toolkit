/*! SPDX-License-Identifier: GPL-3.0-only */
import { setIcon, type App } from 'obsidian'
import type MyPlugin from '../main'
import { renderIssueHeading } from './issue-badge'
import { addCopyButton } from './copy-block'
import { confirmDialog } from './dialog-confirmation'
import { ReviewModal } from './obsidian-navigation'
import { installModalLayout } from './modal-layout'
import { openAuditAnkiNote, openAuditSource, splitField } from './sync-difference-ui'
import type { UiText } from './interface-language'
import { uiDiagnostic, uiFor } from './interface-language'
import { repairHighlightEditor, repairIdChunks } from './repair-editor-highlight'
import { findBidirectionalBlocks } from './bidirectional-blocks'
import type { SeparatorRepair } from './card-format-presets'
import { parseAnkiIdMarker } from './anki-id-marker'
import { readRepairDraft, repairNoteSnapshot, saveRepairDraft } from './sync-issue-repair-data'
import type { RepairDraft, SyncIssueRepairRequest } from './sync-issue-repair-data'
import { snapshotFields, snapshotKey } from './anki-delta'
import { sameEditorText } from './markdown-pipeline'

export type { SyncIssueRepairRequest } from './sync-issue-repair-data'
export type SyncIssueRepairResult = 'fixed' | 'skip' | 'back' | 'cancel'

const openRepairs = new WeakMap<App, SyncIssueRepairModal>()
const registered = new WeakSet<MyPlugin>()
const hints = {
    ankiOnly: ['This Anki note has no matching block in the checked files.', 'В проверенных файлах не найден блок с ID этой записи Anki.'],
    obsidianOnly: ['Correct the ID or unlink the missing note to create a new Anki note on the next export.',
        'Исправьте ID или уберите связь. При следующем экспорте Rudonium создаст запись в Anki для карточки без ID.'],
    duplicateFirstField: ['Give the cards distinct first fields. Check the note type and each location before saving.',
        'Задайте карточкам разные значения первого поля. Перед сохранением проверьте тип записи и её расположение.'],
    duplicateId: ['These blocks refer to the same Anki note. Keep the ID on the original card.',
        'Блоки ссылаются на одну запись Anki. Оставьте ID у исходного блока.'],
    format: ['Correct the delimiters, note type or field names in the Markdown block.', 'Проверьте границы блока, тип записи и названия полей в Markdown.'],
    ankiRead: ['Check that the note opens in the indicated Anki profile, then read the note again.',
        'Откройте запись в указанном профиле Anki и повторите чтение.'],
    marker: ['The current rules do not recognize a card at this ID. Restore the original rule to keep the link, or remove just the unused marker.',
        'Действующие правила не распознают карточку с этим ID. Чтобы сохранить связь, восстановите прежнее правило. Если маркер больше не нужен, уберите его из заметки.'],
    collision: ['Both copies changed. Compare the affected fields and enter the values you want to keep.',
        'Обе копии изменились. Сравните спорные поля и внесите значения, которые хотите сохранить.'],
} as const

const repairActions = {
    collision: ['Save field values', 'Сохранить значения полей'],
    ankiOnly: ['Restore in Obsidian…', 'Восстановить в Obsidian…'],
    obsidianOnly: ['Save the link', 'Сохранить связь'],
    duplicateFirstField: ['Save card changes', 'Сохранить изменения карточек'],
    duplicateId: ['Save ID links', 'Сохранить связи ID'],
    format: ['Save card format', 'Сохранить формат карточки'],
    ankiRead: ['Verify and continue', 'Проверить и продолжить'],
    marker: ['Save corrected marker', 'Сохранить исправленный маркер'],
} as const

/** Limit the shortcut to whole lines containing only an ID and an optional date. Leave custom metadata to the editor. */
export function unlinkRepairId(value: string, id: number): string | undefined {
    const lines = value.split(/\r?\n/)
    const candidates = lines.flatMap((line, i) => {
        const marker = parseAnkiIdMarker(line)
        if (!marker || marker.id !== id || marker.text !== line.trim() ||
            !/^[ \t]*(?:\|?[ \t]*\d{4}-\d{2}-\d{2})?[ \t]*$/.test(marker.metadata)) return []
        return [i]
    })
    if (candidates.length !== 1) return
    lines.splice(candidates[0], 1)
    return lines.join('\n')
}

interface RepairComparison {
    obsidian?: { input: HTMLTextAreaElement; render: ReturnType<typeof repairHighlightEditor> }
    anki?: { input: HTMLTextAreaElement; render: ReturnType<typeof repairHighlightEditor> }
}

class SyncIssueRepairModal extends ReviewModal {
    private readonly t: UiText
    private readonly controller = new AbortController()
    private status?: HTMLElement
    private metadata?: HTMLElement
    private draft?: RepairDraft
    private writing = false
    private loading = false
    private confirming = false
    private restoreOpen = false
    private primaryHint?: HTMLElement
    private primary?: HTMLButtonElement
    private directEdit?: { editor: HTMLTextAreaElement; value: string; label: string }
    private settled = false
    private result: SyncIssueRepairResult = 'back'
    private comparisons = new Map<string, RepairComparison>()
    private editors: HTMLTextAreaElement[] = []
    private actions: HTMLButtonElement[] = []

    constructor(private readonly plugin: MyPlugin, private readonly issue: SyncIssueRepairRequest,
        private readonly done: (result: SyncIssueRepairResult) => void) {
        super(plugin.app)
        this.t = uiFor(plugin.settings)
        issue.signal?.addEventListener('abort', this.cancel, { once: true })
    }

    readonly cancel = (): void => {
        this.controller.abort()
        if (!this.writing && !this.settled) this.finish('cancel')
    }

    protected get guardTabClose(): boolean {
        return this.writing || this.confirming || this.restoreOpen || this.dirty()
    }

    onOpen(): void {
        if (this.resumingReview) return
        installModalLayout(this, this.t)
        this.modalEl.classList.add('rudonium-modal-64rem', 'rudonium-repair-window')
        this.contentEl.classList.add('rudonium-repair-workspace')
        this.titleEl.classList.add('rudonium-repair-chrome')
        this.titleEl.empty()
        renderIssueHeading(this.titleEl.createDiv({ cls: 'rudonium-repair-title' }), this.issue.kind, this.t)
        const conflict = this.issue.primary && this.issue.conflictChoice
        if (conflict) {
            this.contentEl.createEl('h3', { text: conflict.field, cls: 'rudonium-repair-conflict' })
            const { left, right } = this.panes()
            left.createEl('p', { text: conflict.obsidian || this.t('Empty field', 'Пустое поле'), cls: 'rudonium-pre-wrap' })
            right.createEl('p', { text: conflict.anki || this.t('Empty field', 'Пустое поле'), cls: 'rudonium-pre-wrap' })
            const footer = this.footer()
            for (const side of ['obsidian', 'anki'] as const) {
                if (conflict.allowedSide && side !== conflict.allowedSide) continue
                const label = side === 'obsidian' ? this.t('Use Obsidian value', 'Взять значение из Obsidian')
                    : this.t('Use Anki value', 'Взять значение из Anki')
                this.action(footer, label, () => {
                    conflict.choose(side)
                    this.finish('fixed')
                })
            }
            this.action(footer, this.t('Back', 'Назад'), () => this.finish('back')).focus()
        } else void this.load()
    }

    private tell(text: string, error = false): void {
        if (!this.settled && this.status) {
            this.status.setAttribute('role', error ? 'alert' : 'status')
            this.status.setText(text)
        }
    }

    private get blocked(): boolean { return this.writing || this.loading || this.confirming || this.restoreOpen || this.settled }

    private action(el: HTMLElement, label: string, run: () => void | Promise<void>, primary = false): HTMLButtonElement {
        const button = el.createEl('button', { text: label, cls: primary ? 'mod-cta' : undefined, attr: { type: 'button' } })
        button.onclick = () => {
            if (this.blocked) return
            void Promise.resolve().then(() => { if (!this.blocked) return run() }).catch((error: unknown) => this.tell(uiDiagnostic(error, this.t), true))
        }
        this.actions.push(button)
        return button
    }

    private smallAction(parent: HTMLElement, icon: string, label: string, run: () => void | Promise<void>): HTMLButtonElement {
        const button = this.action(parent, '', run)
        button.classList.add('rudonium-repair-link')
        const glyph = button.createSpan({ attr: { 'aria-hidden': 'true' } })
        setIcon(glyph, icon)
        button.createSpan({ text: label })
        return button
    }

    private spacingAction(pane: HTMLElement, tools: HTMLElement, editor: HTMLTextAreaElement,
        spacing: SeparatorRepair, original: string): void {
        const { t } = this
        const fixed = spacing.after + original.slice(spacing.before.length)
        const preview = pane.createDiv({ cls: 'rudonium-spacing-preview' })
        preview.hidden = true
        preview.createEl('strong', { text: t('Before', 'Было') })
        preview.createEl('code', { text: spacing.before })
        preview.createEl('strong', { text: t('After · added spaces are marked ␣', 'Станет · добавленные пробелы отмечены ␣') })
        const after = preview.createEl('code')
        let start = 0
        for (const offset of spacing.offsets) {
            after.createSpan({ text: spacing.before.slice(start, offset) })
            after.createEl('mark', { text: '␣' })
            start = offset
        }
        after.createSpan({ text: spacing.before.slice(start) })
        const previous = editor.oninput
        editor.oninput = function (event) {
            previous?.call(this, event)
            preview.hidden = !sameEditorText(editor.value, fixed)
        }
        this.smallAction(tools, 'space', t('Preview spacing fix', 'Показать исправление пробелов'), () => {
            if (!sameEditorText(editor.value, original)) {
                this.tell(t('Review your current Markdown edits before applying a suggestion.',
                    'Перед применением подсказки проверьте текущие правки Markdown.'))
                return
            }
            editor.value = fixed
            editor.dispatchEvent(new Event('input'))
            this.tell(t('Review the proposed Markdown and choose Save card format to apply it.',
                'Проверьте предложенный Markdown и нажмите «Сохранить формат карточки» для подтверждения.'))
            this.primary?.focus()
        })
    }

    private setBusy(busy: boolean): void {
        this.writing = busy
        for (const button of this.actions) button.disabled = busy
        for (const editor of this.editors) editor.readOnly = busy
        this.updatePrimary()
    }

    private updatePrimary(): void {
        if (!this.primary) return
        const local = this.draft?.files.some(file => this.fileEdits(file))
        const remote = this.draft?.notes.some(note => this.noteEdits(note))
        const changed = local || remote || !!this.draft?.appliedFiles.size || !!this.draft?.appliedNotes.size
        const direct = this.directEdit
        const caption = repairActions[this.issue.kind]
        const removingBlocks = this.draft?.files.some(file => file.blocks.some(block => block.remove))
        this.primary.setText(direct && (!changed || direct.editor.value === direct.value) ? direct.label
            : removingBlocks ? this.t('Remove marked blocks…', 'Удалить отмеченные блоки…') : this.t(caption[0], caption[1]))
        const instant = !!direct || this.issue.kind === 'ankiOnly' || this.issue.kind === 'ankiRead'
        this.primary.disabled = this.writing || (!instant && !changed)
        if (this.primaryHint) {
            const targets = [local && 'Obsidian', remote && 'Anki'].filter(Boolean).join(', ')
            const hint = targets ? this.t(`Edited · ${targets}`, `Изменения · ${targets}`)
                : this.t('Edit a field or choose an action for the block first.', 'Измените поле или выберите действие в блоке Obsidian.')
            if (this.primaryHint.textContent !== hint) this.primaryHint.setText(hint)
            this.primaryHint.hidden = !targets && (instant || changed)
        }
    }

    private editor(parent: HTMLElement, title: string, initial: string, onValue?: (text: string) => void,
        highlight?: { id: number } | { name: string; side: 'obsidian' | 'anki' }): HTMLTextAreaElement {
        const label = parent.createEl('label', { cls: 'rudonium-repair-field' })
        const name = label.createSpan({ text: title })
        const input = label.createEl('textarea', { attr: { rows: this.editorRows(initial), spellcheck: 'false' } })
        input.value = initial
        let draw: (() => void) | undefined
        if (highlight) {
            const render = repairHighlightEditor(label, input)
            if ('id' in highlight) draw = () => render(repairIdChunks(input.value, highlight.id, this.plugin.settings.Syntax))
            else {
                const pair: RepairComparison = this.comparisons.get(highlight.name) ?? {}
                pair[highlight.side] = { input, render }
                this.comparisons.set(highlight.name, pair)
                draw = () => {
                    const { obsidian, anki } = pair
                    if (!obsidian || !anki) return
                    const left = obsidian.input.value, right = anki.input.value
                    if (left === right || left.length + right.length > 8000) {
                        obsidian.render([{ text: left, marked: left !== right }])
                        anki.render([{ text: right, marked: left !== right }])
                        return
                    }
                    const diff = splitField(left, right)
                    for (const [index, editor] of [obsidian, anki].entries()) {
                        editor.render(diff.map(part => 'changes' in part
                            ? { text: part.changes[index], marked: true } : { text: part.shared, marked: false }))
                    }
                }
            }
            draw()
        }
        if (onValue) {
            const badge = name.createEl('small', { text: this.t('Edited', 'Изменено'), cls: 'rudonium-audit-paused' })
            badge.hidden = true
            input.oninput = () => {
                input.rows = this.editorRows(input.value)
                onValue(input.value)
                badge.hidden = sameEditorText(input.value, initial)
                this.updatePrimary()
                draw?.()
            }
            this.editors.push(input)
        } else input.readOnly = true
        return input
    }

    private editorRows(value: string): number {
        return Math.min(18, value.split(/\r\n|\n|\r/u).length)
    }

    private fileEdits(file: RepairDraft['files'][number]): boolean {
        return file.blocks.some(block => block.remove || !sameEditorText(block.value, file.original.slice(block.start, block.end)))
    }

    private noteEdits(note: RepairDraft['notes'][number]): boolean {
        return snapshotFields(note.original).some(([field, value]) => note.fields.has(field) && note.fields.get(field) !== value)
    }

    private dirty(): boolean {
        return !!this.draft && (this.draft.files.some(file => this.fileEdits(file)) || this.draft.notes.some(note => this.noteEdits(note)))
    }

    private retainEdits(previous: RepairDraft, next: RepairDraft): boolean {
        if (previous.profile !== next.profile || previous.config !== next.config) return false
        for (const old of previous.files.filter(file => this.fileEdits(file))) {
            const file = next.files.find(item => item.path === old.path)
            if (!file || old.original !== file.original) return false
            for (const block of old.blocks) {
                if (!block.remove && sameEditorText(block.value, old.original.slice(block.start, block.end))) continue
                const updated = file.blocks.find(item => item.start === block.start && item.end === block.end)
                if (!updated || (block.remove && !updated.wholeCard)) return false
                updated.value = block.value
                updated.remove = block.remove
            }
        }
        for (const old of previous.notes.filter(note => this.noteEdits(note))) {
            const note = next.notes.find(item => item.id === old.id)
            if (!note || snapshotKey(note.original) !== snapshotKey(old.original)) return false
            note.fields = new Map(old.fields)
        }
        return true
    }

    private async load(): Promise<void> {
        if (this.blocked) return
        const { t } = this
        const previous = this.draft
        if (previous && (previous.appliedFiles.size || previous.appliedNotes.size)) {
            this.tell(t('Retry saving to verify the changes already made.', 'Повторите сохранение для проверки уже записанных изменений.'))
            return
        }
        this.loading = true
        this.primary = undefined
        this.primaryHint = undefined
        this.directEdit = undefined
        this.actions = []
        this.comparisons.clear()
        this.editors = []
        this.contentEl.empty()
        const [en, ru] = hints[this.issue.kind]
        const intro = this.contentEl.createDiv({ cls: 'rudonium-repair-intro' })
        this.metadata = intro.createDiv({ cls: 'rudonium-repair-meta' })
        this.metadata.createSpan({ cls: 'rudonium-audit-verdict', text: this.issue.origin === 'audit' ? t('Deck audit', 'Аудит колоды')
            : this.issue.origin === 'export' ? t('Export', 'Экспорт') : t('Synchronization', 'Синхронизация') })
        const conflictField = this.issue.kind === 'collision' && this.issue.fields?.length === 1 ? this.issue.fields[0] : undefined
        intro.createEl('p', { text: conflictField ? t(`“${conflictField}” changed in both copies since the last sync. Compare the values.`,
            `Поле «${conflictField}» изменилось в Obsidian и в Anki после последней синхронизации. Сравните значения.`) : t(en, ru) })
        if (this.issue.detail && this.issue.kind !== 'collision') {
            const details = intro.createEl('details')
            details.createEl('summary', { text: t('Report details', 'Подробности проверки') })
            details.createEl('p', { text: this.issue.detail })
        }
        this.status = this.contentEl.createDiv({ cls: 'rudonium-repair-status', attr: { role: 'status', 'aria-live': 'polite' } })
        this.tell(t('Reading current values…', 'Чтение текущих значений…'))
        const pending = this.footer()
        this.exits(pending)
        try {
            const draft = await readRepairDraft(this.plugin, this.issue, this.controller.signal)
            if (this.settled) return
            if (previous && this.dirty() && !this.retainEdits(previous, draft)) {
                throw new Error(t('The source has changed. Copy your edits before reopening this window.',
                    'Источник изменился. Скопируйте нужные правки перед повторным открытием окна.'))
            }
            pending.remove()
            this.draft = draft
            this.tell('')
            this.paint(draft)
        } catch (error) {
            if (this.settled) return
            pending.remove()
            if (previous) this.paint(previous)
            else {
                const { left, right } = this.panes()
                this.emptyRecord(left, 'search', t('Markdown block unavailable', 'Блок Markdown недоступен'))
                this.emptyRecord(right, 'search', t('Anki fields unavailable', 'Поля Anki недоступны'))
                const actions = this.footer()
                this.action(actions, t('Read again', 'Прочитать снова'), () => this.load(), true)
                this.exits(actions)
            }
            this.tell(uiDiagnostic(error, t), true)
        } finally { this.loading = false }
    }

    private footer(): HTMLElement {
        return this.contentEl.createDiv({ cls: 'modal-button-container rudonium-dialog-footer' })
    }

    private exitAction(buttons: HTMLElement, label: string, result: 'skip' | 'cancel'): HTMLButtonElement {
        const button = buttons.createEl('button', { text: label, attr: { type: 'button' } })
        button.onclick = () => { void this.leave(result) }
        this.actions.push(button)
        return button
    }

    private exits(buttons: HTMLElement): void {
        const t = this.t
        const audit = this.issue.origin === 'audit'
        const stop = this.issue.origin === 'export' ? t('Stop export', 'Остановить экспорт') : t('Stop synchronization', 'Остановить синхронизацию')
        if (!audit) this.exitAction(buttons, t('Skip record', 'Пропустить запись'), 'skip')
        const close = this.exitAction(buttons, audit ? t('Cancel', 'Отмена') : stop, 'cancel')
        if (audit) close.setAttribute('data-rudonium-close-action', 'true')
        if (!audit) {
            close.classList.add('rudonium-repair-stop')
            buttons.createDiv({ cls: 'rudonium-repair-close-hint', text: t('Close this window to return to the issue.',
                'Закройте окно, чтобы вернуться к выбору действия.') })
        }
        this.modalEl.querySelector('.modal-close-button')?.setAttribute('aria-label', audit ? t('Cancel', 'Отмена') : t('Return to the issue', 'Вернуться к выбору действия'))
    }

    private glyph(el: HTMLElement, name: string): void {
        setIcon(el.createSpan({ cls: 'rudonium-repair-glyph', attr: { 'aria-hidden': 'true' } }), name)
    }

    private panes(blocks?: number, notes?: number): { left: HTMLElement; right: HTMLElement } {
        const grid = this.contentEl.createDiv({ cls: 'rudonium-repair-grid' })
        const lane = (source: boolean, count?: number) => {
            const name = source ? 'Obsidian' : 'Anki'
            const pane = grid.createEl('section', { cls: 'rudonium-repair-lane',
                attr: { 'aria-label': name, 'data-repair-side': source ? 'obsidian' : 'anki' } })
            const head = pane.createDiv({ cls: 'rudonium-repair-lane-head' })
            this.glyph(head, source ? 'gem' : 'star')
            head.createEl('h3', { text: name })
            if (count !== undefined) {
                const teen = count % 100 >= 11 && count % 100 <= 14
                const one = !teen && count % 10 === 1
                const few = !teen && count % 10 >= 2 && count % 10 <= 4
                const ru = source ? (one ? 'блок' : few ? 'блока' : 'блоков') : (one ? 'запись' : few ? 'записи' : 'записей')
                const en = source ? (count === 1 ? 'block' : 'blocks') : (count === 1 ? 'note' : 'notes')
                head.createSpan({ cls: 'rudonium-repair-count', text: count + ' ' + this.t(en, ru) })
            }
            return pane
        }
        return { left: lane(true, blocks), right: lane(false, notes) }
    }

    private emptyRecord(parent: HTMLElement, icon: string, title: string, detail?: string): HTMLElement {
        const pane = parent.createDiv({ cls: 'rudonium-repair-record rudonium-repair-empty' })
        this.glyph(pane, icon)
        pane.createEl('strong', { text: title })
        if (detail) pane.createEl('p', { text: detail })
        return pane
    }

    private record(parent: HTMLElement, icon: string, title: string): HTMLElement {
        const pane = parent.createDiv({ cls: 'rudonium-repair-record' })
        const header = pane.createDiv({ cls: 'rudonium-repair-record-title' })
        this.glyph(header, icon)
        header.createEl('strong', { text: title })
        return pane
    }

    // Only the parser may narrow the editable source to field spans. For other card
    // formats the full, verified Markdown slice remains editable.
    private sourceEditor(pane: HTMLElement, block: RepairDraft['files'][number]['blocks'][number],
        fields: readonly string[]): HTMLTextAreaElement {
        const raw = block.value
        const local = this.issue.kind === 'collision' && fields.length > 0
            ? findBidirectionalBlocks(raw, this.plugin.settings.Syntax, this.plugin.fields_dict)
                .find(card => card.id === this.issue.id && card.start === 0 && card.end === raw.length)
            : undefined
        if (local) {
            const spans = fields.map(name => {
                const key = name === local.fieldPair?.[0] ? 'Front' : name === local.fieldPair?.[1] ? 'Back' : name
                return local.explicitFields.get(key)
            })
            if (spans.every(span => span !== undefined)) {
                const edits = spans.map((span, i) => ({ span, name: fields[i], value: span.value }))
                const ordered = [...edits].sort((a, b) => b.span.start - a.span.start)
                const inputs = edits.map(edit => this.editor(pane, edit.name + ' · Markdown', edit.value, next => {
                    edit.value = next
                    block.value = ordered.reduce((value, { span, value: field }) => {
                        if (field === span.value) return value
                        const text = field.replace(/\r\n|\n|\r/gu, local.eol)
                        const padded = (text && span.spaceWhenFilled ? ' ' : '') + text +
                            (text && span.spaceBeforeHashtagsWhenFilled ? ' ' : '')
                        return value.slice(0, span.start) + padded + value.slice(span.end)
                    }, raw)
                }, { name: edit.name, side: 'obsidian' }))
                return inputs[0]
            }
        }
        const label = this.issue.kind === 'marker' ? this.t('ID marker · Markdown', 'Маркер ID · Markdown') : this.t('Card source · Markdown', 'Текст блока · Markdown')
        return this.editor(pane, label, raw, next => { block.value = next },
            this.issue.kind === 'duplicateId' && this.issue.id !== undefined ? { id: this.issue.id } : undefined)
    }

    private paint(draft: RepairDraft): void {
        const { t, issue } = this
        const metadata = (icon: string, name: string, value?: string) => {
            if (!value || !this.metadata) return
            const item = this.metadata.createSpan({ cls: 'rudonium-repair-meta-item' })
            this.glyph(item, icon)
            item.createSpan({ text: name })
            item.createEl('strong', { text: value })
        }
        metadata('user-round', t('Anki profile', 'Профиль Anki'), draft.profile)
        const decks = [...new Set(draft.files.flatMap(file => file.blocks.map(block => block.card?.note.deckName)).filter(Boolean))]
        metadata('layers', t('Deck', 'Колода'), issue.deck || decks.join(', '))
        if (issue.kind === 'collision' && issue.prefer) metadata('check', t('Preferred source', 'Приоритет'),
            issue.prefer === 'anki' ? 'Anki' : 'Obsidian')
        const count = draft.files.reduce((n, file) => n + file.blocks.length, 0)
        const incomplete = draft.unavailable.length > 0 || draft.unverified.length > 0
        const { left, right } = this.panes(count, incomplete ? undefined : draft.notes.length)
        const noMatch = t('No matching note', 'Нет соответствующей записи')
        if (!count) this.emptyRecord(left, 'search', issue.kind === 'ankiOnly' ? noMatch
            : t('Markdown location unverified', 'Расположение блока Markdown не подтверждено'))
        if (!draft.notes.length && !incomplete) {
            this.emptyRecord(right, 'search', draft.missing.length ? noMatch : t('No linked Anki ID', 'Нет связанного ID Anki'))
        } else for (const id of draft.missing) this.emptyRecord(right, 'search', noMatch, 'ID ' + id)
        const ownerCandidates = issue.primary && issue.kind === 'duplicateId' && issue.id !== undefined
            ? draft.files.flatMap(file => file.blocks.map(block => ({
                block, original: block.value, unlinked: unlinkRepairId(block.value, issue.id!)
            }))) : []
        const ownerEditors = new Map<RepairDraft['files'][number]['blocks'][number], HTMLTextAreaElement>()
        const canChooseOwner = ownerCandidates.length > 1 && ownerCandidates.every(item => item.unlinked !== undefined)
        let firstEditable: HTMLTextAreaElement | undefined
        for (const file of draft.files) for (const block of file.blocks) {
            const pane = this.record(left, 'file-text', file.path)
            const firstLine = file.original.slice(0, block.start).split('\n').length
            const lastLine = firstLine + file.original.slice(block.start, block.end).split('\n').length - 1
            pane.createDiv({ cls: 'rudonium-repair-record-meta', text: firstLine === lastLine
                ? t('Line ', 'Строка ') + firstLine : t('Lines ', 'Строки ') + firstLine + '–' + lastLine })
            const note = draft.notes.find(item => item.id === issue.id)
            const fields = issue.fields?.length ? [...new Set(issue.fields)] : [...note?.fields.keys() ?? []].filter(
                name => block.card?.note.fields[name] !== note?.fields.get(name))
            const editor = this.sourceEditor(pane, block, fields)
            const tools = pane.createDiv({ cls: 'rudonium-repair-tools' })
            if (!firstEditable) {
                firstEditable = editor
                if (issue.primary && issue.kind === 'duplicateFirstField' && block.card) {
                    const first = this.plugin.fields_dict[block.card.note.modelName]?.[0]
                    const value = first && block.card.note.fields[first]
                    const offset = value ? editor.value.indexOf(value) : -1
                    if (offset >= 0) editor.setSelectionRange?.(offset, offset + value.length)
                }
            }
            if (block.spacing) this.spacingAction(pane, tools, editor, block.spacing, file.original.slice(block.start, block.end))
            if (canChooseOwner) {
                ownerEditors.set(block, editor)
                // Apply the choice to the original snapshot only. Do not overwrite any hand edits.
                this.smallAction(tools, 'link', t('Keep ID on this card', 'Оставить ID у этой карточки'), () => {
                    if (ownerCandidates.some(item => item.block.remove || (!sameEditorText(item.block.value, item.original) &&
                        !sameEditorText(item.block.value, item.unlinked)))) {
                        this.tell(t('Save or discard your Markdown edits before choosing another owner.',
                            'Сохраните или отмените правки Markdown перед выбором владельца ID.'))
                        return
                    }
                    for (const item of ownerCandidates) {
                        const other = ownerEditors.get(item.block)!
                        other.value = item.block === block ? item.original : item.unlinked!
                        other.dispatchEvent(new Event('input'))
                    }
                    this.primary?.focus()
                })
            }
            this.smallAction(tools, 'external-link', t('Open in Obsidian', 'Открыть в Obsidian'), () => openAuditSource(this.app,
                { path: file.path, line: firstLine, endLine: lastLine }, { modal: this, isClosed: () => this.settled }, t, this.plugin.settings.Syntax))
            const id = issue.kind === 'duplicateFirstField' ? block.card?.identifier : issue.id
            if (issue.kind === 'marker' && block.markerRemoval !== undefined) {
                const value = block.markerRemoval
                const label = t('Remove ID marker', 'Убрать маркер ID')
                if (count === 1) this.directEdit = { editor, value, label }
                else {
                    const original = file.original.slice(block.start, block.end)
                    const mark = this.smallAction(tools, 'unlink', label, () => {
                        const removing = !sameEditorText(block.value, value)
                        editor.value = removing ? value : original
                        editor.dispatchEvent(new Event('input'))
                        mark.lastElementChild!.textContent = removing ? t('Keep marker', 'Оставить маркер') : label
                        mark.setAttribute('aria-pressed', String(removing))
                    })
                }
            }
            if (id !== undefined && issue.kind === 'obsidianOnly' && count === 1) {
                const unlinked = unlinkRepairId(block.value, id)
                if (unlinked !== undefined) {
                    this.directEdit = { editor, value: unlinked, label: t('Unlink this card', 'Убрать связь у карточки') }
                }
            }
            if (id !== undefined && (issue.kind === 'duplicateId' || issue.kind === 'duplicateFirstField' ||
                issue.kind === 'obsidianOnly' && count > 1) && unlinkRepairId(block.value, id) !== undefined) {
                const label = t('Unlink this card', 'Убрать связь у карточки')
                const unlink = this.smallAction(tools, 'unlink', label, () => {
                    if (block.remove) return
                    const value = unlinkRepairId(block.value, id)
                    if (value !== undefined) {
                        block.value = editor.value = value
                        editor.dispatchEvent(new Event('input'))
                        editor.focus()
                        unlink.lastElementChild!.textContent = t('Link removed', 'Связь убрана')
                    }
                })
                const authored = editor.oninput
                editor.oninput = function (event) {
                    authored?.call(this, event)
                    unlink.lastElementChild!.textContent = unlinkRepairId(block.value, id) === undefined ? t('Link removed', 'Связь убрана') : label
                }
            }
            if ((issue.kind === 'duplicateId' || issue.kind === 'duplicateFirstField') && block.wholeCard) {
                const removeLabel = t('Remove block', 'Удалить блок')
                const undoLabel = t('Keep block', 'Оставить блок')
                const remove = this.smallAction(tools, 'trash-2', block.remove ? undoLabel : removeLabel, () => {
                    block.remove = !block.remove
                    remove.lastElementChild!.textContent = block.remove ? undoLabel : removeLabel
                    remove.setAttribute('aria-pressed', String(block.remove))
                    if (block.remove) pane.classList.add('is-marked-for-removal')
                    else pane.classList.remove('is-marked-for-removal')
                    editor.disabled = !!block.remove
                    this.updatePrimary()
                })
                remove.setAttribute('aria-pressed', String(!!block.remove))
                if (block.remove) pane.classList.add('is-marked-for-removal')
                editor.disabled = !!block.remove
            }
        }
        for (const note of draft.notes) {
            const pane = this.record(right, 'layers', note.original.modelName)
            const id = pane.createDiv({ cls: 'rudonium-repair-record-meta rudonium-repair-id' })
            id.createSpan({ text: 'ID' })
            id.createEl(issue.kind === 'duplicateId' ? 'mark' : 'span', { text: String(note.id) })
            if (issue.kind === 'ankiOnly') {
                const status = id.createSpan({ cls: 'rudonium-copy-status', attr: { role: 'status' } })
                addCopyButton(id, () => String(note.id), t('Copy Note ID', 'Скопировать ID записи'), t, status)
            }
            const disputed = issue.kind === 'collision' && note.id === issue.id
                ? [...new Set(issue.fields?.length ? issue.fields : this.comparisons.keys())].filter(name => note.fields.has(name)) : []
            const render = (container: HTMLElement, name: string) => this.editor(container, name + ' · HTML', note.fields.get(name)!,
                issue.kind === 'marker' || (!issue.restore && issue.kind === 'ankiOnly') ? undefined : next => { note.fields.set(name, next) },
                note.id === issue.id && this.comparisons.has(name) ? { name, side: 'anki' } : undefined)
            if (disputed.length) {
                for (const name of disputed) render(pane, name)
                const others = [...note.fields.keys()].filter(name => !disputed.includes(name))
                if (others.length) {
                    const rest = pane.createEl('details', { cls: 'rudonium-repair-other' })
                    rest.createEl('summary', { text: t('Other fields', 'Другие поля') })
                    for (const name of others) render(rest, name)
                }
            } else for (const name of note.fields.keys()) render(pane, name)
            const buttons = pane.createDiv({ cls: 'rudonium-repair-tools' })
            this.smallAction(buttons, 'external-link', t('Open in Anki', 'Открыть в Anki'), () => openAuditAnkiNote(note.id, { active: draft.profile }, t))
        }
        for (const id of draft.unavailable) {
            const pane = this.emptyRecord(right, 'circle-alert', t('Could not read note fields', 'Не удалось прочитать поля записи'), 'ID ' + id)
            this.smallAction(pane.createDiv({ cls: 'rudonium-repair-tools' }), 'external-link',
                t('Open in Anki', 'Открыть в Anki'), () => openAuditAnkiNote(id, { active: draft.profile }, t))
        }
        for (const id of draft.unverified) this.emptyRecord(right, 'circle-alert',
            t('Could not verify the note in Anki', 'Не удалось проверить наличие записи в Anki'), 'ID ' + id)
        if (!draft.files.length && !draft.notes.length && !incomplete && !draft.missing.length) {
            this.tell(t('The report contains no confirmed card location. Run the check again.',
                'В отчёте нет подтверждённого расположения карточки. Повторите проверку.'))
        }
        const needsNote = issue.kind === 'ankiOnly' || issue.kind === 'ankiRead' || issue.kind === 'collision'
        const verifiedNote = draft.notes.some(note => issue.id === undefined || note.id === issue.id)
        const canSave = issue.kind === 'marker' ? count > 0
            : !incomplete && (needsNote ? verifiedNote : count > 0 || draft.notes.length > 0)
        const showPrimary = canSave && !(issue.kind === 'ankiOnly' && !issue.restore)
        if (showPrimary) {
            this.primaryHint = this.contentEl.createEl('small', { cls: 'rudonium-repair-change-summary', attr: { role: 'status' } })
        }
        const buttons = this.footer()
        if (showPrimary) {
            this.primary = this.action(buttons, '', () => this.save(), true)
            this.updatePrimary()
        }
        if (!canSave && !draft.appliedFiles.size && !draft.appliedNotes.size) {
            this.action(buttons, t('Read again', 'Прочитать снова'), () => this.load(), true)
        }
        this.exits(buttons)
        if (issue.primary && (issue.kind === 'duplicateFirstField' || issue.kind === 'format')) firstEditable?.focus()
    }

    private async save(): Promise<void> {
        const { draft, issue, t } = this
        if (!draft || this.writing || this.settled) return
        if (issue.kind === 'ankiOnly') {
            if (!issue.restore || this.restoreOpen) return
            this.restoreOpen = true
            // A docked parent can remain visible during file selection. Keep the HTML
            // snapshot handed to the restore plan and its deferred write identical.
            for (const editor of this.editors) editor.readOnly = true
            const dismiss = () => {
                this.restoreOpen = false
                for (const editor of this.editors) editor.readOnly = false
                if (!this.settled && !this.controller.signal.aborted) this.primary?.focus()
            }
            const note = draft.notes.find(item => item.id === issue.id)
            const changes = note ? snapshotFields(note.original).flatMap<[string, string]>(([name, value]) => {
                const desired = note.fields.get(name)
                return desired !== undefined && desired !== value ? [[name, desired]] : []
            }) : []
            const staged = note && changes.length ? { ...note, fields: new Map(note.fields) } : undefined
            const edits = staged ? { original: staged.original, fields: Object.fromEntries(changes),
                apply: async (signal?: AbortSignal) => {
                    await saveRepairDraft(this.plugin, issue, { ...draft, notes: [staged] }, signal)
                    note!.original = repairNoteSnapshot(staged)
                } } : undefined
            try { issue.restore(draft.profile, () => this.finish('fixed'), this.controller.signal, dismiss, this, edits) }
            catch (error) { dismiss(); throw error }
            return
        }
        if (this.directEdit && !this.dirty() && !draft.appliedFiles.size && !draft.appliedNotes.size) {
            this.directEdit.editor.value = this.directEdit.value
            this.directEdit.editor.dispatchEvent(new Event('input'))
        }
        if (!this.dirty() && !draft.appliedFiles.size && !draft.appliedNotes.size && issue.kind !== 'ankiRead') {
            this.tell(t('Edit the affected card before saving.', 'Внесите исправление в карточку перед сохранением.'))
            return
        }
        const removals = draft.files.flatMap(file => file.blocks.filter(block => block.remove).map(block => {
            const first = file.original.slice(0, block.start).split('\n').length
            const last = first + file.original.slice(block.start, block.end).split('\n').length - 1
            return file.path + ' · ' + first + (first === last ? '' : '–' + last)
        }))
        if (removals.length) {
            this.confirming = true
            try {
                const approved = await confirmDialog(this.app, t, {
                    title: t('Remove the marked Markdown blocks?', 'Удалить отмеченные блоки Markdown?'),
                    message: removals.join('\n'), accept: t('Remove and save', 'Удалить и сохранить'),
                    cancel: t('Continue editing', 'Продолжить редактирование'), destructive: true, signal: this.controller.signal,
                })
                if (!approved || this.controller.signal.aborted) return
            } finally { this.confirming = false }
        }
        this.setBusy(true)
        this.tell(t('Checking and saving…', 'Проверяем и сохраняем изменения…'))
        try {
            const commit = () => saveRepairDraft(this.plugin, issue, draft, this.controller.signal)
            if (issue.withWriteLock) await issue.withWriteLock(commit)
            else await commit()
            if (this.controller.signal.aborted) return
            this.finish('fixed')
        } catch (error) {
            const saved = [...draft.appliedFiles.keys(), ...[...draft.appliedNotes.keys()].map(id => 'Anki ID ' + id)]
            this.tell((saved.length ? t('Already saved', 'Уже сохранено') + ' · ' + saved.join(', ') + '. ' : '') + uiDiagnostic(error, t), true)
        } finally {
            this.setBusy(false)
            if (this.controller.signal.aborted && !this.settled) this.finish('cancel')
        }
    }

    private async leave(result: 'skip' | 'cancel' | 'back'): Promise<void> {
        if (this.writing) {
            this.tell(this.t('Finishing the write…', 'Завершается запись…'))
            return
        }
        if (this.confirming || this.restoreOpen || this.settled) return
        if (!this.dirty()) { this.finish(result); return }
        const t = this.t
        const saved = this.draft ? [...this.draft.appliedFiles.keys(), ...[...this.draft.appliedNotes.keys()].map(id => 'Anki ID ' + id)] : []
        this.confirming = true
        try {
            const discard = await confirmDialog(this.app, t, {
                title: t('Discard the repair draft?', 'Выйти без сохранения черновика?'),
                message: saved.length ? t('Changes already saved', 'Уже сохранено') + ' · ' + saved.join(', ')
                    : t('The edits in this window have not been saved.', 'Изменения в этом окне ещё не сохранены.'),
                accept: t('Discard draft', 'Не сохранять'), cancel: t('Continue editing', 'Продолжить редактирование'),
                destructive: true, signal: this.controller.signal,
            })
            if (discard && !this.controller.signal.aborted) this.finish(result)
        } finally { this.confirming = false }
    }

    private finish(result: SyncIssueRepairResult): void {
        if (this.settled) return
        this.result = result
        super.close()
    }

    close(): void { void this.leave(this.issue.origin === 'audit' ? 'cancel' : 'back') }

    protected releaseReview(): void {
        if (this.settled) return
        this.settled = true
        this.controller.abort()
        this.issue.signal?.removeEventListener('abort', this.cancel)
        if (openRepairs.get(this.app) === this) openRepairs.delete(this.app)
        this.contentEl.empty()
        this.done(this.result)
    }
}

async function primaryRepair(plugin: MyPlugin, request: SyncIssueRepairRequest, parent?: ReviewModal): Promise<SyncIssueRepairResult> {
    const { kind, id, signal } = request
    const t = uiFor(plugin.settings)
    if (kind === 'ankiOnly' && request.restore && signal) {
        const profile = request.profile
        if (!profile) throw new Error(t('Check the active Anki profile again.', 'Повторно проверьте активный профиль Anki.'))
        if (request.withWriteLock) await request.withWriteLock(async () => { signal.throwIfAborted() })
        return new Promise(resolve => {
            request.restore!(profile, () => resolve('fixed'), signal, () => resolve(signal.aborted ? 'cancel' : 'back'))
        })
    }
    let needsReview = false
    const run = async () => {
        const draft = await readRepairDraft(plugin, kind === 'ankiRead' ? { ...request, sources: [] } : request, signal)
        if (kind === 'ankiRead') {
            const note = draft.notes.find(row => row.id === id)
            if (!note || !plugin.fields_dict[note.original.modelName]?.every(name => Object.hasOwn(note.original.fields, name))) {
                throw new Error(t('Anki has not returned the complete note. Check the profile and note type, then try again.',
                    'Anki не вернула запись со всеми полями. Проверьте профиль и тип записи и повторите чтение.'))
            }
            return
        }
        const blocks = draft.files.flatMap(file => file.blocks)
        const block = blocks.length === 1 ? blocks[0] : undefined
        const value = kind === 'marker' ? block?.markerRemoval
            : block && id !== undefined && draft.missing.includes(id) && (block.card?.identifier === id || block.location.digest)
                ? unlinkRepairId(block.value, id) : undefined
        if (!block || value === undefined || sameEditorText(block.value, value)) {
            // Complex inline or annotated IDs may need a manual edit. Release the scan's
            // write lock before opening the editor, whose Save requests its own lock.
            needsReview = true
            return
        }
        block.value = value
        await saveRepairDraft(plugin, request, draft, signal)
    }
    if (request.withWriteLock) await request.withWriteLock(run)
    else await run()
    return needsReview ? openSyncIssueRepair(plugin, { ...request, primary: false }, parent) : 'fixed'
}

export function openSyncIssueRepair(plugin: MyPlugin, request: SyncIssueRepairRequest, parent?: ReviewModal): Promise<SyncIssueRepairResult> {
    if (request.signal?.aborted) return Promise.resolve('cancel')
    if (openRepairs.has(plugin.app)) return Promise.resolve('back')
    if (request.primary && (request.kind === 'marker' || request.kind === 'obsidianOnly' || request.kind === 'ankiRead' ||
        (request.kind === 'ankiOnly' && request.restore && request.signal))) return primaryRepair(plugin, request, parent)
    if (!registered.has(plugin)) {
        registered.add(plugin)
        plugin.register(() => {
            registered.delete(plugin)
            openRepairs.get(plugin.app)?.cancel()
        })
    }
    return new Promise(resolve => {
        const modal = new SyncIssueRepairModal(plugin, request, resolve)
        modal.parentReview = parent
        openRepairs.set(plugin.app, modal)
        modal.open()
    })
}
