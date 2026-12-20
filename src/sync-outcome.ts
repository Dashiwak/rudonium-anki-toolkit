/*! SPDX-License-Identifier: GPL-3.0-only */
/**
 * Считает подтверждённые, пропущенные и ожидающие проверки изменения для итогового сообщения. У
 * одной записи может быть несколько изменённых или пропущенных полей.
 */
import type { ExportCardIssue } from './card-export-diagnostics'
import type { UiText } from './interface-language'

// Recoverability controls whether the rest of the run may continue. The sync
// engine still guards writes, ownership, profile and uncertain Anki responses.
// A persisted key identifies the cause independently of the visible number and language.
const issueCatalog = {
    collision: [undefined, 'Conflicting edits', 'Конфликт правок'],
    ankiOnly: [1, 'Note only in Anki', 'Запись только в Anki'],
    obsidianOnly: [2, 'Note only in Obsidian', 'Запись только в Obsidian'],
    duplicateFirstField: [3, 'Duplicate first field', 'Дубликат первого поля'],
    duplicateId: [4, 'Duplicate ID', 'Дубликат ID'],
    format: [5, 'Unrecognised format or note type', 'Нераспознанный формат или тип записи'],
    ankiRead: [6, 'Unreadable data in an Anki note', 'Не удалось прочитать данные записи Anki'],
    marker: [7, 'Unmatched or damaged ID marker', 'Непривязанный или повреждённый маркер ID'],
} as const
export type SyncIssueKind = keyof typeof issueCatalog
export const issueKinds = Object.fromEntries<readonly [string, string]>(Object.entries(issueCatalog).map(([key, [code, en, ru]]) =>
    [key, code === undefined ? [en, ru] : [code + '. ' + en, code + '. ' + ru]] as const)) as Record<SyncIssueKind, readonly [string, string]>

const reviewActions = {
    collision: ['Compare edits…', 'Сравнить правки…'],
    ankiOnly: ['Review Anki note…', 'Просмотреть запись Anki…'],
    obsidianOnly: ['Review card link…', 'Проверить связь карточки…'],
    duplicateFirstField: ['Compare first fields…', 'Сравнить первые поля…'],
    duplicateId: ['Compare ID links…', 'Сравнить связи ID…'],
    format: ['Review card format…', 'Проверить формат карточки…'],
    ankiRead: ['Check Anki note…', 'Проверить запись в Anki…'],
    marker: ['Review ID marker…', 'Проверить маркер ID…'],
} as const

const primaryActions = {
    collision: ['Choose field value…', 'Выбрать значение поля…'],
    ankiOnly: ['Restore in Obsidian…', 'Восстановить в Obsidian…'],
    obsidianOnly: ['Unlink missing note', 'Убрать связь с отсутствующей записью'],
    duplicateFirstField: ['Edit first field…', 'Изменить первое поле…'],
    duplicateId: ['Choose ID owner…', 'Выбрать владельца ID…'],
    format: ['Fix format', 'Исправить формат'],
    ankiRead: ['Read note again', 'Прочитать запись снова'],
    marker: ['Remove ID marker', 'Убрать маркер ID'],
} as const

export function issuePrimaryLabel(kind: SyncIssueKind, t: UiText): string {
    const [en, ru] = primaryActions[kind]
    return t(en, ru)
}

export function issueReviewLabel(kind: SyncIssueKind, t: UiText): string {
    const [en, ru] = reviewActions[kind]
    return t(en, ru)
}

export function issueCode(kind: SyncIssueKind): number | undefined {
    return issueCatalog[kind][0]
}

const explanations: Record<SyncIssueKind, readonly [string, string]> = {
    collision: ['The same field was edited in both Obsidian and Anki since the last sync.',
        'После последней синхронизации одно поле изменили и в Obsidian, и в Anki.'],
    ankiOnly: ['Anki has this note, but the checked Markdown files contain no block with its ID.',
        'Запись есть в Anki. В проверенных файлах Obsidian не найден блок с её ID.'],
    obsidianOnly: ['The Markdown block has an ID, but Anki could not find a note with that ID in the selected profile.',
        'У блока в Obsidian есть ID. В выбранном профиле Anki запись с этим ID не найдена.'],
    duplicateFirstField: ['Several notes have the same first field. Compare them before choosing which one to keep.',
        'У нескольких записей совпало первое поле. Сравните их и проверьте, какую запись нужно сохранить.'],
    duplicateId: ['Two or more Markdown blocks point to the same Anki note. Each separate note needs its own ID.',
        'Несколько блоков Obsidian ссылаются на одну запись Anki. Для разных записей нужны разные ID.'],
    format: ['Rudonium could not read the card. Check its delimiters, note type and field names.',
        'Rudonium не смог прочитать карточку. Проверьте её границы, тип записи и названия полей.'],
    ankiRead: ['Anki returned incomplete or unreadable data for this note. Open it in Anki and try again.',
        'Anki вернула неполные данные об этой записи. Откройте запись в Anki и повторите проверку.'],
    marker: ['The ID in the Markdown file is damaged or outside its card. Check its digits and position.',
        'В файле Obsidian маркер ID повреждён или стоит вне своей карточки. Проверьте цифры и место маркера.'],
}

