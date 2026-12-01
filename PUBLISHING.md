# Build and release guide · Сборка и выпуск

## Build from public sources

Use Node.js 22.18 or later with npm. In the directory containing `manifest.json` and `package-lock.json`, run the commands below. The lockfile pins the dependencies. The first installation needs access to those packages.

```sh
npm ci
npm exec --offline -- tsc --noEmit
npm test
npm run build
```

Rollup writes `main.js` next to `manifest.json` and `styles.css`. All three belong to the same plugin version.

## Prepare a release from an owner update

1. Keep the permanent SourceGit checkout `rudonium-anki-toolkit`, `Rudonium-Incoming` and `Rudonium-Builds` in the same parent directory.
2. Keep the original update ZIP in `Rudonium-Incoming` and extract it into its own folder there. Run its `Apply-Update.cmd`. The command validates the input, reconstructs the target sources and builds them in temporary storage. Local revisions such as Update 1 use the same version directory. After success the tested assets are in `Rudonium-Builds/<version>/install/`.
3. Check the plugin in a test vault and Anki profile. Once you accept the build, run `Prepare-Release.cmd` in the current repository, or run `npm run release:prepare` there. The command checks the selected sources and previously built assets and places the publication files in `Rudonium-Builds/<version>/release/`. Keep the verified copy of the full source ZIP in `Rudonium-Incoming` for recovery.
4. Review and commit the matching source tree in SourceGit. Create the matching tag on that commit (e.g. `0.11.0`), then run `Rudonium-Incoming/Sync-GitHub-Release.cmd`. The command verifies the default branch and tag on GitFlic before synchronizing GitHub. Use the release notes and verified files below when publishing.

| Files in `release/` | Use |
| --- | --- |
| `main.js`, `manifest.json`, `styles.css` | Attach each file separately to the GitHub release for Obsidian. |
| `Rudonium-<version>-Install.zip` | Manual installation with distribution notices. |
| `Rudonium-<version>-Repository.zip` | Complete corresponding source snapshot. The same archive serves both remotes. |
| `SHA256SUMS.txt`, `RELEASE-NOTES.md`, `RELEASE-INFO.json` | Verify downloads, describe the release and identify the source used for the build. |

Attach the install ZIP to the GitFlic release. On GitHub, turn on **Settings → General → Features → Issues** for the public plugin repository. An administrator can apply the same setting with `gh repo edit Dashiwak/rudonium-anki-toolkit --enable-issues`. [GitHub repository settings](https://github.com/Dashiwak/rudonium-anki-toolkit/settings)

For GitHub, enable Actions and wait for the tagged commit’s **Build review candidate** run. The **attest** jobs sign each asset under its release filename and verify the tag, source commit and workflow. Download the run’s candidate artifact and attach the three files in its `install` folder, or check your local release files against those SHA-256 digests before attachment.

Publishing the GitHub release triggers a second check of the attached files against the tagged build. To repeat the check, open **Actions → Build review candidate → Run workflow**, select the release tag and enable **Compare the selected tag’s published release files with the build**. If the run failed, inspect the first failed step. A failed dependency installation, build, lint check or asset comparison prevents signing. You can verify a downloaded file with a current GitHub CLI, for example `gh attestation verify main.js --repo Dashiwak/rudonium-anki-toolkit --source-ref refs/tags/0.15.0` for tag 0.15.0. [GitHub artifact attestations](https://docs.github.com/en/actions/how-tos/secure-your-work/use-artifact-attestations/use-artifact-attestations)

## Сборка из исходников

В каталоге с `manifest.json` выполните четыре команды из начала инструкции. Нужны Node.js 22.18 или новее, npm и доступ к зависимостям из lock-файла. После сборки Rollup запишет `main.js` рядом с `manifest.json` и `styles.css`.

## Подготовка выбранной версии

1. Храните постоянный клон `rudonium-anki-toolkit`, входящие архивы `Rudonium-Incoming` и результаты `Rudonium-Builds` в трёх соседних папках.
2. Сохраните ZIP обновления в `Rudonium-Incoming` и распакуйте в отдельную папку. Запустите из неё `Apply-Update.cmd`. Локальные исправления, в том числе Update 1, используют ту же папку версии. После успешной проверки исходников и сборки возьмите плагин из `Rudonium-Builds/<версия>/install/`.
3. Проверьте плагин в тестовом хранилище Obsidian и профиле Anki. Когда выберете сборку для публикации, запустите `Prepare-Release.cmd` или `npm run release:prepare` из постоянного репозитория. Команда сверит исходники и готовые файлы сборки. Материалы для публикации появятся в `Rudonium-Builds/<версия>/release/`, а копия полного исходного архива — в `Rudonium-Incoming`.
4. Проверьте изменения в SourceGit и зафиксируйте соответствующие исходники. На этом коммите создайте тег с версией из манифеста, например `0.11.0`. Запустите `Rudonium-Incoming/Sync-GitHub-Release.cmd`. Команда подтверждает основную ветку и тег на GitFlic, затем сверяет и обновляет GitHub. Для GitHub прикрепите `main.js`, `manifest.json` и `styles.css` отдельными файлами. На GitFlic разместите установочный ZIP. Сохраните архив исходников в Incoming для следующих обновлений. Контрольная сумма каждого файла приведена в отдельной строке `SHA256SUMS.txt`. Описание для публикации находится в `RELEASE-NOTES.md`, сведения о сборке — в `RELEASE-INFO.json`.

В GitHub включите Issues в **Settings → General → Features**. Для администратора репозитория равнозначная команда — `gh repo edit Dashiwak/rudonium-anki-toolkit --enable-issues`. [Настройки репозитория](https://github.com/Dashiwak/rudonium-anki-toolkit/settings)

После отправки тега дождитесь успешного запуска **Build review candidate**. Задания **attest** подписывают каждый из трёх файлов под его именем в выпуске и проверяют тег, коммит и workflow. Скачайте артефакт кандидата из этого запуска и прикрепите к выпуску файлы из папки `install`. При использовании локальной сборки сначала сверьте три SHA-256 со сводками заданий.

После публикации релиза workflow сверит вложения GitHub с файлами, собранными из тега. Для повтора откройте **Actions → Build review candidate → Run workflow**, выберите тег и отметьте **Compare the selected tag’s published release files with the build**. При отказе посмотрите первый шаг с ошибкой. Для файла, скачанного из выпуска 0.15.0, команда проверки в актуальной GitHub CLI — `gh attestation verify main.js --repo Dashiwak/rudonium-anki-toolkit --source-ref refs/tags/0.15.0`.

[Установка](https://gitflic.ru/project/dashiwak/rudonium-anki-toolkit/blob?file=README.ru.md) · [Installation](https://gitflic.ru/project/dashiwak/rudonium-anki-toolkit/blob?file=README.md) · [Licenses and notices](NOTICE.md)
