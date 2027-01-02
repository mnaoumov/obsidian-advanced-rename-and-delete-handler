# Renaming a note

Renaming a note should not break anything that pointed at it, and should not leave its attachments behind under the old name. This page renames and moves a note so you can watch both happen.

Two notes are involved: [Target note](<./Notes/Target note.md>), which gets renamed, and [Points at the target](<./Notes/Points at the target.md>), which links to it twice.

## Turn it on first

Installing this plugin changes nothing on its own: renames stay with Obsidian until you switch the plugin's handling on. That is deliberate. Other plugins ask you to install this one, and being asked to install something should never change how your vault behaves. Switch on the two behaviors this page shows:

```codescript-toolkit-button
---
caption: Turn on rename handling (off by default)
---
await require('/demoSetup.ts').changeSettings(app, { shouldHandleRenames: true, shouldRenameAttachmentFolder: true });
```

Manual equivalent: turn on **Should handle renames** and **Should rename attachment folder** in this plugin's settings, or click **Use recommended settings** under **Quick setup**, which turns on both, together with shared attachments and deletions that ask first.

## Links follow the note

Open [Points at the target](<./Notes/Points at the target.md>) in a second pane, then press this:

```codescript-toolkit-button
---
caption: Rename the target note
---
await require('/demoSetup.ts').renameTargetNote(app);
console.log(require('/demoSetup.ts').printVaultTree(app));
```

Both links now point at `Target note renamed.md`. Notice what did **not** change: the second link still reads "the note this demo keeps moving", because that was text somebody wrote rather than the note's name.

```codescript-toolkit-button
---
caption: Rename it back
---
await require('/demoSetup.ts').restoreVault(app);
console.log(require('/demoSetup.ts').printVaultTree(app));
```

Manual equivalent: rename `Notes/Target note.md` in the File Explorer, and rename it back afterwards.

- `shouldHandleRenames`
  - whether this plugin updates the links at all. With it off, Obsidian does its own link updating, and the link-text rewriting below has no effect. Off by default.
- `shouldUpdateFileNameAliases`
  - whether a link whose display text was just the old file name gets that text rewritten too. A link somebody gave their own words to is left alone either way — that is the difference you just saw between the two links.

A rename of a large folder takes a while, because every link in it is rewritten. If Obsidian is closed before that is done, this plugin updates the remaining links the next time the vault opens, and tells you how many.

Turn the alias rewriting off and rename again to see the first link keep the old name as its text:

```codescript-toolkit-button
---
caption: Stop rewriting link text
---
await require('/demoSetup.ts').changeSettings(app, { shouldUpdateFileNameAliases: false });
```

```codescript-toolkit-button
---
caption: Rewrite link text again (the default)
---
await require('/demoSetup.ts').changeSettings(app, { shouldUpdateFileNameAliases: true });
```

Each rename above ended with a notice from this plugin saying how many links it updated in how many files. A batch of renames, say from a script, leaves one of those per rename. Turn it off and rename again: the links are still updated, and only the demo's own notice appears. Warnings and errors still show either way.

- `shouldShowLinkUpdateNotice`
  - whether a rename or move that updated links ends with that notice. On by default.

```codescript-toolkit-button
---
caption: Stop the link update notice
---
await require('/demoSetup.ts').changeSettings(app, { shouldShowLinkUpdateNotice: false });
```

```codescript-toolkit-button
---
caption: Show the link update notice again (the default)
---
await require('/demoSetup.ts').changeSettings(app, { shouldShowLinkUpdateNotice: true });
```

## Attachments travel with the note

Moving a note to another folder is a rename as far as Obsidian is concerned, and the files that belong to that note should go with it. The destination is `Archive/`, which already holds one note — [Kept](<./Archive/Kept.md>) — so the folder exists before anything moves into it.

```codescript-toolkit-button
---
caption: Move the target note into Archive
---
await require('/demoSetup.ts').moveTargetToArchive(app);
console.log(require('/demoSetup.ts').printVaultTree(app));
```

