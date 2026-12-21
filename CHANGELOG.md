# Changelog

## 0.18.0 · Совместимость с Obsidian и проверка данных / Obsidian compatibility and data validation

- Разделы настроек используют стандартные заголовки Obsidian. Обновлены стили настроек, редактора и журнала синхронизации.
- Усилена проверка типов записей, полей и шаблонов Anki, а также файлов для аудио и масок. Уточнена обработка ошибок при работе с профилями и командами.
- Settings now use native Obsidian headings. This release improves validation of Anki responses and attachment types, error handling and compatibility with pop-out windows.

[Примечания к выпуску / Release notes](https://gitflic.ru/project/dashiwak/rudonium-anki-toolkit/blob?file=docs/releases/0.18.0.md)

## 0.17.6 · Исправление формата и настройки / Format repair and settings

- Ссылка из уведомления открывает карточку вместе с ID и датой на следующей строке. Перед сохранением исправления плагин повторно проверяет связь, если за это время изменился другой файл.
- Обновлены настройки и значки форматов. У правил с маркером появились переключатели и значение по умолчанию. У кнопок удаления и замены теперь нейтральный фон.
- Open the entire card from a warning and repair its spacing after unrelated vault changes. The settings update includes format icons, a default marker and neutral confirmation buttons.

[Примечания к выпуску / Release notes](https://gitflic.ru/project/dashiwak/rudonium-anki-toolkit/blob?file=docs/releases/0.17.6.md)

## 0.17.5 · Аудио, журнал и перенос правил / Audio, sync log and rule migration

- Аудио можно вставить в вопрос, ответ или отдельное поле. Проверьте вложения в предпросмотре и аудите. При удалении ссылки файл сохранится.
- В журнале появились фильтры по счётчикам и столбцам, начало первого поля и удаление выбранных строк. При переходе с Obsidian_to_Anki прежние правила защищены от замены стандартными.
- Review audio in both directions. Filter the sync log, check the first field and clear selected rows. Quick Start keeps existing rules and highlights mappings that need review.

[Примечания к выпуску / Release notes](https://gitflic.ru/project/dashiwak/rudonium-anki-toolkit/blob?file=docs/releases/0.17.5.md)

## 0.17.4 · Четыре правила и проверка конфликтов / Four starter rules and conflict checks

- «Быстрый старт» распознаёт обычные и обратные карточки, пропуски и маски на изображениях. Правила можно менять в «Карточках». Добавлено общее окно создания и редактирования карточек.
- Перед сохранением и синхронизацией проверяются совпадения разделителей, повторные привязки типа записи и неоднозначные строки. В двустороннем режиме сохраняются ID и проверяются изменения полей и геометрии масок.
- Quick Start detects four note types. Create and edit cards in one dialog. Review separator conflicts and repeated model assignments before syncing. Linked cards retain IDs across text and mask updates.

[Примечания к выпуску / Release notes](https://gitflic.ru/project/dashiwak/rudonium-anki-toolkit/blob?file=docs/releases/0.17.4.md)

## 0.17.3 · Предпросмотр синхронизации и окна плагина / Sync preview and dialogs

- Перед применением видны записи, изменяемые поля и направления обмена. Режим и область синхронизации собраны на одной вкладке. В отчёте и журналах стало проще найти конкретный файл и причину ошибки.
- Правый клик по R открывает меню. Обновлены выбор профиля, список правил и редактор форматов с маркером.
- Review affected notes, fields and directions before applying changes. Sync controls share one tab. Reports and logs surface file names and issues. Right-click R to open its menu. Profile, rule and marker editing have been updated.

[Примечания к выпуску / Release notes](https://gitflic.ru/project/dashiwak/rudonium-anki-toolkit/blob?file=docs/releases/0.17.3.md)

## 0.17.2 · Настройки, команды и аудит / Settings, commands and audit

- Пять вкладок настроек с общим поиском, единый редактор правил и компактный «Быстрый старт». Аудит открывается сразу для текущей колоды. Выберите команды для палитры и откройте быстрые действия правой кнопкой на значке R.
- Search across five settings tabs, configure formats in a single rule editor and review the current deck directly. Choose which commands to register and right-click the R icon to reach common actions.

[Примечания к выпуску / Release notes](https://gitflic.ru/project/dashiwak/rudonium-anki-toolkit/blob?file=docs/releases/0.17.2.md)

## 0.17.1 · Правила Markdown / Markdown rules

- Таблицы и блоки с маркерами можно сопоставлять с полями одного типа Anki. В быстром старте правила сгруппированы по типу записи.
- Configure multiple named table and text block formats for the same Anki note type. Quick Start groups the rules by note type.

[Примечания к выпуску / Release notes](https://gitflic.ru/project/dashiwak/rudonium-anki-toolkit/blob?file=docs/releases/0.17.1.md)

## 0.17.0 · Проверка формата карточек и исправление маркеров / Card format checks and ID marker repairs

- Ошибки синхронизации получили коды 1–7. Для конфликтов правок действует отдельное правило. Обновлены проверка связанных карточек, удаление маркеров в отдельном файле, результат синхронизации и поиск в настройках.
- Sync errors now use codes 1–7. Conflicting edits have their own policy. This release updates checks for linked cards, per-file marker cleanup, sync results and settings search.

[Примечания к выпуску / Release notes](https://gitflic.ru/project/dashiwak/rudonium-anki-toolkit/blob?file=docs/releases/0.17.0.md)

## 0.16.12 · Первый запуск, правила карточек и маркеры ID / First run, card rules and ID markers

- Первый запуск и перенос настроек проходят без создания резервной копии. В редакторе правил появились типовые регулярные выражения, а в мастере можно скопировать результат. Из плашки ошибки 8 можно убрать непривязанные маркеры текущей синхронизации.
- First-run setup and settings migration no longer create a backup. The rule editor offers regular expression presets, and the wizard can copy its result. The code 8 notice can remove unmatched markers for the current sync.

[Примечания к выпуску / Release notes](https://gitflic.ru/project/dashiwak/rudonium-anki-toolkit/blob?file=docs/releases/0.16.12.md)

## 0.16.11 · Аудит и итоги синхронизации / Audit and sync results

- Поиск по файлу и ID работает прямо в списке ошибок аудита. Маркер можно просмотреть в строке отчёта. Итог синхронизации показывает причины пропуска и позволяет открыть записи этого запуска.
- Search audit issues by file or ID and inspect a marker in place. The sync result groups skipped records by cause and opens the records from that run.

[Release notes / Примечания к выпуску](https://gitflic.ru/project/dashiwak/rudonium-anki-toolkit/blob?file=docs/releases/0.16.11.md)

## 0.16.10 · Резервная копия хранилища и действия при ошибках / Vault backup and sync issue actions

- Перед первым переносом можно сохранить текущее хранилище Obsidian с закрытой Anki. В плашках ошибок синхронизации появились рекомендуемые действия, из аудита можно перейти к строке и вернуться к проверке.
- First-run setup can back up the Obsidian vault while Anki is closed. Sync issue notices offer a correction for each issue. Audit links open the affected Markdown line and let you return to your place in the report.

[Примечания к выпуску / Release notes](https://gitflic.ru/project/dashiwak/rudonium-anki-toolkit/blob?file=docs/releases/0.16.10.md)

## 0.16.9 · Пропущенные записи и правила по образцу / Skipped records and rules from examples

- Аудит и экспорт учитывают отдельные маркеры ID. В окне исправления доступно действие для найденной проблемы. Мастер регулярных выражений принимает образец Markdown.
- Audit and export account for individual ID markers. The repair dialog names the available action, and the regular expression wizard accepts a Markdown example.

[Примечания к выпуску / Release notes](https://gitflic.ru/project/dashiwak/rudonium-anki-toolkit/blob?file=docs/releases/0.16.9.md)

## 0.16.8 · Правила карточек и исправления из аудита / Card rules and audit repairs

- В быстром старте профили Anki выбираются из списка. В редакторе правил образец карточки и найденные поля видны рядом с настройками.
- Quick Start offers an inline profile selector. The rule editor previews Markdown and the captured fields alongside its settings.
- Исправлены выбор колоды из итогов синхронизации, переход от непривязанного ID к исправлению и фильтры состояний в аудите.
- The sync result opens the configured deck. Audit repairs preserve the reported issue kind and the status filter reflects the current report.

[Примечания к выпуску / Release notes](https://gitflic.ru/project/dashiwak/rudonium-anki-toolkit/blob?file=docs/releases/0.16.8.md)

## 0.16.7 · Карточки Markdown и продолжение синхронизации / Markdown cards and sync recovery

- Исправлено распознавание примеров Markdown. В правилах типов записи появился отдельный формат Knowledge с обязательным дефисом и пробелами вокруг разделителя. Обновлены обработка сохранений в открытых заметках, исправление и аудит во время синхронизации, резервное копирование и быстрый старт.
- Markdown examples are excluded from card recognition. The rule editor offers a separate Knowledge format with a required dash and spaced separator. This release also updates open-file synchronization, issue repair and audit, backups and Quick Start.

[Release notes / Примечания к выпуску](https://gitflic.ru/project/dashiwak/rudonium-anki-toolkit/blob?file=docs/releases/0.16.7.md)

## 0.16.6 · Перенос карточек и синхронизация / Card migration and sync

- Обновлены окна переноса и настройки синхронизации. Конфликт правок в Obsidian и Anki получил код № 1. Остальные причины остановки синхронизации перечислены под номерами 2–8.
- Card migration dialogs and sync settings have been updated. Conflicting edits in Obsidian and Anki now use error code 1. The other sync issues use codes 2–8.

[Release notes / Примечания к выпуску](https://gitflic.ru/project/dashiwak/rudonium-anki-toolkit/blob?file=docs/releases/0.16.6.md)

## 0.16.5 Update 1 · Плашки синхронизации и окна исправления / Sync notices and repair dialogs

- Накопительная редакция от 3 декабря 2026 г. применима к рабочему клону 0.16.4 Update 1. Плашки показывают код ошибки, расположение и меню пропуска. В окне исправления видны все связанные блоки Obsidian и поля Anki.
- The cumulative update dated December 3, 2026 supports a 0.16.4 Update 1 checkout. Issue notices show the code, source location and skip menu. The repair dialog displays all linked Obsidian blocks and Anki fields.

[Release notes / Примечания к выпуску](https://gitflic.ru/project/dashiwak/rudonium-anki-toolkit/blob?file=docs/releases/0.16.5.md)

## 0.16.4 · Закрытие окон и ход операций / Dialogs and operation progress

- Update 1 от 2 декабря 2026 г. исправляет ошибку TypeScript TS2551 при сборке меню пропуска.
- Update 1 fixes TypeScript diagnostic TS2551 when building the skip menu.
- Update 1 также уточняет закрытие окон импорта ZIP, восстановления и массовых операций с ID. Результаты и команды отчётов остаются доступны после перехода к исходной записи.
- Update 1 also updates close behavior for ZIP import, recovery and bulk ID operations. Reports keep their results and actions when users navigate to the source record.

- Уточнены команды в редакторе исправлений, отчётах, быстром старте и мастерах переноса. При закрытии окна результат зависит от этапа операции.
- Repair dialogs, reports, Quick Start and migration wizards show actions specific to the current step. Progress views distinguish hiding the window from requesting a stop.

[Release notes / Примечания к выпуску](https://gitflic.ru/project/dashiwak/rudonium-anki-toolkit/blob?file=docs/releases/0.16.4.md)

## 0.16.3 · Плашки и исправление карточек / Notices and card repair

- Единый код ошибки, выбор области пропуска и копирование ID Anki. Все связанные блоки Markdown видны рядом со значениями Anki. Выбранные правки записываются после подтверждения.
- Error codes, skip choices and copying an Anki ID are available in the notice. Repair dialogs show all linked Markdown blocks alongside the Anki fields and save the selected edits.

[Release notes / Примечания к выпуску](https://gitflic.ru/project/dashiwak/rudonium-anki-toolkit/blob?file=docs/releases/0.16.3.md)

## 0.16.2 · Исправление карточек и окна синхронизации / Card repairs and sync dialogs

- В уведомлениях появился числовой код ошибки. Редактор группирует блоки Obsidian слева и поля Anki справа, а меню пропуска различает решение для записи и правило для типа ошибки.
- Sync notices display a numeric error code and a split skip button. Repair dialogs group Markdown blocks on the left and Anki fields on the right.

[Release notes / Примечания к выпуску](https://gitflic.ru/project/dashiwak/rudonium-anki-toolkit/blob?file=docs/releases/0.16.2.md)

## 0.16.1 · Профили Anki, журнал и перенос карточек / Profiles, history and migration

- Выбор профиля Anki доступен в настройках и быстром старте. В журнале появились фильтры по результату и типу ошибки. Мастер переноса поддерживает страницы Obsidanki и многострочные карточки Spaced Repetition.
- Select an Anki profile in Settings or Quick Start, filter sync history by result and issue number, and migrate Obsidanki pages and multiline Spaced Repetition cards.

[Release notes / Примечания к выпуску](https://gitflic.ru/project/dashiwak/rudonium-anki-toolkit/blob?file=docs/releases/0.16.1.md)

## 0.16.0 · Sync errors and repair / Ошибки синхронизации и исправление

- Review eight distinct sync issues, resolve field collisions and optionally back up a vault and its Anki collection before migration.
- Введены восемь типов ошибок, исправление коллизий и резервное копирование хранилища и коллекции Anki по выбору пользователя перед переносом.

[Release notes / Примечания к выпуску](https://gitflic.ru/project/dashiwak/rudonium-anki-toolkit/blob?file=docs/releases/0.16.0.md)

## 0.15.0 · Community review fixes / Исправления по проверке каталога Obsidian

- The plugin and the optional browser test suite now install from separate lockfiles. The settings tab uses Obsidian’s declarative API, and migration dialogs follow the language selected in Obsidian. The release workflow checks installability and attests the three installable assets individually.
- У плагина и дополнительных браузерных тестов теперь отдельные наборы зависимостей. Вкладка настроек использует декларативный API Obsidian, а окна переноса — язык приложения. При подготовке выпуска проверяются установка зависимостей и происхождение каждого из трёх установочных файлов.

[Release notes / Примечания к выпуску](https://gitflic.ru/project/dashiwak/rudonium-anki-toolkit/blob?file=docs/releases/0.15.0.md)

## 0.14.3 · Sync results with skips / Итоги синхронизации с пропусками

- The completion notice shows what changed, counts skipped notes and fields, and opens an audit for the affected deck. The export summary explains why fields were left for review.
- В итоговом уведомлении видно, какие изменения внесены и сколько записей и полей пропущено. Из него можно открыть аудит затронутой колоды. При экспорте указаны причины пропуска полей.

[Release notes / Примечания к выпуску](https://gitflic.ru/project/dashiwak/rudonium-anki-toolkit/blob?file=docs/releases/0.14.3.md)

## 0.14.2 · Field comparison and sync settings / Сравнение полей и настройки синхронизации

- Audit, export and bidirectional sync recognise generated file links and context. Equivalent HTML escaping in a link no longer raises a field conflict. The skip controls and audit now use the same issue names.
- Аудит, экспорт и двусторонняя синхронизация учитывают назначение ссылки на файл и контекста. Одинаковые ссылки с разным HTML-экранированием больше не вызывают конфликт. В настройках пропуска и аудите используются одинаковые названия причин.

[Release notes / Примечания к выпуску](https://gitflic.ru/project/dashiwak/rudonium-anki-toolkit/blob?file=docs/releases/0.14.2.md)

## 0.14.1 · Existing cards from Obsidian_to_Anki / Карточки из Obsidian_to_Anki

- The first launch identifies the settings source. Existing vocabulary blocks with a closing line such as `!--- 2026_05_28` retain their Anki note IDs during export and audit.
- В окне первого запуска указан источник копируемых настроек. При экспорте и аудите словарные блоки со строкой окончания `!--- 2026_05_28` сохраняют привязку к записи Anki.

[Release notes / Примечания к выпуску](https://gitflic.ru/project/dashiwak/rudonium-anki-toolkit/blob?file=docs/releases/0.14.1.md)

## 0.14.0 · Note IDs, migration and recovery / ID записей, перенос и восстановление

- Export and audit verify missing note IDs across the collection. Source navigation follows the current Markdown marker. You can configure which categories of errors to skip.
- Migrate selected records within one file, restore an Anki note at the chosen line and use separate IDs for questions in Markdown headings. The sync history has configurable retention and can undo supported changes.
- Экспорт и аудит перепроверяют отсутствующие ID во всей коллекции. Переход к исходнику находит актуальную строку с маркером. Для разных причин пропуска можно выбрать отдельные настройки.
- Мастер переносит выбранные записи из одного файла. При восстановлении записи можно выбрать строку курсором. Вопросы в заголовках имеют отдельные ID. В журнале можно настроить число записей и отменить поддерживаемые изменения.

[Release notes / Примечания к выпуску](https://gitflic.ru/project/dashiwak/rudonium-anki-toolkit/blob?file=docs/releases/0.14.0.md)

## 0.13.3 · Note types and export results / Типы записей и результаты экспорта

- Quick Start labels the configured note types. Export reports skipped notes and opens the audit for the configured deck.
- В быстром старте выделен раздел типов записей. В результатах экспорта видно число пропущенных записей и можно сразу проверить колоду из настроек.

[Release notes / Примечания к выпуску](https://gitflic.ru/project/dashiwak/rudonium-anki-toolkit/blob?file=docs/releases/0.13.3.md)

## 0.13.2 · Quick Start and note recovery / Быстрый старт и восстановление записей

- Quick Start checks the connection and lists configured note types. Deck audit can insert an edited Markdown draft at a selected line.
- Быстрый старт проверяет соединение и показывает настроенные типы записей. В аудите колоды можно отредактировать черновик и вставить запись в выбранную строку.

[Release notes / Примечания к выпуску](https://gitflic.ru/project/dashiwak/rudonium-anki-toolkit/blob?file=docs/releases/0.13.2.md)

## 0.13.1 · Migration and source recovery / Перенос настроек и восстановление записей

- Quick Start keeps deck and note type controls visible in narrow windows. Imported note type rules distinguish first-field defaults from custom file and context mappings.
- В «Быстром старте» выбор колоды и типа записи помещается в узком окне. При переносе настроек учитываются собственные назначения полей File и Context.
- Deck audit previews a missing Markdown block with its original Anki ID and file path. Copy the draft or restore a verified block to the selected file.
- В аудите колоды можно посмотреть блок Markdown с прежним ID Anki и путём к заметке. Черновик можно скопировать, а проверенный блок — добавить в выбранный файл.

[Release notes / Примечания к выпуску](https://gitflic.ru/project/dashiwak/rudonium-anki-toolkit/blob?file=docs/releases/0.13.1.md)

## 0.13.0 · Switching from Obsidian_to_Anki / Переход с Obsidian_to_Anki

- Resume setup after disabling the old plugin, keep block syntax and field assignments, and skip all missing-ID notices for the current scan. Backups can include a selected Anki deck.
- После отключения старого плагина Rudonium продолжает настройку, сохраняет блочный формат и назначения полей. Уведомления о ненайденных ID можно пропустить до конца текущей проверки. В резервную копию можно включить выбранную колоду Anki.

[Release notes / Примечания к выпуску](https://gitflic.ru/project/dashiwak/rudonium-anki-toolkit/blob?file=docs/releases/0.13.0.md)

## 0.12.4 · README

- Updated the English and Russian README feature lists and replaced the first RemNote card and its illustrations with an example about Yuri Gagarin.
- Обновлены списки возможностей в английском и русском README. Первая карточка RemNote и обе иллюстрации теперь посвящены полёту Юрия Гагарина.

[Release notes / Примечания к выпуску](https://gitflic.ru/project/dashiwak/rudonium-anki-toolkit/blob?file=docs/releases/0.12.4.md)

## 0.12.3 · Connection status and preview choices / Состояние подключения и выбор в предпросмотре

- Quick Start shows the Anki connection status and a copyable RemNote rule. The sync preview supports explicit skips alongside direction choices.
- В «Быстром старте» видны состояние подключения к Anki и правило RemNote для копирования. В предпросмотре синхронизации можно выбрать направление переноса или пропустить поле.

[Release notes / Примечания к выпуску](https://gitflic.ru/project/dashiwak/rudonium-anki-toolkit/blob?file=docs/releases/0.12.3.md)

## 0.12.2 · First card and sync conflicts / Первая карточка и конфликты синхронизации

- Added an illustrated RemNote tutorial and compact copy buttons in Quick Start. Vault scans quietly skip files without cards. Fixed cases where a later field edit was held for review.
- Добавлены иллюстрированный пример карточки RemNote и компактные кнопки копирования в «Быстром старте». Проверка хранилища пропускает файлы без карточек. Исправлены случаи, когда синхронизация откладывала более позднюю правку поля.

[Release notes / Примечания к выпуску](https://gitflic.ru/project/dashiwak/rudonium-anki-toolkit/blob?file=docs/releases/0.12.2.md)

## 0.12.1 · Settings layout / Оформление настроек

- Settings groups use a consistent width. Section controls appear on the left, and the help link on the right. Removed horizontal separators between settings.
- Разделы настроек выровнены по ширине. Кнопки управления разделами расположены слева, ссылка на помощь — справа. Убраны горизонтальные разделительные линии.
- Both READMEs introduce the plugin and its upstream source, followed by the existing benchmark in the second paragraph.
- В обеих версиях README обновлено описание плагина. Сведения об исходном проекте и результаты измерений объединены во втором абзаце.

[Release notes / Примечания к выпуску](https://gitflic.ru/project/dashiwak/rudonium-anki-toolkit/blob?file=docs/releases/0.12.1.md)

## 0.12.0 · Sync results and AnkiConnect setup / Результаты синхронизации и настройка AnkiConnect

- Removed circular imports from the scanner. Release checks now fail on ESLint or Rollup warnings.
- Sync messages identify the destination of each change. Quick Start includes a copyable AnkiConnect configuration.
- Устранены циклические импорты сканера. Предупреждения ESLint или Rollup останавливают проверку релиза.
- Уведомления сообщают, где изменились записи. В «Быстром старте» можно скопировать конфигурацию AnkiConnect.

[Release notes / Примечания к выпуску](https://gitflic.ru/project/dashiwak/rudonium-anki-toolkit/blob?file=docs/releases/0.12.0.md)

## 0.11.3 · Sync history / Журнал синхронизации

- Added optional field-level sync history, clearer operation summaries, settings group controls and spacing recovery for supported card separators.
- Добавлен журнал изменений полей при синхронизации. Обновлены уведомления, управление группами настроек и обработка пропущенных пробелов у разделителя карточки.

[Release notes / Примечания к выпуску](https://gitflic.ru/project/dashiwak/rudonium-anki-toolkit/blob?file=docs/releases/0.11.3.md)

## 0.11.2 · Migration and settings / Перенос карточек и настройки

- Updated the source formats and folder picker in card migration, grouped settings and clarified sync results.
- Обновлены список форматов и выбор папки в мастере переноса, группировка настроек и сообщения о результате синхронизации.

[Release notes / Примечания к выпуску](https://gitflic.ru/project/dashiwak/rudonium-anki-toolkit/blob?file=docs/releases/0.11.2.md)

## 0.11.1 · Settings layout / Расположение настроек

- Moved connection, bidirectional sync and directive settings, and added the repeat-export benchmark to both READMEs.
- Перенесены настройки подключения, двусторонней синхронизации и директив. В обе версии README добавлены результаты проверки повторного экспорта.

[Release notes / Примечания к выпуску](https://gitflic.ru/project/dashiwak/rudonium-anki-toolkit/blob?file=docs/releases/0.11.1.md)

## 0.11.0 · Bidirectional sync / Двусторонняя синхронизация

- Edits on the first sync after startup and linked fields with trailing punctuation.
- Обработка правок при первом запуске синхронизации и знаков в конце связанного поля.

[Release notes / Примечания к выпуску](https://gitflic.ru/project/dashiwak/rudonium-anki-toolkit/blob?file=docs/releases/0.11.0.md)

## 0.10.13 · First bidirectional sync / Первый двусторонний перенос

- Перенос правок после одностороннего экспорта, сохранение буквальных знаков равенства в конце вопроса и выравнивание настроек.
- Improved first bidirectional sync after an export, preserved trailing equals signs in linked text and aligned the settings page.

[Release notes / Примечания к выпуску](https://gitflic.ru/project/dashiwak/rudonium-anki-toolkit/blob?file=docs/releases/0.10.13.md)

## 0.10.12 · Bidirectional conflict handling / Двусторонняя синхронизация

- Выбор более поздней правки связанного поля, ручной выбор направления в предпросмотре и свёрнутые настройки синхронизации.
- Choose the later field edit when possible, review sync directions per field and reach both settings and support from the plugin.

[Release notes / Примечания к выпуску](https://gitflic.ru/project/dashiwak/rudonium-anki-toolkit/blob?file=docs/releases/0.10.12.md)

## 0.10.11 · Sync reliability / Надёжность синхронизации

- Mode switches and missed vault events now use the correct field history and Markdown contents for manual sync. An unavailable ID can be isolated on strict AnkiConnect versions.
- Исправлены сверка после смены режима, проверка внешних правок Markdown и обработка исчезнувшего ID при пакетном чтении Anki.

[Release notes / Примечания к выпуску](https://gitflic.ru/project/dashiwak/rudonium-anki-toolkit/blob?file=docs/releases/0.10.11.md)

## 0.10.10 Update 1 · Sync feedback and installation files / Синхронизация и установочные файлы

- Manual bidirectional sync reports its result even when the preview is off. A one-way export can send concurrent text edits from Markdown to the existing Anki note.
- При ручной двусторонней синхронизации виден результат. В одностороннем режиме при одновременных изменениях обычного текста учитывается предыдущая синхронизация.
- The language control appears above About. Questions and bug reports can be opened from About.
- Три файла для Obsidian находятся непосредственно в `install/`. Установочный ZIP для распространения создаётся при подготовке релиза.

[Release notes / Примечания к выпуску](https://gitflic.ru/project/dashiwak/rudonium-anki-toolkit/blob?file=docs/releases/0.10.10.md)

### 0.10.10 · Installation file checks / Проверка установочных файлов

- Исправлена остановка при переносе проверенной сборки в постоянную папку. Обновление определяет тип каждого пути перед чтением установочных файлов.
- Fixed a failure while moving a verified build into its final folder. The updater checks each path directly to distinguish directories from files.

[Release notes / Примечания к выпуску](https://gitflic.ru/project/dashiwak/rudonium-anki-toolkit/blob?file=docs/releases/0.10.10.md)

## 0.10.9 · Build cleanup / Очистка после сборки

- Зависимости npm устанавливаются во временную папку системы. Занятый файл в каталоге зависимостей больше не мешает подготовить и проверить установочный комплект.
- The builder installs npm dependencies in the system temporary directory. A locked dependency file can no longer block verification of the installation package during cleanup.

[Release notes / Примечания к выпуску](https://gitflic.ru/project/dashiwak/rudonium-anki-toolkit/blob?file=docs/releases/0.10.9.md)

## 0.10.8 · Source recovery / Восстановление исходников

- Исправлена остановка обновления при проверке `PROVENANCE.json`. Исходники для сборки восстанавливаются побайтно из проверенной базы и накопительного пакета.
- Fixed an update failure during verification of `PROVENANCE.json`. The updater now reconstructs the exact source bytes from a verified base and the cumulative package.

[Release notes / Примечания к выпуску](https://gitflic.ru/project/dashiwak/rudonium-anki-toolkit/blob?file=docs/releases/0.10.8.md)

## 0.10.7 · Source file checks / Проверка исходников

- Fixed a source update that could stop at an unchanged file in a synced Windows folder with the message `File changed while opening`.
- Исправлена ложная остановка обновления при чтении исходников в синхронизируемой папке Windows. Переход с комплекта 0.10.5.1 возможен сразу на 0.10.7.

[Release notes / Примечания к выпуску](https://gitflic.ru/project/dashiwak/rudonium-anki-toolkit/blob?file=docs/releases/0.10.7.md)

## 0.10.6 · Cumulative updates / Накопительные обновления

- Apply the private update and build the plugin in one step. The installer and source snapshot use the same three-part version as the Obsidian manifest.
- Prepare the release files from the selected verified build. The source archive includes the working files accepted for that version.
- Установочные файлы появляются в `Rudonium-Builds/0.10.6/install/rudonium-anki-toolkit/` после успешного обновления и сборки.
- Для публикации проверенного комплекта предусмотрена команда `Prepare-Release.cmd`.

[Release notes / Примечания к выпуску](https://gitflic.ru/project/dashiwak/rudonium-anki-toolkit/blob?file=docs/releases/0.10.6.md)

## 0.10.5 · Settings and sync preview / Настройки и предпросмотр

- With preview off, bidirectional sync applies eligible changes in the background. Conflicting fields and changes requiring a decision remain available in **Preview now**.
- The help link and sync mode are at the top of settings. Interface language is at the bottom.
- С выключенным предпросмотром безопасные изменения синхронизируются в фоне. Конфликты можно разрешить вручную в разделе «Синхронизация и проверка».
- Сборщик хранит проверенные результаты отдельно от исходников. [Build / Сборка](https://gitflic.ru/project/dashiwak/rudonium-anki-toolkit/blob?file=PUBLISHING.md)

[Release notes / Примечания к выпуску](https://gitflic.ru/project/dashiwak/rudonium-anki-toolkit/blob?file=docs/releases/0.10.5.md)

## 0.10.4 · Obsidian review fixes

- Use the Obsidian settings heading API and the supplied stylesheet across settings, previews and dialogs.
- Sanitize card preview markup and render settings labels as text.
- Preserve the plugin identifier, commands, note formats and sync-state files.

[Review and build notes](https://gitflic.ru/project/dashiwak/rudonium-anki-toolkit/blob?file=docs/releases/0.10.4.md)

## 0.10.3 · GitFlic preparation on Windows

- Exclude workspace state in nested upstream test vaults while preserving Markdown fixtures.
- Keep checked sources when a subsequent release check fails. Add an interactive FreeFileSync comparison for a SourceGit clone.

[Release notes](https://gitflic.ru/project/dashiwak/rudonium-anki-toolkit/blob?file=docs/releases/0.10.3.md)

## 0.10.2 · Smaller source and release kits

- Keep the active user guides in English and Russian. Earlier release changes are recorded below.
- Open the toolkit sources in `project/` with `Open-Source.cmd`. Build and release commands use these edits.
- Publish the generated repository with editable TypeScript in `src/`, the dependency lockfile and indexed third-party notices. The installation ZIP contains the plugin and its distribution notices.

[English and Russian release notes](https://gitflic.ru/project/dashiwak/rudonium-anki-toolkit/blob?file=docs/releases/0.10.2.md)

## 0.10.1 · Windows release packaging

- Fix GitFlic preparation failing after Rollup on files from the upstream Anki test profile.
- Keep a verified unpacked plugin in `install/rudonium-anki-toolkit/` beside the completed release ZIP.

## 0.10.0 · Public beta on GitFlic

- Correct the folder tree’s pagination control so it appears when there are more visible rows to display.
- Package the matching manifest and runtime for the same version, with a source tree and bilingual release materials for GitFlic.

## 0.9.8 · Empty answers and sync settings

- Apply an empty Anki answer to a linked vocabulary line and retain its options and note ID. Retire the additional regex field section.
- Honor the automatic preview preference and expose the same preference inside the preview. Keep decisions available for manual review.
- Select a default deck from Anki, edit folder tags in a tree and switch languages at the top of settings. Correct the project link, attribution and version display.

## 0.9.7 · Regex note fields and whole-page controls

- Sync editable extra fields on linked regex notes in a delimited section below the Anki note ID. Existing capture groups retain their field positions.
- Use the same command position below the first H1 for suspending or deleting a linked whole-page note with any supported ID location.
- Set shared page fields with the configured FROZEN marker and keep their values separate from the question and answer.

## 0.9.6 · Sync added and removed named fields

- Clear an additional Anki field when its previously synced line is removed from a linked START/END block or whole-page card. A one-way export preserves fields that were only filled in Anki.
- During bidirectional sync, insert newly populated Anki fields in Markdown and resolve simultaneous edits per field. Leave missing, empty fields out of Markdown.

## 0.9.5 · Choose fields for a card page

- Add a missing field to a marked page from the command palette. The picker uses the cached fields for its Anki note type and accepts multiline values. Choose **Insert and add another** to enter several fields in one window.
- When a manually entered field name is unknown, suggest eligible fields from the page’s note type and show close spellings first.
- Keep a page’s omitted optional fields in Anki and suppress the request to add those fields to Markdown.
- Require the YAML property `anki-page-ID` for page links. Report marked pages that still contain `rudonium-id` so the author can verify the existing number and rename the property before syncing.

## 0.9.4 · Page tags and named fields

- Accept an `anki-page` YAML tag or a `#anki-page` tag in normal Markdown, including below the private-notes boundary. The first H1 supplies the question in each layout.
- Use `anki-page-ID` for new YAML links. Recognize the existing `rudonium-id` property and preserve its Anki note number.
- Support optional multiline fields after a separate `<!--anki-fields-->` marker. Page authors can keep a free-form answer and use the fields already defined in their Anki note type.
- Fill the selected file-link and context fields on whole-page notes. The context includes the vault-relative path and question heading.

## 0.9.3 · Page ID locations

- Store new whole-page links in YAML by default. A saved preference to link below the heading remains effective.
- Add a third location for page links, a hidden comment after the public answer. The `@page` suffix identifies the page owner.
- Preview ID moves across the entire vault, select the pages to convert and create a verified full-vault ZIP before writing to Markdown.

## 0.9.2 · Whole-page cards

- Select the ID location for newly linked pages. Move an existing link from the active editor and keep its Anki note ID.
- Keep reference notes below an explicit end-of-answer marker.
- Use the selected ID location in the page migration wizard and check ownership before applying a link.

## 0.9.1 · Desktop build fix

- Fix the TypeScript error in custom-regex export when validating a matched block.
- Fix the two TypeScript errors in Quick Start that accessed storage methods missing from the pinned Obsidian type definitions.

## 0.9.0 · First public beta candidate

- Preserve table IDs across a formatting gap and detect ambiguous ID annotations in cells. Preview custom rules on the active note and batch destination deck lookups.
- Use GitFlic for support in the settings, command palette, documentation and package metadata.
- Put the standard GPLv3 text in LICENSE and the fork and upstream credits in NOTICE.md. Include runnable tests in the source kit and compare release assets with two clean builds.

## 0.8.10 · Test beta

- Keep table and page IDs linked through supported formatting changes. Reconcile questions and answers for the five-capture Knowledge pattern and preserve ID annotations when dating a link.
- Name a rule and check its matches on the active note before saving it. Restore automatic first-run setup and make routine bidirectional previews optional.
- Defer edits to notes selected in Anki Browse, batch deck checks and reconcile ambiguous creation responses before writing IDs.

## 0.8.9 · Test beta

- Start offline and offer Quick Start as a manual palette command.
- Author multiline answers with the delimiter wizard and review reversible custom Markdown changes before applying them.
- Preserve temporarily inactive model rules and fix tag reconciliation, interrupted exports, markup recognition, source field transfers and card lifecycle commands. Batch independently verified outbound field edits and reuse inbound snapshots before local writes.

## 0.8.8 · Test beta

- Pin current-file sync to the original file, including when switching editors.
- When there are no configured rules or explicit cards, offer Quick Start.
- Generate and test single-line delimiter rules using the current note type's fields. Verify the field mapping before export.
- Preserve all captured fields on linked regex cards and skip metadata in generated rules. Clear and report missing file/context field assignments without switching them to the first field.
- Diagnose conflicting file-level deck destinations before writing.

## 0.8.7 · Test beta

- Recheck active Markdown on export, recognise RemNote language markers, refresh moved-card links and open repair directly from a missing-ID notice.
- Consume confirmed deletion commands, preserve past deletion choices and checkpoint small edits with a per-profile journal.
- Start new setups with RemNote and an empty default tag. Clarify the automatic scanning interval.

## 0.8.6 · Test beta

- Choose from five after-deletion actions, including portable whole-card strikethrough and a hidden HTML comment. Existing preferences and previous archive formats are supported.
- Use a confirmed Anki note ID, profile and source fingerprint from a successful bidirectional sync as evidence before applying an external deletion to Markdown.

## 0.8.5 · Test beta

- Keep a confirmed deleted Anki note in Markdown with its original content, ID and a visible archive label. Existing installations retain their previous deletion preferences.
- Edit several shared Anki fields in one FROZEN block, with a complete preview and one editor change.

## 0.8.4 · Test beta

- Pause a specific Anki card with a configurable marker and reconcile its status in bidirectional sync.
- Consume confirmed deletion commands and optionally remove linked blocks or move card pages to trash.
- Choose the note type and field when editing shared values in a Markdown note.

## 0.8.3 · Test beta

- Add **Check cards without an ID** to the deck audit and the command palette. Look for a missing link on demand, review exact matches, then restore selected IDs to Markdown after a vault backup.
- Separate source-file preview from optional ID recovery in the migration wizard. Checking an existing ID and looking for a lost one are distinct actions.

## 0.8.2 · Test beta

- Migrate supported one-card files from Anki Forge, Anki Bridge by Aaron Ade, Anki AST Sync and Anki Exporter.
- Offer to restore a missing Anki note ID in the migration wizard. Each proposed link requires an individual confirmation and is checked again before the Markdown is written. Existing Rudonium page cards can also be checked for a lost ID.
- Add **Sync this card** to the current-card preview. Review and apply changes for the card under the cursor, including when the open note contains other cards.

## 0.8.1 · Test beta

- Document the supported single-file formats for each migration source, including cases that need manual review.
- Adopt a separate number for each local test build and advance the minor version for every public GitVerse beta.

## 0.8.0 · Public beta

- Add a migration wizard for Markdown card files from other Obsidian plugins. Open it from Quick Start, settings or the command palette.
- Preview the original and converted card, select files and create a full vault ZIP before rewriting Markdown. Linked pages keep their verified Anki note IDs, note types, decks and tags. Files requiring a decision remain available for review.

## 0.7.0 · Public beta

- Missing-ID notifications now show one affected card at a time. Skip advances to the next record. Opening a source line keeps the audit or repair available beside the editor.
- Review one mismatch at a time, compare a candidate in Anki and expand the deletion controls only when needed.
- Configure a note type by adding a rule, choosing a preset or entering a custom expression. Quick Start shows a card preview and saves one type and format.
- Add opt-in whole-page cards and new question/answer formats. Use the page heading as the question and keep the Anki ID immediately beneath it.
- Keep unchanged source files in the cache when switching from the current note back to a full bidirectional scan. Reuse validated checkpoints when their bytes match.
- Start new installations in English. Support and author details now point to dashiwak and the GitVerse issue tracker.
- Begin the public beta series at 0.7.0 with parallel English and Russian guides. Earlier 1.x entries below retain the original labels of the development builds.


## Rudonium Anki Toolkit 1.6.6

- Custom Regexp ID validation now runs when the parser accepts a match. The installer no longer looks for a particular RegexNote constructor or result declaration.
- When patching, type checking or bundling fails, the builder writes a diagnostic report to `Build/build-error.txt`.

## Rudonium Anki Toolkit 1.6.5

- Fixed an overly strict installer match when adding the numeric-ID guard to Custom Regexp parsing in src/file.ts. Typed declarations and multiline constructor arguments are accepted.
- Added a regression test for those source forms, ambiguous matches and protection against malformed IDs before a note can be treated as new.
- The production ID is `rudonium-anki-toolkit`. Updating an existing 1.6.4 installation uses the same plugin folder.

## Rudonium Anki Toolkit 1.6.4

- Changed the production ID to `rudonium-anki-toolkit`. Install 1.6.4 in its own folder and review the transfer from the previous desktop installation. The migration copies the saved sync state and verifies it before the first export.
- Preserved additional top-level settings data across migration, initialization and subsequent saves. Disabling the plugin during the first migration check cancels initialization.
- Fixed the editor check for saved Windows Markdown files. A CRLF file whose editor uses LF can now be exported and previewed. Unsaved edits still require attention.
- When adding a new ID to an inline card, the writer inserts a separator if the preceding character is part of a word or another non-space token. A repeated export can verify the existing link.
- ZIP import preview now reports an invalid pending-import journal. ZIP creation rechecks open editors before finishing and discards its incomplete output if a selected note acquires an unsaved edit during verification.


## Rudonium Anki Toolkit 1.6.3

The manifest, About section and project documentation now credit the «Знание» project for Rudonium maintenance. New transfer ZIPs use Rudonium in the suggested filename. The assembled npm package is named `rudonium-anki-toolkit`.

## Rudonium Anki Toolkit 1.6.2

The normal production build emits the release license notice as part of Rollup output. The source kit includes a command to build two clean copies and compare them with the desktop release. Updated attribution, disclosures and submission instructions cover the original plugin, bundled dependencies and fork eligibility.

## Rudonium Anki Toolkit 1.6.1

- Harmonized the fork license in prepared package and lock metadata while preserving exact original upstream notices and metadata.
- Added provenance/source hashes, inclusive installed-dependency notices, license banner and a distribution directory with legal materials after a successful build.
- Added About license/origin information, attribution and name-policy documentation; kept the upstream licensing ambiguity explicit.
- Preserved card parsing, IDs, caches, synchronization algorithms and settings compatibility. No anti-fork activation or runtime license requests.

## Rudonium Anki Toolkit 1.6.0

- Renamed the display name; kept the existing plugin ID, state files and numeric Anki links.
- New dated IDs use `ID: <number> | YYYY-MM-DD`; the common reader accepts previous plain and HTML forms. Invalid numeric markers stop that file before writing; invalid dates retain the link and produce warnings.
- Added optional Live Preview ID badges, explicit previewed HTML-wrapper conversion with verified ZIP backup, and Open Current Card in Anki.
- Restored the original relative order of core settings, grouped advanced tools in collapsible sections, and moved Interface Language into About.
- Kept visual settings out of the card cache key. Added model benchmarks for 20,000 linked notes and standalone ID-format tests.
- Excluded Future-Mobile from the desktop source package.

## 1.5.1

- Fixes the six TypeScript diagnostics reported during the Windows 1.5.0 build: undo evidence now narrows outgoing field values to strings, and optional export-rule properties retain explicit string types after validation.
- Preserves rule validation, existing Anki IDs and the strict build gate. ID folding is not part of this patch.

## 1.5.0

- Combines archive selection, transfer packages and backups in one settings group. Existing Obsidian.zip backups can be opened directly for selective transfer or restored into a new folder.
- Adds bounded, read-only backup metadata inspection and labels for full and selected snapshots. A standalone ZIP remains usable without its sidecar manifest.
- Recognizes the files wrapper only with a valid, unambiguous transfer package marker; ordinary vault folders named files keep their paths.
- Rejects Anki collection ZIPs in the Obsidian importer. Backup snapshots remain complete for their selected scope, independently of delta transfer settings.

## 1.4.0

- Focuses the active build on desktop. The unchanged 1.3.0 mobile source kit is retained in `Future-Mobile/`.
- Adds an Archiving and Transfer settings group with a searchable folder tree, multiple included roots, priority exclusions, attachment selection and a default output directory.
- Shows file counts and source sizes before creation and supports SHA-256 based changed-only packages for each saved scope.
- Applies folder selection to Obsidian backups only when explicitly enabled, labels selected-area copies and separates their backup schedule from full copies.
- Keeps archive preferences outside card-export cache fingerprints.

## 1.3.0

- Adds a portable mobile ZIP receiver and sender with current-vault replacement, per-file comparison, explicit phone/computer choices and deferred conflicts.
- Returns changed Markdown and attachments with the original desktop package marker, then accepts verified ID-only writeback from the desktop.
- Preserves originals and recoverable import journals through Obsidian Vault and DataAdapter APIs.
- Adds a desktop ZIP exchange launcher and verifies phone packages against the mobile reader limits.
- Adds separate mobile and combined build commands with TypeScript, portable dependency and bundle checks before replacing files.

## 1.2.0

- Adds reviewed import of Markdown and attachments from an ordinary ZIP with root-folder mapping, paged selection, and content comparison.
- Adds phone packages with a desktop baseline to classify phone, desktop, and simultaneous file edits.
- Keeps receipts for repeated ZIP versions, validates numeric Anki IDs, and backs up selected originals before applying changes.
- Recovers interrupted imports and guards subsequent export until recovery is complete.
- Opens the existing scoped Anki export preview after import. Both export directions retain their existing scope rules.

## 1.1.0

- Reviews changes to Cloze numbering and optional reverse cards before writing. The export report shows verified Anki card IDs after the change. Verified missing sources can be reviewed for suspending or resuming individual cards.
- Adds export rules to named folder profiles. Rules can match a folder, heading, and YAML property and configure note type, fields, tags, and deck.
- Adds searchable per-card audit statuses and an explicit read-only check of new card candidates.
- Resolves reviewed attachment name collisions across notes and compares selected local and Anki attachment copies on demand.
- Supports opt-in additional plain-text fields in bidirectional sync for linked `START … END` blocks and one-line cards. The note type must contain `Front` and `Back`.
- Supports guarded reversal of eligible field and tag operations from the one-way journal.
- Adds a connection and example preview wizard for a fresh installation, also available in settings.

## 1.0.0

- Introduces a distinct plugin ID and a first-run migration review from Export to Anki.
- Keeps desktop AnkiConnect integration, Markdown formats, exact-deck audit, and verified note bindings from the v17.10 line.
- Prepares reproducible source and separate release assets for catalog submission.
