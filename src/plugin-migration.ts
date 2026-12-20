/*!
 * SPDX-License-Identifier: GPL-3.0-only
 * Rudonium Anki Toolkit, modified 2026-11-19. See NOTICE.md for component attribution and licenses.
 */
/**
 * Определяет наличие предыдущего плагина и предлагает перенести его настройки. Перед запуском
 * экспорта возможный второй писатель в то же хранилище должен быть учтён.
 */
import { files as fs, paths as path, hashes as crypto, fileErrorCode } from './desktop-io'
import type { DesktopFiles as FileSystem, DesktopPaths as PathTools, DesktopHashes as Crypto } from './desktop-io'
import { getLanguage, Modal, Notice } from 'obsidian'
import type { FileSystemAdapter, Plugin } from 'obsidian'
import { uiDiagnostic, uiFor } from './interface-language'
import type { UiText } from './interface-language'
import { installModalLayout } from './modal-layout'
import { addStatusIcon, showStatusNotice } from './status-notice'
import { setImageReceiptDirectory } from './export-image-replacement'
import { activeLegacyPlugins, hasActiveLegacyPlugin, legacyPluginName, previousRudoniumId, rudoniumPluginId, upstreamPluginId } from './plugin-identity'

const sources = [previousRudoniumId, upstreamPluginId] as const
type SourceId = typeof sources[number]
const pendingName = 'rudonium-migration-pending.json'
const readyName = 'rudonium-migration-complete.json'
const oldPendingName = 'rupos-migration-pending.json'
const oldReadyName = 'rupos-migration-complete.json'
const specialFiles = new Set(['data.json', 'fast-scan-index.json', 'last-export-report.json'])
const stateFile = /^(?:(?:pending-new-notes|export-operation-journal)\.json\.[01]|one-way-history\.json\.[a-f0-9]{32}\.[01]|bidirectional-sync\.json\.[a-f0-9]{32}\.(?:[01]|staged|journal\.(?:[01]|staged))|audit-repair-intent-[a-f0-9]{32}\.json)$/
const stateDirectories = /^(?:image-replacements|zip-transfer-packages|(?:zip-imports|id-marker-conversions)(?:\/[a-f0-9-]{36})?)$/
const nestedState = /^(?:image-replacements\/[a-f0-9]{64}\.json|zip-transfer-packages\/(?:[a-f0-9]{32}|archive-[a-f0-9]{64})\.json|zip-imports\/(?:pending\.json|receipts\.json|[a-f0-9-]{36}\/(?:transaction\.json|[0-9]+\.(?:before|after)))|id-marker-conversions\/[a-f0-9-]{36}\/(?:conversion\.json|Obsidian\.zip))$/
const pluginVersion = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/u
const digestPattern = /^[a-f0-9]{64}$/
type Entry = { path: string; hash: string }

type MigrationContext = {
    fs: FileSystem
    path: PathTools
    crypto: Crypto
    root: string
    config: string
    plugin: Plugin
    isStopped: () => boolean
    plugins: string
    destination: string
    observedSources: Set<SourceId>
    t: UiText
}

type MigrationPlan =
    | { kind: 'ready' }
    | { kind: 'legacy-enabled'; plugins: SourceId[] }
    | { kind: 'preview'; sourceId: SourceId; files: Entry[]; sourceLabel: string; interrupted: boolean }

type JsonObject = Record<string, unknown>
const object = (value: unknown): value is JsonObject => !!value && typeof value === 'object' && !Array.isArray(value)
const knownFile = (path: string) => specialFiles.has(path) || stateFile.test(path) || nestedState.test(path)
const missing = (error: unknown) => object(error) && error.code === 'ENOENT'

async function regularPath(fs: FileSystem, path: string): Promise<boolean> {
    try {
        if (!(await fs.promises.lstat(path)).isFile()) throw new Error('A migration file is not a regular file.')
        return true
    } catch (error) {
        if (missing(error)) return false
        throw error
    }
}

async function regularDirectory(fs: FileSystem, directory: string): Promise<boolean> {
    try {
        if (!(await fs.promises.lstat(directory)).isDirectory()) throw new Error('A migration folder is not a regular directory.')
        return true
    } catch (error) {
        if (missing(error)) return false
        throw error
    }
}

