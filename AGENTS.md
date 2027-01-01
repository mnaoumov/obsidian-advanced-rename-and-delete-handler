# AGENTS.md

## Filing an issue (for AI agents and humans)

Open issues through the [issue forms](https://github.com/mnaoumov/obsidian-advanced-rename-and-delete-handler/issues/new/choose), not as blank issues.

Filing from the CLI or the API (`gh issue create --body`, or an AI agent filing for you) skips the form, and `gh issue create --template` cannot load an issue form. In that case, open the matching form in [`.github/ISSUE_TEMPLATE/`](https://github.com/mnaoumov/obsidian-advanced-rename-and-delete-handler/tree/HEAD/.github/ISSUE_TEMPLATE), copy every field as a `### <label>` heading in the form's order, and fill in each one. Always state the plugin version, the Obsidian version and your operating system.

## Topic Files: Read One Before the Work It Names

This file holds only what every edit here needs. The rest is in `docs/agents/`, which the documentation site does not include. When a line below matches your work, read its file before you start:

1. **Any new or changed integration suite, or one that fails or stalls**: [integration-tests.md](docs/agents/integration-tests.md)
2. **A suite that came from `Custom Attachment Location`** (`rename-alias-refresh`, `canvas-attachment-move`, `canvas-partial-write-guard`, `foreign-locked-folder-swap`, `note-move-*`, `native-link-update-fallback`): [ported-suites.md](docs/agents/ported-suites.md)
3. **`src/performance/`, or a change that may walk the whole vault**: [performance-suites.md](docs/agents/performance-suites.md)
4. **How a rename rewrites links or moves attachments, the lock on an open note, or a file operation that times out**: [renames.md](docs/agents/renames.md)
5. **A rename that differs only in letter case, or a rename failure on Linux or Android**: [case-only-renames.md](docs/agents/case-only-renames.md)
6. **A file renamed again, or moved by another plugin or outside Obsidian, while a rename job is pending; `rename-journal.ts`**: [rename-races.md](docs/agents/rename-races.md)
7. **A backlink lookup, `runAsyncLinkUpdate`, `runInBatch` or `moveMany`, or the speed of a rename**: [backlinks-and-mass-moves.md](docs/agents/backlinks-and-mass-moves.md)
8. **`src/canvas/`, `link-update-filter.ts`, or any link a canvas holds**: [canvas.md](docs/agents/canvas.md)
9. **Which deletions the plugin acts on, `src/user-deletion/`, or `src/attachment-deletion/`**: [deletions.md](docs/agents/deletions.md)
10. **`src/rescue/`, or a deletion of a folder whose attachments other notes use**: [rescue.md](docs/agents/rescue.md)
11. **`src/empty-folders/`, `emptyFolderBehavior` or `adapter.rmdir`**: [empty-folders.md](docs/agents/empty-folders.md)
12. **`src/html-links/`, `src/bases-references/`, `src/frontmatter-paths/`, `src/settings-paths/` or `rename-batch-component.ts`**: [rename-follow-ups.md](docs/agents/rename-follow-ups.md)
13. **A new setting, a default, the preset, the first-run notice, or how `data.json` is read and saved**: [settings.md](docs/agents/settings.md)
14. **`api.d.ts`, `api-contract.ts` or `src/plugin-api/`**: [published-api.md](docs/agents/published-api.md)
15. **`rename-delete-handler-component.ts` against its twin in `@mnaoumov/obsidian-lib`, `getPluginConflicts()`, or translations**: [library-fork.md](docs/agents/library-fork.md)
16. **A numbered demo vault note, or the documentation site**: [docs-site.md](docs/agents/docs-site.md)
17. **The README film, a listing screenshot, or a change of the UI they show**: [captures.md](docs/agents/captures.md)
18. **`src/interrupted-renames/`, a rename cut short by a restart, or new work that rewrites links after a rename**: [interrupted-renames.md](docs/agents/interrupted-renames.md)

**New text goes into a topic file, never here.** A new topic gets a line above in the same commit. AI coding tools load this whole file into every session, so it stays under 40000 characters.

## Source layout: one folder per subject, tests beside what they test

`src/` holds only the entry point and the plugin class (`main.ts`, `plugin.ts` and their tests). Everything else sits in a subject folder, and an integration suite goes with the subject it pins rather than with the other integration suites: `rename-delete-handler/` (the handler copy and what only it uses), `rename/`, `interrupted-renames/` (finishing on load a rename that was cut short), `canvas/`, `rescue/`, `user-deletion/` (which deletions are the user's own), `empty-folders/` (the sweep, its command and the deleted note's own folder), `attachment-deletion/` (the scope guard and confirmation of what a note deletion deletes), `settings/` (including the first-run notice's message and the integration suites' shared settings snapshot), `plugin-api/` (the published API, its migration dialog and the dependents list), `coexistence/` (conflicts with other plugins and their locks), `performance/` (the `desktop-performance` suites) and `demo-vault-and-screenshots/`. A new file joins the folder of its subject; a new subject gets a folder only once it has at least three files.

## Rules that hold in every edit

The reasons and the measurements are in the topic file each rule links.

1. Every behavior is off by default. Do not turn a default on to make a demo or a test simpler; set it explicitly there ([settings.md](docs/agents/settings.md)).
2. The plugin never writes a missing `data.json` itself, and nothing in its load awaits `whenLoadedFromFile()` ([settings.md](docs/agents/settings.md)).
3. Only a deletion that went through `FileManager.promptForDeletion` cleans anything up. Do not widen that to `trashFile` ([deletions.md](docs/agents/deletions.md)).
4. Never call `metadataCache.getBacklinksForFile` on the rename or delete path. The library's helpers are the index ([backlinks-and-mass-moves.md](docs/agents/backlinks-and-mass-moves.md)).
5. `src/rename-delete-handler/rename-delete-handler-component.ts` is this plugin's own copy, forked from the library's. A fix here is not ported there ([library-fork.md](docs/agents/library-fork.md)).
6. `api.d.ts` imports nothing, and the plugin instance has no `api` getter ([published-api.md](docs/agents/published-api.md)).
7. The plugin is English-only, with no `i18next` ([library-fork.md](docs/agents/library-fork.md)).
8. In an integration suite, never call `app.vault.setConfig`: use `lib.useVaultConfig`. Hand back the plugin settings the suite staged. Call `flushQueue()` after the effect you wait for, never straight after the rename. Keep the waits of one closure under 30 s in total ([integration-tests.md](docs/agents/integration-tests.md)).

## Direction: stay Advanced-Exclude-agnostic; the fix is the disk-existence guard

This plugin must NOT couple to `Advanced Exclude` — no `app.advancedExclude`, no "bulk in progress" signal handshake. (In `obsidian-consistent-attachments-and-links`, which owned this handler before, a prototype gating the settings builder's `isPathIgnored` on `app.advancedExclude.isApplyingProjection` was committed then reverted precisely to keep the plugin agnostic.)

The bulk-deletion freeze was caused by the delete handler acting on **index-only removals** — a synthetic `vault.on('delete')` where the file still exists on disk (e.g. when a folder is hidden). The agnostic fix skips the handler when `await this.app.vault.adapter.exists(this.file.path)` is true. It lives in `DeleteHandler.handle()` in `src/rename-delete-handler/rename-delete-handler-component.ts` rather than in the settings builder's `isPathIgnored`, because `isPathIgnored` is synchronous and the existence check is awaited.

## Integration tests

> The integration tests run the built bundle in `dist/build`, not `node_modules`. Run `npm run build` first after any source or `@mnaoumov/obsidian-lib` change, or they silently exercise the stale bundle.
