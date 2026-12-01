/**
 * Типы данных записи для AnkiConnect до и после присвоения ID. Отличайте ID записи от массива ID
 * учебных карточек, сгенерированных её шаблонами.
 */
export interface AnkiConnectNote {
	deckName: string,
	modelName: string,
	fields: Record<string, string>,
	options: {
		allowDuplicate: boolean,
		duplicateScope: string
	}
	tags: Array<string>,
}

export interface AnkiConnectNoteAndID {
	note: AnkiConnectNote,
	identifier: number | null
}
