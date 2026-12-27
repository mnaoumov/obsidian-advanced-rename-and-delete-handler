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
 * Two folders whose names differ only in letter case, which only a case-sensitive file system can hold. A note moved
 * from one to the other is a case-only rename whose attachment folder is not there yet, or is there with files of its
 * own, so the shortcuts that hold on a case-insensitive file system do not.
 *
 * The attachment folder comes from a stand-in for `Custom Attachment Location`. Obsidian's own `./assets` finds the
 * folder without regard to letter case on every platform, so for it the attachments are in the right place already.
 *
 * The suite is skipped where the file system does not tell letter case apart, which is Windows and macOS. The release
 * workflow runs it on Linux.
 */

interface AdapterLike {
  readonly insensitive: boolean;
}

interface AttachmentPathParamsLike {
  readonly attachmentFileBaseName: string;
  readonly attachmentFileExtension: string;
  readonly notePathOrFile: null | PathHolder | string;
}

interface MoveResult {
  readonly filePaths: readonly string[];
  readonly noteContent: string;
}

interface PathHolder {
  readonly path: string;
}

let isCaseInsensitive: boolean;
let originalSettings: PluginSettingsSnapshot;
beforeAll(async () => {
  isCaseInsensitive = await evalInObsidian({ callback: ({ app, lib: { castTo } }) => castTo<AdapterLike>(app.vault.adapter).insensitive });
  originalSettings = await readPluginSettings();
  await writePluginSettings({
    ...originalSettings,
    shouldDeleteConflictingAttachments: false,
    shouldHandleRenames: true,
    shouldRenameAttachmentFiles: false,
    shouldRenameAttachmentFolder: true
  });
});
afterAll(async () => {
  await writePluginSettings(originalSettings);
});

describe('folders that differ only in letter case', () => {
  it.for([
    { expectedAttachmentName: 'one.png', hasConflict: false, title: 'creates the attachment folder at the new path' },
    { expectedAttachmentName: 'one 1.png', hasConflict: true, title: 'keeps the attachment that is already at the new path' }
  ])('$title', async ({ expectedAttachmentName, hasConflict }, context) => {
    context.skip(isCaseInsensitive, 'The file system does not tell letter case apart.');

    const result = await evalInObsidian({
      async callback({ app, hasConflictingAttachment, lib: { castTo, ComponentEx, flushQueue, publishPluginApi, useVaultConfig, waitUntil } }): Promise<MoveResult> {
        // Under the transport's ~30s per-closure cap, not at it.
        const WAIT_TIMEOUT_IN_MILLISECONDS = 8000;
        const ROOT = `case-variant-folders-${String(Date.now())}`;
        const vaultConfigOverride = await useVaultConfig({ values: { newLinkFormat: 'absolute' } });
        const stubOwner = new ComponentEx();

        try {
          stubOwner.load();
          publishPluginApi({
            api: {
              getAvailablePathForAttachments: (params: AttachmentPathParamsLike): string => {
                const notePath = typeof params.notePathOrFile === 'string' ? params.notePathOrFile : params.notePathOrFile?.path ?? '';
                return `${notePath.slice(0, notePath.lastIndexOf('/'))}/assets/${params.attachmentFileBaseName}.${params.attachmentFileExtension}`;
              },
              isAttachmentUnitFolder: (): boolean => false
            },
            apiVersion: '1.3.0',
            component: stubOwner,
            plugin: castTo<Plugin>({ manifest: { id: 'obsidian-custom-attachment-location' } })
          });

          await app.vault.createFolder(`${ROOT}/Box/assets`);
          await app.vault.createFolder(`${ROOT}/BOX`);
          await app.vault.createBinary(`${ROOT}/Box/assets/one.png`, new ArrayBuffer(8));
          if (hasConflictingAttachment) {
            await app.vault.createFolder(`${ROOT}/BOX/assets`);
            await app.vault.createBinary(`${ROOT}/BOX/assets/one.png`, new ArrayBuffer(16));
          }
          const note = await app.vault.create(`${ROOT}/Box/note.md`, `![[${ROOT}/Box/assets/one.png]]\n`);
          await waitUntil({
            message: 'note embed indexed by the metadata cache',
            predicate: () => (app.metadataCache.getFileCache(note)?.embeds?.length ?? 0) === 1,
            timeoutInMilliseconds: WAIT_TIMEOUT_IN_MILLISECONDS
          });

          await app.fileManager.renameFile(note, `${ROOT}/BOX/note.md`);
          await waitUntil({
            message: 'the link names the new attachment folder',
            predicate: () => (app.metadataCache.getFileCache(note)?.embeds ?? []).some((embed) => embed.link.includes('/BOX/')),
            timeoutInMilliseconds: WAIT_TIMEOUT_IN_MILLISECONDS
          }).catch(() => undefined);
          await flushQueue();
          await flushQueue();

          const noteContent = await app.vault.read(note);
          return {
            filePaths: app.vault.getFiles().filter((file) => file.path.startsWith(`${ROOT}/`)).map((file) => file.path.slice(ROOT.length + 1)).sort(),
            noteContent: noteContent.replaceAll(ROOT, '<root>')
          };
        } finally {
          await flushQueue();
          stubOwner.unload();
          await vaultConfigOverride.restore();
          const root = app.vault.getFolderByPath(ROOT);
          if (root) {
            await app.fileManager.trashFile(root);
          }
        }
      },
      input: { hasConflictingAttachment: hasConflict }
    });

    expect(result.filePaths).toEqual([
      ...(hasConflict ? ['BOX/assets/one.png'] : []),
      `BOX/assets/${expectedAttachmentName}`,
      'BOX/note.md'
    ].sort());
    expect(result.noteContent).toBe(`![[<root>/BOX/assets/${expectedAttachmentName}]]\n`);
  });
});
