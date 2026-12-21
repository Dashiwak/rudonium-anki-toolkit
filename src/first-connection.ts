/*!
 * SPDX-License-Identifier: GPL-3.0-only
 * Rudonium Anki Toolkit, modified 2026-11-19. See NOTICE.md for component attribution and licenses.
 */
/**
 * Проверяет соединение и открывает быстрый старт. Различайте недоступность Anki, выбор профиля и
 * отсутствие настроенных форматов при переходе между экранами.
 */
import { Modal, Setting, setIcon } from 'obsidian'
import type MyPlugin from '../main'
import { connectAnkiProfileSelection, dismissProfileDialogs } from './anki-profile-ui'
import { AnkiProfileError, checkPinnedAnkiProfile, hasUnownedAnkiSetup, profileProblemText, readActiveAnkiProfile, readAnkiProfiles } from './anki-profile'
import { readAnkiDeckKind } from './anki-study-state'
import { copyBlock } from './copy-block'
import { installModalLayout } from './modal-layout'
import { confirmDialog } from './dialog-confirmation'
import { addStatusIcon, showStatusNotice } from './status-notice'
import { rememberGroup, saveSettingsLayout } from './settings-layout'
import { readNoteTypeSchema, transferDraft, transferModelIds, updatedChoices } from './note-type-refresh'
import { auditRead } from './sync-audit'
import { uiDiagnostic, uiFor } from './interface-language'
import type { UiText } from './interface-language'
import { documentationBaseUrl } from './plugin-identity'
import { renderQuickStartNoteTypeRules } from './note-type-rule-ui'
import { applyRuleSettings, configuredModels, needsFormatSetup, withRule, ruleProblem, readRule, ruleSetProblem } from './note-type-rules'
import { reviewRuleChanges } from './rule-lifecycle'
import type { RuleSettings, TransferredRule } from './note-type-rules'
import { readStudyEvidence, sameStudyModel, studyRenames, rebindStudyRule } from './study-detection'
import type { StudyEvidence } from './study-detection'
import { studyExpression, studyRule } from './study-rules'
import type { StudyKind } from './study-rules'

export interface FirstConnectionSchema {
    names: string[]
    fields: Record<string, string[]>
}

interface Connection extends FirstConnectionSchema {
    profile: string
    decks: string[]
    profiles?: string[]
}

export interface ProfileSetup {
    deck: string
    rules: RuleSettings
    pageModel?: string
    directions?: MyPlugin['settings']['BIDIRECTIONAL_FIELDS']
    folderDecks?: Record<string, string>
    forceFolderDefaults?: Record<string, boolean>
}

interface SetupDraft {
    dismissStartup?: boolean
    matchDialog?: Modal
    transferIds?: Record<string, number>
    checkedRules?: RuleSettings
    offerDefaults?: boolean
    recommendations?: Map<StudyKind, string[]>
    study?: {
        initial: RuleSettings
        evidence: StudyEvidence
        options: Map<StudyKind, string[]>
    }
    // A draft can outlive a profile switch. Its original inputs are checked under
    // the scan lock before we store either the outgoing or the incoming settings.
    originalOwner?: string
    deck: string
    originalDeck: string
    originalRules: RuleSettings
    rules: RuleSettings
}

const addOnCode = '2055492159'
const obsidianOrigin = 'app://obsidian.md'
const defaultLocalConfig = JSON.stringify({
    apiKey: null,
    apiLogPath: null,
    webBindAddress: '127.0.0.1',
    webBindPort: 8765,
    webCorsOrigin: 'http://localhost',
    webCorsOriginList: ['http://localhost', obsidianOrigin],
}, null, 2)

function addAnkiConnectGuide(guide: HTMLElement, t: UiText): void {
    const steps = guide.createEl('ol')
    const start = steps.createEl('li', { text: t(
        'Open desktop Anki on this computer and select the profile where you want to study. ',
        'Откройте настольную Anki на этом компьютере и выберите профиль, в котором будете заниматься. ') })
    start.createEl('a', { text: t('Download Anki', 'Скачать Anki'), attr: { href: 'https://apps.ankiweb.net/' } })
    const install = steps.createEl('li', { text: t(
        'In Anki, open Tools → Add-ons → Get Add-ons, enter this code and restart Anki. ',
        'В Anki откройте «Инструменты → Дополнения → Загрузить дополнения», введите этот код и перезапустите Anki. ') })
    install.createEl('a', { text: t('AnkiConnect on AnkiWeb', 'AnkiConnect на AnkiWeb'),
        attr: { href: 'https://ankiweb.net/shared/info/' + addOnCode } })
    copyBlock(install, addOnCode, t('Copy add-on code', 'Скопировать код дополнения'), t)
    const cors = steps.createEl('li', { text: t(
        'Under Tools → Add-ons, select AnkiConnect and open Config. Add this quoted address to the webCorsOriginList array. Separate entries with commas and keep your existing addresses and settings.',
        'В разделе «Инструменты → Дополнения» выберите AnkiConnect и откройте «Настройки» (Config). Добавьте этот адрес вместе с кавычками в список webCorsOriginList. Разделите адреса запятыми и сохраните прежние адреса и настройки.') })
    copyBlock(cors, JSON.stringify(obsidianOrigin), t('Copy Obsidian address', 'Скопировать адрес Obsidian'), t)
    cors.createEl('p', { text: t(
        'Full example for a fresh installation. Rudonium connects to 127.0.0.1:8765 with apiKey set to null. If you already use a custom configuration, keep it and use the example to locate the origin list.',
        'Полный пример для новой установки. Rudonium подключается к 127.0.0.1:8765 при значении null у apiKey. Если у вас уже настроен AnkiConnect, сохраните свою конфигурацию и используйте пример, чтобы найти список адресов.') })
    copyBlock(cors, defaultLocalConfig, t('Copy example JSON', 'Скопировать пример JSON'), t)
    steps.createEl('li', { text: t(
        'Save the configuration, restart Anki and leave the collection open. Here in Obsidian, click Check Connection. Choose your deck, review the note types and click Save Setup.',
        'Сохраните настройки, перезапустите Anki и оставьте коллекцию открытой. В этом окне Obsidian нажмите «Проверить соединение». Выберите колоду, проверьте типы записей и нажмите «Сохранить настройки».') })
}

const running = new WeakMap<MyPlugin, FirstConnectionModal>()
const registeredCleanup = new WeakSet<MyPlugin>()
const settingsRefresh = new WeakMap<MyPlugin, () => void>()

async function decksFromAnki(signal?: AbortSignal): Promise<string[]> {
    const response = await auditRead('deckNames', {}, signal, 5000)
    if (!Array.isArray(response) || !response.length ||
        !response.every((name): name is string => typeof name === 'string' && !!name.trim()) ||
        new Set(response).size !== response.length) throw new Error('Anki returned an invalid list of decks.')
    return response
}

