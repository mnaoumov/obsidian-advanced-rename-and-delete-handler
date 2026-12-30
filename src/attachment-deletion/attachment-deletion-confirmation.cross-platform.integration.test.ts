import { evalInObsidian } from 'obsidian-integration-testing';
import {
  describe,
  expect,
  it
} from 'vitest';

/*
 * Deleting a note deleted the files only it referenced without asking (issue #16). With
 * `attachmentDeletionConfirmationMode` set, the deletion first lists them in a dialog with a toggle each, and
 * deletes only what is left selected.
 *
 * Each case stages a note that embeds two images nothing else references, deletes it, and answers the dialog the
 * way a user does: by clicking. The settings are not in the published API, so they go in through
 * `configureCommunityPlugin`, and the closure puts back what `data.json` held.
 *
 * Cross-platform: a note is deleted on a phone as well.
 */

const PLUGIN_ID = 'advanced-rename-and-delete-handler';

interface DeleteNoteInput {
  readonly answer: DialogAnswer;
  readonly mode: string;
  readonly pluginId: string;
  readonly root: string;
  readonly threshold: number;
}

interface DeleteNoteResult {
  readonly doesFirstImageExist: boolean;
  readonly doesSecondImageExist: boolean;
  readonly listedPaths: readonly string[];
}

type DialogAnswer = 'deleteAllButFirst' | 'keepAll' | 'noDialogExpected';

