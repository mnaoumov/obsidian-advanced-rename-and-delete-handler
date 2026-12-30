import type { App as AppOriginal } from 'obsidian';

import { EmptyFolderBehavior } from '@mnaoumov/obsidian-lib/vault';
import { App } from 'obsidian-test-mocks/obsidian';
import {
  beforeEach,
  describe,
  expect,
  it,
  vi
} from 'vitest';

import type { SelectAttachmentsToDeleteParams } from '../rename-delete-handler/rename-delete-handler-component.ts';

import { PendingAttachmentDeletion } from './pending-attachment-deletion.ts';

let app: AppOriginal;
let deletedPaths: string[];

beforeEach(() => {
  deletedPaths = [];
  app = App.createConfigured__().asOriginalType__();
});

async function createFile(path: string): Promise<void> {
  const folderPath = path.split('/').slice(0, -1).join('/');
  if (folderPath && !app.vault.getFolderByPath(folderPath)) {
    await app.vault.createFolder(folderPath);
  }

  await app.vault.create(path, '');
}

function doesExist(path: string): boolean {
  return app.vault.getAbstractFileByPath(path) !== null;
}

function getAbstractFile(path: string): NonNullable<ReturnType<AppOriginal['vault']['getAbstractFileByPath']>> {
  const file = app.vault.getAbstractFileByPath(path);
  if (!file) {
    throw new Error(`No file at ${path}`);
  }

  return file;
}

function onFileDeleted(path: string): void {
  deletedPaths.push(path);
}

