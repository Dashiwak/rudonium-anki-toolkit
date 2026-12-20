[English](https://gitflic.ru/project/dashiwak/rudonium-anki-toolkit/blob?file=docs/en/quick-start.md) | [Русский](https://gitflic.ru/project/dashiwak/rudonium-anki-toolkit/blob?file=docs/ru/quick-start.md)

# Quick start

**Already connected?** Confirm the suggested rules and deck in **General → Quick Start**, then click **Save Setup**. In a Markdown note, enter `Capital of Austria? :: Vienna` on a separate line with no bullet. Save, place the cursor on the line and choose **Preview Current Card → Sync this card**. Confirm creation and keep the resulting ID.

A new profile can get four rules for matching Anki models. Use `::` for Basic, `:::` for a reversed pair or `{{c1::word}}` for a cloze. For Image Occlusion, select a vault image and choose **Create or edit card…**. If several models match a rule, choose a model explicitly or skip it.

[Task-based wiki in Russian](https://gitflic.ru/project/dashiwak/rudonium-anki-toolkit/blob?file=docs/wiki/Home.md) · [Formats](https://gitflic.ru/project/dashiwak/rudonium-anki-toolkit/blob?file=docs/en/card-formats.md) · [Sync issues](https://gitflic.ru/project/dashiwak/rudonium-anki-toolkit/blob?file=docs/en/sync-errors.md)

**Switching from Obsidian_to_Anki?** First [check your previous settings and IDs](https://gitflic.ru/project/dashiwak/rudonium-anki-toolkit/blob?file=docs/en/switch-from-obsidian-to-anki.md). Confirm the profile and deck. Compare your markers, separators, field order and file and context mappings before syncing.

## Profiles and rules

In **Quick Start**, check the connected Anki profile. Choosing another profile opens the collection in desktop Anki and loads its decks and note types. To select a fixed collection, choose **General → Pin profile to this vault** and confirm the binding.

**Cards** and **Quick Start** share the **Markdown rules** list. Click **Edit** beside a rule or expand a group to select one. In Quick Start, click **Save Setup** after editing rules.

For card files from another plugin, use **Tools → Migrate card files**. [Migration guide](https://gitflic.ru/project/dashiwak/rudonium-anki-toolkit/blob?file=docs/en/migrate-card-files.md)

## Install or update

Download the install archive (`Rudonium-<version>-Install.zip`) from the latest published release. Close Obsidian and extract the archive into your vault’s `.obsidian/plugins/`. Reopen the vault and enable the plugin in **Settings → Community plugins**. [GitFlic project](https://gitflic.ru/project/dashiwak/rudonium-anki-toolkit)

If Rudonium’s settings show a different version from the release you installed, close Obsidian and replace `main.js`, `manifest.json` and any stylesheet together from the same release in `.obsidian/plugins/rudonium-anki-toolkit/`. Keep your settings, caches and journals. Reopen the vault. To change the language, open **Interface** and select **Interface Language**.

## Connect

1. On the same computer as Obsidian, open desktop Anki and choose **Tools → Add-ons → Get Add-ons**. Enter `2055492159`, confirm the installation and restart Anki. [AnkiConnect on AnkiWeb](https://ankiweb.net/shared/info/2055492159)
2. Open **Tools → Add-ons**, select **AnkiConnect** and click **Config**. Find `webCorsOriginList` and add `"app://obsidian.md"` to the array. Keep any existing entries and the rest of the configuration. With the default localhost entry, the array will look like this:

   ```json
   ["http://localhost", "app://obsidian.md"]
   ```

3. Save the configuration and restart Anki. Open the profile you want to study with and leave its collection open while using Rudonium. The plugin uses the local address `127.0.0.1`, port `8765` and the default AnkiConnect configuration with `apiKey` set to `null`.
4. Open **Quick Start**. It checks the connection on opening. If Anki is unavailable, start desktop Anki, open your profile and click **Check Connection**. If Anki is already running, check that AnkiConnect is enabled and allows the Obsidian origin. Once connected, verify the profile name and choose an ordinary deck.
5. Review the suggested **Markdown rules**. Keep Basic with `::` for the first example. Keep RemNote if it is already configured. Resolve ambiguous types or choose **Skip**, then **Save Setup**.

### Four starter rules

Use `Question :: Answer` for Basic, `Word ::: Translation` for a reversed pair or `{{c1::Vienna}} is in {{c2::Austria}}.` for Cloze. Use spaces around the two-field separators. For Image Occlusion place the cursor on an image embed such as `![[House.png]]`, open **Create or edit card…** in the editor menu, draw masks and check the preview. Editing changes only the note until you sync.

Existing profiles can add rules in **Cards**. Choose **Edit** to change a separator. If there is a conflict, change one rule and preview again. Review existing rows with IDs before changing separators. [Details and limits](https://gitflic.ru/project/dashiwak/rudonium-anki-toolkit/blob?file=docs/releases/0.17.4.md)

When you switch profiles in desktop Anki, return to Obsidian. Quick Start shows the deck and note types saved for that profile. Quick Start proposes compatible rules for a new profile. Check the deck and click **Save Setup** before syncing. If the vault is bound to a particular profile, confirm the new binding under **General** first. **Sync scope → Sync Profile** controls which Markdown files are included.

After you save Quick Start, the confirmation lists the Anki note types configured for this vault. Select **Done** to close it.

On a new installation, bidirectional sync is off and the default tag field is empty. Enter a tag if you want it added to exported notes. **Auto-scan interval (minutes)** controls how often your notes are checked for export. Leave it at 0 to run scans manually.

In plugin settings, choose the default deck from the active Anki profile. A subdeck keeps its full name, such as `Knowledge::Deutsch`. If decks are unavailable, open Anki and refresh the list. To assign tags to a folder, use the arrow next to its parent or search by path. A button to show more folders appears only when expanded branches or search results contain more rows.

## Start a sync from the left ribbon

With Rudonium enabled and your Anki collection open, click **R** on the far left of Obsidian. The command palette also has **Sync vault with Anki**. Both run the selected sync mode for the active folder profile. On a new installation that includes the entire vault. By default, Rudonium exports recognized Markdown cards to Anki. To test one card first, use the cursor action in the example below.

Right-click **R** for the sync preview, audit, journal and settings. In the editor, open the **Rudonium Anki Toolkit** context menu. Available actions depend on the cursor position and whether the card has an ID.

New installations start with five commands. Upgrades keep the full set for hotkey compatibility. Under **Interface → Commands in the Obsidian palette**, select **Basic** for the short list or **Custom → Configure…** to choose individual actions. Re-enable a command to use its hotkey again.

Under **Sync**, select **Run audit**. The audit checks the current deck without exporting and links each issue to its source line.

## Export one card

In a Markdown note inside your selected folder, enter this line and save the note.

```markdown
Which Russian folk painting style do the red berries and golden leaves on the Rudonium Anki Toolkit logo resemble? :: Khokhloma
```

For a rule you can paste into the plugin settings, see the [RemNote regular expression](https://gitflic.ru/project/dashiwak/rudonium-anki-toolkit/blob?file=README.md#enter-the-remnote-rule-manually).

1. Put the cursor inside the example and run **Preview Current Card** from the command palette. Check its question, answer and deck.
2. Select **Sync this card**. Review the proposed creation and confirm the export. Rudonium writes the Anki note ID next to the card. Keep this ID with the card when editing it.
3. With the cursor still in the card, run **Open Current Card in Anki**. You can use the same preview to check a later edit in a note containing several cards. If you edited the Markdown after opening the preview, save it and reopen the preview.

On the **Sync** tab, choose **Preview**. In bidirectional mode, the count at the top shows the notes affected by your current choices. Multiple changed fields for the same ID count once. Expand a row to compare both values. Changing a direction or skipping a field updates the plan. Review any deletions before choosing **Apply Sync**. Open **Preview settings** to show the preview on every run.

The bidirectional preview checks notes that already have IDs. To add a new card, place the editor cursor inside it and choose **Preview new card at cursor** in the bidirectional preview. Review the card, choose **Sync this card** and confirm creation. Other drafts in the note stay available for later.

On the **Sync** tab, check the direction and scope. Choose **Preview** to review planned changes or **Synchronize** to start syncing. To exchange edits in both directions, enable **Bidirectional sync**. Use **Conflicting edits** to choose what happens when both sides edit one field. When bidirectional sync is off, the conflict policy and automatic preview are hidden. Manual preview remains available. Under **Error handling**, configure each of the seven error types individually or use the switch to change all seven together. [Issue numbers, examples and repair actions](https://gitflic.ru/project/dashiwak/rudonium-anki-toolkit/blob?file=docs/en/sync-errors.md)

In a new vault the sync result closes after 5 seconds. Existing vaults keep their saved display time. Hover over the result or focus its buttons with the keyboard to pause the timer. **Close** dismisses the result immediately. When records were skipped, **Run Audit** opens the default deck configured in Rudonium. Under **Interface**, you can turn automatic closing off or choose a delay from 1 to 300 seconds. Updates preserve your saved preference. Prompts that need your decision stay open.

## Sync one file

From the command palette, choose **Sync current note**. One-way export processes recognised cards, including new ones, and sends authored fields from Markdown to Anki. To bring Anki edits back, use bidirectional sync. Turn on **Preview every sync** to review each plan. When both sides change the same field, review the conflicting field. Confirm deletions in the preview. Use the cursor action for a new card. Switching tabs keeps the original target file.

## Which files does a check use?

Your folder profile determines which notes are eligible for export. Imported file exclusion patterns apply to all profiles. You can edit them under **Sync scope**. When Rudonium verifies that an Anki ID belongs to one Markdown card, it checks the vault-wide index. A copy of the same ID in a different folder could otherwise direct an edit to the wrong card.

To check files downloaded by your cloud client, run **Check Folder after Cloud Sync** and choose a folder. The check reads Markdown in that folder and its subfolders. **Entire vault (/)** includes all folders. Cache cleanup checks the paths already recorded by Rudonium.

## Add another format

To add another rule for the same Anki note type, edit the existing standard rule and open **Card format → With @ marker**. Choose **Table** or **Text block**, map the fields and select **Add rule**. The original rule stays in place. In Quick Start, select **Save settings** to apply the new rule.

Use the radio buttons in the marker editor to switch between **Table** and **Text block**. Leave the marker blank to use the placeholder (`@words` in English). If the marker is already in use, choose a different one. Include the saved marker in your Markdown.

To set up a table, enter a marker such as `@words`, choose **Table**, and select fields from the Anki note type. Turn off **Use Anki field names** to enter custom headings. Use the preview as a template. Leave the ID Anki cell empty for a new record. The plugin fills it after Anki confirms creation. For a single record, add a **Text block** rule such as `@term` and enter the labeled lines shown in the preview. Both rules can use the same Anki note type. Save the settings in Quick Start to apply your changes.

To export a line with four fields separated by a colon, open the rule for the note type and choose **Regular expression wizard** at the bottom of the window. Enter a sample and check each captured value against its Anki field in the preview. Choose **Use this format**, then **Save rule**. [Wizard example and supported direction](https://gitflic.ru/project/dashiwak/rudonium-anki-toolkit/blob?file=docs/en/card-formats.md#build-a-rule-from-a-separator)

In the plugin settings, open **Note type rules**. If note types or fields have changed in Anki, choose **Refresh note types**. For a preset or custom regular expression, choose **Add rule → Card format → Regular expression**, select an Anki note type and choose a format. The optional file link and context fields belong here. Choose destination fields and enable the corresponding **Add File Link** or **Add Context** setting to include that information. Save the rule. To change a format already assigned to a type, edit that type’s rule. [Markdown format examples](https://gitflic.ru/project/dashiwak/rudonium-anki-toolkit/blob?file=docs/en/card-formats.md)

For a **whole-page card**, select the page format for its Anki note type. Mark the note with `#anki-page` in normal Markdown, or add `anki-page` to the YAML `tags` property. Write the question in the first H1 and the answer below it. On first link the default ID location is the YAML property `anki-page-ID`. In the editor, **Add Anki page field…** lets you choose an extra field and enter a value. When upgrading a marked page that still has `rudonium-id`, rename that key to `anki-page-ID` and keep the original digits. [Page examples, optional fields and ID locations](https://gitflic.ru/project/dashiwak/rudonium-anki-toolkit/blob?file=docs/en/card-formats.md#whole-page)

```markdown
# Which Russian folk painting style do the red berries and golden leaves on the Rudonium Anki Toolkit logo resemble? #anki-page

Khokhloma.
```

## Recover an ID missing from Markdown

If a card you have already studied lost its ID in Obsidian, open the deck audit and choose **Check cards without an ID**. The audit checks the chosen deck within the active folder profile. To include cards assigned to different decks in that profile, open **Tools → Cards without IDs**. The search runs once per request, independently of ordinary synchronization and the initial audit.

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
