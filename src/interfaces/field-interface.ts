/**
 * Типы словарей обычных и общих полей. Ключами служат имена полей из модели Anki, включая пробелы
 * и пользовательские названия.
 */
export type FIELDS_DICT = Record<string, string[]>

export type FROZEN_FIELDS_DICT = Record<string, Record<string, string>>