async function readJson(context: MigrationContext, target: string): Promise<unknown> {
    const relative = relativeChild(context.root, target, context.path).split(context.path.sep).join('/')
    if (!await regularPath(context.fs, target)) return undefined
    return JSON.parse(await context.plugin.app.vault.adapter.read(relative))
}

async function hashFile(context: MigrationContext, target: string): Promise<string> {
    const digest = context.crypto.createHash('sha256')
    for await (const data of context.fs.createReadStream(target)) digest.update(data)
    return digest.digest('hex')
}

function relativeChild(base: string, target: string, path: PathTools): string {
    const child = path.relative(base, target)
    if (!child || path.isAbsolute(child) || child.split(path.sep)[0] === '..') {
        throw new Error('A plugin path was found outside this vault.')
    }
    return child
}

function inside(base: string, relative: string, path: PathTools): string {
    const target = path.resolve(base, relative)
    relativeChild(base, target, path)
    return target
}

async function enabledSources(context: MigrationContext): Promise<SourceId[]> {
    const live = activeLegacyPlugins(context.plugin.app)
    const configured = await readJson(context, context.path.join(context.config, 'community-plugins.json'))
    if (configured === undefined) return live
    if (!Array.isArray(configured) || configured.some(id => typeof id !== 'string')) {
        throw new Error('The enabled community plugin list could not be verified.')
    }
    const enabled = new Set(live)
    for (const id of sources) {
        if (!enabled.has(id) && configured.includes(id) && await regularDirectory(context.fs, context.path.join(context.plugins, id))) enabled.add(id)
    }
    return sources.filter(id => enabled.has(id))
}

type SavedPlan = { sourceId: SourceId; files: Entry[] }
function readSavedPlan(value: unknown): SavedPlan | undefined {
    if (value === undefined) return undefined
    if (!object(value) || (value.version !== 1 && value.version !== 2) || !Array.isArray(value.files) || !value.files.length ||
        !value.files.every((row: unknown): row is Entry => object(row) && typeof row.path === 'string' && knownFile(row.path) &&
            typeof row.hash === 'string' && digestPattern.test(row.hash)) ||
        new Set(value.files.map(row => row.path)).size !== value.files.length ||
        !value.files.some(row => row.path === 'data.json')) throw new Error('The migration checkpoint is damaged.')
    const sourceId = value.version === 1 ? upstreamPluginId : value.sourceId
    if (sourceId !== previousRudoniumId && sourceId !== upstreamPluginId) throw new Error('Unknown migration source.')
    return { sourceId, files: value.files }
}

async function statePaths(context: MigrationContext, root: string): Promise<string[]> {
    const paths: string[] = []
    const visit = async (directory: string, prefix: string) => {
        for (const name of await context.fs.promises.readdir(directory)) {
            const relative = prefix + name
            const file = context.path.join(directory, name)
            if (knownFile(relative)) {
                if (!await regularPath(context.fs, file)) throw new Error('The list of plugin files changed.')
                paths.push(relative)
            } else if (stateDirectories.test(relative)) {
                if (!await regularDirectory(context.fs, file)) throw new Error('A state directory changed.')
                await visit(file, relative + '/')
            }
        }
    }
    await visit(root, '')
    return paths.sort()
}

function isLegacyData(value: unknown): value is JsonObject & { settings: JsonObject; 'File Hashes': JsonObject } {
    return object(value) && object(value.settings) &&
        object(value.settings.Syntax) && object(value.settings.Defaults) && object(value.settings.CUSTOM_REGEXPS) &&
        object(value.fields_dict) && Object.values(value.fields_dict).every(fields =>
            Array.isArray(fields) && fields.every(field => typeof field === 'string')) &&
        object(value['File Hashes']) && Object.values(value['File Hashes']).every(hash => typeof hash === 'string') &&
        Array.isArray(value['Added Media']) && value['Added Media'].every(name => typeof name === 'string')
}

