import { evalInObsidian } from 'obsidian-integration-testing';
import {
  describe,
  expect,
  it
} from 'vitest';

/*
 * Deleting a folder of notes shows one notice for all of them, however long the deletion takes.
 *
 * When a note outside the folder still uses an attachment inside it, the plugin deletes the folder's files one by one
 * instead of handing the folder to Obsidian. Each deleted note then gets a handler of its own, and the first one can
 * finish long before the next note goes: a shared attachment is moved out in between, or the trash is slow. The case
 * makes the second note's trash wait until the first handler is done, so the gap opens on every run.
 *
 * The first note also embeds an image inside the folder. Its handler deletes that image before the walk gets there, and
 * the notice still leaves it out: the user deleted the folder with everything in it.
 *
 * Cross-platform: a phone deletes the same folder.
 */

const PLUGIN_ID = 'advanced-rename-and-delete-handler';
const ROOT = 'rdh-folder-deletion-notice';

describe('Naming the attachments a folder deletion deleted', () => {
  it('shows one notice for all its notes when the folder is deleted file by file', async () => {
    const noticeTexts = await evalInObsidian({
      async callback({
        app,
        lib: {
          configureCommunityPlugin,
          flushQueue,
          useVaultConfig,
          waitUntil
        },
        pluginId,
        root
      }): Promise<readonly string[]> {
        const DELETED_FOLDER = `${root}/Deleted`;
        const NAMES = ['First', 'Second'];
        // In a subfolder, because the walk takes a folder's files before its subfolders.
        const INNER_IMAGE = `${DELETED_FOLDER}/Images/Inner.png`;
        const SHARED_IMAGE = `${DELETED_FOLDER}/Shared.png`;
        // Under the transport's ~30s per-closure cap, not at it. Charged three times.
        const WAIT_TIMEOUT_IN_MILLISECONDS = 8000;
        // The defaults stand in for a key `data.json` did not hold.
        const SETTING_DEFAULTS: Record<string, unknown> = {
          attachmentDeletionConfirmationMode: 'never',
          emptyFolderBehavior: 'Keep',
          shouldHandleDeletions: false,
          shouldRescueSharedAttachments: false,
          shouldShowAttachmentDeletionNotice: true
        };

        const dataPath = `${app.vault.configDir}/plugins/${pluginId}/data.json`;
        const originalData = await app.vault.adapter.exists(dataPath)
          ? JSON.parse(await app.vault.adapter.read(dataPath)) as Record<string, unknown>
          : {};
        const originalSettings = Object.fromEntries(Object.entries(SETTING_DEFAULTS).map(([key, value]) => [key, originalData[key] ?? value]));

        function getImagePath(name: string): string {
          return `${root}/Attachments/${name}.png`;
        }

        const vaultConfigOverride = await useVaultConfig({
          // Obsidian's own delete flow, without its dialogs, its own attachment clean-up and the system trash.
          values: {
            attachmentFolderPath: `${root}/Attachments`,
            deleteUnlinkedAttachments: 'never',
            promptDelete: false,
            trashOption: 'local'
          }
        });

        const adapter = app.vault.adapter;
        const trashLocal = adapter.trashLocal.bind(adapter);

        try {
          await configureCommunityPlugin({
            app,
            pluginId,
            settings: {
              ...SETTING_DEFAULTS,
              shouldHandleDeletions: true
            }
          });

          await app.vault.createFolder(`${DELETED_FOLDER}/Images`);
          await app.vault.createFolder(`${root}/Attachments`);
          const sharedImage = await app.vault.createBinary(SHARED_IMAGE, new ArrayBuffer(8));
          await app.vault.create(`${root}/Outside.md`, `![[${SHARED_IMAGE}]]\n`);
          const innerImage = await app.vault.createBinary(INNER_IMAGE, new ArrayBuffer(8));
          const images = [sharedImage, innerImage];
          for (const name of NAMES) {
            images.push(await app.vault.createBinary(getImagePath(name), new ArrayBuffer(8)));
            const innerEmbed = name === 'First' ? `![[${INNER_IMAGE}]]\n` : '';
            await app.vault.create(`${DELETED_FOLDER}/${name}.md`, `![[${getImagePath(name)}]]\n${innerEmbed}`);
          }
          await waitUntil({
            message: 'every embed is indexed',
            predicate: () => images.every((image) => app.metadataCache.getBacklinksForFile(image).keys().length === 1),
            timeoutInMilliseconds: WAIT_TIMEOUT_IN_MILLISECONDS
          });

          adapter.trashLocal = async (path): Promise<void> => {
            if (path === `${DELETED_FOLDER}/Second.md`) {
              await waitUntil({
                message: 'the first note\'s image is deleted',
                predicate: () => app.vault.getFileByPath(getImagePath('First')) === null,
                timeoutInMilliseconds: WAIT_TIMEOUT_IN_MILLISECONDS
              });
              await flushQueue();
            }
            await trashLocal(path);
          };

          const noticesBefore = new Set(document.querySelectorAll('.notice'));
          const deletedFolder = app.vault.getFolderByPath(DELETED_FOLDER);
          if (!deletedFolder) {
            throw new Error(`${DELETED_FOLDER} was not created`);
          }

          await app.fileManager.promptForDeletion(deletedFolder);
          await waitUntil({
            message: 'the images of both notes are deleted',
            predicate: () => NAMES.every((name) => app.vault.getFileByPath(getImagePath(name)) === null),
            timeoutInMilliseconds: WAIT_TIMEOUT_IN_MILLISECONDS
          });
          await flushQueue();

          return [...document.querySelectorAll('.notice')]
            .filter((noticeEl) => !noticesBefore.has(noticeEl))
            .map((noticeEl) => noticeEl.textContent)
            .filter((text) => text.includes('Deleted '));
        } finally {
          // Removed rather than assigned back: an own member would hide the prototype from every suite after this one.
          Reflect.deleteProperty(adapter, 'trashLocal');
          await configureCommunityPlugin({ app, pluginId, settings: originalSettings });
          await vaultConfigOverride.restore();
          // Through the adapter, so the teardown does not travel back through the delete path this plugin patches.
          if (await adapter.exists(root)) {
            await adapter.rmdir(root, true);
          }
        }
      },
      input: { pluginId: PLUGIN_ID, root: ROOT }
    });

    expect(noticeTexts).toEqual([expect.stringContaining(`Deleted 2 attachments with 2 notes:${ROOT}/Attachments/First.png${ROOT}/Attachments/Second.png`)]);
  });
});
