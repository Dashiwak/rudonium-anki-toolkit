/**
 * Главная вкладка настроек Obsidian. Порядок вызовов для групп определяет их положение, а
 * содержимое большинства разделов строится в профильных модулях.
 */
import { installAudioSettings } from './audio-settings'
import { installCommandSettings, invokeRudoniumAction } from './command-preferences'
import { installModalLayout } from './modal-layout'
import { readSyncProfiles } from './sync-profiles'
import { uiDiagnostic, uiFor } from './interface-language'
import { bindSyntaxEdit, installCardLifecycleSettings, isLifecycleSyntax } from './card-lifecycle-settings'
import { clearSettingsFilter, createSettingsGroup, finalizeSettingsLayout, saveSettingsLayout, renderSettingsGroup, installPaneTabs, paneTabNames, type PaneTab } from './settings-layout'
import { installSettingsHelp, installInterfaceLanguage, installProjectInfo, legacySettingLabel, legacySettingDescription } from './interface-settings-ui'
import { installSyncResultSettings } from './sync-result-settings'
import { installNoteTypeRules } from './note-type-rule-ui'
import { installFolderTagSettings, installIgnoredFilesSetting } from './settings-search'
import { installNoteTypeRefresh } from './note-type-refresh'
import { clearFastScanCache, previewVaultExport, savePluginDataInOrder, showPendingCreations, withFastScanReadLock } from './fast-scan'
import { installEditorSettings, installIdMarkerSettings } from './id-tools-settings-ui'
import { openIdMarkerConversion } from './id-marker-conversion-ui'
import { openPageIdBulk } from './page-id-bulk-ui'
import { refreshEditorCardWarnings } from './editor-card-warnings'
import { refreshEditorIdFolding } from './editor-id-folding'
import { bulkSkipLabel, conflictSettingLabel, issueSettingLabel, recordIssueKinds } from './sync-outcome'
import { installBidirectionalSettings, installSkipIssueSettings, installSyncHistorySetting } from './bidirectional-field-settings'
import { installFirstRunSetting, openSetup } from './first-connection'
import { studyRule } from './study-rules'
import { needsFormatSetup } from './note-type-rules'
import { installZipImportSettings } from './zip-import-ui'
import { installImageOptimizationSettings } from './image-optimization-ui'
import { startSyncAudit } from './sync-audit-ui'
import { installDefaultDeckSetting } from './default-deck-setting'
import { installAnkiProfileSettings } from './anki-profile-ui'
import { installSyncProfileSettings } from './sync-profiles-ui'
import { installDeckRoutingSettings } from './deck-routes-ui'
import { openCacheOptimization } from './cache-optimization-ui'
import type RudoniumAnkiPlugin from '../main'
import type { App, SettingDefinitionItem } from 'obsidian'
import { PluginSettingTab, Setting, Notice, Modal, setIcon } from 'obsidian'

declare const RUDONIUM_BUILD_VERSION: string

const defaultDescs: Readonly<Record<string, string>> = {
	"Tag": "The tag that the plugin automatically adds to any generated cards.",
	"Deck": "The deck the plugin adds cards to if TARGET DECK is not specified in the file.",
	"Scheduling Interval": "The time, in minutes, between automatic scans of the vault. Set this to 0 to disable automatic scanning.",
	"Add File Link": "Append a link to the file that generated the flashcard on the field specified in the table.",
	"Add Context": "Append 'context' for the card, in the form of path > heading > heading etc, to the field specified in the table.",
	"CurlyCloze": "Convert {cloze deletions} -> {{c1::cloze deletions}} on note types that have a 'Cloze' in their name.",
	"CurlyCloze - Highlights to Clozes": "Convert ==highlights== -> {highlights} to be processed by CurlyCloze.",
	"ID Comments": "Wrap note IDs in a HTML comment.",
	"Add Date to Anki IDs": "Place the local date after each confirmed Anki ID and before your annotations. Existing dates are kept.",
	"Add Obsidian Tags": "Interpret #tags in the fields of a note as Anki tags, removing them from the note text in Anki."
}


