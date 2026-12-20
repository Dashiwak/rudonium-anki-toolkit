/*!
 * SPDX-License-Identifier: GPL-3.0-only
 * Rudonium Anki Toolkit, modified 2026-11-19. See NOTICE.md for component attribution and licenses.
 */
/**
 * Перечитывает список моделей и полей из Anki. Сохранённый выбор следует сверять с актуальной
 * схемой именно активного профиля.
 */
import { checkedCount } from './sync-outcome'
import { Notice, Setting } from 'obsidian'
import type MyPlugin from '../main'
import { russianUi, uiDiagnostic, uiFor } from './interface-language'
import { AnkiProfileError, checkPinnedAnkiProfile, expectedAnkiProfile, readActiveAnkiProfile } from './anki-profile'
import { savePluginDataInOrder, withFastScanReadLock } from './fast-scan'
import { auditRead } from './sync-audit'
import { duplicateRuleProblem, ruleSetProblem } from './note-type-rules'
import type { TransferredRule, RuleSettings, RuleTransfer } from './note-type-rules'
import { readStudyEvidence, sameStudyModel } from './study-detection'

interface RefreshResult {
    changed: boolean
    noteTypeCount: number
    conflicts: string[]
    missingStudy?: string[]
    disabled: { model: string; use: 'file' | 'context'; field: string }[]
}

type FieldMap = Record<string, string[]>
type Choices = Record<string, string>
const refreshes = new WeakMap<MyPlugin, Promise<RefreshResult>>()
const lastStatus = new WeakMap<MyPlugin, readonly [english: string, russian: string]>()
const requestWindowMs = 20_000
const timeoutMessage = 'AnkiConnect did not finish reading the note types within 20 seconds.'
const modelsPerBatch = 50

function validatedNames(value: unknown, description: string): string[] {
    if (!Array.isArray(value) || value.length === 0 ||
        !value.every((name: unknown): name is string => typeof name === 'string' && name.trim().length > 0) || new Set(value).size !== value.length) {
        throw new Error(`Anki returned an invalid or empty list of ${description}.`)
    }
    return value
}

function requestTimeLeft(deadline: number): number {
    const remaining = Math.ceil(deadline - performance.now())
    if (remaining <= 0) throw new Error(timeoutMessage)
    return remaining
}

async function readRefreshProfile(deadline: number, pinned?: string): Promise<string | undefined> {
    const remaining = requestTimeLeft(deadline)
    const controller = new AbortController()
    const timer = window.setTimeout(() => controller.abort(), remaining)
    try {
        return pinned === undefined ? await readActiveAnkiProfile(controller.signal) :
            await checkPinnedAnkiProfile(pinned, controller.signal)
    } catch (error) {
        if (controller.signal.aborted) throw new Error(timeoutMessage)
        if (pinned === undefined && error instanceof AnkiProfileError && error.reason === 'unsupported') return undefined
        throw error
    } finally {
        window.clearTimeout(timer)
    }
}

export async function readNoteTypeSchema(deadline: number, signal?: AbortSignal): Promise<{ names: string[]; fields: FieldMap }> {
    const read = async (action: 'modelNames' | 'modelFieldNames' | 'multi', params: Record<string, unknown>) => {
        try {
            return await auditRead(action, params, signal, requestTimeLeft(deadline))
        } catch (error) {
            if (error instanceof DOMException && error.name === 'TimeoutError') throw new Error(timeoutMessage)
            throw error
        }
    }
    const names = validatedNames(await read('modelNames', {}), 'note types')
    const fields: [string, string[]][] = []
    let useMulti = true
    for (let offset = 0; offset < names.length; offset += modelsPerBatch) {
        const batch = names.slice(offset, offset + modelsPerBatch)
        if (useMulti) {
            let response: unknown
            try {
                response = await read('multi', {
                    actions: batch.map(modelName => ({ action: 'modelFieldNames', version: 6, params: { modelName } })),
                })
            } catch (error) {
                if (!/(unsupported|unexpected|invalid|unknown) action|(?:multi|action).*(not supported|not implemented)/i.test(String(error))) {
                    throw error
                }
                useMulti = false
            }
            if (useMulti) {
                if (!Array.isArray(response) || response.length !== batch.length) {
                    throw new Error('Anki returned an incomplete batch of note-type fields.')
                }
                batch.forEach((name, index) => {
                    const row: unknown = response[index]
                    if (typeof row !== 'object' || !row || !('error' in row) || !('result' in row)) {
                        throw new Error(`Anki returned an invalid response for note type “${name}”.`)
                    }
                    const { error, result } = row
                    if (error !== null) throw new Error(`Could not read note type “${name}”. ${String(error)}`)
                    fields.push([name, validatedNames(result, `fields for “${name}”`)])
                })
                continue
            }
        }
        for (const name of batch) {
            fields.push([name, validatedNames(await read('modelFieldNames', { modelName: name }), `fields for “${name}”`)])
        }
    }
    return { names, fields: Object.fromEntries(fields) }
}

