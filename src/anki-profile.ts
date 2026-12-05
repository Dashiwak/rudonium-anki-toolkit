/*!
 * SPDX-License-Identifier: GPL-3.0-only
 * Rudonium Anki Toolkit, modified 2026-11-19. See NOTICE.md for component attribution and licenses.
 */
/**
 * Читает имя активного профиля через AnkiConnect и сравнивает его с ожидаемым. Используйте эту
 * проверку перед записью, поскольку один и тот же номер записи возможен в разных коллекциях.
 */
import type MyPlugin from '../main'
import * as AnkiConnect from './anki'
import { withAnkiDeadline } from './anki-transport'
import type { UiText } from './interface-language'

type ProfileProblem = 'unconfigured' | 'mismatch' | 'unreachable' | 'unavailable' | 'unsupported' | 'changed' | 'setup' | 'profileList' | 'loadUnsupported' | 'loadRefused' | 'loadTimeout'

export class AnkiProfileError extends Error {
    constructor(readonly reason: ProfileProblem, readonly expected?: string, readonly actual?: string) {
        const messages: Record<ProfileProblem, string> = {
            unconfigured: 'Choose the expected Anki profile in Rudonium’s profile settings.',
            mismatch: `Expected Anki profile “${expected}”, but Anki has “${actual}” open. Switch profiles in Anki and try again.`,
            unreachable: 'Cannot connect to Anki. Start desktop Anki. If it is already open, check that AnkiConnect is enabled and try again.',
            unavailable: 'Anki has no open profile that could be confirmed. Open the expected profile and try again.',
            unsupported: 'This AnkiConnect installation cannot report the active profile. Update AnkiConnect, restart Anki and try again.',
            setup: 'Review this Anki profile in Quick Start before syncing.',
            profileList: 'AnkiConnect could not list profiles.',
            loadUnsupported: 'This AnkiConnect version cannot switch profiles.',
            loadRefused: 'Anki could not open the selected profile.',
            loadTimeout: 'Anki has not confirmed the selected profile.',
            changed: 'The expected Anki profile changed after the operation was prepared. Start again.',
        }
        super(messages[reason])
        this.name = 'AnkiProfileError'
    }
}

export function profileProblemText(error: AnkiProfileError, t: UiText): string {
    switch (error.reason) {
        case 'profileList':
            return t('AnkiConnect could not list profiles. You can open a profile in Anki and check again.',
                'AnkiConnect не передал список профилей. Можно открыть профиль в Anki и повторить проверку.')
        case 'loadUnsupported':
            return t('This AnkiConnect version cannot switch profiles. Open the profile in Anki, then check again.',
                'Эта версия AnkiConnect не поддерживает переключение. Откройте нужный профиль в Anki и повторите проверку.')
        case 'loadRefused':
            return t('Anki declined to open this profile. Close any open editor in Anki and refresh the profile list.',
                'Anki отклонила запрос на открытие профиля. Закройте редактор в Anki и обновите список профилей.')
        case 'loadTimeout':
            return t('Anki has not finished opening the selected profile. Finish any dialog in Anki, then check again.',
                'Anki ещё не подтвердила открытие выбранного профиля. Проверьте открытые окна Anki и повторите проверку.')
        case 'unconfigured':
            return t('Open Profile Settings to link this vault to the profile you have open in Anki.',
                'Откройте настройки профиля, чтобы связать хранилище с профилем, открытым в Anki.')
        case 'mismatch':
            return t('Open the expected profile in Anki and check again.',
                'Откройте в Anki привязанный профиль и повторите проверку.')
        case 'setup':
            return error.expected
                ? t('Switch back to the vault’s profile and check again, or set up the open profile for this vault.',
                    'Вернитесь в профиль этого хранилища и повторите проверку или настройте открытый профиль для этого хранилища.')
                : t('This vault has previous exports. Confirm the open profile in Quick Start before syncing.',
                    'В этом хранилище есть история экспорта. Подтвердите открытый профиль в быстром старте перед синхронизацией.')
        case 'changed':
            return t('The Anki profile or its binding changed. Check the profile again before restarting the operation.',
                'Профиль Anki или его привязка изменились. Повторно проверьте профиль перед запуском операции.')
        case 'unreachable':
            return t('Start desktop Anki and open your collection. If Anki is already running, make sure AnkiConnect is enabled, then check the connection again.',
                'Запустите Anki на компьютере и откройте коллекцию. Если Anki уже запущена, убедитесь, что AnkiConnect включён, и повторите проверку соединения.')
        case 'unavailable':
            return t('Anki did not confirm an open profile. Finish opening the collection in Anki, then check again.',
                'Anki не подтвердила открытый профиль. Дождитесь открытия коллекции в Anki и повторите проверку.')
        case 'unsupported':
            return t('This version of AnkiConnect cannot report the active profile. Update AnkiConnect and check again.',
                'Эта версия AnkiConnect не сообщает, какой профиль открыт. Обновите AnkiConnect и повторите проверку.')
    }
}

export function isAnkiProfileLockEnabled(plugin: MyPlugin): boolean {
    return plugin.settings.REQUIRE_ANKI_PROFILE === true
}

export function savedAnkiProfile(plugin: MyPlugin): string | undefined {
    const name = plugin.settings.EXPECTED_ANKI_PROFILE
    return typeof name === 'string' && name.trim() ? name : undefined
}