async function deleteNote(input: DeleteNoteInput): Promise<DeleteNoteResult> {
  return await evalInObsidian({
    async callback({
      answer,
      app,
      lib: {
        configureCommunityPlugin,
        flushQueue,
        useVaultConfig,
        waitUntil
      },
      mode,
      pluginId,
      root,
      threshold
    }): Promise<DeleteNoteResult> {
      const ATTACHMENT_FOLDER = `${root}/Attachments`;
      const FIRST_IMAGE = `${ATTACHMENT_FOLDER}/First.png`;
      const SECOND_IMAGE = `${ATTACHMENT_FOLDER}/Second.png`;
      const DIALOG_TITLE = 'Delete attachments of the deleted note?';
      /*
       * Under the transport's ~30s per-closure cap, not at it. Three charges: the index wait, the dialog wait and the
       * effect wait. Each lands in well under a second on a vault this size, so 8000 ms apiece sums to 24 000.
       */
      const WAIT_TIMEOUT_IN_MILLISECONDS = 8000;
      // The defaults stand in for a key `data.json` did not hold.
      const SETTING_DEFAULTS: Record<string, unknown> = {
        attachmentDeletionConfirmationMode: 'never',
        attachmentDeletionConfirmationThreshold: 10,
        emptyFolderBehavior: 'Keep',
        shouldHandleDeletions: false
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
      let listedPaths: string[] = [];

      try {
        await configureCommunityPlugin({
          app,
          pluginId,
          settings: {
            attachmentDeletionConfirmationMode: mode,
            attachmentDeletionConfirmationThreshold: threshold,
            emptyFolderBehavior: 'Keep',
            shouldHandleDeletions: true
          }
        });

        await app.vault.createFolder(ATTACHMENT_FOLDER);
        const firstImage = await app.vault.createBinary(FIRST_IMAGE, new ArrayBuffer(8));
        const secondImage = await app.vault.createBinary(SECOND_IMAGE, new ArrayBuffer(8));
        const note = await app.vault.create(`${root}/Note.md`, `![[${FIRST_IMAGE}]]\n![[${SECOND_IMAGE}]]\n`);

        await waitUntil({
          message: 'the note\'s embeds of both images are indexed',
          predicate: () =>
            app.metadataCache.getBacklinksForFile(firstImage).keys().length === 1
            && app.metadataCache.getBacklinksForFile(secondImage).keys().length === 1,
          timeoutInMilliseconds: WAIT_TIMEOUT_IN_MILLISECONDS
        });

        // Not awaited: the queued handler waits for the dialog's answer.
        const trashPromise = app.fileManager.promptForDeletion(note);

        if (answer === 'noDialogExpected') {
          await waitUntil({
            message: 'both images are deleted without a dialog',
            predicate: () => app.vault.getFileByPath(FIRST_IMAGE) === null && app.vault.getFileByPath(SECOND_IMAGE) === null,
            timeoutInMilliseconds: WAIT_TIMEOUT_IN_MILLISECONDS
          });
          if (findDialog()) {
            throw new Error('a confirmation dialog opened below the threshold');
          }
        } else {
          await waitUntil({
            message: 'the confirmation dialog opens',
            predicate: () => findDialog() !== null,
            timeoutInMilliseconds: WAIT_TIMEOUT_IN_MILLISECONDS
          });
          const dialogEl = findDialog();
          if (!dialogEl) {
            throw new Error('the confirmation dialog closed before it could be answered');
          }

          const rowEls = [...dialogEl.querySelectorAll<HTMLElement>('.setting-item')];
          listedPaths = rowEls.map((rowEl) => rowEl.querySelector('.setting-item-name')?.textContent ?? '');

          let buttonText = 'Keep all';
          if (answer === 'deleteAllButFirst') {
            const firstRowToggleEl = rowEls[0]?.querySelector<HTMLElement>('.checkbox-container');
            if (!firstRowToggleEl) {
              throw new Error('the first row has no toggle');
            }

            firstRowToggleEl.click();
            buttonText = 'Delete selected';
          }

          const button = [...dialogEl.querySelectorAll('button')].find((candidate) => candidate.textContent === buttonText);
          if (!button) {
            throw new Error(`the dialog has no "${buttonText}" button`);
          }

          button.click();
        }

        await trashPromise;
        await flushQueue();

        return {
          doesFirstImageExist: await app.vault.adapter.exists(FIRST_IMAGE),
          doesSecondImageExist: await app.vault.adapter.exists(SECOND_IMAGE),
          listedPaths
        };
      } finally {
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
      answer: input.answer,
      mode: input.mode,
      pluginId: input.pluginId,
      root: input.root,
      threshold: input.threshold
    }
  });
}

describe('Confirming the attachments a note deletion deletes', () => {
  it('lists every file and deletes only those left selected', async () => {
    const root = 'rdh-attachment-confirm-partial';
    const result = await deleteNote({ answer: 'deleteAllButFirst', mode: 'always', pluginId: PLUGIN_ID, root, threshold: 10 });

    expect(result.listedPaths).toEqual([`${root}/Attachments/First.png`, `${root}/Attachments/Second.png`]);
    expect(result.doesFirstImageExist).toBe(true);
    expect(result.doesSecondImageExist).toBe(false);
  });

  it('deletes nothing when the user keeps all', async () => {
    const result = await deleteNote({
      answer: 'keepAll',
      mode: 'always',
      pluginId: PLUGIN_ID,
      root: 'rdh-attachment-confirm-keep',
      threshold: 10
    });

    expect(result.doesFirstImageExist).toBe(true);
    expect(result.doesSecondImageExist).toBe(true);
  });

  it('asks above the threshold', async () => {
    const result = await deleteNote({
      answer: 'keepAll',
      mode: 'whenMoreThanThreshold',
      pluginId: PLUGIN_ID,
      root: 'rdh-attachment-confirm-above',
      threshold: 1
    });

    expect(result.listedPaths).toHaveLength(2);
    expect(result.doesFirstImageExist).toBe(true);
  });

  it('deletes without asking up to the threshold', async () => {
    const result = await deleteNote({
      answer: 'noDialogExpected',
      mode: 'whenMoreThanThreshold',
      pluginId: PLUGIN_ID,
      root: 'rdh-attachment-confirm-below',
      threshold: 2
    });

    expect(result.doesFirstImageExist).toBe(false);
    expect(result.doesSecondImageExist).toBe(false);
  });
});