function sameNames(previous: readonly string[] | undefined, expected: readonly string[]): boolean {
    return Array.isArray(previous) && previous.length === expected.length &&
        expected.every((name, index) => previous[index] === name)
}

function correctedChoices(choices: Choices | undefined | null, fields: FieldMap,
    use: 'file' | 'context', disabled?: RefreshResult['disabled']): Choices {
    return Object.fromEntries(Object.entries(choices ?? {}).map(([model, value]) => {
        const names = Object.prototype.hasOwnProperty.call(fields, model) ? fields[model] : undefined
        if (value && names && !names.includes(value)) {
            disabled?.push({ model, use, field: value })
            return [model, '']
        }
        return [model, value]
    }))
}

function sameChoices(left: Choices | undefined | null, right: Choices): boolean {
    return !!left && Object.keys(left).length === Object.keys(right).length &&
        Object.entries(right).every(([name, value]) =>
            Object.prototype.hasOwnProperty.call(left, name) && left[name] === value)
}

/** A name alone is not a stable model identity. Only confirmed types are pinned.
 * Legacy bridges may lack modelNamesAndIds. In that case the saved field order
 * is still checked, and a missing model is never restored automatically. */
export async function transferModelIds(signal?: AbortSignal, deadline = performance.now() + 20000): Promise<Record<string, number>> {
    let source: unknown
    try { source = await auditRead('modelNamesAndIds', {}, signal, requestTimeLeft(deadline)) }
    catch (error) {
        if (signal?.aborted || !/(unsupported|unexpected|invalid|unknown) (anki )?action|not supported|not implemented|unknown (api )?method/iu.test(String(error))) throw error
        return {}
    }
    const ids = new Set<number>()
    if (!source || typeof source !== 'object' || Array.isArray(source)) return {}
    const pairs = Object.entries(source)
    for (const [,id] of pairs) {
        if (!Number.isSafeInteger(id) || id <= 0 || ids.has(id)) return {}
        ids.add(id)
    }
    return Object.fromEntries(pairs)
}

function remembered<T>(map: Record<string, T> | undefined, name: string): T | undefined {
    return map && Object.hasOwn(map, name) ? map[name] : undefined
}

/** Clone all historical values before any normalization. This function works on a
 * modal draft or a pending write. It never mutates the active profile. */
