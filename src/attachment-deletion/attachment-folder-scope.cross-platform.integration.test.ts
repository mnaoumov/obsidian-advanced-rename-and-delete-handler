import { evalInObsidian } from 'obsidian-integration-testing';
import {
  describe,
  expect,
  it
} from 'vitest';

/*
 * Deleting a note deleted every file only it linked to, wherever that file lived (issue #16): the reporter deleted an
 * old orphan-files report and lost 76 scripts, icons, fonts and libraries with it. With
 * `shouldDeleteOnlyAttachmentsInAttachmentFolder` on, a linked file outside the deleted note's attachment folder
 * stays.
 *
 * Each case stages a note that embeds an image in the attachment folder and links an icon in a system folder, and
 * nothing else links either. The image goes either way, which proves the deletion was handled; the icon goes only
 * with the guard off. The icon is an `.svg`, an extension Obsidian indexes without the "Detect all file
 * extensions" option, which the reporter's `.js` and `.ttf` files need.
 *
 * The settings are not all in the published API, so they go in through `configureCommunityPlugin`, and the closure
 * puts back what `data.json` held.
 *
 * Cross-platform: a note is deleted on a phone as well.
 */

const PLUGIN_ID = 'advanced-rename-and-delete-handler';

interface DeleteReportInput {
  readonly pluginId: string;
  readonly root: string;
  readonly shouldDeleteOnlyAttachmentsInAttachmentFolder: boolean;
}

interface DeleteReportResult {
  readonly doesIconExist: boolean;
  readonly doesImageExist: boolean;
}

async function deleteReport(input: DeleteReportInput): Promise<DeleteReportResult> {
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
      shouldDeleteOnlyAttachmentsInAttachmentFolder
    }): Promise<DeleteReportResult> {
      const ATTACHMENT_FOLDER = `${root}/Attachments`;
      const IMAGE = `${ATTACHMENT_FOLDER}/Image.png`;
      const ICON = `${root}/System/Icons/Icon.svg`;
      /*
       * Under the transport's ~30s per-closure cap, not at it. Two charges: the index wait and the effect wait. Each
       * lands in well under a second on a vault this size, so 10 000 ms apiece sums to 20 000.
       */
      const WAIT_TIMEOUT_IN_MILLISECONDS = 10_000;
      // The defaults stand in for a key `data.json` did not hold.
      const SETTING_DEFAULTS: Record<string, unknown> = {
        emptyFolderBehavior: 'Keep',
        shouldDeleteOnlyAttachmentsInAttachmentFolder: false,
        shouldHandleDeletions: false
      };

      const dataPath = `${app.vault.configDir}/plugins/${pluginId}/data.json`;
      const originalData = await app.vault.adapter.exists(dataPath)
        ? JSON.parse(await app.vault.adapter.read(dataPath)) as Record<string, unknown>
        : {};
      const originalSettings = Object.fromEntries(Object.entries(SETTING_DEFAULTS).map(([key, value]) => [key, originalData[key] ?? value]));

      // Held against a late config reload, so a reload of `app.json` mid-case cannot put back another folder.
      const vaultConfigOverride = await useVaultConfig({
        // Obsidian's own delete flow, without its dialogs, its own attachment clean-up and the system trash.
        values: {
          attachmentFolderPath: ATTACHMENT_FOLDER,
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
            emptyFolderBehavior: 'Keep',
            shouldDeleteOnlyAttachmentsInAttachmentFolder,
            shouldHandleDeletions: true
          }
        });

        await app.vault.createFolder(ATTACHMENT_FOLDER);
        await app.vault.createFolder(`${root}/System/Icons`);
        await app.vault.createFolder(`${root}/Reports`);
        const image = await app.vault.createBinary(IMAGE, new ArrayBuffer(8));
        const icon = await app.vault.create(ICON, '<svg xmlns="http://www.w3.org/2000/svg"></svg>');
        const note = await app.vault.create(`${root}/Reports/Orphans.md`, `![[${IMAGE}]]\n[[${ICON}]]\n`);

        await waitUntil({
          message: 'the note\'s links to the image and the icon are indexed',
          predicate: () =>
            app.metadataCache.getBacklinksForFile(image).keys().length === 1
            && app.metadataCache.getBacklinksForFile(icon).keys().length === 1,
          timeoutInMilliseconds: WAIT_TIMEOUT_IN_MILLISECONDS
        });

        await app.fileManager.promptForDeletion(note);

        // The effect first, then the drain: `flushQueue` covers only what is already enqueued.
        await waitUntil({
          message: 'the image in the attachment folder is deleted with the note',
          predicate: () => app.vault.getFileByPath(IMAGE) === null,
          timeoutInMilliseconds: WAIT_TIMEOUT_IN_MILLISECONDS
        });
        await flushQueue();

        return {
          doesIconExist: await app.vault.adapter.exists(ICON),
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
    // Spelled out field by field: an interface is not assignable to the transport's `Record<string, unknown>`.
    input: {
      pluginId: input.pluginId,
      root: input.root,
      shouldDeleteOnlyAttachmentsInAttachmentFolder: input.shouldDeleteOnlyAttachmentsInAttachmentFolder
    }
  });
}

describe('Deleting a note that links a file outside its attachment folder', () => {
  it('deletes the file too with the scope guard off, as before', async () => {
    const result = await deleteReport({
      pluginId: PLUGIN_ID,
      root: 'rdh-attachment-scope-off',
      shouldDeleteOnlyAttachmentsInAttachmentFolder: false
    });

    expect(result.doesImageExist).toBe(false);
    expect(result.doesIconExist).toBe(false);
  });

  it('keeps the file with the scope guard on', async () => {
    const result = await deleteReport({
      pluginId: PLUGIN_ID,
      root: 'rdh-attachment-scope-on',
      shouldDeleteOnlyAttachmentsInAttachmentFolder: true
    });

    expect(result.doesImageExist).toBe(false);
    expect(result.doesIconExist).toBe(true);
  });
});
