/**
 * @file
 *
 * Turns the confirmation settings of issue #16 into the handler's `selectAttachmentsToDelete` hook.
 */

import type { App } from 'obsidian';

import type { SelectAttachmentsToDeleteParams } from '../rename-delete-handler/rename-delete-handler-component.ts';

import { AttachmentDeletionConfirmationMode } from '../settings/plugin-settings.ts';
import { showAttachmentDeletionConfirmationModal } from './attachment-deletion-confirmation-modal.ts';

/**
 * The handler's hook that decides which of the collected files a note deletion deletes.
 */
export type AttachmentDeletionSelector = (params: SelectAttachmentsToDeleteParams) => Promise<readonly string[]>;

/**
 * Parameters for {@link createAttachmentDeletionSelector}.
 */
export interface CreateAttachmentDeletionSelectorParams {
  /**
   * An Obsidian app instance.
   */
  readonly app: App;

  /**
   * When to ask.
   */
  readonly mode: AttachmentDeletionConfirmationMode;

  /**
   * How many files may go without asking, under {@link AttachmentDeletionConfirmationMode.WhenMoreThanThreshold}.
   */
  readonly threshold: number;
}

/**
 * Builds the hook for the current settings.
 *
 * @param params - The settings.
 * @returns The hook, or `null` under {@link AttachmentDeletionConfirmationMode.Never}, so the handler deletes as it
 * goes and never collects.
 */
export function createAttachmentDeletionSelector(params: CreateAttachmentDeletionSelectorParams): AttachmentDeletionSelector | null {
  const { app, mode, threshold } = params;
  if (mode === AttachmentDeletionConfirmationMode.Never) {
    return null;
  }

  return async ({ attachmentPaths, deletedNotePath }) => {
    if (attachmentPaths.length === 0) {
      return [];
    }

    if (mode === AttachmentDeletionConfirmationMode.WhenMoreThanThreshold && attachmentPaths.length <= threshold) {
      return attachmentPaths;
    }

    return await showAttachmentDeletionConfirmationModal({
      app,
      attachmentPaths,
      deletedNotePath
    });
  };
}
