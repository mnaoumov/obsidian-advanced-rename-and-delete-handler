/**
 * @file
 *
 * Finishes the link updates of renames that an earlier session was cut short in.
 *
 * The files are at their new paths already, and every link the handler had got to is right. What is left is a link
 * that leads nowhere. So each one is read the way it was before the renames: with a stand-in file registered at every
 * path a renamed file left, Obsidian's own lookup answers which file the link named, from where its note is now and,
 * for a note that was renamed itself, from where the note was. A link that leads anywhere is never touched, because
 * nothing says whether it was updated already. Running this again after it was itself cut short is safe for the same
 * reason.
 *
 * It rewrites links only. An attachment that the handler had not moved to its note's new folder yet stays where it is,
 * and the links to it are made to lead there.
 */

import type { AbortSignalComponent } from '@mnaoumov/obsidian-lib/components/abort-signal-component';
import type { PluginNoticeComponent } from '@mnaoumov/obsidian-lib/components/plugin-notice-component';
import type {
  EditReferencesParams,
  UpdateLinkParams
} from '@mnaoumov/obsidian-lib/link';
import type { ResourceLockComponent } from '@mnaoumov/obsidian-lib/resource-lock';
import type {
  App,
  Reference,
  TFile
} from 'obsidian';

import { getCanvasReferences } from '@mnaoumov/obsidian-lib/canvas';
import {
  getFile,
  getFileOrNull,
  isCanvasFile
} from '@mnaoumov/obsidian-lib/file-system';
import {
  isFileSystemTimeoutError,
  retryOnFileSystemTimeout
} from '@mnaoumov/obsidian-lib/file-system-timeout';
import {
  editReferences,
  splitSubpath,
  updateLink
} from '@mnaoumov/obsidian-lib/link';
import {
  ensureMetadataCacheReady,
  getReferences,
  registerFiles
} from '@mnaoumov/obsidian-lib/metadata-cache';
import { addToQueueAndWait } from '@mnaoumov/obsidian-lib/queue';
import { printError } from '@mnaoumov/typescript-lib/error';
import { normalizeOptionalProperties } from '@mnaoumov/typescript-lib/object-utils';
import { InternalPluginName } from '@obsidian-typings/obsidian-public-latest/implementations';

import type { PostponedLinkUpdatesComponent } from '../rename-delete-handler/postponed-link-updates-component.ts';
import type { RenameJournalCursor } from '../rename-delete-handler/rename-journal.ts';
import type { FileRename } from './rename-history.ts';

import { getLinkIdentityKey } from '../rename-delete-handler/link-identity-key.ts';
import { pluralize } from '../rename-delete-handler/pluralize.ts';
import { RenameHistory } from './rename-history.ts';

interface InterruptedRenameFinisherConstructorParams {
  /**
   * Aborted when the plugin unloads.
   */
  readonly abortSignalComponent: AbortSignalComponent;

  readonly app: App;
  readonly pluginNoticeComponent: PluginNoticeComponent;
  readonly postponedLinkUpdatesComponent: PostponedLinkUpdatesComponent;

  /**
   * Opened when the plugin loaded, so a file renamed since is followed. Disposed of when the work is done.
   */
  readonly renameJournalCursor: RenameJournalCursor;

  readonly resourceLockComponent: null | ResourceLockComponent;
  readonly shouldShowNotice: () => boolean;
  readonly shouldUpdateFileNameAliases: () => boolean | null;
}

interface InterruptedRenameFinisherResolveLinksParams {
  /**
   * Follows the renamed files through the renames made since the plugin loaded.
   */
  readonly cursor: RenameJournalCursor;

  /**
   * The links to look up, by note.
   */
  readonly noteReferences: readonly NoteReferences[];

  /**
   * The renames that were cut short, oldest first.
   */
  readonly renames: readonly FileRename[];
}

interface InterruptedRenameFinisherUpdateNoteLinksParams {
  readonly abortSignal: AbortSignal;

