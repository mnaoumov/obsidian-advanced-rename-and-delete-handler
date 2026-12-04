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
 * A case-only rename on a case-insensitive file system. The handler used to move each file to `__temp__<name>`,
 * rewrite every link to that name, and rename it back through a job queued behind every other file, so in a folder of
 * many files links stayed on temporary names for the whole run. On a case-insensitive adapter a link in the old case
 * still resolves to the renamed file, so it is an ordinary backlink and is rewritten in one step.
 *
 * Desktop only: the Android adapter tells letter case apart, so there a case-only rename is an ordinary rename.
 */

interface AttachmentPathParamsLike {
  readonly attachmentFileBaseName: string;
  readonly attachmentFileExtension: string;
  readonly notePathOrFile: null | PathHolder | string;
}

interface CaseOnlyRenameResult {
  readonly folderNames: readonly string[];
  readonly isOldCaseInFileMap: boolean;
  readonly noteContent: string;
  readonly temporaryPaths: readonly string[];
}

interface PathHolder {
  readonly path: string;
}

let originalSettings: PluginSettingsSnapshot;
beforeAll(async () => {
  originalSettings = await readPluginSettings();
  await writePluginSettings({
    ...originalSettings,
    shouldDeleteConflictingAttachments: true,
    shouldHandleRenames: true,
    shouldRenameAttachmentFiles: true,
    shouldRenameAttachmentFolder: true
  });
});
afterAll(async () => {
  await writePluginSettings(originalSettings);
});