async function inspectMigration(context: MigrationContext): Promise<MigrationPlan> {
    const { fs, path, destination } = context
    const enabled = await enabledSources(context)
    if (enabled.length) {
        for (const id of enabled) context.observedSources.add(id)
        return { kind: 'legacy-enabled', plugins: enabled }
    }
    const currentReady = await readJson(context, path.join(destination, readyName))
    const ready = currentReady === undefined ? await readJson(context, path.join(destination, oldReadyName)) : currentReady
    if (ready !== undefined) {
        if (!object(ready) || ready.version !== 1 || !['copied', 'fresh'].includes(String(ready.mode)) ||
            ready.mode === 'copied' && !await regularPath(fs, path.join(destination, 'data.json'))) {
            throw new Error('Could not verify the completed migration.')
        }
        // A completed transfer is authoritative even if cleanup stopped after publishing its marker.
        await retireMigrationFiles(context, ready, currentReady === undefined)
        return { kind: 'ready' }
    }

    const currentPlan = readSavedPlan(await readJson(context, path.join(destination, pendingName)))
    const oldPlan = readSavedPlan(await readJson(context, path.join(destination, oldPendingName)))
    if (currentPlan && oldPlan && JSON.stringify(currentPlan) !== JSON.stringify(oldPlan)) {
        throw new Error('The saved migration checkpoints describe different transfers.')
    }
    const saved = currentPlan ?? oldPlan
    if (!saved && await regularPath(fs, path.join(destination, 'data.json'))) return { kind: 'ready' }

    let sourceId: SourceId | undefined
    // When the user just disabled one exporter, its data takes precedence over an unused installation.
    const candidates = context.observedSources.size === 1 && context.observedSources.has(upstreamPluginId)
        ? [upstreamPluginId, previousRudoniumId] as const : sources
    for (const id of saved ? [saved.sourceId] : candidates) {
        const folder = path.join(context.plugins, id)
        if (!await regularDirectory(fs, folder)) continue
        const hasData = await regularPath(fs, path.join(folder, 'data.json'))
        if (id === previousRudoniumId) {
            const previousReady = await readJson(context, path.join(folder, oldReadyName))
            if (previousReady !== undefined && (!object(previousReady) || previousReady.version !== 1 ||
                !['copied', 'fresh'].includes(String(previousReady.mode)) || previousReady.mode === 'copied' && !hasData)) {
                throw new Error('The previous fork has an inconsistent migration checkpoint.')
            }
            if (previousReady === undefined && await regularPath(fs, path.join(folder, oldPendingName))) {
                throw new Error('Finish the interrupted migration in the previous version before upgrading.')
            }
            if (!hasData && object(previousReady) && previousReady.mode === 'fresh') {
                if ((await statePaths(context, folder)).length) throw new Error('Previous sync state exists without data.json.')
                break
            }
        }
        if (hasData) { sourceId = id; break }
        if ((await statePaths(context, folder)).length) throw new Error('Previous sync state exists without data.json.')
    }
    if (!sourceId) {
        if (saved) throw new Error('The selected source is missing during migration.')
        if ((await statePaths(context, destination)).length) throw new Error('Destination sync state exists without data.json.')
        return { kind: 'ready' }
    }
    const origin = path.join(context.plugins, sourceId)
    const data = await readJson(context, path.join(origin, 'data.json'))
    if (!isLegacyData(data)) throw new Error('Could not read the previous plugin settings.')
    const language = data.settings.INTERFACE_LANGUAGE
    if (language === 'ru' || language === 'en') context.t = uiFor({ INTERFACE_LANGUAGE: language })
    const files: Entry[] = []
    for (const relative of await statePaths(context, origin)) {
        files.push({ path: relative, hash: await hashFile(context, path.join(origin, relative)) })
    }
    if (saved && JSON.stringify(saved.files) !== JSON.stringify(files)) {
        throw new Error('The previous plugin files changed after migration began.')
    }
    const expected = new Map(files.map(entry => [entry.path, entry.hash] as const))
    for (const relative of await statePaths(context, destination)) {
        if (!saved || !expected.has(relative) || await hashFile(context, path.join(destination, relative)) !== expected.get(relative)) {
            throw new Error('A destination file does not belong to the same migration plan: ' + relative)
        }
    }

    let sourceLabel = legacyPluginName(sourceId)
    try {
        const manifest = await readJson(context, path.join(origin, 'manifest.json'))
        if (object(manifest) && manifest.id === sourceId) {
            if (typeof manifest.name === 'string' && manifest.name.trim() && manifest.name.length <= 100 &&
                !Array.from(manifest.name).some(char => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127)) sourceLabel = manifest.name.trim()
            if (typeof manifest.version === 'string' && manifest.version.length <= 80 && pluginVersion.test(manifest.version)) sourceLabel += ' ' + manifest.version
        }
    } catch {
        // Version information is optional and is never part of the transfer.
    }
    return { kind: 'preview', sourceId, sourceLabel, files, interrupted: saved !== undefined }
}

