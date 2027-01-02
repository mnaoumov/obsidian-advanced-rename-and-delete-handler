import type { Plugin } from 'obsidian';

import { evalInObsidian } from 'obsidian-integration-testing';
import {
  afterAll,
  beforeAll,
  expect,
  it
} from 'vitest';

import type { PluginSettingsSnapshot } from '../settings/settings-snapshot.integration-helper.ts';

import {
  readPluginSettings,
  writePluginSettings
} from '../settings/settings-snapshot.integration-helper.ts';

/*
 * A note and its own attachment folder moved together outside Obsidian, with the note's rename reported first.
 *
 * A script renamed a note's attachment folder and then the note on disk (owner's vault, 2026-12-31). A moved file is
 * reported as soon as the watcher sees it, while a moved folder is walked first, so `External Rename Handler` reported
 * the note before the folder. The handler planned the attachment moves from a vault index that still listed the
 * attachments at their old paths, the folder's report arrived, and looking up the links to an attachment that had left
 * its path threw an unhandled `File not found`. The job stopped there, so the links of other notes to the renamed note
 * were never rewritten.
 *
 * The suite moves both on disk, reports the note the way `External Rename Handler` does, and reports the folder and its
 * files either while the handler looks up those links or after it has finished.
 *
 * Desktop-only, because it moves the files through Node's `fs`, as an outside program does.
 */

interface AdapterLike {
  readonly basePath: string;
  readonly files: Record<string, FileEntryLike | undefined>;
  // eslint-disable-next-line typescript-dev-toolkit/readonly-interface-members -- The suite replaces it for the run, as `External Rename Handler` does.
  onFileChange: (path: null | string) => void;
}

interface AttachmentPathParamsLike {
  readonly attachmentFileBaseName: string;
  readonly attachmentFileExtension: string;
  readonly notePathOrFile: null | PathHolder | string;
}

interface FileEntryLike {
  readonly realpath: string;
}

type FolderReportTime = 'after-job' | 'during-job';

interface NodeFsLike {
  readonly readFileSync: (path: string, encoding: string) => string;
  readonly renameSync: (oldPath: string, newPath: string) => void;
}

interface NodeRequireHolder {
  readonly require: (id: string) => NodeFsLike;
}

interface PathHolder {
  readonly path: string;
}

interface Result {
  readonly content: string;
  readonly errors: string[];
  readonly files: string[];
  readonly linkingNoteContent: string;
  readonly root: string;
}

interface VaultOnChangeLike {
  readonly onChange: (eventType: string, path: string, oldPath?: string) => void;
}

let originalSettings: PluginSettingsSnapshot;
beforeAll(async () => {
  originalSettings = await readPluginSettings();
  await writePluginSettings({
    ...originalSettings,
    shouldHandleRenames: true,
    shouldRenameAttachmentFiles: false,
    shouldRenameAttachmentFolder: true
  });
});
afterAll(async () => {
  await writePluginSettings(originalSettings);
});

