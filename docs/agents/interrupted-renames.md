# A rename that Obsidian was closed in the middle of

A folder rename moves every file at once, and the links follow note by note. All the work left was in memory: one queued job per renamed file. Closing Obsidian, reloading it or disabling the plugin dropped it, and the links not reached yet kept the old folder name for good. Measured on 3.10.1 with 400 notes and a reload 2 seconds after the rename (2027-01-01): 544 of 1210 Markdown links in the text and 268 of 400 in properties stayed broken, and 652 and 326 for wikilinks. With `src/interrupted-renames/` the same run ends with none.

## The record: written before the links, cleared after the last of them

`unfinished-renames-component.ts` keeps the renames in IndexedDB, through the library's `LocalDataStore`. Three things about it are deliberate:

1. **It is on the device, not in the vault.** A file in the vault, `data.json` included, would be synced, and another device would then try to finish a rename it never made.
2. **Work holds it.** A rename job, `runInBatch`, `moveMany` and a postponed link update each take a `hold()`, and the record is cleared when the last one is released. New work that rewrites links after a rename must take a hold too, or the record is gone before it is done. An unload releases nothing, because it cuts the work short.
3. **Nothing waits for the write.** A store that hangs must not hold a rename up, and one that fails costs only the record, with a `console.warn`. A rename in the last milliseconds before a crash can therefore be missed.

Only renames whose links the plugin updates start a record: with `shouldHandleRenames` off the links are Obsidian's. Any other rename made while a record is held, such as one into an ignored folder, is written down with `isFollowedOnly`. The recovery then knows where a file recorded before it went, and leaves the links to the path it left alone.

## The recovery: only links that lead nowhere

`interrupted-rename-finisher.ts` runs on every load, once the layout and the metadata cache are ready. It does not know which links were updated already, so it never touches one that resolves. Each link that leads nowhere is looked up again with a stand-in file registered at every path the renames left. Obsidian's own lookup then says which file it named, first from where its note is now, then from where the note was. All of that runs without an `await`, so nothing else sees the stand-ins. Running it twice is safe, which is what makes an interrupted recovery harmless.

Each note is then rewritten in its own queue item, so a rename made meanwhile gets its turn, and the rename journal follows both the note and the target. A note the vault is too busy for goes to `PostponedLinkUpdatesComponent` like any other, and so does a canvas that could not even be read. One notice at the end says how many links were updated, unless `shouldShowLinkUpdateNotice` is off.

What it does not do:

1. An attachment that had not been moved to its note's new folder stays where it is. The links to it are made to lead there.
2. A link that still resolves is left alone, even to the wrong file. That covers the old letter case after a case-only rename, and an old name that another file has taken.
3. A link typed after a rename was done, to the name the file had before, is taken for a leftover if other work still held the record when Obsidian closed. The record is cleared as a whole, never rename by rename.
4. The follow-ups of `RenameBatchComponent` (HTML paths, Bases, paths in properties, the warning about plugin settings) are lost with an interruption as before. See [rename-follow-ups.md](rename-follow-ups.md).

## The suite stops the plugin at a chosen write

`interrupted-folder-rename.cross-platform.integration.test.ts` holds the second `vault.process` call, disables the plugin there, lets the held call fail and enables the plugin again. Two traps:

1. The operation queue lives in the window, not in the plugin, so it survives the reload. A held write that never ends blocks the recovery as well.
2. Drain the queue after the disable and before `process` is put back, or the cut-off jobs finish the rename themselves and the suite proves nothing. It checks that old links are left at that point.
