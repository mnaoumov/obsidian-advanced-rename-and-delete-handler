/**
 * @file
 *
 * The dialog that lists the files a note deletion would delete with it, so the user can keep any of them
 * (issue #16).
 *
 * Deleting an index or report note used to delete every file only it linked to, scripts and fonts included,
 * without a word. The dialog names each file, with a toggle to keep it, and deletes only what is still selected.
 */

import type { PromiseResolve } from '@mnaoumov/typescript-lib/async';
import type { App } from 'obsidian';

import {
  ModalBase,
  showModal
} from '@mnaoumov/obsidian-lib/modals/modal';
import {
  ButtonComponent,
  Setting,
  ToggleComponent
} from 'obsidian';

/**
 * Parameters for {@link showAttachmentDeletionConfirmationModal}.
 */
export interface ShowAttachmentDeletionConfirmationModalParams {
  /**
   * An Obsidian app instance.
   */
  readonly app: App;

  /**
   * The files the deletion would delete, in the order to list them.
   */
  readonly attachmentPaths: readonly string[];

  /**
   * The note whose deletion is deleting them.
   */
  readonly deletedNotePath: string;
}

interface AttachmentDeletionConfirmationModalConstructorParams extends ShowAttachmentDeletionConfirmationModalParams {
  readonly promiseResolve: PromiseResolve<readonly string[]>;
}

class AttachmentDeletionConfirmationModal extends ModalBase<readonly string[]> {
  private readonly attachmentPaths: readonly string[];
  private readonly deletedNotePath: string;
  private pathsToDelete: null | readonly string[] = null;
  private readonly selectedPaths: Set<string>;

  public constructor(params: AttachmentDeletionConfirmationModalConstructorParams) {
    super(params);
    this.attachmentPaths = params.attachmentPaths;
    this.deletedNotePath = params.deletedNotePath;
    this.selectedPaths = new Set(params.attachmentPaths);
  }

  public override onClose(): void {
    // Dismissing the dialog is not an answer, so it means the safe one: delete nothing.
    this.promiseResolve(this.pathsToDelete ?? []);
  }

  public override onOpen(): void {
    super.onOpen();
    this.titleEl.setText('Delete attachments of the deleted note?');

    this.contentEl.createEl('p', {
      text: `Deleting ${this.deletedNotePath} would also delete these files, because no other note references them. Turn off any file to keep.`
    });

    const listEl = this.contentEl.createDiv({
      cls: 'advanced-rename-and-delete-handler attachment-deletion-list'
    });

    for (const attachmentPath of this.attachmentPaths) {
      new Setting(listEl)
        .setName(attachmentPath)
        .addToggle((toggle: ToggleComponent) => {
          toggle.setValue(true);
          toggle.onChange((value) => {
            if (value) {
              this.selectedPaths.add(attachmentPath);
            } else {
              this.selectedPaths.delete(attachmentPath);
            }
          });
        });
    }

    const buttonsEl = this.contentEl.createDiv({
      cls: 'advanced-rename-and-delete-handler attachment-deletion-buttons'
    });

    const confirmButton = new ButtonComponent(buttonsEl);
    confirmButton.setButtonText('Delete selected');
    confirmButton.setDestructive().setCta();
    confirmButton.onClick(() => {
      this.select(this.attachmentPaths.filter((attachmentPath) => this.selectedPaths.has(attachmentPath)));
    });

    const keepButton = new ButtonComponent(buttonsEl);
    keepButton.setButtonText('Keep all');
    keepButton.onClick(() => {
      this.select([]);
    });
  }

  private select(pathsToDelete: readonly string[]): void {
    this.pathsToDelete = pathsToDelete;
    this.close();
  }
}

/**
 * Asks which of the files a note deletion would delete should go.
 *
 * @param params - The files and the note being deleted.
 * @returns The paths the user left selected. Keeping all, or dismissing the dialog, deletes nothing.
 */
export async function showAttachmentDeletionConfirmationModal(
  params: ShowAttachmentDeletionConfirmationModalParams
): Promise<readonly string[]> {
  return await showModal<readonly string[]>((promiseResolve) =>
    new AttachmentDeletionConfirmationModal({
      ...params,
      promiseResolve
    })
  );
}
