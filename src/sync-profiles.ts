/*!
 * SPDX-License-Identifier: GPL-3.0-only
 * Rudonium Anki Toolkit, modified 2026-11-19. See NOTICE.md for component attribution and licenses.
 */
/**
 * Определяет область синхронизации по правилам включения и исключения папок. Проверяйте вложенные
 * каталоги, границы имён и преимущество явного исключения.
 */
import { TFolder } from 'obsidian'
import type { TFile } from 'obsidian'
import type MyPlugin from '../main'
import type { InterfaceSettings } from './interface-language'
import { validateExportRules } from './export-rules'
import type { ExportRule } from './export-rules'

export interface SyncFolderProfile {
    id: string
    name: string
    folders: string[]
    excludedFolders: string[]
    exportRules?: ExportRule[]
}

interface FolderProfileSettings {
    NOTE_TYPE_RULE_NAMES?: Record<string, string>
    SYNC_FOLDER_PROFILES?: SyncFolderProfile[]
    ACTIVE_SYNC_FOLDER_PROFILE?: string
    EFFECTIVE_EXPORT_RULES?: ExportRule[]
}

export interface SyncScope {
    allFiles: TFile[]
    files: TFile[]
    paths: ReadonlySet<string>
    label: string
    profileId: string
    signature: string
    contains(path: string): boolean
    excludes(path: string): boolean
}

export function isSyncAuditReportPath(path: string): boolean {
    return path.startsWith('Anki sync audit ') &&
        /^Anki sync audit \d{4}-\d{2}-\d{2} \d{2}-\d{2}-\d{2}(?: \(\d+\))?\.md$/.test(path)
}

export function readSyncProfiles(settings: FolderProfileSettings): {
    activeId: string; profiles: SyncFolderProfile[];
} {
    const stored = Array.isArray(settings.SYNC_FOLDER_PROFILES) ? settings.SYNC_FOLDER_PROFILES : []
    const profiles = new Map<string, SyncFolderProfile>()
    for (const item of stored) {
        if (!item || typeof item.id !== 'string' || !item.id || profiles.has(item.id) ||
            typeof item.name !== 'string' || !item.name.trim() || !validFolderPaths(item.folders) ||
            (item.excludedFolders !== undefined && !validFolderPaths(item.excludedFolders))) continue
        profiles.set(item.id, {
            id: item.id, name: item.name.trim(),
            folders: Array.from(new Set(item.folders)),
            excludedFolders: Array.from(new Set(item.excludedFolders ?? [])),
            ...(item.exportRules !== undefined ? { exportRules: item.exportRules } : {}),
        })
    }
    const activeId = typeof settings.ACTIVE_SYNC_FOLDER_PROFILE === 'string' ? settings.ACTIVE_SYNC_FOLDER_PROFILE : ''
    return { activeId, profiles: Array.from(profiles.values()) }
}

function validFolderPaths(paths: unknown): paths is string[] {
    return Array.isArray(paths) && paths.every(path =>
        typeof path === 'string' && path.length > 0 && !path.startsWith('/') && !path.endsWith('/'))
}

export function activeExportRules(settings: FolderProfileSettings): ExportRule[] | undefined {
    const raw = settings.ACTIVE_SYNC_FOLDER_PROFILE
        ? (Array.isArray(settings.SYNC_FOLDER_PROFILES)
            ? settings.SYNC_FOLDER_PROFILES.find(profile => profile?.id === settings.ACTIVE_SYNC_FOLDER_PROFILE)?.exportRules
            : undefined)
        : settings.EFFECTIVE_EXPORT_RULES
    if (raw === undefined) return undefined
    const rules = validateExportRules(raw)
    if (!rules) throw new Error('Export rules for the active folder profile are invalid. Review its settings before exporting.')
    return rules.length ? rules : undefined
}

export function scanProfileFreeSettings<T extends FolderProfileSettings & InterfaceSettings>(
    settings: T,
): Omit<T, keyof FolderProfileSettings | keyof InterfaceSettings> & Pick<FolderProfileSettings, 'EFFECTIVE_EXPORT_RULES'> {
    const { SYNC_FOLDER_PROFILES: profiles, ACTIVE_SYNC_FOLDER_PROFILE: active,
        EFFECTIVE_EXPORT_RULES: previousRules,
        INTERFACE_LANGUAGE: language, NOTE_TYPE_RULE_NAMES: ruleLabels, ...exportSettings } = settings
    const rules = activeExportRules(settings)
    return rules ? { ...exportSettings, EFFECTIVE_EXPORT_RULES: rules } : exportSettings
}

interface LegacyScanOptions {
    BIDIRECTIONAL_SYNC?: unknown
    QUICK_START_STATUS?: unknown
    EDITOR_CARD_WARNINGS?: unknown
    VAULT_BACKUP?: unknown
    IGNORED_FILE_GLOBS?: unknown
    LEGACY_IGNORED_FILE_GLOBS?: unknown
    SYNC_FOLDER_PROFILES?: unknown
    ACTIVE_SYNC_FOLDER_PROFILE?: unknown
}

// Upstream 3.6.0 saves both scope keys, including the root folder as an empty string.
export function importUpstreamSettings(options: LegacyScanOptions, preferences: { 'Scan Directory'?: unknown }): void {
    if (options.BIDIRECTIONAL_SYNC === undefined && ('Scan Directory' in preferences || 'IGNORED_FILE_GLOBS' in options)) {
        options.QUICK_START_STATUS ??= 'complete'
        options.EDITOR_CARD_WARNINGS ??= false
        options.VAULT_BACKUP ??= { enabled: false, includeAnki: false, includeDeck: false, intervalDays: 7, directory: '' }
    }
    importLegacyScanScope(options, preferences)
}

