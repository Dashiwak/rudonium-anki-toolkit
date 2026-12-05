[English](https://gitflic.ru/project/dashiwak/rudonium-anki-toolkit/blob?file=docs/en/quick-start.md) | [Русский](https://gitflic.ru/project/dashiwak/rudonium-anki-toolkit/blob?file=docs/ru/quick-start.md)

In **Quick Start**, connect and choose a name from the **Anki profile** list. Rudonium opens the collection in desktop Anki, verifies its name and shows its decks and note types in the same window. If Anki is offline, start it and click **Check Connection**. When the current deck or rules have unsaved changes, you can cancel the switch. A fixed vault binding changes only after Anki confirms the selected collection.

# Quick start

Your first export will send one card from a saved Markdown note to Anki.

When switching from Obsidian_to_Anki, choose **Copy settings**, then **Done**. You can transfer settings while Anki is closed. To back up separately, open **Archives, Backup and Transfer**. [Switch from Obsidian_to_Anki](https://gitflic.ru/project/dashiwak/rudonium-anki-toolkit/blob?file=docs/en/switch-from-obsidian-to-anki.md)

When setting up a new vault, Quick Start selects the first profile in the list from Anki. You can choose a different profile before saving. If Anki is closed, start it and choose **Check Connection**. In the profile settings, choose **Refresh list**.

Already have a collection of card files from another plugin? Run **Migrate card files** from the command palette. The [migration guide](https://gitflic.ru/project/dashiwak/rudonium-anki-toolkit/blob?file=docs/en/migrate-card-files.md) explains source formats, preview and backup.

On a new installation, Quick Start opens when Rudonium starts and when you reopen its settings, until you choose **Save Setup**. Earlier versions’ saved preferences to keep Quick Start closed are respected. If you imported your settings from Obsidian_to_Anki, your existing card format and file link and context fields are already configured. You can reopen it from **Anki Connection → Quick Start → Set up sync** or the **Quick Start** command. Anki can be offline when the wizard opens.

## Install or update

Download the install archive (`Rudonium-<version>.zip`) from the latest published release. Close Obsidian and extract the archive into your vault’s `.obsidian/plugins/`. Reopen the vault and enable the plugin in **Settings → Community plugins**. [GitFlic project](https://gitflic.ru/project/dashiwak/rudonium-anki-toolkit)

If Rudonium’s settings show a different version from the release you installed, close Obsidian and replace `main.js`, `manifest.json` and any stylesheet together from the same release in `.obsidian/plugins/rudonium-anki-toolkit/`. Keep your settings, caches and journals. Reopen the vault. To change the language, open **Interface and plugin information** and select **Interface Language**.

## Connect

1. On the same computer as Obsidian, open desktop Anki and choose **Tools → Add-ons → Get Add-ons**. Enter `2055492159`, confirm the installation and restart Anki. [AnkiConnect on AnkiWeb](https://ankiweb.net/shared/info/2055492159)
2. Open **Tools → Add-ons**, select **AnkiConnect** and click **Config**. Find `webCorsOriginList` and add `"app://obsidian.md"` to the array. Keep any existing entries and the rest of the configuration. With the default localhost entry, the array will look like this:

   ```json
   ["http://localhost", "app://obsidian.md"]
   ```

3. Save the configuration and restart Anki. Open the profile you want to study with and leave its collection open while using Rudonium. The plugin uses the local address `127.0.0.1`, port `8765` and the default AnkiConnect configuration with `apiKey` set to `null`.
4. Open **Quick Start**. It checks the connection on opening. If Anki is unavailable, start desktop Anki, open your profile and click **Check Connection**. If Anki is already running, check that AnkiConnect is enabled and allows the Obsidian origin. Once connected, verify the profile name and choose an ordinary deck.
5. The **Note types** section lists the types you have configured. For the first example, choose **Add note type** and select **Basic**, or **Edit** next to its existing rule. Choose **RemNote · single line** in the rule window and compare the sample with its front and back. Click **Save rule**. Back in Quick Start, choose **Save Setup**. If you imported a working rule, you can keep it and save your deck selection directly.

When you switch profiles in desktop Anki, return to Obsidian. Quick Start shows the deck and note types saved for that profile. A new profile starts with an empty rule list. Check the deck and click **Save Setup** before syncing. If the vault is bound to a particular profile, confirm the new binding under **Anki profile** first. **Sync scope → Sync Profile** controls which Markdown files are included.

After you save Quick Start, the confirmation lists the Anki note types configured for this vault. Select **Done** to close it.

On a new installation, bidirectional sync is off and the default tag field is empty. Enter a tag if you want it added to exported notes. **Auto-scan interval (minutes)** controls how often your notes are checked for export. Leave it at 0 to run scans manually.

In plugin settings, choose the default deck from the active Anki profile. A subdeck keeps its full name, such as `Knowledge::Deutsch`. If decks are unavailable, open Anki and refresh the list. To assign tags to a folder, use the arrow next to its parent or search by path. A button to show more folders appears only when expanded branches or search results contain more rows.

## Start a sync from the left ribbon

With Rudonium enabled and your Anki collection open, click ![Anki ribbon icon](../../Images/anki-ribbon-sync.png) on the far left of Obsidian. The command palette also has **Sync vault with Anki**. Both run the selected sync mode for the active folder profile. On a new installation that includes the entire vault. By default, Rudonium exports recognized Markdown cards to Anki. To test one card first, use the cursor action in the example below.

## Export one card

In a Markdown note inside your selected folder, enter this line and save the note.

```markdown
- Which Russian folk painting style do the red berries and golden leaves on the Rudonium Anki Toolkit logo resemble? :: Khokhloma
```

For a rule you can paste into the plugin settings, see the [RemNote regular expression](https://gitflic.ru/project/dashiwak/rudonium-anki-toolkit/blob?file=README.md#enter-the-remnote-rule-manually).

1. Put the cursor inside the example and run **Preview Current Card** from the command palette. Check its question, answer and deck.
2. Select **Sync this card**. Review the proposed creation and confirm the export. Rudonium writes the Anki note ID next to the card. Keep this ID with the card when editing it.
3. With the cursor still in the card, run **Open Current Card in Anki**. You can use the same preview to check a later edit in a note containing several cards. If you edited the Markdown after opening the preview, save it and reopen the preview.

The bidirectional preview checks notes that already have IDs. To add a new card, place the editor cursor inside it and choose **Preview new card at cursor** in the bidirectional preview. Review the card, choose **Sync this card** and confirm creation. Other drafts in the note stay available for later.

To exchange edits in both directions, enable **Sync settings → Bidirectional sync**. In the **Synchronization** section at the top, choose **Synchronize**. Export preview and deck audit can be opened separately from the same section. Under **Sync settings → Conflicting edits**, choose what to do when both sides edit one field. Expand **Sync errors** to select individual types. The switch on the same row changes all seven rules together. [Issue numbers, examples and repair actions](https://gitflic.ru/project/dashiwak/rudonium-anki-toolkit/blob?file=docs/en/sync-errors.md)

In a new vault the sync result closes after 5 seconds. Existing vaults keep their saved display time. Hover over the result or focus its buttons with the keyboard to pause the timer. **Close** dismisses the result immediately. When records were skipped, **Run Audit** opens the default deck configured in Rudonium. Under **Interface and plugin information** at the bottom of settings, you can turn automatic closing off or choose a delay from 1 to 300 seconds. Updates preserve your saved preference. Prompts that need your decision stay open.

## Sync one file

From the command palette, choose **Sync Current File with Anki**. One-way export processes recognised cards, including new ones, and sends authored fields from Markdown to Anki. To bring Anki edits back, use bidirectional sync. Turn on **Preview every sync** to review each plan. When both sides change the same field, review the conflicting field. Confirm deletions in the preview. Use the cursor action for a new card. Switching tabs keeps the original target file.

## Which files does a check use?

Your folder profile determines which notes are eligible for export. Imported file exclusion patterns apply to all profiles. You can edit them under **Sync scope**. When Rudonium verifies that an Anki ID belongs to one Markdown card, it checks the vault-wide index. A copy of the same ID in a different folder could otherwise direct an edit to the wrong card.

To check files downloaded by your cloud client, run **Check Folder after Cloud Sync** and choose a folder. The check reads Markdown in that folder and its subfolders. **Entire vault (/)** includes all folders. Cache cleanup checks the paths already recorded by Rudonium.

## Add another format

To export a line with four fields separated by a colon, open the rule for the note type and choose **Regular expression wizard** at the bottom of the window. Enter a sample and check each captured value against its Anki field in the preview. Choose **Use this format**, then **Save rule**. [Wizard example and supported direction](https://gitflic.ru/project/dashiwak/rudonium-anki-toolkit/blob?file=docs/en/card-formats.md#build-a-rule-from-a-separator)

In the plugin settings, open **Note type rules**. If note types or fields have changed in Anki, choose **Refresh note types**. To create a rule, choose **Add note type**. Select a note type from the active Anki profile and pick a format or enter a custom expression. The optional file link and context fields belong here. Choose destination fields and enable the corresponding **Add File Link** or **Add Context** setting to include that information. Save the rule. To change a format already assigned to a type, edit that type’s rule. [Markdown format examples](https://gitflic.ru/project/dashiwak/rudonium-anki-toolkit/blob?file=docs/en/card-formats.md)

For a **whole-page card**, select the page format for its Anki note type. Mark the note with `#anki-page` in normal Markdown, or add `anki-page` to the YAML `tags` property. Write the question in the first H1 and the answer below it. On first link the default ID location is the YAML property `anki-page-ID`. In the editor, **Add Anki page field…** lets you choose an extra field and enter a value. When upgrading a marked page that still has `rudonium-id`, rename that key to `anki-page-ID` and keep the original digits. [Page examples, optional fields and ID locations](https://gitflic.ru/project/dashiwak/rudonium-anki-toolkit/blob?file=docs/en/card-formats.md#whole-page)

```markdown
# Which Russian folk painting style do the red berries and golden leaves on the Rudonium Anki Toolkit logo resemble? #anki-page

Khokhloma.
```

## Recover an ID missing from Markdown

If a card you have already studied lost its ID in Obsidian, open the deck audit and choose **Check cards without an ID**. The audit checks the chosen deck within the active folder profile. To include cards assigned to different decks in that profile, run **Check cards without an ID** from the command palette. The search runs once per request, independently of ordinary synchronization and the initial audit.

Under **Ready to restore**, each suggestion matches the question, answer, note type and deck of exactly one Anki note with an ID available in the vault. **Needs manual review** lists conflicts. **No exact match** can include new drafts and previously exported cards whose fields, note type or deck have changed. Tick the links you recognize and choose **Restore selected IDs**. Rudonium creates a full vault ZIP and checks the links again before writing IDs into Markdown. Your Anki notes and review history stay in place.

## Restore an Anki note to Markdown

In the deck audit, open an **Note only in Anki** entry and choose **Restore Note in Obsidian**. Check the Anki profile and note ID. Use the copy button beside the ID to copy its digits. The button beside **Markdown draft** copies the current editable text, including your changes.

Check the destination path or choose another Markdown file. Use **Open Current File** to read the entire file, place the cursor on the insertion line and choose **Use This Line**. You can also enter a line number or select **End of File**. Review the draft and choose **Add**. Rudonium checks the source and the Anki note again before inserting. If the source changed, refresh the preview and verify the line. **Open Restored Note** takes you to the saved record.

## If Markdown has an ID but the Anki note is missing

Confirm that the expected profile is open in Anki. For code 2, choose **Review card link…** in the notice or deck audit. Choose **Unlink this card** to let the next export create a new Anki note for the card. Compare candidate fields before choosing a replacement ID. [Skip options and repair actions](https://gitflic.ru/project/dashiwak/rudonium-anki-toolkit/blob?file=docs/en/sync-errors.md)

[Suspension, deletion and shared fields](https://gitflic.ru/project/dashiwak/rudonium-anki-toolkit/blob?file=docs/en/card-controls.md)

## When an export sends nothing

With the RemNote preset, `- Which Russian folk painting style do the red berries and golden leaves on the Rudonium Anki Toolkit logo resemble? :: Khokhloma :: B=en_US` is one card. If the note type has a `BackLang` field, it receives `en_US`.

Place the cursor in the new line, open **Preview Current Card**, and choose **Sync this card**. After confirming creation, look for the Anki note ID in Markdown. A change in file size triggers a check. Adding a space around the separator can leave the exported fields identical, so there is nothing to write to Anki.

## Duplicate ID or interrupted export

If two Markdown cards carry the same ID, open **Review Duplicate Anki IDs**. Compare the listed source lines, keep the ID on its original card and save your changes. Use a link to refer to that card elsewhere. Choose **Recheck**, then sync the edited file.

If an export stopped after creating a note in Anki, open **Review Pending Anki Creations**. Check the profile, file and candidate in Anki before choosing **Recheck and Recover**. This links the original Markdown card to the recovered note.

## Back up and restore a vault

Under **Vault Backup**, choose **Create Backup Now**, or enable **Automatic backup before export** and set an interval in days. The default destination is the `Obsidian Anki Backups` folder beside the vault. **Include Anki collection** also backs up the active profile when the local desktop runtime supports SQLite online backup. Select your vault ZIP and choose **Restore to New Folder**. Open that folder in Obsidian to check the restored notes before copying anything back.

To add an Anki collection and media, open the relevant profile, enable **Include Anki collection** and choose **Create Backup Now**. If the collection is locked, quit Anki and choose **Continue copying** in Obsidian. Reopen Anki after the backup completes. If a scheduled backup encounters the lock during export, create the backup manually in Settings, then run sync again.

To save a deck separately, turn on **Include an Anki deck package**. Rudonium uses its default deck unless you select **Load decks** and choose another deck from the open Anki profile. Manual and scheduled backups save the chosen deck and its review schedule in `Deck.apkg` beside `Obsidian.zip`. Open or import `Deck.apkg` in Anki to restore it.

[Contact Rudonium support on GitFlic](https://gitflic.ru/project/dashiwak/rudonium-anki-toolkit/issue)

[Card statuses in a deck audit](https://gitflic.ru/project/dashiwak/rudonium-anki-toolkit/blob?file=docs/en/audit-card-statuses.md)
