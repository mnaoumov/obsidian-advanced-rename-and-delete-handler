import type { EventRef } from 'obsidian';

import {
  ContextId,
  evalInObsidian,
  pollInObsidian
} from 'obsidian-integration-testing';
import {
  afterAll,
  beforeAll,
  describe,
  expect,
  it
} from 'vitest';

import type { PluginSettingsSnapshot } from '../settings/settings-snapshot.integration-helper.ts';

import {
  readPluginSettings,
  writePluginSettings
} from '../settings/settings-snapshot.integration-helper.ts';

/*
 * Moving a note leaves EVERY embed in it pointing at a real file, however many attachments it has.
 *
 * See https://github.com/mnaoumov/obsidian-custom-attachment-location/issues/60 ("The image link is not
 * updated"). The reporter's only usable observation was a scale threshold — few images rewrite fine, many
 * leave "some image references ... while others will not change" — so the same scenario runs here at two
 * sizes, 3 and 30.
 *
 * **This suite does NOT pin the position-drift defect behind that issue, and cannot in this shape.** Its sibling
 * `note-move-concurrent-edit.desktop.integration.test.ts` is the ONLY guard of `getLinkIdentityKey` keying on
 * a link's text rather than its position. Measured 2026-09-20: with `position` added to that key, the sibling
 * fails with exactly the predicted tail (the 15 embeds below its mid-note insertion) while this suite passes
 * at both sizes — and the pre-conversion copy of this suite passes too, so the Node-side waiting below did
 * not weaken it.
 *
 * It cannot fail that way because a note's own rewrite never shifts its own links. The handler rewrites every
 * link in one holder through ONE `editReferences` call, and `editReferences` computes all of that file's changes from a
 * single metadata-cache read of a single content before applying any of them — so a link growing by a
 * longer folder name moves nothing another change is looked up by. A snapshot offset only goes stale if the
 * note's content changes between the snapshot and that read, and in this scenario nothing edits the note;
 * supplying that edit is precisely what the sibling adds. An earlier version of this header claimed the
 * opposite, from a 2026-09-02 probe in which both sizes went fully stale; that probe also turned the sibling
 * fully stale rather than stale below its insertion point, which is the signature of a key that matched no
 * link at all, not of drift.
 *
 * What it does pin is the scale half of the report: a thirty-attachment move — thirty attachment renames
 * through the plugin's queue, then one rewrite of a thirty-link note — leaves every embed resolving, and does
 * so at the small size too, so a regression that only appears with scale is told apart from one that does
 * not.
 *
 * `newLinkFormat: 'absolute'` is deliberate: with the default shortest-path format every link is just the bare
 * file name, which still resolves after the move whether or not anything rewrote it, so the suite would be
 * green without the rewrite having happened. Under the absolute format every link names the source folder,
 * so a link the handler skipped is left pointing at a path that no longer exists.
 *
 * Ported from `obsidian-custom-attachment-location`, which deleted the suite when it stopped registering a
 * rename/delete handler. Rewritten rather than copied: the original assigned to a settings object it found by
 * walking the plugin's component tree and used that plugin's per-note `./assets/${noteFileName}` attachment
 * folder, while here settings go in through this plugin's `migrateSettings` API — its only public write path
 * — and the attachments sit in Obsidian's own shared `./assets` folder, which is what makes MOVING the note
 * to another folder the operation that relocates them. Each closure repeats whatever it needs, because an
 * `evalInObsidian` callback is serialized and reaches nothing outside itself.
 *
 * Desktop-only: the link rewrite it guards is platform-independent, and the owner's call was to keep the
 * heavy timing-sensitive suites — this one, its sibling, and the folder-swap replay — off the Android
 * emulator pass, where a stale run costs far more than it proves. The light rename suites stay
 * cross-platform.
 *
 * ## The waiting happens in NODE, and no ceiling could have replaced that
 *
 * This scenario used to be ONE `evalInObsidian` closure declaring four 60 000 ms `waitUntil` calls — 240 000
 * ms of waiting inside a single `Runtime.evaluate`. A whole closure is one transport call, so that budget was
 * honoured by nothing: the desktop project's raised `commandTimeoutInMilliseconds` is itself 240 000, and the
 * test's own vitest timeout was 180 000, so the declared worst case could not be reached under either bound.
 * Lowering the ceilings instead was considered and refused — a 30-attachment move plus the handler's queue
 * drain can genuinely take minutes on a cold or loaded machine, which is why the ceilings were that size in
 * the first place, so any number small enough to fit one transport call is a number a legitimate slow run
 * fails at.
 *
 * So the long waits moved to Node, one short `poll` at a time, and the budgets below are now real: the three
 * of them plus the settings dialog sum to under this test's own timeout, which is the first time those two
 * numbers have agreed.
 *
 * **What that changes about the scenario, stated because it is a real change and not a refactor.** The old
 * shape awaited `renameFile` and then `flushQueue()` straight afterwards, as its proof that the move had
 * finished. Awaiting the rename cannot cross the transport boundary without putting the whole operation back
 * inside one call, so the rename is now FIRED, and the polls are what prove the OBSERVABLE effects arrived:
 * first that every attachment has reached the destination folder, then that every embed resolves again. A
 * rename that REJECTS has nowhere to surface once it is not awaited, so `start` stashes the rejection in the
 * shared `context` and `poll` reports it — which is what the `contextId` parameter is for, and it is the
 * only state here that cannot be re-derived from a path.
 *
 * **`flushQueue()` did NOT go away, and the first draft of this conversion was wrong to drop it.** Effects
 * arriving is not the same as the queue being empty, and one run drives every suite against one Obsidian
 * instance — so work still in flight when this test's `finally` removes its folders becomes the NEXT suite's
 * problem. Measured: with the drain dropped, the desktop aggregate failed two runs out of two, each time in
 * a different innocent suite reading a half-written file, against three green runs on the unchanged branch.
 * So the drain stays; it simply happens where this repo's own rule has always said to put it — AFTER the
 * effect being waited for, not on the line after the rename — and by then what is left to drain is tail
 * work that fits inside one transport call.
 */