// A profile may change or Anki may close while decks or fields are being read.
async function checkedAnkiRead<T>(profile: string, signal: AbortSignal | undefined, read: () => Promise<T>): Promise<T> {
    try { return await read() }
    finally { if (!signal?.aborted) await checkPinnedAnkiProfile(profile, signal) }
}

async function availableProfiles(signal?: AbortSignal): Promise<string[] | undefined> {
    try { return await readAnkiProfiles(signal) }
    catch (error) {
        if (!(error instanceof AnkiProfileError) || error.reason !== 'profileList') throw error
        // Older versions of AnkiConnect may only report the active collection.
    }
}

export async function inspectFirstConnection(signal?: AbortSignal, selectFirst?: (name: string) => Promise<void>): Promise<Connection> {
    const listed = selectFirst ? await availableProfiles(signal) : undefined
    const first = listed?.[0]
    let profile: string
    if (first && selectFirst) {
        // At the profile picker no deck or schema can be inspected until a collection is open.
        await selectFirst(first)
        await checkPinnedAnkiProfile(first, signal)
        profile = first
    } else profile = await readActiveAnkiProfile(signal)
    return checkedAnkiRead(profile, signal, async () => {
        const decks = await decksFromAnki(signal)
        const { names, fields } = await readNoteTypeSchema(performance.now() + 20000, signal)
        const profiles = selectFirst ? listed : await availableProfiles(signal)
        return { profile, decks, names, fields, profiles }
    })
}

class SavedSetupWithPendingCards extends Error {}

class ConnectionChanged extends Error {
    constructor(message: string, readonly russian: string) { super(message) }
}

function sameSchema(left: FirstConnectionSchema, right: FirstConnectionSchema): boolean {
    return left.names.length === right.names.length && left.names.every(model => {
        const before = left.fields[model], after = right.fields[model]
        return Object.hasOwn(right.fields, model) && before.length === after.length &&
            before.every((field, index) => field === after[index])
    })
}

export async function verifyFirstConnection(connection: Connection, deck: string, signal?: AbortSignal): Promise<void> {
    await checkPinnedAnkiProfile(connection.profile, signal)
    await checkedAnkiRead(connection.profile, signal, async () => {
        const kind = connection.decks.includes(deck)
            ? await readAnkiDeckKind(deck, (action, params) => auditRead(action, params ?? {}, signal, 5000))
            : 'missing'
        if (kind === 'missing') throw new ConnectionChanged('The selected deck is no longer available. Check the connection again.',
            'Выбранная колода больше недоступна. Проверьте соединение снова.')
        if (kind !== 'ordinary') throw new Error('Choose a confirmed ordinary Anki deck.')
        const current = await readNoteTypeSchema(performance.now() + 20000, signal)
        if (!sameSchema(connection, current)) throw new ConnectionChanged('The Anki note types changed. Check the connection again.',
            'Типы записей в Anki изменились. Проверьте соединение снова.')
    })
}

function ruleSnapshot(settings: RuleSettings): RuleSettings {
    const { CUSTOM_REGEXPS, INACTIVE_CUSTOM_REGEXPS, FILE_LINK_FIELDS, CONTEXT_FIELDS,
        RULE_TRANSFER, NOTE_TYPE_RULE_NAMES, NOTE_TYPE_RULE_MODELS, REGEXP_WIZARD_FIELDS, MARKDOWN_RULES, STUDY_BINDINGS } = settings
    return structuredClone({ CUSTOM_REGEXPS, INACTIVE_CUSTOM_REGEXPS, FILE_LINK_FIELDS, CONTEXT_FIELDS,
        RULE_TRANSFER, NOTE_TYPE_RULE_NAMES, NOTE_TYPE_RULE_MODELS, REGEXP_WIZARD_FIELDS, MARKDOWN_RULES, STUDY_BINDINGS })
}

/** Live settings are authoritative for their owner, including edits outside Quick Start.
 * Snapshot them only when leaving the collection. This avoids stale duplicate copies.
 * Never use a shared default rule map for an unfamiliar collection with the same model names.
 */
function setupOwner(settings: MyPlugin['settings']): string | undefined {
    return settings.ACTIVE_SETUP_PROFILE || (settings.REQUIRE_ANKI_PROFILE ? settings.EXPECTED_ANKI_PROFILE : undefined) || undefined
}

function choicesFor(settings: MyPlugin['settings'], profile: string): ProfileSetup {
    const owner = setupOwner(settings)
    if (!owner || owner === profile) {
        return { deck: settings.Defaults.Deck, rules: ruleSnapshot(settings), pageModel: settings.PAGE_MODEL,
            directions: settings.BIDIRECTIONAL_FIELDS, folderDecks: settings.FOLDER_DECKS,
            forceFolderDefaults: settings.FOLDER_DEFAULT_DECKS }
    }
    const stored = settings.ANKI_PROFILE_SETUPS
    if (stored && Object.hasOwn(stored, profile)) {
        const saved = structuredClone(stored[profile])
        // JSON omits undefined optional keys. Rebuild the full layout so a switch
        // always clears a previous collection's optional names and capture signatures.
        return { ...saved, rules: ruleSnapshot(saved.rules) }
    }
    return { deck: 'Default', rules: ruleSnapshot({ CUSTOM_REGEXPS: {}, FILE_LINK_FIELDS: {}, CONTEXT_FIELDS: {} }) }
}

// The common rule list owns all committed formats. These choices exist only in this modal's draft.
const studyKinds: StudyKind[] = ['basic', 'reverse', 'cloze', 'image']

function canOfferStarters(plugin: MyPlugin, profile: string, rules: RuleSettings): boolean {
    const settings = plugin.settings
    // A previous decision to skip or delete all four rules is also a saved configuration.
    if (settings.UPSTREAM_REVIEW_PENDING || rules.RULE_TRANSFER || Object.hasOwn(settings.ANKI_PROFILE_SETUPS ?? {}, profile) || rules.NOTE_TYPE_RULE_MODELS?.length ||
        rules.MARKDOWN_RULES?.length || [rules.CUSTOM_REGEXPS, rules.INACTIVE_CUSTOM_REGEXPS, rules.FILE_LINK_FIELDS,
            rules.CONTEXT_FIELDS, rules.REGEXP_WIZARD_FIELDS, rules.NOTE_TYPE_RULE_NAMES, rules.STUDY_BINDINGS]
            .some(map => Object.keys(map ?? {}).length)) return false
    const owner = setupOwner(settings)
    if (owner && owner !== profile) return true
    return hasUnownedAnkiSetup(plugin) && needsFormatSetup(settings, plugin.fields_dict) &&
        !Object.keys(plugin.fields_dict ?? {}).length && !settings.PAGE_MODEL && !settings.BIDIRECTIONAL_FIELDS?.length
}

