import { evalInObsidian } from 'obsidian-integration-testing';
import {
  describe,
  expect,
  it
} from 'vitest';

/*
 * A note deletion deleted its attachments without a word, so files lost by mistake were found a week later, through
 * broken links (issue #20). It now names them in a notice, and the `Show recently deleted attachments` command lists
 * them afterwards.
 *
 * Each case deletes two notes in a row, each embedding an image nothing else references, and then runs the command.
 * The settings are not in the published API, so they go in through `configureCommunityPlugin`, and the closure puts
 * back what `data.json` held.
 *
 * Cross-platform: the report is about a phone.
 */

const PLUGIN_ID = 'advanced-rename-and-delete-handler';

interface DeleteNotesInput {
  readonly isFolderCleanupFailing: boolean;
  readonly mode: string;
  readonly root: string;
  readonly shouldShowNotice: boolean;
}

interface DeleteNotesResult {
  readonly logText: string;
  readonly noticeTexts: readonly string[];
}

async function deleteTwoNotes(input: DeleteNotesInput): Promise<DeleteNotesResult> {
  return await evalInObsidian({
    async callback({
      app,
      isFolderCleanupFailing,
      lib: {
        configureCommunityPlugin,
        flushQueue,
        useVaultConfig,
        waitUntil
      },
      mode,
      pluginId,
      root,
      shouldShowNotice
    }): Promise<DeleteNotesResult> {
      const ATTACHMENT_FOLDER = `${root}/Attachments`;
      const DIALOG_TITLE = 'Recently deleted attachments';
      const NAMES = ['First', 'Second'];
      // Under the transport's ~30s per-closure cap, not at it. Charged five times: twice per note, and the dialog.
      const WAIT_TIMEOUT_IN_MILLISECONDS = 5000;
      // The defaults stand in for a key `data.json` did not hold.
      const SETTING_DEFAULTS: Record<string, unknown> = {
        attachmentDeletionConfirmationMode: 'never',
        attachmentDeletionConfirmationThreshold: 10,
        emptyFolderBehavior: 'Keep',
        shouldHandleDeletions: false,
        shouldShowAttachmentDeletionNotice: true
      };

      const dataPath = `${app.vault.configDir}/plugins/${pluginId}/data.json`;
      const originalData = await app.vault.adapter.exists(dataPath)
        ? JSON.parse(await app.vault.adapter.read(dataPath)) as Record<string, unknown>
        : {};
      const originalSettings = Object.fromEntries(Object.entries(SETTING_DEFAULTS).map(([key, value]) => [key, originalData[key] ?? value]));

      function findDialog(): HTMLElement | null {
        return [...document.querySelectorAll<HTMLElement>('.modal-container')]
          .find((modalEl) => modalEl.querySelector('.modal-title')?.textContent === DIALOG_TITLE) ?? null;
      }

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
        if (isFolderCleanupFailing) {
          // What Obsidian does with a folder that another program holds. The plugin removes an emptied folder this way.
          app.vault.delete = (): Promise<void> => Promise.reject(new Error('EBUSY: resource busy or locked'));
        }

        await configureCommunityPlugin({
          app,
          pluginId,
          settings: {
            attachmentDeletionConfirmationMode: mode,
            // Above one file per note, so the threshold mode collects and deletes without a dialog.
            attachmentDeletionConfirmationThreshold: 10,
            emptyFolderBehavior: isFolderCleanupFailing ? 'Delete' : 'Keep',
            shouldHandleDeletions: true,
            shouldShowAttachmentDeletionNotice: shouldShowNotice
          }
        });

        await app.vault.createFolder(ATTACHMENT_FOLDER);
        const noticesBefore = new Set(document.querySelectorAll('.notice'));

        for (const name of NAMES) {
          const imagePath = `${ATTACHMENT_FOLDER}/${name}.png`;
          const image = await app.vault.createBinary(imagePath, new ArrayBuffer(8));
          const note = await app.vault.create(`${root}/${name}.md`, `![[${imagePath}]]\n`);
          await waitUntil({
            message: `the embed of ${imagePath} is indexed`,
            predicate: () => app.metadataCache.getBacklinksForFile(image).keys().length === 1,
            timeoutInMilliseconds: WAIT_TIMEOUT_IN_MILLISECONDS
          });
          await app.fileManager.promptForDeletion(note);
          await waitUntil({
            message: `${imagePath} is deleted with its note`,
            predicate: () => app.vault.getFileByPath(imagePath) === null,
            timeoutInMilliseconds: WAIT_TIMEOUT_IN_MILLISECONDS
          });
          // The notice comes at the end of the handler that has just deleted the image.
          await flushQueue();
        }

        const noticeTexts = [...document.querySelectorAll('.notice')]
          .filter((noticeEl) => !noticesBefore.has(noticeEl))
          .map((noticeEl) => noticeEl.textContent)
          .filter((text) => text.includes(root));

        app.commands.executeCommandById(`${pluginId}:show-recently-deleted-attachments`);
        await waitUntil({
          message: 'the list of deleted attachments opens',
          predicate: () => findDialog() !== null,
          timeoutInMilliseconds: WAIT_TIMEOUT_IN_MILLISECONDS
        });

        return {
          logText: findDialog()?.querySelector('.modal-content')?.textContent ?? '',
          noticeTexts
        };
      } finally {
        // Removed rather than assigned back: an own member would hide the prototype from every suite after this one.
        Reflect.deleteProperty(app.vault, 'delete');
        findDialog()?.querySelector<HTMLElement>('.modal-header-button')?.click();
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
      isFolderCleanupFailing: input.isFolderCleanupFailing,
      mode: input.mode,
      pluginId: PLUGIN_ID,
      root: input.root,
      shouldShowNotice: input.shouldShowNotice
    }
  });
}