```codescript-toolkit-button
---
caption: Move it back out of Archive
---
await require('/demoSetup.ts').restoreVault(app);
console.log(require('/demoSetup.ts').printVaultTree(app));
```

Manual equivalent: drag `Notes/Target note.md` onto the `Archive` folder, and drag it back.

- `shouldRenameAttachmentFolder`
  - whether a note's own attachment folder moves and is renamed along with it. This applies when a note has a folder of its own — the arrangement plugins like `Custom Attachment Location` set up, where each note keeps its files in a folder named after it. It works whether or not this plugin updates the links, which is why it is a switch of its own. Off by default.
- `shouldRenameAttachmentFiles`
  - whether the attachment **files** are renamed too, so their names keep matching the note. Off by default: renaming a file the user named themselves is a bigger surprise than leaving it alone.

### The folder a move leaves empty

When a note keeps its files in a folder of its own, say `assets/Note/`, moving the note takes the files along and can leave `assets/Note/` empty, and `assets/` too. By default they stay. This demo's picture is shared with another note, so nothing here empties a folder, but this is the setting that decides it:

- `emptyFolderBehavior`
  - `Keep` leaves the empty folder alone — the default. `Delete` removes the folder the files left. `Delete with empty parents` also removes every folder above it that is left empty, so both `assets/Note/` and `assets/` go.

```codescript-toolkit-button
---
caption: Delete folders a move empties, with their empty parents
---
await require('/demoSetup.ts').changeSettings(app, { emptyFolderBehavior: 'DeleteWithEmptyParents' });
```

```codescript-toolkit-button
---
caption: Keep empty folders (the default)
---
await require('/demoSetup.ts').changeSettings(app, { emptyFolderBehavior: 'Keep' });
```

Manual equivalent: pick a different **Empty folder behavior** under **Empty folders** in the plugin's settings.

An empty folder is removed outright rather than sent to the trash, because it holds nothing to recover. The folder the moved note itself sat in always stays, unless its attachment folder was inside it and `Delete with empty parents` finds it empty. The same setting covers [the folders a deletion leaves empty](<./02 Deleting a note.md>).

## Paths Obsidian does not update

Obsidian updates wikilinks and markdown links on a rename, and nothing else. Two kinds of path are left behind, and this plugin can look after both. Neither depends on `shouldHandleRenames`: they work whoever updates the links.

[Framed picture](<./Notes/Framed picture.md>) shows the picture through `<img src="./_attachments/picture.png" width="120">`, which Obsidian renders but never rewrites. Turn the rewrite on, rename the picture, and read the note:

```codescript-toolkit-button
---
caption: Turn on HTML link updates (off by default)
---
await require('/demoSetup.ts').changeSettings(app, { shouldUpdateHtmlLinks: true });
```

```codescript-toolkit-button
---
caption: Rename the picture
---
await require('/demoSetup.ts').renamePicture(app);
console.log(await require('/demoSetup.ts').readFramedNote(app));
```

```codescript-toolkit-button
---
caption: Rename the picture back
---
await require('/demoSetup.ts').restoreVault(app);
console.log(await require('/demoSetup.ts').readFramedNote(app));
```

```codescript-toolkit-button
---
caption: Turn HTML link updates off again (the default)
---
await require('/demoSetup.ts').changeSettings(app, { shouldUpdateHtmlLinks: false });
```

Manual equivalent: turn on **Should update HTML links**, rename `Notes/_attachments/picture.png` in the File Explorer, and rename it back afterwards.

- `shouldUpdateHtmlLinks`
  - whether a rename rewrites the `src` and `href` paths in HTML tags that it broke. A path keeps its style: `./` stays relative to the note, a path from the vault root stays one, and a bare name stays the shortest name that finds the file. Paths in code and comments are left alone. Off by default, and the first rename after turning it on reads every note once.
- `shouldWarnAboutPathsInSettings`
  - whether a rename that leaves its old path in the settings of Obsidian or another plugin, such as a templates folder or a folder another plugin watches, ends with a notice naming each of those settings. It only warns: a plugin keeps its settings in memory and would overwrite a fix made under it, so you change the setting there yourself. Off by default.

