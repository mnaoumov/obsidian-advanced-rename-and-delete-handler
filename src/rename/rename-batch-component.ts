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
 *
 * All of that is in memory, so closing Obsidian within the delay, or while a handler works, used to drop the batch for
 * good. So while a handler has anything to do, each rename is also written down on the device, in a record of its own
 * apart from the one of the link updates: the follow-ups do not depend on `shouldHandleRenames`, and they end at
 * another time. What a load finds there is run once more, as {@link RenameBatchComponent.finishRenames} describes.
 */

import type {
  App,
  TFile
} from 'obsidian';

import { ComponentEx } from '@mnaoumov/obsidian-lib/components/component-ex';
import { ensureMetadataCacheReady } from '@mnaoumov/obsidian-lib/metadata-cache';
import { invokeAsyncSafely } from '@mnaoumov/typescript-lib/async';
import { ensureNonNullable } from '@mnaoumov/typescript-lib/type-guards';

import type { FileRename } from '../interrupted-renames/rename-history.ts';
import type {
  UnfinishedRenamesHold,
  UnfinishedRenamesStore
} from '../interrupted-renames/unfinished-renames-component.ts';
import type { PluginSettingsComponent } from '../settings/plugin-settings-component.ts';

import { RenameHistory } from '../interrupted-renames/rename-history.ts';
import { UnfinishedRenamesComponent } from '../interrupted-renames/unfinished-renames-component.ts';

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
 * batch appears once, from its first path to its last. In the batch of an interrupted session every path it had in
 * between appears too, each with the last path.
 * @param files - The files to look at, when an earlier run handed them back. Not given on the first run.
 * @returns The files the vault was too busy for.
 */
export type RenameBatchHandler = (this: void, renames: ReadonlyMap<string, string>, files?: readonly TFile[]) => Promise<readonly TFile[]>;

interface PendingBatch {
  /**
   * Keeps the record of the batch until its handlers are done.
   */
  readonly hold: UnfinishedRenamesHold;
  readonly renames: Map<string, string>;
}

interface PostponedRun {
  readonly files: readonly TFile[];
  readonly handler: RenameBatchHandler;
  readonly renames: Map<string, string>;
}

interface RenameBatchComponentConstructorParams {
  readonly app: App;
  readonly handlers: readonly RenameBatchHandler[];

  /**
   * Opens the record of the renames whose follow-ups are not done.
   */
  readonly openStore: () => Promise<UnfinishedRenamesStore>;
  readonly pluginSettingsComponent: PluginSettingsComponent;
}

interface RenameBatchComponentRunParams {
  readonly files: readonly TFile[] | undefined;
  readonly handler: RenameBatchHandler;
  readonly renames: ReadonlyMap<string, string>;
}

export class RenameBatchComponent extends ComponentEx {
  private readonly app: App;
  private readonly handlers: readonly RenameBatchHandler[];

  /**
   * Whether the renames an earlier session left are still to be handed on, so {@link renamesSinceLoad} is needed.
   */
  private isLeftoverPending = true;

  private pendingBatch: null | PendingBatch = null;
  private readonly pluginSettingsComponent: PluginSettingsComponent;
  private readonly postponedRuns = new Map<PostponedRun, number>();

  /**
   * The renames the files of an earlier session's batch are followed through.
   */
  private renamesSinceLoad: FileRename[] = [];

  private timeoutId: null | number = null;
  private readonly unfinishedRenamesComponent: UnfinishedRenamesComponent;

  public constructor(params: RenameBatchComponentConstructorParams) {
    super();
    this.app = params.app;
    this.handlers = params.handlers;
    this.pluginSettingsComponent = params.pluginSettingsComponent;
    this.unfinishedRenamesComponent = new UnfinishedRenamesComponent({
      finishRenames: this.finishRenames.bind(this),
      openStore: params.openStore
    });
  }

  public override onload(): void {
    this.registerEvent(this.app.vault.on('rename', (file, oldPath) => {
      this.addRename(oldPath, file.path);
    }));
    this.addChild(this.unfinishedRenamesComponent);
  }

  public override onunload(): void {
    this.clearTimer();
    this.pendingBatch = null;
    for (const timeoutId of this.postponedRuns.values()) {
      window.clearTimeout(timeoutId);
    }
    this.postponedRuns.clear();
  }

