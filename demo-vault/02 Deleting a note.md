# Deleting a note

Deleting a note in Obsidian deletes exactly that one file. Everything it owned — the images pasted into it, the folder they lived in — stays behind, referenced by nothing. This page turns that clean-up on and shows what it does.

Every option here that deletes something is **off by default**. Read what a button does before pressing it; the `</>` toggle beside the caption shows you.

## Attachments only that note used

- `shouldHandleDeletions`
  - whether deleting a note also deletes the attachments only that note referenced. An attachment another note still points at is never deleted — that case is [03 Shared attachments](<./03 Shared attachments.md>).

```codescript-toolkit-button
---
caption: Delete attachments along with their note
---
await require('/demoSetup.ts').changeSettings(app, { shouldHandleDeletions: true });
```

```codescript-toolkit-button
---
caption: Leave attachments behind (the default)
---
await require('/demoSetup.ts').changeSettings(app, { shouldHandleDeletions: false });
```

Manual equivalent: toggle **Should handle deletions** in the plugin's settings.

### Only what you delete yourself, on this device

The plugin cleans up only after a note you delete in Obsidian on this device: from the File Explorer, a file menu or the `Delete current file` command.

A deletion that arrives from another device cleans up nothing here, whichever tool brings it: `Obsidian Sync`, another sync plugin, iCloud, Dropbox or Syncthing. A note moved on another device can arrive as a new note and a deletion of the old one, so its attachments would look unused for a moment. The device where you delete a note does the clean-up, and the sync carries it to the others.

A note that another plugin or a script deletes in code leaves its attachments behind too, because a sync plugin's deletions look the same. If something is left over, delete it by hand.

### Only what lives in the attachment folder

A note can link to files that are not really its attachments: an index or report note that lists scripts, fonts, icons or drawing libraries, each linked from nowhere else. With the option above on, deleting that note deletes them all.

- `shouldDeleteOnlyAttachmentsInAttachmentFolder`
  - Off — the default — deletes every file only the note referenced, wherever it lives. On deletes only those inside the note's attachment folder, and leaves a file elsewhere in the vault alone. When the attachment folder is the vault root, only the files directly in the root count.

```codescript-toolkit-button
---
caption: Delete only files in the attachment folder
---
await require('/demoSetup.ts').changeSettings(app, { shouldDeleteOnlyAttachmentsInAttachmentFolder: true });
```

```codescript-toolkit-button
---
caption: Delete linked files wherever they live (the default)
---
await require('/demoSetup.ts').changeSettings(app, { shouldDeleteOnlyAttachmentsInAttachmentFolder: false });
```

Manual equivalent: toggle **Should delete only attachments in the attachment folder** in the plugin's settings.

### Asking first

The deletion can also stop and ask. A dialog lists every file it would delete, with a toggle beside each, so you can keep any of them. **Keep all**, or closing the dialog, deletes none.

- `attachmentDeletionConfirmationMode`
  - `Never` — the default — deletes without asking. `Always` asks whenever at least one file would be deleted. `When more than the threshold` asks only when more files than `attachmentDeletionConfirmationThreshold` (10 by default) would be deleted.

```codescript-toolkit-button
---
caption: Ask before deleting attachments
---
await require('/demoSetup.ts').changeSettings(app, { attachmentDeletionConfirmationMode: 'always' });
```

```codescript-toolkit-button
---
caption: Ask only when more than 10 files would go
---
await require('/demoSetup.ts').changeSettings(app, { attachmentDeletionConfirmationMode: 'whenMoreThanThreshold', attachmentDeletionConfirmationThreshold: 10 });
```

```codescript-toolkit-button
---
caption: Never ask (the default)
---
await require('/demoSetup.ts').changeSettings(app, { attachmentDeletionConfirmationMode: 'never' });
```

Manual equivalent: pick **Ask before deleting attachments** and **Attachment deletion threshold** in the plugin's settings.

### What was deleted

After each deletion, a notice names the attachments that went with the note. A long list shows the first five files and a **Show all** button that lists every file of that deletion.

Deleting a folder of notes shows one notice for all of them. It names only the attachments that were outside that folder. The files inside it are not listed, because you deleted the folder with everything in it.

- `shouldShowAttachmentDeletionNotice`
  - On, the default, shows that notice. Off shows nothing.

```codescript-toolkit-button
---
caption: Name the deleted attachments in a notice (the default)
---
await require('/demoSetup.ts').changeSettings(app, { shouldShowAttachmentDeletionNotice: true });
```

```codescript-toolkit-button
---
caption: Delete attachments without a notice
---
await require('/demoSetup.ts').changeSettings(app, { shouldShowAttachmentDeletionNotice: false });
```