export function transferDraft(rules: RuleSettings, previous: FieldMap, current: FieldMap,
    ids: Record<string, number>, imported: boolean): RuleSettings {
    const next = structuredClone(rules)
    const transfer: RuleTransfer = next.RULE_TRANSFER ?? { original: [], held: [], bound: {} }
    const pinned = new Set(next.NOTE_TYPE_RULE_MODELS ?? [])
    const active: Record<string, string> = next.CUSTOM_REGEXPS ??= {}
    const inactive: Record<string, string> = next.INACTIVE_CUSTOM_REGEXPS ??= {}
    const file: Record<string, string> = next.FILE_LINK_FIELDS ??= {}
    const context: Record<string, string> = next.CONTEXT_FIELDS ??= {}
    const include = (rows: TransferredRule[], value: TransferredRule) => {
        if (!rows.some(row => JSON.stringify(row) === JSON.stringify(value))) rows.push(value)
    }
    for (const model of new Set([...Object.keys(active), ...Object.keys(inactive), ...Object.keys(transfer.bound),
        ...Object.keys(file), ...Object.keys(context), ...pinned])) {
        if (Object.hasOwn(rules.STUDY_BINDINGS ?? {}, model)) continue
        const binding = remembered(transfer.bound, model)
        const was = binding?.fields ?? remembered(previous, model) ?? []
        const now = remembered(current, model)
        const id = remembered(ids, model)
        const raw = remembered(active, model)
        const legacy: TransferredRule = {
            model, expression: raw ?? '', file: remembered(file,model) ?? '', context: remembered(context,model) ?? '',
            name: remembered(next.NOTE_TYPE_RULE_NAMES,model), fields: [...was], id: binding?.id,
        }
        const backup = remembered(inactive,model)
        // Keep a saved alternate even when an unrelated rule currently uses this name.
        if (backup !== undefined && !transfer.held.some(row => row.model === model && row.expression === backup)) {
            const item = { ...legacy, expression: backup, inactive: true }
            include(transfer.original, item)
            include(transfer.held, item)
        }
        const held = transfer.held.some(item => item.model === model)
        const assigned = imported && raw !== undefined || pinned.has(model) || raw || binding ||
            (!held && [legacy.file, legacy.context].some(v => v && was.indexOf(v) !== 0))
        if (!assigned) continue
        if (imported) include(transfer.original, legacy)
        // Unknown layouts need an explicit destination. Do not select by name alone.
        const mismatch = !now || (imported && !was.length) || (was.length > 0 && !sameNames(was, now)) ||
            [legacy.file, legacy.context].some(v => v && !now.includes(v)) ||
            (binding?.id !== undefined && binding.id !== id)
        if (mismatch) {
            include(transfer.original, legacy)
            include(transfer.held, legacy)
            if (raw && !backup) next.INACTIVE_CUSTOM_REGEXPS = { ...next.INACTIVE_CUSTOM_REGEXPS, [model]: raw }
            if (raw !== undefined) active[model] = ''
            if (Object.hasOwn(file,model)) file[model] = ''
            if (Object.hasOwn(context,model)) context[model] = ''
            pinned.delete(model)
            delete transfer.bound[model]
        } else if (imported || binding) {
            // An empty expression can be a START/END rule, not an available slot.
            pinned.add(model)
            transfer.bound = { ...transfer.bound, [model]: {fields:[...now], ...(id !== undefined ? {id} : {})} }
        }
    }
    if (!imported && !rules.RULE_TRANSFER && !transfer.held.length) return rules
    next.NOTE_TYPE_RULE_MODELS = [...pinned]
    next.RULE_TRANSFER = transfer
    return next
}

export function updatedChoices(settings: MyPlugin['settings'], names: readonly string[], fields: FieldMap,
    disabled?: RefreshResult['disabled'], conflicts?: string[]) {
    const active = new Map(Object.entries(settings.CUSTOM_REGEXPS ?? {}))
    const inactive = new Map(Object.entries(settings.INACTIVE_CUSTOM_REGEXPS ?? {}).filter(([, value]) => typeof value === 'string' && value.trim()))
    const present = new Set(names)
    for (const [model, value] of active) {
        if (!present.has(model) && typeof value === 'string' && value.trim()) inactive.set(model, value)
    }
    // A user can reuse a format while a model is absent. Leave ambiguous restorations disabled.
    // Compare the entire set before changing it, so list ordering cannot pick a winner.
    const all = { CUSTOM_REGEXPS: Object.fromEntries(names.map(name => [name, active.get(name) || inactive.get(name) || ''])) }
    const selected = names.map((name): [string, string] => {
        const current = active.get(name) || ''
        const saved = inactive.get(name)
        if (!current && saved && duplicateRuleProblem(all, name, saved, uiFor(settings))) {
            conflicts?.push(name)
            return [name, '']
        }
        if (settings.RULE_TRANSFER?.held.some(item => item.model === name)) return [name, current]
        inactive.delete(name)
        return [name, current || saved || '']
    })
    return {
        CUSTOM_REGEXPS: Object.fromEntries(selected),
        INACTIVE_CUSTOM_REGEXPS: Object.fromEntries(inactive),
        FILE_LINK_FIELDS: correctedChoices(settings.FILE_LINK_FIELDS, fields, 'file', disabled),
        CONTEXT_FIELDS: correctedChoices(settings.CONTEXT_FIELDS, fields, 'context', disabled),
    }
}

