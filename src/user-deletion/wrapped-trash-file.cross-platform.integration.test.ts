import { evalInObsidian } from 'obsidian-integration-testing';
import {
  describe,
  expect,
  it
} from 'vitest';

/*
 * Another plugin may wrap `trashFile` by assigning to `app.fileManager`, as `Consistent Attachments and Links` 7.x
 * does. That own member hides the prototype, where this plugin used to patch the method whatever was there. When the
 * other plugin loaded first, the user's own deletion then went past `UserDeletionTracker`, and the attachments of the
 * deleted note stayed (measured 2026-12-29 beside its 7.5.1). See `src/rename-delete-handler/patch-target.ts`.
 *
 * The wrapper is staged by hand rather than by installing that plugin, so the suite needs no download.
 *
 * Cross-platform: both plugins run on a phone.
 */

type LoadOrder = 'otherPluginFirst' | 'thisPluginFirst';

const PLUGIN_ID = 'advanced-rename-and-delete-handler';

interface WrappedTrashFileResult {
  readonly doesImageExist: boolean;
  readonly wrapperCallCount: number;
}

async function deleteNoteBesideWrapper(loadOrder: LoadOrder): Promise<WrappedTrashFileResult> {
  return await evalInObsidian({
    async callback({
      app,
      isWrappedFirst,
      lib: {
        configureCommunityPlugin,
        flushQueue,
        useVaultConfig,
        waitUntil
      },
      pluginId,
      root
    }): Promise<WrappedTrashFileResult> {
      const IMAGE = `${root}/Attachments/Image.png`;
      /*
       * Under the transport's ~30s per-closure cap, not at it. Two charges: the index wait and the wait for the
       * deleted note.
       */
      const WAIT_TIMEOUT_IN_MILLISECONDS = 10_000;

      const fileManager = app.fileManager;
      let wrapperCallCount = 0;

      function wrapTrashFile(): void {
        const didOriginalTrashFile = fileManager.trashFile.bind(fileManager);
        fileManager.trashFile = async (file): Promise<boolean> => {
          wrapperCallCount++;
          // Handed back, because Obsidian's delete flow stops on any answer but `true`.
          return await didOriginalTrashFile(file);
        };
      }

      const dataPath = `${app.vault.configDir}/plugins/${pluginId}/data.json`;
      const originalData = await app.vault.adapter.exists(dataPath)
        ? JSON.parse(await app.vault.adapter.read(dataPath)) as Record<string, unknown>
        : {};

      const vaultConfigOverride = await useVaultConfig({
        values: {
          attachmentFolderPath: `${root}/Attachments`,
          deleteUnlinkedAttachments: 'never',
          promptDelete: false,
          trashOption: 'local'
        }
      });

      try {
        await configureCommunityPlugin({ app, pluginId, settings: { shouldHandleDeletions: true } });

        await app.plugins.disablePlugin(pluginId);
        if (isWrappedFirst) {
          wrapTrashFile();
        }
        await app.plugins.enablePlugin(pluginId);
        if (!isWrappedFirst) {
          wrapTrashFile();
        }

        await app.vault.createFolder(`${root}/Attachments`);
        const image = await app.vault.createBinary(IMAGE, new ArrayBuffer(8));
        const note = await app.vault.create(`${root}/Note.md`, `![[${IMAGE}]]\n`);
        await waitUntil({
          message: 'the note\'s embed of the image is indexed',
          predicate: () => app.metadataCache.getBacklinksForFile(image).keys().length === 1,
          timeoutInMilliseconds: WAIT_TIMEOUT_IN_MILLISECONDS
        });

        await app.fileManager.promptForDeletion(note);

        // Obsidian awaits the vault's `delete` event, so the handler is queued by now.
        await waitUntil({
          message: 'the note is gone from the index',
          predicate: () => app.vault.getFileByPath(note.path) === null,
          timeoutInMilliseconds: WAIT_TIMEOUT_IN_MILLISECONDS
        });
        await flushQueue();

        return {
          doesImageExist: await app.vault.adapter.exists(IMAGE),
          wrapperCallCount
        };
      } finally {
        await app.plugins.disablePlugin(pluginId);
        // Removed rather than assigned back: an own member would hide the prototype from every suite after this one.
        Reflect.deleteProperty(fileManager, 'trashFile');
        await app.plugins.enablePlugin(pluginId);
        await configureCommunityPlugin({
          app,
          pluginId,
          settings: { shouldHandleDeletions: originalData['shouldHandleDeletions'] ?? false }
        });
        await vaultConfigOverride.restore();
        // Through the adapter, so the teardown does not travel back through the delete path this plugin patches.
        if (await app.vault.adapter.exists(root)) {
          await app.vault.adapter.rmdir(root, true);
        }
      }
    },
    input: {
      isWrappedFirst: loadOrder === 'otherPluginFirst',
      pluginId: PLUGIN_ID,
      root: `rdh-wrapped-trash-file-${loadOrder}`
    }
  });
}

describe('Deleting a note beside a plugin that wraps trashFile on the file manager itself', () => {
  it.each<LoadOrder>(['thisPluginFirst', 'otherPluginFirst'])('deletes its attachment when the load order is %s', async (loadOrder) => {
    const result = await deleteNoteBesideWrapper(loadOrder);

    expect(result.doesImageExist).toBe(false);
    // The other plugin still sees the deletion of the note, whichever of the two is outermost.
    expect(result.wrapperCallCount).toBeGreaterThan(0);
  });
});
