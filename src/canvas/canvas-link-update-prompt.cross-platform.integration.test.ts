import { evalInObsidian } from 'obsidian-integration-testing';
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
 * With Obsidian's *Automatically update internal links* (`alwaysUpdateLinks`) OFF, which is Obsidian's own default,
 * a canvas link update the handler hands back to Obsidian is applied without Obsidian's *Update links* prompt.
 *
 * The handler used to hand every canvas link update back to Obsidian's native `updateAllLinks`. With the setting
 * off that call does not update. It opens *Update links - Do you want to update internal links that link to this
 * file?* and awaits an answer. So moving a canvas raised that prompt about the ATTACHMENT the handler moved with
 * it, a file the user never touched, and until somebody answered, the attachment's `renameFile` did not return
 * and every later rename or delete waited behind it in this plugin's serial queue. The handler now rewrites a
 * canvas holder's links itself (`editRenameBacklinks`), and the links that only TARGET a canvas, still handed
 * back, are applied without the prompt (`updateAllLinksWithoutPrompt`), both in
 * `src/rename-delete-handler/rename-delete-handler-component.ts`. The text node pins that the canvas is still
 * updated, by whichever of the two.
 *
 * The canvas is indexed before the move, the state every real canvas is in, because the prompt only comes when
 * Obsidian's canvas index holds the canvas and so finds the reference to update. The header of
 * `canvas-partial-write-guard.cross-platform.integration.test.ts` has the race that otherwise decides it.
 *
 * Cross-platform: the prompt and the queue behave the same on a phone, and the manifest declares
 * `isDesktopOnly: false`.
 */

const PLUGIN_ID = 'advanced-rename-and-delete-handler';
const SOURCE_PLUGIN_ID = 'obsidian-custom-attachment-location';

interface CanvasDataLike {
  readonly nodes: readonly CanvasNodeLike[];
}

interface CanvasNodeLike {
  readonly text?: string;
  readonly type: string;
}

interface CanvasPromptResult {
  readonly hasAttachmentAtNewPath: boolean;
  readonly hasAttachmentAtOldPath: boolean;
  readonly isAlwaysUpdateLinksOn: boolean;
  readonly promptTexts: readonly string[];
  readonly textNodeTargetPath: null | string;
}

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
  readonly migrateSettings: (params: MigrateSettingsParamsLike) => Promise<MigrateSettingsResultLike>;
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

// An entry of the canvas index's file queue, read only for the path a timed-out wait reports.
interface QueuedFileLike {
  readonly path?: string;
}

/*
 * This plugin's settings outlive each test file — one run drives every suite against one Obsidian instance —
 * so what this suite stages must not become the starting point of whichever file the sequencer runs next.
 * Handed back the way the `finally` block below hands back the vault config. See
 * `settings-snapshot.integration-helper.ts`.
 */
let originalSettings: PluginSettingsSnapshot;

beforeAll(async () => {
  originalSettings = await readPluginSettings();
});

afterAll(async () => {
  await writePluginSettings(originalSettings);
});