## References inside Bases

Obsidian never updates the filters and formulas of a base either. [Links to the target](<./Notes/Links to the target.base>) lists the notes that link the target note through `file.hasLink(link("Target note"))`, and renaming the note leaves that filter naming a note that is gone, so the base comes back empty. Turn the rewrite on, rename the note, and read the base:

```codescript-toolkit-button
---
caption: Turn on Bases reference updates (off by default)
---
await require('/demoSetup.ts').changeSettings(app, { shouldUpdateBasesReferences: true });
```

```codescript-toolkit-button
---
caption: Rename the target note the base links
---
await require('/demoSetup.ts').renameTargetNote(app);
console.log(await require('/demoSetup.ts').readLinksBase(app));
```

```codescript-toolkit-button
---
caption: Rename the note the base links back
---
await require('/demoSetup.ts').restoreVault(app);
console.log(await require('/demoSetup.ts').readLinksBase(app));
```

```codescript-toolkit-button
---
caption: Turn Bases reference updates off again (the default)
---
await require('/demoSetup.ts').changeSettings(app, { shouldUpdateBasesReferences: false });
```

Manual equivalent: turn on **Should update references inside Bases**, rename `Notes/Target note.md` in the File Explorer, open `Notes/Links to the target.base`, and rename the note back afterwards.

- `shouldUpdateBasesReferences`
  - whether a rename rewrites the references it broke inside every `.base` file and every `base` code block: `file.inFolder("...")`, `file.path.startsWith("...")`, `file.path`, `file.name` and `file.basename` comparisons, `link("...")`, and `[[...]]` written inside a string, in the filters, the formulas and each view's filters. A path follows the rename of its file or of a folder above it, and a link keeps its form. A note named by its bare name is left alone, and named in a notice, when another file still has that name, because the old name may then mean that file. Off by default.

## Plain paths in properties

Obsidian updates a property only when its value is a link. [Cites the target by path](<./Notes/Cites the target by path.md>) names the target in its `source` property as a bare path, `Notes/Target note.md`, so renaming the note leaves that value naming a note that is gone. Turn the rewrite on, rename the note, and read the citing note:

```codescript-toolkit-button
---
caption: Turn on property path updates (off by default)
---
await require('/demoSetup.ts').changeSettings(app, { shouldUpdateFrontmatterPaths: true });
```

```codescript-toolkit-button
---
caption: Rename the target note the property names
---
await require('/demoSetup.ts').renameTargetNote(app);
console.log(await require('/demoSetup.ts').readCitingNote(app));
```

```codescript-toolkit-button
---
caption: Rename the note the property names back
---
await require('/demoSetup.ts').restoreVault(app);
console.log(await require('/demoSetup.ts').readCitingNote(app));
```

```codescript-toolkit-button
---
caption: Turn property path updates off again (the default)
---
await require('/demoSetup.ts').changeSettings(app, { shouldUpdateFrontmatterPaths: false });
```

Manual equivalent: turn on **Should update plain paths in properties**, rename `Notes/Target note.md` in the File Explorer, open `Notes/Cites the target by path.md`, and rename the note back afterwards.

- `shouldUpdateFrontmatterPaths`
  - whether a rename rewrites a property value (the YAML frontmatter at the top of the note), at any depth, that equals the renamed file's old path exactly, extension and case included. A value that only contains the path, leaves out the extension or starts with `/` is left alone, and so is a value naming a folder, since a folder's name is too often an ordinary word. The note's body is never touched. Off by default.

## Where this leaves Obsidian's own behavior

With `shouldHandleRenames` on, this plugin replaces Obsidian's link update rather than running beside it. That is why only one plugin in a vault may own rename handling, and why this one does nothing at all while another plugin that also owns it is enabled at a version that still handles renames itself. It stays enabled and tells you in its settings tab which plugin it is waiting for; update that one and this plugin resumes on its own, with no restart.