function starterRule(before: RuleSettings, evidence: StudyEvidence, model: string, connection: Connection, t: UiText) {
    // The draft can change while a suggestion is open. Never replace a manually assigned format.
    if (configuredModels(before, connection.fields).includes(model) ||
        before.RULE_TRANSFER?.held.some(item => item.model === model) ||
        Object.hasOwn(before.INACTIVE_CUSTOM_REGEXPS ?? {}, model)) return
    const rule = { model, expression: studyExpression(evidence[model].kind), file: '', context: '' }
    if (!ruleProblem(before, connection.fields, rule, t)) return rule
}

function addStarter(before: RuleSettings, evidence: StudyEvidence, model: string, connection: Connection, t: UiText): RuleSettings {
    const candidate = evidence[model]
    const rule = starterRule(before, evidence, model, connection, t)
    if (!rule) return before
    const updated = withRule(before, rule, false, candidate.fields.slice(0, 2))
    if (candidate.id !== undefined) updated.STUDY_BINDINGS = {
        ...updated.STUDY_BINDINGS, [model]: { id: candidate.id, kind: candidate.kind, fields: candidate.fields.slice() },
    }
    return ruleSetProblem(updated, t) ? before : updated
}

async function prepareStudyDraft(plugin: MyPlugin, connection: Connection, draft: SetupDraft, signal: AbortSignal): Promise<void> {
    const fresh = canOfferStarters(plugin, connection.profile, draft.rules)
    const missing = Object.keys(draft.rules.STUDY_BINDINGS ?? {}).some(model => !Object.hasOwn(connection.fields, model))
    if (!fresh && !missing && !plugin.settings.UPSTREAM_REVIEW_PENDING) return
    let evidence: StudyEvidence
    try {
        evidence = await readStudyEvidence(connection.fields, signal)
    } catch {
        // With an older bridge keep manual setup usable. Never fall back to the first model.
        signal.throwIfAborted()
        evidence = {}
    }
    signal.throwIfAborted()
    await checkPinnedAnkiProfile(connection.profile, signal)
    const options = new Map<StudyKind, string[]>()
    if (fresh) for (const kind of studyKinds) {
        const models = Object.keys(evidence).filter(name => evidence[name].kind === kind)
        if (models.length === 1 && evidence[models[0]].id !== undefined) {
            draft.rules = addStarter(draft.rules, evidence, models[0], connection, uiFor(plugin.settings))
        } else if (models.length) options.set(kind, models)
    }
    if (plugin.settings.UPSTREAM_REVIEW_PENDING) {
        draft.recommendations = new Map()
        for (const kind of studyKinds) {
            const candidates = Object.keys(evidence).filter(name => evidence[name].kind === kind &&
                starterRule(draft.rules, evidence, name, connection, uiFor(plugin.settings)))
            if (candidates.length) draft.recommendations.set(kind, candidates)
        }
    }
    draft.study = { initial: draft.rules, evidence, options }
}

/** Changes are applied only to the per-profile draft. Closing the parent
 * or leaving an unresolved match never modifies the previous settings. */
function matchTransferRule(plugin: MyPlugin, item: TransferredRule, draft: SetupDraft, connection: Connection,
    t: UiText, rerender: () => void): void {
    const before = draft.rules
    const used = new Set(configuredModels(before, connection.fields))
    const available = connection.names.filter(name => !used.has(name) &&
        !Object.hasOwn(before.STUDY_BINDINGS ?? {}, name) &&
        !before.RULE_TRANSFER?.held.some(other => other !== item && other.model === name && name !== item.model))
    class MatchDialog extends Modal {
        onOpen(): void {
            this.titleEl.setText(t('Match note type', 'Сопоставить тип записи'))
            installModalLayout(this, t)
            const body = this.contentEl
            body.createEl('p', {text: item.model + ' · ' + connection.profile, cls:'setting-item-description'})
            const original = body.createEl('details', {cls:'rudonium-transfer-original'})
            original.createEl('summary', {text:t('Original rule','Исходное правило')})
            original.createEl('pre', { text: item.expression || [plugin.settings.Syntax?.['Begin Note'] || 'START',
                plugin.settings.Syntax?.['End Note'] || 'END'].join(' / ') })
            original.createEl('p', {text:item.fields.join(' · ')})
            const label = body.createEl('label', {cls:'rudonium-transfer-target', text:t('Anki note type', 'Тип записи в Anki')})
            const list = label.createEl('select')
            list.createEl('option', {value:'',text:t('Choose a type…','Выберите тип…')})
            for (const name of available) list.createEl('option', {value:name, text:name})
            list.value = available.includes(item.model) ? item.model : ''
            const fields = body.createDiv({cls:'rudonium-transfer-fields'})
            const warning = body.createEl('p',{attr:{role:'status'},cls:'rudonium-transfer-message'})
            const footer = body.createDiv({cls:['modal-button-container','rudonium-dialog-footer']})
            const apply = footer.createEl('button',{text:t('Match','Сопоставить'),cls:'mod-cta'})
            footer.createEl('button',{text:t('Keep disabled','Оставить отключённым'),
                attr:{'data-rudonium-close-action':'true'}}).onclick=()=>this.close()
            const display = () => {
                const model = list.value
                fields.empty()
                apply.disabled = true
                warning.setText('')
                if (!available.includes(model)) {
                    warning.setText(used.has(item.model) ? t('This type already has a rule. Choose a free type.',
                        'У этого типа уже есть правило. Выберите свободный тип.') :
                        t('Select the corresponding Anki type.', 'Укажите подходящий тип Anki.'))
                    return
                }
                const names = connection.fields[model]
                const line = (role: string, oldName: string) => {
                    const row = fields.createDiv({cls:'rudonium-transfer-line'})
                    row.createSpan({text:role})
                    row.createSpan({text:oldName || '—'})
                    return row
                }
                line(t('Role','Назначение'), t('Previous','Раньше')).createSpan({text:t('In Anki','В Anki')})
                line(t('Card','Карточка'),item.fields.slice(0,2).join(', ')).createSpan({text:names.slice(0,2).join(', ')})
                const field = (role: string, oldName: string) => {
                    const choice = line(role,oldName).createEl('select',{attr:{'aria-label':role}})
                    choice.createEl('option',{value:'',text:t('Choose field…','Выберите поле…')})
                    choice.createEl('option',{value:'-1',text:t('No field','Без поля')})
                    names.forEach((name,index) => choice.createEl('option',{value:String(index),text:name}))
                    const index = names.indexOf(oldName)
                    choice.value = oldName && index < 0 ? '' : String(index)
                    choice.onchange = () => check()
                    return choice
                }
                const file = field(t('File link','Ссылка на файл'),item.file)
                const context = field(t('Context','Контекст'),item.context)
                const check = () => {
                    apply.disabled=true
                    if (!file.value || !context.value) {
                        warning.setText(t('Choose a replacement or explicitly select No field.',
                            'Выберите замену или укажите «Без поля».'))
                        return
                    }
                    const rule = {model, name:item.name, expression:item.expression,
                        file:names[Number(file.value)] ?? '',context:names[Number(context.value)] ?? ''}
                    const problem = ruleProblem(before, connection.fields, rule, t)
                    if (problem) { warning.setText(problem); return }
                    warning.setText(t('The original rule is retained. Save Quick Start to finish.',
                        'Исходное правило сохранится. Для завершения сохраните настройки быстрого старта.'))
                    apply.disabled=false
                    return rule
                }
                apply.onclick = () => {
                    const rule = check()
                    if (!rule || before !== draft.rules || draft.matchDialog !== this || !before.RULE_TRANSFER) return
                    const next = withRule(before,rule)
                    const state = next.RULE_TRANSFER!
                    state.held = before.RULE_TRANSFER.held.filter(other => other !== item)
                    const id = draft.transferIds && Object.hasOwn(draft.transferIds,model) ? draft.transferIds[model] : undefined
                    state.bound = {...state.bound,[model]:{fields:[...names],id}}
                    if (next.INACTIVE_CUSTOM_REGEXPS[item.model] === item.expression) delete next.INACTIVE_CUSTOM_REGEXPS[item.model]
                    const issue = ruleSetProblem(next,t)
                    if (issue) { warning.setText(issue); return }
                    draft.rules = next
                    this.close()
                    rerender()
                }
                check()
            }
            list.onchange = display
            display()
        }
        onClose(): void {
            if (draft.matchDialog === this) draft.matchDialog = undefined
            this.contentEl.empty()
        }
    }
    draft.matchDialog?.close()
    draft.matchDialog = new MatchDialog(plugin.app)
    draft.matchDialog.open()
}