describe('case-only rename', () => {
  it.each([
    { isMarkdown: true, linkKind: 'markdown' },
    { isMarkdown: false, linkKind: 'wikilink' }
  ])('rewrites $linkKind links straight to the new case of a renamed folder', async ({ isMarkdown }) => {
    const result = await evalInObsidian({
      async callback({ app, isMarkdownLink, lib: { flushQueue, waitUntil } }): Promise<CaseOnlyRenameResult> {
        // Under the transport's ~30s per-closure cap, not at it.
        const WAIT_TIMEOUT_IN_MILLISECONDS = 8000;
        const ROOT = `case-only-folder-rename-${Date.now().toString()}`;
        const OLD_FOLDER = `${ROOT}/!!files/2023 Alpha`;
        const NEW_FOLDER = `${ROOT}/!!files/2023 ALPHA`;
        const NOTE = `${ROOT}/note.md`;
        const ATTACHMENT_NAMES = ['one.png', 'two.png', 'three.png', 'four.png'];

        const originalNewLinkFormat = app.vault.getConfig('newLinkFormat');
        const originalUseMarkdownLinks = app.vault.getConfig('useMarkdownLinks');
        const temporaryPaths: string[] = [];
        const eventRef = app.vault.on('rename', (file) => {
          if (file.name.startsWith('__temp__')) {
            temporaryPaths.push(file.path);
          }
        });

        try {
          app.vault.setConfig('newLinkFormat', 'relative');
          app.vault.setConfig('useMarkdownLinks', isMarkdownLink);
          await app.vault.saveConfig();

          await app.vault.createFolder(OLD_FOLDER);
          for (const name of ATTACHMENT_NAMES) {
            await app.vault.createBinary(`${OLD_FOLDER}/${name}`, new ArrayBuffer(8));
          }
          const note = await app.vault.create(
            NOTE,
            ATTACHMENT_NAMES.map((name) => isMarkdownLink ? `![alt](<!!files/2023 Alpha/${name}>)` : `![[!!files/2023 Alpha/${name}]]`).join('\n')
          );
          await waitUntil({
            message: 'note embeds indexed by the metadata cache',
            predicate: () => (app.metadataCache.getFileCache(note)?.embeds?.length ?? 0) === ATTACHMENT_NAMES.length,
            timeoutInMilliseconds: WAIT_TIMEOUT_IN_MILLISECONDS
          });

          const folder = app.vault.getFolderByPath(OLD_FOLDER);
          if (!folder) {
            throw new Error('The fixture folder is missing.');
          }
          await app.fileManager.renameFile(folder, NEW_FOLDER);
          await waitUntil({
            message: 'every link names the new case',
            predicate: () => (app.metadataCache.getFileCache(note)?.embeds ?? []).filter((embed) => embed.link.includes('ALPHA')).length === ATTACHMENT_NAMES.length,
            timeoutInMilliseconds: WAIT_TIMEOUT_IN_MILLISECONDS
          }).catch(() => undefined);
          // The second drain covers renames a first-round operation makes itself.
          await flushQueue();
          await flushQueue();

          const listedFiles = await app.vault.adapter.list(`${ROOT}/!!files`);
          return {
            folderNames: listedFiles.folders.map((path) => path.slice(ROOT.length + 1)),
            isOldCaseInFileMap: Object.keys(app.vault.fileMap).some((path) => path.startsWith(OLD_FOLDER)),
            noteContent: await app.vault.read(note),
            temporaryPaths
          };
        } finally {
          app.vault.offref(eventRef);
          await flushQueue();
          app.vault.setConfig('newLinkFormat', originalNewLinkFormat);
          app.vault.setConfig('useMarkdownLinks', originalUseMarkdownLinks);
          await app.vault.saveConfig();
          const root = app.vault.getFolderByPath(ROOT);
          if (root) {
            await app.fileManager.trashFile(root);
          }
        }
      },
      input: { isMarkdownLink: isMarkdown }
    });

    expect(result.temporaryPaths).toEqual([]);
    expect(result.noteContent).not.toContain('__temp__');
    expect(result.noteContent).not.toContain('Alpha');
    expect(result.noteContent.match(/2023(?: |%20)ALPHA/g)).toHaveLength(4);
    expect(result.folderNames).toEqual(['!!files/2023 ALPHA']);
    expect(result.isOldCaseInFileMap).toBe(false);
  });

  it('makes the own attachment folder of a note follow the note to its new case', async () => {
    const result = await evalInObsidian({
      async callback({ app, lib: { castTo, ComponentEx, flushQueue, publishPluginApi, waitUntil } }): Promise<CaseOnlyRenameResult> {
        // Under the transport's ~30s per-closure cap, not at it.
        const WAIT_TIMEOUT_IN_MILLISECONDS = 8000;
        const ROOT = `case-only-note-rename-${Date.now().toString()}`;
        const OLD_NOTE = `${ROOT}/Alpha.md`;
        const NEW_NOTE = `${ROOT}/ALPHA.md`;
        const originalNewLinkFormat = app.vault.getConfig('newLinkFormat');
        const stubOwner = new ComponentEx();
        const temporaryPaths: string[] = [];
        const eventRef = app.vault.on('rename', (file) => {
          if (file.name.startsWith('__temp__')) {
            temporaryPaths.push(file.path);
          }
        });

        try {
          app.vault.setConfig('newLinkFormat', 'absolute');
          await app.vault.saveConfig();

          // The only resolver that gives a note a folder of its own is the one `Custom Attachment Location` publishes.
          stubOwner.load();
          publishPluginApi({
            api: {
              getAvailablePathForAttachments: (params: AttachmentPathParamsLike): string => {
                const notePath = typeof params.notePathOrFile === 'string' ? params.notePathOrFile : params.notePathOrFile?.path ?? '';
                const noteBaseName = notePath.slice(notePath.lastIndexOf('/') + 1).replace(/\.md$/, '');
                return `${ROOT}/files/${noteBaseName}/${params.attachmentFileBaseName}.${params.attachmentFileExtension}`;
              },
              isAttachmentUnitFolder: (): boolean => false
            },
            apiVersion: '1.3.0',
            component: stubOwner,
            plugin: castTo<Plugin>({ manifest: { id: 'obsidian-custom-attachment-location' } })
          });

          await app.vault.createFolder(`${ROOT}/files/Alpha`);
          await app.vault.createBinary(`${ROOT}/files/Alpha/one.png`, new ArrayBuffer(8));
          const note = await app.vault.create(OLD_NOTE, `![[${ROOT}/files/Alpha/one.png]]\n`);
          await waitUntil({
            message: 'note embed indexed by the metadata cache',
            predicate: () => (app.metadataCache.getFileCache(note)?.embeds?.length ?? 0) === 1,
            timeoutInMilliseconds: WAIT_TIMEOUT_IN_MILLISECONDS
          });

          await app.fileManager.renameFile(note, NEW_NOTE);
          await waitUntil({
            message: 'the link names the new case of the attachment folder',
            predicate: () => (app.metadataCache.getFileCache(note)?.embeds ?? []).some((embed) => embed.link.includes('/files/ALPHA/')),
            timeoutInMilliseconds: WAIT_TIMEOUT_IN_MILLISECONDS
          }).catch(() => undefined);
          await flushQueue();
          await flushQueue();

          const listedFiles = await app.vault.adapter.list(`${ROOT}/files`);
          const noteContent = await app.vault.read(note);
          return {
            folderNames: listedFiles.folders.map((path) => path.slice(ROOT.length + 1)),
            isOldCaseInFileMap: Object.keys(app.vault.fileMap).some((path) => path.startsWith(`${ROOT}/files/Alpha`)),
            noteContent: noteContent.replaceAll(ROOT, '<root>'),
            temporaryPaths
          };
        } finally {
          app.vault.offref(eventRef);
          await flushQueue();
          stubOwner.unload();
          app.vault.setConfig('newLinkFormat', originalNewLinkFormat);
          await app.vault.saveConfig();
          const root = app.vault.getFolderByPath(ROOT);
          if (root) {
            await app.fileManager.trashFile(root);
          }
        }
      }
    });

    expect(result.temporaryPaths).toEqual([]);
    expect(result.folderNames).toEqual(['files/ALPHA']);
    expect(result.isOldCaseInFileMap).toBe(false);
    expect(result.noteContent).toBe('![[<root>/files/ALPHA/one.png]]\n');
  });
});
