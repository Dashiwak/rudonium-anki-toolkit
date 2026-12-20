// SPDX-License-Identifier: GPL-3.0-only
/** Review linked Markdown before committing rule changes. Quick Start calls this only on final save. */
import { MarkdownView, Modal, Notice, TFile } from 'obsidian'
import { Md5 } from 'ts-md5'
import type MyPlugin from '../main'
import { invoke } from './anki'
import { checkPinnedAnkiProfile, readActiveAnkiProfile } from './anki-profile'
import { hasPendingAnkiWrite, hasPendingBidirectionalWrite, withAnkiWriteDeadline } from './anki-transport'
import { parseAnkiIdMarker } from './anki-id-marker'
import { configuredModels, readRule, type RuleSettings } from './note-type-rules'
import { readAuditRepairNotes } from './audit-repair-match'
import { findBidirectionalBlocks, type BidirectionalBlock } from './bidirectional-blocks'
import { findPresetBlocks, presetReaders } from './page-card'
import { cardMetadataEnd } from './bidirectional-markdown'
import { archivedIdMarkers, findIdMarkers } from './duplicate-markers'
import { editorPreviewMetadata } from './card-preview-metadata'
import { applyRemNoteMetadata, selectableCardFormats, formatTemplateFields, isKnowledgeRule, remNoteExpression } from './card-format-presets'
import { formattedWizardSample, readDelimitedRule } from './delimited-rule'
import { confirmDialog } from './dialog-confirmation'
import { deletionPresence } from './deletion-source'
import { installModalLayout } from './modal-layout'
import { isSyncAuditReportPath, resolveSyncScope, scanProfileFreeSettings } from './sync-profiles'
import { parsePortableMarkdown } from './portable-parser'
import { settingToData } from './setting-to-data'
import { uiFor, type UiText } from './interface-language'
import type { CardPreviewCandidate } from './file'
import type { ParsedSettings } from './interfaces/settings-interface'

type Fields = Record<string, string[]>
interface Change { model: string; from: string; to: string; remove: boolean }
interface RecordRow {
    id: number
    line: number
    card: CardPreviewCandidate
    file: TFile
    changed: boolean
    block?: BidirectionalBlock
    converted?: string
    marker?: string
}
interface SourceFile { file: TFile; text: string; oldCards: CardPreviewCandidate[] }
type Decision = 'keep' | 'convert' | 'delete' | 'template'
type Edit = { row: RecordRow; replacement: string }
interface PlannedFile extends SourceFile { after: string; edits: Edit[] }
const cancelError = (t: UiText) => new Error(t('Rule changes cancelled.', 'Изменение правила отменено.'))
const changedError = (t: UiText) => new Error(t('The source or Anki profile changed. Review the rule again.',
    'Исходный файл или профиль Anki изменился. Откройте проверку правила заново.'))

export function changedCardRules(before: RuleSettings, after: RuleSettings, fields: Fields): Change[] {
    const next = new Set(configuredModels(after, fields))
    return configuredModels(before, fields).flatMap(model => {
        const from = readRule(before, model).expression, to = readRule(after, model).expression
        const remove = !next.has(model)
        return remove || from !== to ? [{ model, from, to, remove }] : []
    })
}

function exportSignature(card: CardPreviewCandidate): string {
    const note = card.note
    return JSON.stringify([card.identifier, note.modelName, note.deckName, Object.entries(note.fields).sort(),
        [...note.tags].sort()])
}
function sameRecords(previous: readonly CardPreviewCandidate[], current: readonly CardPreviewCandidate[]): boolean {
    const signatures = current.map(exportSignature).sort()
    return previous.length === current.length && previous.map(exportSignature).sort().every((value, i) => value === signatures[i])
}

export function formatRuleBlock(expression: string, model: string, names: readonly string[], block: BidirectionalBlock,
    marker: string, syntax: MyPlugin['settings']['Syntax']): string | undefined {
    if (names.length < 2) return
    const values = [block.front, block.back, ...names.slice(2).map(name => block.extra[name] ?? '')]
    const preset = selectableCardFormats.find(item => item.expression === expression)
    const formatted = preset?.id
    const eol = block.eol
    const join = (lines: string[]) => lines.join(eol)
    if (!expression) {
        const lines = names.flatMap((name, i) => values[i] ? [name + ': ' + values[i]] : [])
        return join([syntax['Begin Note'], model, ...lines, marker, syntax['End Note']])
    }
    const [front, back] = values
    let body: string
    if (preset?.template) {
        const sample = formatTemplateFields(preset, values)
        if (!sample) return
        body = sample.replaceAll('\n', eol)
    } else if (formatted === 'remnote' || isKnowledgeRule(expression)) {
        const parts = [front, back]
        if (block.extra['Add Reverse']) parts.push('R')
        if (block.extra.FrontLang) parts.push('F=' + block.extra.FrontLang)
        if (block.extra.BackLang) parts.push('B=' + block.extra.BackLang)
        body = '- ' + parts.join(' :: ')
    } else if (formatted === 'qa') body = join(['Q: ' + front, 'A: ' + back])
    else if (formatted === 'spaced') body = join([front, '?', back])
    else if (formatted === 'neuracache') body = join([front + ' #flashcard', back])
    else if (formatted === 'table') body = join(['| Front | Back |', '| --- | --- |', '| ' + front + ' | ' + back + ' |'])
    else if (formatted === 'section') return join(['## ' + front + ' #anki-section', marker, '', back])
    else {
        const layout = readDelimitedRule(expression)
        if (layout && layout.count <= values.length) {
            body = formattedWizardSample(layout, values.slice(0, layout.count), eol)
        } else {
            const literals = presetReaders({ [model]: expression }, { [model]: [...names] })[0]?.literals
            if (!literals || literals.length - 1 > values.length) return
            body = literals.slice(1).reduce((s, part, index) => s + values[index] + part, literals[0])
        }
    }
    return body + eol + marker
}

