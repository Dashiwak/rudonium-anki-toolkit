/*! SPDX-License-Identifier: GPL-3.0-only */
/**
 * Считает подтверждённые, пропущенные и ожидающие проверки изменения для итогового сообщения. У
 * одной записи может быть несколько изменённых или пропущенных полей.
 */
import type { ExportCardIssue } from './card-export-diagnostics'
import type { UiText } from './interface-language'

// Recoverability controls whether the rest of the run may continue. The sync
// engine still guards writes, ownership, profile and uncertain Anki responses.
export const issueKinds = {
    ankiOnly: ['Note exists only in Anki', 'Запись существует только в Anki'],
    obsidianOnly: ['Note exists only in Obsidian', 'Запись существует только в Obsidian'],
    duplicate: ['Duplicate ID or first field', 'Дубликат ID или первого поля'],
    format: ['Unrecognised format or note type', 'Нераспознанный формат или тип записи'],
    fieldConflict: ['Differences in linked note fields', 'Различия полей связанных записей'],
    ankiRead: ['Unreadable data in an Anki note', 'Не удалось прочитать данные записи Anki'],
    marker: ['Unmatched or damaged ID marker', 'Непривязанный или повреждённый маркер ID'],
} as const
export type SyncIssueKind = keyof typeof issueKinds
export interface SyncIssuePreferences {
    SKIP_SYNC_ERRORS?: boolean
    SKIP_SYNC_ISSUES?: Partial<Record<SyncIssueKind, boolean>>
}

const previousIssueKinds = ['ankiOnly', 'obsidianOnly', 'duplicate', 'format', 'marker'] as const

export function skipsIssue(settings: SyncIssuePreferences, kind: SyncIssueKind): boolean {
    const selected = settings.SKIP_SYNC_ISSUES?.[kind]
    if (typeof selected === 'boolean') return selected
    if (kind === 'fieldConflict' || kind === 'ankiRead') {
        // 0.14.1 also let users enable all five switches individually.
        const flags = previousIssueKinds.map(key => settings.SKIP_SYNC_ISSUES?.[key] ?? (key === 'ankiOnly' || settings.SKIP_SYNC_ERRORS === true))
        if (flags.every(Boolean)) return true
        if (flags.every(flag => !flag)) return false
    }
    // Full deck inventory was formerly available only in Audit. Preserve that
    // inexpensive default until the owner requests it during normal vault sync.
    return kind === 'ankiOnly' || settings.SKIP_SYNC_ERRORS === true
}

export async function setIssuePreference(settings: SyncIssuePreferences, kind: SyncIssueKind | 'all',
    value: boolean, save: () => Promise<void>): Promise<void> {
    const previous = settings.SKIP_SYNC_ISSUES
    const previousDefault = settings.SKIP_SYNC_ERRORS
    const next = { fieldConflict: skipsIssue(settings, 'fieldConflict'), ankiRead: skipsIssue(settings, 'ankiRead'), ...previous }
    if (kind === 'all') {
        for (const key of Object.keys(issueKinds) as SyncIssueKind[]) next[key] = value
        settings.SKIP_SYNC_ERRORS = value
    } else {
        next[kind] = value
    }
    settings.SKIP_SYNC_ISSUES = next
    try { await save() }
    catch (error) {
        if (settings.SKIP_SYNC_ISSUES === next) {
            if (previous === undefined) delete settings.SKIP_SYNC_ISSUES
            else settings.SKIP_SYNC_ISSUES = previous
            if (kind === 'all') {
                if (previousDefault === undefined) delete settings.SKIP_SYNC_ERRORS
                else settings.SKIP_SYNC_ERRORS = previousDefault
            }
        }
        throw error
    }
}

export function exportIssueKind(issue: ExportCardIssue): SyncIssueKind | undefined {
    switch (issue.code) {
        case 'field-conflict': return 'fieldConflict'
        case 'anki-note-read': return 'ankiRead'
        case 'missing-id': return 'obsidianOnly'
        case 'unmatched-id': return 'marker'
        case 'duplicate-id':
        case 'duplicate-first-field': return 'duplicate'
        case 'mismatched-note-type':
        case 'missing-note-type':
        case 'unknown-note-type':
        case 'unrecognized-block': return 'format'
    }
}