let settingsHintId = 0

interface SettingsSection {
    tab?: PaneTab
    name: string
    aliases: string[]
    mount: (parent: HTMLElement, title: string) => void
}

export class SettingsTab extends PluginSettingTab {
    private readonly rudonium: RudoniumAnkiPlugin
    private scanInterval?: number
    private unloaded = false
    private offeredQuickStart = false
    private settingsVisit = 0
    private unmountModeSettings?: () => void
    private unmountIssueSettings?: () => void
    private unmountResults?: () => void
    private dialog?: Modal

    private get pane(): HTMLElement { return this.dialog?.contentEl ?? this.containerEl }

    constructor(app: App, plugin: RudoniumAnkiPlugin) {
        super(app, plugin)
        this.rudonium = plugin
        this.setScanInterval(plugin.settings.Defaults?.['Scheduling Interval'] ?? 0)
        plugin.register(() => {
            this.unloaded = true
            this.dialog?.close()
            this.setScanInterval(0)
        })
    }

    private setScanInterval(minutes: number): void {
        if (this.scanInterval !== undefined) window.clearInterval(this.scanInterval)
        this.scanInterval = undefined
        if (!this.unloaded && Number.isFinite(minutes) && minutes > 0) {
            this.scanInterval = window.setInterval(() => {
                void this.rudonium.scanVault('scheduled').catch(error => {
                    new Notice(uiDiagnostic(error, uiFor(this.rudonium.settings)))
                })
            }, minutes * 60_000)
        }
    }

    setup_syntax(containerEl = this.containerEl): void {
        const plugin = this.rudonium
        const t = uiFor(plugin.settings)
        const body = createSettingsGroup(containerEl, plugin, 'syntax', t('Syntax and Cloze', 'Синтаксис и Cloze'))
        if (Object.values(plugin.settings.CUSTOM_REGEXPS ?? {}).some(expr => studyRule(expr)?.kind === 'cloze')) {
            const legacy = body.createEl('details')
            legacy.createEl('summary', { text: t('Cloze in legacy formats', 'Пропуски в прежних форматах') })
            legacy.createEl('p', { cls: 'setting-item-description', text: t('Change shortcuts for new cards in Markdown rules.',
                'Сокращения для новых карточек меняются в правилах Markdown.') })
            this.setup_defaults(legacy, 'syntax')
        } else this.setup_defaults(body, 'syntax')
        for (const key of Object.keys(plugin.settings.Syntax)) {
            if (isLifecycleSyntax(key)) continue
            new Setting(body).setName(legacySettingLabel(key, t))
                .addText(text => bindSyntaxEdit(text, plugin, key))
        }
    }