async function statePath(context: MigrationContext, root: string, relative: string, create: boolean): Promise<string> {
    if (!knownFile(relative) || await context.fs.promises.realpath(root) !== root) throw new Error('Invalid state path.')
    const parts = relative.split('/')
    let parent = root
    for (const part of parts.slice(0, -1)) {
        parent = context.path.join(parent, part)
        if (!await regularDirectory(context.fs, parent)) {
            if (!create) throw new Error('A source folder disappeared.')
            await context.fs.promises.mkdir(parent, { mode: 0o700 }).catch((error: unknown) => {
                if (!object(error) || error.code !== 'EEXIST') throw error
            })
            if (!await regularDirectory(context.fs, parent)) throw new Error('Invalid destination folder.')
        }
    }
    return context.path.join(parent, parts[parts.length - 1])
}

function checkMigrationActive(context: MigrationContext): void {
    if (context.isStopped() || hasActiveLegacyPlugin(context.plugin.app)) {
        throw new Error('Migration paused. Keep the previous plugins disabled and open the new plugin to resume.')
    }
}

async function publishExclusive(context: MigrationContext, target: string,
    prepare: (stage: string) => Promise<void>): Promise<void> {
    checkMigrationActive(context)
    const { fs, crypto } = context
    const staged = target + '.migration-stage-' + crypto.randomBytes(12).toString('hex')
    try {
        await prepare(staged)
        const handle = await fs.promises.open(staged, 'r+')
        try { await handle.sync() } finally { await handle.close() }
        checkMigrationActive(context)
        try { await fs.promises.link(staged, target) }
        catch (error) {
            if (!['ENOTSUP', 'EOPNOTSUPP', 'EPERM', 'ENOSYS'].includes(String(fileErrorCode(error)))) throw error
            await fs.promises.copyFile(staged, target, fs.constants.COPYFILE_EXCL)
        }
    } finally { await fs.promises.rm(staged, { force: true }).catch(() => {}) }
}

async function writeCheckpoint(context: MigrationContext, name: string, value: object): Promise<void> {
    const target = context.path.join(context.destination, name)
    const bytes = JSON.stringify(value)
    await publishExclusive(context, target, async stage => {
        await context.fs.promises.writeFile(stage, bytes, { flag: 'wx', mode: 0o600 })
    })
    if (await context.fs.promises.readFile(target, 'utf8') !== bytes) throw new Error('Incomplete migration checkpoint.')
}

async function retireMigrationFiles(context: MigrationContext, ready: JsonObject, upgrade = false): Promise<void> {
    // Cleanup is optional for read-only installations. Retain the old marker if the new one cannot be published.
    try {
        if (upgrade) await writeCheckpoint(context, readyName, ready)
        for (const name of [oldReadyName, oldPendingName, pendingName]) {
            checkMigrationActive(context)
            const file = context.path.join(context.destination, name)
            if (await regularPath(context.fs, file)) await context.fs.promises.unlink(file)
        }
    } catch (error) {
        console.warn('[Rudonium Anki Toolkit] Could not tidy completed migration files.', error)
    }
}

async function copyMigration(context: MigrationContext, expected: Extract<MigrationPlan, { kind: 'preview' }>,
    verified: (count: number) => void): Promise<void> {
    const actual = await inspectMigration(context)
    if (actual.kind !== 'preview' || actual.sourceId !== expected.sourceId || JSON.stringify(actual.files) !== JSON.stringify(expected.files)) {
        throw new Error('The migration plan changed. Check the old plugin and preview again.')
    }
    const { fs, path, destination } = context
    const origin = path.join(context.plugins, actual.sourceId)
    if (!actual.interrupted) await writeCheckpoint(context, pendingName,
        { version: 2, sourceId: actual.sourceId, files: actual.files })
    let count = 0
    for (const entry of actual.files) {
        const target = await statePath(context, destination, entry.path, true)
        if (!await regularPath(fs, target)) {
            const source = await statePath(context, origin, entry.path, false)
            if (!await regularPath(fs, source)) throw new Error('A migration source file is missing.')
            await publishExclusive(context, target, async stage => {
                await fs.promises.copyFile(source, stage, fs.constants.COPYFILE_EXCL)
                if (await hashFile(context, stage) !== entry.hash) throw new Error('The source changed after preview.')
            })
        }
        if (await hashFile(context, target) !== entry.hash) throw new Error('A migrated file could not be verified.')
        verified(++count)
    }
    const confirmed = await inspectMigration(context)
    if (confirmed.kind !== 'preview' || confirmed.sourceId !== actual.sourceId || JSON.stringify(confirmed.files) !== JSON.stringify(actual.files)) {
        throw new Error('The old plugin files changed during migration.')
    }
    for (const entry of actual.files) {
        if (!await regularPath(fs, await statePath(context, destination, entry.path, false))) throw new Error('A migrated file is missing.')
    }
    const completed = { version: 1, mode: 'copied', sourceId: actual.sourceId }
    await writeCheckpoint(context, readyName, completed)
    await retireMigrationFiles(context, completed)
}

