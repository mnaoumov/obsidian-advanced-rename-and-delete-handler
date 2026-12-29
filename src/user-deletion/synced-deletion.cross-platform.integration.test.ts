import { evalInObsidian } from 'obsidian-integration-testing';
import {
  describe,
  expect,
  it
} from 'vitest';

/*
 * A note moved on another device arrives here as two unrelated changes: a new note, and the old one deleted. The
 * plugin took that deletion for the user's and deleted the note's attachments, which the sync then deleted on every
 * device (issue #20).
 *
 * A sync client does not say that a deletion is its own, and it uses the same calls as anybody else. Read in their
 * sources on 2026-12-29: `Obsidian Sync` calls `vault.delete(file)`, `Self-hosted LiveSync` calls
 * `fileManager.trashFile(file)`, and `Remotely Save` goes to the adapter. A client outside Obsidian removes the file
 * from the disk. So only `promptForDeletion`, which every delete in Obsidian's own interface goes through, counts as
 * the user's.
 *
 * The first suite deletes a note by each of those routes. The user's own route is the control: it deletes the image,
 * which proves that the staging would have caught a deletion. The second suite delivers a move, a note and its image,
 * in every order the four changes can arrive in.
 *
 * The settings are not all in the published API, so they go in through `configureCommunityPlugin`, and the closure
 * puts back what `data.json` held.
 *
 * Cross-platform: the report is about a phone.
 */

const PLUGIN_ID = 'advanced-rename-and-delete-handler';

const MOVE_CHANGES = ['createImage', 'createNote', 'deleteImage', 'deleteNote'] as const;
const MOVE_ORDERS = permute(MOVE_CHANGES);
const MOVE_ORDERS_TIMEOUT_IN_MILLISECONDS = 300_000;

interface DeleteNoteResult {
  readonly doesEmptyFolderExist: boolean;
  readonly doesImageExist: boolean;
}

type DeletionRoute = 'adapterRemove' | 'trashFile' | 'user' | 'vaultDelete';

type MoveChange = typeof MOVE_CHANGES[number];

async function deleteNote(route: DeletionRoute): Promise<DeleteNoteResult> {
  return await evalInObsidian({
    async callback({
      app,
      lib: {
        configureCommunityPlugin,
        flushQueue,
        useVaultConfig,
        waitUntil
      },
      pluginId,
      root,
      route: deletionRoute
    }): Promise<DeleteNoteResult> {
      const IMAGE = `${root}/Attachments/Image.png`;
      const NOTE_FOLDER = `${root}/Notes`;
      // Under the transport's ~30s per-closure cap, not at it.
      const WAIT_TIMEOUT_IN_MILLISECONDS = 10_000;
      const SETTING_DEFAULTS: Record<string, unknown> = {
        emptyFolderBehavior: 'Keep',
        shouldDeleteEmptyNoteFolders: false,
        shouldHandleDeletions: false
      };

      const dataPath = `${app.vault.configDir}/plugins/${pluginId}/data.json`;
      const originalData = await app.vault.adapter.exists(dataPath)
        ? JSON.parse(await app.vault.adapter.read(dataPath)) as Record<string, unknown>
        : {};
      const originalSettings = Object.fromEntries(Object.entries(SETTING_DEFAULTS).map(([key, value]) => [key, originalData[key] ?? value]));

      const vaultConfigOverride = await useVaultConfig({
        values: {
          attachmentFolderPath: `${root}/Attachments`,
          // Obsidian's own clean-up would delete the image in the control case, and its dialogs would wait for an answer.
          deleteUnlinkedAttachments: 'never',
          promptDelete: false,
          trashOption: 'local'
        }
      });

      try {
        await configureCommunityPlugin({
          app,
          pluginId,
          settings: {
            emptyFolderBehavior: 'Delete',
            shouldDeleteEmptyNoteFolders: true,
            shouldHandleDeletions: true
          }
        });

        await app.vault.createFolder(`${root}/Attachments`);
        await app.vault.createFolder(NOTE_FOLDER);
        const image = await app.vault.createBinary(IMAGE, new ArrayBuffer(8));
        const note = await app.vault.create(`${NOTE_FOLDER}/Note.md`, `![[${IMAGE}]]\n`);
        await waitUntil({
          message: 'the note\'s embed of the image is indexed',
          predicate: () => app.metadataCache.getBacklinksForFile(image).keys().length === 1,
          timeoutInMilliseconds: WAIT_TIMEOUT_IN_MILLISECONDS
        });

        switch (deletionRoute) {
          case 'adapterRemove': {
            await app.vault.adapter.remove(note.path);
            break;
          }
          case 'trashFile': {
            await app.fileManager.trashFile(note);
            break;
          }
          case 'user': {
            await app.fileManager.promptForDeletion(note);
            break;
          }
          case 'vaultDelete': {
            await app.vault.delete(note);
            break;
          }
          default: {
            throw new Error(`Unknown route: ${String(deletionRoute)}`);
          }
        }

        // Every route awaits the vault's `delete` event, so the handler, if any, is queued by now.
        await waitUntil({
          message: 'the note is gone from the index',
          predicate: () => app.vault.getFileByPath(note.path) === null,
          timeoutInMilliseconds: WAIT_TIMEOUT_IN_MILLISECONDS
        });
        await flushQueue();

        return {
          doesEmptyFolderExist: await app.vault.adapter.exists(NOTE_FOLDER),
          doesImageExist: await app.vault.adapter.exists(IMAGE)
        };
      } finally {
        await configureCommunityPlugin({ app, pluginId, settings: originalSettings });
        await vaultConfigOverride.restore();
        // Through the adapter, so the teardown does not travel back through the delete path this plugin patches.
        if (await app.vault.adapter.exists(root)) {
          await app.vault.adapter.rmdir(root, true);
        }
      }
    },
    input: { pluginId: PLUGIN_ID, root: `rdh-synced-deletion-${route}`, route }
  });
}

