/*! SPDX-License-Identifier: GPL-3.0-only */

function isList(value: unknown): value is readonly unknown[] {
    return Array.isArray(value)
}

function hasNoteId(row: unknown): row is { noteId: number } {
    return typeof row === 'object' && row !== null && 'noteId' in row &&
        typeof row.noteId === 'number' && Number.isSafeInteger(row.noteId) && row.noteId > 0
}

function isMissingNoteError(error: unknown): boolean {
    const message = error && typeof error === 'object' && 'message' in error ? error.message : error
    return typeof message === 'string' &&
        /\b(?:notes?(?: ids?)?(?: \d+)? (?:(?:was|were) )?(?:not found|does not exist)|unknown note id|no such note)\b/i.test(message)
}

/**
 * Verify the note IDs omitted by a collection search. A note may have several
 * study cards. Only noteId identifies the Markdown record. Never substitute a
 * returned card ID or infer an absence from the active deck or a short reply.
 * The common case (every requested ID found) costs no additional Anki request.
 */
export async function confirmNoteSearch(requested: readonly number[], search: unknown,
    readNotes: (ids: number[]) => Promise<unknown>, findOne: (id: number) => Promise<unknown>): Promise<Set<number>> {
    const expected = new Set(requested)
    const found = new Set<number>()
    if (!isList(search)) throw new Error('findNotes did not return a list of note IDs.')
    for (const id of search) {
        if (typeof id !== 'number' || !expected.has(id) || found.has(id)) throw new Error('findNotes returned unexpected or duplicate note IDs.')
        found.add(id)
    }
    const omitted = requested.filter(id => !found.has(id))
    if (!omitted.length) return found
    let details: unknown
    try {
        details = await readNotes(omitted)
    } catch (error) {
        // Some AnkiConnect versions reject the whole details request when one
        // member has been deleted. In that case verify each exact nid separately.
        if (!isMissingNoteError(error)) throw error
        for (const id of omitted) {
            const exact = await findOne(id)
            if (!isList(exact) || exact.length > 1 || exact.length === 1 && exact[0] !== id) {
                throw new Error('findNotes did not confirm the requested note ID.')
            }
            if (exact.length) found.add(id)
        }
        return found
    }
    if (!isList(details) || details.length !== omitted.length) {
        throw new Error('notesInfo returned incomplete note-ID verification.')
    }
    const pending = new Set(omitted)
    for (const row of details) {
        if (!row || typeof row !== 'object' || Array.isArray(row)) throw new Error('notesInfo returned an invalid note.')
        if (Object.keys(row).length === 0) continue // AnkiConnect's explicit missing-note placeholder.
        if (!hasNoteId(row) || !pending.delete(row.noteId)) throw new Error('notesInfo returned an unexpected note ID.')
        found.add(row.noteId)
    }
    return found
}

/** A strict AnkiConnect may reject a whole notesInfo batch because a single
 * note disappeared. Confirm every omission before offering a Markdown cleanup.
 * The ordinary successful details request does not need a collection search. */
export async function readNoteRowsWithRecovery(notes: number[], readNotes: (ids: number[]) => Promise<unknown>,
    findNotes: (ids: number[]) => Promise<unknown>, checkProfile?: () => Promise<unknown>): Promise<unknown> {
    try {
        return await readNotes(notes)
    } catch (error) {
        if (!isMissingNoteError(error)) throw error
        await checkProfile?.()
        const search = await findNotes(notes)
        if (!isList(search) || search.length >= notes.length) throw error
        const found = await confirmNoteSearch(notes, search,
            omitted => omitted.length === notes.length ? Promise.reject(error instanceof Error ? error : new Error('Anki note not found', { cause: error })) : readNotes(omitted),
            id => notes.length === 1 ? Promise.resolve(search) : findNotes([id]))
        const remaining = notes.filter(id => found.has(id))
        const rows = remaining.length ? await readNotes(remaining) : []
        const expected = new Set(remaining)
        if (!isList(rows) || rows.length !== remaining.length ||
            !rows.every(row => hasNoteId(row) && expected.delete(row.noteId)) || expected.size) {
            throw new Error('notesInfo returned inconsistent note data after checking note IDs.')
        }
        await checkProfile?.()
        // Match notesInfo's empty-object convention only for confirmed absences.
        return rows.concat(notes.filter(id => !found.has(id)).map(() => ({})))
    }
}