    setup_defaults(body = this.pane, section: 'fields' | 'syntax' | 'id' | 'timer' = 'timer'): void {
        const plugin = this.rudonium
        const t = uiFor(plugin.settings)
        const defaults: Record<string, string | number | boolean> = plugin.settings.Defaults
        // Fill keys introduced after older vault settings were saved.
        defaults['Add Context'] ??= false
        defaults['Scheduling Interval'] ??= 0
        defaults['CurlyCloze - Highlights to Clozes'] ??= false
        defaults['Add Date to Anki IDs'] ??= false
        defaults['Add Obsidian Tags'] ??= false
        for (const [key, value] of Object.entries(defaults)) {
            if (key === 'Deck' || key === 'Regex') continue
            const target = key === 'Scheduling Interval' ? 'timer' : key.startsWith('CurlyCloze') ? 'syntax'
                : key === 'ID Comments' || key === 'Add Date to Anki IDs' ? 'id' : 'fields'
            if (section !== target) continue
            const row = new Setting(body).setName(target === 'timer' ? t('Automatic sync', 'Автоматический запуск') : legacySettingLabel(key, t))
                .setDesc(legacySettingDescription(key, defaultDescs[key] ?? '', t))
            let edit = 0
            const save = async (next: string | number | boolean, resetControl: () => void): Promise<void> => {
                const request = ++edit
                try {
                    await savePluginDataInOrder(plugin, async () => {
                        const current = plugin.settings.Defaults
                        await plugin.saveData({
                            settings: { ...plugin.settings, Defaults: { ...current, [key]: next } },
                            'Added Media': plugin.added_media, 'File Hashes': plugin.file_hashes, fields_dict: plugin.fields_dict,
                        })
                        current[key] = next
                        if (key === 'Scheduling Interval' && typeof next === 'number') this.setScanInterval(next)
                    })
                } catch (error) {
                    if (request === edit) resetControl()
                    new Notice(uiDiagnostic(error, t))
                }
            }
            const currentValue = (): unknown => plugin.settings.Defaults[key]
            if (typeof value === 'string') row.addText(text => text.setValue(value).onChange(next => {
                void save(next, () => {
                    const stored = currentValue()
                    text.setValue(typeof stored === 'string' ? stored : value)
                })
            }))
            else if (typeof value === 'boolean') row.addToggle(toggle => toggle.setValue(value).onChange(next => {
                void save(next, () => {
                    const stored = currentValue()
                    toggle.setValue(typeof stored === 'boolean' ? stored : value)
                })
            }))
            else if (typeof value === 'number') row.addDropdown(control => {
                control.addOption('0', t('Off', 'Выключен'))
                const minutes = Array.from({ length: 72 }, (_, index) => (index + 1) * 5)
                if (value > 0 && !minutes.includes(value)) minutes.push(value)
                for (const n of minutes.sort((a, b) => a - b)) control.addOption(String(n), t(`Every ${n} min`, `Каждые ${n} мин`))
                control.setValue(String(value)).onChange(next => {
                    void save(Number(next), () => { control.setValue(String(currentValue())) })
                })
            })
        }
    }

    setup_connection(containerEl = this.pane): void {
        const plugin = this.rudonium
        const connectionBody = containerEl
        installFirstRunSetting(connectionBody, plugin, task => withFastScanReadLock(plugin, task), () => this.redraw())
        if (!this.offeredQuickStart && needsFormatSetup(plugin.settings, plugin.fields_dict)) {
            // Search can render a setting outside this tab. Wait for the actual tab to be mounted.
            const visit = this.settingsVisit
            this.pane.ownerDocument?.defaultView?.requestAnimationFrame(() => {
                if (visit !== this.settingsVisit || this.unloaded || this.offeredQuickStart || !this.pane.isConnected ||
                    !this.pane.contains(connectionBody) || !this.pane.getClientRects().length) return
                this.offeredQuickStart = true
                if (needsFormatSetup(plugin.settings, plugin.fields_dict)) {
                    openSetup(plugin, task => withFastScanReadLock(plugin, task), () => this.redraw())
                }
            })
        }
    }

    private setupHome(body: HTMLElement): void {
        const plugin = this.rudonium
        const t = uiFor(plugin.settings)
        this.setup_connection(body)
        const state = body.querySelector<HTMLElement>('.rudonium-connect-state')
        installAnkiProfileSettings(body, plugin, {
            connected: () => {
                if (!body.isConnected || this.unloaded) return
                this.redraw()
                plugin.openProfileSetup?.()
            },
            // The deck lookup already verifies both the active profile and any saved vault binding.
            mountDeck: (report, refreshProfiles) => installDefaultDeckSetting(body, plugin, (name, error) => {
                if (!state || !body.isConnected) return
                report(name, error)
                state.classList.toggle('is-connected', !!name)
                const label = name ? t('Connected to Anki', 'Подключено к Anki')
                    : t('Check the Anki connection', 'Проверьте подключение к Anki')
                state.empty()
                setIcon(state.createSpan(), name ? 'check-circle' : 'alert-circle')
                state.createSpan({ text: label })
                if (error) state.setAttribute('title', uiDiagnostic(error, t))
                else state.removeAttribute('title')
            }, () => this.updateSummary(), refreshProfiles),
        })
    }