function promptRows(plugin: MyPlugin, t: UiText, change: Change, rows: RecordRow[], signal: AbortSignal, template?: string): Promise<Decision | undefined> {
    return new Promise(resolve => {
        class ImpactDialog extends Modal {
            private choice?: Decision
            private readonly abandon = () => this.close()
            onOpen(): void {
                installModalLayout(this, t)
                this.titleEl.setText(t('Linked notes · ', 'Связанные записи · ') + change.model)
                const lost = rows.filter(row => row.changed).length
                const eligible = rows.filter(row => change.remove ? row.block : row.converted !== undefined).length
                const summary = this.contentEl.createDiv({ cls: 'rudonium-impact-summary' })
                summary.createEl('strong', { text: t(`Affected notes · ${lost} of ${rows.length}`, `Затронуто записей · ${lost} из ${rows.length}`) })
                if (lost) summary.createEl('span', { text: t('These notes will lose or change their field mappings.',
                    'У этих записей изменится сопоставление полей или пропадёт связь с блоком.') })
                this.contentEl.createEl('p', { text: change.remove ? t(
                    `You can keep every card, or delete ${eligible} verified blocks and the Anki notes linked to them. Other blocks stay in Markdown.`,
                    `Можно сохранить все карточки или удалить подтверждённые блоки (${eligible}) и их записи в Anki. Остальной текст сохранится.`) :
                    t(`A verified conversion with the same ID and fields is available for ${eligible} blocks. Other blocks can be edited in Obsidian.`,
                        `Для ${eligible} блоков найден перевод в новый формат с прежним ID и полями. Другие блоки можно отредактировать в Obsidian.`) })
                const details = this.contentEl.createEl('details', { cls: 'rudonium-form-panel' })
                details.createEl('summary', { text: t('Files and linked IDs', 'Файлы и связанные ID') })
                const list = details.createEl('ul', { cls: 'rudonium-impact-list' })
                let limit = 0
                const more = details.createEl('button', { text: t('Show more', 'Показать ещё') })
                const page = () => {
                    const end = Math.min(rows.length, limit + 40)
                    for (; limit < end; limit++) {
                        const row = rows[limit]
                        const enabled = change.remove ? !!row.block : row.converted !== undefined
                        const item = list.createEl('li')
                        item.createEl('span', { text: `${row.file.path} · ${row.line} · ID ${row.id}` })
                        item.createEl('small', { text: enabled ? change.remove ? t('Selected for removal', 'К удалению') : t('Can convert', 'Можно преобразовать')
                            : !row.changed ? t('Link retained', 'Связь сохранится') : t('Manual review', 'Вручную'),
                            cls: enabled && change.remove ? 'rudonium-text-error' : 'rudonium-text-muted' })
                    }
                    more.hidden = limit >= rows.length
                }
                page()
                more.onclick = page
                if (template !== undefined) {
                    const prepare = this.contentEl.createEl('button', { text: t('Set a conversion template…', 'Задать шаблон преобразования…') })
                    prepare.onclick = () => { this.choice = 'template'; this.close() }
                }
                const footer = this.contentEl.createDiv({ cls: ['modal-button-container', 'rudonium-dialog-footer'] })
                const action = (label: string, value: Decision | undefined, css?: string) => {
                    const button = footer.createEl('button', { text: label, ...(css ? { cls: css } : {}) })
                    button.onclick = () => { this.choice = value; this.close() }
                    return button
                }
                if (eligible) action(change.remove ? t('Delete from both…', 'Удалить с обеих сторон…') :
                    t('Convert blocks', 'Преобразовать блоки'), change.remove ? 'delete' : 'convert', change.remove ? 'rudonium-caution-action' : 'mod-cta')
                action(change.remove ? t('Remove rule only', 'Убрать только правило') : t('Save rule only', 'Сохранить только правило'), 'keep')
                action(t('Cancel', 'Отмена'), undefined).focus()
                signal.addEventListener('abort', this.abandon, { once: true })
                if (signal.aborted) this.close()
            }
            onClose(): void { signal.removeEventListener('abort', this.abandon); this.contentEl.empty(); resolve(this.choice) }
        }
        new ImpactDialog(plugin.app).open()
    })
}

