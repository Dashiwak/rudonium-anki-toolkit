# Wiki • Rudonium Anki Toolkit

Справочник для настольного Obsidian. Если соединение с Anki уже установлено, начните с одной строки в новой заметке.

```markdown
Столица Австрии? :: Вена
```

Сохраните заметку. Поставьте курсор на строку и выберите **Предпросмотр текущей карточки → Синхронизировать эту карточку**. Подтвердите создание. В Anki появится одна запись, а в Markdown — её ID.

## Выберите задачу

| Мне нужно | Инструкция |
| --- | --- |
| Установить плагин, подключить Anki и выбрать колоду | [Первый запуск](https://gitflic.ru/project/dashiwak/rudonium-anki-toolkit/blob?file=docs/wiki/01-start.md) |
| Создать вопрос, перевод в обе стороны, пропуски или маски | [Четыре формата](https://gitflic.ru/project/dashiwak/rudonium-anki-toolkit/blob?file=docs/wiki/02-cards.md) |
| Изменить карточку в Anki и вернуть правку в заметку | [Синхронизация и конфликты](https://gitflic.ru/project/dashiwak/rudonium-anki-toolkit/blob?file=docs/wiki/03-sync.md) |
| Прикрепить произношение или проверить файл | [Аудио](https://gitflic.ru/project/dashiwak/rudonium-anki-toolkit/blob?file=docs/wiki/04-audio.md) |
| Найти операцию по слову, файлу или статусу | [Журнал синхронизации](https://gitflic.ru/project/dashiwak/rudonium-anki-toolkit/blob?file=docs/wiki/05-journal.md) |
| Разобраться с пропавшим ID или дубликатом | [Аудит и восстановление](https://gitflic.ru/project/dashiwak/rudonium-anki-toolkit/blob?file=docs/wiki/06-audit.md) |
| Сохранить правила из прежнего плагина | [Переход с Obsidian_to_Anki](https://gitflic.ru/project/dashiwak/rudonium-anki-toolkit/blob?file=docs/wiki/07-migration.md) |
| Создать копию хранилища или перенести его часть | [Резервные копии и файлы](https://gitflic.ru/project/dashiwak/rudonium-anki-toolkit/blob?file=docs/wiki/08-backup.md) |

## Что с чем связано

**Профиль Anki** определяет коллекцию, где хранятся записи и история повторений. **Колода** выбирает место для занятий в этом профиле. **Профиль папок** задаёт, какие заметки Obsidian обрабатывать.

У **записи Anki** есть поля и один ID. По её шаблонам Anki создаёт одну или несколько **карточек** для повторения. Поэтому у слова с обратным переводом один ID и две карточки.

## Читать в Obsidian

Откройте каталог `docs/wiki` из исходников как отдельное хранилище. В таком режиме вы сможете искать по справке, а примеры из неё останутся за пределами рабочих заметок. Локальные ссылки работают без интернета.

- [[01-start|Подключение и первая карточка]]
- [[02-cards|Четыре формата карточек]]
- [[03-sync|Синхронизация и конфликты]]
- [[04-audio|Аудио в карточках]]
- [[05-journal|Фильтры и журнал синхронизации]]
- [[06-audit|Аудит и восстановление связи]]
- [[07-migration|Переход с Obsidian_to_Anki]]
- [[08-backup|Резервные копии и перенос файлов]]

[Сообщить о проблеме](https://gitflic.ru/project/dashiwak/rudonium-anki-toolkit/issue) · [История версий](https://gitflic.ru/project/dashiwak/rudonium-anki-toolkit/blob?file=CHANGELOG.md)
