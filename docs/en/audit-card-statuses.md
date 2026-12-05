# Card statuses in a deck audit

Expand **Card Statuses** in the deck report. Each row represents a note or an occurrence in Markdown. An ID copied into two blocks can produce two rows. These statuses describe synchronization. Review scheduling and answer grades belong to Anki.

**All statuses** offers the statuses present in the current report. The number beside a status counts its rows before the text search is applied. Search by file, first-field text, or Anki ID. Error codes beside some labels correspond to the error groups above the list.

| Status | What the audit established and what you can do |
| --- | --- |
| Matches | The compared fields, tags and deck match. |
| Changed in Obsidian | The saved common values identify the changes as edits in Markdown. Open the block to review the text before synchronizing. |
| Changed in Anki | The saved common values identify the changes as edits in Anki. Check the direction configured for these fields before exporting. |
| Conflicting edits | In two-way sync, both sides changed the same field since its last confirmed value. Compare the versions in the repair window. |
| Differences | Fields, note type, deck, or tags differ. This also covers changes for which history cannot identify one side as the editor. Compare the details. |
| Verification incomplete | Available data was insufficient for comparison. Check the profile and connection, then run the audit again. This status does not establish that the note has been deleted. |
| Not linked · creation not checked | A recognized Markdown card has no ID. Anki has not confirmed whether it can be created. |
| Ready to create in Anki | Anki accepted the proposed note in a read-only check. Run an export to create it. |
| Duplicate first field (Error code: 3) | New cards share their first field or Anki reported a duplicate during a readiness check. Compare the records before editing the question. |
| Duplicate ID (Error code: 4) | Several blocks point to the same ID. Compare their locations and keep the link on the intended block. |
| Creation rejected | Anki rejected the proposed note for another reason. Read the message below the row, correct the data, and check again. |
| Note only in Obsidian (Error code: 2) | The block has an ID, but the corresponding note is absent from the checked Anki profile. Verify the profile and block before changing the link. |
| Note only in Anki (Error code: 1) | Anki contains a note with an export marker but its ID was not found in the checked files. Check the scope or restore a block from the Anki note. |
| Anki note without export markers | An Anki note without a matching source has neither the configured export tag nor a link to this vault. It may have been created separately. |
| Different Anki deck | The ID exists in the current Anki profile, but its actual deck differs from the deck being checked. Review the note's deck. |
| Source outside the current scope | The note belongs to this deck, but its block was found outside the selected scope. Check the folder profile and deck routing. |
| Deletion marker | A source marker requests deletion. Review the block and the configured deletion action before exporting. |
| Unmatched or damaged ID marker (Error code: 7) | A marker could not be attached to a recognized block. Check the note-type rule and nearby lines. A marker alone does not establish whether the Anki note exists. |
| Unrecognised format or note type (Error code: 5) | A block containing an ID has a type or format diagnostic. Check the note type, rule, and block boundaries. |

**Check New Cards on This Page** asks Anki about eligible candidates on the current page. Their status changes to “Ready to create in Anki”, “Duplicate first field” or “Creation rejected”. The check does not create notes. If files or profiles have changed, rerun the audit for current information.

A read failure for an Anki note can appear under error code 6 in the audit summary. Without enough data to classify the card it appears as **Verification incomplete** in this list.