function conversionTemplate(plugin: MyPlugin, t: UiText, model: string, names: string[], rows: RecordRow[],
    initial: string, signal: AbortSignal): Promise<string | undefined> {
    return new Promise(resolve => {
        class TemplateDialog extends Modal {
            private value?: string
            private readonly abandon = () => this.close()
            onOpen(): void {
                installModalLayout(this,t)
                this.titleEl.setText(t('Conversion template · ', 'Шаблон преобразования · ') + model)
                this.contentEl.createEl('p', { cls: 'rudonium-form-context', text: t('Enter the Markdown around the fields. Rudonium inserts each existing ID and checks all resulting fields.',
                    'Введите Markdown вокруг полей. Rudonium добавит прежний ID и проверит значения всех полей.') })
                const tokens = this.contentEl.createDiv({ cls: 'rudonium-template-fields' })
                names.forEach((name, i) => tokens.createEl('span', { text: '{{' + (i + 1) + '}} ' + name }))
                const label = this.contentEl.createEl('label', { cls: 'rudonium-template-label', text: t('Markdown template', 'Шаблон Markdown') })
                const area = label.createEl('textarea', { attr: { rows: '4' } })
                area.value = initial
                const result = this.contentEl.createDiv({ cls: 'rudonium-template-output' })
                result.createEl('strong', { text: t('Preview', 'Предпросмотр') })
                const sample = result.createEl('pre')
                const first = rows.find(row=>row.block && row.marker && row.changed)
                const render = () => {
                    const value = first && fillTemplate(area.value, first, names)
                    sample.setText(value || t('No preview available.', 'Предпросмотр недоступен.'))
                }
                area.oninput = render
                render()
                const footer = this.contentEl.createDiv({cls:['modal-button-container','rudonium-dialog-footer']})
                footer.createEl('button',{cls:'mod-cta',text:t('Check template','Проверить шаблон')}).onclick=()=>{
                    this.value=area.value;this.close()
                }
                footer.createEl('button',{text:t('Back','Назад')}).onclick=this.abandon
                signal.addEventListener('abort',this.abandon,{once:true})
                if(signal.aborted)this.close()
            }
            onClose(): void { signal.removeEventListener('abort',this.abandon); this.contentEl.empty(); resolve(this.value) }
        }
        new TemplateDialog(plugin.app).open()
    })
}

function fillTemplate(template: string, row: RecordRow, names: readonly string[]): string | undefined {
    if (!template.trim() || template.length>65536 || !row.marker || !row.block || !row.changed) return
    const block=row.block
    const values=[block.front,block.back,...names.slice(2).map(name=>block.extra[name]??'')]
    let first=false, invalid=false
    const body=template.replace(/\r\n|\r|\n/g,block.eol).replace(/\{\{(\d+)\}\}/g,(_match, digits: string)=>{
        const i=Number(digits)-1
        if(i===0)first=true
        if(i<0||i>=values.length)invalid=true
        return values[i]??''
    })
    return first&&!invalid ? body+block.eol+row.marker : undefined
}

function changesToText(text: string, edits: Edit[]): string {
    let end = text.length, tail = ''
    for (const edit of [...edits].sort((a, b) => b.row.block!.start - a.row.block!.start)) {
        const block = edit.row.block!
        if (block.end > end || block.end <= block.start) throw new Error('Overlapping card blocks / Блоки карточек пересекаются.')
        tail = edit.replacement + text.slice(block.end, end) + tail
        end = block.start
    }
    return text.slice(0, end) + tail
}

function stableBoundary(text: string, card: CardPreviewCandidate, block: BidirectionalBlock): boolean {
    const skipBreaks = (value: string) => value.replace(/^[\r\n]+|[\r\n]+$/gu, '')
    return card.start <= block.start && card.end >= block.end &&
        skipBreaks(text.slice(card.start, block.start)) === '' && skipBreaks(text.slice(block.end, card.end)) === '' &&
        cardMetadataEnd(text, block) === block.end
}

function checkDirty(plugin: MyPlugin, t: UiText, ids: Set<number>, paths: Set<string>): void {
    for (const { view } of plugin.app.workspace.getLeavesOfType('markdown')) {
        if (!(view instanceof MarkdownView) || !view.file || view.getMode() !== 'source') continue
        const text = view.getViewData()
        if (text.replace(/\r\n/g, '\n') === view.data.replace(/\r\n/g, '\n')) continue
        if (paths.has(view.file.path) || findIdMarkers(text, plugin.settings.Syntax).some(m => ids.has(m.id)) ||
            archivedIdMarkers(text).some(m => ids.has(m.id))) throw new Error(t(
            `Save changes in ${view.file.path} and review the rule again.`, `Сохраните изменения в «${view.file.path}» и повторите проверку правила.`))
    }
}