export function refreshNoteTypes(plugin: MyPlugin): Promise<RefreshResult> {
    const active = refreshes.get(plugin)
    if (active) return active

    const update = withFastScanReadLock(plugin, async () => {
        const deadline = performance.now() + requestWindowMs
        const expected = expectedAnkiProfile(plugin)
        const profile = await readRefreshProfile(deadline)
        if (expected && profile && expected !== profile) throw new AnkiProfileError('mismatch', expected, profile)
        if (profile) plugin.checkSetupProfile?.(profile)
        const { names, fields } = await readNoteTypeSchema(deadline)
        const bindings = structuredClone(plugin.settings.STUDY_BINDINGS ?? {})
        const beforeTransfer = JSON.stringify(plugin.settings.RULE_TRANSFER)
        const ids = Object.values(plugin.settings.RULE_TRANSFER?.bound ?? {}).some(item => item.id !== undefined)
            ? await transferModelIds(undefined, deadline) : {}
        const verified = Object.keys(bindings).filter(name => Object.hasOwn(fields, name))
        const missingStudy = Object.keys(bindings).filter(name => !Object.hasOwn(fields, name))
        if (verified.length) {
            // Fields alone cannot distinguish Basic, Basic reverse and a reused model name.
            const evidence = await readStudyEvidence(Object.fromEntries(verified.map(name => [name, fields[name]])),
                undefined, deadline)
            const unsafe = verified.filter(name => !Object.hasOwn(evidence, name) || !sameStudyModel(bindings[name], evidence[name]))
            if (unsafe.length) throw new Error(uiFor(plugin.settings)(
                'Review the model ID, template and fields in Quick Start. ', 'Проверьте ID типа, шаблон и поля в быстром старте. ') +
                unsafe.join(', '))
        }
        let changed = false
        const disabled: RefreshResult['disabled'] = []
        const conflicts: string[] = []
        await savePluginDataInOrder(plugin, async () => {
            if (profile !== undefined) await readRefreshProfile(deadline, profile)
            if (expected !== expectedAnkiProfile(plugin)) throw new AnkiProfileError('changed', expected)
            const { settings, fields_dict: previousFields } = plugin
            if (beforeTransfer !== JSON.stringify(settings.RULE_TRANSFER) || JSON.stringify(bindings) !== JSON.stringify(settings.STUDY_BINDINGS ?? {})) {
                throw new Error(uiFor(settings)('The rule changed. Refresh again.', 'Правило изменилось. Обновите список ещё раз.'))
            }
            const checked = settings.RULE_TRANSFER || settings.ACTIVE_SETUP_PROFILE
                ? transferDraft(settings, previousFields, fields, ids, false) : settings
            const choices = { ...updatedChoices({ ...settings, ...checked }, names, fields, undefined, conflicts),
                ...(checked !== settings ? { RULE_TRANSFER: checked.RULE_TRANSFER,
                    NOTE_TYPE_RULE_MODELS: checked.NOTE_TYPE_RULE_MODELS } : {}) }
            correctedChoices(settings.FILE_LINK_FIELDS, fields, 'file', disabled)
            correctedChoices(settings.CONTEXT_FIELDS, fields, 'context', disabled)
            const conflict = ruleSetProblem({ ...settings, ...choices }, uiFor(settings))
            if (conflict) throw new Error(conflict)
            changed = beforeTransfer !== JSON.stringify(checked.RULE_TRANSFER) || !sameNames(plugin.note_types, names) || Object.keys(previousFields ?? {}).length !== names.length ||
                names.some(name => !sameNames(previousFields?.[name], fields[name])) ||
                !sameChoices(settings.CUSTOM_REGEXPS, choices.CUSTOM_REGEXPS) ||
                !sameChoices(settings.INACTIVE_CUSTOM_REGEXPS ?? {}, choices.INACTIVE_CUSTOM_REGEXPS) ||
                !sameChoices(settings.FILE_LINK_FIELDS, choices.FILE_LINK_FIELDS) ||
                !sameChoices(settings.CONTEXT_FIELDS, choices.CONTEXT_FIELDS)
            if (!changed) return

            try {
                await plugin.saveData({
                    settings: { ...settings, ...choices },
                    'Added Media': plugin.added_media,
                    'File Hashes': plugin.file_hashes,
                    fields_dict: fields,
                })
            } catch (error) {
                throw new Error(`Could not save note-type settings. ${error instanceof Error ? error.message : String(error)}`)
            }
            plugin.note_types = names
            plugin.fields_dict = fields
            Object.assign(plugin.settings, choices)
        })
        return { changed, noteTypeCount: names.length, disabled, conflicts, ...(missingStudy.length ? { missingStudy } : {}) }
    }).finally(() => refreshes.delete(plugin))
    refreshes.set(plugin, update)
    return update
}