  private addRename(oldPath: string, newPath: string): void {
    this.pendingBatch ??= { hold: this.unfinishedRenamesComponent.hold(), renames: new Map() };
    const batch = this.pendingBatch;
    if (this.hasFollowUps()) {
      this.unfinishedRenamesComponent.record({ newPath, oldPath });
    }
    if (this.isLeftoverPending) {
      this.renamesSinceLoad.push({ newPath, oldPath });
    }

    const firstPath = [...batch.renames].find(([, pendingNewPath]) => pendingNewPath === oldPath)?.[0] ?? oldPath;
    batch.renames.set(firstPath, newPath);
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
      this.pendingBatch = null;
      invokeAsyncSafely(async () => {
        await this.runHandlers(batch.renames);
        batch.hold.release();
      });
    }, RENAME_BATCH_DELAY_IN_MILLISECONDS);
  }

  private clearTimer(): void {
    if (this.timeoutId === null) {
      return;
    }

    window.clearTimeout(this.timeoutId);
    this.timeoutId = null;
  }

  /**
   * Runs the handlers over the renames whose follow-ups an earlier session was cut short in.
   *
   * Nothing says how far that session got, so a path may have been rewritten already. That is harmless as long as no
   * old path names a file again. When one does, such as after `b` became `c` and then `a` became `b`, a `b` in a note
   * may be right as it is, so that rename is left out.
   *
   * Settings that cannot be read leave the record for the next load, because nothing says what to do with it.
   *
   * @param leftoverRenames - The renames, oldest first.
   */
  private async finishRenames(leftoverRenames: readonly FileRename[]): Promise<void> {
    let renames: ReadonlyMap<string, string> = new Map();
    try {
      if (leftoverRenames.length > 0) {
        // The handlers read the settings, and find the vault's files and what a path leads to.
        try {
          await this.pluginSettingsComponent.whenLoadedFromFile();
        } catch {
          // Never released. The settings component has reported the failure.
          this.unfinishedRenamesComponent.hold();
          return;
        }
        await new Promise<void>((resolve) => {
          this.app.workspace.onLayoutReady(resolve);
        });
        await ensureMetadataCacheReady(this.app);
        renames = this.getLeftoverBatch(leftoverRenames);
      }
    } finally {
      this.isLeftoverPending = false;
      this.renamesSinceLoad = [];
    }

    if (renames.size > 0 && !this.isUnloaded()) {
      await this.runHandlers(renames);
    }
  }

  private followRenamesSinceLoad(path: string): string {
    let currentPath = path;
    for (const { newPath, oldPath } of this.renamesSinceLoad) {
      if (currentPath === oldPath) {
        currentPath = newPath;
      }
    }
    return currentPath;
  }

  /**
   * Maps every path the renamed files and folders had to where each is now.
   *
   * The paths in between are kept too, unlike in a batch of this session: the earlier one may have rewritten a path to
   * one of them before the next rename.
   *
   * @param leftoverRenames - The renames, oldest first.
   * @returns Old path to new path, without what is gone and without an old path that is taken again. A path that
   * several files left in turn leads to itself, so it is neither rewritten nor taken for a file that only moved with
   * its folder.
   */
  private getLeftoverBatch(leftoverRenames: readonly FileRename[]): ReadonlyMap<string, string> {
    const history = new RenameHistory({
      followLaterRenames: this.followRenamesSinceLoad.bind(this),
      renames: leftoverRenames
    });
    const renames = new Map<string, string>();
    for (const oldPath of history.getOldPaths()) {
      if (history.isAmbiguous(oldPath)) {
        renames.set(oldPath, oldPath);
        continue;
      }
      const currentPath = ensureNonNullable(history.getCurrentPath(oldPath));
      if (this.app.vault.getAbstractFileByPath(currentPath) && !this.app.vault.getAbstractFileByPath(oldPath)) {
        renames.set(oldPath, currentPath);
      }
    }
    return renames;
  }

  /**
   * Whether any handler is turned on, so a rename is worth writing down.
   *
   * @returns Whether one is.
   */
  private hasFollowUps(): boolean {
    const settings = this.pluginSettingsComponent.settings;
    return settings.shouldUpdateBasesReferences
      || settings.shouldUpdateFrontmatterPaths
      || settings.shouldUpdateHtmlLinks
      || settings.shouldWarnAboutPathsInSettings;
  }

  private postpone(run: PostponedRun): void {
    if (this.isUnloaded()) {
      return;
    }

    console.warn('The vault was too busy for a rename follow-up. It will run again over these files.', run.files.map((file) => file.path));
    const hold = this.unfinishedRenamesComponent.hold();
    this.postponedRuns.set(
      run,
      window.setTimeout(() => {
        this.postponedRuns.delete(run);
        // A file deleted meanwhile has nothing left to update.
        const files = run.files.filter((file) => this.app.vault.getAbstractFileByPath(file.path) === file);
        invokeAsyncSafely(async () => {
          await this.run({ ...run, files });
          hold.release();
        });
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

  private async runHandlers(renames: ReadonlyMap<string, string>): Promise<void> {
    for (const handler of this.handlers) {
      if (this.isUnloaded()) {
        // The next load runs all of them, from the record.
        return;
      }
      await this.run({ files: undefined, handler, renames });
    }
  }
}