/** Called inside the scan lock by both settings entry points. No I/O for metadata-only rule changes. */
export async function reviewRuleChanges(plugin: MyPlugin, before: RuleSettings, after: RuleSettings, fields: Fields,
    signal: AbortSignal, profile?: string, switching = false): Promise<(() => Promise<void>) | undefined> {
    const changes = changedCardRules(before, after, fields)
    if (!changes.length) return
    const t = uiFor(plugin.settings), { app } = plugin
    const syntax = plugin.settings.Syntax
    const setup = switching && profile ? plugin.settings.ANKI_PROFILE_SETUPS?.[profile] : undefined
    const base = switching ? { ...plugin.settings, PAGE_MODEL: setup?.pageModel, FOLDER_DECKS: setup?.folderDecks ?? {},
        FOLDER_DEFAULT_DECKS: setup?.forceFolderDefaults, Defaults: { ...plugin.settings.Defaults, Deck: setup?.deck ?? 'Default' } } : plugin.settings
    const previousSettings = { ...base, ...before }
    const nextSettings = { ...base, ...after }
    const previous = await settingToData(app, scanProfileFreeSettings(previousSettings), fields, [])
    const next = await settingToData(app, scanProfileFreeSettings(nextSettings), fields, [])
    const scope = resolveSyncScope(plugin, previousSettings)
    const sourceFiles = new Map<string, SourceFile>()
    const owners = new Map<number, number>()
    const problems: string[] = []
    const byModel = new Map(changes.map(change => [change.model, [] as RecordRow[]]))
    const stamps = new Map(scope.allFiles.map(file => [file.path, [file, file.stat.mtime, file.stat.size] as const]))
    const read = async (data: ParsedSettings, file: TFile, text: string, ids: number[]) =>
        (await parsePortableMarkdown(app, data, file, text, ids, { preview: true, syntax, noteTypes: new Set(Object.keys(fields)),
            metadata: editorPreviewMetadata(text, app.metadataCache.getCache(file.path)), regexpOptions: { signal } })).previewCandidates ?? []
    const readers = presetReaders(Object.fromEntries(changes.map(c => [c.model, c.from])), fields)
    for (const file of scope.allFiles) {
        signal.throwIfAborted()
        try {
            const text = await app.vault.cachedRead(file)
            const markers = findIdMarkers(text, syntax)
            for (const marker of markers.concat(archivedIdMarkers(text))) owners.set(marker.id, (owners.get(marker.id) ?? 0) + 1)
            if (!markers.length) continue
            const ids = markers.map(m => m.id)
            const oldCards = await read(previous, file, text, ids)
            const linked = oldCards.filter(card => card.identifier !== undefined && byModel.has(card.note.modelName))
            if (!linked.length) continue
            const afterCards = await read(next, file, text, ids)
            const blocks = [...findBidirectionalBlocks(text, syntax, fields), ...findPresetBlocks(text, readers, markers, undefined, syntax)]
            const newLinks = new Map<number, CardPreviewCandidate[]>()
            for (const card of afterCards) if (card.identifier !== undefined) {
                const existing = newLinks.get(card.identifier) ?? []
                existing.push(card)
                newLinks.set(card.identifier, existing)
            }
            sourceFiles.set(file.path, { file, text, oldCards })
            for (const card of linked) {
                const id = card.identifier!, model = card.note.modelName
                const matching = newLinks.get(id) ?? []
                const changed = matching.length !== 1 || exportSignature(card) !== exportSignature(matching[0])
                const oldMarker = markers.find(m => m.id === id)
                const candidates = blocks.filter(b => b.id === id && b.model === model && stableBoundary(text, card, b))
                const exact = candidates.length === 1 ? candidates[0] : undefined
                // A permissive old RemNote rule may have imported a documentation paragraph. Never rewrite/delete it.
                const block = scope.contains(file.path) && exact && (exact.format !== 'remnote' ||
                    /^[-*+]\s/u.test(text.slice(exact.start, exact.end)) && !text.slice(exact.start, exact.idStart).includes('`')) ? exact : undefined
                if (block?.format === 'remnote') {
                    const extras = { ...block.extra }
                    applyRemNoteMetadata(remNoteExpression, text.slice(block.start, block.idStart), extras, fields[model])
                    block.extra = extras
                }
                const row: RecordRow = { id, file, line: block?.line ?? oldMarker?.line ?? 1, card, changed, block }
                const change = changes.find(c => c.model === model)!
                if (block && changed && !change.remove) {
                    const markerLine = text.slice(block.idStart).split(/\r?\n/u, 1)[0]
                    const marker = parseAnkiIdMarker(markerLine)
                    if (marker?.id === id && markerLine.slice(marker.to).trim() === '' &&
                        !text.slice(block.start, block.end).split(/\r?\n/u).some(s => /^Tags:|^SUSPEND(?:\s|$)/u.test(s))) {
                        row.marker = markerLine
                        row.converted = formatRuleBlock(change.to, model, fields[model], block, markerLine, syntax)
                    }
                }
                byModel.get(model)!.push(row)
            }
        } catch (error) {
            signal.throwIfAborted()
            problems.push(file.path + ' · ' + (error instanceof Error ? error.message : String(error)))
        }
    }

    // Verify grouped proposals against the complete export, including all unaffected cards and unlinked candidates.
    const verifyConverted = async (model: string, rows: RecordRow[]) => {
        const proposals = new Map<string, Edit[]>()
        for (const row of rows) {
            if (switching || problems.length || owners.get(row.id) !== 1) { row.block = undefined; row.converted = undefined }
            if (row.converted === undefined) continue
            const edits = proposals.get(row.file.path) ?? []
            edits.push({ row, replacement: row.converted })
            proposals.set(row.file.path, edits)
        }
        for (const [path, edits] of proposals) {
            const source = sourceFiles.get(path)!
            try {
                const converted = changesToText(source.text, edits)
                const cards = await read(next, source.file, converted, findIdMarkers(converted, syntax).map(m => m.id))
                const beforeModel = source.oldCards.filter(c => c.note.modelName === model)
                if (sameRecords(beforeModel, cards.filter(c => c.note.modelName === model))) continue
            } catch { signal.throwIfAborted() }
            for (const { row } of edits) row.converted = undefined
        }
    }
    for (const [model,rows] of byModel) await verifyConverted(model,rows)
    if (problems.length) {
        const accepted = await confirmDialog(app, t, { signal,
            title: t('Some files could not be checked', 'Проверены не все файлы'),
            message: t('Counts cover readable files only. You can change the rule and keep every source and Anki note.',
                'Счётчики относятся к проверенным файлам. Можно изменить правило и сохранить все исходники и записи Anki.') +
                '\n' + problems.slice(0, 10).join('\n'), accept: t('Review rule', 'Проверить правило'), cancel: t('Cancel', 'Отмена') })
        if (!accepted) throw cancelError(t)
    }
    const groups = new Map<string, Edit[]>()
    const toDelete: RecordRow[] = []
    for (const change of changes) {
        const rows = byModel.get(change.model)!
        if (!change.remove && !rows.some(row => row.changed)) continue
        const custom = change.to && !selectableCardFormats.some(p=>p.expression===change.to) && !isKnowledgeRule(change.to)
        let template = custom && !change.remove && rows.some(r=>r.block && r.marker && r.changed) ? '{{1}} :: {{2}}' : undefined
        let action: Decision | undefined
        do {
            signal.throwIfAborted()
            action = await promptRows(plugin, t, change, rows, signal, template)
            if (action === 'template' && template !== undefined) {
                const entered = await conversionTemplate(plugin,t,change.model,fields[change.model],rows,template,signal)
                if (entered !== undefined) {
                    template=entered
                    for (const row of rows) row.converted=fillTemplate(template,row,fields[change.model])
                    await verifyConverted(change.model,rows)
                }
            }
        } while (action === 'template')
        if (!action) throw cancelError(t)
        if (action === 'keep') continue
        for (const row of rows) {
            if (!row.block || action === 'convert' && row.converted === undefined) continue
            const edits = groups.get(row.file.path) ?? []
            edits.push({ row, replacement: action === 'delete' ? '' : row.converted! })
            groups.set(row.file.path, edits)
            if (action === 'delete') toDelete.push(row)
        }
    }
    const deletedIds = new Set(toDelete.map(row => row.id))
    const allIds = new Set([...groups.values()].flatMap(edits => edits.map(e => e.row.id)))
    const paths = new Set(groups.keys())
    const assertVault = () => {
        signal.throwIfAborted()
        const files = app.vault.getMarkdownFiles().filter(file => !isSyncAuditReportPath(file.path))
        if (files.length !== stamps.size || files.some(file => {
            const value = stamps.get(file.path)
            return !value || value[0] !== file || value[1] !== file.stat.mtime || value[2] !== file.stat.size
        })) throw changedError(t)
        checkDirty(plugin, t, allIds, paths)
    }
    assertVault()
    if (!groups.size) return
    const plans: PlannedFile[] = []
    for (const [path, edits] of groups) {
        const source = sourceFiles.get(path)!
        const result = changesToText(source.text, edits)
        const current = await read(next, source.file, result, findIdMarkers(result, syntax).map(m => m.id))
        const expected = source.oldCards.filter(c => c.identifier === undefined || !deletedIds.has(c.identifier))
        // Saving a rule can add new matches elsewhere. A bulk rewrite must not alter another card as a side effect.
        if (!sameRecords(expected, current)) throw new Error(t(
            `The new rule would also change other cards in ${path}. Save the rule alone or adjust its boundaries.`,
            `Новое правило меняет и другие карточки в «${path}». Сохраните только правило или уточните его границы.`))
        if (await app.vault.read(source.file) !== source.text) throw changedError(t)
        plans.push({ ...source, after: result, edits })
    }
    let pinned: string | undefined
    let remoteSignatures = new Map<number, string>()
    if (toDelete.length) {
        pinned = profile ?? plugin.settings.ACTIVE_SETUP_PROFILE ?? plugin.settings.EXPECTED_ANKI_PROFILE
        if (!pinned || await readActiveAnkiProfile(signal) !== pinned) throw new Error(t(
            'Verify the Anki profile in Quick Start before deleting linked notes.',
            'Перед удалением связанных записей проверьте профиль Anki в быстром старте.'))
        const presence = await deletionPresence([...deletedIds], pinned)
        const remote = await readAuditRepairNotes([...deletedIds].filter(id => presence.get(id)), signal)
        for (const row of toDelete) {
            const note = remote.get(row.id)
            if (!note) continue // Also permits finishing a local cleanup after an already confirmed remote deletion.
            if (note.modelName !== row.card.note.modelName || note.fieldNames[0] !== fields[note.modelName]?.[0] ||
                note.firstField !== row.card.note.fields[note.fieldNames[0]] ||
                row.card.authoredFields?.some(name => note.fields[name] !== row.card.note.fields[name])) throw new Error(t(
                `Anki note ${row.id} differs from the reviewed Markdown block. Audit it before deleting.`,
                `Данные записи Anki ${row.id} отличаются от блока в Obsidian. Перед удалением проверьте его в аудите.`))
            remoteSignatures.set(row.id, note.signature)
        }
        if (!await confirmDialog(app, t, { signal, title: t('Permanently delete the selected records?', 'Удалить выбранные записи?'),
            message: t(`Anki profile: ${pinned}. Anki notes: ${remote.size}. Markdown blocks: ${toDelete.length}. Anki deletes their cards and review history.`,
                `Профиль Anki — ${pinned}. Записей в Anki — ${remote.size}, блоков в Obsidian — ${toDelete.length}. Вместе с записями Anki удалит их карточки и историю повторений.`),
            accept: t('Delete notes and blocks', 'Удалить записи и блоки'), cancel: t('Cancel', 'Отмена'), destructive: true })) throw cancelError(t)
    }
    const actions = plans.map(plan => ({ path: plan.file.path, before: digest(plan.text), after: digest(plan.after),
        edits: plan.edits.map(edit => ({ id: edit.row.id, model: edit.row.card.note.modelName, start: edit.row.block!.start,
            end: edit.row.block!.end, original: digest(plan.text.slice(edit.row.block!.start, edit.row.block!.end)),
            replacement: edit.replacement, delete: deletedIds.has(edit.row.id),
            remote: remoteSignatures.has(edit.row.id) ? digest(remoteSignatures.get(edit.row.id)!) : null })) }))
    const job: RuleJob = { version: 1, profile: pinned ?? profile ?? '', changes, actions }
    assertVault()
    const previousJob = await getJob(plugin)
    if (previousJob && !await confirmDialog(app, t, { signal,
        title: t('Replace the pending operation?', 'Заменить незавершённую операцию?'),
        message: t('Review the pending operation using “Resume note format changes” before replacing it.',
            'Прежнюю операцию можно проверить командой «Продолжить изменение формата карточек». При замене её план будет удалён.'),
        accept: t('Replace plan', 'Заменить план'), cancel: t('Cancel', 'Отмена'), destructive: true })) throw cancelError(t)
    await storeJob(plugin, job)
    // The settings owner calls this only after saveAllData succeeds. Until then neither store is touched.
    return () => finishJob(plugin, job)
}

