# Sync errors

In the change history, choose **Result → All errors** and an error code from 1 to 7. **Without a code** shows diagnostics with no identified cause. Combine the filters with a note ID, file or field search.

Under **Sync errors**, expand the list to set the skip rule for each type. The switch in the heading changes all seven rules together. Upgrading preserves the selected types.

**Conflicting edits** occur when both sides edit the same field in bidirectional sync. Choose a policy under **Sync → Conflicting edits**. To resolve a conflict manually, use **Choose field value…** or **Compare edits…**. Conflicts appear separately in the audit and under **Result → Conflicting edits** in the history.

| No. | What Rudonium shows | What to check |
| --- | --- | --- |
| 1 | Note only in Anki | An Anki note in the audited deck has no matching ID in the checked source files. Check the scope. If the source was deleted, open the restore action in the audit and review the destination file and insertion point. |
| 2 | Note only in Obsidian | A Markdown card carries an ID confirmed missing from the checked Anki profile. Verify the profile and link. Compare a candidate’s fields before replacing the ID. A new card without an ID can simply be waiting for its first export. |
| 3 | Duplicate first field | Cards share a first-field value, such as the same question. Inspect the cards and their IDs. If the questions are distinct, edit one to make the distinction clear. |
| 4 | Duplicate ID | Two Markdown blocks point to the same Anki note. Compare both source locations and decide which block owns the link. If the other block should become an independent card, remove the copied ID from that block only. |
| 5 | Unrecognised format or note type | Check the model name, configured rule and block markers. In an EnDic26 block delimited by `!--` and `!---`, for example, a link below the closing line belongs to the surrounding note. |
| 6 | Unreadable data in an Anki note | Anki returned incomplete or invalid data for a particular note. Check the connection and profile, then read the note again. A missing ID requires separate verification. |
| 7 | Unmatched or damaged ID marker | Examine the indicated source line. Verify the digits and which card the marker belongs to before linking it. |

## Actions in the notice

Select the main part of the first button to apply the recommended correction or open the decision it needs. Its arrow opens the detailed review.

| Code | Recommended action | Review menu | What happens |
| --- | --- | --- | --- |
| 1 | **Restore in Obsidian…** | **Review Anki note…** | Choose the Markdown file and insertion line. Review the draft, then add it with the original ID. |
| 2 | **Unlink missing note** | **Review card link…** | After confirming that the note is missing from this profile, remove its old ID from the recognized Markdown card. A subsequent export can create a new note. |
| 3 | **Edit first field…** | **Compare first fields…** | Edit the first field for the intended card. Review and save the change. |
| 4 | **Choose ID owner…** | **Compare ID links…** | Choose the Markdown block that keeps the link. Review the changes to the other blocks and save. |
| 5 | **Fix format** | **Review card format…** | Edit the affected Markdown block, then save and recheck it. |
| 6 | **Read note again** | **Check Anki note…** | Read the note from the selected profile again. If fields are still unavailable, the issue stays open. |
| 7 | **Remove ID marker** | **Review ID marker…**, **Remove all unlinked ID markers in this file**, **Remove all unlinked ID markers in this sync** | Remove the identified marker from Markdown. The surrounding text and the Anki note are preserved. The bulk commands recheck the selected file or the entire sync scope. The result shows how many ID markers were removed from Obsidian and how many still need review. |

For error 5, **Preview spacing fix** appears when the linked note’s rule recognizes the corrected Markdown line unambiguously. Compare **Before** and **After**. Each ␣ marks an inserted space. Select **Save card format** to write the correction to Markdown. The ID, date and annotations are preserved.

- **Audit** checks the current deck. Closing the audit window returns to the issue prompt. You can also continue or stop the run from the audit.
- **Skip ▾**. Select the text to skip one record. The arrow opens the skip and stop menu. “Skip errors of this type” applies until the end of the run. “Always skip errors of this type” saves a rule after you select “Yes”. Selecting “No” returns to the notice.
- To change a saved skip rule, open **Settings → Rudonium Anki Toolkit → Sync errors** and choose the matching type.
- A duplicate-ID notice links to both Markdown locations. If a note exists only in Anki, **Copy ID** copies its numeric note ID.

If Anki is closed, is showing its profile selector or has opened another collection, open the expected profile first. The per-note skip controls apply after Rudonium has verified the connection.

### Repairing a record

The left pane shows the source Markdown. The right pane shows data from the selected Anki profile. **No matching note** in the Anki pane means Rudonium checked that profile and confirmed the ID is absent. **Could not read note fields** means the ID exists. **Could not verify the note in Anki** means the ID lookup was inconclusive. Check the connection and profile, then retry reading.

For code 2, **Unlink this card** removes the confirmed stale link from Markdown. The next export can create an Anki note for the recognized card. For code 7, restore the original rule if you want to keep the link. If you no longer need it, **Remove ID marker** removes the selected marker from Obsidian in one click and preserves the surrounding text and the Anki note.

For duplicate IDs, compare the paths and the source text. To keep a copy as an independent question, choose **Unlink this card** on that block and then **Save ID links**. For codes 3 and 4, **Remove block** marks an entire block for removal. Check the remaining card, choose **Remove marked blocks…** and confirm. You can unmark the block before confirming.

For an Anki-only note, you can edit its HTML fields and choose **Restore in Obsidian…**. Select the destination file. Click a line in the read-only destination or move the caret with the arrow keys. The caption shows where the block starts, including any blank separator. Edit the new note in the separate Markdown draft. **Add to file** saves your staged Anki edits and inserts a single block with the original ID. Cancelling file selection before adding the block leaves both sides as they were.

Click **×** on the issue prompt to stop the current run. A “Sync cancelled” notice confirms the stop. Previously confirmed changes remain in place. Error codes are available in the history and audit. If Obsidian dismisses the system notification automatically, the controls stay available and the sync waits for your decision.

Search the audit issues by file name, path or ID. Unverified checks are shown separately. Use the marker preview to read the Markdown in the report, or select the linked file name and line to open the note. Choose **Return to audit** to resume at the same place. A sync paused for the audit waits for your decision.

For the same scope, audit and export account for each unmatched ID marker. If an audit finds 17 such markers and you skip all 17, the result records 17 skips. The selected deck, folders and current-file command can change the scope.

## Understanding the result

A completed run with no writes shows **No changes**. When sync writes changes, the result lists confirmed operations. Deleting notes and pausing their reviews have separate counts.

The result groups skipped records by issue. For example, eight automatically skipped records with unmatched markers and one manually skipped first-field duplicate give nine skipped records. Select an issue to see its records, or open the full list for this run. Notification settings in the result control how future runs handle these issues. Skipped fields are counted separately.

In one-way export, Markdown supplies the value of an authored field. For example, if Markdown says `-NW: at the start of trading` and Anki says “at the end of trading”, export sends “at the start of trading”, even if the latest edit was made in Anki. The rule’s file-link and context settings control generated metadata. Purely generated values and equivalent HTML escaping of a link do not constitute a collision.

In two-way sync, a change on one side can propagate to the other. When both sides independently edit the same field since its last shared value, use the Conflicting edits policy.

[Contents](https://gitflic.ru/project/dashiwak/rudonium-anki-toolkit/blob?file=docs/README.md)