/** Only a vault without a previous owner or sync history may automatically open its first profile. */
export function hasUnownedAnkiSetup(plugin: Pick<MyPlugin, 'settings' | 'added_media' | 'file_hashes'>): boolean {
    const { settings } = plugin
    return !settings.ACTIVE_SETUP_PROFILE &&
        !Object.keys(settings.ANKI_PROFILE_SETUPS ?? {}).length && !Object.keys(plugin.file_hashes ?? {}).length && !plugin.added_media?.length
}

export function expectedAnkiProfile(plugin: MyPlugin): string | undefined {
    return isAnkiProfileLockEnabled(plugin) ? savedAnkiProfile(plugin) : undefined
}

export function annotateAnkiProfileError(error: unknown, expected: string): unknown {
    return error instanceof AnkiProfileError
        ? new AnkiProfileError(error.reason, error.expected ?? expected, error.actual)
        : error
}

function connectionError(error: unknown, signal: AbortSignal | undefined, unsupported: ProfileProblem): unknown {
    if (signal?.aborted || error instanceof AnkiProfileError) return error
    const text = error instanceof Error ? error.message : String(error)
    if (/unsupported action|unknown action|not implemented|unknown (?:api )?method/i.test(text)) {
        return new AnkiProfileError(unsupported)
    }
    if (/collection is not available|no (?:active|open) profile|profile is not (?:open|available|loaded)|no collection/i.test(text)) {
        return new AnkiProfileError('unavailable')
    }
    if (unsupported === 'loadUnsupported' && !/connect|fetch|network|failed to issue request|ECONN|unreachable|did not respond|timed? ?out|socket/i.test(text)) {
        return new AnkiProfileError('loadRefused')
    }
    return new AnkiProfileError('unreachable')
}

export async function readActiveAnkiProfile(signal?: AbortSignal): Promise<string> {
    try {
        const response: unknown = await withAnkiDeadline(() => AnkiConnect.invoke('getActiveProfile'),
            'Anki profile check', 5_000, signal)
        if (typeof response === 'string' && response.trim()) return response
        throw new AnkiProfileError('unavailable')
    } catch (error) { throw connectionError(error, signal, 'unsupported') }
}

export async function readAnkiProfiles(signal?: AbortSignal): Promise<string[]> {
    try {
        const response: unknown = await withAnkiDeadline(() => AnkiConnect.invoke('getProfiles'),
            'Anki profile list', 5_000, signal)
        if (!Array.isArray(response) || !response.length ||
            !response.every((name): name is string => typeof name === 'string' && !!name.trim())) {
            throw new AnkiProfileError('profileList')
        }
        return [...new Set<string>(response)]
    } catch (error) { throw connectionError(error, signal, 'profileList') }
}

async function openProfileName(signal?: AbortSignal): Promise<string | undefined> {
    try { return await readActiveAnkiProfile(signal) }
    catch (error) {
        if (error instanceof AnkiProfileError && error.reason === 'unavailable') return undefined
        throw error
    }
}

// A profile name may already be visible while Anki is still opening its collection.
async function collectionReady(signal?: AbortSignal): Promise<boolean> {
    try {
        const decks: unknown = await withAnkiDeadline(() => AnkiConnect.invoke('deckNames'),
            'Anki collection check', 5_000, signal)
        return Array.isArray(decks) && decks.length > 0 && decks.every(name => typeof name === 'string' && !!name.trim())
    } catch (error) {
        const problem = connectionError(error, signal, 'unsupported')
        if (problem instanceof AnkiProfileError && problem.reason === 'unavailable') return false
        throw problem
    }
}

export async function activateAnkiProfile(name: string, signal?: AbortSignal): Promise<string | undefined> {
    const previous = await openProfileName(signal)
    signal?.throwIfAborted()
    if (previous !== name) {
        try {
            const accepted: unknown = await withAnkiDeadline(() => AnkiConnect.invoke('loadProfile', { name }),
                'Anki profile switch', 10_000, signal)
            if (accepted !== true) throw new AnkiProfileError('loadRefused', name)
        } catch (error) { throw connectionError(error, signal, 'loadUnsupported') }
    }
    const until = performance.now() + 15_000
    do {
        signal?.throwIfAborted()
        if (await openProfileName(signal) === name && await collectionReady(signal)) return previous
        await new Promise<void>(resolve => window.setTimeout(resolve, 250))
    } while (performance.now() < until)
    throw new AnkiProfileError('loadTimeout', name)
}

export async function checkPinnedAnkiProfile(pinned: string, signal?: AbortSignal): Promise<string> {
    try {
        const actual = await readActiveAnkiProfile(signal)
        if (pinned !== actual) throw new AnkiProfileError('mismatch', pinned, actual)
        return actual
    } catch (error) {
        throw annotateAnkiProfileError(error, pinned)
    }
}

export async function requireExpectedAnkiProfile(plugin: MyPlugin, pinned?: string, signal?: AbortSignal): Promise<string> {
    const locked = isAnkiProfileLockEnabled(plugin)
    const expected = expectedAnkiProfile(plugin)
    if (expected !== undefined && pinned !== undefined && pinned !== expected) throw new AnkiProfileError('changed', pinned)
    const target = locked ? expected : pinned
    const actual = target === undefined ? await readActiveAnkiProfile(signal) : await checkPinnedAnkiProfile(target, signal)
    if (locked !== isAnkiProfileLockEnabled(plugin) || expected !== expectedAnkiProfile(plugin)) {
        throw new AnkiProfileError('changed', target ?? actual)
    }
    if (locked && expected === undefined) throw new AnkiProfileError('unconfigured', undefined, actual)
    plugin.checkSetupProfile?.(actual)
    return actual
}