interface JobEdit { id: number; model: string; start: number; end: number; original: string; replacement: string; delete: boolean; remote: string | null }
interface JobFile { path: string; before: string; after: string; edits: JobEdit[] }
interface RuleJob { version: 1; profile: string; changes: Change[]; actions: JobFile[] }
const digest = (text: string) => String(Md5.hashStr(text))
function jobPath(plugin: MyPlugin): string {
    return (plugin.manifest.dir ?? plugin.app.vault.configDir + '/plugins/' + plugin.manifest.id) + '/pending-rule-change.json'
}
async function getJob(plugin: MyPlugin): Promise<RuleJob | undefined> {
    const primary = jobPath(plugin), adapter = plugin.app.vault.adapter
    const path = await adapter.exists(primary) ? primary : primary + '.previous'
    if (!await adapter.exists(path)) return
    const job = JSON.parse(await adapter.read(path)) as RuleJob
    if (job?.version !== 1 || typeof job.profile !== 'string' || !Array.isArray(job.changes) || !Array.isArray(job.actions) ||
        job.actions.some(f => typeof f.path !== 'string' || !Array.isArray(f.edits) || !f.edits.length ||
            f.edits.some(e => !Number.isSafeInteger(e.id) || e.id <= 0 || !Number.isSafeInteger(e.start) || !Number.isSafeInteger(e.end) ||
                typeof e.replacement !== 'string' || typeof e.delete !== 'boolean'))) throw new Error('Unrecognized rule change plan / План изменения правила повреждён.')
    return job
}