async function migrationContext(plugin: Plugin, isStopped: () => boolean): Promise<MigrationContext> {
    const { app, manifest } = plugin
    const adapter = app.vault.adapter as Partial<FileSystemAdapter>
    if (typeof adapter.getBasePath !== 'function') {
        throw new Error('Migration requires a desktop file-system vault.')
    }
    const root = await fs.promises.realpath(adapter.getBasePath())
    const config = inside(root, app.vault.configDir, path)
    const plugins = path.join(config, 'plugins')
    const relative = manifest.dir ?? `${app.vault.configDir}/plugins/${rudoniumPluginId}`
    const destination = inside(root, relative, path)
    if (destination !== path.join(plugins, rudoniumPluginId) || await fs.promises.realpath(destination) !== destination ||
        await fs.promises.realpath(plugins) !== plugins) {
        throw new Error('The plugin directory cannot be verified for migration.')
    }
    setImageReceiptDirectory(app, relative)
    const t = uiFor({ INTERFACE_LANGUAGE: /^ru(?:-|$)/i.test(getLanguage()) ? 'ru' : 'en' })
    return { fs, path, crypto, root, config, plugins, plugin, isStopped, destination, observedSources: new Set(), t }
}

class MigrationModal extends Modal {
    busy = false
    private readonly abort = new AbortController()
    onClose(): void { this.abort.abort() }

    constructor(plugin: Plugin, private readonly context: MigrationContext,
        private readonly plan: Exclude<MigrationPlan, { kind: 'ready' }>,
        private readonly actions: { refresh: () => Promise<void>; finish: (closed: AbortSignal, importedUpstream: boolean) => Promise<void> }) {
        super(plugin.app)
    }

    private page = 0

    /** Replace the commands on each transition. Detached controls cannot restart an earlier step. */
    private screen(title: string, message: string, kind: 'status' | 'alert' | 'success' | 'resume' = 'status') {
        const { contentEl, titleEl } = this
        const current = ++this.page
        titleEl.setText(title)
        contentEl.empty()
        const row = contentEl.createDiv({ cls: kind === 'success' ? ['rudonium-status-row', 'rudonium-migration-summary'] : 'rudonium-migration-summary',
            attr: { role: kind === 'alert' ? 'alert' : 'status' } })
        if (kind === 'success') addStatusIcon(row, 'success')
        if (kind === 'resume') row.createEl('strong', { cls: 'rudonium-resume-title', text: this.context.t(
            'Migration paused. Verified files will be kept.', 'Перенос прерван. Проверенные файлы сохранятся.') })
        const status = row.createDiv({ text: message, cls: kind === 'alert' ? 'rudonium-text-error' : 'rudonium-status-text' })
        const footer = contentEl.createDiv({ cls: ['modal-button-container', 'rudonium-dialog-footer'] })
        const button = (label: string, run: () => void, primary = false, close = false) => {
            const item = footer.createEl('button', { text: label, cls: primary ? 'mod-cta' : undefined, attr: { type: 'button' } })
            if (close) item.setAttribute('data-rudonium-close-action', 'true')
            item.onclick = () => { if (!this.abort.signal.aborted && this.page === current && !item.disabled) run() }
            return item
        }
        return { status, footer, button }
    }

