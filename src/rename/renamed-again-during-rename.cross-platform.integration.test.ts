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
 * Issue #15: a plugin that renames a note while the user types (`First Line is Title`) renames it again a few
 * milliseconds after its previous rename. The first rename's job then read the note at its intermediate name, which
 * was already gone from disk, and logged an unhandled ENOENT, and a note linking the renamed one was left naming the
 * intermediate name. The reporter's window was 2 to 8 ms, wider in a larger vault, so each case runs over a spread of
 * gaps rather than one.
 */

interface RenameAgainResult {
  readonly errors: string[];
  readonly finalPaths: string[];
  readonly otherContents: string[];
}

let originalSettings: PluginSettingsSnapshot;
beforeAll(async () => {
  originalSettings = await readPluginSettings();
  await writePluginSettings({ ...originalSettings, shouldHandleRenames: true });
});
afterAll(async () => {
  await writePluginSettings(originalSettings);
});

describe('a note renamed again during its previous rename', () => {
  it('logs no error and leaves the backlink naming the final name', async () => {
    const result = await evalInObsidian({
      async callback({ app, lib: { flushQueue, waitUntil } }): Promise<RenameAgainResult> {
        // Under the transport's ~30s per-closure cap, not at it.
        const WAIT_TIMEOUT_IN_MILLISECONDS = 2000;
        const GAPS_IN_MILLISECONDS = [2, 5, 8, 20];
        const root = `renamed-again-${Date.now().toString()}`;
        const errors: string[] = [];
        const originalConsoleError = console.error;
        // Synchronous, so the restore cannot interleave with an await the way an assignment in the `finally` could.
        function restoreConsoleError(): void {
          console.error = originalConsoleError;
        }

        try {
          console.error = (...consoleArguments: unknown[]): void => {
            errors.push(consoleArguments.map((argument) => argument instanceof Error ? `${argument.name}: ${argument.message}` : String(argument)).join(' '));
            originalConsoleError.apply(console, consoleArguments);
          };
          await app.vault.createFolder(root);
          await app.vault.create(`${root}/Start here.md`, '# Start\n');
          const finalPaths: string[] = [];
          const otherContents: string[] = [];
          for (const gap of GAPS_IN_MILLISECONDS) {
            const file = await app.vault.create(`${root}/Note ${gap.toString()} A.md`, 'See [[Start here]].\n');
            const other = await app.vault.create(`${root}/Other ${gap.toString()}.md`, `[[Note ${gap.toString()} A]]\n`);
            await waitUntil({
              message: `the note ${gap.toString()} A has a backlink`,
              predicate: () => app.metadataCache.getBacklinksForFile(file).keys().length === 1,
              timeoutInMilliseconds: WAIT_TIMEOUT_IN_MILLISECONDS
            });

            const firstRename = app.fileManager.renameFile(file, `${root}/Note ${gap.toString()} B.md`);
            await new Promise<void>((resolve) => {
              window.setTimeout(resolve, gap);
            });
            const secondRename = app.fileManager.renameFile(file, `${root}/Note ${gap.toString()} C.md`);
            await Promise.allSettled([firstRename, secondRename]);

            await waitUntil({
              message: `the note ${gap.toString()} reaches C`,
              predicate: () => file.path === `${root}/Note ${gap.toString()} C.md`,
              timeoutInMilliseconds: WAIT_TIMEOUT_IN_MILLISECONDS
            });
            await waitUntil({
              message: `Other ${gap.toString()} names the final name`,
              predicate: async () => {
                const content = await app.vault.adapter.read(other.path);
                return content.includes(`Note ${gap.toString()} C`);
              },
              timeoutInMilliseconds: WAIT_TIMEOUT_IN_MILLISECONDS
            }).catch(() => undefined);
            await flushQueue();
            finalPaths.push(file.path.slice(root.length + 1));
            otherContents.push(await app.vault.adapter.read(other.path));
          }
          return { errors, finalPaths, otherContents };
        } finally {
          restoreConsoleError();
          await flushQueue();
          const folder = app.vault.getFolderByPath(root);
          if (folder) {
            await app.fileManager.trashFile(folder);
          }
        }
      }
    });

    expect(result).toEqual({
      errors: [],
      finalPaths: ['Note 2 C.md', 'Note 5 C.md', 'Note 8 C.md', 'Note 20 C.md'],
      otherContents: ['[[Note 2 C]]\n', '[[Note 5 C]]\n', '[[Note 8 C]]\n', '[[Note 20 C]]\n']
    });
  });
});
