## English

Write questions in Obsidian and review them in desktop Anki. [Installation and connection](https://gitflic.ru/project/dashiwak/rudonium-anki-toolkit/blob?file=docs/en/quick-start.md) · [Switch from Obsidian_to_Anki](https://gitflic.ru/project/dashiwak/rudonium-anki-toolkit/blob?file=docs/en/switch-from-obsidian-to-anki.md) · [Release notes](https://gitflic.ru/project/dashiwak/rudonium-anki-toolkit/blob?file=CHANGELOG.md)

### Your first card

1. Open your Anki profile. In Obsidian, open **Rudonium Anki Toolkit → General → Quick Start**, confirm the profile and select a regular deck. New profiles get suggested rules for matching Anki models. Keep the Basic rule with `::`, select **Save Setup**, then **Done**. If your rules are already saved, skip this step.
2. Enter `Capital of Austria? :: Vienna` as plain text in a Markdown note, on a separate line with spaces around the separator and no bullet. Save the note.
3. Put the cursor on the line. Select **Preview Current Card → Sync this card**, review the deck and confirm. Keep the ID added to your note. To review a linked card, use **Open Current Card in Anki**.

For a pair of cards, enter `die Brücke ::: bridge`. For two clozes, try `{{c1::Vienna}} is in {{c2::Austria}}.` For Image Occlusion, put the cursor on a vault image embed, choose **Create or edit card…** and draw masks. If more than one model matches, choose one or skip that rule. You can edit existing rules under **Cards**.

For a marked table or text block, open **Add rule → Card format → With @ marker**. In English, a blank marker defaults to `@words`. If it is already in use, enter another marker such as `@terms`.

Left-click **R** to sync the active folder profile, which initially covers the entire vault. Right-click it for the menu. Under **Sync**, use the preview to inspect individual field changes. **Run audit** checks the configured deck without exporting. You can attach local audio to a question or answer. Use the journal filters to find the operations for a particular file.

### Connect desktop Anki

Install [AnkiConnect](https://ankiweb.net/shared/info/2055492159) with code `2055492159` and restart Anki. Add `"app://obsidian.md"` to `webCorsOriginList` in AnkiConnect settings. Keep existing entries and other settings. Restart Anki and click **Check Connection** in Quick Start.

To install manually, close desktop Obsidian 1.15.1 or later and extract the install ZIP into your vault’s `.obsidian/plugins/` folder. Check that `rudonium-anki-toolkit/` contains `main.js`, `manifest.json` and `styles.css` from the same release. Reopen Obsidian and enable the plugin in **Settings → Community plugins**. For updates, preserve your data and journals.

### Enter the RemNote rule manually

The technical example in the Russian section above contains the optional RemNote expression for older setups. Basic already uses `::`. Keep a single active rule for this syntax. To inspect an older expression, open the existing rule, choose **Regular expression → Template → No template** and compare the two captures with the question and answer. [More formats](https://gitflic.ru/project/dashiwak/rudonium-anki-toolkit/blob?file=docs/en/card-formats.md) · [Sync errors](https://gitflic.ru/project/dashiwak/rudonium-anki-toolkit/blob?file=docs/en/sync-errors.md) · [Card controls](https://gitflic.ru/project/dashiwak/rudonium-anki-toolkit/blob?file=docs/en/card-controls.md)

## Data and access

Rudonium sends card fields, tags, deck names and linked media to the configured AnkiConnect endpoint. By default this is on your own computer, on port `8765`. Local backup and ZIP files stay on disk. Rudonium has no telemetry and requires no Rudonium account.

- **Vault and clipboard.** Rudonium lists Markdown notes through the Obsidian vault API. Before syncing a folder it can check IDs across the vault because the same Anki ID may also appear in another folder. The selected scope determines which notes are exported. Copy buttons write the displayed value to the clipboard when clicked. Rudonium never reads the clipboard.
- **Migration and recovery.** On startup, Rudonium checks the enabled plugins and its own and former plugins’ folders under the vault’s configuration directory (normally `.obsidian/plugins/`). If you choose to import settings from Obsidian to Anki or a former Rudonium installation, it copies known settings and sync history files. Interrupted transfers resume from a saved checkpoint. Sync and ZIP import keep recovery records in Rudonium’s own plugin folder.
- **Desktop backups.** A manual or enabled automatic backup writes a verified ZIP to `Obsidian Anki Backups/<vault name>/` beside the vault, or to the external directory you set. Full backups include vault configuration files. An optional Anki collection backup reads the active profile’s database and media. An optional deck backup uses AnkiConnect. Restoring a vault creates a new folder beside the current one.
- **ZIP transfer and images.** ZIP transfer reads or writes the archive you select and uses temporary files while preparing or verifying it. The image optimization command backs up selected originals beside the vault before replacing them. During export, the image replacement settings let you keep originals in a folder you choose. These desktop operations use Node’s filesystem API for external paths, streaming archives, checking file identities and publishing verified files.
- **Safeguards when repairing cards.** Before writing, Rudonium checks the active Anki profile and reads the affected data again. If a Markdown file or Anki note has changed since the editor opened, saving stops and the plugin identifies the item to review. Markdown edits go through the Obsidian vault API. The repair window identifies each block by file and line range. Removing a block requires selecting it and confirming the deletion. The plugin’s source code is available for inspection. [Obsidian developer policies](https://docs.obsidian.md/community-directory/developer-policies)

## Support and contributions

Open an issue on GitFlic in English or Russian. Include your plugin, Obsidian and Anki versions and a small Markdown example. The author of Rudonium is **dashiwak**. [GitFlic Issues](https://gitflic.ru/project/dashiwak/rudonium-anki-toolkit/issue) · [Contributing](https://gitflic.ru/project/dashiwak/rudonium-anki-toolkit/blob?file=CONTRIBUTING.md)

## License and credits

GPL-3.0-only. Rudonium is based on **Obsidian_to_Anki 3.6.0**, by Pseudonium and the upstream contributors. [License](LICENSE) · [Notices](NOTICE.md) · [Upstream](https://github.com/ObsidianToAnki/Obsidian_to_Anki)




[English](https://gitflic.ru/project/dashiwak/rudonium-anki-toolkit/blob?file=README.md) | [Русский](https://gitflic.ru/project/dashiwak/rudonium-anki-toolkit/blob?file=README.ru.md) · [Jump to English](#english)

# Rudonium Anki Toolkit

Пишите карточки в заметках Obsidian и повторяйте их в Anki. Для обычной карточки достаточно одной строки.

```markdown
Столица Австрии? :: Вена
```

[Wiki — справочник по задачам](https://gitflic.ru/project/dashiwak/rudonium-anki-toolkit/blob?file=docs/wiki/Home.md) · [Установка и подключение](https://gitflic.ru/project/dashiwak/rudonium-anki-toolkit/blob?file=docs/wiki/01-start.md) · [Переход с Obsidian_to_Anki](https://gitflic.ru/project/dashiwak/rudonium-anki-toolkit/blob?file=docs/wiki/07-migration.md) · [История версий](https://gitflic.ru/project/dashiwak/rudonium-anki-toolkit/blob?file=CHANGELOG.md)

## Как создать первую карточку

1. Откройте нужный профиль настольной Anki. В Obsidian откройте **Rudonium Anki Toolkit → Основные → Быстрый старт**. При английском интерфейсе выберите **General → Quick Start**.
2. Проверьте профиль и колоду. В новом профиле плагин предлагает готовые правила для распознанных типов Anki. Для примера выше достаточно обычной карточки с `::`. Нажмите **Сохранить настройки → Готово**. Если правила уже сохранены, переходите к следующему шагу.
3. Вставьте строку с вопросом в заметку как обычный текст, без ограждения из обратных кавычек, маркера списка и отступа. Сохраните заметку.
4. Поставьте курсор на строку. Вызовите **Предпросмотр текущей карточки** через меню Rudonium в редакторе или палитру команд. На лицевой стороне должно быть «Столица Австрии?», на обороте — «Вена». Проверьте колоду.
5. Нажмите **Синхронизировать эту карточку** и подтвердите создание. Плагин добавит ID записи Anki. Сохраните его при следующих правках.

**Если в заметке уже есть ID из Obsidian_to_Anki**, сначала [проверьте перенесённые правила](https://gitflic.ru/project/dashiwak/rudonium-anki-toolkit/blob?file=docs/wiki/07-migration.md). Для существующей карточки предпросмотр должен показывать её прежнюю связь с Anki.

## Четыре готовых формата

| Что вы хотите выучить | Что написать или сделать | Результат |
| --- | --- | --- |
| Факт · Basic | `Столица Австрии? :: Вена` | Один вопрос |
| Слово в обе стороны · Basic (and reversed card) | `die Brücke ::: мост` | Одна запись, две карточки |
| Пропуски · Cloze | `{{c1::Вена}} — столица {{c2::Австрии}}.` | По карточке на каждый номер |
| Подписи на рисунке · Image Occlusion | Поставьте курсор на `![[Дом.png]]`, выберите **Создать или изменить карточку…** и закройте подписи масками | По карточке на каждую группу масок |

Ставьте пробелы по обе стороны `::` и `:::`. Если плагин нашёл несколько подходящих типов, укажите нужный или пропустите предложение. Названия типов в вашей коллекции могут отличаться. Список правил доступен в **Карточки → Правила Markdown**. [Примеры всех форматов](https://gitflic.ru/project/dashiwak/rudonium-anki-toolkit/blob?file=docs/wiki/02-cards.md)

Для таблицы или блока текста откройте **Добавить правило → Формат карточки → С маркером @**. В русском интерфейсе пустое поле маркера означает `@словарь`. Если этот маркер уже занят, укажите другой, например `@термины`.

## Пять возможностей для повседневной работы

1. **[Редактор карточек](https://gitflic.ru/project/dashiwak/rudonium-anki-toolkit/blob?file=docs/wiki/02-cards.md)** показывает вопрос, ответ и пропуски до вставки. Маски хранятся отдельно от исходного рисунка.
2. **[Двусторонняя синхронизация](https://gitflic.ru/project/dashiwak/rudonium-anki-toolkit/blob?file=docs/wiki/03-sync.md)** позволяет проверить изменения по полям и выбрать, какие правки перенести из Anki в Markdown.
3. **[Аудиовложения](https://gitflic.ru/project/dashiwak/rudonium-anki-toolkit/blob?file=docs/wiki/04-audio.md)** добавляют произношение прямо к слову или ответу. Для отдельной дорожки можно использовать существующее поле `Audio`.
4. **[Аудит и журнал](https://gitflic.ru/project/dashiwak/rudonium-anki-toolkit/blob?file=docs/wiki/05-journal.md)** помогают найти карточку по первому полю, проверить её связь с Anki и перейти к исходной строке заметки.
5. **[Перенос прежних правил](https://gitflic.ru/project/dashiwak/rudonium-anki-toolkit/blob?file=docs/wiki/07-migration.md)** позволяет продолжить работу с вашими обозначениями и ID. Отдельно проверьте типы, у которых изменились поля.

Кнопка **R** слева запускает синхронизацию выбранных папок. На новой установке область может включать всё хранилище. Правая кнопка мыши открывает меню. Для первого опыта с одной записью используйте предпросмотр под курсором.

## Подключение и справка

Нужны настольные Obsidian от 1.15.1 и Anki с [AnkiConnect](https://ankiweb.net/shared/info/2055492159). Если подключение уже работает, менять конфигурацию не требуется. Чтобы выбрать русский язык, откройте **Interface → Interface Language → Русский** и перезапустите плагин.

[Установка по шагам](https://gitflic.ru/project/dashiwak/rudonium-anki-toolkit/blob?file=docs/wiki/01-start.md) · [Проверка и восстановление](https://gitflic.ru/project/dashiwak/rudonium-anki-toolkit/blob?file=docs/wiki/06-audit.md) · [Копии и перенос файлов](https://gitflic.ru/project/dashiwak/rudonium-anki-toolkit/blob?file=docs/wiki/08-backup.md) · [Полное руководство по запуску](https://gitflic.ru/project/dashiwak/rudonium-anki-toolkit/blob?file=docs/ru/quick-start.md)

В исходниках справочник начинается с `docs/wiki/Home.md`. Для чтения в Obsidian откройте папку `docs/wiki` как отдельное хранилище.

<details>
<summary>Настройка AnkiConnect при первом подключении</summary>

В Anki установите дополнение `2055492159` и перезапустите программу. В настройках AnkiConnect добавьте `"app://obsidian.md"` в список `webCorsOriginList`. Сохраните остальные адреса и параметры. Ниже показан пример для стандартного локального подключения.

```json
{
  "apiKey": null,
  "apiLogPath": null,
  "webBindAddress": "127.0.0.1",
  "webBindPort": 8765,
  "webCorsOrigin": "http://localhost",
  "webCorsOriginList": [
    "http://localhost",
    "app://obsidian.md"
  ]
}
```

Перезапустите Anki, откройте профиль и нажмите **Проверить соединение** в быстром старте.

</details>

<details>
<summary>Пример служебного ID и совместимость с прежним форматом RemNote</summary>

В режиме исходного текста после первой синхронизации можно увидеть такую запись. Номер для вашей карточки выдаст Anki. Не копируйте ID из примера.

```markdown
Столица Австрии? :: Вена
<!--ID: 1795150951806-->
```

### Как ввести правило RemNote вручную

Этот вариант пригодится для сверки старого правила. Встроенный Basic уже обрабатывает `::`. Одновременное назначение того же разделителя другому типу может вызвать конфликт.

В **Карточки → Правила Markdown** откройте существующее правило RemNote. Если вам требуется пользовательское выражение, выберите **Формат карточки → Регулярное выражение → Шаблон → Без шаблона**. Первая группа заполняет вопрос, вторая — ответ.

```regex
^(?:[-*+][ \t]+)?((?!::)[^\s](?:(?:(?!::)[^\r\n])*?(?!::)[^\s])?)[ \t]*::(?!:)[ \t]*((?!::)[^\s](?:(?:(?!::)[^\r\n])*?(?!::)[^\s])?)(?:[ \t]*::[ \t]*(?:R|[FB]=[a-z]{2,3}\\?_[A-Z]{2}\.?))*[ \t]*(?=\r?$)
```

[Другие форматы и шаблоны](https://gitflic.ru/project/dashiwak/rudonium-anki-toolkit/blob?file=docs/ru/card-formats.md)

</details>

