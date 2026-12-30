/**
 * @file
 *
 * Holds what a note deletion would delete until the user has had a say (issue #16).
 *
 * The handler passes {@link PendingAttachmentDeletion.add} to `deleteIfNotUsed` as its `deleteAbstractFile`, so the
 * library's own usage checks still decide what is unused, but nothing leaves the vault yet. A folder is only ever
 * handed over when it is already empty on disk, because the files in it are still there.
 */

import type {
  App,
  TAbstractFile
} from 'obsidian';

import {
  getAbstractFileOrNull,
  isFile
} from '@mnaoumov/obsidian-lib/file-system';
import {
  cleanupEmptyFolders,
  EmptyFolderBehavior,
  trashSafe
} from '@mnaoumov/obsidian-lib/vault';
import { printError } from '@mnaoumov/typescript-lib/error';
import { dirname } from '@mnaoumov/typescript-lib/path';

import type { SelectAttachmentsToDeleteParams } from '../rename-delete-handler/rename-delete-handler-component.ts';

/**
 * Parameters for {@link PendingAttachmentDeletion.apply}.
 */
export interface PendingAttachmentDeletionApplyParams {
  /**
   * An Obsidian app instance.
   */
  readonly app: App;

  /**
   * The note whose deletion collected the files.
   */
  readonly deletedNotePath: string;

  /**
   * What to do with the folders the deletion leaves empty.
   */
  readonly emptyFolderBehavior: EmptyFolderBehavior;

  /**
   * Called with the path of each file as soon as it is gone, so a failure later in the deletion loses none of them.
   */
  readonly onFileDeleted: (this: void, path: string) => void;

  /**
   * The note's own attachment folder when the handler walked it, so the folders between a deleted file and it are
   * cleaned up the way the walk would have deleted them. `null` when nothing was walked.
   */
  readonly walkedFolderPath: null | string;
}

/**
 * The files and empty folders one note deletion would delete, waiting for the selector's answer.
 */
export class PendingAttachmentDeletion {
  private readonly filePaths = new Set<string>();
  private readonly folderPaths = new Set<string>();
  private readonly selectAttachmentsToDelete: (params: SelectAttachmentsToDeleteParams) => Promise<readonly string[]>;

  public constructor(selectAttachmentsToDelete: (params: SelectAttachmentsToDeleteParams) => Promise<readonly string[]>) {
    this.selectAttachmentsToDelete = selectAttachmentsToDelete;
  }

  /**
   * Records a file or empty folder `deleteIfNotUsed` would delete. A file found twice, once as a link and once in
   * the walk of the attachment folder, is listed once.
   *
   * @param abstractFile - The file or folder.
   */
  public add(abstractFile: TAbstractFile): void {
    if (isFile(abstractFile)) {
      this.filePaths.add(abstractFile.path);
    } else {
      this.folderPaths.add(abstractFile.path);
    }
  }

  /**
   * Asks the selector which files go, deletes them, then cleans up the folders they leave empty.
   *
   * @param params - The parameters.
   * @returns A {@link Promise} that resolves when the deletion is done.
   */
  public async apply(params: PendingAttachmentDeletionApplyParams): Promise<void> {
    const { app, deletedNotePath, emptyFolderBehavior, onFileDeleted, walkedFolderPath } = params;
    const attachmentPaths = [...this.filePaths];
    const selectedPaths = new Set(await this.selectAttachmentsToDelete({ attachmentPaths, deletedNotePath }));
    const folderPaths = new Set(this.folderPaths);

    for (const attachmentPath of attachmentPaths) {
      if (!selectedPaths.has(attachmentPath)) {
        continue;
      }

      const file = getAbstractFileOrNull({ app, pathOrFile: attachmentPath });
      if (!file) {
        continue;
      }

      try {
        if (!await trashSafe(app, file)) {
          continue;
        }
      } catch (error) {
        printError(new Error(`Failed to delete ${attachmentPath}`, { cause: error }));
        continue;
      }

      onFileDeleted(attachmentPath);
      for (const folderPath of getFoldersToCleanUp(attachmentPath, walkedFolderPath)) {
        folderPaths.add(folderPath);
      }
    }

    // Deepest first, so a folder emptied by deleting its last subfolder is examined after that subfolder.
    const sortedFolderPaths = [...folderPaths].filter((folderPath) => folderPath !== '').sort((a, b) => getDepth(b) - getDepth(a));
    await cleanupEmptyFolders({
      app,
      emptyFolderBehavior,
      folderPaths: sortedFolderPaths
    });
  }
}

function getDepth(path: string): number {
  return path.split('/').length;
}

/**
 * Lists the folders a deleted file may have left empty: its own folder, and every folder up to the walked
 * attachment folder when the file was inside it.
 *
 * @param filePath - The deleted file.
 * @param walkedFolderPath - The walked attachment folder, or `null`.
 * @returns The folder paths, deepest first.
 */
function getFoldersToCleanUp(filePath: string, walkedFolderPath: null | string): string[] {
  const parentPath = dirname(filePath) === '.' ? '' : dirname(filePath);
  if (walkedFolderPath === null || !`${parentPath}/`.startsWith(`${walkedFolderPath}/`)) {
    return [parentPath];
  }

  const folderPaths: string[] = [];
  let folderPath = parentPath;
  while (folderPath !== walkedFolderPath) {
    folderPaths.push(folderPath);
    folderPath = dirname(folderPath);
  }

  folderPaths.push(walkedFolderPath);
  return folderPaths;
}
