import type { Plugin } from 'obsidian';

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
 * Issue #19. A note that keeps its files in `assets/<note>/` moves to another folder, and its attachment folder moves
 * with it. The reporter found `assets/<note>/` and `assets/` left behind empty and asked for an option that deletes
 * both. `Empty folder behavior` is that option: this suite pins what each of its values does after a MOVE, where
 * `empty-note-folder.cross-platform` pins it after a deletion.
 *
 * A stub `Custom Attachment Location` API gives every note its own attachment folder, as the reporter's setup does.
 */

interface AttachmentPathParamsLike {
  readonly attachmentFileBaseName: string;
  readonly attachmentFileExtension: string;
  readonly notePathOrFile: null | PathHolder | string;
}

interface MoveNoteResult {
  readonly files: string[];
  readonly folders: string[];
}

interface PathHolder {
  readonly path: string;
}

let originalSettings: PluginSettingsSnapshot;

beforeAll(async () => {
  originalSettings = await readPluginSettings();
});

afterAll(async () => {
  await writePluginSettings(originalSettings);
});

async function runMoveNote(emptyFolderBehavior: string): Promise<MoveNoteResult> {
  await writePluginSettings({
    ...originalSettings,
    emptyFolderBehavior,
    shouldHandleRenames: true,
    shouldRenameAttachmentFiles: false,
    shouldRenameAttachmentFolder: true
  });

  return await evalInObsidian({
    async callback({ app, lib: { castTo, ComponentEx, flushQueue, publishPluginApi, waitUntil }, root }): Promise<MoveNoteResult> {
      // Under the transport's ~30s per-closure cap, not at it.
      const WAIT_TIMEOUT_IN_MILLISECONDS = 8000;
      const oldAttachmentPath = `${root}/assets/Note/image.png`;
      const newAttachmentPath = `${root}/Folder/assets/Note/image.png`;
      const stubOwner = new ComponentEx();
      try {
        stubOwner.load();
        publishPluginApi({
          api: {
            getAvailablePathForAttachments: (params: AttachmentPathParamsLike): string => {
              const notePath = typeof params.notePathOrFile === 'string' ? params.notePathOrFile : params.notePathOrFile?.path ?? '';
              const segments = notePath.split('/');
              const noteFileName = (segments.pop() ?? '').replace(/\.md$/, '');
              const extension = params.attachmentFileExtension ? `.${params.attachmentFileExtension}` : '';
              return `${[...segments, 'assets', noteFileName].join('/')}/${params.attachmentFileBaseName}${extension}`;
            },
            isAttachmentUnitFolder: (): boolean => false
          },
          apiVersion: '1.3.0',
          component: stubOwner,
          plugin: castTo<Plugin>({ manifest: { id: 'obsidian-custom-attachment-location' } })
        });

        await app.vault.createFolder(`${root}/assets/Note`);
        await app.vault.createFolder(`${root}/Folder`);
        const attachment = await app.vault.createBinary(oldAttachmentPath, new Uint8Array([137, 80, 78, 71]).buffer);
        const note = await app.vault.create(`${root}/Note.md`, `![[${oldAttachmentPath}]]\n`);
        await waitUntil({
          message: 'the note\'s embed of the attachment is indexed',
          predicate: () => app.metadataCache.getBacklinksForFile(attachment).keys().length === 1,
          timeoutInMilliseconds: WAIT_TIMEOUT_IN_MILLISECONDS
        });

        await app.fileManager.renameFile(note, `${root}/Folder/Note.md`);

        // The effect first, then the drain: `flushQueue` covers only what is already enqueued.
        await waitUntil({
          message: 'the attachment has moved to the note\'s new attachment folder',
          predicate: () => app.vault.getFileByPath(newAttachmentPath) !== null,
          timeoutInMilliseconds: WAIT_TIMEOUT_IN_MILLISECONDS
        });
        await flushQueue();

        // From the disk, not the index, so a folder only the index lost does not count as deleted.
        const files: string[] = [];
        const folders: string[] = [];
        const pendingFolders = [root];
        for (let folder = pendingFolders.pop(); folder !== undefined; folder = pendingFolders.pop()) {
          const listed = await app.vault.adapter.list(folder);
          files.push(...listed.files);
          folders.push(...listed.folders);
          pendingFolders.push(...listed.folders);
        }

        const prefixLength = root.length + 1;
        return {
          files: files.map((path) => path.slice(prefixLength)).sort(),
          folders: folders.map((path) => path.slice(prefixLength)).sort()
        };
      } finally {
        await flushQueue();
        stubOwner.unload();
        // Through the adapter: a fixture teardown must not travel back through the delete path this plugin patches.
        if (await app.vault.adapter.exists(root)) {
          await app.vault.adapter.rmdir(root, true);
        }
      }
    },
    input: { root: `rdh-empty-parents-after-move-${emptyFolderBehavior}` }
  });
}

describe('Moving a note out of the folder that holds its attachment folder', () => {
  const MOVED_FILES = ['Folder/Note.md', 'Folder/assets/Note/image.png'];
  const MOVED_FOLDERS = ['Folder', 'Folder/assets', 'Folder/assets/Note'];

  it.each([
    { emptyFolderBehavior: 'Keep', leftFolders: ['assets', 'assets/Note'] },
    { emptyFolderBehavior: 'Delete', leftFolders: ['assets'] },
    { emptyFolderBehavior: 'DeleteWithEmptyParents', leftFolders: [] }
  ])('leaves $leftFolders behind with $emptyFolderBehavior', async ({ emptyFolderBehavior, leftFolders }) => {
    const result = await runMoveNote(emptyFolderBehavior);

    expect(result.files).toEqual(MOVED_FILES);
    expect(result.folders).toEqual([...MOVED_FOLDERS, ...leftFolders]);
  });
});
