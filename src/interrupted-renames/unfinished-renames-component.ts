/**
 * @file
 *
 * Remembers, across a restart, the renames whose links are still being updated.
 *
 * The rename handler moves through a long queue after a folder rename: every file under it is renamed at once, and the
 * links follow note by note, which takes minutes for a large folder. Everything the queue holds is in memory, so
 * closing Obsidian in the middle left most links on the old folder name, with nothing to find them by later: of 4010
 * links around a folder of 1000 notes, 2994 stayed broken when the window was reloaded 2 s after the rename
 * (2027-01-01).
 *
 * So each rename is written down here while some work still holds the record, and the record is cleared when the last
 * of it is done. A record found on load is a rename that was cut short, and is handed to
 * {@link UnfinishedRenamesComponentConstructorParams.finishRenames}. An unload never clears the record: disabling the
 * plugin cuts the work short just like closing Obsidian does.
 *
 * The follow-ups of a rename, which rewrite paths that are not links, keep a record of their own of the same kind
 * (`RenameBatchComponent`).
 *
 * The record is kept on the device and not in the vault. A synced file would make a second device start on a rename
 * the first one is still working on.
 */

import { ComponentEx } from '@mnaoumov/obsidian-lib/components/component-ex';
import { invokeAsyncSafely } from '@mnaoumov/typescript-lib/async';
import { noopAsync } from '@mnaoumov/typescript-lib/function';

import type { FileRename } from './rename-history.ts';

/**
 * Work that still has links to update. The record of unfinished renames is kept until every hold is released.
 */
export interface UnfinishedRenamesHold {
  /**
   * Says that the work is done. Calling it again does nothing.
   */
  readonly release: () => void;
}

/**
 * Where the record is kept. `LocalDataStore` of `@mnaoumov/obsidian-lib` is one.
 */
export interface UnfinishedRenamesStore {
  /**
   * Deletes every entry.
   */
  readonly clear: () => Promise<void>;

  /**
   * Closes the store, keeping its entries.
   */
  readonly close: () => void;

  /**
   * Reads every entry, in key order.
   */
  readonly entries: () => Promise<[string, unknown][]>;

  /**
   * Writes one entry.
   */
  readonly set: (key: string, value: unknown) => Promise<void>;
}

interface UnfinishedRenamesComponentConstructorParams {
  /**
   * Finishes the renames an earlier session left, oldest first. Called once per load, also when there are none.
   */
  readonly finishRenames: (renames: readonly FileRename[]) => Promise<void>;

  readonly openStore: () => Promise<UnfinishedRenamesStore>;
}

/**
 * Enough digits for the keys to sort in the order they were given out.
 */
const KEY_LENGTH = 16;

/**
 * Keeps the record of renames whose links are still being updated.
 */
export class UnfinishedRenamesComponent extends ComponentEx {
  private readonly finishRenames: (renames: readonly FileRename[]) => Promise<void>;
  private holdCount = 0;

  /**
   * Whether the store can hold entries, so work that wrote none does not clear it.
   */
  private isStoreUsed = false;

  private lastKey = 0;
  private readonly openStore: () => Promise<UnfinishedRenamesStore>;

  /**
   * The renames the next write takes. A folder rename reports every file under it before anything else runs, so they
   * all go into one entry.
   */
  private pendingRenames: FileRename[] | null = null;

  /**
   * `null` until the store is open, and for good when it cannot be opened.
   */
  private store: null | UnfinishedRenamesStore = null;

  /**
   * The store operations, one after another.
   */
  private storeOperations: Promise<void> = noopAsync();

  public constructor(params: UnfinishedRenamesComponentConstructorParams) {
    super();
    this.finishRenames = params.finishRenames;
    this.openStore = params.openStore;
  }

  /**
   * Keeps the record until the hold is released.
   *
   * @returns The hold.
   */
  public hold(): UnfinishedRenamesHold {
    this.holdCount++;
    let isReleased = false;
    return {
      release: (): void => {
        // The work of an unloaded plugin is cut short, not done.
        if (isReleased || this.isUnloaded()) {
          return;
        }
        isReleased = true;
        this.holdCount--;
        if (this.holdCount === 0) {
          this.clear();
        }
      }
    };
  }

  public override onload(): void {
    // Taken before any other hold can be the last one released, so a rename made now does not clear what was left.
    const leftoverHold = this.hold();
    invokeAsyncSafely(async () => {
      const leftoverRenames: FileRename[] = [];
      await this.runStoreOperation(async () => {
        leftoverRenames.push(...(await this.openAndReadLeftoverRenames()));
      });
      if (this.isUnloaded()) {
        return;
      }
      try {
        await this.finishRenames(leftoverRenames);
      } finally {
        leftoverHold.release();
      }
    });
  }

  public override onunload(): void {
    // After the writes already on their way, which the next load needs.
    invokeAsyncSafely(() =>
      this.runStoreOperation(async () => {
        this.store?.close();
        this.store = null;
        await noopAsync();
      })
    );
  }

  /**
   * Writes a rename down, if some work holds the record. The write is not waited for: it takes milliseconds, and a
   * store that hangs must not hold a rename up.
   *
   * @param rename - The rename.
   */
  public record(rename: FileRename): void {
    if (this.holdCount === 0) {
      return;
    }

    if (this.pendingRenames) {
      this.pendingRenames.push(rename);
      return;
    }

    const renames = [rename];
    this.pendingRenames = renames;
    invokeAsyncSafely(() =>
      this.runStoreOperation(async () => {
        if (this.pendingRenames !== renames) {
          // The work was done before the write got its turn.
          return;
        }
        this.pendingRenames = null;
        this.lastKey++;
        this.isStoreUsed = true;
        await this.store?.set(String(this.lastKey).padStart(KEY_LENGTH, '0'), renames);
      })
    );
  }

  private clear(): void {
    this.pendingRenames = null;
    invokeAsyncSafely(() =>
      this.runStoreOperation(async () => {
        if (!this.isStoreUsed) {
          return;
        }
        this.isStoreUsed = false;
        await this.store?.clear();
      })
    );
  }

  private async openAndReadLeftoverRenames(): Promise<FileRename[]> {
    this.store = await this.openStore();
    const entries = await this.store.entries();
    const lastEntry = entries.at(-1);
    if (!lastEntry) {
      return [];
    }

    this.isStoreUsed = true;
    this.lastKey = Number(lastEntry[0]);
    return entries.flatMap(([, renames]) => renames as FileRename[]);
  }

  /**
   * Runs a store operation after the ones before it. A store that fails costs only the record, never a rename.
   *
   * @param operation - The operation.
   */
  private async runStoreOperation(operation: () => Promise<void>): Promise<void> {
    this.storeOperations = this.storeOperations.then(operation).catch((error: unknown) => {
      console.warn('The record of renames whose links or paths are still being updated is not available. A rename that Obsidian is closed in the middle of will not be finished.', error);
    });
    await this.storeOperations;
  }
}
