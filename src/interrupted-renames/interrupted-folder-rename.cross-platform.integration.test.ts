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
 * A folder rename moves every file at once and then rewrites the links note by note. All that was left to do was kept
 * in memory, so closing Obsidian, or disabling the plugin, in the middle left the rest of the links on the old folder
 * name for good. The suite holds the write of the second note, disables the plugin there, and enables it again.
 * One file goes on to an ignored folder in between, where the plugin does not act, and the links still have to find it.
 */

interface InterruptedRenameResult {
  readonly contentsAfter: readonly string[];
  readonly contentsBefore: readonly string[];
  readonly noticeAfterFirstLoad: string;
  readonly noticeAfterSecondLoad: string;
  readonly unresolvedLinks: readonly string[];
}

interface PluginLoadedPayloadLike {
  readonly pluginId: string;
}

const PLUGIN_ID = 'advanced-rename-and-delete-handler';

let originalSettings: PluginSettingsSnapshot;
beforeAll(async () => {
  originalSettings = await readPluginSettings();
  await writePluginSettings({ ...originalSettings, excludePaths: [String.raw`/\/interrupted-ignored\//`], shouldHandleRenames: true });
});
afterAll(async () => {
  await writePluginSettings(originalSettings);
});

describe('a folder rename that the plugin is stopped in the middle of', () => {
  it('is finished when the plugin loads again, once', async () => {
    const result = await evalInObsidian({
      async callback({ app, lib: { flushQueue, useVaultConfig, waitUntil }, pluginId }): Promise<InterruptedRenameResult> {
        // Under the transport's ~30s per-closure cap, not at it.
        const INDEX_TIMEOUT_IN_MILLISECONDS = 5000;
        const HELD_WRITE_TIMEOUT_IN_MILLISECONDS = 5000;
        const LOAD_TIMEOUT_IN_MILLISECONDS = 4000;
        const FINISH_TIMEOUT_IN_MILLISECONDS = 8000;
        const QUIET_IN_MILLISECONDS = 500;
        const NOTICE_TEXT = 'Updated the remaining';
        const root = `interrupted-rename-${String(Date.now())}`;
        const oldFolder = `${root}/interrupted-old`;
        const newFolder = `${root}/interrupted-new`;
        const vaultConfig = await useVaultConfig({ values: { newLinkFormat: 'absolute', useMarkdownLinks: false } });
        const closing = new AbortController();
        try {
          await app.vault.createFolder(root);
          await app.vault.createFolder(oldFolder);
          await app.vault.create(`${oldFolder}/alpha.md`, `alpha [[${oldFolder}/bravo]] [out](../outside.md)\n`);
          await app.vault.create(`${oldFolder}/bravo.md`, `bravo [alpha](alpha.md) [full](${oldFolder}/alpha.md#Part)\n`);
          const charlie = await app.vault.create(`${oldFolder}/charlie.md`, 'charlie\n');
          await app.vault.createFolder(`${root}/interrupted-ignored`);
          await app.vault.create(`${root}/outside.md`, `---\nup: "[[${oldFolder}/alpha]]"\n---\n[[${oldFolder}/alpha|alias]] [b](interrupted-old/bravo.md)\n`);
          await app.vault.create(`${root}/other.md`, `![[${oldFolder}/alpha]] [[${oldFolder}/bravo#Part]] [[${oldFolder}/charlie]]\n`);
          await waitUntil({
            message: 'every link resolves',
            predicate: () => getUnresolvedLinks(oldFolder).length === 0,
            timeoutInMilliseconds: INDEX_TIMEOUT_IN_MILLISECONDS
          });

          const originalProcess = app.vault.process.bind(app.vault);
          const waitUntilClosed = new Promise<void>((resolve) => {
            closing.signal.addEventListener('abort', () => {
              resolve();
            });
          });
          let writeCount = 0;
          Object.assign(app.vault, { process: processFirstOnly });
          // Not awaited: its link update never ends.
          app.fileManager.renameFile(getFolder(oldFolder), newFolder).catch((error: unknown) => {
            console.warn('The interrupted rename ended.', error);
          });
          await waitUntil({
            message: 'the second write is held',
            predicate: () => writeCount > 1,
            timeoutInMilliseconds: HELD_WRITE_TIMEOUT_IN_MILLISECONDS
          });
          await app.vault.rename(charlie, `${root}/interrupted-ignored/charlie.md`);
          await app.plugins.disablePlugin(pluginId);
          closing.abort();
          await flushQueue();
          Reflect.deleteProperty(app.vault, 'process');
          const contentsBefore = await readContents();

          await enablePlugin();
          await waitUntil({
            message: 'every link resolves again',
            predicate: () => getUnresolvedLinks(newFolder).length === 0,
            timeoutInMilliseconds: FINISH_TIMEOUT_IN_MILLISECONDS
          }).catch(() => undefined);
          await flushQueue();
          const noticeAfterFirstLoad = takeNotice();
          const contentsAfter = await readContents();
          const unresolvedLinks = getUnresolvedLinks(newFolder);

          await app.plugins.disablePlugin(pluginId);
          // With a link the first rename would be to blame for, had it not been forgotten.
          await app.vault.create(`${root}/late.md`, `[[${oldFolder}/alpha]]\n`);
          await enablePlugin();
          await sleep(QUIET_IN_MILLISECONDS);
          await flushQueue();
          return { contentsAfter, contentsBefore, noticeAfterFirstLoad, noticeAfterSecondLoad: takeNotice(), unresolvedLinks };

          async function processFirstOnly(...arguments_: Parameters<typeof app.vault.process>): Promise<string> {
            writeCount++;
            if (writeCount > 1) {
              await waitUntilClosed;
              throw new Error('Obsidian was closed.');
            }
            return await originalProcess(...arguments_);
          }
        } finally {
          closing.abort();
          Reflect.deleteProperty(app.vault, 'process');
          if (!app.plugins.getPlugin(pluginId)) {
            await app.plugins.enablePlugin(pluginId);
          }
          await flushQueue();
          const folder = app.vault.getFolderByPath(root);
          if (folder) {
            await app.fileManager.trashFile(folder);
          }
          await vaultConfig.restore();
        }

        async function enablePlugin(): Promise<void> {
          let isLoaded = false;
          const eventRef = app.workspace.on('obsidian-lib:plugin-loaded', (payload: PluginLoadedPayloadLike) => {
            if (payload.pluginId === pluginId) {
              isLoaded = true;
            }
          });
          try {
            await app.plugins.enablePlugin(pluginId);
            await waitUntil({
              message: 'the plugin finishes loading',
              predicate: () => isLoaded,
              timeoutInMilliseconds: LOAD_TIMEOUT_IN_MILLISECONDS
            });
          } finally {
            app.workspace.offref(eventRef);
          }
        }

        function getFolder(path: string): NonNullable<ReturnType<typeof app.vault.getFolderByPath>> {
          const folder = app.vault.getFolderByPath(path);
          if (!folder) {
            throw new Error(`no folder ${path}`);
          }
          return folder;
        }

        function getNotePaths(folder: string): string[] {
          return [`${folder}/alpha.md`, `${folder}/bravo.md`, `${root}/outside.md`, `${root}/other.md`];
        }

        function getUnresolvedLinks(folder: string): string[] {
          return getNotePaths(folder).flatMap((path) => {
            const cache = app.metadataCache.getCache(path);
            const references = [...(cache?.links ?? []), ...(cache?.embeds ?? []), ...(cache?.frontmatterLinks ?? [])];
            // Every note here has links, so one without any is not indexed yet.
            const links = references.length === 0 ? ['(not indexed)'] : references.map(({ link }) => link.replace(/#.*$/u, ''));
            return links
              .filter((link) => !app.metadataCache.getFirstLinkpathDest(link, path))
              .map((link) => `${path} -> ${link}`);
          });
        }

        async function readContents(): Promise<string[]> {
          const contents = await Promise.all(getNotePaths(newFolder).map((path) => app.vault.adapter.read(path)));
          return contents.map((content) => content.replaceAll(`${root}/`, ''));
        }

        function takeNotice(): string {
          const noticeEl = [...activeDocument.querySelectorAll('.notice')].find((element) => element.textContent.includes(NOTICE_TEXT));
          const text = noticeEl?.textContent ?? '';
          noticeEl?.remove();
          return text;
        }
      },
      input: { pluginId: PLUGIN_ID }
    });

    // The suite proves nothing unless the rename was really cut short.
    expect(result.contentsBefore.join('')).toContain('interrupted-old');
    expect(result.unresolvedLinks).toEqual([]);
    // `outside.md` is in the vault's link format because the rename itself got to that note before it was stopped.
    expect(result.contentsAfter).toEqual([
      'alpha [[interrupted-new/bravo]] [out](outside.md)\n',
      'bravo [alpha](alpha.md) [full](interrupted-new/alpha.md#Part)\n',
      '---\nup: "[[interrupted-new/alpha]]"\n---\n[[interrupted-new/alpha|alias]] [b](interrupted-new/bravo.md)\n',
      '![[interrupted-new/alpha]] [[interrupted-new/bravo#Part]] [[interrupted-ignored/charlie]]\n'
    ]);
    expect(result.noticeAfterFirstLoad).toContain('The plugin was stopped before it updated all links to renamed files.');
    expect(result.noticeAfterSecondLoad).toBe('');
  });
});
