// SPDX-License-Identifier: GPL-3.0-only
import { MarkdownView, TFile } from 'obsidian'
import type MyPlugin from '../main'
import { invoke, updateNoteFields } from './anki'
import { findOpenNotesForUpdate, readReviewedNoteSnapshots, snapshotFields } from './anki-delta'
import { cardFieldHazards } from './anki-card-impact'
import { requireExpectedAnkiProfile } from './anki-profile'
import { isProtectedAnkiTag } from './anki-study-state'
import { hasPendingAnkiWrite, withAnkiWriteDeadline } from './anki-transport'
import { hasPendingBidirectionalWrite } from './bidirectional-sync'
import { findIdMarkers } from './duplicate-markers'
import { sameEditorText } from './markdown-pipeline'
import { uiFor } from './interface-language'
import type { UiText } from './interface-language'
import { withFastScanReadLock } from './scan-state'
import { undoHistoryOperation } from './sync-change-history'
import type { SyncHistoryRow } from './sync-change-history'
import { ensureScheduledBackup } from './vault-backup'

/** Each expanded row explains its own availability. Historical diagnostic text
 * predates receipts, and replaying it could silently replace truncated values. */
export function undoUnavailable(row: SyncHistoryRow, t: UiText): string | undefined {
    if (row.undoState === 'done') return t('Undone', 'Изменение отменено')
    if (row.compact || row.omittedFields) return t('Only a summary was retained.', 'Сохранена только сводка операции.')
    if (!row.operationId || !row.undo || !row.profile || !row.noteId) {
        if (row.action === 'check' || row.action === 'skip' || row.action === 'error')
            return t('No confirmed change to undo.', 'Нет подтверждённых изменений для отмены.')
        return t('This operation has no complete, verified undo data.', 'Для этой операции нет полных проверенных данных для отмены.')
    }
    if (row.undo.kind === 'fields' && (!row.fields?.length || row.fields.some(field =>
        field.before === undefined || field.after === undefined || Boolean(field.before.trim()) !== Boolean(field.after.trim()) ||
        cardFieldHazards(field.name, field.after, field.before).length > 0)))
        return t('Changing these fields may alter the generated study cards.', 'Изменение этих полей может повлиять на набор учебных карточек.')
    if (row.undo.kind === 'tags' && [...row.undo.added, ...row.undo.removed].some(isProtectedAnkiTag))
        return t('Anki manages one of these tags.', 'Одним из этих тегов управляет Anki.')
}

function changed(t: UiText): Error {
    return new Error(t('The note or file has changed. Review its current contents.', 'Запись или файл изменились. Проверьте текущее содержимое.'))
}

/** Require one exact whole-card match and one live Markdown marker at that
 * location. Pasted examples in code fences and duplicate IDs cannot qualify.
 * File offsets can change when other notes are edited, moved or undone. */
function cardOffset(text: string, card: string, id: number, plugin: MyPlugin): number | undefined {
    const offset = text.indexOf(card)
    if (offset < 0 || text.indexOf(card, offset + 1) >= 0) return
    if (offset > 0 && !/[\r\n]/u.test(text[offset - 1])) return
    const next = text[offset + card.length]
    if (next && next !== '\n' && next !== '\r') return
    const matches = findIdMarkers(text, plugin.settings.Syntax).filter(marker => marker.id === id)
    if (matches.length !== 1) return
    const line = text.slice(0, offset).split('\n').length
    const last = line + card.split('\n').length - 1
    if (matches[0].line >= line && matches[0].line <= last) return offset
}