async function storeJob(plugin: MyPlugin, job: RuleJob): Promise<void> {
    const { adapter } = plugin.app.vault, path = jobPath(plugin), temp = path + '.new', backup = path + '.previous'
    const raw = JSON.stringify(job)
    await adapter.write(temp, raw)
    if (await adapter.read(temp) !== raw) throw changedError(uiFor(plugin.settings))
    if (await adapter.exists(path)) {
        if (await adapter.exists(backup)) await adapter.remove(backup)
        await adapter.rename(path, backup)
    }
    await adapter.rename(temp, path)
    plugin.pendingRuleChange = true
    if (JSON.stringify(await getJob(plugin)) !== raw) throw changedError(uiFor(plugin.settings))
}

function verifiedJobText(text: string, file: JobFile, t: UiText, syntax: MyPlugin['settings']['Syntax']): string {
    let end = text.length, tail = ''
    for (const edit of [...file.edits].sort((a,b) => b.start - a.start)) {
        const original = text.slice(edit.start, edit.end)
        if (edit.start < 0 || edit.end <= edit.start || edit.end > end || digest(original) !== edit.original ||
            edit.delete !== (edit.replacement === '') || findIdMarkers(original, syntax).filter(m => m.id === edit.id).length !== 1) throw changedError(t)
        tail = edit.replacement + text.slice(edit.end, end) + tail
        end = edit.start
    }
    const result = text.slice(0, end) + tail
    if (digest(result) !== file.after) throw changedError(t)
    return result
}

