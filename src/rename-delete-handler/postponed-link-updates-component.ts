/**
 * @file
 *
 * Finishes the link updates of a rename that a busy vault did not let through.
 *
 * Obsidian gives up on a file operation after a while with "File system operation timed out.". The handler retries
 * such an operation for a few seconds; a note that still cannot be read or written keeps links to a path that no
 * longer exists, and nothing would ever fix them, because the rename that broke them is over. So the update is kept
 * here and tried again later, less and less often, until it goes through or the plugin unloads. The renames stay
 * recorded until the last update went through, so what an unload cuts short is finished on the next load. The user is
 * told which notes still hold old links, and can ask for the next try at once.
 */

import type { PluginNoticeComponent } from '@mnaoumov/obsidian-lib/components/plugin-notice-component';

import { ComponentEx } from '@mnaoumov/obsidian-lib/components/component-ex';
import { isFileSystemTimeoutError } from '@mnaoumov/obsidian-lib/file-system-timeout';
import { addToQueueAndWait } from '@mnaoumov/obsidian-lib/queue';
import { filterInPlace } from '@mnaoumov/typescript-lib/array';
import { invokeAsyncSafely } from '@mnaoumov/typescript-lib/async';
import { printError } from '@mnaoumov/typescript-lib/error';

import type {
  UnfinishedRenamesComponent,
  UnfinishedRenamesHold
} from '../interrupted-renames/unfinished-renames-component.ts';

import { pluralize } from './pluralize.ts';

/**
 * How long the first later try waits. Each further one waits twice as long, up to
 * {@link MAX_POSTPONED_LINK_UPDATE_DELAY_IN_MILLISECONDS}.
 */
export const POSTPONED_LINK_UPDATE_DELAY_IN_MILLISECONDS = 60_000;

/**
 * The longest wait between two tries.
 */
export const MAX_POSTPONED_LINK_UPDATE_DELAY_IN_MILLISECONDS = 960_000;

const DELAY_GROWTH_FACTOR = 2;

/**
 * At most this many notes are listed in the notice; the rest are counted.
 */
export const MAX_LISTED_NOTES = 10;

/**
 * One note whose links still have to be updated.
 */
export interface PostponedLinkUpdate {
  /**
   * Releases what the update holds. Called once, when the update is done with.
   */
  readonly dispose: () => void;

  /**
   * Finds the note, which can be renamed while it waits.
   *
   * @returns The note's path now.
   */
  readonly getNotePath: () => string;

  /**
   * Updates the links. It has to be safe to run again after a failure.
   *
   * @param abortSignal - Aborted when the try is given up.
   * @returns A {@link Promise} that rejects with the file system timeout when the vault is still too busy.
   */
  readonly update: (abortSignal: AbortSignal) => Promise<void>;
}

interface PostponedLinkUpdatesComponentConstructorParams {
  readonly pluginNoticeComponent: PluginNoticeComponent;

  /**
   * Remembers the renames the updates belong to, in case Obsidian is closed before they go through.
   */
  readonly unfinishedRenamesComponent: UnfinishedRenamesComponent;
}

type UpdateOutcome = 'failed' | 'timedOut' | 'updated';

/**
 * Keeps the link updates that timed out and tries them again.
 */
export class PostponedLinkUpdatesComponent extends ComponentEx {
  private delayInMilliseconds = POSTPONED_LINK_UPDATE_DELAY_IN_MILLISECONDS;
  private isRunning = false;
  private readonly pluginNoticeComponent: PluginNoticeComponent;
  private timeoutId: null | number = null;
  private readonly unfinishedRenamesComponent: UnfinishedRenamesComponent;
  private unfinishedRenamesHold: null | UnfinishedRenamesHold = null;
  private updates: PostponedLinkUpdate[] = [];

  public constructor(params: PostponedLinkUpdatesComponentConstructorParams) {
    super();
    this.pluginNoticeComponent = params.pluginNoticeComponent;
    this.unfinishedRenamesComponent = params.unfinishedRenamesComponent;
  }

  public override onunload(): void {
    this.clearTimer();
    this.disposeAll();
  }

