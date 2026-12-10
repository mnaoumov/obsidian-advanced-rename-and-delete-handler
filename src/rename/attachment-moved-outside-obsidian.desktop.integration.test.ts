import type {
  EventRef,
  Plugin
} from 'obsidian';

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
 * A note's attachment that is renamed or removed outside Obsidian while the note's rename is being handled.
 *
 * The handler fills its map of attachments to move from the vault index, then moves them one by one. A session that
 * moved e-court files on disk while `External Rename Handler` reported the note's rename left an attachment the map
 * still held at a path where the vault had no file any more, and the move threw an unhandled `Abstract file not found`
 * (owner's console, 2026-12-09). The suite stages that gap the way `External Rename Handler` reports a rename: when the
 * first attachment moves, it moves the other one on disk and tells the vault with `vault.onChange`, synchronously, so
 * the change lands after the map is filled and before that attachment's turn.
 *
 * Desktop-only, because it moves the file through Node's `fs`, as an outside program does.
 */

interface AttachmentPathParamsLike {
  readonly attachmentFileBaseName: string;
  readonly attachmentFileExtension: string;
  readonly notePathOrFile: null | PathHolder | string;
}

interface FileEntryLike {
  readonly realpath: string;
}

interface NodeFsLike {
  readonly renameSync: (oldPath: string, newPath: string) => void;
  readonly unlinkSync: (path: string) => void;
}

interface NodeRequireHolder {
  readonly require: (id: string) => NodeFsLike;
}

type OutsideChange = 'remove' | 'rename';

interface OutsideChangeAdapterLike {
  readonly basePath: string;
  readonly files: Record<string, FileEntryLike | undefined>;
}

interface PathHolder {
  readonly path: string;
}

interface Result {
  readonly errors: string[];
  readonly files: string[];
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

async function renameNoteWhileAnAttachmentChangesOutside(outsideChange: OutsideChange): Promise<Result> {
  return await evalInObsidian({
    async callback({ app, lib: { castTo, ComponentEx, flushQueue, publishPluginApi, waitUntil }, outsideChange: change }): Promise<Result> {
      // Under the transport's ~30s per-closure cap, not at it.
      const WAIT_TIMEOUT_IN_MILLISECONDS = 8000;
      const root = `attachment-moved-outside-obsidian-${change}-${Date.now().toString()}`;
      const oldNotePath = `${root}/old.md`;
      const newNotePath = `${root}/new.md`;
      const oldAttachmentFolderPath = `${root}/_resources/old`;
      const newAttachmentFolderPath = `${root}/_resources/new`;
      const outsideFolderPath = `${root}/outside`;
      const attachmentNames = ['a.png', 'b.png'];
      const adapter = castTo<OutsideChangeAdapterLike>(app.vault.adapter);
      const fs = castTo<NodeRequireHolder>(window).require('node:fs');
      const errors: string[] = [];
      const originalConsoleError = console.error;
      const stubOwner = new ComponentEx();
      let eventRef: EventRef | null = null;
      let changedPath: null | string = null;
      function restoreConsoleError(): void {
        console.error = originalConsoleError;
      }
      console.error = (...data: unknown[]): void => {
        errors.push(data.map((item) => item instanceof Error ? `${item.message} ${String(item.cause)}` : String(item)).join(' '));
        originalConsoleError(...data);
      };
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
        await app.vault.createFolder(outsideFolderPath);
        for (const attachmentName of attachmentNames) {
          await app.vault.createBinary(`${oldAttachmentFolderPath}/${attachmentName}`, new Uint8Array([137, 80, 78, 71]).buffer);
        }
        const note = await app.vault.create(oldNotePath, attachmentNames.map((name) => `![](<./_resources/old/${name}>)`).join('\n'));
        await waitUntil({
          message: 'both embeds of the note resolve',
          predicate: () =>
            (app.metadataCache.getFileCache(note)?.embeds ?? []).filter((embed) => app.metadataCache.getFirstLinkpathDest(embed.link, note.path) !== null).length
              === attachmentNames.length,
          timeoutInMilliseconds: WAIT_TIMEOUT_IN_MILLISECONDS
        });

        // When the first attachment moves, change the other one on disk and report it the way `External Rename Handler` does.
        eventRef = app.vault.on('rename', (file, oldPath) => {
          if (changedPath !== null || !oldPath.startsWith(`${oldAttachmentFolderPath}/`) || !file.path.startsWith(`${newAttachmentFolderPath}/`)) {
            return;
          }
          const otherName = attachmentNames.find((name) => `${oldAttachmentFolderPath}/${name}` !== oldPath) ?? '';
          const otherPath = `${oldAttachmentFolderPath}/${otherName}`;
          changedPath = otherPath;
          const fileEntry = adapter.files[otherPath];
          // eslint-disable-next-line @typescript-eslint/no-dynamic-delete -- What `External Rename Handler` does to the adapter's own file map.
          delete adapter.files[otherPath];
          if (change === 'rename') {
            const outsidePath = `${outsideFolderPath}/${otherName}`;
            fs.renameSync(`${adapter.basePath}/${otherPath}`, `${adapter.basePath}/${outsidePath}`);
            if (fileEntry) {
              adapter.files[outsidePath] = { ...fileEntry, realpath: outsidePath };
            }
            castTo<VaultOnChangeLike>(app.vault).onChange('renamed', outsidePath, otherPath);
          } else {
            fs.unlinkSync(`${adapter.basePath}/${otherPath}`);
            castTo<VaultOnChangeLike>(app.vault).onChange('file-removed', otherPath);
          }
        });

        await app.fileManager.renameFile(note, newNotePath);

        await waitUntil({
          message: 'the attachment the handler moved first is in the new attachment folder',
          predicate: () => changedPath !== null,
          timeoutInMilliseconds: WAIT_TIMEOUT_IN_MILLISECONDS
        }).catch(() => undefined);
        await flushQueue();

        return {
          errors,
          files: app.vault.getFiles().map((file) => file.path).filter((path) => path.startsWith(`${root}/`)).sort(),
          root
        };
      } finally {
        restoreConsoleError();
        if (eventRef) {
          app.vault.offref(eventRef);
        }
        await flushQueue();
        stubOwner.unload();
        const folder = app.vault.getFolderByPath(root);
        if (folder) {
          await app.fileManager.trashFile(folder);
        }
      }
    },
    input: { outsideChange }
  });
}

it('moves an attachment renamed outside Obsidian before its turn from where it went', async () => {
  const result = await renameNoteWhileAnAttachmentChangesOutside('rename');
  expect(result.errors).toEqual([]);
  expect(result.files).toEqual([
    `${result.root}/_resources/new/a.png`,
    `${result.root}/_resources/new/b.png`,
    `${result.root}/new.md`
  ]);
});

it('skips an attachment removed outside Obsidian before its turn, with no unhandled error', async () => {
  const result = await renameNoteWhileAnAttachmentChangesOutside('remove');
  expect(result.errors).toEqual([]);
  expect(result.files).toHaveLength(2);
  expect(result.files).toContain(`${result.root}/new.md`);
  expect(result.files.filter((path) => path.startsWith(`${result.root}/_resources/new/`))).toHaveLength(1);
});