  /**
   * Follows the note and the files it links through the renames made since the links were looked up.
   */
  readonly cursor: RenameJournalCursor;

  readonly initialNotePath: string;
  readonly noteLinks: NoteLinks;
}

/**
 * What a link that leads nowhere named before the renames.
 */
interface LinkTarget {
  /**
   * Where the file is now.
   */
  readonly newTargetPath: string;

  /**
   * The path of its note that the link was written from.
   */
  readonly oldSourcePath: string;

  /**
   * The path the link names.
   */
  readonly oldTargetPath: string;
}

interface NoteLinks {
  readonly linkCount: number;

  /**
   * What each link named, by its text.
   */
  readonly targets: ReadonlyMap<string, LinkTarget>;
}

interface NoteReferences {
  readonly notePath: string;
  readonly references: readonly Reference[];
}

/**
 * Finishes the link updates of interrupted renames, once.
 */
export class InterruptedRenameFinisher {
  private readonly abortSignalComponent: AbortSignalComponent;
  private readonly app: App;
  private readonly pluginNoticeComponent: PluginNoticeComponent;
  private readonly postponedLinkUpdatesComponent: PostponedLinkUpdatesComponent;
  private readonly renameJournalCursor: RenameJournalCursor;
  private readonly resourceLockComponent: null | ResourceLockComponent;
  private readonly shouldShowNotice: () => boolean;
  private readonly shouldUpdateFileNameAliases: () => boolean | null;

  private get abortSignal(): AbortSignal {
    return this.abortSignalComponent.abortSignal;
  }

  public constructor(params: InterruptedRenameFinisherConstructorParams) {
    this.abortSignalComponent = params.abortSignalComponent;
    this.app = params.app;
    this.pluginNoticeComponent = params.pluginNoticeComponent;
    this.postponedLinkUpdatesComponent = params.postponedLinkUpdatesComponent;
    this.renameJournalCursor = params.renameJournalCursor;
    this.resourceLockComponent = params.resourceLockComponent;
    this.shouldShowNotice = params.shouldShowNotice;
    this.shouldUpdateFileNameAliases = params.shouldUpdateFileNameAliases;
  }

  /**
   * Finds the links the renames left behind and rewrites them.
   *
   * @param renames - The renames that were cut short, oldest first.
   */
  public async finish(renames: readonly FileRename[]): Promise<void> {
    try {
      if (renames.length > 0) {
        await this.finishLinks(renames);
      }
    } finally {
      this.renameJournalCursor.dispose();
    }
  }

  private async collectReferences(renames: readonly FileRename[]): Promise<NoteReferences[]> {
    const canvasReferences = new Map<TFile, readonly Reference[]>();
    if (this.app.internalPlugins.getEnabledPluginById(InternalPluginName.Canvas)) {
      for (const file of this.app.vault.getFiles()) {
        if (!isCanvasFile(file)) {
          continue;
        }
        try {
          canvasReferences.set(
            file,
            await retryOnFileSystemTimeout({
              abortSignal: this.abortSignal,
              operationFunction: () => getCanvasReferences(this.app, file),
              operationName: `Read ${file.path}`
            })
          );
        } catch (error) {
          this.abortSignal.throwIfAborted();
          if (isFileSystemTimeoutError(error)) {
            this.postponeCanvas(file, renames);
            continue;
          }
          printError(new Error(`Failed to look for links of an interrupted rename in ${file.path}`, { cause: error }));
        }
      }
    }

    // After the canvases, which are read one by one, so the notes are as they are when the links are looked up.
    const notes = this.app.vault.getMarkdownFiles().map((file): NoteReferences => {
      const cache = this.app.metadataCache.getFileCache(file);
      return { notePath: file.path, references: cache ? getReferences({ cache }) : [] };
    });
    // Their paths are taken only now too, because a canvas can be renamed while the others are read.
    const canvases = [...canvasReferences].map(([file, references]): NoteReferences => ({ notePath: file.path, references }));
    return [...notes, ...canvases];
  }