const PLUGIN_ID = 'advanced-rename-and-delete-handler';
const SOURCE_PLUGIN_ID = 'obsidian-custom-attachment-location';
const ATTACHMENT_COUNTS = [3, 30];
const SCENARIO_TIMEOUT_IN_MILLISECONDS = 180_000;

/*
 * Under the transport's ~30s per-closure cap, not at it. This is the one closure here that still waits
 * in-page, because what it waits on cannot cross the boundary: a live `migrateSettings` promise and the
 * `isSettled` flag its handlers set. It is a settings write and a modal, which settle in well under a second,
 * so it is the whole of this file's in-closure budget.
 */
const SETTINGS_WAIT_TIMEOUT_IN_MILLISECONDS = 8000;

/**
 * The Node-side budget for the created embeds to reach the metadata cache.
 */
const INDEX_TIMEOUT_IN_MILLISECONDS = 30_000;

/**
 * The Node-side budget for the handler to carry every attachment into the destination folder.
 *
 * The long one, because this is the step the issue is about: thirty attachments moved one at a time through
 * the plugin's own operation queue. Safe to be long because Node does the waiting.
 */
const MOVE_TIMEOUT_IN_MILLISECONDS = 90_000;

/**
 * The Node-side budget for the rewritten links to settle.
 */
const REWRITE_TIMEOUT_IN_MILLISECONDS = 45_000;

/**
 * How long the stall report waits to see whether the handler's queue drains.
 */
const QUEUE_PROBE_IN_MILLISECONDS = 2000;

interface MigratableSettingsLike {
  readonly shouldHandleRenames?: boolean;
  readonly shouldRenameAttachmentFolder?: boolean;
}

interface MigrateSettingsParamsLike {
  readonly proposedSettings: MigratableSettingsLike;
  readonly sourcePluginId: string;
}

interface MigrateSettingsResultLike {
  readonly isApplied: boolean;
}

interface MigrationApiLike {
  readonly getSettings?: () => unknown;
  readonly migrateSettings: (params: MigrateSettingsParamsLike) => Promise<MigrateSettingsResultLike>;
}

/**
 * What the move poll reports back to Node.
 */
interface MoveProbe {
  readonly movedAttachmentCount: number;

  /**
   * The message of the rejection the fired rename produced, or `null` while it has not rejected.
   *
   * The rename is deliberately not awaited, so this is the only route a genuine failure has back to Node —
   * without it a rejected rename reads as an attachment count that never rises.
   */
  readonly renameError: null | string;
}

