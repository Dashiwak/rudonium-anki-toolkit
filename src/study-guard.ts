// SPDX-License-Identifier: GPL-3.0-only
import type MyPlugin from '../main'
import { auditRead } from './sync-audit'
import { checkPinnedAnkiProfile } from './anki-profile'
import { isStudyReply, readStudyEvidence, readStudyModelIds, sameStudyModel, validStudyFields } from './study-detection'
import { studyRule } from './study-rules'
import { ruleSetProblem } from './note-type-rules'
import { uiFor } from './interface-language'

/** Pinned starter models may have been deleted, recycled, or edited since preview.
 * Never reinterpret an old first/second field as a new field in another collection. */
export async function verifyStudyBindings(plugin: MyPlugin, profile: string, signal?: AbortSignal): Promise<void> {
    const settings = plugin.settings
    const issue = ruleSetProblem(settings, (en, ru) => uiFor(settings)(en, ru))
    if (issue) throw new Error(issue)
    const active = Object.entries(settings.CUSTOM_REGEXPS ?? {}).flatMap(([name, expression]) => {
        const rule = studyRule(expression)
        if (!rule) return []
        const binding = settings.STUDY_BINDINGS?.[name]
        return [{ name, binding, kind: rule.kind }]
    })
    const transferred = Object.entries(settings.RULE_TRANSFER?.bound ?? {})
    if (!active.length && !transferred.length && !settings.UPSTREAM_REVIEW_PENDING) return
    const fail = (name: string) => new Error(uiFor(settings)(
        'Check the Anki profile and refresh the note type before syncing: ' + name,
        'Проверьте профиль Anki и обновите тип записи перед синхронизацией: ' + name))
    if (settings.UPSTREAM_REVIEW_PENDING || settings.ACTIVE_SETUP_PROFILE && settings.ACTIVE_SETUP_PROFILE !== profile)
        throw fail(active[0]?.name ?? transferred[0]?.[0] ?? profile)
    await checkPinnedAnkiProfile(profile, signal)
    if (transferred.length) {
        const ids = transferred.some(([,binding]) => binding.id !== undefined)
            ? readStudyModelIds(await auditRead('modelNamesAndIds', {}, signal, 5000)) : undefined
        let multi = true
        for (let offset = 0; offset < transferred.length; offset += 50) {
            const batch = transferred.slice(offset, offset + 50)
            let results: readonly unknown[] | undefined
            if (multi) {
                let response: unknown
                try {
                    response = await auditRead('multi', { actions: batch.map(([modelName]) =>
                        ({ action: 'modelFieldNames', version: 6, params: { modelName } })) }, signal, 10000)
                } catch (error) {
                    if (signal?.aborted || !/(unsupported|unexpected|invalid|unknown) action|multi.*not supported/iu.test(String(error))) throw error
                    multi = false
                }
                if (multi) {
                    if (!Array.isArray(response) || response.length !== batch.length) throw fail(batch[0][0])
                    results = response
                }
            }
            for (const [i, [name, binding]] of batch.entries()) {
                const answer = results ? results[i] :
                    { error: null, result: await auditRead('modelFieldNames', { modelName: name }, signal, 5000) }
                if (!isStudyReply(answer) || !validStudyFields(answer.result) ||
                    binding.id !== undefined && ids?.get(name) !== binding.id ||
                    JSON.stringify(binding.fields) !== JSON.stringify(answer.result) ||
                    JSON.stringify(binding.fields) !== JSON.stringify(plugin.fields_dict[name])) throw fail(name)
            }
        }
        await checkPinnedAnkiProfile(profile,signal)
        if (!active.length) return
    }
    const fields = new Map<string, string[]>()
    for (const { name, binding, kind } of active) {
        signal?.throwIfAborted()
        const actual = await auditRead('modelFieldNames', { modelName: name }, signal, 5000)
        if (!validStudyFields(actual) ||
            JSON.stringify(actual) !== JSON.stringify(plugin.fields_dict[name]) ||
            (binding && kind !== binding.kind)) throw fail(name)
        fields.set(name, actual)
    }
    const evidence = await readStudyEvidence(Object.fromEntries(fields), signal)
    await checkPinnedAnkiProfile(profile, signal)
    for (const { name, binding, kind } of active) {
        if (binding ? !sameStudyModel(binding, evidence[name]) : evidence[name]?.kind !== kind) throw fail(name)
    }
}
