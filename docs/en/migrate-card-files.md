[English](https://gitflic.ru/project/dashiwak/rudonium-anki-toolkit/blob?file=docs/en/migrate-card-files.md) | [Русский](https://gitflic.ru/project/dashiwak/rudonium-anki-toolkit/blob?file=docs/ru/migrate-card-files.md)

# Migrate card files from another plugin

Use the wizard to convert a whole-page card or to select individual cards within a Markdown file. The preview shows the source plugin, file path and starting line for each card extracted from a larger file. Open **Compare Markdown** and check the question, answer and ID before selecting the card. Your files keep their paths.

Cards written for Obsidian To Anki use Rudonium’s normal export, including block and inline cards and the original Anki IDs. Import your original plugin settings to keep custom delimiters, regular expressions and field mappings. For existing Rudonium pages, select their Anki note type for the whole-page format and use normal export. For a lost page ID, use **Check cards without an ID** from the deck audit.

When you first enable Rudonium in a vault that uses Obsidian_to_Anki, open **Settings → Community plugins** and turn off **Obsidian_to_Anki**. Rudonium detects the change and offers **Copy settings**. Select it to copy your saved configuration and resume exporting from the ribbon. Closing the migration window leaves a **Switch to Rudonium** button in the ribbon so you can return to it.

## Start the wizard

1. Save open Markdown edits. Disable the plugin that previously synchronized these files. Keep its settings and data in the vault for the backup. Keep Yanki disabled for migrated folders. If its own ID disappears, a later Yanki sync can delete and recreate an Anki note, losing its review history. [Yanki’s explanation of note IDs](https://github.com/kitschpatrol/yanki-obsidian#can-i-delete-the-noteid)
2. Open the original Anki profile with AnkiConnect running. Run **Migrate card files** from the command palette, or open **Card file migration → Set up migration** in Rudonium settings.
3. **Folder to search** starts at **Entire vault**. Click it and type part of a folder name or path, or expand the folder tree. Press Enter to select an exact path or a unique match. Use the arrow keys or click **Choose** for other matches. The wizard still checks for duplicate IDs across the vault. To detect Yanki IDs automatically, keep the disabled Yanki installation in the vault. To include unmarked Yanki files, select **Yanki** and its original folder. If that folder was the vault root, explicitly choose **Entire vault including unmarked Yanki files**. Folders suggested from existing `noteId` properties are search hints. A horizontal rule alone does not establish that a file was a flashcard.
4. Choose the default Anki note type for new cards. If **Note type rules** already assigns `@page`, use that type. Otherwise the wizard can add page recognition alongside an existing regular expression. Select **Preview files**. Rudonium verifies the IDs already present and lists eligible cards without an ID under **Not checked**.
5. To include cards without an ID, choose **Check cards without an ID**. This searches once in the selected migration scope. Review any proposed links individually. In **Ready**, select the cards to convert. If you select a card that was never exported, confirm that its first normal export can create an Anki note. **Needs review** explains why a card was set aside. **Already supported** lists native cards, including any foreign-looking file that already exports through an active note type rule.
6. Choose an external backup folder and select **Back up and convert**. Keep the displayed ZIP path. Open a converted file and preview its next export to check the Anki note and destination.

## Recover a missing note ID

After choosing **Check cards without an ID**, select **Exact Anki match**. Expand the proposed Anki note to read the question and answer, then check its type, deck and numeric ID. Tick **Link to this note** beside that card if it is your original record. Each checkbox confirms one source card and one ID. **Select all ready cards** leaves these link decisions to you. A fresh preview clears earlier link confirmations.

The wizard offers a link when both fields, note type and deck match exactly and one available Anki note qualifies. Where the file carries no original type or deck, check your selected type and the destination deck for that file before searching. It checks for existing ID references across the vault, including outside the selected folder. After verifying the ZIP the wizard checks the proposed link again before writing it into Markdown. Subsequent exports can update the original Anki note and retain its review history. Different answers, multiple matches or another file already using the ID require manual review.

For cards already in Rudonium format, you can run **Check cards without an ID** directly from a deck audit or the command palette. A whole-page card keeps its first H1 and page tag and the recovered ID uses the location selected in **Anki ID Markers**. If you are moving cards from another plugin, run the check in the migration wizard so it reads their original format. [Recover an ID in Rudonium](https://gitflic.ru/project/dashiwak/rudonium-anki-toolkit/blob?file=docs/en/quick-start.md#recover-an-id-missing-from-markdown)

## Which files can be converted?

| Source | Supported input | Details to check |
| --- | --- | --- |
| Yanki (Basic) | One file per card with a question, blank line, `---` and answer. A linked note has a YAML `noteId`. | Reversed, typed-answer and cloze templates require manual review. |
| Flashcards v1/v2 by reuseman | A `#card` question or heading, `[!CARD]` callout or fenced `flashcard` block. Explicitly selecting this source also enables basic `Q::A` lines. | A v1 numeric anchor may hold a note ID. A v2 `^q-…` link needs its own numeric `nid` in the YAML `flashcards` map. Reminders, reversed cards and cloze require review. A supported YAML `test` cue applies to a whole file. |
| Deck To Anki | Whole files with `deckType: card` or `title`; individual heading sections in `head` mode and list items with indented answers in `list` mode. | Check the heading level, template and original deck. A linked record must match the original deck and compatible Anki fields. Archived and file-index modes require review. |
| Anki Forge by keptan | Basic `Q::A` lines and tagged questions followed by an answer. A terminal `^af-…` anchor stays with the source block. | Choose Forge for shared unmarked syntax. A Forge anchor identifies an Obsidian block. Confirm the corresponding Anki note when the wizard proposes a link. |
| Anki Bridge by Aaron Ade | Basic lines and complete multiline Dump blocks with `%%oab:…:v1%%` boundaries. | With a previous registry, verify the link in the expected deck. Reverse, list, cloze and image occlusion require review. |
| Anki AST Sync | Basic heading sections in a file with `AnkiSync: on` or `true`. The default is a fourth-level heading followed by a `:::` separator and an answer. | A stored AST UUID identifies a source card. Check its Anki link. Custom models, transclusions and non-basic directions require review. |
| Anki Exporter by Erik Mielke | Individual `Question :: Answer` lines with a space on each side. The original numeric `<!-- anki-note-id:123456789 -->` may appear immediately above a line. | Choose this source explicitly to include unmarked lines. Check the original note type and any malformed ID. |
| Obsidanki | One Basic page per file with `deck`. The question comes from `anki-front`, `front` or the filename. The answer starts after the leading H1. Nested decks, tags and a verified numeric `anki-id` are carried over. | Select the source explicitly for unlinked pages. Standalone inline Basic lines without a page deck are imported as separate blocks. Files mixing page and inline cards, custom inline fields, clozes and deletion suffixes appear for review. |
| Spaced Repetition | Select this source for one-way `Q::A` lines and multiline paragraphs with `?` on a separate line. Each card becomes a block at its original position. A recognized local scheduling comment stays in Markdown. | Reversed forms (`:::`, `??`) and clozes require their source template. Anki manages the schedule of new cards. |

If a file stops converting after the ZIP is created, keep the archive and run the preview again. Rudonium recognizes pages already marked `#anki-page`.

The table covers the layouts recognized by Rudonium. Source format details are maintained by the respective projects. [Yanki](https://github.com/kitschpatrol/yanki-obsidian) · [Flashcards](https://github.com/reuseman/flashcards-obsidian) · [Obsidian_to_Anki](https://github.com/ObsidianToAnki/Obsidian_to_Anki/wiki/Note-formatting) · [Deck To Anki](https://github.com/PandaNocturne/obsidian-deck-to-anki#parse-modes) · [Anki Forge](https://github.com/keptan/obsidian-anki#your-first-cards) · [Anki Bridge](https://github.com/aaronade0/obsidian-anki-bridge#card-formats) · [Anki AST Sync](https://community.obsidian.md/plugins/anki-ast-sync) · [Anki Exporter](https://github.com/erikmielke/Obsidian2Anki#smart-sync) · [Spaced Repetition](https://github.com/st3v3nmw/obsidian-spaced-repetition) · [Obsidanki](https://github.com/zavanton123/obsidanki)

Anki AST Sync cards inherit their nearest section type. The wizard checks it before converting a Basic block. It carries simple hierarchical tags such as `Biology::Genetics` into the block.

Obsidanki uses customizable property names. The wizard recognises the documented defaults.

**Better Flashcards.** This is a fork of Flashcards. For a file using their shared syntax, choose **Flashcards** and inspect the preview. The wizard checks that Better Flashcards is disabled before writing. Formats specific to the fork have not been tested separately. [Better Flashcards project](https://github.com/mihirpatel1112/better-flashcards#attribution)

RemNote and Neuracache are available as writing presets for new notes. [Card formats](https://gitflic.ru/project/dashiwak/rudonium-anki-toolkit/blob?file=docs/en/card-formats.md)

## What a converted file looks like

A card extracted from a larger file becomes a native named-field block at its original position. For example, selecting just the first of two Anki Exporter lines gives this result with the default delimiters.

```markdown
START
Basic
Front: Which Russian folk painting style do the red berries and golden leaves on the Rudonium Anki Toolkit logo resemble?
Back: Khokhloma
END
Which letter forms the outline of the Rudonium logo? :: R
```

The existing YAML, surrounding text and unselected cards stay in place. Selected cards in the same file are written together after one backup. If the file has changed since the preview, review it again before applying. You can reopen the wizard later to select the remaining cards.

A compatible linked file becomes an `@page` card with the question in its first H1. **ID location for card pages** controls where the verified Anki ID is written. By default the wizard stores it in the YAML property `anki-page-ID`. If a marked Rudonium page still uses `rudonium-id`, verify its Anki note number and rename the property to `anki-page-ID` before resuming the migration. You can instead choose **Under the heading** or **After the answer**. The latter puts a hidden HTML comment with the `@page` suffix at the end of the public answer. For example, **Under the heading** produces this layout for a verified link.

```markdown
# Which Russian folk painting style do the red berries and golden leaves on the Rudonium Anki Toolkit logo resemble? #anki-page
<!--ID: 1700000000001-->
<!--rudonium-page-route: ["Yanki - Basic","Geography"]-->

Khokhloma.
```

The hidden line below the marked heading records the verified model and deck. Rudonium can also preserve the linked note’s Anki tags in a hidden comment. Leave these comments with the page. The wizard keeps unrelated YAML properties and recognized Flashcards block anchors. A Deck To Anki basic note can use the named `ob-deck-front` and `ob-deck-back` fields. An unlinked page has no saved ID. The normal export writes an ID after Anki creates the note. Migrating a page and exporting it to Anki are separate actions. [Whole-page card format](https://gitflic.ru/project/dashiwak/rudonium-anki-toolkit/blob?file=docs/en/card-formats.md)

## Recover the original files

Keep the full pre-migration ZIP until you have checked your cards. It contains the vault files, including Obsidian settings, installed plugin data and attachments. The Anki collection is stored separately by Anki. To inspect the original vault, open **Saved Backups**, enter the ZIP path and choose **Restore to New Folder**. Open the restored folder as a separate vault and check its Markdown files before enabling any synchronization there.