/**
 * The state `start` leaves for `poll`, shared through the call's {@link ContextId}.
 */
interface NoteMoveContext {
  // eslint-disable-next-line typescript-dev-toolkit/readonly-interface-members -- The running integration probe updates this state across callbacks.
  renameError?: string;

  /**
   * The vault `rename` listener `start` registers, so the stall report can say which renames arrived.
   */
  // eslint-disable-next-line typescript-dev-toolkit/readonly-interface-members -- The running integration probe updates this state across callbacks.
  renameEventRef?: EventRef;

  /**
   * Every vault `rename` event since the rename was fired, as `+<ms> <old> -> <new>`.
   */
  // eslint-disable-next-line typescript-dev-toolkit/readonly-interface-members -- The running integration probe updates this state across callbacks.
  renameLog?: string[];

  /**
   * When `start` fired the rename, as `Date.now()`.
   */
  // eslint-disable-next-line typescript-dev-toolkit/readonly-interface-members -- The running integration probe updates this state across callbacks.
  renameStartTime?: number;
}

interface NoteMoveResult {
  readonly movedAttachmentCount: number;
  readonly noteContentAfter: string;
  readonly staleLinks: readonly string[];
  readonly totalLinkCount: number;
}

interface ObsidianLibStateLike {
  readonly pluginApiRegistry?: PluginApiRegistryWrapperLike;
}

/**
 * The slice of the `@mnaoumov/obsidian-lib` cross-plugin registry a closure reads the API from: the wire-level path
 * that library's Plugin API protocol guide freezes, so a suite reaches the plugin the way a consumer does.
 */
interface PluginApiRegistryHostLike {
  readonly __obsidianLib?: ObsidianLibStateLike;
}

interface PluginApiRegistryLike {
  readonly records?: Partial<Record<string, readonly PublishedPluginApiRecordLike[]>>;
}

interface PluginApiRegistryWrapperLike {
  readonly value?: PluginApiRegistryLike;
}

interface PublishedPluginApiRecordLike {
  readonly api: MigrationApiLike;
  readonly isRevoked: boolean;
}

/**
 * The three vault configs this scenario overwrites, carried back to Node so the restore is a Node-side
 * `finally` that runs however the scenario ends.
 */
interface VaultConfigSnapshot {
  readonly alwaysUpdateLinks: unknown;
  readonly attachmentFolderPath: unknown;
  readonly newLinkFormat: unknown;
}

/*
 * This plugin's settings outlive each test file — one run drives every suite against one Obsidian instance —
 * so what this suite stages must not become the starting point of whichever file the sequencer runs next.
 * Handed back the way the Node-side `finally` below hands back the vault configs. See
 * `settings-snapshot.integration-helper.ts`.
 */
let originalSettings: PluginSettingsSnapshot;

beforeAll(async () => {
  originalSettings = await readPluginSettings();
});

afterAll(async () => {
  await writePluginSettings(originalSettings);
});