  /**
   * Keeps updates that timed out, and tells the user which notes they are for.
   *
   * @param updates - The updates to try again later.
   */
  public postpone(updates: readonly PostponedLinkUpdate[]): void {
    if (updates.length === 0) {
      return;
    }

    this.updates.push(...updates);
    this.unfinishedRenamesHold ??= this.unfinishedRenamesComponent.hold();
    if (this.isUnloaded()) {
      this.disposeAll();
      return;
    }

    this.pluginNoticeComponent.showNotice(createMessage([...new Set(this.updates.map((update) => update.getNotePath()))]), {
      buttons: [{
        onClick: (): void => {
          this.retryNow();
        },
        // The updates stay postponed until a try goes through, which replaces this notice.
        shouldHideNotice: false,
        text: 'Try now'
      }],
      isPermanent: true
    });
    this.schedule();
  }

  private clearTimer(): void {
    if (this.timeoutId === null) {
      return;
    }

    window.clearTimeout(this.timeoutId);
    this.timeoutId = null;
  }

  private disposeAll(): void {
    for (const update of this.updates) {
      update.dispose();
    }
    this.updates = [];
  }

  private async retryAll(): Promise<void> {
    let updatedCount = 0;

    // Each update stays in the list until a try settles it, so an unload in the middle finds every one that is left.
    const updates = [...this.updates];
    for (const update of updates) {
      const outcome = await this.runUpdate(update);
      if (this.isUnloaded()) {
        return;
      }

      if (outcome === 'timedOut') {
        continue;
      }

      if (outcome === 'updated') {
        updatedCount++;
      }

      filterInPlace(this.updates, (candidate) => candidate !== update);
      update.dispose();
    }

    if (updatedCount > 0) {
      this.pluginNoticeComponent.showNotice(`The postponed link updates went through in ${pluralize(updatedCount, 'note')}.`);
    }
  }

  private retryNow(): void {
    if (this.isRunning || this.isUnloaded()) {
      return;
    }

    this.clearTimer();
    this.isRunning = true;
    invokeAsyncSafely(async () => {
      try {
        await this.retryAll();
      } finally {
        this.isRunning = false;
      }

      if (this.updates.length === 0) {
        this.unfinishedRenamesHold?.release();
        this.unfinishedRenamesHold = null;
        this.delayInMilliseconds = POSTPONED_LINK_UPDATE_DELAY_IN_MILLISECONDS;
        return;
      }

      this.delayInMilliseconds = Math.min(this.delayInMilliseconds * DELAY_GROWTH_FACTOR, MAX_POSTPONED_LINK_UPDATE_DELAY_IN_MILLISECONDS);
      this.schedule();
    });
  }

  private async runUpdate(update: PostponedLinkUpdate): Promise<UpdateOutcome> {
    const outcomes: UpdateOutcome[] = [];
    await addToQueueAndWait({
      operationFunction: async (abortSignal) => {
        if (this.isUnloaded()) {
          return;
        }

        try {
          await update.update(abortSignal);
          outcomes.push('updated');
        } catch (error) {
          if (isFileSystemTimeoutError(error)) {
            outcomes.push('timedOut');
            return;
          }
          printError(new Error(`Failed to update the links in ${update.getNotePath()}`, { cause: error }));
        }
      },
      operationName: `Update postponed links: ${update.getNotePath()}`
    });
    return outcomes[0] ?? 'failed';
  }

  private schedule(): void {
    if (this.isRunning || this.timeoutId !== null) {
      return;
    }

    this.timeoutId = window.setTimeout(() => {
      this.timeoutId = null;
      this.retryNow();
    }, this.delayInMilliseconds);
  }
}

function createMessage(notePaths: readonly string[]): DocumentFragment {
  return createFragment((f) => {
    f.appendText('The vault is too busy, so the links to renamed files were not updated in these notes. They will be updated later:');
    for (const notePath of notePaths.slice(0, MAX_LISTED_NOTES)) {
      f.createEl('br');
      f.appendText(notePath);
    }

    if (!(notePaths.length > MAX_LISTED_NOTES)) {
      return;
    }

    f.createEl('br');
    f.appendText(`…and ${String(notePaths.length - MAX_LISTED_NOTES)} more.`);
  });
}