describe('PendingAttachmentDeletion', () => {
  it('should ask once with every collected file, each listed once, and delete only the selected ones', async () => {
    await createFile('Scripts/script.js');
    await createFile('assets/image.png');
    const select = vi.fn((params: SelectAttachmentsToDeleteParams): Promise<readonly string[]> => Promise.resolve(params.attachmentPaths.filter((path) => path !== 'Scripts/script.js')));
    const pendingDeletion = new PendingAttachmentDeletion(select);

    pendingDeletion.add(getAbstractFile('Scripts/script.js'));
    pendingDeletion.add(getAbstractFile('assets/image.png'));
    pendingDeletion.add(getAbstractFile('assets/image.png'));
    await pendingDeletion.apply({
      app,
      deletedNotePath: 'Report.md',
      emptyFolderBehavior: EmptyFolderBehavior.Keep,
      onFileDeleted,
      walkedFolderPath: null
    });

    expect(deletedPaths).toEqual(['assets/image.png']);
    expect(select).toHaveBeenCalledOnce();
    expect(select).toHaveBeenCalledWith({
      attachmentPaths: ['Scripts/script.js', 'assets/image.png'],
      deletedNotePath: 'Report.md'
    });
    expect(doesExist('Scripts/script.js')).toBe(true);
    expect(doesExist('assets/image.png')).toBe(false);
    expect(doesExist('assets')).toBe(true);
  });

  it('should delete the folders a deletion empties, up to the walked attachment folder', async () => {
    await createFile('Notes/assets/Report/sub/image.png');
    const pendingDeletion = new PendingAttachmentDeletion((params) => Promise.resolve(params.attachmentPaths));

    pendingDeletion.add(getAbstractFile('Notes/assets/Report/sub/image.png'));
    await pendingDeletion.apply({
      app,
      deletedNotePath: 'Notes/Report.md',
      emptyFolderBehavior: EmptyFolderBehavior.Delete,
      onFileDeleted,
      walkedFolderPath: 'Notes/assets/Report'
    });

    expect(doesExist('Notes/assets/Report/sub')).toBe(false);
    expect(doesExist('Notes/assets/Report')).toBe(false);
    expect(doesExist('Notes/assets')).toBe(true);
  });

  it('should delete only the own folder of a file outside the walked folder, and a collected empty folder', async () => {
    await createFile('Fonts/sub/font.ttf');
    await createFile('Fonts/keep.txt');
    await app.vault.createFolder('Notes/assets/Report/empty');
    await createFile('image.png');
    const pendingDeletion = new PendingAttachmentDeletion((params) => Promise.resolve(params.attachmentPaths));

    pendingDeletion.add(getAbstractFile('Fonts/sub/font.ttf'));
    pendingDeletion.add(getAbstractFile('image.png'));
    pendingDeletion.add(getAbstractFile('Notes/assets/Report/empty'));
    await pendingDeletion.apply({
      app,
      deletedNotePath: 'Notes/Report.md',
      emptyFolderBehavior: EmptyFolderBehavior.Delete,
      onFileDeleted,
      walkedFolderPath: 'Notes/assets/Report'
    });

    expect(doesExist('Fonts/sub')).toBe(false);
    expect(doesExist('Fonts')).toBe(true);
    expect(doesExist('image.png')).toBe(false);
    expect(doesExist('Notes/assets/Report/empty')).toBe(false);
  });

  it('should delete nothing when the selector keeps everything', async () => {
    await createFile('assets/image.png');
    const pendingDeletion = new PendingAttachmentDeletion(() => Promise.resolve([]));

    pendingDeletion.add(getAbstractFile('assets/image.png'));
    await pendingDeletion.apply({
      app,
      deletedNotePath: 'Report.md',
      emptyFolderBehavior: EmptyFolderBehavior.Delete,
      onFileDeleted,
      walkedFolderPath: null
    });

    expect(doesExist('assets/image.png')).toBe(true);
  });

  it('should skip a selected file that is already gone', async () => {
    await createFile('assets/image.png');
    const pendingDeletion = new PendingAttachmentDeletion((params) => Promise.resolve(params.attachmentPaths));

    pendingDeletion.add(getAbstractFile('assets/image.png'));
    await app.vault.delete(getAbstractFile('assets/image.png'));
    await pendingDeletion.apply({
      app,
      deletedNotePath: 'Report.md',
      emptyFolderBehavior: EmptyFolderBehavior.Delete,
      onFileDeleted,
      walkedFolderPath: null
    });

    expect(doesExist('assets')).toBe(true);
  });

  it('should not count a file Obsidian could not trash as deleted', async () => {
    await createFile('image.png');
    const pendingDeletion = new PendingAttachmentDeletion((params) => Promise.resolve(params.attachmentPaths));
    vi.spyOn(app.fileManager, 'trashFile').mockResolvedValue(false);

    pendingDeletion.add(getAbstractFile('image.png'));
    await pendingDeletion.apply({
      app,
      deletedNotePath: 'Report.md',
      emptyFolderBehavior: EmptyFolderBehavior.Keep,
      onFileDeleted,
      walkedFolderPath: null
    });

    expect(deletedPaths).toEqual([]);
    expect(doesExist('image.png')).toBe(true);
  });

  it('should hand over a deleted file even when the cleanup of its folder fails', async () => {
    await createFile('assets/image.png');
    const pendingDeletion = new PendingAttachmentDeletion((params) => Promise.resolve(params.attachmentPaths));
    vi.spyOn(app.vault, 'delete').mockRejectedValue(new Error('EBUSY'));

    pendingDeletion.add(getAbstractFile('assets/image.png'));
    await expect(pendingDeletion.apply({
      app,
      deletedNotePath: 'Report.md',
      emptyFolderBehavior: EmptyFolderBehavior.Delete,
      onFileDeleted,
      walkedFolderPath: null
    })).rejects.toThrow('EBUSY');

    expect(deletedPaths).toEqual(['assets/image.png']);
  });

  it('should report a file it fails to delete and go on with the rest', async () => {
    await createFile('a.png');
    await createFile('b.png');
    const pendingDeletion = new PendingAttachmentDeletion((params) => Promise.resolve(params.attachmentPaths));
    const didTrashFile = app.fileManager.trashFile.bind(app.fileManager);
    vi.spyOn(app.fileManager, 'trashFile').mockImplementation(async (file) => {
      if (file.path === 'a.png') {
        throw new Error('locked');
      }

      return await didTrashFile(file);
    });
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    pendingDeletion.add(getAbstractFile('a.png'));
    pendingDeletion.add(getAbstractFile('b.png'));
    await pendingDeletion.apply({
      app,
      deletedNotePath: 'Report.md',
      emptyFolderBehavior: EmptyFolderBehavior.Keep,
      onFileDeleted,
      walkedFolderPath: null
    });

    expect(doesExist('a.png')).toBe(true);
    expect(doesExist('b.png')).toBe(false);
    expect(consoleErrorSpy).toHaveBeenCalled();
  });
});