describe('Naming the attachments a note deletion deleted', () => {
  // `never` deletes each file as it is found, `whenMoreThanThreshold` collects them first: two paths in the handler.
  it.each(['never', 'whenMoreThanThreshold'])('shows a notice per deletion and keeps both, with the confirmation set to %s', async (mode) => {
    const root = `rdh-deletion-notice-${mode}`;
    const result = await deleteTwoNotes({ isFolderCleanupFailing: false, mode, root, shouldShowNotice: true });

    expect(result.noticeTexts).toHaveLength(2);
    for (const [index, name] of ['First', 'Second'].entries()) {
      expect(result.noticeTexts[index]).toContain(`Deleted 1 attachment with ${root}/${name}.md:${root}/Attachments/${name}.png`);
    }
    expect(result.logText).toContain(`${root}/Second.md${root}/Attachments/Second.png`);
    expect(result.logText.indexOf(`${root}/Second.md`)).toBeLessThan(result.logText.indexOf(`${root}/First.md`));
  });

  it.each(['never', 'whenMoreThanThreshold'])('names the files that went even when their emptied folder cannot be deleted, with the confirmation set to %s', async (mode) => {
    const root = `rdh-deletion-notice-busy-${mode}`;
    const result = await deleteTwoNotes({ isFolderCleanupFailing: true, mode, root, shouldShowNotice: true });

    expect(result.noticeTexts).toHaveLength(2);
    expect(result.noticeTexts[0]).toContain(`Deleted 1 attachment with ${root}/First.md:${root}/Attachments/First.png`);
    expect(result.logText).toContain(`${root}/Second.md${root}/Attachments/Second.png`);
  });

  it('shows no notice when the setting is off, and still lists the files', async () => {
    const root = 'rdh-deletion-notice-off';
    const result = await deleteTwoNotes({ isFolderCleanupFailing: false, mode: 'never', root, shouldShowNotice: false });

    expect(result.noticeTexts).toEqual([]);
    expect(result.logText).toContain(`${root}/First.md${root}/Attachments/First.png`);
  });
});