async function finishJob(plugin: MyPlugin, job: RuleJob): Promise<void> {
    const t = uiFor(plugin.settings), { app } = plugin
    const paths = new Set(job.actions.map(f => f.path))
    const ids = new Set(job.actions.flatMap(f => f.edits.map(e => e.id)))
    const models = new Set(configuredModels(plugin.settings, plugin.fields_dict))
    const scope = resolveSyncScope(plugin)
    const assertSettings = () => {
        if (job.profile && plugin.settings.ACTIVE_SETUP_PROFILE && job.profile !== plugin.settings.ACTIVE_SETUP_PROFILE ||
            job.changes.some(c => models.has(c.model) === c.remove || readRule(plugin.settings, c.model).expression !== c.to)) throw changedError(t)
    }
    let completed = 0
    let currentFile = ''
    try {
        assertSettings()
        if (JSON.stringify(await getJob(plugin)) !== JSON.stringify(job)) throw changedError(t)
        // Re-read ownership on resume, including duplicates in notes outside the export scope.
        const stamps = new Map(scope.allFiles.map(file => [file.path, [file, file.stat.mtime, file.stat.size] as const]))
        const owners = new Map<number, string>()
        for (const file of scope.allFiles) {
            const text = await app.vault.cachedRead(file)
            for (const marker of findIdMarkers(text, plugin.settings.Syntax).concat(archivedIdMarkers(text))) {
                if (!ids.has(marker.id)) continue
                if (owners.has(marker.id)) throw changedError(t)
                owners.set(marker.id, file.path)
            }
        }
        checkDirty(plugin, t, ids, paths)
        const assertCurrent = () => {
            assertSettings()
            const files = app.vault.getMarkdownFiles().filter(f => !isSyncAuditReportPath(f.path))
            if (files.length !== stamps.size || files.some(f => { const s = stamps.get(f.path); return !s || s[0] !== f || s[1] !== f.stat.mtime || s[2] !== f.stat.size })) throw changedError(t)
            checkDirty(plugin, t, ids, paths)
        }
        for (const item of job.actions) {
            currentFile = item.path + ' · ID ' + item.edits.slice(0, 8).map(e => e.id).join(', ')
            assertCurrent()
            const file = app.vault.getAbstractFileByPath(item.path)
            if (!(file instanceof TFile) || file.extension !== 'md' || !scope.contains(item.path)) throw changedError(t)
            const current = await app.vault.read(file), sum = digest(current)
            const done = sum === item.after
            if (!done && sum !== item.before) throw changedError(t)
            for (const { id, delete: remove } of item.edits) {
                if (owners.get(id) !== (done && remove ? undefined : file.path)) throw changedError(t)
            }
            const checkEditor = () => {
                for (const { view } of app.workspace.getLeavesOfType('markdown')) {
                    if (view instanceof MarkdownView && view.file?.path === item.path && view.getMode() === 'source' &&
                        view.getViewData().replace(/\r\n/g,'\n') !== current.replace(/\r\n/g,'\n')) throw changedError(t)
                }
            }
            checkEditor()
            const result = done ? undefined : verifiedJobText(current, item, t, plugin.settings.Syntax)
            const deletions = item.edits.filter(e => e.delete)
            if (deletions.length) {
                if (!job.profile || hasPendingAnkiWrite(app) || hasPendingBidirectionalWrite(app)) throw changedError(t)
                const targets = deletions.map(e => e.id)
                const presence = await deletionPresence(targets, job.profile)
                const existing = targets.filter(id => presence.get(id))
                if (done && existing.length) throw changedError(t)
                // An absent note may already have been deleted by a prior request whose reply was lost.
                const fresh = await readAuditRepairNotes(existing)
                if (deletions.some(e => presence.get(e.id) && (!fresh.has(e.id) || digest(fresh.get(e.id)!.signature) !== e.remote))) throw changedError(t)
                if (existing.length) {
                    assertCurrent()
                    await checkPinnedAnkiProfile(job.profile)
                    assertCurrent()
                    checkEditor()
                    try {
                        if (await withAnkiWriteDeadline(app, () => invoke('deleteNotes', { notes: existing }), 'Delete reviewed rule notes') !== null) throw changedError(t)
                    } catch (writeError) {
                        // AnkiConnect may have committed even when the response was lost. Never dispatch again here.
                        const observed = await deletionPresence(existing, job.profile)
                        if (existing.some(id => observed.get(id) !== false)) throw writeError
                    }
                }
                const confirmed = await deletionPresence(targets, job.profile)
                if (targets.some(id => confirmed.get(id) !== false)) throw changedError(t)
            }
            if (result !== undefined) {
                assertCurrent()
                checkEditor()
                await app.vault.process(file, raw => { if (raw !== current) throw changedError(t); return result })
                stamps.set(file.path, [file, file.stat.mtime, file.stat.size])
            }
            completed++
        }
        const path = jobPath(plugin), adapter = app.vault.adapter
        if (await adapter.exists(path + '.previous')) await adapter.remove(path + '.previous')
        if (await adapter.exists(path)) await adapter.remove(path)
        plugin.pendingRuleChange = false
    } catch (error) {
        const reason = error instanceof Error ? error.message : String(error)
        throw new Error(t(`Rule saved. Verified files: ${completed}/${job.actions.length}. Use “Resume note format changes”. `, 
            `Правило сохранено. Проверено файлов — ${completed} из ${job.actions.length}. Используйте команду «Продолжить изменение формата карточек». `) + (currentFile ? currentFile + ' · ' : '') + reason)
    }
}

