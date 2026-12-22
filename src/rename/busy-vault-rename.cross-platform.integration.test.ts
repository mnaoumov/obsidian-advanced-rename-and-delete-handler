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
 * Obsidian gives up on a file operation after a while with "File system operation timed out.". One linking note that
 * could not be written ended the whole rename: the notes after it kept their old links too, and nothing ever came back
 * to any of them. The suite makes `vault.process` fail that way for one note, long enough for every retry to run out,
 * and then lets it through and presses the notice's button instead of waiting out the delay.
 */

interface BacklinksResult {
  readonly busyContentAfter: string;
  readonly busyContentBefore: string;
  readonly notice: string;
  readonly otherContentBefore: string;
}

interface OwnLinksResult {
  readonly contentAfter: string;
  readonly contentBefore: string;
  readonly isResolvedAfter: boolean;
}

let originalSettings: PluginSettingsSnapshot;
beforeAll(async () => {
  originalSettings = await readPluginSettings();
  await writePluginSettings({ ...originalSettings, shouldHandleRenames: true });
});
afterAll(async () => {
  await writePluginSettings(originalSettings);
});

describe('a rename in a vault too busy to write some note', () => {
  it('updates the other notes, names the one left behind, and updates it later where it is by then', async () => {
    const result = await evalInObsidian({
      async callback({ app, lib: { flushQueue, waitUntil } }): Promise<BacklinksResult> {
        const RESOLVE_TIMEOUT_IN_MILLISECONDS = 5000;
        const NOTICE_TIMEOUT_IN_MILLISECONDS = 12_000;
        const UPDATE_TIMEOUT_IN_MILLISECONDS = 8000;
        const root = `busy-vault-backlinks-${String(Date.now())}`;
        const originalProcess = app.vault.process.bind(app.vault);
        try {
          await app.vault.createFolder(root);
          const target = await app.vault.create(`${root}/old-busy-target.md`, 'target\n');
          const busy = await app.vault.create(`${root}/a-busy-holder.md`, '[[old-busy-target]]\n');
          const other = await app.vault.create(`${root}/b-other-holder.md`, '[[old-busy-target]]\n');
          await waitUntil({
            message: 'both links resolve',
            predicate: () => [busy, other].every((file) => app.metadataCache.resolvedLinks[file.path]?.[target.path] === 1),
            timeoutInMilliseconds: RESOLVE_TIMEOUT_IN_MILLISECONDS
          });

          Object.assign(app.vault, { process: processUnlessBusy });
          await app.fileManager.renameFile(target, `${root}/new-busy-target.md`);
          await waitUntil({
            message: 'the notice offers the next try',
            predicate: () => findButton() !== null,
            timeoutInMilliseconds: NOTICE_TIMEOUT_IN_MILLISECONDS
          });
          const button = findButton();
          const notice = button?.closest('.notice')?.textContent ?? '';
          const busyContentBefore = await app.vault.adapter.read(busy.path);
          const otherContentBefore = await app.vault.adapter.read(other.path);

          Reflect.deleteProperty(app.vault, 'process');
          await app.fileManager.renameFile(busy, `${root}/a-busy-holder-renamed.md`);
          await flushQueue();
          button?.click();
          await waitUntil({
            message: 'the note left behind is updated',
            predicate: async () => {
              const content = await app.vault.adapter.read(busy.path);
              return content.includes('new-busy-target');
            },
            timeoutInMilliseconds: UPDATE_TIMEOUT_IN_MILLISECONDS
          }).catch(() => undefined);
          return { busyContentAfter: await app.vault.adapter.read(busy.path), busyContentBefore, notice, otherContentBefore };
        } finally {
          Reflect.deleteProperty(app.vault, 'process');
          await flushQueue();
          const folder = app.vault.getFolderByPath(root);
          if (folder) {
            await app.fileManager.trashFile(folder);
          }
        }

        function findButton(): HTMLButtonElement | null {
          return [...activeDocument.querySelectorAll<HTMLButtonElement>(':scope .notice button')].find((element) => element.textContent === 'Try now') ?? null;
        }

        async function processUnlessBusy(...[file, ...arguments_]: Parameters<typeof app.vault.process>): Promise<string> {
          if (file.name === 'a-busy-holder.md') {
            throw new Error('File system operation timed out.');
          }
          return await originalProcess(file, ...arguments_);
        }
      }
    });
    expect(result.busyContentBefore).toBe('[[old-busy-target]]\n');
    expect(result.otherContentBefore).toBe('[[new-busy-target]]\n');
    expect(result.notice).toContain('a-busy-holder.md');
    expect(result.notice).not.toContain('b-other-holder.md');
    expect(result.busyContentAfter).toBe('[[new-busy-target]]\n');
  });

  it('updates the moved note\'s own relative link later', async () => {
    const result = await evalInObsidian({
      async callback({ app, lib: { flushQueue, waitUntil } }): Promise<OwnLinksResult> {
        const RESOLVE_TIMEOUT_IN_MILLISECONDS = 3000;
        const NOTICE_TIMEOUT_IN_MILLISECONDS = 17_000;
        const UPDATE_TIMEOUT_IN_MILLISECONDS = 4000;
        const root = `busy-vault-own-links-${String(Date.now())}`;
        const originalProcess = app.vault.process.bind(app.vault);
        try {
          await app.vault.createFolder(root);
          await app.vault.createFolder(`${root}/deeper`);
          const target = await app.vault.create(`${root}/busy-sibling.md`, 'target\n');
          const note = await app.vault.create(`${root}/busy-mover.md`, '[sibling](./busy-sibling.md)\n');
          await waitUntil({
            message: 'the link resolves',
            predicate: () => app.metadataCache.resolvedLinks[note.path]?.[target.path] === 1,
            timeoutInMilliseconds: RESOLVE_TIMEOUT_IN_MILLISECONDS
          });

          Object.assign(app.vault, { process: processUnlessBusy });
          await app.fileManager.renameFile(note, `${root}/deeper/busy-mover.md`);
          await waitUntil({
            message: 'the notice offers the next try',
            predicate: () => findButton() !== null,
            timeoutInMilliseconds: NOTICE_TIMEOUT_IN_MILLISECONDS
          });
          const contentBefore = await app.vault.adapter.read(note.path);

          Reflect.deleteProperty(app.vault, 'process');
          await flushQueue();
          findButton()?.click();
          await waitUntil({
            message: 'the own link is updated',
            predicate: async () => await app.vault.adapter.read(note.path) !== contentBefore,
            timeoutInMilliseconds: UPDATE_TIMEOUT_IN_MILLISECONDS
          }).catch(() => undefined);
          await flushQueue();
          // Which form the link takes follows the vault's link format setting, so the test asks only where it leads.
          await waitUntil({
            message: 'the updated link resolves',
            predicate: () => app.metadataCache.resolvedLinks[note.path]?.[target.path] === 1,
            timeoutInMilliseconds: UPDATE_TIMEOUT_IN_MILLISECONDS
          }).catch(() => undefined);
          return {
            contentAfter: await app.vault.adapter.read(note.path),
            contentBefore,
            isResolvedAfter: app.metadataCache.resolvedLinks[note.path]?.[target.path] === 1
          };
        } finally {
          Reflect.deleteProperty(app.vault, 'process');
          await flushQueue();
          const folder = app.vault.getFolderByPath(root);
          if (folder) {
            await app.fileManager.trashFile(folder);
          }
        }

        function findButton(): HTMLButtonElement | null {
          return [...activeDocument.querySelectorAll<HTMLButtonElement>(':scope .notice button')].find((element) => element.textContent === 'Try now') ?? null;
        }

        async function processUnlessBusy(...[file, ...arguments_]: Parameters<typeof app.vault.process>): Promise<string> {
          if (file.name === 'busy-mover.md') {
            throw new Error('File system operation timed out.');
          }
          return await originalProcess(file, ...arguments_);
        }
      }
    });
    expect(result.contentBefore).toBe('[sibling](./busy-sibling.md)\n');
    expect(result.contentAfter).not.toBe(result.contentBefore);
    expect(result.isResolvedAfter).toBe(true);
  });
});