describe('Moving a note with attachments', () => {
  for (const attachmentCount of ATTACHMENT_COUNTS) {
    it(`keeps every one of its ${attachmentCount.toString()} embeds resolving`, async () => {
      const SRC_FOLDER = `rdh-note-move-${attachmentCount.toString()}-src`;
      // Any folder other than the source would do: under the absolute format a missed rewrite then names a gone path.
      const DST_FOLDER = `rdh-note-move-${attachmentCount.toString()}-destination-with-a-much-longer-name`;
      const SRC_NOTE = `${SRC_FOLDER}/note.md`;
      const DST_NOTE = `${DST_FOLDER}/note.md`;
      const SRC_ATTACHMENT_FOLDER = `${SRC_FOLDER}/assets`;
      const DST_ATTACHMENT_FOLDER = `${DST_FOLDER}/assets`;

      const contextId = new ContextId<NoteMoveContext>();
      const originalConfigs = await stageVaultConfigs();

      try {
        await applySettings();
        await createFixture();
        await waitForEmbedsToIndex();
        await moveNote();
        await waitForLinksToSettle();

        const result = await readResult();

        /*
         * The scenario staged what it claims to: the note kept all its embeds and every attachment followed
         * it. Without these, an empty stale-link list would prove nothing.
         */
        expect(result.totalLinkCount).toBe(attachmentCount);
        expect(result.movedAttachmentCount).toBe(attachmentCount);

        /*
         * Every embed must still resolve. Asserted on the whole list rather than a count, so a partial failure
         * NAMES the links that went stale — which of them fail is the first evidence of what broke: a
         * contiguous tail says an offset drifted, every link says the snapshot lookup matched nothing.
         */
        expect(result.staleLinks).toStrictEqual([]);
      } finally {
        await stopRecordingRenames();
        await drainQueue();
        await restore(originalConfigs);
        await contextId.dispose();
      }

      /**
       * Drains whatever is left on the handler's own operation queue.
       *
       * This is the `flushQueue()` the pre-conversion shape awaited on the line after the rename, where it
       * covered the whole move; here it runs once the polls above have already proven the move's effects
       * arrived, so what is left is tail work and the call is short. It is not optional bookkeeping — see the
       * file header for what dropping it cost — and it runs from the `finally` so a failed assertion cannot
       * hand a live queue to the next suite.
       *
       * A rejection is swallowed: this runs on the failure path too, and a stuck queue must not replace the
       * assertion that actually failed.
       */
      async function drainQueue(): Promise<void> {
        try {
          await evalInObsidian({
            async callback({ lib: { flushQueue } }): Promise<void> {
              await flushQueue();
            }
          });
        } catch {
          // Reported by whatever the scenario itself found, which is the more useful failure.
        }
      }

      /**
       * Writes the plugin's own defaults through its migration API and approves the dialog that raises.
       *
       * Stated explicitly rather than left to the defaults, so the scenario cannot silently drift with them.
       * A proposal that matches what the plugin already holds resolves with no dialog at all, so the wait
       * settles on either outcome rather than insisting on a modal that may never appear.
       */
      async function applySettings(): Promise<void> {
        await evalInObsidian({
          async callback({
            lib: { waitUntil },
            pluginId,
            sourcePluginId,
            waitTimeoutInMilliseconds
          }): Promise<void> {
            const apiRecord = (window as PluginApiRegistryHostLike).__obsidianLib?.pluginApiRegistry?.value?.records?.[pluginId]
              ?.find((candidate) => !candidate.isRevoked);
            if (!apiRecord) {
              throw new Error(`${pluginId} has published no API`);
            }

            const api = apiRecord.api;

            const migrationPromise = api.migrateSettings({
              proposedSettings: {
                shouldHandleRenames: true,
                shouldRenameAttachmentFolder: true
              },
              sourcePluginId
            });
            let isSettled = false;
            /*
             * Never rejects — the `catch` absorbs it — so awaiting it below keeps it from floating, while the
             * migration's own rejection still surfaces from the `await` that follows.
             */
            const settlementPromise = migrationPromise
              .then(() => {
                isSettled = true;
              })
              .catch(() => {
                isSettled = true;
              });

            await waitUntil({
              message: 'the settings dialog opens, or the proposal turns out to change nothing',
              predicate: () => isSettled || document.querySelector('.modal-container') !== null,
              timeoutInMilliseconds: waitTimeoutInMilliseconds
            });

            const modalEl = document.querySelector('.modal-container');
            if (modalEl) {
              const okButton = [...modalEl.querySelectorAll('button')].find((button) => button.textContent === 'OK');
              if (!okButton) {
                throw new Error('the settings dialog has no OK button');
              }

              okButton.click();
            }

            await settlementPromise;
            const migrateSettingsResult = await migrationPromise;
            if (!migrateSettingsResult.isApplied) {
              throw new Error('the settings were not applied');
            }
          },
          input: {
            pluginId: PLUGIN_ID,
            sourcePluginId: SOURCE_PLUGIN_ID,
            waitTimeoutInMilliseconds: SETTINGS_WAIT_TIMEOUT_IN_MILLISECONDS
          }
        });
      }

      /**
       * Builds the source tree: the attachment folder, the destination folder, the attachments, and the note
       * embedding every one of them.
       */
      async function createFixture(): Promise<void> {
        await evalInObsidian({
          async callback({
            app,
            count,
            destinationFolder,
            srcAttachmentFolder,
            srcNote
          }): Promise<void> {
            await app.vault.createFolder(srcAttachmentFolder);
            await app.vault.createFolder(destinationFolder);

            const noteLines: string[] = [];
            for (let index = 0; index < count; index++) {
              const attachmentPath = `${srcAttachmentFolder}/img-${index.toString().padStart(3, '0')}.png`;
              await app.vault.createBinary(attachmentPath, new ArrayBuffer(8));
              noteLines.push(`Image ${index.toString()}: ![[${attachmentPath}]]`);
            }

            await app.vault.create(srcNote, `${noteLines.join('\n\n')}\n`);
          },
          input: {
            count: attachmentCount,
            destinationFolder: DST_FOLDER,
            srcAttachmentFolder: SRC_ATTACHMENT_FOLDER,
            srcNote: SRC_NOTE
          }
        });
      }

      /**
       * Fires the rename and waits, from Node, for every attachment to arrive in the destination folder.
       *
       * `start` does NOT await the rename: awaiting it would put the whole move — the very thing that can run
       * for minutes — back inside one transport call. The attachment count arriving is the proof the queue
       * ran, in place of the `flushQueue()` the old shape awaited here.
       */
      async function moveNote(): Promise<void> {
        let probe: MoveProbe;
        try {
          probe = await pollMove();
        } catch (error) {
          /*
           * The one failure seen here (2026-11-07, a desktop aggregate on a machine running five bulk items on two
           * logical processors) was this poll timing out with no attachment moved, and it did not reproduce. So a
           * timeout carries what the page looked like at that moment, which is the evidence a recurrence needs.
           */
          const stallReport = await describeMoveStall();
          throw new Error(`${error instanceof Error ? error.message : String(error)}\n${stallReport}`, { cause: error });
        }

        if (probe.renameError !== null) {
          throw new Error(`the rename rejected: ${probe.renameError}`);
        }
      }

      /**
       * Fires the rename and polls for the attachments to arrive.
       *
       * @returns The last probe, once every attachment arrived or the rename rejected.
       */
      async function pollMove(): Promise<MoveProbe> {
        return await pollInObsidian({
          contextId,
          input: {
            destinationAttachmentFolder: DST_ATTACHMENT_FOLDER,
            destinationNote: DST_NOTE,
            srcNote: SRC_NOTE
          },
          poll({ app, context, destinationAttachmentFolder }): MoveProbe {
            return {
              movedAttachmentCount: app.vault.getFiles().filter((file) => file.path.startsWith(`${destinationAttachmentFolder}/`)).length,
              renameError: context.renameError ?? null
            };
          },
          start({ app, context, destinationNote, srcNote }): void {
            const note = app.vault.getFileByPath(srcNote);
            if (!note) {
              throw new Error(`Note ${srcNote} not found.`);
            }

            const renameStartTime = Date.now();
            const renameLog: string[] = [];
            context.renameStartTime = renameStartTime;
            context.renameLog = renameLog;
            context.renameEventRef = app.vault.on('rename', (file, oldPath) => {
              renameLog.push(`+${String(Date.now() - renameStartTime)} ms ${oldPath} -> ${file.path}`);
            });

            app.fileManager.renameFile(note, destinationNote).catch((error: unknown) => {
              context.renameError = error instanceof Error ? error.message : String(error);
            });
          },
          timeoutInMilliseconds: MOVE_TIMEOUT_IN_MILLISECONDS,
          timeoutMessage: 'the attachments never finished moving into the destination folder',
          until: (result: MoveProbe): boolean => result.renameError !== null || result.movedAttachmentCount >= attachmentCount
        });
      }

      /**
       * Describes where the move stood when its poll gave up.
       *
       * Says where the note and the attachments are, in the index and on disk, which renames the vault reported
       * and when, what the handler would read (the vault configs, the plugin settings, whether the plugin is
       * loaded, and any `Custom Attachment Location` API record another suite left published), whether the
       * handler's queue drains, and the metadata cache's state. A failure inside it is reported in its place,
       * so the original timeout still surfaces.
       *
       * @returns The report, one line per fact.
       */
      async function describeMoveStall(): Promise<string> {
        try {
          return await evalInObsidian({
            async callback({
              app,
              context,
              destinationFolder,
              lib: { flushQueue },
              pluginId,
              queueProbeInMilliseconds,
              sourcePluginId,
              srcFolder
            }): Promise<string> {
              /*
               * Under the transport's ~30s per-closure cap, not at it. The only wait is the queue probe, a couple of
               * seconds, because a queue that is still busy then is all the report needs to say.
               */
              const folderLines = [
                ...(await describeFolder(srcFolder)),
                ...(await describeFolder(destinationFolder))
              ];
              const queueLine = await probeQueue();
              return [
                describeRename(),
                ...folderLines,
                describeRenameEvents(),
                describeConfigs(),
                ...describePlugin(),
                queueLine,
                describeCache(),
                `modal ${document.querySelector('.modal-container')?.textContent ?? 'none'}`
              ].join('\n');

              function describeRename(): string {
                const elapsed = context.renameStartTime === undefined ? 'never fired' : `${String(Date.now() - context.renameStartTime)} ms ago`;
                const outcome = context.renameError === undefined ? 'not rejected' : `rejected: ${context.renameError}`;
                return `rename fired ${elapsed}, ${outcome}`;
              }

              async function describeFolder(folder: string): Promise<string[]> {
                const indexed = app.vault.getFiles()
                  .filter((file) => file.path.startsWith(`${folder}/`))
                  .map((file) => file.path.slice(folder.length + 1));
                const assetsFolder = `${folder}/assets`;
                let diskLine = `on disk: ${assetsFolder} does not exist`;
                if (await app.vault.adapter.exists(assetsFolder)) {
                  const listed = await app.vault.adapter.list(assetsFolder);
                  diskLine = `on disk in ${assetsFolder}: ${String(listed.files.length)} file(s)`;
                }
                return [`indexed under ${folder}: ${String(indexed.length)} [${indexed.join(', ')}]`, diskLine];
              }

              function describeRenameEvents(): string {
                const renameLog = context.renameLog ?? [];
                return `vault rename events: ${String(renameLog.length)} [${renameLog.slice(-10).join('; ')}]`;
              }

              function describeConfigs(): string {
                const attachmentFolderPath = String(JSON.stringify(app.vault.getConfig('attachmentFolderPath')));
                const newLinkFormat = String(JSON.stringify(app.vault.getConfig('newLinkFormat')));
                const alwaysUpdateLinks = String(JSON.stringify(app.vault.getConfig('alwaysUpdateLinks')));
                return `vault configs: attachmentFolderPath ${attachmentFolderPath}, newLinkFormat ${newLinkFormat}, alwaysUpdateLinks ${alwaysUpdateLinks}`;
              }

              function describePlugin(): string[] {
                const records = (window as PluginApiRegistryHostLike).__obsidianLib?.pluginApiRegistry?.value?.records;
                const apiRecord = records?.[pluginId]?.find((candidate) => !candidate.isRevoked);
                const enabledState = app.plugins.enabledPlugins.has(pluginId) ? 'enabled' : 'NOT enabled';
                const loadedState = app.plugins.getPlugin(pluginId) ? 'loaded' : 'NOT loaded';
                const settings = apiRecord?.api.getSettings ? String(JSON.stringify(apiRecord.api.getSettings())) : 'unavailable';
                const sourceRecordCount = records?.[sourcePluginId]?.filter((candidate) => !candidate.isRevoked).length ?? 0;
                return [
                  `plugin ${enabledState}, ${loadedState}, API ${apiRecord ? 'published' : 'NOT published'}`,
                  `plugin settings: ${settings}`,
                  `unrevoked ${sourcePluginId} API records: ${String(sourceRecordCount)}`
                ];
              }

              async function probeQueue(): Promise<string> {
                const busyLine = `handler queue still busy after ${String(queueProbeInMilliseconds)} ms`;
                return await Promise.race([
                  flushQueue().then(() => 'handler queue drains'),
                  new Promise<string>((resolve) => {
                    window.setTimeout(() => {
                      resolve(busyLine);
                    }, queueProbeInMilliseconds);
                  })
                ]);
              }

              function describeCache(): string {
                const { fileManager, metadataCache } = app;
                const cacheState = metadataCache.isCacheClean() ? 'clean' : 'NOT clean';
                const taskCount = String(metadataCache.inProgressTaskCount);
                const waiterCount = String(metadataCache.onCleanCacheCallbacks.length);
                const linkUpdateState = fileManager.inProgressUpdates === null ? 'not running' : 'running';
                return `metadata cache ${cacheState} (${taskCount} task(s) in progress, ${waiterCount} waiter(s)); link update ${linkUpdateState}`;
              }
            },
            contextId,
            input: {
              destinationFolder: DST_FOLDER,
              pluginId: PLUGIN_ID,
              queueProbeInMilliseconds: QUEUE_PROBE_IN_MILLISECONDS,
              sourcePluginId: SOURCE_PLUGIN_ID,
              srcFolder: SRC_FOLDER
            }
          });
        } catch (error) {
          return `stall report failed: ${error instanceof Error ? error.message : String(error)}`;
        }
      }

      /**
       * Removes the vault `rename` listener `start` registered, if it got that far.
       */
      async function stopRecordingRenames(): Promise<void> {
        try {
          await evalInObsidian({
            callback({ app, context }): void {
              if (!context.renameEventRef) {
                return;
              }

              app.vault.offref(context.renameEventRef);
              delete context.renameEventRef;
            },
            contextId
          });
        } catch {
          // A listener left behind only records; the scenario's own failure is the one to report.
        }
      }

      /**
       * Reads what the move left behind.
       *
       * @returns The moved note's content, its embeds, and which of them resolve to nothing.
       */
      async function readResult(): Promise<NoteMoveResult> {
        return await evalInObsidian({
          async callback({
            app,
            destinationAttachmentFolder,
            destinationNote
          }): Promise<NoteMoveResult> {
            const movedNote = app.vault.getFileByPath(destinationNote);
            if (!movedNote) {
              throw new Error(`Note ${destinationNote} not found.`);
            }

            const noteContentAfter = await app.vault.read(movedNote);
            return {
              movedAttachmentCount: app.vault.getFiles().filter((file) => file.path.startsWith(`${destinationAttachmentFolder}/`)).length,
              noteContentAfter,
              staleLinks: collectStaleLinks(noteContentAfter),
              totalLinkCount: collectLinkPaths(noteContentAfter).length
            };

            /**
             * Reads the embed targets out of the note's text.
             *
             * @param content - The note's content.
             * @returns The link paths, in the order they appear.
             */
            function collectLinkPaths(content: string): string[] {
              return [...content.matchAll(/!\[\[(?<linkPath>[^\]|]+)/g)]
                .map((match) => match.groups?.['linkPath']?.trim() ?? '')
                .filter((linkPath) => linkPath !== '');
            }

            /**
             * Picks out the embeds that no longer resolve to a file.
             *
             * Asked of the metadata cache rather than matched as text: Obsidian rewrites using the vault's
             * configured link format, so a correct rewrite can legitimately come back in a different shape.
             * Whether the link still points at a file is the whole of what the issue reports.
             *
             * @param content - The note's content.
             * @returns The link paths that resolve to nothing.
             */
            function collectStaleLinks(content: string): string[] {
              return collectLinkPaths(content).filter((linkPath) => !app.metadataCache.getFirstLinkpathDest(linkPath, destinationNote));
            }
          },
          input: {
            destinationAttachmentFolder: DST_ATTACHMENT_FOLDER,
            destinationNote: DST_NOTE
          }
        });
      }

      /**
       * Puts the vault configs back and removes the two folders this scenario created.
       *
       * Runs from a Node-side `finally`, so it happens however the scenario ends — a timed-out poll included.
       *
       * @param configs - What {@link stageVaultConfigs} read before overwriting them.
       */
      async function restore(configs: VaultConfigSnapshot): Promise<void> {
        await evalInObsidian({
          async callback({
            alwaysUpdateLinks,
            app,
            attachmentFolderPath,
            folderPaths,
            newLinkFormat
          }): Promise<void> {
            app.vault.setConfig('attachmentFolderPath', attachmentFolderPath);
            app.vault.setConfig('alwaysUpdateLinks', alwaysUpdateLinks);
            app.vault.setConfig('newLinkFormat', newLinkFormat);
            // Saved at once, so a reload of `app.json` before the debounced save cannot hand the next suite `absolute`.
            await app.vault.saveConfig();
            /*
             * Through the adapter, as the conflicting-plugin suite does: a fixture teardown must not travel
             * back through the very delete path this plugin patches, which would make the cleanup part of
             * what is under test.
             */
            for (const folderPath of folderPaths) {
              if (await app.vault.adapter.exists(folderPath)) {
                await app.vault.adapter.rmdir(folderPath, true);
              }
            }
          },
          input: {
            alwaysUpdateLinks: configs.alwaysUpdateLinks,
            attachmentFolderPath: configs.attachmentFolderPath,
            folderPaths: [SRC_FOLDER, DST_FOLDER],
            newLinkFormat: configs.newLinkFormat
          }
        });
      }

      /**
       * Reads the three vault configs this scenario overwrites, and overwrites them.
       *
       * @returns What was there before, for {@link restore}.
       */
      async function stageVaultConfigs(): Promise<VaultConfigSnapshot> {
        return await evalInObsidian({
          async callback({ app }): Promise<VaultConfigSnapshot> {
            const snapshot: VaultConfigSnapshot = {
              alwaysUpdateLinks: app.vault.getConfig('alwaysUpdateLinks'),
              attachmentFolderPath: app.vault.getConfig('attachmentFolderPath'),
              newLinkFormat: app.vault.getConfig('newLinkFormat')
            };

            app.vault.setConfig('attachmentFolderPath', './assets');
            // Obsidian otherwise asks for confirmation through a modal, which would stall a headless run.
            app.vault.setConfig('alwaysUpdateLinks', true);
            // See the file header: the default shortest-path format would leave every rewritten link textually identical.
            app.vault.setConfig('newLinkFormat', 'absolute');
            /*
             * Saved at once, like the restore. `setConfig` alone leaves the old values in `app.json` until the
             * debounced save, and a config reload in that gap copies them back over memory. That is how the 30-embed
             * case failed 3 runs of 3 in the after-layout-ready project (2026-11-25): its stall report read
             * `attachmentFolderPath "/"` and `newLinkFormat "shortest"`, the values the 3-embed case's restore had
             * just saved, so the handler resolved the note's attachment folder to the vault root and moved nothing.
             */
            await app.vault.saveConfig();

            return snapshot;
          }
        });
      }

      /**
       * Waits, from Node, for every embed in the created note to reach the metadata cache.
       *
       * The handler builds its rewrite plan from that cache, so a half-resolved note would under-report the
       * defect.
       */
      async function waitForEmbedsToIndex(): Promise<void> {
        await pollInObsidian({
          input: { srcNote: SRC_NOTE },
          poll({ app, srcNote }): number {
            const note = app.vault.getFileByPath(srcNote);
            return note ? app.metadataCache.getFileCache(note)?.embeds?.length ?? 0 : 0;
          },
          timeoutInMilliseconds: INDEX_TIMEOUT_IN_MILLISECONDS,
          timeoutMessage: 'the note\'s embeds never reached the metadata cache',
          until: (embedCount: number): boolean => embedCount >= attachmentCount
        });
      }

      /**
       * Waits, from Node, for every embed in the moved note to resolve again.
       *
       * The timeout is swallowed deliberately: a link left stale must be reported by the assertion above,
       * which names WHICH links went stale — their identity is the evidence for the position-drift mechanism
       * — rather than as an opaque wait failure.
       */
      async function waitForLinksToSettle(): Promise<void> {
        try {
          await pollInObsidian({
            input: { destinationNote: DST_NOTE },
            async poll({ app, destinationNote }): Promise<number> {
              const movedNote = app.vault.getFileByPath(destinationNote);
              if (!movedNote) {
                return -1;
              }

              const content = await app.vault.read(movedNote);
              return [...content.matchAll(/!\[\[(?<linkPath>[^\]|]+)/g)]
                .map((match) => match.groups?.['linkPath']?.trim() ?? '')
                .filter((linkPath) => linkPath !== '' && !app.metadataCache.getFirstLinkpathDest(linkPath, destinationNote))
                .length;
            },
            timeoutInMilliseconds: REWRITE_TIMEOUT_IN_MILLISECONDS,
            timeoutMessage: 'some embeds in the moved note never resolved again',
            until: (staleLinkCount: number): boolean => staleLinkCount === 0
          });
        } catch {
          // Reported by the stale-link assertion instead.
        }
      }
    }, SCENARIO_TIMEOUT_IN_MILLISECONDS);
  }
});