export function registerRuleChangeRecovery(plugin: MyPlugin, lock: (action: () => Promise<void>) => Promise<unknown>): void {
    const t = uiFor(plugin.settings)
    // A concurrent save/completion wins over this initial read.
    const path = jobPath(plugin), adapter = plugin.app.vault.adapter
    void adapter.exists(path).then(found => found || adapter.exists(path + '.previous'))
        .then(found => { plugin.pendingRuleChange ??= found })
        .catch(() => { plugin.pendingRuleChange ??= true })
    plugin.addCommand({ id: 'resume-note-format-changes', name: t('Resume note format changes', 'Продолжить изменение формата карточек'),
        callback: () => { void lock(async () => {
            const job = await getJob(plugin)
            if (!job) { new Notice(t('No pending note format changes.', 'Незавершённых изменений формата нет.')); return }
            const count = job.actions.reduce((n,f) => n + f.edits.length, 0)
            const willDelete = job.actions.some(f => f.edits.some(e => e.delete))
            if (await confirmDialog(plugin.app,t,{title:t('Resume the reviewed operation?', 'Продолжить подтверждённую операцию?'),
                message:t(`Profile: ${job.profile}. Selected blocks: ${count}. Files: ${job.actions.length}. `,
                    `Профиль — ${job.profile}. Блоков — ${count}. Файлов — ${job.actions.length}. `) +
                    (willDelete ? t('Confirmed deletions include Anki review history.', 'При удалении записей из Anki удаляется и история повторений.') : '') +
                    '\n' + job.actions.slice(0,10).map(f=>f.path).join('\n'),
                accept:t('Resume', 'Продолжить'),cancel:t('Cancel','Отмена'),destructive:willDelete})) {
                await finishJob(plugin,job)
                new Notice(t('Note format changes completed.', 'Изменение формата карточек завершено.'))
            }
        }).catch(error => { new Notice(error instanceof Error ? error.message : String(error)) }) } })
}