describe('Moving a canvas with alwaysUpdateLinks off', () => {
  it('updates the canvas link to the moved attachment without the Update links prompt', async () => {
    const result = await evalInObsidian({
      async callback({
        app,
        lib: {
          flushQueue,
          waitUntil
        },
        pluginId,
        sourcePluginId
      }): Promise<CanvasPromptResult> {
        const SRC_FOLDER = 'rdh-canvas-prompt-src';
        const DST_FOLDER = 'rdh-canvas-prompt-dst';
        const SRC_CANVAS = `${SRC_FOLDER}/board.canvas`;
        const DST_CANVAS = `${DST_FOLDER}/board.canvas`;
        const SRC_ATTACHMENT = `${SRC_FOLDER}/assets/img.png`;
        const DST_ATTACHMENT = `${DST_FOLDER}/assets/img.png`;
        /*
         * Under the transport's ~30s per-closure cap, not at it. `applySettings` is charged twice, at the
         * start and in the `finally`, and with {@link INDEX_TIMEOUT_IN_MILLISECONDS}, the two
         * {@link EFFECT_TIMEOUT_IN_MILLISECONDS} waits and {@link CLOSE_TIMEOUT_IN_MILLISECONDS} that makes
         * 29 000 ms in total. Everything waited on here lands in well under a second.
         */
        const WAIT_TIMEOUT_IN_MILLISECONDS = 5000;
        /*
         * 7-39 ms from the canvas's creation to its entry in Obsidian's canvas index, measured alone at 100 % CPU
         * (2026-11-07). A loaded desktop aggregate in the after-layout-ready project missed a 2 s budget here, so
         * the budget is 5 s.
         */
        const INDEX_TIMEOUT_IN_MILLISECONDS = 5000;
        const EFFECT_TIMEOUT_IN_MILLISECONDS = 6000;
        // A modal's close animation, which takes a few hundred milliseconds.
        const CLOSE_TIMEOUT_IN_MILLISECONDS = 2000;

        const apiRecord = (window as PluginApiRegistryHostLike).__obsidianLib?.pluginApiRegistry?.value?.records?.[pluginId]
          ?.find((candidate) => !candidate.isRevoked);
        if (!apiRecord) {
          throw new Error(`${pluginId} has published no API`);
        }

        const api = apiRecord.api;

        /**
         * Writes settings through the plugin's own migration API and approves the dialog it raises.
         *
         * A proposal that matches what the plugin already holds resolves with no dialog at all, so the wait
         * settles on either outcome rather than insisting on a modal that may never appear.
         *
         * @param proposedSettings - The settings to write.
         */
        async function applySettings(proposedSettings: MigratableSettingsLike): Promise<void> {
          const migrationPromise = api.migrateSettings({
            proposedSettings,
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
            timeoutInMilliseconds: WAIT_TIMEOUT_IN_MILLISECONDS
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
        }

        const promptTexts: string[] = [];
        const dismissedModalEls = new WeakSet<Element>();

        /**
         * Records and dismisses every modal on screen, so a prompt that does appear is reported by the
         * assertions rather than left holding the queue, and with it every suite after this one.
         */
        function dismissPrompts(): void {
          for (const modalEl of document.querySelectorAll('.modal-container')) {
            // A closed modal stays in the DOM while it animates out, so each one is recorded and closed once.
            if (dismissedModalEls.has(modalEl)) {
              continue;
            }

            dismissedModalEls.add(modalEl);
            promptTexts.push(modalEl.textContent);
            // The prompt's last button, *Don't update*; any other modal's close button.
            const dismissButtonEl = modalEl.querySelector<HTMLElement>(':scope .modal-button-container button:last-child')
              ?? modalEl.querySelector<HTMLElement>('.modal-close-button');
            dismissButtonEl?.click();
          }
        }

        /**
         * Resolves the moved canvas's text-node embed the way Obsidian does.
         *
         * @returns The path the embed resolves to, or `null` when the canvas, the embed or its target is missing.
         */
        async function getTextNodeTargetPath(): Promise<null | string> {
          const movedCanvas = app.vault.getFileByPath(DST_CANVAS);
          if (!movedCanvas) {
            return null;
          }

          const canvasData = JSON.parse(await app.vault.read(movedCanvas)) as CanvasDataLike;
          const textNode = canvasData.nodes.find((node) => node.type === 'text');
          const linkpath = /!\[\[(?<linkpath>[^\]|#]+)/.exec(textNode?.text ?? '')?.groups?.['linkpath'];
          return linkpath === undefined ? null : app.metadataCache.getFirstLinkpathDest(linkpath, DST_CANVAS)?.path ?? null;
        }

        const originalAttachmentFolderPath = app.vault.getConfig('attachmentFolderPath');
        const originalAlwaysUpdateLinks = app.vault.getConfig('alwaysUpdateLinks');

        // Everything that mutates shared state sits inside the `try`, so the `finally` below puts the vault back however this ends.
        try {
          app.vault.setConfig('attachmentFolderPath', './assets');
          // Obsidian's own default, which the harness overrides for every run: the case under test.
          app.vault.setConfig('alwaysUpdateLinks', false);
          /*
           * Saved now rather than on `setConfig`'s debounced schedule. Until the save lands, any write to
           * `app.json` that does not come through Obsidian's adapter makes it reload the file and take back the
           * `true` the harness wrote there, and the move then never asks whether to update anything.
           */
          await app.vault.saveConfig();

          await applySettings({
            shouldHandleRenames: true,
            shouldRenameAttachmentFolder: true
          });

          await app.vault.createFolder(`${SRC_FOLDER}/assets`);
          await app.vault.createFolder(DST_FOLDER);
          await app.vault.createBinary(SRC_ATTACHMENT, new ArrayBuffer(8));

          const canvas = await app.vault.create(
            SRC_CANVAS,
            JSON.stringify(
              {
                edges: [],
                nodes: [
                  {
                    file: SRC_ATTACHMENT,
                    height: 300,
                    id: 'node1',
                    type: 'file',
                    width: 400,
                    x: 0,
                    y: 0
                  },
                  {
                    height: 100,
                    id: 'node2',
                    text: `![[${SRC_ATTACHMENT}]]`,
                    type: 'text',
                    width: 200,
                    x: 500,
                    y: 0
                  }
                ]
              },
              null,
              2
            )
          );

          const canvasIndex = app.internalPlugins.getPluginById('canvas')?.instance.index;
          if (!canvasIndex) {
            throw new Error('the Canvas core plugin is not enabled');
          }

          /**
           * Describes the canvas index's state, for a timed-out wait on it to report.
           *
           * @param index - Obsidian's canvas index.
           * @param path - The canvas the wait expected the index to hold.
           * @returns One line per fact: the entry, the queue, the scheduled run, the vault, the disk and the metadata cache.
           */
          async function describeCanvasIndex(index: NonNullable<typeof canvasIndex>, path: string): Promise<string> {
            const entry = index.index[path];
            const queuedPaths = index.fileQueue.map((queued) => (queued as QueuedFileLike).path ?? String(queued));
            const file = app.vault.getFileByPath(path);
            const diskStat = await app.vault.adapter.stat(path);
            return [
              `canvas index: ${entry ? `holds ${path} with ${String(entry.embeds.length)} embed(s)` : `does not hold ${path}`}, ${String(Object.keys(index.index).length)} entries in all`,
              `canvas index queue: ${queuedPaths.length > 0 ? queuedPaths.join(', ') : 'empty'}`,
              `canvas index run: ${index.cancelRun ? 'scheduled' : 'none'}`,
              `vault: ${file ? `${path} indexed at ${String(file.stat.size)} bytes` : `${path} not in the vault`}`,
              `disk: ${diskStat ? `${String(diskStat.size)} bytes` : 'no file'}`,
              `metadata cache clean: ${String(app.metadataCache.isCacheClean())}`
            ].join('\n');
          }
          try {
            await waitUntil({
              message: 'Obsidian\'s canvas index holds the canvas and its file node',
              predicate: () => (canvasIndex.index[SRC_CANVAS]?.embeds.length ?? 0) > 0,
              timeoutInMilliseconds: INDEX_TIMEOUT_IN_MILLISECONDS
            });
          } catch (error) {
            throw new Error(`${error instanceof Error ? error.message : String(error)}\n${await describeCanvasIndex(canvasIndex, SRC_CANVAS)}`, { cause: error });
          }

          /*
           * Started, not awaited, and every wait below dismisses any modal it sees. A prompt holds the
           * `renameFile` that raised it until somebody answers, so awaiting the rename, or the attachment move
           * that follows it, would hang on the very defect this suite exists to report. Measured without the
           * fix: the canvas's own rename prompts, so a plain `await` never returns.
           */
          let isRenamed = false;
          const renamePromise = app.fileManager.renameFile(canvas, DST_CANVAS).then(() => {
            isRenamed = true;
          });

          // Swallowed: an attachment that never moves is reported by the path assertions, which name where it is.
          try {
            await waitUntil({
              message: 'the canvas rename returns and the embedded attachment has moved with it',
              predicate: () => {
                dismissPrompts();
                return isRenamed && app.vault.getAbstractFileByPath(DST_ATTACHMENT) !== null;
              },
              timeoutInMilliseconds: EFFECT_TIMEOUT_IN_MILLISECONDS
            });
          } catch {
            // Reported by the path assertions instead.
          }

          await renamePromise;

          /*
           * The attachment lands BEFORE its own prompt would open: Obsidian renames the file and only then
           * runs `updateAllLinks`, which is where the prompt comes from. So the drain dismisses modals too.
           * Drained after the move, not before it, for the reason `canvas-partial-write-guard` gives.
           */
          let isQueueDrained = false;
          const drainPromise = flushQueue().then(() => {
            isQueueDrained = true;
          });

          await waitUntil({
            message: 'the handler\'s queue drains',
            predicate: () => {
              dismissPrompts();
              return isQueueDrained;
            },
            timeoutInMilliseconds: EFFECT_TIMEOUT_IN_MILLISECONDS
          });
          await drainPromise;

          return {
            hasAttachmentAtNewPath: app.vault.getAbstractFileByPath(DST_ATTACHMENT) !== null,
            hasAttachmentAtOldPath: app.vault.getAbstractFileByPath(SRC_ATTACHMENT) !== null,
            isAlwaysUpdateLinksOn: app.vault.getConfig('alwaysUpdateLinks') === true,
            promptTexts,
            textNodeTargetPath: await getTextNodeTargetPath()
          };
        } finally {
          /*
           * The settings dialog `applySettings` looks for must not be mistaken for a prompt still animating out,
           * or for the next prompt, which dismissing the one before it lets the held move reach.
           */
          await waitUntil({
            message: 'every prompt is dismissed and has left the screen',
            predicate: () => {
              dismissPrompts();
              return document.querySelector('.modal-container') === null;
            },
            timeoutInMilliseconds: CLOSE_TIMEOUT_IN_MILLISECONDS
          });
          app.vault.setConfig('attachmentFolderPath', originalAttachmentFolderPath);
          app.vault.setConfig('alwaysUpdateLinks', originalAlwaysUpdateLinks);
          /*
           * Saved at once, for the reason the start of the `try` saves: `app.json` holds this case's `false`, and a
           * reload before the debounced save would hand it to the next suite, whose rename then waits on the
           * Update links prompt.
           */
          await app.vault.saveConfig();
          await applySettings({
            shouldHandleRenames: true,
            shouldRenameAttachmentFolder: true
          });
          /*
           * Through the adapter: a fixture teardown must not travel back through the very delete path this
           * plugin patches, which would make the cleanup part of what is under test.
           */
          for (const folderPath of [SRC_FOLDER, DST_FOLDER]) {
            if (await app.vault.adapter.exists(folderPath)) {
              await app.vault.adapter.rmdir(folderPath, true);
            }
          }
        }
      },
      input: {
        pluginId: PLUGIN_ID,
        sourcePluginId: SOURCE_PLUGIN_ID
      }
    });

    // With the setting back on, no prompt below would prove anything: the case under test never ran.
    expect(result.isAlwaysUpdateLinksOn, 'alwaysUpdateLinks was on again after the move').toBe(false);
    expect(result.hasAttachmentAtNewPath).toBe(true);
    expect(result.hasAttachmentAtOldPath).toBe(false);

    // No prompt, about the canvas the user moved or the attachment the handler moved with it.
    expect(result.promptTexts).toEqual([]);

    // And the canvas's text-node embed was still updated: no prompt, and no update declined either.
    expect(result.textNodeTargetPath).toBe('rdh-canvas-prompt-dst/assets/img.png');
  });
});