/** Only specifically identified pre-write skips may leave a file pending on a completed run. */
export function onlySkippedExportIssues(settings: SyncIssuePreferences, errors: readonly string[],
    byPath: ReadonlyMap<string, readonly ExportCardIssue[]>, pending: readonly string[], reviewed: ReadonlySet<string>,
    isDuplicateAddRejection?: (message: string) => boolean): boolean {
    const allowed = new Set<string>()
    const skippedPaths = new Set<string>()
    const duplicateAddPaths = new Set<string>()
    for (const [path, issues] of byPath) for (const issue of issues) {
        const kind = exportIssueKind(issue)
        const message = path + ': ' + issue.message
        if (!kind || !(skipsIssue(settings, kind) || reviewed.has(message))) return false
        allowed.add(message)
        if (issue.code === 'duplicate-id') allowed.add(issue.message)
        if (issue.code === 'duplicate-first-field') duplicateAddPaths.add(path)
        skippedPaths.add(path)
    }
    const accountedFor = (message: string) => {
        if (allowed.has(message)) return true
        const boundary = message.indexOf(': Import action ')
        return boundary > 0 && duplicateAddPaths.has(message.slice(0, boundary)) &&
            isDuplicateAddRejection?.(message.slice(boundary + 2))
    }
    return allowed.size > 0 && errors.every(accountedFor) && pending.every(path => skippedPaths.has(path))
}

type CountForms = readonly [string, string, string]
const plural = new Intl.PluralRules('ru')
const note: CountForms = ['запись', 'записи', 'записей']
const file: CountForms = ['файл', 'файла', 'файлов']

function form(count: number, forms: CountForms): string {
    const category = plural.select(count)
    return forms[category === 'one' ? 0 : category === 'few' ? 1 : 2]
}

function counted(count: number, noun: CountForms): string {
    return count + ' ' + form(count, noun)
}

function en(count: number, noun: string): string {
    return count + ' ' + noun + (count === 1 ? '' : 's')
}

const checkedUnits = {
    note: [note, 'Проверена'],
    file: [file, 'Проверен'],
    card: [['карточка', 'карточки', 'карточек'], 'Проверена'],
    image: [['изображение', 'изображения', 'изображений'], 'Проверено'],
    name: [['имя', 'имени', 'имён'], 'Проверено'],
    'note type': [['тип записи', 'типа записей', 'типов записей'], 'Проверен'],
} as const

export function checkedCount(count: number, unit: keyof typeof checkedUnits, t: UiText): string {
    const [noun, singular] = checkedUnits[unit]
    const verb = form(count, [singular, 'Проверены', 'Проверено'])
    return t('Checked ' + en(count, unit) + '.', verb + ' ' + counted(count, noun) + '.')
}

export function deferredNotes(count: number, t: UiText): string {
    return t('Deferred ' + en(count, 'note') + ' for review.',
        form(count, ['Отложена', 'Отложены', 'Отложено']) + ' ' + counted(count, note) + ' для проверки.')
}

export function skippedFields(count: number, t: UiText): string {
    return t('Skipped ' + en(count, 'field') + '.', 'Пропущено ' + counted(count, ['поле', 'поля', 'полей']) + '.')
}

export function skippedNotes(count: number, t: UiText): string {
    return t('Skipped ' + en(count, 'note') + ' because of card errors.',
        form(count, ['Пропущена', 'Пропущены', 'Пропущено']) + ' ' + counted(count, note) + ' из-за ошибок в карточках.')
}

export function unconfirmedNotes(count: number, t: UiText): string {
    return t('Could not confirm changes to ' + en(count, 'note') + '.',
        'Не удалось подтвердить изменения для ' + count + ' ' + form(count, ['записи', 'записей', 'записей']) + '.')
}

export function isSkippedExportIssue(issue: ExportCardIssue): boolean {
    return issue.code !== 'unconfirmed-response' && issue.code !== 'protected-block' && issue.code !== 'conflicting-deck-directive'
}

export function completedSyncSummary(changes: string, t: UiText): string {
    return t('Synchronization completed.', 'Синхронизация завершена.') + '\n' +
        (changes || t('No changes were made.', 'Изменений не внесено.'))
}

const fieldReasons = {
    first: ['Values differ and there is no confirmed shared value', 'Значения различаются, а последнего общего значения для сравнения нет'],
    both: ['The field changed in both Obsidian and Anki', 'Поле изменили и в Obsidian, и в Anki'],
    cards: ['The edit could create or remove study cards', 'При правке могут появиться или исчезнуть карточки для повторения'],
} as const
type FieldReviewReason = keyof typeof fieldReasons

/** Messages emitted by the one-way planner for values that require an explicit choice. */
export function fieldReviewIssue(message: string): { id: string; field: string; reason: FieldReviewReason } | undefined {
    const match = /^Anki note (\d+), field “(.+)” (?:needs review: (no confirmed previous value is available|Obsidian and Anki both changed)\.|(may change its study cards)\.)/u.exec(message)
    if (!match) return
    return { id: match[1], field: match[2], reason: match[4] ? 'cards' : match[3].startsWith('no confirmed') ? 'first' : 'both' }
}