    private updateSummary(): void {
        const { settings } = this.rudonium
        const t = uiFor(settings)
        const { activeId, profiles } = readSyncProfiles(settings)
        const scope = !activeId ? t('Entire vault', 'Всё хранилище')
            : profiles.find(item => item.id === activeId)?.name ?? t('Unavailable profile', 'Недоступный профиль')
        const deck = settings.Defaults.Deck || '—'
        const audit = t('Deck ' + deck + ' · read only', 'Колода ' + deck + ' · без внесения изменений')
        for (const [field, value] of Object.entries({ scope, audit })) {
            for (const element of Array.from(this.pane.querySelectorAll<HTMLElement>('[data-rudonium-value="' + field + '"]'))) {
                if (element.textContent !== value) element.setText(value)
            }
        }
    }

    private syncIcon(row: HTMLElement, icon: string, group = false): void {
        const glyph = row.createSpan({ cls: 'rudonium-sync-glyph', attr: { 'aria-hidden': 'true' } })
        setIcon(glyph, icon)
        if (group) {
            row.classList.add('rudonium-sync-summary')
            setIcon(row.createSpan({ cls: 'rudonium-sync-chevron', attr: { 'aria-hidden': 'true' } }), 'chevron-right')
        }
    }

    private setupSyncActions(body: HTMLElement): void {
        const plugin = this.rudonium
        const t = uiFor(plugin.settings)
        const actions = body.createDiv({ cls: 'rudonium-sync-actions setting-item' })
        actions.createEl('button', { type: 'button', text: t('Preview', 'Предпросмотр') }).onclick = () => {
            void previewVaultExport(plugin).catch(error => { new Notice(uiDiagnostic(error, t)) })
        }
        actions.createEl('button', { type: 'button', cls: 'mod-cta', text: t('Synchronize', 'Синхронизировать') }).onclick = () => {
            void plugin.scanVault().catch((error: unknown) => { new Notice(uiDiagnostic(error, t)) })
        }
    }

    private setupIdMarkers(containerEl: HTMLElement): void {
        const plugin = this.rudonium
        installIdMarkerSettings(containerEl, plugin, {
            toComment: () => openIdMarkerConversion(plugin, 'to-comment'),
            toPlain: () => openIdMarkerConversion(plugin, 'to-plain'),
            moveVaultPages: () => openPageIdBulk(plugin),
            defaults: body => this.setup_defaults(body, 'id'),
            separateEditor: true,
        })
    }

    private toolGroup(el: HTMLElement, id: string, title: string, icon: string): HTMLElement {
        const body = createSettingsGroup(el, this.rudonium, id, title)
        const summary = body.parentElement?.querySelector('summary')
        if (summary) {
            summary.classList.add('rudonium-tool-summary')
            const glyph = summary.createSpan()
            setIcon(glyph, icon)
            summary.prepend(glyph)
            setIcon(summary.createSpan(), 'chevron-right')
        }
        return body
    }

    private tool(el: HTMLElement, title: string, icon: string, command: string): void {
        const row = el.createEl('button', { type: 'button', cls: 'rudonium-tool-link setting-item' })
        setIcon(row.createSpan(), icon)
        row.createSpan({ text: title })
        setIcon(row.createSpan(), 'chevron-right')
        row.onclick = () => invokeRudoniumAction(this.rudonium, command)
    }

