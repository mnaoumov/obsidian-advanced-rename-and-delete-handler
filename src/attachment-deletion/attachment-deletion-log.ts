/**
 * @file
 *
 * Remembers which attachments were deleted with which note, so a user who misses a file later can see when it went.
 *
 * It lives in Obsidian's local storage, which belongs to one vault on one device and is never synced. A file in the
 * plugin's folder would be: two devices would overwrite each other's list. The plugin acts only on a deletion made
 * on this device, so a list per device misses nothing.
 */

import type { App } from 'obsidian';

import { printError } from '@mnaoumov/typescript-lib/error';

/**
 * The attachments one note deletion deleted.
 */
export interface AttachmentDeletion {
  /**
   * The deleted attachments, in the order they were deleted.
   */
  readonly attachmentPaths: readonly string[];

  /**
   * When they were deleted, in milliseconds since the epoch.
   */
  readonly deletedAt: number;

  /**
   * The deleted note.
   */
  readonly notePath: string;
}

/**
 * How many note deletions are remembered. The oldest are forgotten first.
 */
export const MAX_LOGGED_DELETIONS = 200;

const LOCAL_STORAGE_KEY = 'advanced-rename-and-delete-handler:attachment-deletions';

export class AttachmentDeletionLog {
  private readonly app: App;

  public constructor(app: App) {
    this.app = app;
  }

  /**
   * Remembers a deletion. The files are already gone, so a storage that refuses the write is reported to the console
   * and does not fail the deletion.
   *
   * @param deletion - The deletion.
   */
  public add(deletion: AttachmentDeletion): void {
    try {
      this.app.saveLocalStorage(LOCAL_STORAGE_KEY, [...this.getDeletions(), deletion].slice(-MAX_LOGGED_DELETIONS));
    } catch (error) {
      printError(new Error(`Failed to log the attachments deleted with ${deletion.notePath}`, { cause: error }));
    }
  }

  /**
   * Lists the remembered deletions.
   *
   * @returns The deletions, oldest first.
   */
  public getDeletions(): readonly AttachmentDeletion[] {
    const deletions: unknown = this.app.loadLocalStorage(LOCAL_STORAGE_KEY);
    return Array.isArray(deletions) ? deletions as AttachmentDeletion[] : [];
  }
}