export function skippedExportNotes(duplicates: ReadonlySet<number>,
    byPath: ReadonlyMap<string, readonly ExportCardIssue[]>, files: number, t: UiText, explainFields = false): string {
    const ids = new Set(duplicates)
    const fields = new Map<string, ReturnType<typeof fieldReviewIssue>>()
    let anonymous = 0
    for (const issues of byPath.values()) {
        const positions = new Set<string>()
        for (const issue of issues) {
            if (!isSkippedExportIssue(issue)) continue
            if (issue.code === 'field-conflict') {
                const review = fieldReviewIssue(issue.message)
                fields.set(review ? review.id + ':' + review.field : issue.message, review)
                continue
            }
            if (issue.id !== undefined) ids.add(issue.id)
            else positions.add((issue.source?.line ?? issue.line) + ':' + (issue.source?.startColumn ?? 0))
        }
        anonymous += positions.size
    }
    const count = ids.size + anonymous
    const check = files ? t('Check ' + en(files, 'file') + '.', 'Проверьте ' + counted(files, file) + '.') : ''
    const skipped = count ? t('Skipped ' + en(count, 'note') + '.',
        form(count, ['Пропущена', 'Пропущены', 'Пропущено']) + ' ' + counted(count, note) + '.') : ''
    const summary = [skipped, fields.size ? skippedFields(fields.size, t) : '', check].filter(Boolean).join(' ')
    if (!explainFields || !fields.size) return summary
    const reasons = new Map<FieldReviewReason, { count: number; names: Set<string> }>()
    for (const review of fields.values()) {
        if (!review) continue
        let group = reasons.get(review.reason)
        if (!group) reasons.set(review.reason, group = { count: 0, names: new Set<string>() })
        group.count++
        group.names.add(review.field)
    }
    const lines = [summary]
    for (const [reason, { count, names }] of reasons) {
        const sample = [...names].slice(0, 3).map(name => name.length > 32 ? name.slice(0, 31) + '…' : name)
        if (names.size > sample.length) sample.push('…')
        const [english, russian] = fieldReasons[reason]
        lines.push(t(english, russian) + ' — ' + count + ' (' + sample.join(', ') + ').')
    }
    return lines.join('\n')
}

export type NoteChange = 'add' | 'edit' | 'delete' | 'cleanup' | 'link' | 'tags' | 'move' | 'suspend' | 'resume' | 'status'
type Destination = 'Anki' | 'Obsidian'
const actions: readonly NoteChange[] = ['add', 'edit', 'tags', 'move', 'suspend', 'resume', 'status', 'delete', 'cleanup', 'link']

function describe(kind: NoteChange, count: number, destination: Destination, t: UiText): string {
    const notes = counted(count, note)
    const notesEn = en(count, 'note')
    const genitive = count + ' ' + form(count, ['записи', 'записей', 'записей'])
    const where = ' в ' + destination + '.'
    const whereEn = ' in ' + destination + '.'
    switch (kind) {
        case 'add': return t('Added ' + notesEn + ' to ' + destination + '.', form(count, ['Добавлена', 'Добавлены', 'Добавлено']) + ' ' + notes + where)
        case 'edit': return t('Updated ' + notesEn + whereEn, form(count, ['Изменена', 'Изменены', 'Изменено']) + ' ' + notes + where)
        case 'delete': return t('Deleted ' + notesEn + ' from ' + destination + '.', form(count, ['Удалена', 'Удалены', 'Удалено']) + ' ' + notes + ' из ' + destination + '.')
        case 'tags': return t('Updated tags for ' + notesEn + whereEn, 'Обновлены теги у ' + genitive + where)
        case 'move': return t('Changed the deck for ' + notesEn + whereEn, 'Изменена колода у ' + genitive + where)
        case 'suspend': return t('Paused reviews for ' + notesEn + whereEn, 'Приостановлены повторения для ' + genitive + where)
        case 'resume': return t('Resumed reviews for ' + notesEn + whereEn, 'Возобновлены повторения для ' + genitive + where)
        case 'status': return t('Updated review status for ' + notesEn + whereEn, 'Обновлён статус повторений для ' + genitive + where)
        case 'cleanup': return t('Updated Obsidian after deletion of ' + notesEn + ' from Anki.',
            'В Obsidian учтено удаление ' + genitive + ' из Anki.')
        case 'link': return t('Restored Anki links for ' + notesEn + ' in Obsidian.', 'В Obsidian восстановлена связь с Anki для ' + genitive + '.')
    }
}

export class SyncOutcome {
    private readonly counts = { Anki: new Map<NoteChange, Set<number>>(), Obsidian: new Map<NoteChange, Set<number>>() }

    record(kind: NoteChange, id: number, destination: Destination): void {
        const notes = this.counts[destination]
        let ids = notes.get(kind)
        if (!ids) notes.set(kind, ids = new Set<number>())
        ids.add(id)
    }

    message(t: UiText): string {
        const lines: string[] = []
        for (const kind of actions) for (const destination of ['Anki', 'Obsidian'] as const) {
            const count = this.counts[destination].get(kind)?.size
            if (count) lines.push(describe(kind, count, destination, t))
        }
        return lines.join('\n')
    }
}
