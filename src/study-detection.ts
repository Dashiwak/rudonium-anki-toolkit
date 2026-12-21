// SPDX-License-Identifier: GPL-3.0-only
/** Match Anki models by the fields actually shown on each side, never by list position. */
import { auditRead } from './sync-audit'
import type { StudyKind } from './study-rules'
import type { RuleSettings } from './note-type-rules'

export interface StudyModel {
    kind: StudyKind
    fields: string[]
    id?: number
}
export type StudyEvidence = Record<string, StudyModel>
type Template = { Front: string; Back: string }
type BoundModel = NonNullable<RuleSettings['STUDY_BINDINGS']>[string]

function template(row: unknown): row is Template {
    return !!row && typeof row === 'object' && 'Front' in row && 'Back' in row &&
        typeof row.Front === 'string' && typeof row.Back === 'string' &&
        row.Front.length <= 131072 && row.Back.length <= 131072
}

function references(side: string): string[] {
    return Array.from(side.replace(/<!--[\s\S]*?-->/gu, '').matchAll(/\{\{([^{}]*)\}\}/gu), token => token[1].trim())
}

/** AnkiConnect payloads are untrusted, even for a request with a known action. */
export function validStudyFields(value: unknown): value is string[] {
    if (!Array.isArray(value) || !value.length) return false
    const fields: readonly unknown[] = value
    for (const name of fields) if (typeof name !== 'string' || !name.trim()) return false
    return new Set(fields).size === fields.length
}

export function isStudyReply(value: unknown): value is { error: null; result: unknown } {
    return !!value && typeof value === 'object' && !Array.isArray(value) &&
        'error' in value && value.error === null && 'result' in value
}

