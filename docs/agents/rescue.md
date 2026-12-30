# Rescuing an attachment another note still uses

## The rescue-ambiguity dialog asks once per deletion, because the two asks OVERLAP

`src/rescue/shared-attachment-tie.cross-platform.integration.test.ts` pins the dialog that opens when several notes could adopt a stranded attachment and `notePriorities` names no single owner (`Custom Attachment Location` issue #71). Two things about it are easy to break:

- **It sets `attachmentFolderPath: './assets'`, a PER-NOTE subfolder, not a shared one.** With a shared folder both tied notes resolve to the same destination, the rescue is a no-op either way, and the test passes without proving anything.
- **It starts `trashFile` WITHOUT awaiting it**, waits for `.rescue-ambiguity-reason` to appear, clicks a button, and only then races `flushQueue()` against a second dialog. Awaiting the deletion first would deadlock — the deletion is what is waiting for the answer.

The deadlock that shaped `src/rescue/rescue-decision-scope.ts` is worth not re-deriving. `getRescuePath` is asked **twice** about one attachment in a folder deletion, and the asks **overlap**: `replayFolderDeletion` (not queued) deletes the owning note first, which enqueues that note's own `DeleteHandler`; the replay then reaches the attachment and awaits a dialog, and while it awaits, the `@mnaoumov/obsidian-lib` queue runs the handler it just produced, which walks the deleted note's links back to the same attachment and asks again. Two dialogs open over one file, the user answers one, and the deletion never finishes. **A map of finished answers cannot fix this** — at the moment the second ask arrives there is no finished answer to find. So `RescueDecisionScope.resolveDecision` shares the *pending promise*: the second caller joins the first question. The scope's in-flight counter is entered **synchronously at enqueue time**, not inside the queued operation, which is what holds it above zero across the gap between the replay ending and the queue starting.

It lives in its own module rather than in `src/rename-delete-handler/rename-delete-handler-component.ts` only because that file sits inside a `/* v8 ignore */` region and coverage is enforced at 100%.

**The dialog's button labels are disambiguated per note, not per dialog** (`src/rescue/note-path-labels.ts`, issue #1). A surviving note whose basename is unique among the ones offered keeps the bare basename; one whose basename collides grows the shortest trailing run of path segments that tells it apart from the notes it collided with, opening with an ellipsis when segments were dropped. Showing the full path on every button was considered and refused: it widens every button in every deep vault to fix a case most dialogs never reach, and the whole path is on the tooltip regardless — which is where the reporter found it before filing. The two cross-platform closures pin `Move to A.md` / `Move to B.md` on notes with distinct basenames, so they exercise the unique case and say nothing about the colliding one; that one is pinned in `src/rescue/rescue-ambiguity-modal.test.ts` and `src/rescue/note-path-labels.test.ts`.

A blocking modal inside a queued delete is safe: `addToQueue` passes `pluginNoticeComponent: null` to `runWithTimeoutNotice`, so the 60s timeout resolves to `onTimeoutWithoutNotice` — a debug log, no notice, and **no abort**.

## An attachment unit folder is moved BEFORE the walk, never by the per-file rescue hook

`src/rescue/attachment-unit-folder-rescue.cross-platform.integration.test.ts` pins the rescue of a whole attachment unit folder (`Custom Attachment Location` issue #70). The obvious implementation — have `didRescueStillUsedAttachment` move the folder when the hook names one — cannot work, and reading `deleteIfNotUsed` in `@mnaoumov/obsidian-lib/vault-delete` is what says so:

- It lists a folder's children **as paths** (`listSafe` → `adapter.list`) and walks them in order, files first. Inside a unit folder the linked attachment is one file among siblings.
- A sibling reached **before** it has no surviving backlink, so it is deleted outright — the unit is already gutted by the time the hook fires.
- A sibling reached **after** it no longer resolves, which reports the child as kept, so `canDelete` is false all the way up and the folder the user actually deleted is left standing.

So `rescueStillUsedUnitFolders` runs ahead of both walking `deleteIfNotUsed` calls (`DeleteHandler.handleNoteDeletion`, `DeleteProtectionPatchComponent.replayFolderDeletion`) and moves the folders out first; the walk then sees a tree that genuinely no longer holds them. It captures its candidates as **paths, not `TFile`s** — a `TFile` follows its own move, so it cannot answer whether an earlier iteration already carried it out of the tree.

`DeleteHandler.handle()`'s third `deleteIfNotUsed` call deletes ONE named attachment with no walk at all, so there the hook moves the folder itself. That is why `rescueStillUsedFile` is bound with the walked folder's path: `planUnitFolderMove` refuses to move a unit folder that IS — or contains — the folder being deleted, which would turn a delete into a move of something larger than the user named, and the vault root (`''`) is the honest answer when nothing is being walked.

**A designated unit is never split, in either direction.** When the hook names a unit folder and no move is planned — it is already at its destination, or it cannot move — the attachment is kept where it is rather than pulled out of the folder into the one above. The second case in the suite pins exactly that; without the guard the lone file is rescued out of a unit that was already home.

The demo vault documents this in prose only. Demonstrating it needs `Custom Attachment Location` publishing `isAttachmentUnitFolder` on its plugin API (contract `^1.3.0`), and the demo vault deliberately runs this plugin alone; the integration suite publishes a stub API record under that plugin's id instead, the same stand-in the performance suite uses for the attachment-path resolver. The stub answers attachment paths as well, because publishing the API hands it every attachment-path question, so it answers them the way the suite's `./assets` setting would.