export function issueTitle(kind: SyncIssueKind, t: UiText): string {
    const [, en, ru] = issueCatalog[kind]
    return t(en, ru)
}

export function issueExplanation(kind: SyncIssueKind, t: UiText): string {
    return t(...explanations[kind])
}

export function issueCodeLabel(kind: SyncIssueKind, t: UiText): string {
    const code = issueCode(kind)
    return code === undefined ? '' : t('Error code: ', 'Код ошибки: ') + code
}

export function issueSettingLabel(kind: SyncIssueKind, t: UiText): string {
    const label = issueTitle(kind, t)
    return kind === 'collision' ? label : label + ' (' + issueCodeLabel(kind, t) + ')'
}

export function conflictSettingLabel(t: UiText): string {
    return issueSettingLabel('collision', t)
}

export function bulkSkipLabel(t: UiText): string {
    return t('Skip sync errors', 'Пропускать ошибки синхронизации')
}

export interface SyncIssuePreferences {
    SKIP_SYNC_ERRORS?: boolean
    SKIP_SYNC_ISSUES?: Partial<Record<SyncIssueKind | 'duplicate' | 'fieldConflict', boolean>>
}

export function skipsIssue(settings: SyncIssuePreferences, kind: SyncIssueKind): boolean {
    const saved = settings.SKIP_SYNC_ISSUES
    const selected = saved?.[kind]
    if (typeof selected === 'boolean') return selected
    // A previous choice about one-way differences says nothing about a new two-way collision.
    if (kind === 'collision') return false
    if ((kind === 'duplicateFirstField' || kind === 'duplicateId') && typeof saved?.duplicate === 'boolean') return saved.duplicate
    if (kind === 'ankiRead' && saved) {
        const previous = [saved.ankiOnly, saved.obsidianOnly, saved.duplicate, saved.format, saved.marker]
        if (previous.every(value => value === true)) return true
        if (previous.every(value => value === false)) return false
    }
    return settings.SKIP_SYNC_ERRORS === true
}

export const recordIssueKinds = (Object.keys(issueCatalog) as SyncIssueKind[])
    .filter((kind): kind is Exclude<SyncIssueKind, 'collision'> => kind !== 'collision')

export function enabledSkipTypesLabel(settings: SyncIssuePreferences, t: UiText): string {
    const total = recordIssueKinds.length
    const selected = recordIssueKinds.filter(kind => skipsIssue(settings, kind)).length
    return t(`${selected} of ${total} types enabled`,
        form(selected, ['Включён', 'Включены', 'Включено']) + ` ${selected} из ${total} типов`)
}

const preferenceListeners = new WeakMap<SyncIssuePreferences, Set<() => void>>()

export function onIssuePreferencesChange(settings: SyncIssuePreferences, listener: () => void): () => void {
    const listeners = preferenceListeners.get(settings) ?? new Set<() => void>()
    preferenceListeners.set(settings, listeners)
    listeners.add(listener)
    return () => { listeners.delete(listener) }
}

export async function setIssuePreference(settings: SyncIssuePreferences, kind: SyncIssueKind | 'all' | 'recordErrors',
    value: boolean, save: () => Promise<void>): Promise<void> {
    const previous = settings.SKIP_SYNC_ISSUES
    const previousDefault = settings.SKIP_SYNC_ERRORS
    const next: Partial<Record<SyncIssueKind, boolean>> = {}
    for (const key of Object.keys(issueKinds) as SyncIssueKind[]) next[key] = skipsIssue(settings, key)
    const bulk = kind === 'all' || kind === 'recordErrors'
    if (bulk) {
        for (const key of Object.keys(issueKinds) as SyncIssueKind[]) {
            if (kind === 'all' || key !== 'collision') next[key] = value
        }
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
            if (bulk) {
                if (previousDefault === undefined) delete settings.SKIP_SYNC_ERRORS
                else settings.SKIP_SYNC_ERRORS = previousDefault
            }
        }
        throw error
    }
    preferenceListeners.get(settings)?.forEach(listener => listener())
}