    onOpen(): void {
        const { context, plan } = this
        const { t } = context
        installModalLayout(this, t)
        if (plan.kind === 'legacy-enabled') {
            const names = plan.plugins.map(legacyPluginName).join(t(' and ', ' и '))
            const view = this.screen(t('Set up Rudonium', 'Настройка Rudonium'), t(
                `Turn off ${names} under Settings → Community plugins. Rudonium will continue automatically.`,
                `Отключите ${names} в разделе «Настройки → Сторонние плагины». Rudonium продолжит настройку автоматически.`))
            if (plan.plugins.includes(upstreamPluginId)) {
                const link = view.status.createEl('p').createEl('a', { text: t('Open Obsidian to Anki', 'Открыть Obsidian to Anki'),
                    attr: { href: 'obsidian://show-plugin?id=' + upstreamPluginId } })
                link.onclick = () => this.close()
            }
            view.button(t('Close', 'Закрыть'), () => this.close(), false, true)
            return
        }
        const source = plan.sourceLabel
        const view = this.screen(plan.interrupted
            ? t(`Resume copying settings from ${source}?`, `Продолжить копирование настроек из плагина ${source}?`)
            : t(`Copy settings from ${source}?`, `Скопировать настройки из плагина ${source}?`),
        t(`Rudonium will use the card syntax, field mappings and sync data saved by ${source}. Existing cards will keep their Anki IDs.`,
            `Rudonium сможет использовать синтаксис карточек, привязки полей и данные синхронизации, сохранённые в ${source}. У существующих карточек сохранятся ID Anki.`),
        plan.interrupted ? 'resume' : 'status')
        view.button(plan.interrupted ? t('Resume migration', 'Продолжить перенос') : t('Copy settings', 'Скопировать настройки'),
            () => { void this.applySettings(plan, true) }, true)
        if (!plan.interrupted) view.button(t('Start with defaults', 'Начать с настройками по умолчанию'), () => { void this.applySettings(plan, false) })
        else view.button(t('Close', 'Закрыть'), () => this.close(), false, true)
    }

    private async applySettings(plan: Extract<MigrationPlan, { kind: 'preview' }>, copy: boolean): Promise<void> {
        if (this.busy || this.abort.signal.aborted) return
        this.busy = true
        const { t } = this.context
        const title = t('Rudonium setup', 'Настройка Rudonium')
        const background = t('You can hide this window. Setup will continue.', 'Можно скрыть окно. Настройка продолжится.')
        const view = this.screen(title, t('Saving settings…', 'Сохраняем настройки…') + ' ' + background)
        view.button(t('Hide', 'Скрыть'), () => this.close(), false, true)
        let progress = ''
        let saved = false
        const result = copy ? t(`Settings copied from ${plan.sourceLabel}.`, `Настройки скопированы из ${plan.sourceLabel}.`)
            : t('The default settings have been selected.', 'Выбраны настройки по умолчанию.')
        try {
            if (copy) {
                await copyMigration(this.context, plan, count => {
                    progress = t(`Files verified: ${count} / ${plan.files.length}.`, `Подтверждено файлов: ${count} из ${plan.files.length}.`)
                    view.status.setText(progress + ' ' + background)
                })
            } else {
                const current = await inspectMigration(this.context)
                if (current.kind !== 'preview' || current.sourceId !== plan.sourceId || current.interrupted) throw new Error('The migration plan changed.')
                await writeCheckpoint(this.context, readyName, { version: 1, mode: 'fresh', sourceId: plan.sourceId })
            }
            saved = true
            view.status.setText(result + ' ' + t('Starting Rudonium…', 'Запускаем Rudonium…') + ' ' + background)
            await this.actions.finish(this.abort.signal, copy && plan.sourceId === upstreamPluginId)
            if (this.context.isStopped()) return
            if (this.abort.signal.aborted) showStatusNotice(result, t, 'success')
            else this.screen(title, result, 'success').button(t('Done', 'Готово'), () => this.close(), true, true).focus()
        } catch (error) {
            if (this.context.isStopped()) return
            console.error('[Rudonium Anki Toolkit] Migration error', error)
            const reason = error instanceof Error ? error.message : String(error)
            const message = [saved ? result : progress, saved ? t('Rudonium could not start.', 'Не удалось запустить Rudonium.')
                : t('Migration could not finish.', 'Перенос не завершён.'), reason].filter(Boolean).join(' ')
            if (this.abort.signal.aborted) showStatusNotice(message, t, 'error')
            else {
                const failed = this.screen(title, message, 'alert')
                failed.button(saved ? t('Start Rudonium', 'Запустить Rudonium') : t('Review transfer', 'Открыть перенос'),
                    () => { void this.actions.refresh().catch(problem => failed.status.setText(uiDiagnostic(problem, t))) }, true)
                failed.button(t('Close', 'Закрыть'), () => this.close(), false, true)
            }
        } finally { this.busy = false }
    }

}