  private findLinkTarget(linkPath: string, notePath: string, history: RenameHistory): LinkTarget | null {
    for (const sourcePath of [notePath, ...history.getFormerPaths(notePath)]) {
      const target = this.app.metadataCache.getFirstLinkpathDest(linkPath, sourcePath);
      if (!target) {
        continue;
      }
      const newTargetPath = target.deleted ? history.getCurrentPath(target.path) : target.path;
      // A renamed file that is gone since leaves the link as it is: no path would be right.
      return newTargetPath !== null && getFileOrNull({ app: this.app, pathOrFile: newTargetPath })?.deleted === false
        ? { newTargetPath, oldSourcePath: sourcePath, oldTargetPath: target.path }
        : null;
    }
    return null;
  }

  private async finishLinks(renames: readonly FileRename[]): Promise<void> {
    await new Promise<void>((resolve) => {
      this.app.workspace.onLayoutReady(resolve);
    });
    await ensureMetadataCacheReady(this.app);
    this.abortSignal.throwIfAborted();

    const noteReferences = await this.collectReferences(renames);
    this.abortSignal.throwIfAborted();

    const noteLinksMap = this.resolveLinks({ cursor: this.renameJournalCursor, noteReferences, renames });
    // Everything found names paths as of now, so only the renames from here on are followed.
    this.renameJournalCursor.advance();

    let fileCount = 0;
    let linkCount = 0;
    for (const [notePath, noteLinks] of noteLinksMap) {
      if (await this.updateNote(notePath, noteLinks)) {
        fileCount++;
        linkCount += noteLinks.linkCount;
      }
      this.abortSignal.throwIfAborted();
    }

    if (fileCount > 0 && this.shouldShowNotice()) {
      this.pluginNoticeComponent.showNotice(
        `The plugin was stopped before it updated all links to renamed files. Updated the remaining ${pluralize(linkCount, 'link')} in ${pluralize(fileCount, 'file')}.`
      );
    }
  }

  private isDangling(reference: Reference, notePath: string): boolean {
    const { linkPath } = splitSubpath(reference.link);
    return linkPath !== '' && !this.app.metadataCache.getFirstLinkpathDest(linkPath, notePath);
  }

  /**
   * Leaves a canvas that the vault is too busy to read for later. Its links are not known yet, so the later try looks
   * them up as well.
   *
   * @param file - The canvas.
   * @param renames - The renames that were cut short, oldest first.
   */
  private postponeCanvas(file: TFile, renames: readonly FileRename[]): void {
    const cursor = this.renameJournalCursor.fork();
    const noteLinksMap = new Map<string, NoteLinks>();
    this.postponedLinkUpdatesComponent.postpone([{
      dispose: cursor.dispose,
      getNotePath: (): string => file.path,
      update: async (abortSignal): Promise<void> => {
        if (file.deleted) {
          return;
        }
        if (noteLinksMap.size === 0) {
          const references = await getCanvasReferences(this.app, file);
          abortSignal.throwIfAborted();
          for (const [notePath, noteLinks] of this.resolveLinks({ cursor, noteReferences: [{ notePath: file.path, references }], renames })) {
            noteLinksMap.set(notePath, noteLinks);
          }
          cursor.advance();
        }
        for (const [initialNotePath, noteLinks] of noteLinksMap) {
          await this.updateNoteLinks({ abortSignal, cursor, initialNotePath, noteLinks });
        }
      }
    }]);
  }