export function exportRecordKey({ path, issue }: { path: string; issue: ExportCardIssue }): string {
    if (issue.id !== undefined) return JSON.stringify(['id', issue.id])
    return JSON.stringify(['source', path, issue.source?.line ?? issue.line, issue.source?.startColumn ?? 0])
}

export function exportIssueKind(issue: ExportCardIssue): SyncIssueKind | undefined {
    switch (issue.code) {
        case 'anki-only': return 'ankiOnly'
        case 'bidi-collision': return 'collision'
        case 'anki-note-read': return 'ankiRead'
        case 'missing-id': return 'obsidianOnly'
        case 'unmatched-id': return 'marker'
        case 'duplicate-id': return 'duplicateId'
        case 'duplicate-first-field': return 'duplicateFirstField'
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

export function notesToReview(count: number, t: UiText): string {
    return t('Review ' + en(count, 'note'), 'Нужно проверить ' + counted(count, note))
}

export function notesToSync(count: number, t: UiText): string {
    return t('To sync: ' + en(count, 'note'), 'К синхронизации: ' + counted(count, note))
}

export function deferredNotes(count: number, t: UiText): string {
    return t('Deferred ' + en(count, 'note') + ' for review.',
        form(count, ['Отложена', 'Отложены', 'Отложено']) + ' ' + counted(count, note) + ' для проверки.')
}

export function skippedFields(count: number, t: UiText): string {
    return t('Skipped ' + en(count, 'field') + '.', 'Пропущено ' + counted(count, ['поле', 'поля', 'полей']) + '.')
}

export function skippedNotes(count: number, t: UiText, dueToErrors = false): string {
    const reason = dueToErrors ? t(' due to errors.', ' из-за ошибок.') : '.'
    return t('Skipped ' + en(count, 'note') + reason,
        form(count, ['Пропущена', 'Пропущены', 'Пропущено']) + ' ' + counted(count, note) + reason)
}

export function unconfirmedNotes(count: number, t: UiText): string {
    return t('Could not confirm changes to ' + en(count, 'note') + '.',
        'Не удалось подтвердить изменения для ' + count + ' ' + form(count, ['записи', 'записей', 'записей']) + '.')
}

export function isSkippedExportIssue(issue: ExportCardIssue): boolean {
    return issue.code !== 'unconfirmed-response' && issue.code !== 'protected-block' && issue.code !== 'conflicting-deck-directive'
}

export function completedSyncSummary(changes: string, t: UiText): string {
    return changes || t('No changes.', 'Изменений нет.')
}

type FieldReviewReason = 'first' | 'both' | 'cards'

/** Understand field reviews saved by releases before 0.16. */
export function fieldReviewIssue(message: string): { id: string; field: string; reason: FieldReviewReason } | undefined {
    const match = /^Anki note (\d+), field “(.+)” (?:needs review: (no confirmed previous value is available|Obsidian and Anki both changed)\.|(may change its study cards)\.)/u.exec(message)
    if (!match) return
    return { id: match[1], field: match[2], reason: match[4] ? 'cards' : match[3].startsWith('no confirmed') ? 'first' : 'both' }
}

export function skippedExportNotes(duplicates: ReadonlySet<number>,
    byPath: ReadonlyMap<string, readonly ExportCardIssue[]>, files: number, t: UiText, dueToErrors = false): string {
    const ids = new Set(duplicates)
    const fields = new Set<string>()
    let anonymous = 0
    for (const issues of byPath.values()) {
        const positions = new Set<string>()
        for (const issue of issues) {
            if (!isSkippedExportIssue(issue)) continue
            if (issue.code === 'field-conflict') {
                const review = fieldReviewIssue(issue.message)
                fields.add(review ? review.id + ':' + review.field : issue.message)
                continue
            }
            if (issue.id !== undefined) ids.add(issue.id)
            else positions.add((issue.source?.line ?? issue.line) + ':' + (issue.source?.startColumn ?? 0))
        }
        anonymous += positions.size
    }
    const count = ids.size + anonymous
    const check = files ? t('Check ' + en(files, 'file') + '.', 'Проверьте ' + counted(files, file) + '.') : ''
    const skipped = count ? skippedNotes(count, t, dueToErrors) : ''
    return [skipped, fields.size ? skippedFields(fields.size, t) : '', check].filter(Boolean).join('\n')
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