    private setupMaintenance(el: HTMLElement, title: string): void {
        const plugin = this.rudonium
        const t = uiFor(plugin.settings)
        new Setting(el).setName(title).setHeading()
        const images = t('Image Optimization', 'Оптимизация изображений')
        const imageBody = this.toolGroup(el, 'image-optimization', images, 'image')
        installImageOptimizationSettings(imageBody, plugin)
        imageBody.querySelector('.setting-item-heading')?.remove()
        const body = this.toolGroup(el, 'actions', t('Cache and rescan', 'Кеш и повторная проверка'), 'database')
        const clear = async (kind: 'media' | 'files'): Promise<void> => {
            try { await clearFastScanCache(plugin, kind) }
            catch (error) { new Notice(uiDiagnostic(error, t)) }
        }
        new Setting(body).setName(t('Optimize cache', 'Оптимизировать кеш'))
            .setDesc(t('Review stale entries and keep the current file index.', 'Удаляет лишние записи, сохраняя индекс существующих заметок.'))
            .addButton(button => button.setButtonText(t('Check cache', 'Проверить кеш')).onClick(() => openCacheOptimization(plugin)))
        new Setting(body).setName(t('Clear media cache', 'Очистить кеш вложений'))
            .setDesc(t('Clear the cached list of media sent to Anki.', 'Удаляет из кеша список ранее отправленных вложений.'))
            .addButton(button => button.setButtonText(t('Clear', 'Очистить')).onClick(() => clear('media')))
        new Setting(body).setName(t('Clear file cache', 'Очистить кеш проверки файлов'))
            .setDesc(t('The next sync rechecks all files in scope.', 'При следующей синхронизации все выбранные файлы будут проверены заново.'))
            .addButton(button => button.setButtonText(t('Clear', 'Очистить')).onClick(() => clear('files')))
        this.tool(body, t('Check folder after cloud sync', 'Проверить папку после облачной синхронизации'), 'cloud', 'anki-check-cloud-folder')
        this.tool(body, t('Full rescan and sync', 'Полностью перепроверить и синхронизировать хранилище'), 'refresh-cw', 'anki-scan-vault-full')
    }