function renderTransferRows(plugin: MyPlugin, list: HTMLElement, rerender: () => void, draft: SetupDraft, connection: Connection, t: UiText): boolean {
    const state = draft.rules.RULE_TRANSFER
    if (!state) return false
    if (state.held.length) {
        list.createEl('strong',{text:t('Needs matching','Требуют сопоставления'),cls:'rudonium-transfer-heading'})
        for (const item of state.held) {
            const row = list.createDiv({cls:'rudonium-transfer-held'})
            row.createEl('strong',{text:item.model})
            const changed = [item.file,item.context].filter(name => name && !connection.fields[item.model]?.includes?.(name))
            row.createSpan({text:changed.length ? changed.join(', ') : t('Disabled','Отключено'),cls:'setting-item-description'})
            row.createEl('button',{text:t('Match…','Сопоставить…'),attr:{type:'button'}}).onclick =
                () => matchTransferRule(plugin,item,draft,connection,t,rerender)
        }
    }
    if (draft.recommendations && draft.study) {
        const label = list.createEl('label',{cls:'rudonium-transfer-offer'})
        const box = label.createEl('input',{attr:{type:'checkbox'}})
        box.checked = !!draft.offerDefaults
        box.disabled = !draft.recommendations.size
        label.createSpan({text:t('Add Rudonium default rules','Добавить стандартные правила Rudonium')})
        box.onchange = () => {
            if (!draft.study || !draft.recommendations) return
            draft.offerDefaults = box.checked
            draft.study.options = new Map<StudyKind, string[]>(box.checked ? draft.recommendations : undefined)
            rerender()
        }
        list.createEl('small',{text:t('Only free types and separators are offered.',
            'Доступны только свободные типы и разделители.'), cls:'setting-item-description'})
    }
    return !!state.held.length || !!draft.recommendations
}

function pendingStudyRows(plugin: MyPlugin, list: HTMLElement, rerender: () => void, draft: SetupDraft, connection: Connection, t: UiText): boolean {
    const held = renderTransferRows(plugin, list, rerender, draft, connection, t)
    if (!draft.study) return held
    const { options, evidence } = draft.study
    const labels: Record<StudyKind, string> = {
        basic: t('Question :: Answer', 'Вопрос :: Ответ'), reverse: t('Word ::: Translation', 'Слово ::: Перевод'),
        cloze: t('Text gaps · Cloze', 'Пропуски в тексте · Cloze'), image: t('Image masks', 'Маски на изображении'),
    }
    let shown = held
    for (const [kind, models] of options) {
        const inUse = Object.values(draft.rules.CUSTOM_REGEXPS ?? {}).some(expression => studyRule(expression)?.kind === kind)
        if (inUse) continue
        const candidates = models.filter(name => starterRule(draft.rules, evidence, name, connection, t))
        if (!candidates.length) continue
        shown = true
        const row = list.createDiv({ cls: 'rudonium-study-suggestion' })
        const select = row.createEl('select', { attr: { 'aria-label': t('Choose a note type', 'Выбрать тип записи') + ' · ' + labels[kind] } })
        select.createEl('option', { text: t('Choose type…', 'Выбрать тип…'), value: '' })
        for (const name of candidates) select.createEl('option', { text: name, value: name })
        select.value = ''
        select.onchange = () => {
            if (!candidates.includes(select.value) || !options.has(kind)) return
            draft.rules = addStarter(draft.rules, evidence, select.value, connection, t)
            options.delete(kind)
            rerender()
        }
        row.createSpan({ text: labels[kind], cls: 'rudonium-legacy-format' })
        const skip = row.createEl('button', { text: t('Skip', 'Пропустить'), attr: { type: 'button' } })
        skip.onclick = () => { options.delete(kind); rerender() }
        row.createEl('small', { text: candidates.some(name => evidence[name].id === undefined) ?
            t('Anki did not return model IDs. Choose a type manually.', 'Anki не передала ID типов. Выберите тип вручную.') :
            t('Choose a compatible Anki type or skip this rule.', 'Выберите подходящий тип Anki или пропустите правило.') })
    }
    for (const [from, to] of studyRenames(draft.rules, connection.fields, evidence)) {
        const renamed = rebindStudyRule(draft.rules, from, to)
        if (ruleProblem(renamed, connection.fields, readRule(renamed, to), t) || ruleSetProblem(renamed, t)) continue
        shown = true
        const row = list.createDiv({ cls: 'rudonium-study-suggestion is-rename' })
        row.createSpan({ text: t('Renamed in Anki', 'Переименовано в Anki') })
        row.createEl('strong', { text: from + ' → ' + to })
        const accept = row.createEl('button', { text: t('Use new name', 'Привязать'), attr: { type: 'button' } })
        accept.onclick = () => {
            draft.rules = renamed
            rerender()
        }
        row.createEl('small', { text: t('The model ID, fields and template match. Check the sync preview after saving.',
            'ID типа, поля и шаблон совпадают. После сохранения проверьте предпросмотр синхронизации.') })
    }
    return shown
}