export function installNoteTypeRefresh(container: HTMLElement, fallback: HTMLElement, plugin: MyPlugin, redraw: () => void): void {
    const t = uiFor(plugin.settings)
    const target = container.querySelector<HTMLElement>('[data-anki-note-type-refresh]') ?? fallback
    const setting = new Setting(target).setName(t('Note types and fields from Anki', 'Типы записей и поля из Anki'))
        .setDesc(t('Refresh this list after adding, removing, renaming or changing note types or fields in Anki.',
            'Обновите список после добавления, удаления, переименования или изменения типов записей и полей в Anki.'))
    const status = target.createEl('small', { attr: { role: 'status', 'aria-live': 'polite' } })
    const recent = lastStatus.get(plugin)
    status.setText(recent ? t(recent[0], recent[1]) : '')
    setting.addButton(button => {
        const label = t('Refresh note types', 'Обновить типы записей')
        button.setButtonText(label)
        const observe = async (work: Promise<RefreshResult>) => {
            button.setDisabled(true).setButtonText(t('Refreshing…', 'Обновляем…'))
            status.setText(t('Reading note types from Anki…', 'Читаем типы записей из Anki…'))
            let result: RefreshResult
            try {
                result = await work
                const count = `${result.noteTypeCount} ${result.noteTypeCount === 1 ? 'note type' : 'note types'}`
                const base = result.changed
                    ? [`Updated ${count}.`, `Обновлено типов записей: ${result.noteTypeCount}.`] as const
                    : [`Checked ${count}. No changes.`, checkedCount(result.noteTypeCount, 'note type', russianUi) + ' Изменений нет.'] as const
                const message = result.disabled.length ? [
                    base[0] + ' Missing fields were disabled. Choose replacements in the note type settings. ' +
                        result.disabled.map(({ model, use, field }) => `${model} · ${use === 'file' ? 'file link' : 'context'} · ${field}`).join(', '),
                    base[1] + ' Привязки к отсутствующим полям отключены. Новые поля можно выбрать в настройках типов записей. ' +
                        result.disabled.map(({ model, use, field }) => `${model} · ${use === 'file' ? 'ссылка на файл' : 'контекст'} · ${field}`).join(', '),
                ] as const : base
                const checkedMessage = result.conflicts.length ? [
                    message[0] + ' Another model uses the saved format. Review the rule for: ' + result.conflicts.join(', '),
                    message[1] + ' Сохранённый формат используется другим типом. Проверьте правило для: ' + result.conflicts.join(', '),
                ] as const : message
                const finalMessage = result.missingStudy?.length ? [
                    checkedMessage[0] + ' Review missing or renamed models in Quick Start. ' + result.missingStudy.join(', '),
                    checkedMessage[1] + ' Проверьте удалённые или переименованные типы в быстром старте. ' + result.missingStudy.join(', '),
                ] as const : checkedMessage
                lastStatus.set(plugin, finalMessage)
                status.setText(t(finalMessage[0], finalMessage[1]))
            } catch (error) {
                const message = error instanceof Error ? error.message : String(error)
                const failure = [message, `Не удалось обновить типы записей. ${uiDiagnostic(error, russianUi)}`] as const
                status.setText(t(failure[0], failure[1]))
                lastStatus.set(plugin, failure)
                new Notice(t(`Could not refresh note types. ${message}`, failure[1]))
                return
            } finally {
                button.setButtonText(label).setDisabled(false)
            }
            if (result.changed && container.contains(status)) {
                try {
                    redraw()
                } catch (error) {
                    new Notice(t(`Note types were saved. Reopen the settings to see the updated list. ${String(error)}`,
                        `Типы записей сохранены. Откройте настройки заново, чтобы увидеть обновлённый список. ${uiDiagnostic(error, t)}`))
                }
            }
        }
        button.onClick(() => observe(refreshNoteTypes(plugin)))
        const active = refreshes.get(plugin)
        if (active) void observe(active)
    })
}
