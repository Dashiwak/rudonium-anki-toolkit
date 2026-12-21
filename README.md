[English](https://gitflic.ru/project/dashiwak/rudonium-anki-toolkit/blob?file=README.md) | [Русский](https://gitflic.ru/project/dashiwak/rudonium-anki-toolkit/blob?file=README.ru.md)

# Rudonium Anki Toolkit

Turn Markdown notes in Obsidian into Anki flashcards for spaced repetition. Preview what will change, export cards to desktop Anki, or turn on bidirectional sync to bring edits back into Obsidian.

**[Version 0.18.0](https://gitflic.ru/project/dashiwak/rudonium-anki-toolkit/blob?file=docs/releases/0.18.0.md)** checks AnkiConnect responses when refreshing note types and distinguishes files from folders when you add audio or images. Your existing card rules stay in place.

Rudonium keeps a file index to speed up repeat exports. In a benchmark with 20,000 previously exported cards in 20,000 unchanged Markdown files, a one-way vault scan took **0.16 s with Rudonium** and **54.1 s with Obsidian_to_Anki**. 

Development and support are on GitFlic. GitHub mirrors the source code and hosts releases for Obsidian. Please use GitFlic Issues for bug reports, questions, and feature requests. [GitFlic Issues](https://gitflic.ru/project/dashiwak/rudonium-anki-toolkit/issue) · [GitFlic repository](https://gitflic.ru/project/dashiwak/rudonium-anki-toolkit) · [GitHub mirror](https://github.com/Dashiwak/rudonium-anki-toolkit)

[Documentation](https://gitflic.ru/project/dashiwak/rudonium-anki-toolkit/blob?file=docs/README.md) · [Quick start](https://gitflic.ru/project/dashiwak/rudonium-anki-toolkit/blob?file=docs/en/quick-start.md) · [Migrate existing card files](https://gitflic.ru/project/dashiwak/rudonium-anki-toolkit/blob?file=docs/en/migrate-card-files.md) · [Suspension, deletion, and shared fields](https://gitflic.ru/project/dashiwak/rudonium-anki-toolkit/blob?file=docs/en/card-controls.md) · [Release notes](https://gitflic.ru/project/dashiwak/rudonium-anki-toolkit/blob?file=CHANGELOG.md) · [Wiki (Russian)](https://gitflic.ru/project/dashiwak/rudonium-anki-toolkit/blob?file=docs/wiki/Home.md)

## What you can do

- Write cards on a single line, in a marked block, or on **a dedicated page**. For several questions in one note, use the heading format and add `#anki-section` to each question heading. The text below the heading is its answer. Choose a built-in Markdown format for an Anki note type or define your own with a regular expression. You can map several tables and text blocks to the same note type using distinct markers such as `@words`.
- Sync supported fields in either direction. With **bidirectional sync** enabled, an edit to a linked field in Anki can update the corresponding text in Obsidian. Preview each affected note, the fields that will change and the direction of each change. Filter the sync log by result or identify a card by the beginning of its first field.
- **Attach audio** to a question or answer, for example `das Haus ![[Audio/Haus.mp3]] :: house`. Sync audio files in either direction or use a dedicated `Audio` field.
- **Create cloze and image occlusion cards** in the Obsidian editor. Draw masks over an image without changing the original file.
- **Audit a deck** to find missing links, duplicate first fields, duplicate IDs and other sync errors. Review the matching source or Anki note before repairing its link. [Sync errors and repairs](https://gitflic.ru/project/dashiwak/rudonium-anki-toolkit/blob?file=docs/en/sync-errors.md)
- **Preview an export**, check the destination deck, and choose which files to send. Map folders to decks to keep different subjects in separate decks.
- **Sync a single card**. Place the cursor in the card, run Preview Current Card, then choose Sync this card to review and apply the changes.
- **Back up a vault** or selected folders, and transfer Markdown files and attachments in a ZIP archive.
- **Migrate existing card files** from supported plugins. Preview the records found in each file, select the ones to convert and keep the existing links to Anki. [Supported formats and examples](https://gitflic.ru/project/dashiwak/rudonium-anki-toolkit/blob?file=docs/en/migrate-card-files.md)
- Cards created with **Obsidian_to_Anki** can continue syncing in their existing format. Import your settings and review the field mappings in Quick Start. Your existing rules take precedence over suggested presets. Keep the existing Anki note IDs to preserve links and review history.

## Setup

1. Open desktop Anki on the computer where you use Obsidian. Select the Anki profile where you want to study your cards. [Download Anki](https://apps.ankiweb.net/)
2. In Anki, open **Tools → Add-ons → Get Add-ons**, enter `2055492159`, and restart Anki. If AnkiConnect is already installed, check that it is enabled. [AnkiConnect on AnkiWeb](https://ankiweb.net/shared/info/2055492159)
3. Open **Tools → Add-ons**, select **AnkiConnect**, and click **Config**. Add `"app://obsidian.md"` to the `webCorsOriginList` array. Keep your existing entries and other settings. This example shows the default local connection with Obsidian added.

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

4. Save the configuration, restart Anki, and leave the selected profile open while you work in Obsidian.
5. Open your vault in desktop Obsidian **1.15.1 or later**. Under **Settings → Community plugins**, enable community plugins if prompted. Choose **Browse** and search for **Rudonium Anki Toolkit**. If it is listed, click **Install**, then **Enable**. You can also install from the release ZIP as described below. [Download Obsidian](https://obsidian.md/)
6. The plugin starts in English. To change the language, open **Interface → Interface Language** in its settings and reload the plugin to update command names. Open **General → Quick Start** and wait for the automatic connection check. Verify that the profile name matches the one open in Anki. Continue with **Set up your first card** below to choose your deck, note type, and card format.

After you enable Rudonium, look for the **R** button ![Anki ribbon icon](Images/anki-ribbon-sync.png) on the far left of Obsidian. Left-click to run sync for the folders in your active folder profile, which initially covers the entire vault. Right-click for quick actions. To try syncing just one card first, follow **Set up your first card** below.

### Manual installation from a release ZIP

1. Open the release you want on GitFlic and download `Rudonium-<version>-Install.zip`. [GitFlic project](https://gitflic.ru/project/dashiwak/rudonium-anki-toolkit)
2. Extract the ZIP into your vault’s `.obsidian/plugins/` folder. Inside `rudonium-anki-toolkit/` you should see `main.js`, `manifest.json`, and `styles.css`. If your vault uses a custom configuration folder, use that folder in place of `.obsidian`.
3. Open **Settings → Community plugins** and enable **Rudonium Anki Toolkit**. To update an existing installation, close Obsidian, replace the release files in the existing plugin folder, and reopen the vault. Check the version in the plugin settings.

## Set up your first card

**Quick Start** suggests rules for compatible Anki note types. Try `Capital of Austria? :: Vienna` for a basic card or `das Haus ::: house` for a card and its reverse. Write either example on its own line without a bullet. The RemNote example below shows how to use a bullet instead.

A RemNote-style card fits on one line. The question goes before `::` and the answer after it. This example uses the **Basic** Anki note type, which has two fields, **Front** and **Back**.

1. **Choose the deck and note type.** Open **Quick Start** and choose an ordinary deck, such as **Default**. Under **Markdown rules**, select **Edit** beside **Basic**. If there is no rule yet, select **Add rule**. In the rule window choose **Basic** and **RemNote · single line**. Check the question about the Rudonium logo and its answer. Choose **Save rule**, then **Save Setup** in Quick Start.
2. **Write one card.** Create a Markdown note in a folder included in your sync profile. Paste just this line into the editor as ordinary text and save the note.

   ```markdown
   - Which Russian folk painting style do the red berries and golden leaves on the Rudonium Anki Toolkit logo resemble? :: Khokhloma
   ```

3. **Preview and export.** Leave bidirectional sync off for this example (the default). Place the cursor on the card, open the command palette, and run **Preview Current Card**. Check the destination deck. **Front** should read `Which Russian folk painting style do the red berries and golden leaves on the Rudonium Anki Toolkit logo resemble?` and **Back** should read `Khokhloma`. Choose **Sync this card**, review the proposed creation, and click **Export Changes**.
4. **Find the ID.** After a successful export, switch the note to **Source mode**. Rudonium writes the ID assigned by Anki directly below the card. Your number will be different.

   ```markdown
   - Which Russian folk painting style do the red berries and golden leaves on the Rudonium Anki Toolkit logo resemble? :: Khokhloma
   <!--ID: 1795150951806-->
   ```

   By default the ID is an HTML comment, hidden in Reading view. With **ID Comments** turned off, the line reads `ID: 1795150951806` instead. Leave your generated ID in place when editing the question or answer. To see the linked note in Anki, place the cursor on the card and run **Open Current Card in Anki**.

![The Rudonium logo and a RemNote card about its Khokhloma motif, before and after export to Anki.](Images/remnote-first-card-en.png)

### Enter the RemNote rule manually

If you selected the preset above, the rule is already saved. To enter the same expression by hand, open the plugin settings and select **Cards → Markdown rules**. Next to **Basic**, click **Edit**. If it has no rule yet, click **Add rule** and select **Basic**. Under **Card format**, choose **Regular expression**. Paste the following line into **Regular expression**, exactly as shown, then click **Save rule**.

```regex
^(?:[-*+][ \t]+)?((?!::)[^\s](?:(?:(?!::)[^\r\n])*?(?!::)[^\s])?)[ \t]*::(?!:)[ \t]*((?!::)[^\s](?:(?:(?!::)[^\r\n])*?(?!::)[^\s])?)(?:[ \t]*::[ \t]*(?:R|[FB]=[a-z]{2,3}\\?_[A-Z]{2}\.?))*[ \t]*(?=\r?$)
```

The first capture group fills the first Anki field (the question), and the second fills the next field (the answer). Paste only the expression into the setting, without surrounding slashes or flags. In your Markdown note, enter the question and answer as in step 2. [More card formats](https://gitflic.ru/project/dashiwak/rudonium-anki-toolkit/blob?file=docs/en/card-formats.md)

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