export function importLegacyScanScope(options: LegacyScanOptions, preferences: { 'Scan Directory'?: unknown }): void {
    const scan = preferences['Scan Directory']
    const patterns = options.LEGACY_IGNORED_FILE_GLOBS ?? options.IGNORED_FILE_GLOBS
    if (patterns !== undefined) {
        if (!Array.isArray(patterns) || !patterns.every(pattern => typeof pattern === 'string'))
            throw new Error('Invalid ignored file patterns in the imported settings.')
        options.LEGACY_IGNORED_FILE_GLOBS = [...patterns]
    }
    if (scan != null && typeof scan !== 'string') throw new Error('Invalid scan directory in the imported settings.')
    if (typeof scan === 'string' && scan && !options.SYNC_FOLDER_PROFILES && !options.ACTIVE_SYNC_FOLDER_PROFILE) {
        const folder = scan.split('/').filter(Boolean).join('/')
        if (!folder && scan !== '/') throw new Error('Invalid scan directory in the imported settings.')
        if (folder) {
            const id = 'obsidian-to-anki-scan-directory'
            options.SYNC_FOLDER_PROFILES = [{ id, name: folder, folders: [folder], excludedFolders: [] }]
            options.ACTIVE_SYNC_FOLDER_PROFILE = id
        }
    }
    delete options.IGNORED_FILE_GLOBS
    delete preferences['Scan Directory']
}

function selection(settings: MyPlugin['settings']): SyncFolderProfile {
    const { activeId, profiles } = readSyncProfiles(settings)
    if (!activeId) return { id: '', name: 'Entire vault', folders: [], excludedFolders: [] }
    const profile = profiles.find(item => item.id === activeId)
    if (!profile) throw new Error('The active sync profile is missing. Select a profile in Export to Anki settings.')
    return profile
}

export function syncScopeSignature(settings: MyPlugin['settings']): string {
    return serializeScope(selection(settings), settings.LEGACY_IGNORED_FILE_GLOBS)
}

function serializeScope(profile: SyncFolderProfile, ignored?: string[]): string {
    const scope: unknown[] = [profile.id, profile.name, [...profile.folders].sort(), [...profile.excludedFolders].sort()]
    if (profile.exportRules !== undefined) {
        const rules = validateExportRules(profile.exportRules)
        if (!rules) throw new Error('Export rules for the active folder profile are invalid. Review its settings before exporting.')
        if (rules.length) scope.push(rules)
    }
    if (ignored?.length) scope.push({ ignored })
    return JSON.stringify(scope)
}

function isInFolders(path: string, folders: ReadonlySet<string>): boolean {
    if (!folders.size) return false
    let separator = path.lastIndexOf('/')
    while (separator > 0) {
        if (folders.has(path.slice(0, separator))) return true
        separator = path.lastIndexOf('/', separator - 1)
    }
    return false
}

function prepareSyncScope(plugin: Pick<MyPlugin, 'app' | 'settings' | 'matchIgnoredPaths'>, settings: MyPlugin['settings']) {
    const profile = selection(settings)
    const { vault } = plugin.app
    const included = new Set(profile.folders)
    const excluded = new Set(profile.excludedFolders)
    const roots = new Set([...included, ...excluded])
    const absent = Array.from(roots).filter(path => !(vault.getAbstractFileByPath(path) instanceof TFolder))
    if (absent.length) {
        throw new Error(`Sync profile "${profile.name}" has missing folders: ${absent.join(', ')}. Update it in Manage Profiles.`)
    }
    const ignores = settings.LEGACY_IGNORED_FILE_GLOBS ?? []
    const outside = (path: string) => isInFolders(path, excluded)
    const inScope = (path: string) => (!included.size || isInFolders(path, included)) && !outside(path)
    return { profile, inScope, outside, ignores }
}

export function describeSyncPath(plugin: Pick<MyPlugin, 'app' | 'settings' | 'matchIgnoredPaths'>, path: string, settings = plugin.settings):
    { included: boolean; label: string } {
    const { profile, inScope, ignores } = prepareSyncScope(plugin, settings)
    const included = !isSyncAuditReportPath(path) && inScope(path) &&
        (!ignores.length || !plugin.matchIgnoredPaths([path], ignores).length)
    return { included, label: profile.name }
}

export function resolveSyncScope(plugin: Pick<MyPlugin, 'app' | 'settings' | 'matchIgnoredPaths'>, settings = plugin.settings): SyncScope {
    const { profile, inScope, outside, ignores } = prepareSyncScope(plugin, settings)
    const allFiles = plugin.app.vault.getMarkdownFiles().filter(file => !isSyncAuditReportPath(file.path))
    const ignored = new Set(ignores.length ? plugin.matchIgnoredPaths(allFiles.map(file => file.path), ignores) : [])
    const excludes = (path: string) => outside(path) || ignored.has(path)
    const files = !profile.folders.length && !profile.excludedFolders.length && !ignored.size ? allFiles
        : allFiles.filter(file => inScope(file.path) && !ignored.has(file.path))
    const paths = new Set(files.map(file => file.path))
    return {
        allFiles, files, paths, label: profile.name, profileId: profile.id, signature: serializeScope(profile, ignores),
        contains: path => paths.has(path), excludes,
    }
}