async function moveNoteAndAttachmentFolderOutside(folderReportTime: FolderReportTime): Promise<Result> {
  return await evalInObsidian({
    async callback({ app, folderReportTime: reportTime, lib: { castTo, ComponentEx, flushQueue, publishPluginApi, useVaultConfig, waitUntil } }): Promise<Result> {
      // Under the transport's ~30s per-closure cap, not at it.
      const WAIT_TIMEOUT_IN_MILLISECONDS = 8000;
      const root = `attachment-folder-moved-with-note-outside-obsidian-${reportTime}-${String(Date.now())}`;
      const oldNotePath = `${root}/old.md`;
      const newNotePath = `${root}/new.md`;
      const linkingNotePath = `${root}/linking.md`;
      const oldAttachmentFolderPath = `${root}/_resources/old`;
      const newAttachmentFolderPath = `${root}/_resources/new`;
      const attachmentNames = ['a.png', 'b.png'];
      const adapter = castTo<AdapterLike>(app.vault.adapter);
      const fs = castTo<NodeRequireHolder>(window).require('node:fs');
      const errors: string[] = [];
      const originalConsoleError = console.error;
      const stubOwner = new ComponentEx();
      const originalOnFileChange = adapter.onFileChange;
      const originalGetAvailablePath = app.vault.getAvailablePath;
      let isFolderReported = false;
      function restoreReplacedMethods(): void {
        app.vault.getAvailablePath = originalGetAvailablePath;
        adapter.onFileChange = originalOnFileChange;
        console.error = originalConsoleError;
      }
      function moveOnDisk(oldPath: string, newPath: string): void {
        fs.renameSync(`${adapter.basePath}/${oldPath}`, `${adapter.basePath}/${newPath}`);
      }
      // What `External Rename Handler` does to the adapter's own file map and to the vault.
      function report(oldPath: string, newPath: string): void {
        const fileEntry = adapter.files[oldPath];
        // eslint-disable-next-line @typescript-eslint/no-dynamic-delete -- What `External Rename Handler` does to the adapter's own file map.
        delete adapter.files[oldPath];
        if (fileEntry) {
          adapter.files[newPath] = { ...fileEntry, realpath: newPath };
        }
        castTo<VaultOnChangeLike>(app.vault).onChange('renamed', newPath, oldPath);
      }
      function reportFolder(): void {
        if (isFolderReported) {
          return;
        }
        isFolderReported = true;
        report(oldAttachmentFolderPath, newAttachmentFolderPath);
        for (const attachmentName of attachmentNames) {
          report(`${oldAttachmentFolderPath}/${attachmentName}`, `${newAttachmentFolderPath}/${attachmentName}`);
        }
      }
      console.error = (...data: unknown[]): void => {
        errors.push(data.map((item) => item instanceof Error ? `${item.message} ${String(item.cause)} ${item.stack ?? ''}` : String(item)).join(' '));
        originalConsoleError(...data);
      };
      const vaultConfigOverride = await useVaultConfig({ values: { newLinkFormat: 'relative' } });
      try {
        stubOwner.load();
        publishPluginApi({
          api: {
            getAvailablePathForAttachments: (params: AttachmentPathParamsLike): string => {
              const notePath = typeof params.notePathOrFile === 'string' ? params.notePathOrFile : params.notePathOrFile?.path ?? '';
              const segments = notePath.split('/');
              const noteFileName = (segments.pop() ?? '').replace(/\.md$/, '');
              const extension = params.attachmentFileExtension ? `.${params.attachmentFileExtension}` : '';
              return `${[...segments, '_resources', noteFileName].join('/')}/${params.attachmentFileBaseName}${extension}`;
            },
            isAttachmentUnitFolder: (): boolean => false
          },
          apiVersion: '1.3.0',
          component: stubOwner,
          plugin: castTo<Plugin>({ manifest: { id: 'obsidian-custom-attachment-location' } })
        });

        await app.vault.createFolder(oldAttachmentFolderPath);
        for (const attachmentName of attachmentNames) {
          await app.vault.createBinary(`${oldAttachmentFolderPath}/${attachmentName}`, new Uint8Array([137, 80, 78, 71]).buffer);
        }
        const note = await app.vault.create(oldNotePath, attachmentNames.map((name) => `![](<_resources/old/${name}>)`).join('\n'));
        const linkingNote = await app.vault.create(linkingNotePath, '[note](<old.md>)');
        await waitUntil({
          message: 'the embeds of the note and the link to it resolve',
          predicate: () => {
            const embeds = app.metadataCache.getFileCache(note)?.embeds ?? [];
            const link = app.metadataCache.getFileCache(linkingNote)?.links?.[0];
            return embeds.filter((embed) => app.metadataCache.getFirstLinkpathDest(embed.link, note.path) !== null).length === attachmentNames.length
              && link !== undefined && app.metadataCache.getFirstLinkpathDest(link.link, linkingNote.path) === note;
          },
          timeoutInMilliseconds: WAIT_TIMEOUT_IN_MILLISECONDS
        });

        // `External Rename Handler` takes over Obsidian's own watcher, which would otherwise report the move as well.
        adapter.onFileChange = (): void => undefined;
        if (reportTime === 'during-job') {
          /*
           * The handler asks for a free path for each attachment it plans to move, then looks up the links to them one by
           * one, which reads files. So a report made a task later lands after the first lookup started.
           */
          app.vault.getAvailablePath = (path, extension): string => {
            window.setTimeout(reportFolder, 0);
            return originalGetAvailablePath.call(app.vault, path, extension);
          };
        }
        moveOnDisk(oldAttachmentFolderPath, newAttachmentFolderPath);
        moveOnDisk(oldNotePath, newNotePath);
        report(oldNotePath, newNotePath);
        await flushQueue();
        // A flush covers only what is queued already, and a report made during the job queues a job of its own.
        reportFolder();
        await flushQueue();

        return {
          content: fs.readFileSync(`${adapter.basePath}/${newNotePath}`, 'utf-8'),
          errors,
          files: app.vault.getFiles().map((file) => file.path).filter((path) => path.startsWith(`${root}/`)).sort(),
          linkingNoteContent: fs.readFileSync(`${adapter.basePath}/${linkingNotePath}`, 'utf-8'),
          root
        };
      } finally {
        restoreReplacedMethods();
        await flushQueue();
        stubOwner.unload();
        await vaultConfigOverride.restore();
        const folder = app.vault.getFolderByPath(root);
        if (folder) {
          await app.fileManager.trashFile(folder);
        }
      }
    },
    input: { folderReportTime }
  });
}

it.each<FolderReportTime>(['during-job', 'after-job'])('rewrites the links when the moved attachment folder is reported %s', async (folderReportTime) => {
  const result = await moveNoteAndAttachmentFolderOutside(folderReportTime);
  expect(result.errors).toEqual([]);
  expect(result.files).toEqual([
    `${result.root}/_resources/new/a.png`,
    `${result.root}/_resources/new/b.png`,
    `${result.root}/linking.md`,
    `${result.root}/new.md`
  ]);
  expect(result.linkingNoteContent).toBe('[note](<new.md>)');
  expect(result.content).toBe('![](<_resources/new/a.png>)\n![](<_resources/new/b.png>)');
});
