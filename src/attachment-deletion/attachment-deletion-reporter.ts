/**
 * @file
 *
 * Says which attachments a note deletion deleted (issue #20). Before, only a KEPT attachment got a notice, so files
 * deleted by mistake were found much later, through broken links.
 *
 * Deleting a folder of notes runs one delete handler per note. One notice each would cover the screen, so the notice
 * waits until no deletion is in flight and then speaks for all of them. A deletion enters synchronously, as it is
 * enqueued, for the reason `RescueDecisionScope` gives.
 */

import type { PluginNoticeComponent } from '@mnaoumov/obsidian-lib/components/plugin-notice-component';

import { PluginNoticeMode } from '@mnaoumov/obsidian-lib/components/plugin-notice-component';

import type { AttachmentDeletionLog } from './attachment-deletion-log.ts';

import { pluralize } from '../rename-delete-handler/pluralize.ts';

/**
 * Parameters for {@link AttachmentDeletionReporter}.
 */
export interface AttachmentDeletionReporterConstructorParams {
  /**
   * Remembers every deletion, whether or not the notice is shown.
   */
  readonly attachmentDeletionLog: AttachmentDeletionLog;

  /**
   * Shows the notice.
   */
  readonly pluginNoticeComponent: PluginNoticeComponent;

  /**
   * Whether to show the notice, asked each time one is due.
   */
  readonly shouldShowNotice: (this: void) => boolean;

  /**
   * Opens the list of remembered deletions.
   */
  readonly showLog: (this: void) => Promise<void>;
}

/**
 * Parameters for {@link AttachmentDeletionReporter.report}.
 */
export interface AttachmentDeletionReporterReportParams {
  /**
   * The attachments that are gone. May be empty.
   */
  readonly attachmentPaths: readonly string[];

  /**
   * The deleted note.
   */
  readonly notePath: string;
}

/**
 * How many files a notice names before it says how many more there are.
 */
export const MAX_LISTED_ATTACHMENTS = 5;

export class AttachmentDeletionReporter {
  private readonly attachmentDeletionLog: AttachmentDeletionLog;
  private inFlightCount = 0;
  private readonly pluginNoticeComponent: PluginNoticeComponent;
  private readonly shouldShowNotice: (this: void) => boolean;
  private readonly showLog: (this: void) => Promise<void>;
  private unreportedDeletions: AttachmentDeletionReporterReportParams[] = [];

  public constructor(params: AttachmentDeletionReporterConstructorParams) {
    this.attachmentDeletionLog = params.attachmentDeletionLog;
    this.pluginNoticeComponent = params.pluginNoticeComponent;
    this.shouldShowNotice = params.shouldShowNotice;
    this.showLog = params.showLog;
  }

  /**
   * Registers a note deletion as started. Must be called synchronously at the point the deletion is enqueued.
   */
  public enter(): void {
    this.inFlightCount++;
  }

  /**
   * Registers a note deletion as finished, and shows the notice once nothing is left in flight.
   */
  public exit(): void {
    this.inFlightCount--;
    if (this.inFlightCount > 0) {
      return;
    }

    const deletions = this.unreportedDeletions;
    this.unreportedDeletions = [];
    if (deletions.length > 0 && this.shouldShowNotice()) {
      this.showNotice(deletions);
    }
  }

  /**
   * Remembers what a note deletion deleted, for the log now and for the notice at the last {@link exit}.
   *
   * @param params - The note and its attachments.
   */
  public report(params: AttachmentDeletionReporterReportParams): void {
    if (params.attachmentPaths.length === 0) {
      return;
    }

    this.unreportedDeletions.push(params);
    this.attachmentDeletionLog.add({
      attachmentPaths: params.attachmentPaths,
      deletedAt: Date.now(),
      notePath: params.notePath
    });
  }

  private showNotice(deletions: readonly AttachmentDeletionReporterReportParams[]): void {
    const attachmentPaths = deletions.flatMap((deletion) => deletion.attachmentPaths);
    const [firstDeletion] = deletions;
    const notesText = deletions.length === 1 && firstDeletion ? firstDeletion.notePath : pluralize(deletions.length, 'note');
    const hiddenCount = attachmentPaths.length - MAX_LISTED_ATTACHMENTS;

    const message = createFragment((f) => {
      f.appendText(`Deleted ${pluralize(attachmentPaths.length, 'attachment')} with ${notesText}:`);
      const listEl = f.createEl('ul', { cls: 'advanced-rename-and-delete-handler deleted-attachment-list' });
      for (const attachmentPath of attachmentPaths.slice(0, MAX_LISTED_ATTACHMENTS)) {
        listEl.createEl('li', { text: attachmentPath });
      }
      if (hiddenCount > 0) {
        listEl.createEl('li', { text: `and ${hiddenCount.toLocaleString()} more` });
      }
    });

    this.pluginNoticeComponent.showNotice(message, {
      buttons: hiddenCount > 0 ? [{ onClick: this.showLog, text: 'Show all' }] : [],
      // On its own, so neither the next deletion nor a notice about a kept attachment replaces it unread.
      mode: PluginNoticeMode.Separate
    });
  }
}
