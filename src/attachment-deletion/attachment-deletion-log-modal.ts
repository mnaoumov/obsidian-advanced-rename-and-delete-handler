/**
 * @file
 *
 * The dialog that lists the attachments deleted with notes on this device, newest first.
 */

import type { PromiseResolve } from '@mnaoumov/typescript-lib/async';
import type { App } from 'obsidian';

import {
  ModalBase,
  showModal
} from '@mnaoumov/obsidian-lib/modals/modal';

import type { AttachmentDeletion } from './attachment-deletion-log.ts';

/**
 * Parameters for {@link showAttachmentDeletionLogModal}.
 */
export interface ShowAttachmentDeletionLogModalParams {
  /**
   * An Obsidian app instance.
   */
  readonly app: App;

  /**
   * The deletions, oldest first.
   */
  readonly deletions: readonly AttachmentDeletion[];
}

interface AttachmentDeletionLogModalConstructorParams extends ShowAttachmentDeletionLogModalParams {
  readonly promiseResolve: PromiseResolve<void>;
}

class AttachmentDeletionLogModal extends ModalBase<void> {
  private readonly deletions: readonly AttachmentDeletion[];

  public constructor(params: AttachmentDeletionLogModalConstructorParams) {
    super(params);
    this.deletions = params.deletions;
  }

  public override onClose(): void {
    this.promiseResolve();
  }

  public override onOpen(): void {
    super.onOpen();
    this.titleEl.setText('Recently deleted attachments');

    if (this.deletions.length === 0) {
      this.contentEl.createEl('p', { text: 'No attachment has been deleted with a note on this device yet.' });
      return;
    }

    this.contentEl.createEl('p', {
      text: 'The attachments deleted with a note on this device, newest first. To get one back, look where Obsidian moves your deleted files.'
    });

    const logEl = this.contentEl.createDiv({ cls: 'advanced-rename-and-delete-handler attachment-deletion-log' });
    for (const deletion of [...this.deletions].reverse()) {
      logEl.createDiv({ text: `${new Date(deletion.deletedAt).toLocaleString()}: ${deletion.notePath}` });
      const listEl = logEl.createEl('ul');
      for (const attachmentPath of deletion.attachmentPaths) {
        listEl.createEl('li', { text: attachmentPath });
      }
    }
  }
}

/**
 * Shows the deletions.
 *
 * @param params - The deletions.
 * @returns A {@link Promise} that resolves when the dialog is closed.
 */
export async function showAttachmentDeletionLogModal(params: ShowAttachmentDeletionLogModalParams): Promise<void> {
  await showModal((promiseResolve) =>
    new AttachmentDeletionLogModal({
      ...params,
      promiseResolve
    })
  );
}