/** Non-English names work because the template and model use the same local field names. */
export function detectStudyKind(fields: readonly string[], templates: unknown): StudyKind | undefined {
    if (!validStudyFields(fields) || fields.length < 2 ||
        fields.some(name => /^(?:constructor|prototype|__proto__)$/iu.test(name)) ||
        !templates || typeof templates !== 'object' || Array.isArray(templates)) return
    const rows: unknown[] = Object.values(templates)
    if (!rows.length || rows.length > 2 || !rows.every(template)) return
    const [first, second] = fields
    const sides = rows.map(row => ({ q: references(row.Front), a: references(row.Back) }))
    const { q, a } = sides[0]
    const displays = (refs: readonly string[], value: string) => refs.includes(value) || refs.includes('text:' + value)
    if (sides.some(({ q, a }) => [...q, ...a].some(ref => /^type:/iu.test(ref)))) return
    const firstCloze = 'cloze:' + first
    if (rows.length === 1 && q.includes(firstCloze)) {
        const image = /(?:image-occlusion-(?:canvas|container)|anki\.(?:imageOcclusion\.setup|setupImageCloze)\s*\()/iu
        if (image.test(rows[0].Front) || image.test(rows[0].Back)) {
            return image.test(rows[0].Front) && displays(q, second) &&
                (a.includes(firstCloze) && displays(a, second) || a.includes('FrontSide')) ? 'image' : undefined
        }
        // A two-field cloze shows the hint on the question and its supplement only on the answer.
        if (fields.length === 2 && a.includes(firstCloze) && displays(a, second) && !displays(q, second)) return 'cloze'
        return
    }
    if (fields.length !== 2 || sides.some(({ q, a }) =>
        [...q, ...a].some(ref => /^(?:[#^/]|cloze:)/iu.test(ref)))) return
    const direct = (side: typeof sides[number], from: string, to: string) =>
        displays(side.q, from) && !displays(side.q, to) && displays(side.a, to) &&
        side.q.every(ref => ref === from || ref === 'text:' + from) &&
        side.a.every(ref => ref === 'FrontSide' || [first, second, 'text:' + first, 'text:' + second].includes(ref))
    if (sides.length === 1) return direct(sides[0], first, second) ? 'basic' : undefined
    if (sides.some(side => direct(side, first, second)) && sides.some(side => direct(side, second, first))) return 'reverse'
}

export function readStudyModelIds(result: unknown): Map<string, number> | undefined {
    if (!result || typeof result !== 'object' || Array.isArray(result)) return
    const ids = new Map<string, number>()
    const seen = new Set<number>()
    const entries: [string, unknown][] = Object.entries(result)
    for (const [model, id] of entries) {
        if (!model.trim() || typeof id !== 'number' || !Number.isSafeInteger(id) || id <= 0 || seen.has(id)) return
        seen.add(id)
        ids.set(model, id)
    }
    return ids
}

/** Caller pins and rechecks the active profile before publishing a result. */
export async function readStudyEvidence(fields: Record<string, string[]>, signal?: AbortSignal,
    deadline = performance.now() + 20000): Promise<StudyEvidence> {
    const models = Object.keys(fields).filter(name => fields[name]?.length >= 2 &&
        !/^(?:constructor|prototype|__proto__)$/iu.test(name))
    if (!models.length) return {}
    const read = (action: 'modelNamesAndIds' | 'modelTemplates' | 'multi', params: Record<string, unknown>) => {
        signal?.throwIfAborted()
        const left = Math.ceil(deadline - performance.now())
        if (left <= 0) throw new Error('Anki model check timed out.')
        return auditRead(action, params, signal, left)
    }
    const unsupported = (cause: unknown) =>
        /(?:unsupported|unexpected|invalid|unknown) (?:anki )?action|not supported|not implemented|unknown (?:api )?method/iu.test(String(cause))
    let ids: Map<string, number> | undefined
    try {
        const verified = readStudyModelIds(await read('modelNamesAndIds', {}))
        if (!verified || models.some(model => !verified.has(model))) return {}
        ids = verified
    } catch (error) {
        if (signal?.aborted || !unsupported(error)) throw error
    }
    const entries: [string, StudyModel][] = []
    const record = (model: string, templates: unknown) => {
        const kind = detectStudyKind(fields[model], templates)
        if (kind) entries.push([model, { kind, fields: [...fields[model]], ...(ids ? { id: ids.get(model) } : {}) }])
    }
    let multi = true
    for (let start = 0; start < models.length; start += 32) {
        const batch = models.slice(start, start + 32)
        if (multi) {
            try {
                const result = await read('multi', { actions: batch.map(modelName =>
                    ({ action: 'modelTemplates', version: 6, params: { modelName } })) })
                if (!Array.isArray(result) || result.length !== batch.length) return {}
                batch.forEach((name, i) => {
                    const row: unknown = result[i]
                    if (isStudyReply(row)) record(name, row.result)
                })
                continue
            } catch (error) {
                if (signal?.aborted || !unsupported(error)) throw error
                multi = false
            }
        }
        for (const modelName of batch) record(modelName, await read('modelTemplates', { modelName }))
    }
    return Object.fromEntries(entries)
}

export function sameStudyModel(binding: BoundModel, candidate?: StudyModel): boolean {
    return !!binding && !!candidate && Number.isSafeInteger(binding.id) && binding.id === candidate.id &&
        binding.kind === candidate.kind && Array.isArray(binding.fields) && binding.fields.length === candidate.fields.length &&
        binding.fields.every((name, i) => name === candidate.fields[i])
}

/** Only a verified ID may suggest a rename. A recycled name or edited schema cannot inherit the rule. */
export function studyRenames(rules: RuleSettings, fields: Record<string, string[]>, evidence: StudyEvidence): [string, string][] {
    const result: [string, string][] = []
    for (const [name, binding] of Object.entries(rules.STUDY_BINDINGS ?? {})) {
        if (Object.hasOwn(fields, name) || !binding ||
            !(rules.CUSTOM_REGEXPS?.[name] || rules.INACTIVE_CUSTOM_REGEXPS?.[name])) continue
        const options = Object.keys(evidence).filter(candidate => sameStudyModel(binding, evidence[candidate]))
        if (options.length !== 1) continue
        const target = options[0]
        if (rules.CUSTOM_REGEXPS?.[target] || rules.INACTIVE_CUSTOM_REGEXPS?.[target] ||
            rules.NOTE_TYPE_RULE_MODELS?.includes(target) || rules.STUDY_BINDINGS?.[target] ||
            rules.MARKDOWN_RULES?.some(r => r.model === name || r.model === target) ||
            rules.FILE_LINK_FIELDS?.[target] || rules.CONTEXT_FIELDS?.[target] || rules.NOTE_TYPE_RULE_NAMES?.[target]) continue
        result.push([name, target])
    }
    return result
}

/** Only changes a draft. Keeps the old note IDs, history and the Anki model untouched. */
export function rebindStudyRule(before: RuleSettings, from: string, to: string): RuleSettings {
    const rules = structuredClone(before)
    const expression = rules.CUSTOM_REGEXPS?.[from] || rules.INACTIVE_CUSTOM_REGEXPS?.[from]
    if (!expression || !Object.hasOwn(rules.STUDY_BINDINGS ?? {}, from)) return before
    for (const key of ['FILE_LINK_FIELDS', 'CONTEXT_FIELDS', 'NOTE_TYPE_RULE_NAMES', 'REGEXP_WIZARD_FIELDS', 'STUDY_BINDINGS'] as const) {
        const map = rules[key]
        if (map && Object.hasOwn(map, from)) {
            Object.defineProperty(map, to, { value: map[from], writable: true, enumerable: true, configurable: true })
            delete map[from]
        }
    }
    rules.CUSTOM_REGEXPS = { ...rules.CUSTOM_REGEXPS, [to]: expression }
    delete rules.CUSTOM_REGEXPS[from]
    if (rules.INACTIVE_CUSTOM_REGEXPS) delete rules.INACTIVE_CUSTOM_REGEXPS[from]
    rules.NOTE_TYPE_RULE_MODELS = [...new Set([...(rules.NOTE_TYPE_RULE_MODELS ?? []).filter(m => m !== from), to])]
    return rules
}