/**
 * Delivers a move of a note and its image the way `Obsidian Sync` does, one change at a time.
 *
 * @param order - The order the changes arrive in.
 * @returns Whether the moved image exists once every change arrived.
 */
async function doesMovedImageSurvive(order: readonly MoveChange[]): Promise<boolean> {
  return await evalInObsidian({
    async callback({
      app,
      changes,
      lib: {
        configureCommunityPlugin,
        flushQueue,
        useVaultConfig,
        waitUntil
      },
      pluginId,
      root
    }): Promise<boolean> {
      const NEW_IMAGE = `${root}/New/assets/Moved image.png`;
      const OLD_IMAGE = `${root}/Old/assets/Moved image.png`;
      // Found by name, so the old note's link resolves to whichever copy of the image is there.
      const CONTENT = '![[Moved image.png]]\n';
      // Under the transport's ~30s per-closure cap, not at it.
      const WAIT_TIMEOUT_IN_MILLISECONDS = 10_000;

      const dataPath = `${app.vault.configDir}/plugins/${pluginId}/data.json`;
      const originalData = await app.vault.adapter.exists(dataPath)
        ? JSON.parse(await app.vault.adapter.read(dataPath)) as Record<string, unknown>
        : {};

      const vaultConfigOverride = await useVaultConfig({ values: { attachmentFolderPath: './assets', trashOption: 'local' } });

      try {
        await configureCommunityPlugin({ app, pluginId, settings: { shouldHandleDeletions: true } });

        await app.vault.createFolder(`${root}/Old/assets`);
        await app.vault.createFolder(`${root}/New/assets`);
        const oldImage = await app.vault.createBinary(OLD_IMAGE, new ArrayBuffer(8));
        const oldNote = await app.vault.create(`${root}/Old/Note.md`, CONTENT);
        await waitUntil({
          message: 'the old note\'s embed of the image is indexed',
          predicate: () => app.metadataCache.getBacklinksForFile(oldImage).keys().length === 1,
          timeoutInMilliseconds: WAIT_TIMEOUT_IN_MILLISECONDS
        });

        for (const change of changes) {
          switch (change) {
            case 'createImage': {
              await app.vault.createBinary(NEW_IMAGE, new ArrayBuffer(8));
              break;
            }
            case 'createNote': {
              await app.vault.create(`${root}/New/Note.md`, CONTENT);
              break;
            }
            case 'deleteImage': {
              // A handler that took the note's deletion for the user's has deleted it already.
              if (app.vault.getFileByPath(OLD_IMAGE)) {
                await app.vault.delete(oldImage);
              }
              break;
            }
            case 'deleteNote': {
              await app.vault.delete(oldNote);
              break;
            }
            default: {
              throw new Error(`Unknown change: ${String(change)}`);
            }
          }
          // The next change arrives only after the handler has seen this one, which is when it used to delete.
          await flushQueue();
        }

        return await app.vault.adapter.exists(NEW_IMAGE);
      } finally {
        await configureCommunityPlugin({
          app,
          pluginId,
          settings: { shouldHandleDeletions: originalData['shouldHandleDeletions'] ?? false }
        });
        await vaultConfigOverride.restore();
        if (await app.vault.adapter.exists(root)) {
          await app.vault.adapter.rmdir(root, true);
        }
      }
    },
    input: { changes: [...order], pluginId: PLUGIN_ID, root: `rdh-synced-move-${order.join('-')}` }
  });
}

function permute<T>(items: readonly T[]): T[][] {
  return items.length === 0 ? [[]] : items.flatMap((item, index) => permute(items.filter((_, otherIndex) => otherIndex !== index)).map((rest) => [item, ...rest]));
}

describe('Deleting a note', () => {
  it('deletes its attachment and its emptied folder when the user deletes the note', async () => {
    expect(await deleteNote('user')).toEqual({ doesEmptyFolderExist: false, doesImageExist: false });
  });

  it.each<DeletionRoute>(['vaultDelete', 'trashFile', 'adapterRemove'])('keeps both when a sync deletes the note through %s', async (route) => {
    expect(await deleteNote(route)).toEqual({ doesEmptyFolderExist: true, doesImageExist: true });
  });
});

describe('A note and its attachment moved on another device', () => {
  it('keeps the attachment whatever order the changes arrive in', async () => {
    const lostOrders: string[] = [];
    for (const order of MOVE_ORDERS) {
      if (!await doesMovedImageSurvive(order)) {
        lostOrders.push(order.join(', '));
      }
    }
    expect(lostOrders).toEqual([]);
  }, MOVE_ORDERS_TIMEOUT_IN_MILLISECONDS);
});
