/**
 * @file
 *
 * Gathers the vault's renames into batches, for the follow-ups that run once a rename has settled.
 *
 * One move in the file explorer is many `rename` events: a folder fires one for itself and one for every file and
 * folder under it, and a handled note rename fires more for the attachments it moves. A follow-up that ran per
 * event would rewrite the same note once per moved file and could not see that a note and the image it embeds
 * moved together. So the events are collected until none has arrived for {@link RENAME_BATCH_DELAY_IN_MILLISECONDS},
 * and each handler sees the whole batch once.
 *
 * A handler that finds the vault too busy for some files hands those back, and runs again over them alone a while later,
 * with the same batch, whose files are followed through the renames made since.
 */

import type {
  App,
  TFile
} from 'obsidian';

import { ComponentEx } from '@mnaoumov/obsidian-lib/components/component-ex';
import { invokeAsyncSafely } from '@mnaoumov/typescript-lib/async';

/**
 * How long the vault has to be free of renames before a batch is handed on.
 */
export const RENAME_BATCH_DELAY_IN_MILLISECONDS = 1000;

/**
 * How long the files a handler timed out on wait before it runs over them again.
 */
export const TIMED_OUT_FILES_DELAY_IN_MILLISECONDS = 60_000;

/**
 * A follow-up that runs once per batch of renames.
 *
 * @param renames - Old path to new path, for every file and folder the batch renamed. A path renamed twice in one
 * batch appears once, from its first path to its last.
 * @param files - The files to look at, when an earlier run handed them back. Not given on the first run.
 * @returns The files the vault was too busy for.
 */
export type RenameBatchHandler = (this: void, renames: ReadonlyMap<string, string>, files?: readonly TFile[]) => Promise<readonly TFile[]>;

interface PostponedRun {
  readonly files: readonly TFile[];
  readonly handler: RenameBatchHandler;
  readonly renames: Map<string, string>;
}

interface RenameBatchComponentConstructorParams {
  readonly app: App;
  readonly handlers: readonly RenameBatchHandler[];
}

interface RenameBatchComponentRunParams {
  readonly files: readonly TFile[] | undefined;
  readonly handler: RenameBatchHandler;
  readonly renames: ReadonlyMap<string, string>;
}

export class RenameBatchComponent extends ComponentEx {
  private readonly app: App;
  private readonly handlers: readonly RenameBatchHandler[];
  private pendingRenames = new Map<string, string>();
  private readonly postponedRuns = new Map<PostponedRun, number>();
  private timeoutId: null | number = null;

  public constructor(params: RenameBatchComponentConstructorParams) {
    super();
    this.app = params.app;
    this.handlers = params.handlers;
  }

  public override onload(): void {
    this.registerEvent(this.app.vault.on('rename', (file, oldPath) => {
      this.addRename(oldPath, file.path);
    }));
  }

  public override onunload(): void {
    this.clearTimer();
    this.pendingRenames = new Map();
    for (const timeoutId of this.postponedRuns.values()) {
      window.clearTimeout(timeoutId);
    }
    this.postponedRuns.clear();
  }

  private addRename(oldPath: string, newPath: string): void {
    const firstPath = [...this.pendingRenames].find(([, pendingNewPath]) => pendingNewPath === oldPath)?.[0] ?? oldPath;
    this.pendingRenames.set(firstPath, newPath);
    for (const { renames } of this.postponedRuns.keys()) {
      for (const [batchOldPath, batchNewPath] of renames) {
        if (batchNewPath === oldPath) {
          renames.set(batchOldPath, newPath);
        }
      }
    }
    this.clearTimer();
    this.timeoutId = window.setTimeout(() => {
      this.timeoutId = null;
      invokeAsyncSafely(() => this.flush());
    }, RENAME_BATCH_DELAY_IN_MILLISECONDS);
  }

  private clearTimer(): void {
    if (this.timeoutId === null) {
      return;
    }

    window.clearTimeout(this.timeoutId);
    this.timeoutId = null;
  }

  private async flush(): Promise<void> {
    const renames = this.pendingRenames;
    this.pendingRenames = new Map();
    for (const handler of this.handlers) {
      await this.run({ files: undefined, handler, renames });
    }
  }

  private postpone(run: PostponedRun): void {
    if (this.isUnloaded()) {
      return;
    }

    console.warn('The vault was too busy for a rename follow-up. It will run again over these files.', run.files.map((file) => file.path));
    this.postponedRuns.set(
      run,
      window.setTimeout(() => {
        this.postponedRuns.delete(run);
        // A file deleted meanwhile has nothing left to update.
        const files = run.files.filter((file) => this.app.vault.getAbstractFileByPath(file.path) === file);
        invokeAsyncSafely(() => this.run({ ...run, files }));
      }, TIMED_OUT_FILES_DELAY_IN_MILLISECONDS)
    );
  }

  private async run(params: RenameBatchComponentRunParams): Promise<void> {
    const { files, handler, renames } = params;
    try {
      const timedOutFiles = files ? await handler(renames, files) : await handler(renames);
      if (timedOutFiles.length > 0) {
        this.postpone({ files: timedOutFiles, handler, renames: new Map(renames) });
      }
    } catch (error) {
      console.error('A rename follow-up failed', error);
    }
  }
}