    private sections(): SettingsSection[] {
        const plugin = this.rudonium
        const t = uiFor(plugin.settings)
        const section = (tab: PaneTab, en: string, ru: string, aliases: string[], mount: SettingsSection['mount']): SettingsSection =>
            ({ tab, name: t(en, ru), aliases, mount })
        const defaults = (...keys: string[]) => keys.map(key => legacySettingLabel(key, t))
        return [
            { name: t('Rudonium help', 'Помощь по Rudonium'), aliases: ['GitFlic'], mount: el => {
                el.classList.add('rudonium-pane-header')
                installSettingsHelp(el, plugin, this.pane)
                installPaneTabs(el, this.pane, plugin, t)
            } },
            section('home', 'Anki Connection', 'Подключение к Anki',
                ['AnkiConnect', t('Quick Start', 'Быстрый старт'), t('Anki profile', 'Профиль Anki'),
                    t('Pin profile to this vault', 'Закрепить профиль за хранилищем'), ...defaults('Deck')], el => this.setupHome(el)),
            section('cards', 'Note type rules', 'Правила типов записей',
                [t('Regular expressions', 'Регулярные выражения'), t('Refresh note types', 'Обновить типы записей')], el => {
                    installNoteTypeRules(el, plugin)
                    installNoteTypeRefresh(el, el, plugin, () => this.redraw())
                }),
            section('cards', 'Fields, links and tags', 'Поля, ссылки и теги',
                [t('Defaults', 'Параметры по умолчанию'), t('Folder tags', 'Теги папок'),
                    ...defaults('Tag', 'Add File Link', 'Add Context', 'Add Obsidian Tags')], (el, title) => {
                    const body = createSettingsGroup(el, plugin, 'defaults', title)
                    this.setup_defaults(body, 'fields')
                    installFolderTagSettings(body, plugin, 'FOLDER_TAGS')
                }),
            section('cards', 'Syntax and Cloze', 'Синтаксис и Cloze', [t('Syntax Settings', 'Синтаксис карточек'),
                ...defaults('CurlyCloze', 'CurlyCloze - Highlights to Clozes'),
                ...Object.keys(plugin.settings.Syntax ?? {}).filter(key => !isLifecycleSyntax(key)).map(key => legacySettingLabel(key, t))],
                el => this.setup_syntax(el)),
            section('cards', 'Anki ID Markers', 'Маркеры ID Anki', defaults('ID Comments', 'Add Date to Anki IDs'), el => this.setupIdMarkers(el)),
            section('cards', 'Card suspension, deletion and shared fields', 'Приостановка, удаление и общие поля',
                ['SUSPEND', 'DELETE', 'FROZEN'], el => installCardLifecycleSettings(el, plugin)),
            section('sync', 'Bidirectional sync', 'Двусторонняя синхронизация',
                [t('Sync settings', 'Настройки синхронизации'), t('Mode and scheduling', 'Режим и запуск'),
                    t('Preview every sync', 'Предпросмотр при каждом запуске'), t('Automatic sync', 'Автоматический запуск'),
                    conflictSettingLabel(t), ...defaults('Scheduling Interval')], el => {
                    el.classList.add('rudonium-mode-panel', 'rudonium-compact-panel')
                    this.unmountModeSettings?.()
                    this.unmountModeSettings = installBidirectionalSettings(el, plugin, {
                        interval: body => this.setup_defaults(body, 'timer'), refresh: () => this.updateSummary(),
                    })
                    const first = el.querySelector<HTMLElement>('.rudonium-sync-mode')
                    if (first) this.syncIcon(first, 'arrow-left-right')
                }),
            section('sync', 'Sync scope', 'Область синхронизации',
                [t('Synchronize', 'Синхронизировать'), t('Preview export', 'Предпросмотр экспорта'),
                    t('Folder profile', 'Профиль папок'), t('File exclusion patterns', 'Шаблоны исключения файлов'),
                    t('Deck assignments', 'Назначение колод')], (el, title) => {
                    const body = renderSettingsGroup(el, plugin, 'sync-scope', title, panel => {
                        installSyncProfileSettings(panel, plugin, () => this.updateSummary())
                        installIgnoredFilesSetting(panel, plugin)
                        installDeckRoutingSettings(panel, plugin)
                    })
                    const summary = body.parentElement?.querySelector('summary')
                    if (summary) {
                        summary.createSpan({ cls: 'rudonium-group-value', attr: { 'data-rudonium-value': 'scope' } })
                        this.syncIcon(summary, 'folder', true)
                    }
                    this.setupSyncActions(el)
                    this.updateSummary()
                }),
            section('sync', 'Audio attachments', 'Аудиовложения', ['Audio', 'MP3', 'OGG', 'Opus', 'Аудио', 'Звук'], (el, title) => {
                const body = createSettingsGroup(el, plugin, 'sync-audio', title)
                const summary = body.parentElement?.querySelector('summary')
                if (summary) this.syncIcon(summary, 'music', true)
                installAudioSettings(body, plugin)
            }),
            section('sync', 'Sync audit', 'Аудит синхронизации', [t('Check deck', 'Сверка с Anki')], (el, title) => {
                const audit = new Setting(el).setName(title).addButton(button => button
                    .setButtonText(t('Run audit', 'Провести аудит')).onClick(() => startSyncAudit(plugin)))
                audit.settingEl.classList.add('rudonium-audit-action')
                this.syncIcon(audit.settingEl, 'clipboard-check')
                audit.descEl.setAttribute('data-rudonium-value', 'audit')
                this.updateSummary()
            }),
            section('sync', 'Error handling', 'Обработка ошибок',
                [t('Sync errors', 'Ошибки синхронизации'), bulkSkipLabel(t), ...recordIssueKinds.map(kind => issueSettingLabel(kind, t))], el => {
                    this.unmountIssueSettings?.()
                    this.unmountIssueSettings = installSkipIssueSettings(el, plugin, true)
                    const summary = el.querySelector('summary')
                    if (summary) this.syncIcon(summary, 'alert-triangle', true)
                }),
            section('sync', 'Logs and reports', 'Журналы и отчёты',
                [t('Export journal', 'Журнал экспорта'), t('Sync reports', 'Отчёты синхронизации'),
                    t('Last report', 'Последний отчёт'), t('Change history', 'Журнал изменений')], (el, title) => {
                    const body = createSettingsGroup(el, plugin, 'sync-reports', title)
                    const summary = body.parentElement?.querySelector('summary')
                    if (summary) this.syncIcon(summary, 'history', true)
                    body.classList.add('rudonium-compact-panel')
                    installSyncHistorySetting(body, plugin)
                    this.compactHints(body)
                    this.tool(body, t('Last report', 'Последний отчёт'), 'file-text', 'anki-last-export-report')
                    this.tool(body, t('Export journal', 'Журнал экспорта'), 'notebook', 'anki-export-operation-journal')
                }),
            section('tools', 'Archives and transfer', 'Архивы и перенос', ['ZIP', t('Backups', 'Резервные копии'),
                t('Migrate card files', 'Перенос карточек из файлов')], (el, title) => {
                    new Setting(el).setName(title).setHeading()
                    const backups = this.toolGroup(el, 'backup', t('Backups', 'Резервные копии'), 'archive')
                    const archive = this.toolGroup(el, 'archives-transfer', t('Create and import ZIP', 'Создание и импорт ZIP'), 'file-archive')
                    installZipImportSettings(archive, plugin, backups)
                    this.tool(el, t('Migrate card files', 'Перенос карточек из файлов'), 'files', 'migrate-page-cards')
                }),
            section('tools', 'Checks and recovery', 'Проверка и восстановление', [t('Missing IDs', 'Карточки без ID'),
                t('Duplicate IDs', 'Дубликаты ID'), t('Incomplete actions', 'Незавершённые операции')], (el, title) => {
                    new Setting(el).setName(title).setHeading()
                    this.tool(el, t('Duplicate Anki IDs', 'Дубликаты ID Anki'), 'copy', 'anki-review-duplicate-ids')
                    this.tool(el, t('Cards without IDs', 'Карточки без ID'), 'search', 'check-cards-without-id')
                    const body = this.toolGroup(el, 'recovery', t('Incomplete actions', 'Незавершённые операции'), 'history')
                    new Setting(body).setName(t('Interrupted note creation', 'Незавершённое создание записей'))
                        .addButton(button => button.setButtonText(t('Check notes', 'Проверить записи')).onClick(() => showPendingCreations(plugin)))
                    this.tool(body, t('Resume note format changes', 'Продолжить изменение формата карточек'), 'file-pen', 'resume-note-format-changes')
                }),
            section('tools', 'Maintenance', 'Обслуживание',
                [t('Image optimization', 'Оптимизация изображений'), t('File cache', 'Кеш проверки файлов'),
                    t('Media', 'Вложения'), t('Cloud', 'Облако')], (el, title) => this.setupMaintenance(el, title)),
            section('interface', 'Interface', 'Интерфейс', [t('Language', 'Язык'), t('Commands', 'Команды')], el => {
                el.classList.add('rudonium-compact-panel')
                installInterfaceLanguage(el, plugin, () => this.redraw(), this.pane)
                installCommandSettings(el, plugin)
            }),
            section('interface', 'Notifications', 'Уведомления', [t('Automatically close sync results', 'Закрывать итог синхронизации автоматически'),
                t('Display time (seconds)', 'Время показа (секунды)')], (el, title) => {
                    el.classList.add('rudonium-compact-panel')
                    new Setting(el).setName(title).setHeading()
                    this.unmountResults?.()
                    this.unmountResults = installSyncResultSettings(el, plugin, true)
                }),
            section('interface', 'Editor', 'Редактор', ['Live Preview', t('Warnings', 'Предупреждения')], (el, title) => {
                el.classList.add('rudonium-compact-panel')
                new Setting(el).setName(title).setHeading()
                installEditorSettings(el, plugin, {
                    foldingChanged: () => refreshEditorIdFolding(plugin),
                    warningsChanged: () => refreshEditorCardWarnings(plugin),
                })
            }),
            section('interface', 'About the plugin', 'О плагине', ['GitFlic', 'GPLv3', t('Version', 'Версия')], (el, title) => {
                const info = createSettingsGroup(el, plugin, 'plugin-info', title)
                installProjectInfo(info, plugin, RUDONIUM_BUILD_VERSION)
            }),
        ]
    }