async function verifyStudyChoice(draft: SetupDraft, connection: Connection, signal: AbortSignal, t: UiText): Promise<void> {
    const { rules } = draft
    // Include inactive rules about to be restored after a model reappears.
    const options = (name: string) => studyRule(rules.CUSTOM_REGEXPS?.[name] || rules.INACTIVE_CUSTOM_REGEXPS?.[name] || '')
    const names = connection.names.filter(name =>
        (Object.hasOwn(rules.STUDY_BINDINGS ?? {}, name) || Object.hasOwn(draft.study?.evidence ?? {}, name)) && !!options(name))
    if (!names.length) return
    const current = await checkedAnkiRead(connection.profile, signal, () =>
        readStudyEvidence(Object.fromEntries(names.map(name => [name, connection.fields[name]])), signal))
    for (const name of names) {
        const actual = Object.hasOwn(current, name) ? current[name] : undefined
        const bound = rules.STUDY_BINDINGS?.[name]
        if (rules.CUSTOM_REGEXPS?.[name]) {
            const problem = ruleProblem(rules, connection.fields, readRule(rules, name), t)
            if (problem) throw new Error(name + ' · ' + problem)
        }
        if (!actual || actual.kind !== options(name)?.kind ||
            bound && !sameStudyModel(bound, actual)) throw new ConnectionChanged(
            'The note type or template changed. Review the rule for ' + name + '.',
            'Изменился тип записи или шаблон. Проверьте правило для «' + name + '».')
    }
}

type Save = (connection: Connection, draft: SetupDraft, signal: AbortSignal) => Promise<void>
type Status = 'checking' | 'offline' | 'problem' | 'connected'

class FirstConnectionModal extends Modal {
    private connection?: Connection
    private mismatchedConnection?: Connection
    private openingProfile?: string
    private draft?: SetupDraft
    private controller?: AbortController
    private closeRuleEditor?: () => void
    private state: Status = 'checking'
    private busy = false
    private closed = false
    private message = ''
    private initialDeck = ''
    private prompting = false
    private writing = false
    private receipt?: string
    private dismissStartup: boolean
    private receiptWarning = false
    private readonly lifetime = new AbortController()

    constructor(private readonly plugin: MyPlugin, private readonly t: UiText, private readonly save: Save) {
        super(plugin.app)
        this.dismissStartup = plugin.settings.QUICK_START_STATUS === 'dismissed'
    }

    private get collectionDraftChanged(): boolean {
        return !!this.draft && (this.draft.deck !== this.initialDeck ||
            JSON.stringify(this.draft.rules) !== JSON.stringify(this.draft.study?.initial ?? this.draft.checkedRules ?? this.draft.originalRules))
    }

    close(): void {
        if (this.writing || this.openingProfile || this.prompting || this.closed) return
        const preferenceChanged = this.dismissStartup !== (this.plugin.settings.QUICK_START_STATUS === 'dismissed')
        if (this.receipt !== undefined || (!this.collectionDraftChanged && !preferenceChanged)) { this.dispose(); return }
        void this.confirmLoss(false).then(accepted => { if (accepted) this.dispose() })
    }

    dispose(): void { if (!this.closed) super.close() }

    private async confirmLoss(switching: boolean): Promise<boolean> {
        if (this.prompting || this.closed) return false
        const { t } = this
        this.prompting = true
        try {
            return await confirmDialog(this.app, t, {
                title: switching ? t('Change Anki profile?', 'Сменить профиль Anki?')
                    : t('Discard Quick Start changes?', 'Отменить изменения быстрого старта?'),
                message: switching ? t('Choosing a different collection will discard the deck and rule edits for this profile.',
                    'При выборе другой коллекции несохранённые изменения колоды и правил этого профиля будут потеряны.')
                    : t('The deck, rules and startup preference are saved together.', 'Колода, правила и настройка запуска сохраняются вместе.'),
                accept: switching ? t('Choose profile', 'Выбрать профиль') : t('Discard changes', 'Не сохранять'),
                cancel: t('Keep editing', 'Продолжить редактирование'), destructive: true, signal: this.lifetime.signal,
            })
        } finally { this.prompting = false }
    }

    onOpen(): void {
        this.modalEl.classList.add('rudonium-quick-start-window')
        this.titleEl.setText(this.t('Quick Start', 'Быстрый старт'))
        installModalLayout(this, this.t)
        this.contentEl.classList.add('rudonium-quick-start')
        this.checkConnection()
    }

    onClose(): void {
        this.closed = true
        this.lifetime.abort()
        this.controller?.abort()
        this.draft?.matchDialog?.close()
        this.closeRuleEditor?.()
        saveSettingsLayout(this.contentEl, this.plugin)
        if (running.get(this.plugin) === this) running.delete(this.plugin)
        this.contentEl.empty()
    }

    private async act(task: (signal: AbortSignal) => Promise<void>): Promise<void> {
        if (this.busy || this.closed) return
        this.busy = true
        this.message = ''
        const controller = this.controller = new AbortController()
        this.render()
        try { await task(controller.signal) }
        catch (error) {
            if (!controller.signal.aborted) {
                const { t } = this
                if (error instanceof SavedSetupWithPendingCards) {
                    this.receiptWarning = true
                    this.receipt = error.message
                } else if (error instanceof AnkiProfileError) {
                    this.state = error.reason === 'unreachable' ? 'offline' : 'problem'
                    this.message = this.state === 'offline' ? t(
                        'Start desktop Anki, then check the connection again. If Anki is already open, check that AnkiConnect is enabled.',
                        'Запустите настольную Anki и повторите проверку. Если Anki уже открыта, проверьте, включено ли дополнение AnkiConnect.')
                        : profileProblemText(error, t)
                } else if (error instanceof ConnectionChanged) {
                    this.state = 'problem'
                    this.message = t(error.message, error.russian)
                } else {
                    if (this.state === 'checking') this.state = 'problem'
                    this.message = error instanceof Error && error.message === 'Choose a confirmed ordinary Anki deck.'
                        ? t(error.message, 'Выберите обычную колоду Anki с подтверждённым типом.')
                        : uiDiagnostic(error, t)
                }
            }
        } finally {
            this.busy = false
            if (!this.closed) this.render()
        }
    }

