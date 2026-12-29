/**
 * @file
 *
 * Tells a deletion the user made in Obsidian on this device from every other one.
 *
 * The vault's `delete` event looks the same whoever deleted the file, and so do the calls behind it: a sync client
 * that applies a deletion made on another device calls what any plugin would. `Obsidian Sync` calls `Vault.delete`,
 * and `Self-hosted LiveSync` calls `FileManager.trashFile`. A note MOVED on another device arrives as a new note and
 * a deletion of the old one, so cleaning up after such a deletion destroyed the attachments of a note nobody deleted
 * (issue #20).
 *
 * What only the user's deletion goes through is `FileManager.promptForDeletion`: the File Explorer, the file menus and
 * the `Delete current file` command all call it, whether or not Obsidian is set to ask. So a deletion is the user's
 * when `trashFile` runs for the file that prompt was opened for, and it is anybody else's otherwise. When in doubt the
 * answer is no, because an attachment left behind costs nothing and a deleted one can be gone for good.
 */

import type { TAbstractFile } from 'obsidian';

import { isFolder } from '@mnaoumov/obsidian-lib/file-system';
import { Vault } from 'obsidian';

export class UserDeletionTracker {
  private readonly deletingFiles = new Set<TAbstractFile>();
  private readonly promptedFiles = new Set<TAbstractFile>();

  /**
   * Checks whether the user is deleting a file right now. Only meaningful synchronously inside the vault's `delete`
   * event, which Obsidian raises before `trashFile` settles.
   *
   * @param file - The deleted file.
   * @returns Whether the user deleted the file, or a folder it was in.
   */
  public isUserDeletion(file: TAbstractFile): boolean {
    return this.deletingFiles.has(file);
  }

  /**
   * Runs Obsidian's delete flow for a file the user asked to delete.
   *
   * @typeParam Result - What the flow resolves to.
   * @param file - The file or folder the user asked to delete.
   * @param promptForDeletion - Runs the flow, which can still be cancelled.
   * @returns A {@link Promise} that resolves to what the flow resolves to.
   */
  public async trackPrompt<Result>(file: TAbstractFile, promptForDeletion: () => Promise<Result>): Promise<Result> {
    this.promptedFiles.add(file);
    try {
      return await promptForDeletion();
    } finally {
      this.promptedFiles.delete(file);
    }
  }

  /**
   * Runs `trashFile`, and counts the file and everything in it as deleted by the user while it runs, provided the
   * user asked for it.
   *
   * @typeParam Result - What `trashFile` resolves to.
   * @param file - The file or folder being deleted.
   * @param trashFile - Deletes it.
   * @returns A {@link Promise} that resolves to what `trashFile` resolves to.
   */
  public async trackTrash<Result>(file: TAbstractFile, trashFile: () => Promise<Result>): Promise<Result> {
    if (!this.promptedFiles.has(file)) {
      return await trashFile();
    }

    const files = [file];
    if (isFolder(file)) {
      // Listed now: once the folder is gone it has no children left to list.
      Vault.recurseChildren(file, (child) => {
        files.push(child);
      });
    }

    for (const deletingFile of files) {
      this.deletingFiles.add(deletingFile);
    }
    try {
      return await trashFile();
    } finally {
      // Also forgets what the deletion left in place, so a later deletion of it by a sync is not taken for this one.
      for (const deletingFile of files) {
        this.deletingFiles.delete(deletingFile);
      }
    }
  }
}