Manual equivalent: toggle **Should show attachment deletion notice** in the plugin's settings.

If you miss a file later, the `Advanced Rename and Delete Handler: Show recently deleted attachments` command lists what was deleted with which note, and when, newest first. Like the notice, it leaves out the files that were inside a folder you deleted. The plugin keeps that list for the last 200 notes that lost attachments, with the notice on or off. The list stays on this device and is never synced, so look on the device where you deleted the note.

## The folder left empty

Deleting the last file in a folder leaves the folder sitting there. What should happen to it is a matter of taste, so it is a choice rather than a toggle.

- `emptyFolderBehavior`
  - `Keep` leaves the empty folder alone — the default, and the only option that removes nothing. `Delete` removes the folder. `Delete with empty parents` removes it and then walks upward, removing any parent the deletion has just emptied as well.

```codescript-toolkit-button
---
caption: Delete folders a deletion empties
---
await require('/demoSetup.ts').changeSettings(app, { emptyFolderBehavior: 'Delete' });
```

```codescript-toolkit-button
---
caption: Keep empty folders (the default)
---
await require('/demoSetup.ts').changeSettings(app, { emptyFolderBehavior: 'Keep' });
```

Manual equivalent: pick a different **Empty folder behavior** in the plugin's settings.

The folder the deleted note itself sat in is a different case. It is usually a folder you made to file notes in, and Obsidian never deletes it with its last note, so by default only the attachment folders a deletion empties are removed.

- `shouldDeleteEmptyNoteFolders`
  - Off — the default — keeps the note's own folder even when the deletion leaves it empty. On applies **Empty folder behavior** to that folder too.

```codescript-toolkit-button
---
caption: Also delete the note's own folder when it is left empty
---
await require('/demoSetup.ts').changeSettings(app, { emptyFolderBehavior: 'Delete', shouldDeleteEmptyNoteFolders: true });
```

```codescript-toolkit-button
---
caption: Keep the note's own folder (the default)
---
await require('/demoSetup.ts').changeSettings(app, { shouldDeleteEmptyNoteFolders: false });
```

Manual equivalent: toggle **Should delete empty note folders** in the plugin's settings.

## The folders that are already empty

The setting above only ever sees the folder a deletion has just emptied. A vault that has been in use for a while is usually carrying others — left by a deletion made before the setting was turned on, or by a move made outside Obsidian — and nothing goes looking for them.

The `Advanced Rename and Delete Handler: Delete empty folders` command is that look. It walks the whole vault, deepest folder first, so a folder holding nothing but empty folders goes in the same pass as its children.

It sweeps whatever **Empty folder behavior** is set to, `Keep` included. That setting decides the fate of a folder emptied *incidentally*, by a deletion you asked for something else; running this command is you naming the folders themselves. A command called `Delete empty folders` that quietly did nothing would be the more surprising answer.

What it does leave alone: any folder still holding a file — including a file you cannot see, such as a `.DS_Store` — and anything your include and exclude lists put out of the plugin's reach ([05 Limiting the scope](<./05 Limiting the scope.md>)). The folders go to your trash, wherever Obsidian is configured to put it, so a sweep can be undone.

```codescript-toolkit-button
---
caption: Make some empty folders to find
---
await require('/demoSetup.ts').createEmptyFolders(app);
```

```codescript-toolkit-button
---
caption: Sweep every empty folder in the vault
---
require('/demoSetup.ts').deleteEmptyFolders(app);
```

Manual equivalent: run `Advanced Rename and Delete Handler: Delete empty folders` from the Command Palette.

## When a moved attachment lands on an existing file

Moving a note can send an attachment into a folder that already holds a file of that name.

- `shouldDeleteConflictingAttachments`
  - whether the file already sitting at the destination is replaced. Off by default, in which case the arriving attachment is renamed instead and both files survive.

```codescript-toolkit-button
---
caption: Replace a file at the destination
---
await require('/demoSetup.ts').changeSettings(app, { shouldDeleteConflictingAttachments: true });
```

```codescript-toolkit-button
---
caption: Rename the arriving file instead (the default)
---
await require('/demoSetup.ts').changeSettings(app, { shouldDeleteConflictingAttachments: false });
```

Manual equivalent: toggle **Should delete conflicting attachments** in the plugin's settings.

## Putting the vault back

Deletions go to your trash, wherever Obsidian is configured to put it, so a note this page removes comes back from there rather than from a button.

```codescript-toolkit-button
---
caption: Show me the vault as it is now
---
console.log(require('/demoSetup.ts').printVaultTree(app));
```