    private checkConnection(switchTo?: string): void {
        if (this.busy || this.closed) return
        this.state = 'checking'
        this.mismatchedConnection = undefined
        this.openingProfile = switchTo
        void this.act(async signal => {
            if (switchTo) {
                try { await connectAnkiProfileSelection(this.plugin, switchTo, signal) }
                finally { this.openingProfile = undefined }
            }
            const firstSetup = !switchTo && !this.connection && this.plugin.settings.QUICK_START_STATUS === 'pending' &&
                !this.plugin.settings.UPSTREAM_REVIEW_PENDING && !Object.keys(this.plugin.fields_dict ?? {}).length &&
                !Object.keys(this.plugin.settings.CUSTOM_REGEXPS ?? {}).length &&
                !this.plugin.settings.EXPECTED_ANKI_PROFILE && hasUnownedAnkiSetup(this.plugin)
            const connection = await inspectFirstConnection(signal, firstSetup
                ? name => connectAnkiProfileSelection(this.plugin, name, signal, true) : undefined)
            if (signal.aborted) return
            if (switchTo && connection.profile !== switchTo) throw new AnkiProfileError('changed', switchTo, connection.profile)
            const settings = this.plugin.settings
            if (settings.REQUIRE_ANKI_PROFILE && settings.EXPECTED_ANKI_PROFILE &&
                settings.EXPECTED_ANKI_PROFILE !== connection.profile) {
                this.mismatchedConnection = connection
                throw new AnkiProfileError('mismatch', settings.EXPECTED_ANKI_PROFILE, connection.profile)
            }
            const previous = this.connection
            const existing = this.draft
            const choice = choicesFor(settings, connection.profile)
            const rules = choice.rules
            const owner = setupOwner(settings)
            const sameCollection = existing && previous?.profile === connection.profile && existing.originalOwner === owner
            const reuseRules = sameCollection && sameSchema(previous, connection) &&
                JSON.stringify(existing.originalRules) === JSON.stringify(rules)
            const preferred = sameCollection && existing.originalDeck === choice.deck ? existing.deck : choice.deck
            const deck = connection.decks.includes(preferred) ? preferred :
                connection.decks.includes('Default') ? 'Default' : connection.decks[0]
            if (!sameCollection || existing.originalDeck !== choice.deck || !connection.decks.includes(this.initialDeck)) {
                this.initialDeck = deck
            }
            const next: SetupDraft = { deck, originalDeck: choice.deck, originalOwner: owner,
                rules: reuseRules ? existing.rules : rules, originalRules: reuseRules ? existing.originalRules : rules }
            if (reuseRules) {
                next.study = existing.study
                next.checkedRules = existing.checkedRules
                next.transferIds = existing.transferIds
                next.offerDefaults = existing.offerDefaults
                next.recommendations = existing.recommendations
            } else {
                const previous = owner && owner !== connection.profile ? {} : this.plugin.fields_dict ?? {}
                const imported = !!settings.UPSTREAM_REVIEW_PENDING
                if (imported || rules.RULE_TRANSFER || Object.keys(rules.INACTIVE_CUSTOM_REGEXPS ?? {}).length ||
                    Object.keys(previous).some(k => !Object.hasOwn(connection.fields,k) ||
                        JSON.stringify(previous[k]) !== JSON.stringify(connection.fields[k]))) {
                    const ids = await checkedAnkiRead(connection.profile, signal, () => transferModelIds(signal))
                    next.rules = transferDraft(rules, previous, connection.fields, ids, imported)
                    if (next.rules.RULE_TRANSFER) next.transferIds = ids
                    next.checkedRules = next.rules
                }
                await prepareStudyDraft(this.plugin, connection, next, signal)
            }
            if (signal.aborted) return
            this.draft = next
            if (existing && ((!reuseRules && existing.rules !== existing.originalRules) ||
                (existing.deck !== existing.originalDeck && deck !== existing.deck))) {
                this.message = this.t('The profile or its settings changed. Review the current deck and rules.',
                    'Профиль или настройки изменились. Проверьте текущую колоду и правила.')
            }
            this.connection = connection
            this.state = 'connected'
        }).then(() => {
            if (switchTo && !this.closed) {
                this.contentEl.querySelector<HTMLSelectElement>('.rudonium-profile-select')?.focus({ preventScroll: true })
            }
        })
    }

    private renderProfileChoice(parent: HTMLElement, connection: Connection): void {
        const { t } = this
        const row = parent.createDiv({ cls: 'rudonium-quick-profile' })
        row.createSpan({ text: t('Anki profile', 'Профиль Anki'), cls: 'rudonium-profile-label' })
        if (!connection.profiles) {
            row.createEl('strong', { text: connection.profile })
            row.createSpan({ text: profileProblemText(new AnkiProfileError('profileList'), t), cls: 'rudonium-text-muted' })
            return
        }
        const list = row.createEl('select', { cls: 'rudonium-profile-select', attr: { 'aria-label': t('Anki profile', 'Профиль Anki') } })
        for (const name of new Set([...connection.profiles, connection.profile])) list.createEl('option', { value: name, text: name })
        list.value = connection.profile
        list.setAttribute('aria-description', t('Change Anki profile', 'Сменить профиль Anki'))
        list.disabled = this.busy
        list.onchange = async () => {
            const requested = list.value
            list.value = connection.profile
            if (requested === connection.profile || !connection.profiles?.includes(requested) || this.busy || this.closed || this.prompting) return
            if (this.collectionDraftChanged && !await this.confirmLoss(true)) return
            this.checkConnection(requested)
        }
    }