async function undoMarkdown(plugin: MyPlugin, row: SyncHistoryRow, markPending: () => Promise<void>, t: UiText): Promise<void> {
    if (!row.noteId || row.undo?.kind !== 'markdown') throw changed(t)
    const { before, after } = row.undo
    const id = row.noteId
    const { vault, workspace } = plugin.app
    const file = vault.getAbstractFileByPath(row.path)
    if (!(file instanceof TFile) || file.extension.toLowerCase() !== 'md') throw changed(t)
    const guard = () => {
        if (file.path !== row.path || vault.getAbstractFileByPath(row.path) !== file) throw changed(t)
        for (const { view } of workspace.getLeavesOfType('markdown')) {
            if (view instanceof MarkdownView && view.file === file && view.getMode() === 'source' &&
                !sameEditorText(view.getViewData(), view.data)) throw changed(t)
        }
    }
    const current = await vault.read(file)
    guard()
    if (row.undoState === 'pending' && cardOffset(current, before, id, plugin) !== undefined) return
    if (cardOffset(current, after, id, plugin) === undefined) throw changed(t)
    await markPending()
    await requireExpectedAnkiProfile(plugin, row.profile)
    await vault.process(file, text => {
        guard()
        const start = cardOffset(text, after, id, plugin)
        if (start === undefined) throw changed(t)
        return text.slice(0, start) + before + text.slice(start + after.length)
    })
    if (cardOffset(await vault.read(file), before, id, plugin) === undefined) throw changed(t)
}

async function undoRemote(plugin: MyPlugin, row: SyncHistoryRow, markPending: () => Promise<void>, t: UiText): Promise<void> {
    const { undo, noteId: id } = row
    if (!id || !undo || undo.kind === 'markdown') throw changed(t)
    const fields = row.fields ?? []
    const tags = undo.kind === 'tags' ? [...undo.added, ...undo.removed] : []
    const request = undo.kind === 'fields' ? updateNoteFields(id, Object.fromEntries(fields.map(f => [f.name, f.before]))) :
        { action: undo.added.length ? 'removeTags' as const : 'addTags' as const, params: { notes: [id], tags: tags.join(' ') } }
    const read = async () => {
        await requireExpectedAnkiProfile(plugin, row.profile)
        const note = (await readReviewedNoteSnapshots([id])).get(id)
        if (!note || note.modelName !== undo.model) throw changed(t)
        const actual = new Map(snapshotFields(note))
        const actualTags = new Set(note.tags.map(tag => tag.toLowerCase()))
        const matches = (side: 'before' | 'after') => undo.kind === 'fields' ?
            fields.length > 0 && fields.every(field => actual.has(field.name) && actual.get(field.name) === field[side]) :
            tags.every(tag => actualTags.has(tag.toLowerCase()) === (side === 'after' ? !!undo.added.length : !!undo.removed.length))
        return { before: matches('before'), after: matches('after') }
    }
    const state = await read()
    if (row.undoState === 'pending' && state.before) return
    if (!state.after) throw changed(t)
    if (request.action === 'updateNoteFields' && (await findOpenNotesForUpdate(new Map([[row.path, [request]]]))).has(id))
        throw new Error(t('Close the note in the Anki browser and retry.', 'Закройте запись в браузере Anki и повторите попытку.'))
    await markPending()
    if (!(await read()).after) throw changed(t)
    await requireExpectedAnkiProfile(plugin, row.profile)
    const result = await withAnkiWriteDeadline(plugin.app, () => invoke(request.action, request.params), 'Undo sync change')
    if (result !== null || !(await read()).before) throw changed(t)
}

/** Use the sync lock before acquiring the journal queue (in that order). Sync
 * itself can flush journal entries while holding that same lock. */
export function undoSyncChange(plugin: MyPlugin, id: string): Promise<void> {
    const t = uiFor(plugin.settings)
    return withFastScanReadLock(plugin, () => undoHistoryOperation(plugin, id, async (row, markPending) => {
        const unavailable = undoUnavailable(row, t)
        if (unavailable) throw new Error(unavailable)
        if (hasPendingAnkiWrite(plugin.app) || hasPendingBidirectionalWrite(plugin.app))
            throw new Error(t('Wait for the previous Anki write to finish.', 'Дождитесь завершения предыдущей записи в Anki.'))
        await requireExpectedAnkiProfile(plugin, row.profile)
        await ensureScheduledBackup(plugin, row.profile)
        if (row.undo.kind === 'markdown') await undoMarkdown(plugin, row, markPending, t)
        else await undoRemote(plugin, row, markPending, t)
        // A profile can change while Anki or the vault is returning its final readback.
        await requireExpectedAnkiProfile(plugin, row.profile)
    }))
}