    private compactHints(panel: HTMLElement): void {
        const t = uiFor(this.rudonium.settings)
        for (const row of Array.from(panel.querySelectorAll<HTMLElement>(':scope > .setting-item:not(.rudonium-command-mode)'))) {
            const name = row.querySelector<HTMLElement>('.setting-item-name')
            const description = row.querySelector<HTMLElement>('.setting-item-description')
            if (!name || !description?.textContent?.trim() || description.childElementCount) continue
            const label = name.textContent ?? ''
            description.classList.add('rudonium-hint')
            if (!description.id) description.id = 'rudonium-settings-hint-' + (++settingsHintId)
            const hint = name.createEl('button', { type: 'button', cls: 'clickable-icon rudonium-show-hint',
                attr: { 'aria-label': t('Details for ', 'Пояснение к настройке «') + label + t('', '»'),
                    'aria-expanded': 'false', 'aria-controls': description.id } })
            setIcon(hint, 'info')
            hint.onclick = () => {
                const expanded = row.classList.toggle('rudonium-show-description')
                hint.setAttribute('aria-expanded', String(expanded))
            }
        }
    }

    private mountSection(el: HTMLElement, section: SettingsSection): void {
        finalizeSettingsLayout(this.pane, this.rudonium)
        el.empty()
        el.classList.add('rudonium-settings-section')
        if (section.tab) {
            el.setAttribute('data-rudonium-tab', section.tab)
            el.setAttribute('data-rudonium-tab-name', paneTabNames(uiFor(this.rudonium.settings))[section.tab])
            el.setAttribute('data-rudonium-search-title', section.name)
            el.setAttribute('data-rudonium-search-aliases', section.aliases.join(' '))
        }
        section.mount(el, section.name)
        // Identify wide fields once per mount, leaving toggles at their intrinsic width.
        if (section.tab === 'sync' || section.tab === 'interface') {
            for (const field of Array.from(el.querySelectorAll('select, input[type="text"]'))) {
                field.closest('.setting-item-control')?.classList.add('rudonium-value-control')
            }
        }
        if (el.classList.contains('rudonium-compact-panel')) this.compactHints(el)
        // Some Obsidian hosts attach their native rows only after rendering all definitions.
        if (!section.tab) void Promise.resolve().then(() => {
            if (this.pane.contains(el)) this.updateSummary()
        })
    }