    private render(): void {
        const { t, contentEl, connection, draft, state } = this
        this.draft?.matchDialog?.close()
        this.closeRuleEditor?.()
        this.closeRuleEditor = undefined
        saveSettingsLayout(contentEl, this.plugin)
        contentEl.empty()
        this.titleEl.setText(this.plugin.settings.UPSTREAM_REVIEW_PENDING
            ? t('Import from Obsidian_to_Anki', 'Перенос из Obsidian_to_Anki') : t('Quick Start', 'Быстрый старт'))
        if (this.receipt !== undefined) {
            const status = contentEl.createDiv({ cls: 'rudonium-status-row', attr: { role: 'status' } })
            addStatusIcon(status, this.receiptWarning ? 'warning' : 'success')
            const message = status.createDiv({ cls: 'rudonium-status-text' })
            message.createEl('strong', { text: t('Setup saved', 'Настройки сохранены') })
            message.createDiv({ text: this.receipt })
            const footer = contentEl.createDiv({ cls: ['modal-button-container', 'rudonium-dialog-footer'] })
            const done = footer.createEl('button', { text: t('Done', 'Готово'), cls: 'mod-cta',
                attr: { type: 'button', 'data-rudonium-close-action': 'true' } })
            done.onclick = () => this.dispose()
            done.focus()
            return
        }
        const titles = {
            checking: this.openingProfile ? t(`Opening “${this.openingProfile}” in Anki…`, `Открываем профиль «${this.openingProfile}» в Anki…`)
                : t('Checking Anki connection…', 'Проверяем соединение с Anki…'),
            offline: t('No connection to Anki', 'Нет соединения с Anki'),
            problem: t('Could not complete the connection check', 'Не удалось завершить проверку соединения'),
            connected: t('Connected to Anki', 'Подключено к Anki'),
        }
        const status = (state === 'connected' ? this.titleEl : contentEl).createDiv({ cls: ['rudonium-connection-status', 'is-' + state],
            attr: { role: 'status', 'aria-live': 'polite', 'aria-atomic': 'true' } })
        if (state === 'checking') setIcon(status.createSpan({ attr: { 'aria-hidden': 'true' } }), 'loader')
        else addStatusIcon(status, state === 'connected' ? 'success' : state === 'problem' ? 'warning' : 'error')
        const body = status.createDiv()
        body.createEl('strong', { text: titles[state] })
        if (state === 'checking') {
            const footer = contentEl.createDiv({ cls: ['modal-button-container', 'rudonium-dialog-footer'] })
            const cancel = footer.createEl('button', { text: t('Cancel', 'Отмена'), attr: { 'data-rudonium-close-action': 'true' } })
            cancel.disabled = !!this.openingProfile
            cancel.onclick = () => this.close()
            return
        }
        const available = state === 'connected' ? connection : state === 'problem' ? this.mismatchedConnection : undefined
        if (available) this.renderProfileChoice(contentEl, available)
        const guideLink = (parent: HTMLElement) => {
            const links = parent.createDiv({ cls: 'rudonium-quick-start-links' })
            links.createEl('a', { text: t('Quick Start guide', 'Руководство по быстрому старту'),
                attr: { href: documentationBaseUrl + t('en', 'ru') + '/quick-start.md' } })
            return links
        }
        let apply: (() => void) | undefined
        let label = t('Save Setup', 'Сохранить настройки')
        if (state === 'connected' && connection && draft) {
            const form = contentEl.createEl('fieldset', { cls: 'rudonium-first-connection-form' })
            form.createEl('legend', { text: t('Synchronization settings', 'Настройки синхронизации'), cls: 'rudonium-sr-only' })
            form.disabled = this.busy
            new Setting(form).setName(t('Anki deck', 'Колода Anki')).addDropdown(list => {
                for (const deck of connection.decks) list.addOption(deck, deck)
                list.setValue(draft.deck).onChange(deck => { draft.deck = deck })
            })
            if (this.plugin.settings.UPSTREAM_REVIEW_PENDING) {
                form.createDiv({cls:'rudonium-transfer-safe', text:t('Confirm the Anki profile. Your original settings will be kept.',
                    'Подтвердите профиль Anki. Исходные настройки сохранятся.')})
            }
            this.closeRuleEditor = renderQuickStartNoteTypeRules(form, this.plugin, connection.fields,
                () => draft.rules, rules => { draft.rules = rules }, () => guideLink(form),
                (list, rerender) => pendingStudyRows(this.plugin, list, rerender, draft, connection, t), connection.profile)
            if (this.writing || this.message) {
                form.createEl('p', { text: this.writing && this.busy ? t('Saving settings…', 'Сохраняем настройки…') : this.message,
                    attr: { role: 'status' } })
            }
            apply = () => this.store(() => this.act(async signal => {
                await this.save(connection, { ...draft, dismissStartup: this.dismissStartup }, signal)
                if (this.closed || signal.aborted) return
                const models = Array.from(new Set([...configuredModels(this.plugin.settings, connection.fields),
                    ...(this.plugin.settings.MARKDOWN_RULES ?? []).map(rule => rule.model)]))
                this.receipt = models.length ? t(models.length === 1 ? 'Anki note type: ' : 'Anki note types: ',
                    models.length === 1 ? 'Тип записи Anki: ' : 'Типы записей Anki: ') + models.join(', ')
                    : t(`Deck: ${draft.deck}. No note-type rules selected.`, `Колода: ${draft.deck}. Правила типов записей не выбраны.`)
            }))
        } else {
            if (this.message) body.createEl('p', { text: this.message })
            label = t('Check Connection', 'Проверить соединение')
            apply = () => this.checkConnection()
            const guide = contentEl.createEl('details')
            rememberGroup(guide, this.plugin, 'quick-start-connection-help')
            guide.createEl('summary', { text: t('Set up AnkiConnect', 'Как настроить AnkiConnect') })
            addAnkiConnectGuide(guide, t)
        }
        if (state === 'connected') {
            const preference = contentEl.createEl('label', { cls: 'rudonium-quick-start-preference' })
            const check = preference.createEl('input', { attr: { type: 'checkbox' } })
            check.checked = this.dismissStartup
            check.disabled = this.busy
            check.onchange = () => { this.dismissStartup = check.checked }
            preference.createSpan({ text: t('Do not show Quick Start automatically', 'Не показывать быстрый старт автоматически') })
        }
        if (state !== 'connected') guideLink(contentEl)
        const footer = contentEl.createDiv({ cls: ['modal-button-container', 'rudonium-dialog-footer'] })
        const primary = footer.createEl('button', { text: label, cls: 'mod-cta' })
        primary.disabled = this.busy
        primary.onclick = apply
        const cancel = footer.createEl('button', { text: t('Cancel', 'Отмена'), attr: { 'data-rudonium-close-action': 'true' } })
        cancel.disabled = this.writing && this.busy
        cancel.onclick = () => this.close()
    }

    private store(action: () => Promise<void>): void {
        if (this.busy || this.writing || this.closed) return
        this.writing = true
        void action().finally(() => { this.writing = false })
    }
}

function open(plugin: MyPlugin, t: UiText, save: Save): void {
    if (running.has(plugin)) return
    if (!registeredCleanup.has(plugin)) {
        plugin.register(() => {
            running.get(plugin)?.dispose()
            registeredCleanup.delete(plugin)
        })
        registeredCleanup.add(plugin)
    }
    const modal = new FirstConnectionModal(plugin, t, save)
    running.set(plugin, modal)
    modal.open()
}

type SetupLock = (task: () => Promise<void>) => Promise<void>

export function registerSetupCommand(plugin: MyPlugin, withLock: SetupLock, stopped: () => boolean, migrationClosed?: AbortSignal): void {
    plugin.isProfileSetupOpen = () => running.has(plugin)
    plugin.openProfileSetup = () => openSetup(plugin, withLock)
    plugin.checkSetupProfile = active => {
        const settings = plugin.settings
        const owner = setupOwner(settings)
        // A vault with export history and no recorded owner needs an explicit choice.
        // Merely opening another Anki collection must never adopt that collection.
        if (settings.UPSTREAM_REVIEW_PENDING || (owner && owner !== active) || (!owner && Object.keys(plugin.file_hashes ?? {}).length > 0)) {
            throw new AnkiProfileError('setup', owner, active)
        }
        if (!settings.ACTIVE_SETUP_PROFILE && !needsFormatSetup(settings, plugin.fields_dict)) {
            // Migrate existing installations on their first verified connection. Saving
            // via the normal queue also works inside an ongoing save or scan.
            settings.ACTIVE_SETUP_PROFILE = active
            void plugin.saveAllData().catch(error => {
                if (settings.ACTIVE_SETUP_PROFILE === active) delete settings.ACTIVE_SETUP_PROFILE
                showStatusNotice(uiDiagnostic(error, uiFor(settings)), uiFor(settings), 'error')
            })
        }
    }
    plugin.addCommand({ id: 'ankiconnect-first-run', name: uiFor(plugin.settings)('Quick Start', 'Быстрый старт'),
        callback: () => openSetup(plugin, withLock) })
    const openWhenReady = () => {
        if (!stopped() && !registeredCleanup.has(plugin) && needsFormatSetup(plugin.settings, plugin.fields_dict)) {
            openSetup(plugin, withLock)
        }
    }
    plugin.app.workspace.onLayoutReady(() => {
        if (migrationClosed && !migrationClosed.aborted) migrationClosed.addEventListener('abort', openWhenReady, { once: true })
        else openWhenReady()
    })
}