export async function pauseForMigration(plugin: Plugin, start: (migrationClosed?: AbortSignal, importedUpstream?: boolean) => Promise<void>): Promise<boolean> {
    if (plugin.manifest.id !== rudoniumPluginId) return false
    let modal: MigrationModal | undefined
    let started = false
    let stopped = false
    let monitor: number | undefined
    const stopMonitoring = () => {
        if (monitor !== undefined) window.clearInterval(monitor)
        monitor = undefined
    }
    plugin.register(() => { stopped = true; stopMonitoring(); modal?.close() })
    try {
        const context = await migrationContext(plugin, () => stopped)
        if (stopped) return true
        const first = await inspectMigration(context)
        if (stopped) return true
        if (first.kind === 'ready') return false
        const finish = async (migrationClosed?: AbortSignal, importedUpstream = false) => {
            if (context.isStopped() || started) return
            checkMigrationActive(context)
            started = true
            try { await start(migrationClosed, importedUpstream); stopMonitoring(); migrationRibbon.remove(); if (!migrationClosed) modal?.close() }
            catch (error) { started = false; throw error }
        }
        let displayed: Exclude<MigrationPlan, { kind: 'ready' }> = first
        const review = (plan: Exclude<MigrationPlan, { kind: 'ready' }>) => {
            if (stopped || started) return
            displayed = plan
            if (plan.kind === 'legacy-enabled' && monitor === undefined) {
                monitor = window.setInterval(() => {
                    if (!modal?.busy) void refresh(true).catch(error => { stopMonitoring(); report(error) })
                }, 1000)
            } else if (plan.kind === 'preview') stopMonitoring()
            modal?.close()
            const current: MigrationModal = new MigrationModal(plugin, context, plan, {
                finish, refresh: () => refresh(false, current),
            })
            modal = current
            current.open()
        }
        let refreshing = false
        const refresh = async (automatic = false, requester?: MigrationModal) => {
            if (context.isStopped() || started || refreshing) return
            const original = modal
            refreshing = true
            try {
                const next = await inspectMigration(context)
                if (context.isStopped() || started || modal !== original || modal?.busy && modal !== requester) return
                if (next.kind === 'ready') await finish()
                else if (!automatic || next.kind !== 'legacy-enabled' || displayed.kind !== 'legacy-enabled' ||
                    next.plugins.join() !== displayed.plugins.join()) review(next)
            } finally { refreshing = false }
        }
        const report = (error: unknown) => {
            if (stopped) return
            console.error('[Rudonium Anki Toolkit] Migration error', error)
            new Notice(context.t('Could not check migration. Review the source plugin files and try again from the Rudonium ribbon button.',
                'Не удалось проверить перенос. Проверьте файлы прежнего плагина и повторите попытку через кнопку Rudonium на боковой панели.'))
        }
        const reopen = async () => { if (!modal?.busy) await refresh().catch(report) }
        const migrationRibbon = plugin.addRibbonIcon('arrow-right-left', context.t('Switch to Rudonium', 'Перейти на Rudonium'), reopen)
        migrationRibbon.classList.add('rudonium-ribbon-action', 'rudonium-migration-ribbon')
        plugin.addCommand({ id: 'review-legacy-migration', name: context.t('Review migration', 'Проверить перенос настроек'),
            checkCallback: checking => {
                if (context.isStopped() || started || modal?.busy) return false
                if (!checking) void reopen()
                return true
            } })
        review(first)
    } catch (error) {
        if (stopped) return true
        console.error('[Rudonium Anki Toolkit] Could not verify migration', error)
        const message = error instanceof Error ? error.message : String(error)
        new Notice('Rudonium Anki Toolkit: Could not verify plugin files for migration. / Не удалось проверить файлы для переноса. ' + message, 12000)
    }
    return true
}