    getSettingDefinitions(): SettingDefinitionItem[] {
        return this.sections().map(section => ({
            name: section.name, aliases: section.aliases,
            render: (row: Setting) => this.mountSection(row.settingEl, section),
        }))
    }

    // The ribbon uses the same controls without relying on Obsidian's private settings APIs.
    openInModal(): void {
        if (this.dialog || this.unloaded) return
        const modal = this.dialog = new Modal(this.rudonium.app)
        modal.onOpen = () => {
            modal.modalEl.classList.add('rudonium-settings-dialog')
            modal.modalEl.setAttribute('aria-label', uiFor(this.rudonium.settings)('Rudonium settings', 'Настройки Rudonium'))
            installModalLayout(modal, uiFor(this.rudonium.settings))
            this.redraw()
        }
        modal.onClose = () => {
            this.detachSections()
            this.dialog = undefined
            modal.contentEl.empty()
        }
        modal.open()
    }

    private redraw(): void {
        saveSettingsLayout(this.pane, this.rudonium)
        if (!this.dialog) { this.update(); return }
        this.pane.empty()
        for (const section of this.sections()) this.mountSection(this.pane.createDiv(), section)
    }

    private detachSections(): void {
        clearSettingsFilter(this.pane)
        this.unmountModeSettings?.()
        this.unmountModeSettings = undefined
        this.unmountIssueSettings?.()
        this.unmountIssueSettings = undefined
        this.unmountResults?.()
        this.unmountResults = undefined
        this.settingsVisit++
        this.offeredQuickStart = false
        saveSettingsLayout(this.pane, this.rudonium)
        this.pane.classList.remove('rudonium-settings-pane')
        this.pane.removeAttribute?.('data-rudonium-selected-tab')
    }

    hide(): void {
        if (!this.dialog) this.detachSections()
        super.hide()
    }
}
