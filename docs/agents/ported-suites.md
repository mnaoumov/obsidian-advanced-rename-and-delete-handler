# The suites ported from `Custom Attachment Location`

## The rename/delete regression suites, and how they were ported

Seven suites came from `obsidian-custom-attachment-location` when it stopped registering a rename/delete handler; each pins a real reported issue against that plugin's tracker, and each one's header names its issue. Six landed as files, the seventh was folded into an existing one:

| Suite | Pins |
| --- | --- |
| `rename-alias-refresh.cross-platform` | #20 — an alias equal to the old base name is refreshed to the new one |
| `canvas-attachment-move.cross-platform` | #22 — moving a `.canvas` moves an attachment found via its own references |
| `canvas-partial-write-guard.cross-platform` | #45 — a partial `.canvas` is never written back to disk |
| `foreign-locked-folder-swap.desktop` | #49 — every rename of another plugin's locked transaction is left alone |
| `note-move-many-attachments.desktop` | #60 — moving a note leaves every embed resolving, at 3 and at 30 |
| `note-move-concurrent-edit.desktop` | #60 — and still does when an outside edit lands mid-rename |
| `native-link-update-fallback.cross-platform` | #47 — its first case absorbed the phantom-old-path assertion |

Three substitutions were forced, and they are the things to preserve when editing any of them:

- **Settings go in through the published API's `migrateSettings` and its approval dialog**, not by assignment. Every closure reaches that API the way a library-free consumer does — the first unrevoked record at `globalThis.__obsidianLib.pluginApiRegistry.value.records[pluginId]` — because the plugin instance carries no `api` member. The originals walked the owning plugin's component tree to find a live settings object; this plugin's only public write path is that API, so every suite carries the same `applySettings` helper (an `evalInObsidian` callback is serialized, so it cannot share one).
- **The attachment folder is Obsidian's own `attachmentFolderPath` vault config**, not the owning plugin's setting, and there is no equivalent of its per-note `${noteFileName}` token. So the ported scenarios use a SHARED `./assets` folder, and the note-move suites **move the note to another folder** rather than renaming it in place — that is what relocates a shared attachment folder, and (under `newLinkFormat: 'absolute'`) what makes every link name a folder that no longer exists until the handler rewrites it. The alternative, kept in reserve, is the stub `Custom Attachment Location` plugin API record the performance suite publishes as a stand-in for that plugin.
- **Locks come from `lib.ResourceLockComponent`**, not from the library's realm-global bag: `lockForPath({ mode: 'subtree' })` under a foreign plugin id, and `isLockedByAncestorForPath` to report a rename's lock coverage.

Four of the seven were `it.skip` in their old home, for a shared-instance `renameFile`/`onCleanCache` stall in that plugin's much larger desktop aggregate. **None of them is skipped here** — measured, not assumed: the whole desktop aggregate runs 12 files / 17 tests in ~30s. The single remaining `it.skip` is documentation, in `canvas-partial-write-guard`, for the `Advanced Canvas` mid-initialization race that cannot be staged headlessly; it carries the manual recipe.

Two measurements worth keeping, because they contradict what the originals' comments claimed:

- `note-move-many-attachments` **cannot** reproduce the position-drift defect, and `note-move-concurrent-edit` is its only guard. Re-measured 2026-09-20: with `position` added to `getLinkIdentityKey`, the concurrent-edit suite fails with exactly the tail below its mid-note insertion and the many-attachments suite passes at both sizes. `editLinks` rewrites one holder from a single cache read, so a rewritten link growing shifts nothing that is looked up afterwards; only an outside edit between the snapshot and that read can. An earlier measurement here said the opposite — both sizes fully stale, 2026-09-02 — but that probe turned the concurrent-edit suite fully stale too rather than stale below its insertion, the signature of a key that matched no link at all. The many-attachments suite stays for the scale half of the report, at 3 and 30.
- `foreign-locked-folder-swap` **cannot** be broken from this repo: neutralizing this plugin's own foreign-lock skip in `handleRename` leaves it green, because both fixes it guards are the library's (`@mnaoumov/obsidian-lib`'s). It is a consumer-side guard over library behavior. Its lock-coverage assertion is live all the same — weakening the transaction's locks to `mode: 'file'` fails it, naming the three uncovered steps.

`scripts/vitest-config.ts` raises the desktop transport's `commandTimeoutInMilliseconds` to 240s for these. A whole `evalInObsidian` callback is ONE `Runtime.evaluate`, and the transport's 30s default kills a longer one while `vitest` is still waiting — reported as `CDP command timed out ... Runtime.evaluate`, naming neither the pending `waitUntil` nor the assertion that never ran. **That raise is a backstop, not a budget** — see *A closure's declared waiting is summed against the transport's 30s DEFAULT* in [integration-tests.md](integration-tests.md).
