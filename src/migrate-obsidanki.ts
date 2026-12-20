// SPDX-License-Identifier: GPL-3.0-only
import { parseYaml } from 'obsidian'
import { splitMigrationMarkdown, withoutMigrationKeys } from './migration-markdown'
import type { MigrationAdapter, MigrationCandidate } from './page-migration-context'

export function obsidankiTags(tags: unknown): string[] | undefined {
    if (tags == null) return []
    const list: unknown[] = typeof tags === 'string' ? tags.trim().split(/\s+/u).filter(Boolean) : Array.isArray(tags) ? tags : []
    if (typeof tags !== 'string' && !Array.isArray(tags)) return
    const names: string[] = []
    for (const tag of list) {
        if (typeof tag !== 'string' || !tag || /[\s#\p{Cc}]/u.test(tag) || tag.split(/\/|::/u).some(p => !p)) return
        names.push(tag.replace(/\//gu, '::'))
    }
    return names
}

/** Obsidanki's default whole-note format. Its inline notes can coexist with the
 * page, so the two cannot be flattened into a single Basic note. */
export const detectObsidanki: MigrationAdapter = (path, text, context) => {
    const parts = splitMigrationMarkdown(text)
    const explicit = context.source === 'obsidanki'
    if (!parts) return
    const hasId = /^(?:anki-id|'anki-id'|"anki-id")[ \t]*:/mu.test(parts.yaml)
    const hasDeck = /^(?:deck|'deck'|"deck")[ \t]*:/mu.test(parts.yaml)
    const inline = /\|>\s*\[|<\|/u.test(parts.body)
    if (!hasId && !(hasDeck && (explicit || inline))) return
    const review = (en: string, ru: string): MigrationCandidate => ({ source: 'obsidanki', status: 'review', reason: context.t(en, ru) })
    if (inline) return review('Review the inline notes separately to preserve their note types and page contents.',
        'Проверьте встроенные карточки отдельно, чтобы сохранить их типы и содержимое страницы.')
    const invalid = () => review('Check the Obsidanki deck, front, tags and note ID, including any pending deletion.',
        'Проверьте колоду, вопрос, теги и ID Obsidanki, в том числе отметку на удаление.')
    let parsed: unknown
    try { parsed = parseYaml(parts.yaml.slice(parts.yaml.indexOf('\n') + 1, parts.yaml.lastIndexOf('\n---') + 1)) }
    catch { return invalid() }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return invalid()
    const data = parsed as Record<string, unknown>
    if (typeof data.deck !== 'string') return invalid()
    const deck = data.deck.trim().replace(/\//gu, '::')
    if (!deck || deck.split('::').some(level => !level || level !== level.trim()) || /[\p{Cc}]/u.test(deck)) return invalid()
    const rawId = data['anki-id']
    let id: number | undefined
    if (Object.hasOwn(data, 'anki-id')) {
        // A YAML parser can coerce 1e3 or 0x10 to an integer. Accept the same
        // literal decimal ID that the ownership index can find in another file.
        const rows = [...parts.yaml.matchAll(/^(?:anki-id|'anki-id'|"anki-id")[ \t]*:[ \t]*(?:([1-9]\d*)|'([1-9]\d*)'|"([1-9]\d*)")[ \t]*(?:#[^\r\n]*)?\r?$/gmu)]
        if (rows.length !== 1) return invalid()
        const digits = rows[0][1] ?? rows[0][2] ?? rows[0][3]
        id = Number(digits)
        if (!Number.isSafeInteger(id) || String(rawId) !== digits) return invalid()
    }
    const front = data['anki-front'] ?? data.front ?? path.split('/').pop()?.replace(/\.md$/iu, '')
    if (typeof front !== 'string' || !front.trim() || /[\r\n]/u.test(front) ||
        (Object.hasOwn(data,'anki-front') && Object.hasOwn(data,'front') && data['anki-front'] !== data.front)) return invalid()
    const keys = new Set(['deck', 'anki-id', 'anki-front', 'front'])
    const tags = data.tags
    const preservedTags = obsidankiTags(tags)
    if (!preservedTags) return invalid()
    // A YAML tag list remains valid Obsidian metadata. Split Obsidanki's
    // space-separated scalar so Rudonium will export every original tag.
    const normalizeTags = typeof tags === 'string' && preservedTags.length > 1
    if (normalizeTags) keys.add('tags')
    let yaml = withoutMigrationKeys(parts.yaml, keys)
    if (yaml === undefined) return invalid()
    if (normalizeTags) {
        const metadata = 'tags: ' + JSON.stringify(tags.trim().split(/\s+/u)) + parts.eol
        yaml = yaml ? yaml.replace(/^---[ \t]*\r?\n/u, opening => opening + metadata) : '---' + parts.eol + metadata + '---' + parts.eol
    }
    if (/^ {0,3}#[ \t]+/mu.test(parts.body) && !/^(?:[ \t]*\r?\n)* {0,3}#[ \t]+/u.test(parts.body)) {
        return review('Check where the first heading belongs in this answer.', 'Проверьте положение первого заголовка в тексте ответа.')
    }
    const back = parts.body.replace(/^(?:[ \t]*\r?\n)* {0,3}#[ \t]+[^\r\n]*(?:\r?\n|$)/u, '')
    if (!back.trim()) return review('The Obsidanki page has no answer after its first heading.',
        'После заголовка страницы Obsidanki нет текста ответа.')
    return { source: 'obsidanki', status: 'candidate', prefix: parts.bom + yaml, front: front.trim(), back,
        id, model: 'Basic', recoveryModel: 'Basic', fieldNames: ['Front', 'Back'], deck, preservedTags }
}