export function installFirstRunSetting(container: HTMLElement, plugin: MyPlugin, withLock: SetupLock, redraw: () => void): void {
    // Refresh visible deck and note-type controls after a new profile is saved.
    settingsRefresh.set(plugin, () => { if (container.isConnected) redraw() })
    const t = uiFor(plugin.settings)
    const status = container.createDiv({ cls: 'rudonium-connection-line setting-item' })
    status.createSpan({ cls: 'rudonium-connect-state', text: t('Checking Anki…', 'Проверяем подключение…'), attr: { role: 'status' } })
    status.createEl('button', { type: 'button', text: t('Quick Start', 'Быстрый старт') }).onclick = () => openSetup(plugin, withLock, redraw)
}

export function openSetup(plugin: MyPlugin, withLock: SetupLock, redraw?: () => void): void {
    const t = uiFor(plugin.settings)
    dismissProfileDialogs(plugin)
    open(plugin, t, (connection, draft, signal) => withLock(async () => {
        if (signal.aborted) return
        await verifyFirstConnection(connection, draft.deck, signal)
        await verifyStudyChoice(draft, connection, signal, t)
        if (draft.transferIds) {
            const actual = await checkedAnkiRead(connection.profile, signal, () => transferModelIds(signal))
            if (connection.names.some(name => draft.transferIds![name] !== actual[name])) {
                throw new ConnectionChanged('Model IDs changed. Check the connection again.',
                    'Изменились ID типов. Проверьте соединение ещё раз.')
            }
        }
        if (signal.aborted) return
        const { settings } = plugin
        if (settings.REQUIRE_ANKI_PROFILE && settings.EXPECTED_ANKI_PROFILE && settings.EXPECTED_ANKI_PROFILE !== connection.profile) {
            throw new AnkiProfileError('mismatch', settings.EXPECTED_ANKI_PROFILE, connection.profile)
        }
        const edited = draft.rules !== draft.originalRules
        const owner = setupOwner(settings)
        const choice = choicesFor(settings, connection.profile)
        const switching = !!owner && owner !== connection.profile
        if (draft.originalOwner !== owner || choice.deck !== draft.originalDeck ||
            ((edited || switching) && JSON.stringify(choice.rules) !== JSON.stringify(draft.originalRules))) {
            throw new Error(t('The setup changed while Quick Start was open. Close and reopen it to load the latest settings.',
                'Настройки изменились, пока был открыт быстрый старт. Закройте окно и откройте его снова.'))
        }
        const previousFields = plugin.fields_dict
        const previousTypes = plugin.note_types
        const previousDeck = settings.Defaults.Deck
        const previousStatus = settings.QUICK_START_STATUS
        const schemaChanged = !sameSchema({ names: Object.keys(previousFields), fields: previousFields }, connection)
        const updates: RuleSettings = switching || edited ? { ...draft.rules } : {}
        if (switching || schemaChanged || draft.transferIds) {
            Object.assign(updates, updatedChoices({ ...settings, ...updates }, connection.names, connection.fields))
        }
        // Validate the effective profile, including rules restored from the inactive list.
        const conflict = ruleSetProblem({ ...settings, ...updates }, t)
        if (conflict) throw new Error(conflict)
        // add_media/file_hashes are shortcuts for the currently active collection.
        // A different profile may have neither the media nor the records found before.
        const profilePatch: Partial<MyPlugin['settings']> = { ACTIVE_SETUP_PROFILE: connection.profile }
        if (switching) {
            const setups = { ...settings.ANKI_PROFILE_SETUPS, [owner]: structuredClone(choicesFor(settings, owner)) }
            delete setups[connection.profile]
            Object.assign(profilePatch, { ANKI_PROFILE_SETUPS: setups, PAGE_MODEL: choice.pageModel,
                BIDIRECTIONAL_FIELDS: choice.directions, FOLDER_DECKS: choice.folderDecks ?? {},
                FOLDER_DEFAULT_DECKS: choice.forceFolderDefaults })
        }
        // A held rule is a reversible setup decision, never a request to delete cards.
        const applyReviewedRules = edited ? await reviewRuleChanges(plugin, draft.checkedRules ?? draft.originalRules,
            { ...draft.originalRules, ...updates }, connection.fields, signal, connection.profile, switching) : undefined
        signal.throwIfAborted()
        const previousSettings = { ...settings }
        const previousMedia = plugin.added_media
        const previousHashes = plugin.file_hashes
        if (settings.UPSTREAM_REVIEW_PENDING) profilePatch.UPSTREAM_REVIEW_PENDING = false
        Object.assign(settings, profilePatch)
        if (switching) { plugin.added_media = []; plugin.file_hashes = {} }
        const restore = applyRuleSettings(settings, updates)
        plugin.fields_dict = connection.fields
        plugin.note_types = connection.names
        settings.Defaults.Deck = draft.deck
        settings.QUICK_START_STATUS = draft.dismissStartup ? 'dismissed' : 'complete'
        try { await plugin.saveAllData() } catch (error) {
            if (previousStatus === undefined) delete settings.QUICK_START_STATUS
            else settings.QUICK_START_STATUS = previousStatus
            restore()
            for (const key of Object.keys(profilePatch) as Array<keyof typeof profilePatch>) {
                if (Object.hasOwn(previousSettings, key)) Object.assign(settings, { [key]: previousSettings[key] })
                else delete settings[key]
            }
            plugin.added_media = previousMedia
            plugin.file_hashes = previousHashes
            plugin.fields_dict = previousFields
            plugin.note_types = previousTypes
            settings.Defaults.Deck = previousDeck
            throw error
        }
        try { await applyReviewedRules?.() }
        catch (error) { throw new SavedSetupWithPendingCards(uiDiagnostic(error, t)) }
        finally { (redraw ?? settingsRefresh.get(plugin))?.() }
    }))
}
