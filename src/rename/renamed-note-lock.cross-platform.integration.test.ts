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
 * Renaming an open note must not lock it unless the handler has something to write into it (issue #13).
 *
 * The library's `process` takes a note's lock before it reads the note, and the handler sends the renamed note
 * through it twice: as a holder of its own links in the backlink rewrite, and in the rewrite of its own references.
 * So the lock icon flashed in the tab header, and typing was refused, on every rename, even of a note with no links
 * at all. Both now check the note without the lock first, and take it only when a link changes. The first case
 * failed on the second path alone, and the second case on the first path alone.
 *
 * The lock is observed the way the reporter observed it: the `Locked by` icon in the open note's view. A
 * `MutationObserver` sees it however briefly it shows. The third case is the control: a self link that names the
 * old name must be rewritten, so it must take the lock, which proves the observer can see one.
 *
 * Cross-platform: the lock blocks typing on a phone as on a desktop, and the manifest declares
 * `isDesktopOnly: false`.
 */

const PLUGIN_ID = 'advanced-rename-and-delete-handler';
const SOURCE_PLUGIN_ID = 'obsidian-custom-attachment-location';

interface MigratableSettingsLike {
  readonly shouldHandleRenames?: boolean;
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

interface RenameLockResult {
  readonly contentAfter: string;
  readonly contentBefore: string;
  readonly locks: readonly string[];
  readonly wasLocked: boolean;
}

interface RenameLockResults {
  readonly noLinks: RenameLockResult;
  readonly resolvingLink: RenameLockResult;
  readonly staleSelfLink: RenameLockResult;
}

let originalSettings: PluginSettingsSnapshot;

beforeAll(async () => {
  originalSettings = await readPluginSettings();
});

afterAll(async () => {
  await writePluginSettings(originalSettings);
});

describe('Renaming an open note', () => {
  it('locks the note only when its own links need rewriting', async () => {
    const results = await evalInObsidian({
      async callback({
        app,
        lib: {
          flushQueue,
          useVaultConfig,
          waitUntil
        },
        pluginId,
        sourcePluginId
      }): Promise<RenameLockResults> {
        const FOLDER = 'rdh-renamed-note-lock';
        /*
         * Under the transport's ~30s per-closure cap, not at it. Charged eight times: the settings dialog, the
         * sibling's index, and both waits of the rename helper at each of its three calls. Each lands in well under a second.
         */
        const WAIT_TIMEOUT_IN_MILLISECONDS = 3000;

        const apiRecord = (window as PluginApiRegistryHostLike).__obsidianLib?.pluginApiRegistry?.value?.records?.[pluginId]
          ?.find((candidate) => !candidate.isRevoked);
        if (!apiRecord) {
          throw new Error(`${pluginId} has published no API`);
        }

        const api = apiRecord.api;

        /**
         * Writes settings through the plugin's own migration API and approves the dialog it raises.
         *
         * @param proposedSettings - The settings to write.
         */
        async function applySettings(proposedSettings: MigratableSettingsLike): Promise<void> {
          const migrationPromise = api.migrateSettings({
            proposedSettings,
            sourcePluginId
          });
          let isSettled = false;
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

        /**
         * Opens a note, renames it, and reports whether the lock icon showed in its view at any point.
         *
         * @param oldPath - The note's path before the rename.
         * @param newPath - The note's path after the rename.
         * @param content - The note's content.
         * @param isRewriteExpected - Whether the handler is expected to rewrite the note.
         * @returns What the note held and whether it was locked.
         */
        async function renameOpenNote(oldPath: string, newPath: string, content: string, isRewriteExpected: boolean): Promise<RenameLockResult> {
          const file = await app.vault.create(oldPath, content);
          const leaf = app.workspace.getLeaf(true);
          try {
            await leaf.openFile(file);
            /*
             * Every distinct lock label seen during the rename. The label names the plugin and the operation that took
             * the lock, so a failure says which one it was.
             */
            const locks = new Set<string>();
            const observer = new MutationObserver(() => {
              for (const lockEl of leaf.view.containerEl.querySelectorAll('[aria-label^="Locked by"]')) {
                locks.add(lockEl.getAttribute('aria-label') ?? '');
              }
            });
            observer.observe(leaf.view.containerEl, { attributes: true, childList: true, subtree: true });
            try {
              await app.fileManager.renameFile(file, newPath);
              if (isRewriteExpected) {
                await waitUntil({
                  message: `the handler rewrites ${newPath}`,
                  predicate: async () => (await app.vault.read(file)) !== content,
                  timeoutInMilliseconds: WAIT_TIMEOUT_IN_MILLISECONDS
                });
              } else {
                await waitUntil({
                  message: `${newPath} is indexed`,
                  predicate: () => app.vault.getAbstractFileByPath(newPath) !== null,
                  timeoutInMilliseconds: WAIT_TIMEOUT_IN_MILLISECONDS
                });
              }
              // After the effect, so the rename's queued job is enqueued and drained (see docs/agents/integration-tests.md).
              await flushQueue();
            } finally {
              observer.disconnect();
            }

            return {
              contentAfter: await app.vault.read(file),
              contentBefore: content,
              locks: [...locks],
              wasLocked: locks.size > 0
            };
          } finally {
            leaf.detach();
          }
        }

        // Obsidian otherwise asks for confirmation through a modal, which would stall a headless run.
        const vaultConfigOverride = await useVaultConfig({ values: { alwaysUpdateLinks: true, newLinkFormat: 'shortest' } });

        try {
          await applySettings({ shouldHandleRenames: true });
          await app.vault.createFolder(FOLDER);

          const noLinks = await renameOpenNote(`${FOLDER}/Lock test.md`, `${FOLDER}/Lock test renamed.md`, 'Plain text, no links.\n', false);

          const sibling = await app.vault.create(`${FOLDER}/Sibling.md`, 'Sibling\n');
          await waitUntil({
            message: 'the sibling is indexed by the metadata cache',
            predicate: () => app.metadataCache.getFileCache(sibling) !== null,
            timeoutInMilliseconds: WAIT_TIMEOUT_IN_MILLISECONDS
          });
          const resolvingLink = await renameOpenNote(`${FOLDER}/Linker.md`, `${FOLDER}/Linker renamed.md`, 'See [[Sibling]].\n', false);

          const staleSelfLink = await renameOpenNote(`${FOLDER}/Self.md`, `${FOLDER}/Self renamed.md`, 'See [[Self]].\n', true);

          return {
            noLinks,
            resolvingLink,
            staleSelfLink
          };
        } finally {
          await vaultConfigOverride.restore();
          // Through the adapter, so the teardown does not travel back through the delete path this plugin patches.
          if (await app.vault.adapter.exists(FOLDER)) {
            await app.vault.adapter.rmdir(FOLDER, true);
          }
        }
      },
      input: {
        pluginId: PLUGIN_ID,
        sourcePluginId: SOURCE_PLUGIN_ID
      }
    });

    expect(results.noLinks.wasLocked, `a note with no links was locked: ${results.noLinks.locks.join('; ')}`).toBe(false);
    expect(results.noLinks.contentAfter).toBe(results.noLinks.contentBefore);

    expect(results.resolvingLink.wasLocked, `a note whose link still resolves was locked: ${results.resolvingLink.locks.join('; ')}`).toBe(false);
    expect(results.resolvingLink.contentAfter).toBe(results.resolvingLink.contentBefore);

    expect(results.staleSelfLink.contentAfter).toContain('Self renamed');
    expect(results.staleSelfLink.wasLocked, 'the rewritten note was never seen locked, so the observer proves nothing').toBe(true);
  });
});
