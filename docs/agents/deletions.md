# What a deletion cleans up

## Only the user's own deletion cleans anything up

**A `delete` event says nothing about who deleted the file, and neither do `Vault.delete`, `Vault.trash` or `FileManager.trashFile` (issue #20, decided 2026-12-29).** `Obsidian Sync` applies a remote deletion with `vault.delete(file)` (read in Obsidian 1.16.2), `Self-hosted LiveSync` with `fileManager.trashFile(file)`, and `Remotely Save` through the adapter. A note moved on another device arrives as a new note plus a deletion of the old one, so the handler deleted the attachments of a note nobody deleted, and the sync deleted them everywhere.

So `DeleteHandler` acts only on a deletion that went through `FileManager.promptForDeletion`, a public method that the File Explorer, the file menus and the delete command all call, prompt or no prompt. `UserDeletionTracker` (`src/user-deletion/`) counts a `trashFile` call as the user's only when it names the file a prompt was opened for, and keeps the answer only while that call runs, by file object rather than by path. Do not widen it to `trashFile`, not even for one of our own plugins: a sync plugin's call looks the same. The price is that a note deleted by a plugin in code leaves its attachments behind. The folder-delete protection is separate and still covers every caller, because it only ever keeps files.

A suite that acts as the user therefore calls `promptForDeletion`, with `promptDelete: false` and `deleteUnlinkedAttachments: 'never'` staged, or a dialog waits for an answer nobody gives. It also stages `trashOption: 'local'`, so the run does not depend on the system trash. `src/user-deletion/synced-deletion.cross-platform.integration.test.ts` pins each sync route and a move delivered in all 24 orders. On the old code every route deleted the image, and 2 of the 24 orders deleted it at its new path (measured 2026-12-29).

**The deletion patches go where the method already is (`getPatchTarget` in `src/rename-delete-handler/patch-target.ts`).** `Consistent Attachments and Links` 7.x wraps `trashFile` by assigning to `app.fileManager`, and that own member hides a patch of the prototype made after it. When that plugin loaded first, or had been enabled and disabled earlier in the session, the user's deletion went past `UserDeletionTracker` and the attachments stayed (measured 2026-12-29 beside its 7.5.1). Do not patch the instance always: this plugin's own member would then hide the prototype patches of the library's resource lock. `src/user-deletion/wrapped-trash-file.cross-platform.integration.test.ts` pins both load orders.

Still open to a race: a note the user deletes here while a note that shares its attachment has not arrived yet. Nothing on this device can know about that note.

## A note deletion can keep to the attachment folder, and ask first (issue #16)

Deleting a note deletes every file only it referenced, wherever that file lives, so deleting an index or report note took 76 scripts, fonts and libraries with it. Two settings, both off by default (decided 2026-12-20, D1 of the item: an upgrade changes nobody's deletions), and not in the published API:

- **`shouldDeleteOnlyAttachmentsInAttachmentFolder`** skips a linked file outside the note's attachment folder (`getAttachmentFolderPath`, `DeleteNote` context) in `DeleteHandler.deleteLinkedAttachments`. A folder holds its whole subtree, but the vault root holds only the files directly in it (`isInsideAttachmentFolder`), or a vault whose attachments go to the root would get no guard. The walk of the note's own attachment folder is in scope by construction.
- **`attachmentDeletionConfirmationMode`** (`never` / `always` / `whenMoreThanThreshold`, with `attachmentDeletionConfirmationThreshold`) reaches the handler as `selectAttachmentsToDelete`, present only when the mode is not `never`, so the default path deletes as it goes exactly as before. With it, `DeleteHandler.handle` passes `deleteIfNotUsed` a `deleteAbstractFile` that only records into a `PendingAttachmentDeletion`: the library still decides what is unused, nothing leaves the vault, and the selector is called once per note after both the link pass and the attachment-folder walk. The confirmed files go through `trashSafe`, then the folders they leave empty are cleaned deepest first, up to the walked folder, by `emptyFolderBehavior`. A folder the walk would have deleted is never handed over while its files exist, which is why the cleanup is recomputed rather than collected.

`src/attachment-deletion/attachment-folder-scope.cross-platform` and `attachment-deletion-confirmation.cross-platform` pin both. They stage the settings through `configureCommunityPlugin` and click the dialog's toggle and buttons. The scope suite links an `.svg`, because Obsidian does not index the reporter's `.js` or `.ttf` without *Detect all file extensions*.

## A deletion says what it deleted, and a log keeps it (issue #20)

`AttachmentDeletionReporter` (`src/attachment-deletion/`) gets the files each `DeleteHandler` really deleted, on both paths: `deleteAndRecord` when nothing asks first, and the answer of `PendingAttachmentDeletion.apply` when the dialog does. Only a file `trashSafe` says is gone counts, and a failed or aborted handler still reports what it deleted before. Decided 2026-12-29:

- **One notice per deletion, not per note.** Handlers enter the reporter as they are enqueued, like `RescueDecisionScope`, and the notice comes when the last one is done. A folder of 50 notes would otherwise show 50 notices. It is a `PluginNoticeMode.Separate` notice, because the default mode replaces the previous one unread.
- **The log is in Obsidian's local storage**, for the last 200 notes, and `Show recently deleted attachments` lists it. A file in the plugin's folder would be synced and overwritten by another device. `shouldShowAttachmentDeletionNotice` (on by default) turns off the notice only, never the log.
- Attachments that go because the user deleted the folder they are in are not reported: the user named that folder.

`attachment-deletion-notice.cross-platform` pins it.