  /**
   * Looks up what every link that leads nowhere named before the renames.
   *
   * All of it runs at once, with no `await`, so nothing else sees the stand-in files.
   *
   * @param params - The renames and the links.
   * @returns The links to rewrite, by note.
   */
  private resolveLinks(params: InterruptedRenameFinisherResolveLinksParams): Map<string, NoteLinks> {
    const { cursor, noteReferences, renames } = params;
    const danglingReferences = noteReferences
      .map(({ notePath, references }): NoteReferences => ({
        notePath,
        references: references.filter((reference) => this.isDangling(reference, notePath))
      }))
      .filter(({ references }) => references.length > 0);

    const history = new RenameHistory({ followLaterRenames: cursor.resolve, renames });
    const standIns = history.getOldPaths()
      .map((pathOrFile) => getFile({ app: this.app, pathOrFile, shouldIncludeNonExisting: true }));
    using _registration = registerFiles(this.app, standIns);

    const noteLinksMap = new Map<string, NoteLinks>();
    for (const { notePath, references } of danglingReferences) {
      const targets = new Map<string, LinkTarget>();
      let linkCount = 0;
      for (const reference of references) {
        const target = this.findLinkTarget(splitSubpath(reference.link).linkPath, notePath, history);
        if (!target) {
          continue;
        }
        targets.set(getLinkIdentityKey(reference), target);
        linkCount++;
      }
      if (linkCount > 0) {
        noteLinksMap.set(notePath, { linkCount, targets });
      }
    }
    return noteLinksMap;
  }

  /**
   * Rewrites the links of one note, as a job of the queue the renames use, so a rename made meanwhile gets its turn
   * between two notes.
   *
   * @param initialNotePath - The note's path when its links were looked up.
   * @param noteLinks - Its links.
   * @returns Whether the note was rewritten.
   */
  private async updateNote(initialNotePath: string, noteLinks: NoteLinks): Promise<boolean> {
    let isUpdated = false;
    await addToQueueAndWait({
      abortSignal: this.abortSignal,
      operationFunction: async (abortSignal): Promise<void> => {
        try {
          isUpdated = await this.updateNoteLinks({ abortSignal, cursor: this.renameJournalCursor, initialNotePath, noteLinks });
        } catch (error) {
          abortSignal.throwIfAborted();
          if (!isFileSystemTimeoutError(error)) {
            printError(new Error(`Failed to finish the links of an interrupted rename in ${initialNotePath}`, { cause: error }));
            return;
          }

          const cursor = this.renameJournalCursor.fork();
          this.postponedLinkUpdatesComponent.postpone([{
            dispose: cursor.dispose,
            getNotePath: (): string => cursor.resolve(initialNotePath),
            update: async (laterAbortSignal): Promise<void> => {
              await this.updateNoteLinks({ abortSignal: laterAbortSignal, cursor, initialNotePath, noteLinks });
            }
          }]);
        }
      },
      operationName: `Finish an interrupted rename: ${initialNotePath}`
    });
    return isUpdated;
  }

  private async updateNoteLinks(params: InterruptedRenameFinisherUpdateNoteLinksParams): Promise<boolean> {
    const { abortSignal, cursor, initialNotePath, noteLinks } = params;
    const notePath = cursor.resolve(initialNotePath);
    if (!getFileOrNull({ app: this.app, pathOrFile: notePath })) {
      return false;
    }

    await editReferences(normalizeOptionalProperties<EditReferencesParams>({
      abortSignal,
      app: this.app,
      pathOrFile: notePath,
      pluginNoticeComponent: this.pluginNoticeComponent,
      referenceConverter: (reference) => {
        const target = noteLinks.targets.get(getLinkIdentityKey(reference));
        if (!target || !this.isDangling(reference, notePath)) {
          return null;
        }
        return updateLink(normalizeOptionalProperties<UpdateLinkParams>({
          app: this.app,
          newSourcePathOrFile: notePath,
          newTargetPathOrFile: cursor.resolve(target.newTargetPath),
          oldSourcePathOrFile: target.oldSourcePath,
          oldTargetPathOrFile: target.oldTargetPath,
          reference,
          shouldUpdateFileNameAlias: this.shouldUpdateFileNameAliases() ?? undefined
        }));
      },
      resourceLockComponent: this.resourceLockComponent,
      shouldFailOnMissingFile: false
    }));
    return true;
  }
}
