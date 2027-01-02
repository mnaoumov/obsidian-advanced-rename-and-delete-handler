/**
 * @file
 *
 * Contains utility functions for handling rename and delete events in Obsidian.
 */

import type { AbortSignalComponent } from '@mnaoumov/obsidian-lib/components/abort-signal-component';
import type { PluginNoticeComponent } from '@mnaoumov/obsidian-lib/components/plugin-notice-component';
import type {
  BacklinkConversionParams,
  EditBacklinksSnapshotParams,
  EditReferencesParams,
  UpdateLinkParams
} from '@mnaoumov/obsidian-lib/link';
import type { LinkUpdateProgressReporter } from '@mnaoumov/obsidian-lib/link-update-progress';
import type { ResourceLockComponent } from '@mnaoumov/obsidian-lib/resource-lock';
import type { RescueStillUsedFileParams } from '@mnaoumov/obsidian-lib/vault-delete';
import type {
  LinkUpdate,
  LinkUpdatesHandler
} from '@obsidian-typings/obsidian-public-latest';
import type {
  App,
  CachedMetadata,
  FrontmatterLinkCache,
  Reference,
  ReferenceCache,
  TAbstractFile,
  TFile,
  TFolder
} from 'obsidian';

import {
  AttachmentPathContext,
  getAttachmentFilePath,
  getAttachmentFolderPath,
  hasOwnAttachmentFolder
} from '@mnaoumov/obsidian-lib/attachment-path';
import { rebasePathOntoFolder } from '@mnaoumov/obsidian-lib/attachment-unit-folder';
import { iterateReferencesAffectedByRename } from '@mnaoumov/obsidian-lib/backlink-index';
import { getCanvasReferences } from '@mnaoumov/obsidian-lib/canvas';
import { ComponentEx } from '@mnaoumov/obsidian-lib/components/component-ex';
import { MonkeyAroundComponent } from '@mnaoumov/obsidian-lib/components/monkey-around-component';
import { LocalDataStore } from '@mnaoumov/obsidian-lib/data-stores/local-data-store';
import { waitForPendingLinkUpdates } from '@mnaoumov/obsidian-lib/file-manager';
import {
  getFile,
  getFileOrNull,
  getFolderOrNull,
  isCanvasFile,
  isFile,
  isFolder,
  isMarkdownFile,
  isNote
} from '@mnaoumov/obsidian-lib/file-system';
import {
  FILE_SYSTEM_TIMEOUT_MESSAGE,
  isFileSystemTimeoutError,
  retryOnFileSystemTimeout
} from '@mnaoumov/obsidian-lib/file-system-timeout';
import {
  buildBacklinksSnapshot,
  editBacklinksSnapshot,
  editReferences,
  editReferencesInContent,
  extractReferenceFile,
  splitSubpath,
  updateLink
} from '@mnaoumov/obsidian-lib/link';
import {
  getBacklinksForFileOrPath,
  getBacklinksForFileSafe,
  getReferences,
  registerFileCacheForNonExistingFile,
  registerFiles
} from '@mnaoumov/obsidian-lib/metadata-cache';
import { getObsidianLibState } from '@mnaoumov/obsidian-lib/obsidian-lib-state';
import {
  addToQueue,
  flushQueue
} from '@mnaoumov/obsidian-lib/queue';
import {
  isCanvasFileNodeReference,
  isCanvasTextNodeReference
} from '@mnaoumov/obsidian-lib/reference';
import { isResourceLockedForPathByAncestor } from '@mnaoumov/obsidian-lib/resource-lock';
import {
  cleanupEmptyFolders,
  createFolderSafe,
  EmptyFolderBehavior,
  getSafeRenamePath,
  isChildOrSelf,
  renameSafe,
  trashSafe
} from '@mnaoumov/obsidian-lib/vault';
import { deleteIfNotUsed } from '@mnaoumov/obsidian-lib/vault-delete';
import { getLibDebugger } from '@mnaoumov/typescript-lib/debug';
import { printError } from '@mnaoumov/typescript-lib/error';
import {
  noop,
  noopAsync
} from '@mnaoumov/typescript-lib/function';
import {
  normalizeOptionalProperties,
  toJson
} from '@mnaoumov/typescript-lib/object-utils';
import {
  basename,
  dirname,
  extname,
  join,
  relative
} from '@mnaoumov/typescript-lib/path';
/* v8 ignore start -- Deeply coupled to Obsidian runtime; requires running vault for meaningful testing. */
import {
  getDataAdapterEx,
  InternalPluginName
} from '@obsidian-typings/obsidian-public-latest/implementations';
import {
  FileManager,
  FileView,
  Vault
} from 'obsidian';

import type { AttachmentDeletionReporter } from '../attachment-deletion/attachment-deletion-reporter.ts';
import type { UnfinishedRenamesStore } from '../interrupted-renames/unfinished-renames-component.ts';
import type { UnitFolderMove } from '../rescue/unit-folder-rescue.ts';
import type { PostponedLinkUpdate } from './postponed-link-updates-component.ts';
import type { RenameJournalCursor } from './rename-journal.ts';

import { isInsideAttachmentFolder } from '../attachment-deletion/attachment-folder-scope.ts';
import { PendingAttachmentDeletion } from '../attachment-deletion/pending-attachment-deletion.ts';
import { InterruptedRenameFinisher } from '../interrupted-renames/interrupted-rename-finisher.ts';
import { UnfinishedRenamesComponent } from '../interrupted-renames/unfinished-renames-component.ts';
import { RescueDecisionScope } from '../rescue/rescue-decision-scope.ts';
import { planUnitFolderMove } from '../rescue/unit-folder-rescue.ts';
import { UserDeletionTracker } from '../user-deletion/user-deletion-tracker.ts';
import { getLinkIdentityKey } from './link-identity-key.ts';
import { takeOverLinkUpdates } from './link-update-filter.ts';
import { getPatchTarget } from './patch-target.ts';
import { pluralize } from './pluralize.ts';
import { PostponedLinkUpdatesComponent } from './postponed-link-updates-component.ts';
import {
  mergeMissingEntries,
  RenameJournal
} from './rename-journal.ts';

/**
 * Parameters for {@link RenameDeleteHandlerSettings.getRescuePath}.
 */
export interface GetRescuePathParams {
  /**
   * The path of the attachment that is about to be stranded.
   */
  readonly attachmentPath: string;

  /**
   * The questions this deletion has already put to the user, and their answers.
   *
   * A consumer that asks the user anything must ask THROUGH this, because a folder deletion calls this
   * hook more than once for the same attachment and the calls overlap in time — see
   * {@link RescueDecisionScope}.
   */
  readonly rescueDecisionScope: RescueDecisionScope;

  /**
   * The paths of the notes that still reference the attachment once the deletion is done. Never empty.
   */
  readonly survivingNotePaths: readonly string[];
}

/**
 * Settings for the rename/delete handler.
 */
export interface RenameDeleteHandlerSettings {
  /**
   * A behavior of the rename/delete handler when deleting empty folders.
   */
  readonly emptyFolderBehavior: EmptyFolderBehavior;

  /**
   * Where to move an attachment that a deletion would otherwise strand — one that survives because another
   * note still references it, but is left sitting in a folder whose owning note is gone.
   *
   * Deciding the destination is the plugin's attachment-path policy, which is why the handler asks rather
   * than guesses. Returning `null` — or not implementing this at all — keeps the attachment where it is,
   * which is the behavior every consumer had before this member existed.
   */
  readonly getRescuePath?: (params: GetRescuePathParams) => Promise<null | RescueDestination>;

  /**
   * Whether the path is a note.
   */
  readonly isNote: (path: string) => boolean;

  /**
   * Whether to ignore the path. `isFolder` says the path is a folder, which only a folder-only glob (one ending in `/`) reads.
   */
  readonly isPathIgnored: (path: string, isFolder?: boolean) => boolean;

  /**
   * Decides which of the files a note deletion would delete actually go, such as by asking the user.
   *
   * When present, the handler collects every file it would delete for the note, calls this once, deletes only
   * the paths it returns and then cleans up the folders left empty. When absent, files are deleted as they are
   * found.
   */
  readonly selectAttachmentsToDelete?: (params: SelectAttachmentsToDeleteParams) => Promise<readonly string[]>;

  /**
   * Whether to delete conflicting attachments.
   */
  readonly shouldDeleteConflictingAttachments: boolean;

  /**
   * Whether {@link emptyFolderBehavior} also applies to the folder a deleted note leaves empty. When off, only
   * the folders of the attachments the deletion removed are candidates.
   */
  readonly shouldDeleteEmptyNoteFolders: boolean;

  /**
   * Whether a deleted note's linked files are deleted only when they lie inside its attachment folder.
   */
  readonly shouldDeleteOnlyAttachmentsInAttachmentFolder: boolean;

  /**
   * Whether to handle deletions.
   */
  readonly shouldHandleDeletions: boolean;

  /**
   * Whether to handle renames.
   */
  readonly shouldHandleRenames: boolean;

  /**
   * Whether to rename attachment files when a note is renamed.
   */
  readonly shouldRenameAttachmentFiles: boolean;

  /**
   * Whether to rename attachment folder when a note is renamed.
   */
  readonly shouldRenameAttachmentFolder: boolean;

  /**
   * Whether to show the `Updated N links in M files.` notice after a rename updated links. Absent means shown.
   */
  readonly shouldShowLinkUpdateNotice: boolean;

  /**
   * Whether to update file name aliases when a note is renamed.
   */
  readonly shouldUpdateFileNameAliases: boolean;
}

/**
 * Where a stranded attachment belongs, as answered by {@link RenameDeleteHandlerSettings.getRescuePath}.
 */
export interface RescueDestination {
  /**
   * The path the attachment itself belongs at, when it travels alone.
   */
  readonly attachmentPath: string;

  /**
   * The folder the attachment has to travel inside, because the consuming plugin's user designated it as
   * an attachment unit — a `_files` tree, a drawing's sidecar folder. `null` when the attachment travels
   * alone, which is the answer a vault with no attachment-location plugin installed always gets.
   *
   * Moving the lone file out of such a folder tears the unit apart, so the folder is what the handler
   * moves; {@link RescueDestination.attachmentPath} still says where inside it the attachment lands.
   */
  readonly unitFolderPath: null | string;
}

/**
 * Parameters for {@link RenameDeleteHandlerSettings.selectAttachmentsToDelete}.
 */
export interface SelectAttachmentsToDeleteParams {
  /**
   * The files the deletion would delete, in the order they were found.
   */
  readonly attachmentPaths: readonly string[];

  /**
   * The note whose deletion is deleting them.
   */
  readonly deletedNotePath: string;
}

interface BatchOperationFailure {
  readonly error: unknown;
}

interface DeleteHandlerConstructorParams {
  readonly abortSignal: AbortSignal;
  readonly app: App;
  readonly attachmentDeletionReporter: AttachmentDeletionReporter;
  readonly deletedMetadataCacheMap: Map<string, CachedMetadata>;
  readonly file: TAbstractFile;
  readonly isUserDeletion: boolean;
  readonly pluginNoticeComponent: PluginNoticeComponent;
  readonly rescueDecisionScope: RescueDecisionScope;
  readonly settingsManager: SettingsManager;
}

interface DeleteProtectionPatchComponentConstructorParams {
  readonly app: App;
  readonly attachmentDeletionReporter: AttachmentDeletionReporter;
  readonly pluginNoticeComponent: PluginNoticeComponent;
  readonly rescueDecisionScope: RescueDecisionScope;
  readonly settingsManager: SettingsManager;
  readonly userDeletionTracker: UserDeletionTracker;
}

interface DidRescueStillUsedAttachmentParams {
  readonly app: App;
  readonly pluginNoticeComponent: PluginNoticeComponent;
  readonly rescueDecisionScope: RescueDecisionScope;
  readonly rescueParams: RescueStillUsedFileParams;
  readonly rootFolderPath: string;
  readonly settingsManager: SettingsManager;
}

interface EditRenameBacklinksOrPostponeParams extends EditRenameBacklinksParams {
  readonly postponedLinkUpdatesComponent: PostponedLinkUpdatesComponent;
  readonly renameJournal: RenameJournal;
}

interface EditRenameBacklinksParams {
  readonly abortSignal: AbortSignal;
  readonly app: App;
  readonly getNewTargetPath: (oldTargetPath: string) => string;
  readonly linkUpdateProgressReporter: LinkUpdateProgressReporter | null;
  readonly pluginNoticeComponent: PluginNoticeComponent;
  readonly resourceLockComponent: null | ResourceLockComponent;
  readonly shouldUpdateFileNameAliases: boolean | undefined;
  readonly snapshot: Map<string, Map<string, string>>;
}

interface FileManagerRunAsyncLinkUpdatePatchComponentConstructorParams {
  readonly app: App;
  readonly fileManager: FileManager;
  readonly settingsManager: SettingsManager;
}

interface FindSurvivingNotePathsParams {
  readonly app: App;
  readonly deletedNotePaths: Iterable<string>;
  readonly file: TFile;
}

interface HandledRenameKey {
  readonly newPath: string;
  readonly oldPath: string;
}

interface InterruptedRename {
  readonly combinedBacklinksMap: Map<string, Map<string, string>>;
  readonly oldPath: string;
}

interface MetadataDeletedHandlerConstructorParams {
  readonly deletedMetadataCacheMap: Map<string, CachedMetadata>;
  readonly file: TAbstractFile;
  readonly previousCache: CachedMetadata | null;
  readonly settingsManager: SettingsManager;
}

interface MoveUnitFolderParams {
  readonly app: App;
  readonly attachmentPath: string;
  readonly unitFolderMove: UnitFolderMove;
}

interface PendingRename {
  readonly file: TFile;
  readonly newPath: string;
}

interface RenameDeleteHandlerComponentConstructorParams {
  readonly abortSignalComponent: AbortSignalComponent;
  readonly app: App;
  readonly attachmentDeletionReporter: AttachmentDeletionReporter;
  readonly linkUpdateProgressReporter?: LinkUpdateProgressReporter;

  /**
   * Names the plugin's own device-local storage.
   */
  readonly pluginId: string;

  readonly pluginNoticeComponent: PluginNoticeComponent;
  readonly resourceLockComponent: null | ResourceLockComponent;
  readonly settingsBuilder: (this: void) => Partial<RenameDeleteHandlerSettings>;
}

interface RenameDeleteHandlerComponentRewriteMovedReferencesParams {
  readonly getNewTargetPath: (oldTargetPath: string) => string;
  readonly getOldTargetPath: (reference: Reference) => null | string;
  readonly newSourcePath: string;
  readonly oldSourcePath: string;
}

interface RenameHandlerConstructorParams {
  readonly abortSignal: AbortSignal;
  readonly app: App;
  readonly backlinkBatch: BacklinkBatch | null;
  readonly handledRenames: HandledRenames;
  readonly interruptedCombinedBacklinksMap?: Map<string, Map<string, string>>;
  readonly interruptedRenamesMap: Map<string, InterruptedRename[]>;
  readonly linkUpdateProgressReporter: LinkUpdateProgressReporter | null;
  readonly newPath: string;
  readonly oldCache: CachedMetadata | null;
  readonly oldPath: string;
  readonly oldPathBacklinksMap: Map<string, Reference[]>;
  readonly pluginNoticeComponent: PluginNoticeComponent;
  readonly postponedLinkUpdatesComponent: PostponedLinkUpdatesComponent;
  readonly renameJournal: RenameJournal;
  readonly renameJournalCursor: RenameJournalCursor;
  readonly renameOriginCursor: RenameJournalCursor;
  readonly resourceLockComponent: null | ResourceLockComponent;
  readonly settingsManager: SettingsManager;
}

interface RenameMapConstructorParams {
  readonly abortSignal: AbortSignal;
  readonly app: App;
  readonly newPath: string;
  readonly oldCache: CachedMetadata | null;
  readonly oldPath: string;
  readonly renameOriginCursor: RenameJournalCursor;
  readonly settingsManager: SettingsManager;
}

interface RenameMapInitBacklinksMapParams {
  /**
   * The combined backlinks map, keyed by new backlink path, accumulating link-JSON to source-path mappings.
   */
  readonly combinedBacklinksMap: Map<string, Map<string, string>>;

  /**
   * The path whose backlinks are being recorded.
   */
  readonly path: string;

  /**
   * The backlinks map for a single file, keyed by backlink path.
   */
  readonly singleBacklinksMap: Map<string, Reference[]>;
}

interface RescueStillUsedUnitFoldersParams {
  readonly app: App;
  readonly deletedNotePaths: Iterable<string>;
  readonly pluginNoticeComponent: PluginNoticeComponent;
  readonly rescueDecisionScope: RescueDecisionScope;
  readonly rootFolder: TFolder;
  readonly settingsManager: SettingsManager;
  readonly shouldProtectIfStillUsed?: (this: void, file: TFile) => boolean;
}

interface UpdateOwnReferencesParams {
  readonly abortSignal: AbortSignal;

  /**
   * Finds the file a reference of the note named when the note was renamed.
   */
  readonly getTargetFile: (reference: Reference) => null | TFile;

  /**
   * Where the note is now.
   */
  readonly notePath: string;
}

/**
 * The backlink rewrites of a batch of renames, held back so that each linking note is rewritten once, after the
 * whole batch, instead of once per renamed file it links to. See {@link RenameDeleteHandlerComponent.runInBatch}.
 *
 * Every rename in the batch still moves its file and its attachments, and still rewrites the moved note's own
 * links, at once. Only the rewrites of OTHER notes' links wait. Until the flush those links point at paths that
 * no longer exist. The batch holds the record of unfinished renames, so the next load finishes one that is cut short.
 */
class BacklinkBatch {
  private readonly forwardPaths = new Map<string, string>();
  /**
   * Each file renamed during the batch, by its current path, with the path it had before the batch.
   */
  private readonly originalPaths = new Map<string, string>();
  private readonly snapshot = new Map<string, Map<string, string>>();

  /**
   * Holds back one rename's backlink snapshot: for each linking note, the link keys and the path each link
   * pointed at.
   *
   * @param combinedBacklinksMap - The snapshot {@link RenameHandler} would otherwise rewrite at once.
   */
  public add(combinedBacklinksMap: Map<string, Map<string, string>>): void {
    for (const [backlinkPath, linkKeyToPathMap] of combinedBacklinksMap) {
      let merged = this.snapshot.get(backlinkPath);
      if (!merged) {
        merged = new Map<string, string>();
        this.snapshot.set(backlinkPath, merged);
      }
      for (const [linkKey, oldTargetPath] of linkKeyToPathMap) {
        if (!merged.has(linkKey)) {
          merged.set(linkKey, oldTargetPath);
        }
      }
    }
  }

  /**
   * The files renamed during the batch.
   *
   * @returns Each one's current path and the path it had before the batch.
   */
  public getRenamedFiles(): MapIterator<[string, string]> {
    return this.originalPaths.entries();
  }

  /**
   * The held-back snapshot, its linking notes moved to where they are now.
   *
   * @returns The snapshot to rewrite.
   */
  public getResolvedSnapshot(): Map<string, Map<string, string>> {
    const resolved = new Map<string, Map<string, string>>();
    for (const [backlinkPath, linkKeyToPathMap] of this.snapshot) {
      const currentPath = this.resolve(backlinkPath);
      const merged = resolved.get(currentPath);
      if (!merged) {
        resolved.set(currentPath, linkKeyToPathMap);
        continue;
      }
      for (const [linkKey, oldTargetPath] of linkKeyToPathMap) {
        if (!merged.has(linkKey)) {
          merged.set(linkKey, oldTargetPath);
        }
      }
    }
    return resolved;
  }

  /**
   * Records a rename made during the batch, so that a path recorded before it can be followed to where the file
   * is now.
   *
   * @param oldPath - The path the file had.
   * @param newPath - The path it has now.
   */
  public recordRename(oldPath: string, newPath: string): void {
    this.forwardPaths.set(oldPath, newPath);
    const originalPath = this.originalPaths.get(oldPath) ?? oldPath;
    this.originalPaths.delete(oldPath);
    this.originalPaths.set(newPath, originalPath);
  }

  /**
   * Follows a path through the renames recorded during the batch. A path that a batch frees and then reuses for
   * another file would be followed wrongly; a batch must not do that.
   *
   * @param path - A path a file had at some point during the batch.
   * @returns The path that file has now.
   */
  public resolve(path: string): string {
    let current = path;
    const seen = new Set<string>();
    for (let next = this.forwardPaths.get(current); next !== undefined && !seen.has(next); next = this.forwardPaths.get(current)) {
      seen.add(current);
      current = next;
    }
    return current;
  }
}
class DeleteHandler {
  private readonly abortSignal: AbortSignal;
  private readonly app: App;
  private readonly attachmentDeletionReporter: AttachmentDeletionReporter;
  private readonly deletedAttachmentPaths: string[] = [];
  private readonly deletedMetadataCacheMap: Map<string, CachedMetadata>;
  private readonly file: TAbstractFile;
  private readonly isUserDeletion: boolean;
  private readonly pluginNoticeComponent: PluginNoticeComponent;
  private readonly rescueDecisionScope: RescueDecisionScope;
  private readonly settingsManager: SettingsManager;

  public constructor(params: DeleteHandlerConstructorParams) {
    this.app = params.app;
    this.attachmentDeletionReporter = params.attachmentDeletionReporter;
    this.file = params.file;
    this.isUserDeletion = params.isUserDeletion;
    this.abortSignal = params.abortSignal;
    this.pluginNoticeComponent = params.pluginNoticeComponent;
    this.rescueDecisionScope = params.rescueDecisionScope;
    this.settingsManager = params.settingsManager;
    this.deletedMetadataCacheMap = params.deletedMetadataCacheMap;
  }

  public async handle(): Promise<void> {
    try {
      await this.cleanUp();
    } finally {
      // Also after a failure or an abort, because the files deleted before it are gone all the same.
      this.attachmentDeletionReporter.report({ attachmentPaths: this.deletedAttachmentPaths, notePath: this.file.path });
    }
  }

  private async cleanUp(): Promise<void> {
    this.abortSignal.throwIfAborted();
    getLibDebugger('RenameDeleteHandler:handleDelete')(`Handle Delete ${this.file.path}`);
    if (!isNote(this.file)) {
      return;
    }

    /*
     * A sync that moves a note on this device deletes the old one, and nothing in the event says so. Cleaning up
     * after it deleted the attachments of a note that still exists (issue #20). See `UserDeletionTracker`.
     */
    if (!this.isUserDeletion) {
      this.deletedMetadataCacheMap.delete(this.file.path);
      getLibDebugger('RenameDeleteHandler:handleDelete')(
        `Skipping delete handler of ${this.file.path} as the user did not delete it in Obsidian on this device.`
      );
      return;
    }

    if (await checkExistsOnDisk(this.app, this.file.path)) {
      getLibDebugger('RenameDeleteHandler:handleDelete')(
        `Skipping delete handler of ${this.file.path} as the file still exists on disk (index-only removal, not a real deletion).`
      );
      return;
    }

    const settings = this.settingsManager.getSettings();

    if (settings.isPathIgnored?.(this.file.path, isFolder(this.file))) {
      getLibDebugger('RenameDeleteHandler:handleDelete')(`Skipping delete handler of ${this.file.path} as the path is ignored.`);
      return;
    }

    /*
     * The note's own folder is a candidate only on request: it is usually a folder the user made to file notes in,
     * which Obsidian never deletes with its last note either. A move already leaves a note's old folder alone.
     */
    const parentFolderPaths = new Set<string>(settings.shouldDeleteEmptyNoteFolders ? [dirname(this.file.path)] : []);

    /*
     * With a selector (issue #16), nothing is deleted as it is found: `deleteIfNotUsed` hands every file it would
     * delete to this collector instead, and the selector decides at the end, in one question for the whole note.
     */
    const pendingDeletion = settings.shouldHandleDeletions && settings.selectAttachmentsToDelete
      ? new PendingAttachmentDeletion(settings.selectAttachmentsToDelete)
      : null;
    const deleteAbstractFile = pendingDeletion
      ? (abstractFile: TAbstractFile): Promise<void> => {
        pendingDeletion.add(abstractFile);
        return noopAsync();
      }
      : this.deleteAndRecord.bind(this);

    if (settings.shouldHandleDeletions) {
      await this.deleteLinkedAttachments(settings, deleteAbstractFile, parentFolderPaths);
    }

    parentFolderPaths.delete('');
    await cleanupEmptyFolders({
      app: this.app,
      emptyFolderBehavior: settings.emptyFolderBehavior ?? EmptyFolderBehavior.Keep,
      folderPaths: [...parentFolderPaths]
    });
    this.abortSignal.throwIfAborted();

    if (!settings.shouldHandleDeletions) {
      return;
    }

    const walkedFolderPath = await this.deleteOwnAttachmentFolder(settings, deleteAbstractFile);

    if (!pendingDeletion) {
      return;
    }

    await pendingDeletion.apply({
      app: this.app,
      deletedNotePath: this.file.path,
      emptyFolderBehavior: settings.emptyFolderBehavior ?? EmptyFolderBehavior.Keep,
      onFileDeleted: (path) => {
        this.deletedAttachmentPaths.push(path);
      },
      walkedFolderPath
    });
    this.abortSignal.throwIfAborted();
  }

  /**
   * Deletes a file or folder the way `deleteIfNotUsed` does by default, and records a file that is gone.
   *
   * @param abstractFile - The file or folder.
   * @returns A {@link Promise} that resolves when the deletion was tried.
   */
  private async deleteAndRecord(abstractFile: TAbstractFile): Promise<void> {
    const path = abstractFile.path;
    if (await trashSafe(this.app, abstractFile) && isFile(abstractFile)) {
      this.deletedAttachmentPaths.push(path);
    }
  }

  /**
   * Deletes the files the deleted note referenced that nothing else references.
   *
   * @param settings - The handler settings.
   * @param deleteAbstractFile - Collects a file for a pending deletion, or deletes it as it is found.
   * @param parentFolderPaths - Collects the folders the deleted files sat in, for the empty-folder cleanup.
   * @returns A {@link Promise} that resolves when every referenced file was considered.
   */
  private async deleteLinkedAttachments(
    settings: Partial<RenameDeleteHandlerSettings>,
    deleteAbstractFile: (abstractFile: TAbstractFile) => Promise<void>,
    parentFolderPaths: Set<string>
  ): Promise<void> {
    const cache = this.deletedMetadataCacheMap.get(this.file.path);
    this.deletedMetadataCacheMap.delete(this.file.path);
    if (!cache) {
      return;
    }

    const links = getReferences({ cache });
    const scopeFolderPath = settings.shouldDeleteOnlyAttachmentsInAttachmentFolder
      ? await getAttachmentFolderPath({
        app: this.app,
        context: AttachmentPathContext.DeleteNote,
        notePathOrFile: this.file.path
      })
      : null;

    for (const reference of links) {
      const attachmentFile = extractReferenceFile({ app: this.app, reference, sourcePathOrFile: this.file.path });
      if (!attachmentFile || this.settingsManager.isNoteEx(attachmentFile.path)) {
        continue;
      }

      if (scopeFolderPath !== null && !isInsideAttachmentFolder(attachmentFile.path, scopeFolderPath)) {
        getLibDebugger('RenameDeleteHandler:handleDelete')(
          `Keeping ${attachmentFile.path}: it lies outside the attachment folder ${scopeFolderPath} of ${this.file.path}.`
        );
        continue;
      }

      parentFolderPaths.add(attachmentFile.parent?.path ?? '');
      await deleteIfNotUsed(normalizeOptionalProperties<Parameters<typeof deleteIfNotUsed>[0]>({
        app: this.app,
        deleteAbstractFile,
        deletedNotePath: this.file.path,
        pathOrFile: attachmentFile,
        pluginNoticeComponent: this.pluginNoticeComponent,
        /*
         * The vault root as the walked folder, because nothing is being walked: this deletes ONE named
         * attachment, so there is no folder whose deletion a unit-folder move could enlarge.
         */
        rescueStillUsedFile: this.rescueStillUsedFile.bind(this, ''),
        shouldDeleteEmptyFolders: settings.emptyFolderBehavior !== EmptyFolderBehavior.Keep
      }));
      this.abortSignal.throwIfAborted();
    }
  }

  /**
   * Walks the deleted note's own attachment folder, deleting what nothing else references.
   *
   * @param settings - The handler settings.
   * @param deleteAbstractFile - Collects a file for a pending deletion, or deletes it as it is found.
   * @returns A {@link Promise} that resolves to the folder walked, or `null` when the note has no folder of its own.
   */
  private async deleteOwnAttachmentFolder(
    settings: Partial<RenameDeleteHandlerSettings>,
    deleteAbstractFile: (abstractFile: TAbstractFile) => Promise<void>
  ): Promise<null | string> {
    const attachmentFolderPath = await getAttachmentFolderPath({
      app: this.app,
      context: AttachmentPathContext.DeleteNote,
      notePathOrFile: this.file.path
    });
    const attachmentFolder = getFolderOrNull({ app: this.app, pathOrFolder: attachmentFolderPath });

    if (
      !attachmentFolder || !await hasOwnAttachmentFolder({
        app: this.app,
        context: AttachmentPathContext.DeleteNote,
        path: this.file.path
      })
    ) {
      return null;
    }

    this.abortSignal.throwIfAborted();

    /*
     * Before the walk, never during it — see `rescueStillUsedUnitFolders`.
     */
    await rescueStillUsedUnitFolders({
      app: this.app,
      deletedNotePaths: [this.file.path],
      pluginNoticeComponent: this.pluginNoticeComponent,
      rescueDecisionScope: this.rescueDecisionScope,
      rootFolder: attachmentFolder,
      settingsManager: this.settingsManager
    });
    this.abortSignal.throwIfAborted();

    await deleteIfNotUsed(normalizeOptionalProperties<Parameters<typeof deleteIfNotUsed>[0]>({
      app: this.app,
      deleteAbstractFile,
      deletedNotePath: this.file.path,
      pathOrFile: attachmentFolder,
      pluginNoticeComponent: this.pluginNoticeComponent,
      rescueStillUsedFile: this.rescueStillUsedFile.bind(this, attachmentFolder.path),
      shouldDeleteEmptyFolders: settings.emptyFolderBehavior !== EmptyFolderBehavior.Keep
    }));
    this.abortSignal.throwIfAborted();
    return attachmentFolder.path;
  }

  private rescueStillUsedFile(rootFolderPath: string, rescueParams: RescueStillUsedFileParams): Promise<boolean> {
    return didRescueStillUsedAttachment({
      app: this.app,
      pluginNoticeComponent: this.pluginNoticeComponent,
      rescueDecisionScope: this.rescueDecisionScope,
      rescueParams,
      rootFolderPath,
      settingsManager: this.settingsManager
    });
  }
}

/**
 * Keeps a folder deletion from destroying an attachment a note outside that folder still references.
 *
 * Deleting a NOTE is already safe: {@link deleteIfNotUsed} discounts the deleted note's own backlinks, sees
 * another note still referencing the attachment, and keeps it. Deleting a FOLDER was not, because
 * {@link RenameDeleteHandlerComponent} only listens (`vault.on('delete')`) and by the time a folder deletion
 * is reported its children are already gone. Nothing reactive can help, so this component intercepts the
 * deletion primitives instead: `FileManager.trashFile` (what the file-explorer Delete flow reaches through
 * `promptForDeletion`) plus the raw `Vault.delete` / `Vault.trash` a plugin may call directly.
 *
 * A folder deletion is scanned first. When nothing inside it is still referenced from outside — the
 * overwhelming majority of deletions — the original runs untouched, so the native behavior is preserved
 * exactly. Only when something would be lost does this take over, replaying the deletion through
 * {@link deleteIfNotUsed}: everything else in the folder goes, the still-referenced attachments and the
 * folders holding them stay, and the `attachmentIsStillUsed` notice fires, mirroring the note case.
 *
 * Files are never intercepted — deleting a file is the user naming that file explicitly.
 *
 * The same patches tell {@link UserDeletionTracker} which deletions are the user's own.
 */
class DeleteProtectionPatchComponent extends MonkeyAroundComponent {
  private readonly app: App;
  private readonly attachmentDeletionReporter: AttachmentDeletionReporter;
  private readonly pluginNoticeComponent: PluginNoticeComponent;

  /**
   * Roots of the folder deletions currently being replayed. The replay deletes through the UNPATCHED
   * original, so it cannot re-enter this component directly — but `FileManager.trashFile` itself calls down
   * into `Vault.trash` / `Vault.delete`, which are patched too, and re-scanning a subtree already being
   * walked is pure waste. Scoped by path rather than by a flag so that an unrelated folder deletion
   * interleaving on an `await` is still protected.
   */
  private readonly replayedFolderPaths = new Set<string>();

  private readonly rescueDecisionScope: RescueDecisionScope;

  private readonly settingsManager: SettingsManager;

  private readonly userDeletionTracker: UserDeletionTracker;

  public constructor(params: DeleteProtectionPatchComponentConstructorParams) {
    super();
    this.app = params.app;
    this.attachmentDeletionReporter = params.attachmentDeletionReporter;
    this.pluginNoticeComponent = params.pluginNoticeComponent;
    this.rescueDecisionScope = params.rescueDecisionScope;
    this.settingsManager = params.settingsManager;
    this.userDeletionTracker = params.userDeletionTracker;
  }

  public override onload(): void {
    this.registerMethodPatch<FileManager, 'promptForDeletion'>({
      $object: getPatchTarget(this.app.fileManager, FileManager.prototype, 'promptForDeletion'),
      methodName: 'promptForDeletion',
      patchHandler: ({ fallback, originalArguments: [file] }) => this.userDeletionTracker.trackPrompt(file, fallback)
    });
    this.registerMethodPatch<FileManager, 'trashFile'>({
      $object: getPatchTarget(this.app.fileManager, FileManager.prototype, 'trashFile'),
      methodName: 'trashFile',
      patchHandler: ({ fallback, originalArguments: [file], originalMethodBound }) =>
        this.userDeletionTracker.trackTrash(file, () =>
          this.handleDeletion(file, fallback, async (abstractFile) => {
            await originalMethodBound(abstractFile);
          }))
    });
    this.registerMethodPatch<Vault, 'delete'>({
      $object: getPatchTarget(this.app.vault, Vault.prototype, 'delete'),
      methodName: 'delete',
      patchHandler: async ({ fallback, originalArguments: [file, force], originalMethodBound }) => {
        await this.handleDeletion(file, fallback, async (abstractFile) => {
          await originalMethodBound(abstractFile, force);
        });
      }
    });
    this.registerMethodPatch<Vault, 'trash'>({
      $object: getPatchTarget(this.app.vault, Vault.prototype, 'trash'),
      methodName: 'trash',
      patchHandler: async ({ fallback, originalArguments: [file, system], originalMethodBound }) => {
        await this.handleDeletion(file, fallback, async (abstractFile) => {
          await originalMethodBound(abstractFile, system);
        });
      }
    });
  }

  /**
   * Collects the paths of every note inside the folder. They are the link sources that disappear along with
   * the folder, so their backlinks must not keep an attachment alive.
   *
   * @param folder - The folder being deleted.
   * @param settings - The aggregated rename/delete handler settings.
   * @returns The paths of the notes inside the folder.
   */
  private collectDeletedNotePaths(folder: TFolder, settings: Partial<RenameDeleteHandlerSettings>): Set<string> {
    const deletedNotePaths = new Set<string>();
    Vault.recurseChildren(folder, (child) => {
      if (isFile(child) && (settings.isNote?.(child.path) ?? false)) {
        deletedNotePaths.add(child.path);
      }
    });
    return deletedNotePaths;
  }

  /**
   * Finds the attachments inside the folder that a note outside it still references, and would therefore be
   * destroyed by deleting the folder.
   *
   * @param folder - The folder being deleted.
   * @param deletedNotePaths - The paths of the notes that disappear along with the folder.
   * @param settings - The aggregated rename/delete handler settings.
   * @returns The paths of the attachments that must survive the deletion.
   */
  private async findStillUsedAttachmentPaths(
    folder: TFolder,
    deletedNotePaths: Set<string>,
    settings: Partial<RenameDeleteHandlerSettings>
  ): Promise<string[]> {
    const candidateFiles: TFile[] = [];
    Vault.recurseChildren(folder, (child) => {
      if (isFile(child) && !(settings.isNote?.(child.path) ?? false)) {
        candidateFiles.push(child);
      }
    });

    const stillUsedAttachmentPaths: string[] = [];

    for (const candidateFile of candidateFiles) {
      const survivingNotePaths = await findSurvivingNotePaths({
        app: this.app,
        deletedNotePaths,
        file: candidateFile
      });
      if (survivingNotePaths.length > 0) {
        stillUsedAttachmentPaths.push(candidateFile.path);
      }
    }

    return stillUsedAttachmentPaths;
  }

  /**
   * Decides whether a deletion needs protecting and, if so, replaces it with a protected replay.
   *
   * @typeParam Result - What the intercepted method resolves to.
   * @param file - The abstract file being deleted.
   * @param fallback - Invokes the intercepted method unchanged.
   * @param deleteAbstractFile - Deletes a single abstract file through the intercepted method's unpatched original.
   * @returns A {@link Promise} that resolves to the intercepted method's own answer when it ran unchanged, and
   * otherwise to whether the folder is gone.
   */
  private handleDeletion<Result>(
    file: TAbstractFile,
    fallback: () => Promise<Result>,
    deleteAbstractFile: (abstractFile: TAbstractFile) => Promise<void>
  ): Promise<boolean | Result> {
    return this.shouldConsiderFolder(file) ? this.replayFolderDeletion(file, fallback, deleteAbstractFile) : fallback();
  }

  /**
   * Deletes the folder while keeping whatever inside it is still referenced from outside.
   *
   * @typeParam Result - What the intercepted method resolves to.
   * @param folder - The folder being deleted.
   * @param fallback - Invokes the intercepted method unchanged.
   * @param deleteAbstractFile - Deletes a single abstract file through the intercepted method's unpatched original.
   * @returns A {@link Promise} that resolves to the intercepted method's own answer when it ran unchanged, and
   * otherwise to whether the folder is gone.
   */
  private async replayFolderDeletion<Result>(
    folder: TFolder,
    fallback: () => Promise<Result>,
    deleteAbstractFile: (abstractFile: TAbstractFile) => Promise<void>
  ): Promise<boolean | Result> {
    const settings = this.settingsManager.getSettings();
    const deletedNotePaths = this.collectDeletedNotePaths(folder, settings);
    const stillUsedAttachmentPaths = await this.findStillUsedAttachmentPaths(folder, deletedNotePaths, settings);

    if (stillUsedAttachmentPaths.length === 0) {
      getLibDebugger('RenameDeleteHandler:deleteProtection')(`Nothing to protect in ${folder.path}; deleting it as usual.`);
      return await fallback();
    }

    getLibDebugger('RenameDeleteHandler:deleteProtection')(
      `Protecting ${String(stillUsedAttachmentPaths.length)} still-referenced attachment(s) from the deletion of ${folder.path}: ${toJson(stillUsedAttachmentPaths)}`
    );

    this.replayedFolderPaths.add(folder.path);
    /*
     * Entered here rather than at the top of the method so the scope is only held open once the replay is
     * actually going to ask about something. The per-file handlers this replay's deletions trigger enter
     * the same scope as they are enqueued, which is what keeps it alive past the `finally` below.
     *
     * The reporter is held open the same way: the handler of the first note can finish before the walk
     * reaches the next one, and the notice would then come once per note.
     */
    this.rescueDecisionScope.enter();
    this.attachmentDeletionReporter.enterFolder(folder.path);
    try {
      /*
       * Before the walk, never during it — see `rescueStillUsedUnitFolders`.
       */
      await rescueStillUsedUnitFolders({
        app: this.app,
        deletedNotePaths,
        pluginNoticeComponent: this.pluginNoticeComponent,
        rescueDecisionScope: this.rescueDecisionScope,
        rootFolder: folder,
        settingsManager: this.settingsManager,
        shouldProtectIfStillUsed: (candidateFile) => !(settings.isNote?.(candidateFile.path) ?? false)
      });

      await deleteIfNotUsed({
        app: this.app,
        deleteAbstractFile,
        deletedNotePaths: [...deletedNotePaths],
        pathOrFile: folder,
        pluginNoticeComponent: this.pluginNoticeComponent,
        rescueStillUsedFile: this.rescueStillUsedFile.bind(this, folder.path),
        /*
         * The user named THIS folder, so it goes even under `EmptyFolderBehavior.Keep` — that setting
         * governs folders emptied incidentally, not the one explicitly deleted. `deleteIfNotUsed` still
         * refuses to remove any folder whose child had to be kept, which is the protection wanted here.
         */
        shouldDeleteEmptyFolders: true,
        /*
         * A note that others link to is deleted as normal; Obsidian leaves the dangling link. Protecting
         * notes too would make deleting a folder of linked-to notes impossible.
         */
        shouldProtectIfStillUsed: (candidateFile) => !(settings.isNote?.(candidateFile.path) ?? false)
      });
    } finally {
      this.replayedFolderPaths.delete(folder.path);
      this.rescueDecisionScope.exit();
      this.attachmentDeletionReporter.exit();
    }

    /*
     * `FileManager.trashFile` answers whether the folder was removed, and Obsidian's own delete flow stops on
     * anything but `true`. Asked of the disk, because a failed move to the system trash does not throw.
     */
    return !await this.app.vault.exists(folder.path);
  }

  private rescueStillUsedFile(rootFolderPath: string, rescueParams: RescueStillUsedFileParams): Promise<boolean> {
    return didRescueStillUsedAttachment({
      app: this.app,
      pluginNoticeComponent: this.pluginNoticeComponent,
      rescueDecisionScope: this.rescueDecisionScope,
      rescueParams,
      rootFolderPath,
      settingsManager: this.settingsManager
    });
  }

  /**
   * Checks whether a deletion is a folder deletion this handler is responsible for protecting.
   *
   * Every check here is synchronous and cheap, so a file deletion — the overwhelming majority — costs one
   * {@link isFolder} call and reaches the original untouched.
   *
   * @param file - The abstract file being deleted.
   * @returns `true` when the deletion should be scanned before it runs.
   */
  private shouldConsiderFolder(file: TAbstractFile): file is TFolder {
    if (!isFolder(file)) {
      return false;
    }

    const settings = this.settingsManager.getSettings();
    if (!settings.shouldHandleDeletions) {
      return false;
    }

    if (settings.isPathIgnored?.(file.path, true) ?? false) {
      return false;
    }

    for (const replayedFolderPath of this.replayedFolderPaths) {
      if (isChildOrSelf({ app: this.app, childPathOrFile: file.path, parentPathOrFile: replayedFolderPath })) {
        return false;
      }
    }

    return true;
  }
}

class FileManagerRunAsyncLinkUpdatePatchComponent extends MonkeyAroundComponent {
  /**
   * The rename whose `runAsyncLinkUpdate` snapshot is about to be taken: set when Obsidian's `onCleanCache`
   * callback for that snapshot fires, consumed by the very next `iterateAllRefs` call, which is the snapshot.
   */
  private activeSnapshotRename: null | PendingRename = null;
  private readonly app: App;
  private readonly fileManager: FileManager;
  private isForcingAlwaysUpdateLinks = false;
  /**
   * The rename `fileManager.renameFile` is performing, recorded for the `runAsyncLinkUpdate` call it makes
   * synchronously, which is the only one that cannot otherwise tell what is being renamed.
   */
  private pendingRename: null | PendingRename = null;
  private readonly settingsManager: SettingsManager;
  /**
   * The canvas link updates {@link wrapLinkUpdatesHandler} took out of a `linkUpdates` array, keyed by that array,
   * for the patched `updateAllLinks` to apply without Obsidian's *Update links* prompt.
   */
  private readonly unpromptedLinkUpdatesMap = new WeakMap<LinkUpdate[], LinkUpdate[]>();

  public constructor(params: FileManagerRunAsyncLinkUpdatePatchComponentConstructorParams) {
    super();
    this.app = params.app;
    this.fileManager = params.fileManager;
    this.settingsManager = params.settingsManager;
  }

  public override onload(): void {
    this.registerMethodPatch({
      $object: this.fileManager,
      methodName: 'runAsyncLinkUpdate',
      patchHandler: ({
        originalArguments: [linkUpdatesHandler],
        originalMethodBound
      }) => {
        const newHandler: LinkUpdatesHandler = (linkUpdates) => this.wrapLinkUpdatesHandler(linkUpdates, linkUpdatesHandler);
        const rename = this.pendingRename;
        this.pendingRename = null;
        // With `inProgressUpdates` set, Obsidian queues the handler onto the running update and takes no snapshot.
        return !rename || this.fileManager.inProgressUpdates
          ? originalMethodBound(newHandler)
          : this.withNarrowedSnapshot(rename, () => originalMethodBound(newHandler));
      }
    });

    this.registerMethodPatch({
      $object: this.fileManager,
      methodName: 'renameFile',
      patchHandler: ({
        originalArguments: [file, newPath],
        originalMethodBound
      }) => {
        if (!isFile(file)) {
          return originalMethodBound(file, newPath);
        }

        // `renameFile` calls `runAsyncLinkUpdate` synchronously, which picks this up and clears it.
        this.pendingRename = { file, newPath };
        try {
          return originalMethodBound(file, newPath);
        } finally {
          this.pendingRename = null;
        }
      }
    });

    this.registerMethodPatch({
      $object: this.app.metadataCache,
      methodName: 'iterateAllRefs',
      patchHandler: ({
        originalArguments: [callback],
        originalMethodBound
      }) => {
        const rename = this.activeSnapshotRename;
        if (!rename) {
          originalMethodBound(callback);
          return;
        }

        this.activeSnapshotRename = null;
        iterateReferencesAffectedByRename(this.app, rename.file, rename.newPath, callback);
      }
    });

    this.registerMethodPatch({
      $object: this.fileManager,
      methodName: 'updateAllLinks',
      patchHandler: async ({
        originalArguments: [linkUpdates],
        originalMethodBound
      }) => {
        await originalMethodBound(linkUpdates);
        const unpromptedLinkUpdates = this.unpromptedLinkUpdatesMap.get(linkUpdates);
        if (!unpromptedLinkUpdates) {
          return;
        }

        this.unpromptedLinkUpdatesMap.delete(linkUpdates);
        await this.updateAllLinksWithoutPrompt(unpromptedLinkUpdates, originalMethodBound);
      }
    });

    this.registerMethodPatch({
      $object: this.app.vault,
      methodName: 'getConfig',
      patchHandler: ({
        originalArguments: [configItem],
        originalMethodBound
      }) => {
        return (this.isForcingAlwaysUpdateLinks && configItem === 'alwaysUpdateLinks') || originalMethodBound(configItem);
      }
    });
  }

  /**
   * Runs Obsidian's native `updateAllLinks` on the canvas link updates this handler handed back, answering its
   * *Update links* prompt on the user's behalf.
   *
   * With `alwaysUpdateLinks` off (Obsidian's default), `updateAllLinks` does not update. It opens a confirmation
   * and awaits it, so a move this handler made, such as an attachment that a canvas embeds, asked about a file the
   * user never moved, and this plugin's serial queue waited behind the answer. With `shouldHandleRenames` on, the
   * handler already rewrites every other link without asking, so these get the same treatment. Only the entries
   * whose target is a canvas come here: a canvas that holds a link is rewritten in `editRenameBacklinks`.
   *
   * In the 1.14.2 bundle `updateAllLinks` reads the setting synchronously, before its first `await`, so it
   * answers `true` only while that synchronous part runs, and no other reader in the app sees the change. If a
   * later Obsidian moves the read past an `await`, the prompt returns. That is the behaviour before this fix, not
   * something worse.
   *
   * @param linkUpdates - The canvas link updates to apply.
   * @param updateAllLinks - Obsidian's native `updateAllLinks`, bound to the file manager.
   */
  private async updateAllLinksWithoutPrompt(linkUpdates: LinkUpdate[], updateAllLinks: (linkUpdates: LinkUpdate[]) => Promise<void>): Promise<void> {
    let updatePromise: Promise<void>;
    this.isForcingAlwaysUpdateLinks = true;
    try {
      updatePromise = updateAllLinks(linkUpdates);
    } finally {
      this.isForcingAlwaysUpdateLinks = false;
    }
    await updatePromise;
  }

  /**
   * Runs `runAsyncLinkUpdate` so that its snapshot of resolved references covers only the references the rename
   * can affect (`iterateReferencesAffectedByRename`) instead of every reference in the vault.
   *
   * Obsidian's `runAsyncLinkUpdate` queues a task on `fileManager.updateQueue`. The task waits for
   * `metadataCache.onCleanCache`, then calls `metadataCache.iterateAllRefs` once to take the snapshot, then runs the
   * handler that renames. The queued task is wrapped so that the `onCleanCache` callback it registers, and only
   * that one, arms the narrowing, which the `iterateAllRefs` patch consumes on the next call. Both temporary swaps
   * are undone synchronously, before anything else can call either method.
   *
   * @param rename - The rename being performed.
   * @param callOriginal - Calls Obsidian's `runAsyncLinkUpdate`.
   * @returns What `runAsyncLinkUpdate` returns.
   */
  private withNarrowedSnapshot(rename: PendingRename, callOriginal: () => Promise<void>): Promise<void> {
    const updateQueue = this.fileManager.updateQueue;
    const metadataCache = this.app.metadataCache;
    const originalQueue = Object.getOwnPropertyDescriptor(updateQueue, 'queue');
    const queue = updateQueue.queue.bind(updateQueue);

    updateQueue.queue = <T>(task: () => Promise<T> | T): Promise<T> =>
      queue(() => {
        const originalOnCleanCache = Object.getOwnPropertyDescriptor(metadataCache, 'onCleanCache');
        const onCleanCache = metadataCache.onCleanCache.bind(metadataCache);
        metadataCache.onCleanCache = (onCleanCacheCallback: () => void): void => {
          onCleanCache(() => {
            this.activeSnapshotRename = rename;
            onCleanCacheCallback();
          });
        };
        let result: Promise<T> | T;
        try {
          result = task();
        } finally {
          restoreProperty(metadataCache, 'onCleanCache', originalOnCleanCache);
        }
        return Promise.resolve(result).finally(() => {
          this.activeSnapshotRename = null;
        });
      });

    try {
      return callOriginal();
    } finally {
      restoreProperty(updateQueue, 'queue', originalQueue);
    }
  }

  /**
   * Suppresses Obsidian's own link update for the renames this handler has already rewritten, by emptying the
   * `linkUpdates` array that the native {@link FileManager.runAsyncLinkUpdate} collected.
   *
   * What that suppression does and does not save, read out of the Obsidian bundle - the shape is unchanged from
   * 1.12.7 through 1.13.7, and `obsidian-typings` declares none of it:
   *
   * - `runAsyncLinkUpdate` waits for a clean metadata cache and then walks EVERY reference in the vault
   *   (`metadataCache.iterateAllRefs`, one `getLinkpathDest` per reference) to build `linkUpdates` - before it
   *   calls this handler. For a `renameFile` of a file, {@link withNarrowedSnapshot} narrows that walk to the
   *   references the rename can affect; by the time this method is entered it has been paid either way, so
   *   nothing decided below can avoid it.
   * - `updateAllLinks(linkUpdates)`, which runs after this handler and is the only thing emptying the array
   *   skips, is linear in `linkUpdates.length`: one per-entry change computation, then a write for only the
   *   files whose link text actually changes, and an immediate return when none does.
   *
   * So a per-entry rollback below costs one change computation and at most one file write for the entry it
   * keeps, not a second vault scan. The three whole-call bail-outs pay that same per-entry cost across the
   * whole array, and the `!isRenameCalled` one writes nothing at all, because a reference whose target did not
   * move computes no change.
   *
   * Every exclusion below is therefore kept for the correctness reason its own comment gives, and none of them
   * is worth narrowing for speed.
   *
   * Nor can the walk be deferred by handing the handler an on-demand `linkUpdates` that collects on first access. The
   * walk resolves every link against the vault as it stands BEFORE the handler runs, and every reader of the
   * array reads it AFTER the handler has changed the vault: this method's own bail-outs (so every rename under
   * the default `shouldHandleRenames: false`), `updateAllLinks`, and Obsidian's Note Composer merge, which
   * re-points the entries whose `resolvedFile` is the note it has just trashed. Collected that late, a link to
   * a renamed or trashed file no longer resolves, its entry is never made, and the link is left dangling.
   *
   * Narrowing that walk was first measured and refused (2026-09-24, Obsidian 1.14.2): it cost ~115 ms at 100k
   * references and ~320 ms at 250k, once per `renameFile`. A real 34k-file vault on Obsidian 1.15.0 (2026-10-31)
   * paid 5 s for a note and 38 s for a note with ten attachments, since every attachment this handler moves is
   * another `renameFile` and so another full walk, so the walk is now narrowed. It still runs in full, once, for
   * a folder `renameFile` and for every other caller of `runAsyncLinkUpdate`.
   *
   * @param linkUpdates - The link updates Obsidian collected before invoking the handler.
   * @param linkUpdatesHandler - The original handler passed to {@link FileManager.runAsyncLinkUpdate}.
   */
  private async wrapLinkUpdatesHandler(linkUpdates: LinkUpdate[], linkUpdatesHandler: LinkUpdatesHandler): Promise<void> {
    let isRenameCalled = false;
    let isForeignLockedRenameCalled = false;
    const eventRef = this.app.vault.on('rename', (file, oldPath) => {
      isRenameCalled = true;
      /*
       * A rename performed inside a foreign plugin's in-flight locked transaction (which locks the
       * affected folder subtree, e.g. `Advanced Note Composer`'s folder merge) is owned by that
       * transaction, which is responsible for its own link consistency. This handler deliberately does
       * NOT rewrite links for it, so suppressing Obsidian's native link update below would leave the
       * links dangling. Let the native update proceed untouched. See
       * https://github.com/mnaoumov/obsidian-advanced-note-composer/issues/146.
       */
      if (isResourceLockedForPathByAncestor(this.app, file.path) || isResourceLockedForPathByAncestor(this.app, oldPath)) {
        isForeignLockedRenameCalled = true;
      }
    });
    try {
      await linkUpdatesHandler(linkUpdates);
    } finally {
      this.app.vault.offref(eventRef);
    }
    const settings = this.settingsManager.getSettings();
    // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- It might changed in `rename` event handler. ESLint mistakenly does not recognize it.
    if (!isRenameCalled || !settings.shouldHandleRenames || isForeignLockedRenameCalled) {
      return;
    }

    /*
     * A `runAsyncLinkUpdate` started while another is in progress hands its handler the SAME array, so a second
     * wrapper can reach an array the first one already recorded. Append to that record rather than replace it.
     */
    const unpromptedLinkUpdates = [
      ...(this.unpromptedLinkUpdatesMap.get(linkUpdates) ?? []),
      // Still Obsidian's to apply, but without its prompt: see `updateAllLinksWithoutPrompt`.
      ...takeOverLinkUpdates({
        app: this.app,
        isPathIgnored: (path) => settings.isPathIgnored?.(path) ?? false,
        linkUpdates
      })
    ];

    if (unpromptedLinkUpdates.length > 0) {
      this.unpromptedLinkUpdatesMap.set(linkUpdates, unpromptedLinkUpdates);
    }
  }
}

class HandledRenames {
  private readonly map = new Map<string, HandledRenameKey>();

  public add(oldPath: string, newPath: string): void {
    this.map.set(this.keyToString(oldPath, newPath), { newPath, oldPath });
  }

  public delete(oldPath: string, newPath: string): void {
    this.map.delete(this.keyToString(oldPath, newPath));
  }

  public has(oldPath: string, newPath: string): boolean {
    return this.map.has(this.keyToString(oldPath, newPath));
  }

  public keys(): IterableIterator<HandledRenameKey> {
    return this.map.values();
  }

  private keyToString(oldPath: string, newPath: string): string {
    return `${oldPath} -> ${newPath}`;
  }
}

class MetadataDeletedHandler {
  private readonly deletedMetadataCacheMap: Map<string, CachedMetadata>;
  private readonly file: TAbstractFile;
  private readonly previousCache: CachedMetadata | null;
  private readonly settingsManager: SettingsManager;

  public constructor(params: MetadataDeletedHandlerConstructorParams) {
    this.deletedMetadataCacheMap = params.deletedMetadataCacheMap;
    this.file = params.file;
    this.previousCache = params.previousCache;
    this.settingsManager = params.settingsManager;
  }

  public handle(): void {
    const settings = this.settingsManager.getSettings();

    if (!settings.shouldHandleDeletions) {
      return;
    }

    if (settings.isPathIgnored?.(this.file.path, isFolder(this.file))) {
      getLibDebugger('RenameDeleteHandler:handleMetadataDeleted')(`Skipping metadata delete handler of ${this.file.path} as the path is ignored.`);
      return;
    }

    if (isMarkdownFile(this.file) && this.previousCache) {
      this.deletedMetadataCacheMap.set(this.file.path, this.previousCache);
    }
  }
}

class RenameHandler {
  private readonly abortSignal: AbortSignal;
  private readonly app: App;
  private readonly backlinkBatch: BacklinkBatch | null;
  private readonly handledRenames: HandledRenames;
  private readonly interruptedCombinedBacklinksMap: Map<string, Map<string, string>>;
  private readonly interruptedRenamesMap: Map<string, InterruptedRename[]>;
  private readonly linkUpdateProgressReporter: LinkUpdateProgressReporter | null;
  private readonly newPath: string;
  private readonly oldCache: CachedMetadata | null;
  private readonly oldPath: string;
  private oldPathBacklinksMap: Map<string, Reference[]>;
  private readonly pluginNoticeComponent: PluginNoticeComponent;
  private readonly postponedLinkUpdatesComponent: PostponedLinkUpdatesComponent;
  private readonly renameJournal: RenameJournal;
  private readonly renameJournalCursor: RenameJournalCursor;
  private readonly renameOriginCursor: RenameJournalCursor;
  private readonly resourceLockComponent: null | ResourceLockComponent;
  private readonly settingsManager: SettingsManager;

  public constructor(params: RenameHandlerConstructorParams) {
    this.abortSignal = params.abortSignal;
    this.app = params.app;
    this.backlinkBatch = params.backlinkBatch;
    this.resourceLockComponent = params.resourceLockComponent;
    this.handledRenames = params.handledRenames;
    this.interruptedCombinedBacklinksMap = params.interruptedCombinedBacklinksMap ?? new Map<string, Map<string, string>>();
    this.interruptedRenamesMap = params.interruptedRenamesMap;
    this.linkUpdateProgressReporter = params.linkUpdateProgressReporter;
    this.newPath = params.newPath;
    this.oldCache = params.oldCache;
    this.oldPath = params.oldPath;
    this.oldPathBacklinksMap = params.oldPathBacklinksMap;
    this.pluginNoticeComponent = params.pluginNoticeComponent;
    this.postponedLinkUpdatesComponent = params.postponedLinkUpdatesComponent;
    this.renameJournal = params.renameJournal;
    this.renameJournalCursor = params.renameJournalCursor;
    this.renameOriginCursor = params.renameOriginCursor;
    this.settingsManager = params.settingsManager;
  }

  public async handle(): Promise<void> {
    if (this.oldPath === this.newPath) {
      return;
    }
    this.abortSignal.throwIfAborted();

    /*
     * The rename that triggered this handler is very likely still inside Obsidian's own
     * `FileManager.runAsyncLinkUpdate` cycle, which is about to decide — synchronously — which links to
     * rewrite, by re-resolving each one. Everything below temporarily registers a phantom file at the
     * old path (`registerFiles`, directly here and inside `RenameMap`) and holds it across an `await`;
     * seen mid-decision, that phantom makes the old path still resolve, so Obsidian concludes nothing
     * changed and rewrites nothing. Standing invariant: never touch the vault index while Obsidian is
     * mid-decision. See https://github.com/mnaoumov/obsidian-custom-attachment-location/issues/47.
     */
    await waitForPendingLinkUpdates(this.app);
    this.abortSignal.throwIfAborted();

    await this.continueInterruptedRenames();
    this.abortSignal.throwIfAborted();

    // The refreshed backlinks feed `oldPathBacklinksMap`, which only the link-rewrite steps below read, and those are gated on the same flag.
    if (this.settingsManager.getSettings().shouldHandleRenames) {
      await this.refreshLinks();
      this.abortSignal.throwIfAborted();
    }

    const pluginNoticeComponent = this.pluginNoticeComponent;

    const renamedFilePaths = getObsidianLibState('renamedFilePaths', new Set<string>()).value;
    const renamedLinks = getObsidianLibState('renamedLinkPaths', new Set<string>()).value;

    try {
      const renameMap = new RenameMap({
        abortSignal: this.abortSignal,
        app: this.app,
        newPath: this.newPath,
        oldCache: this.oldCache,
        oldPath: this.oldPath,
        renameOriginCursor: this.renameOriginCursor,
        settingsManager: this.settingsManager
      });
      await this.fillRenameMap(renameMap);
      this.abortSignal.throwIfAborted();

      const settings = this.settingsManager.getSettings();

      const combinedBacklinksMap = new Map<string, Map<string, string>>();

      // Backlinks are only consumed by the link-rewrite steps below, which are gated on
      // `shouldHandleRenames`. Skip gathering them (a backlink fetch per attachment) on a move-only rename.
      if (settings.shouldHandleRenames) {
        renameMap.initOriginalLinksMap(combinedBacklinksMap);
        renameMap.initBacklinksMap({
          combinedBacklinksMap,
          path: this.oldPath,
          singleBacklinksMap: this.oldPathBacklinksMap
        });

        for (const attachmentOldPath of renameMap.keys()) {
          if (attachmentOldPath === this.oldPath) {
            continue;
          }
          const attachmentOldPathBacklinksMap = await getBacklinksOrIndexed(this.app, attachmentOldPath);
          this.abortSignal.throwIfAborted();
          renameMap.initBacklinksMap({
            combinedBacklinksMap,
            path: attachmentOldPath,
            singleBacklinksMap: attachmentOldPathBacklinksMap
          });
        }
      }

      const parentFolderPaths = new Set<string>();

      for (const [oldAttachmentPath, newAttachmentPath] of renameMap.entries()) {
        if (oldAttachmentPath !== this.oldPath) {
          const fixedNewAttachmentPath = await this.renameHandled(oldAttachmentPath, newAttachmentPath);
          this.abortSignal.throwIfAborted();
          renameMap.set(oldAttachmentPath, fixedNewAttachmentPath);
        }
        if (!this.settingsManager.isNoteEx(oldAttachmentPath)) {
          parentFolderPaths.add(dirname(oldAttachmentPath));
        }
      }

      await this.cleanupParentFolders(parentFolderPaths, settings.emptyFolderBehavior ?? EmptyFolderBehavior.Keep);
      this.abortSignal.throwIfAborted();

      /*
       * The attachment move above runs regardless of `shouldHandleRenames` (that is the point of decoupling
       * "Move attachments with note" from "Update links"). The remaining steps only rewrite links, so skip
       * them when link updates are disabled; the `finally` block below still runs.
       */
      if (!settings.shouldHandleRenames) {
        return;
      }

      /*
       * A resumed rename brings its own snapshot along. Merge it INTO the current one rather than
       * concatenating the two: a file named by both would otherwise be opened and rewritten twice, which is
       * the very thing a combined snapshot exists to avoid. The current rename's entry wins a key collision,
       * because it describes where the target is now.
       */
      for (const [interruptedBacklinkPath, interruptedLinkKeyToPathMap] of this.interruptedCombinedBacklinksMap) {
        const linkKeyToPathMap = combinedBacklinksMap.get(interruptedBacklinkPath);
        if (!linkKeyToPathMap) {
          combinedBacklinksMap.set(interruptedBacklinkPath, interruptedLinkKeyToPathMap);
          continue;
        }

        for (const [linkKey, oldTargetPath] of interruptedLinkKeyToPathMap) {
          if (!linkKeyToPathMap.has(linkKey)) {
            linkKeyToPathMap.set(linkKey, oldTargetPath);
          }
        }
      }

      if (this.backlinkBatch) {
        this.backlinkBatch.add(this.renameJournalCursor.resolveKeys(combinedBacklinksMap, mergeMissingEntries));
      } else {
        await editRenameBacklinksOrPostpone({
          abortSignal: this.abortSignal,
          app: this.app,
          /*
           * Where the target is NOW, not where this rename put it: a note renamed again while this job ran, as a plugin
           * that renames a note while the user types does, is already past this rename's new path, and a link written to
           * that path names no file. The later rename's job cannot repair it, because it captured the note's backlinks
           * before this job rewrote them (issue #15).
           */
          getNewTargetPath: (oldTargetPath) => this.renameOriginCursor.resolve(renameMap.get(oldTargetPath) ?? oldTargetPath),
          linkUpdateProgressReporter: this.linkUpdateProgressReporter,
          pluginNoticeComponent,
          postponedLinkUpdatesComponent: this.postponedLinkUpdatesComponent,
          renameJournal: this.renameJournal,
          resourceLockComponent: this.resourceLockComponent,
          shouldUpdateFileNameAliases: settings.shouldUpdateFileNameAliases,
          // A linking note renamed while this job ran is rewritten where it is now, not skipped at the path it left.
          snapshot: this.renameJournalCursor.resolveKeys(combinedBacklinksMap, mergeMissingEntries)
        });
        this.abortSignal.throwIfAborted();
      }

      if (isNote(this.newPath)) {
        await this.updateOwnReferencesOrPostpone();
        this.abortSignal.throwIfAborted();
      }

      if (!getFileOrNull({ app: this.app, pathOrFile: this.newPath }) || !await checkExistsOnDisk(this.app, this.newPath)) {
        let interruptedRenames = this.interruptedRenamesMap.get(this.newPath);
        if (!interruptedRenames) {
          interruptedRenames = [];
          this.interruptedRenamesMap.set(this.newPath, interruptedRenames);
        }
        interruptedRenames.push({
          combinedBacklinksMap,
          oldPath: this.oldPath
        });
      }
    } finally {
      const orphanKeys = [...this.handledRenames.keys()];
      addToQueue({
        abortSignal: this.abortSignal,
        operationFunction: () => {
          for (const orphanKey of orphanKeys) {
            this.handledRenames.delete(orphanKey.oldPath, orphanKey.newPath);
          }

          if (renamedLinks.size === 0) {
            return;
          }
          // Read at drain time, so a toggle flipped mid-batch applies to the notice still pending. The counters
          // are cleared either way, or the next rename that does show a notice would report this one's links too.
          if (this.settingsManager.getSettings().shouldShowLinkUpdateNotice === false) {
            renamedFilePaths.clear();
            renamedLinks.clear();
            return;
          }
          pluginNoticeComponent.showNotice(`Updated ${pluralize(renamedLinks.size, 'link')} in ${pluralize(renamedFilePaths.size, 'file')}.`);
          renamedFilePaths.clear();
          renamedLinks.clear();
        },
        operationName: 'Handle orphaned renames'
      });
    }
  }

  /**
   * Prunes the folders the moved attachments left. A vault too busy for it keeps an empty folder, which is no reason
   * to leave the links behind it as they were.
   *
   * @param folderPaths - The folders that lost a file.
   * @param emptyFolderBehavior - What to do with one that is empty now.
   */
  private async cleanupParentFolders(folderPaths: ReadonlySet<string>, emptyFolderBehavior: EmptyFolderBehavior): Promise<void> {
    try {
      await retryOnFileSystemTimeout({
        abortSignal: this.abortSignal,
        operationFunction: () => cleanupEmptyFolders({ app: this.app, emptyFolderBehavior, folderPaths: [...folderPaths] }),
        operationName: 'Clean up empty folders'
      });
    } catch (error) {
      if (!isFileSystemTimeoutError(error)) {
        throw error;
      }
      console.warn('The vault is too busy to clean up the folders a rename left empty.', [...folderPaths]);
    }
  }

  private async continueInterruptedRenames(): Promise<void> {
    const interruptedRenames = this.interruptedRenamesMap.get(this.oldPath);
    if (!interruptedRenames) {
      return;
    }

    this.interruptedRenamesMap.delete(this.oldPath);
    for (const interruptedRename of interruptedRenames) {
      await new RenameHandler({
        abortSignal: this.abortSignal,
        app: this.app,
        backlinkBatch: this.backlinkBatch,
        handledRenames: this.handledRenames,
        interruptedCombinedBacklinksMap: interruptedRename.combinedBacklinksMap,
        interruptedRenamesMap: this.interruptedRenamesMap,
        linkUpdateProgressReporter: this.linkUpdateProgressReporter,
        newPath: this.newPath,
        oldCache: this.oldCache,
        oldPath: interruptedRename.oldPath,
        oldPathBacklinksMap: this.oldPathBacklinksMap,
        pluginNoticeComponent: this.pluginNoticeComponent,
        postponedLinkUpdatesComponent: this.postponedLinkUpdatesComponent,
        renameJournal: this.renameJournal,
        renameJournalCursor: this.renameJournalCursor,
        renameOriginCursor: this.renameOriginCursor,
        resourceLockComponent: this.resourceLockComponent,
        settingsManager: this.settingsManager
      }).handle();
    }
  }

  /**
   * Plans the attachment moves. When the vault is too busy to finish the plan, the attachments not planned yet stay
   * where they are, their links keep working, and the links to the renamed file itself are still rewritten.
   *
   * @param renameMap - The map to fill.
   */
  private async fillRenameMap(renameMap: RenameMap): Promise<void> {
    try {
      await renameMap.fill();
    } catch (error) {
      if (!isFileSystemTimeoutError(error)) {
        throw error;
      }
      console.warn(`The vault is too busy to plan the attachment moves of ${this.newPath}.`, error);
      this.pluginNoticeComponent.showNotice(`The vault is too busy, so some attachments of ${this.newPath} were not moved with it.`);
    }
  }

  private findAttachmentToMove(oldPath: string): null | string {
    if (getFileOrNull({ app: this.app, pathOrFile: oldPath })) {
      return oldPath;
    }

    const currentPath = this.renameOriginCursor.resolve(oldPath);
    if (currentPath === oldPath || !getFileOrNull({ app: this.app, pathOrFile: currentPath })) {
      return null;
    }

    getLibDebugger('RenameDeleteHandler:renameHandled')(`${oldPath} was renamed to ${currentPath} before its turn; moving it from there.`);
    return currentPath;
  }

  /**
   * Finds the file a reference of the renamed note named from its old path, when that file was renamed after the note.
   *
   * @param reference - A reference of the renamed note.
   * @returns The file, or `null` when the reference named no file that moved since.
   */
  private findRenamedReferenceTarget(reference: Reference): null | TFile {
    const formerTarget = extractReferenceFile({ app: this.app, reference, shouldAllowNonExistingFile: true, sourcePathOrFile: this.oldPath });
    if (!formerTarget) {
      return null;
    }

    const formerTargetPaths = extname(formerTarget.path) ? [formerTarget.path] : [formerTarget.path, `${formerTarget.path}.md`];
    for (const formerTargetPath of formerTargetPaths) {
      const currentTargetPath = this.renameOriginCursor.resolve(formerTargetPath);
      if (currentTargetPath === formerTargetPath) {
        continue;
      }
      const currentTarget = getFileOrNull({ app: this.app, pathOrFile: currentTargetPath });
      if (currentTarget) {
        return currentTarget;
      }
    }

    return null;
  }

  /**
   * Checks, without locking the renamed note, whether rewriting its own links would change it.
   *
   * A canvas always counts as changed, because its links live in its JSON, which the markdown check cannot read.
   *
   * @param params - Where the note is, and the abort signal.
   * @param referenceConverter - The converter the rewrite applies.
   * @returns Whether the rewrite would change the note.
   */
  private async hasOwnReferenceChanges(params: UpdateOwnReferencesParams, referenceConverter: (reference: Reference) => null | string): Promise<boolean> {
    const { abortSignal, notePath } = params;
    if (!isMarkdownFile(notePath)) {
      return true;
    }

    const file = getFileOrNull({ app: this.app, pathOrFile: notePath });
    if (!file) {
      return false;
    }

    let content: string;
    try {
      content = await retryOnFileSystemTimeout({
        abortSignal,
        operationFunction: () => this.app.vault.read(file),
        operationName: `Read ${notePath}`
      });
    } catch (error) {
      /*
       * The note was renamed again on disk and the vault index has not caught up yet, which is the window between the
       * adapter's rename and its `renamed` event. The later rename's job takes this one over as an interrupted rename,
       * own links included, so there is nothing to do here (issue #15).
       */
      if (isFileSystemTimeoutError(error) || await checkExistsOnDisk(this.app, notePath)) {
        throw error;
      }
      getLibDebugger('RenameDeleteHandler:updateOwnReferences')(`Skipping the own links of ${notePath}: the note left that path on disk before its turn.`);
      return false;
    }
    abortSignal.throwIfAborted();
    const newContent = await editReferencesInContent({
      abortSignal,
      app: this.app,
      content,
      referenceConverter
    });
    return newContent !== content;
  }

  private async refreshLinks(): Promise<void> {
    /*
     * The backlinks captured in the `rename` event name each linking note by the path it had then. A linking note
     * renamed since is followed to where it is now before the refreshed backlinks, which use current paths, join them.
     */
    this.oldPathBacklinksMap = this.renameJournalCursor.resolveKeys(this.oldPathBacklinksMap, (existing, added) => {
      for (const link of added) {
        if (!existing.includes(link)) {
          existing.push(link);
        }
      }
    });
    this.renameJournalCursor.advance();

    const fakeOldFile = getFile({
      app: this.app,
      pathOrFile: getBacklinkLookupPath(this.oldPath, this.renameOriginCursor.resolve(this.newPath)),
      shouldIncludeNonExisting: true
    });
    let oldPathBacklinksMapRefreshed: Map<string, Reference[]>;
    {
      using _registration = registerFiles(this.app, [fakeOldFile]);
      oldPathBacklinksMapRefreshed = await getBacklinksOrIndexed(this.app, fakeOldFile);
    }

    for (const [backlinkPath, refreshedLinks] of oldPathBacklinksMapRefreshed) {
      let oldLinks = this.oldPathBacklinksMap.get(backlinkPath);
      if (!oldLinks) {
        oldLinks = [];
        this.oldPathBacklinksMap.set(backlinkPath, oldLinks);
      }

      for (const link of refreshedLinks) {
        if (oldLinks.includes(link)) {
          continue;
        }
        oldLinks.push(link);
      }
    }
  }

  /**
   * Moves one attachment of the renamed note to the path the rename map gave it.
   *
   * The map is filled from the vault index, and several awaits pass before each attachment's turn. A rename made
   * outside Obsidian in that gap, such as a session moving the attachment folder on disk while `External Rename Handler`
   * reports the note's own rename, leaves no file at the path the map holds, and moving it threw an unhandled
   * `Abstract file not found`. So an attachment that left its path is followed through the renames recorded since this
   * rename, and one that is nowhere to be found is skipped with a debug line.
   *
   * @param oldPath - The attachment's path when the rename map was filled.
   * @param newPath - The path the rename map gave it.
   * @returns Where the attachment is after the move, or `oldPath` when it was skipped.
   */
  private async renameHandled(oldPath: string, newPath: string): Promise<string> {
    const currentOldPath = this.findAttachmentToMove(oldPath);
    if (currentOldPath === null) {
      getLibDebugger('RenameDeleteHandler:renameHandled')(
        `Skipping the move of ${oldPath} -> ${newPath}: no file is at ${oldPath} any more, and no rename recorded since leads to one.`
      );
      return oldPath;
    }

    newPath = getSafeRenamePath({ app: this.app, newPath, oldPathOrAbstractFile: currentOldPath });
    if (currentOldPath === newPath) {
      return newPath;
    }
    this.handledRenames.add(currentOldPath, newPath);
    try {
      return await renameSafe({ app: this.app, newPath, oldPathOrAbstractFile: currentOldPath });
    } catch (error) {
      if (!isFileSystemTimeoutError(error)) {
        throw error;
      }
      /*
       * Not retried: Obsidian stopped waiting for the move, which can still go through. If it does, its own rename
       * event is no longer known as handled, so the links to the attachment are rewritten then, like after any rename.
       */
      this.handledRenames.delete(currentOldPath, newPath);
      console.warn(`The vault is too busy to move ${currentOldPath} to ${newPath}.`, error);
      this.pluginNoticeComponent.showNotice(`The vault is too busy, so ${currentOldPath} was not moved to ${newPath}.`);
      return oldPath;
    }
  }

  /**
   * Rewrites the renamed note's own links so each one, read from the note's new path, names the file it named from
   * the old path when the note was renamed.
   *
   * This job runs from a serial queue, so the files the note links to may have been renamed since the note was. A
   * script that moves notes one awaited `renameFile` after another does exactly that, and a relative link to a
   * note moved after this one no longer resolves from the old path: Obsidian's own lookup finds nothing there. The
   * target's own job cannot repair it either, because the link, read from the note's new path, already named no
   * file when that job captured the target's backlinks. So a link that no longer resolves is followed from the
   * path it named when this rename happened, through the renames recorded since.
   *
   * The library's `process` locks the note before it reads it, and the lock shows in the note's tab and refuses
   * typing. So a markdown note is checked without the lock first, and edited only when one of its links changes:
   * otherwise every rename of an open note flashed the lock, even of a note with no links (issue #13).
   *
   * @param params - Where the note is, and how to find what its links named.
   */
  private async updateOwnReferences(params: UpdateOwnReferencesParams): Promise<void> {
    const { getTargetFile, notePath } = params;
    if (isCanvasFile(notePath) && !this.app.internalPlugins.getEnabledPluginById(InternalPluginName.Canvas)) {
      return;
    }

    const shouldUpdateFileNameAlias = this.settingsManager.getSettings().shouldUpdateFileNameAliases;
    const referenceConverter = (reference: Reference): null | string => {
      const targetFile = getTargetFile(reference);
      return targetFile
        ? updateLink(normalizeOptionalProperties<UpdateLinkParams>({
          app: this.app,
          newSourcePathOrFile: notePath,
          newTargetPathOrFile: targetFile,
          oldSourcePathOrFile: this.oldPath,
          reference,
          shouldUpdateFileNameAlias
        }))
        : null;
    };

    if (!await this.hasOwnReferenceChanges(params, referenceConverter)) {
      return;
    }

    await editReferences(normalizeOptionalProperties<EditReferencesParams>({
      app: this.app,
      pathOrFile: notePath,
      pluginNoticeComponent: this.pluginNoticeComponent,
      referenceConverter,
      resourceLockComponent: this.resourceLockComponent,
      shouldFailOnMissingFile: false
    }));
  }

  private async updateOwnReferencesOrPostpone(): Promise<void> {
    const getTargetFile = (reference: Reference): null | TFile => extractReferenceFile({ app: this.app, reference, sourcePathOrFile: this.oldPath }) ?? this.findRenamedReferenceTarget(reference);
    try {
      await this.updateOwnReferences({ abortSignal: this.abortSignal, getTargetFile, notePath: this.newPath });
    } catch (error) {
      if (!isFileSystemTimeoutError(error)) {
        throw error;
      }

      /*
       * What each link names is settled now. By the later try the note can be renamed again or edited, and a link
       * written since, read from the note's old path, could name another file. A link whose text changed is left alone.
       */
      const cache = this.app.metadataCache.getCache(this.newPath);
      const targetPaths = new Map<string, string>();
      for (const reference of cache ? getReferences({ cache }) : []) {
        const targetFile = getTargetFile(reference);
        if (targetFile) {
          targetPaths.set(getLinkIdentityKey(reference), targetFile.path);
        }
      }

      const targetCursor = this.renameJournal.openCursor();
      const noteCursor = this.renameOriginCursor.fork();
      this.postponedLinkUpdatesComponent.postpone([{
        dispose: (): void => {
          targetCursor.dispose();
          noteCursor.dispose();
        },
        getNotePath: (): string => noteCursor.resolve(this.newPath),
        update: (abortSignal): Promise<void> =>
          this.updateOwnReferences({
            abortSignal,
            getTargetFile: (reference) => {
              const targetPath = targetPaths.get(getLinkIdentityKey(reference));
              return targetPath === undefined ? null : getFileOrNull({ app: this.app, pathOrFile: targetCursor.resolve(targetPath) });
            },
            notePath: noteCursor.resolve(this.newPath)
          })
      }]);
    }
  }
}

class RenameMap {
  private readonly abortSignal: AbortSignal;
  private readonly app: App;
  /**
   * Where the renamed note is when the attachments are moved. It differs from `newPath` when the note, or a folder above
   * it, was renamed again after this rename, as `Folder notes` does to a folder note's folder (issue #11).
   */
  private currentNewPath: string;
  private readonly map = new Map<string, string>();
  private readonly newPath: string;
  private readonly oldCache: CachedMetadata | null;
  private readonly oldPath: string;
  private readonly oldPathLinks: Reference[];
  private readonly renameOriginCursor: RenameJournalCursor;
  private readonly settingsManager: SettingsManager;
  /**
   * Where `oldPath` would be now: a folder above it renamed after this rename takes the note's old attachment folder
   * along, so that folder, and the note's relative links, are read from here.
   */
  private vacatedOldPath: string;

  public constructor(params: RenameMapConstructorParams) {
    this.abortSignal = params.abortSignal;
    this.app = params.app;
    this.settingsManager = params.settingsManager;
    this.oldCache = params.oldCache;
    this.oldPath = params.oldPath;
    this.newPath = params.newPath;
    this.renameOriginCursor = params.renameOriginCursor;
    this.currentNewPath = params.newPath;
    this.vacatedOldPath = params.oldPath;
    this.oldPathLinks = this.oldCache ? getReferences({ cache: this.oldCache }) : [];
  }

  public entries(): IterableIterator<[string, string]> {
    return this.map.entries();
  }

  public async fill(): Promise<void> {
    this.abortSignal.throwIfAborted();
    this.map.set(this.oldPath, this.newPath);

    if (!isNote(this.oldPath)) {
      return;
    }

    this.followLaterRenames();

    // Obsidian does not index a canvas file into the metadata cache.
    // The cache-derived `oldPathLinks` is empty for a canvas, hiding its embedded attachments.
    // Reading the canvas references directly moves them with the canvas (mirroring note behavior).
    // The file already lives at the new path after the rename, so read the references from there.
    if (isCanvasFile(this.oldPath)) {
      const canvasReferences = await retryOnFileSystemTimeout({
        abortSignal: this.abortSignal,
        operationFunction: () => getCanvasReferences(this.app, this.currentNewPath),
        operationName: `Read ${this.currentNewPath}`
      });
      this.oldPathLinks.push(...canvasReferences);
    }

    const settings = this.settingsManager.getSettings();

    const oldFile = getFile({ app: this.app, pathOrFile: this.vacatedOldPath, shouldIncludeNonExisting: true });
    const oldAttachmentFolderPath = await this.renameOwnAttachmentFolderCase(oldFile) ?? await this.getOldAttachmentFolderPath(oldFile);
    this.abortSignal.throwIfAborted();

    const newAttachmentFolderPath = settings.shouldRenameAttachmentFolder
      ? await getAttachmentFolderPath({
        app: this.app,
        context: AttachmentPathContext.RenameNote,
        notePathOrFile: this.currentNewPath
      })
      : oldAttachmentFolderPath;

    const isOldAttachmentFolderAtRoot = oldAttachmentFolderPath === '/';

    const oldAttachmentFolder = getFolderOrNull({ app: this.app, pathOrFolder: oldAttachmentFolderPath });

    if (!oldAttachmentFolder) {
      return;
    }

    if (oldAttachmentFolderPath === newAttachmentFolderPath && !settings.shouldRenameAttachmentFiles) {
      return;
    }

    const oldAttachmentFiles: TFile[] = [];

    if (
      await hasOwnAttachmentFolder({
        app: this.app,
        context: AttachmentPathContext.RenameNote,
        path: this.vacatedOldPath
      })
    ) {
      Vault.recurseChildren(oldAttachmentFolder, (oldAttachmentFile) => {
        this.abortSignal.throwIfAborted();
        if (isFile(oldAttachmentFile)) {
          oldAttachmentFiles.push(oldAttachmentFile);
        }
      });
    } else {
      for (const oldPathLink of this.oldPathLinks) {
        this.abortSignal.throwIfAborted();
        const oldAttachmentFile = extractReferenceFile({ app: this.app, reference: oldPathLink, sourcePathOrFile: this.vacatedOldPath });
        if (!oldAttachmentFile) {
          continue;
        }

        if (!isOldAttachmentFolderAtRoot && !oldAttachmentFile.path.startsWith(oldAttachmentFolderPath)) {
          continue;
        }

        if (await this.canMoveLinkedAttachment(oldAttachmentFile, newAttachmentFolderPath)) {
          oldAttachmentFiles.push(oldAttachmentFile);
        }
      }
    }

    for (const oldAttachmentFile of oldAttachmentFiles) {
      this.abortSignal.throwIfAborted();
      if (this.settingsManager.isNoteEx(oldAttachmentFile.path)) {
        continue;
      }

      let newAttachmentFilePath: string;
      if (settings.shouldRenameAttachmentFiles) {
        newAttachmentFilePath = await getAttachmentFilePath({
          app: this.app,
          context: AttachmentPathContext.RenameNote,
          notePathOrFile: this.currentNewPath,
          oldAttachmentPathOrFile: oldAttachmentFile,
          oldNotePathOrFile: this.vacatedOldPath,
          shouldSkipDuplicateCheck: true
        });
        this.abortSignal.throwIfAborted();
      } else {
        const relativePath = isOldAttachmentFolderAtRoot ? oldAttachmentFile.path : relative(oldAttachmentFolderPath, oldAttachmentFile.path);
        const newFolder = join(newAttachmentFolderPath, dirname(relativePath));
        newAttachmentFilePath = join(newFolder, oldAttachmentFile.name);
      }

      if (oldAttachmentFile.path === newAttachmentFilePath) {
        continue;
      }
      newAttachmentFilePath = await this.vacateAttachmentPath(oldAttachmentFile, newAttachmentFilePath);
      this.abortSignal.throwIfAborted();
      this.map.set(oldAttachmentFile.path, newAttachmentFilePath);
    }
  }

  public get(oldPath: string): null | string {
    return this.map.get(oldPath) ?? null;
  }

  public initBacklinksMap(params: RenameMapInitBacklinksMapParams): void {
    const {
      combinedBacklinksMap,
      path,
      singleBacklinksMap
    } = params;
    buildBacklinksSnapshot<string>({
      backlinks: singleBacklinksMap,
      pathRemapper: (backlinkPath) => this.map.get(backlinkPath) ?? backlinkPath,
      payloadProvider: () => path,
      referenceIdentityKeyProvider: getLinkIdentityKey,
      target: combinedBacklinksMap
    });
  }

  public initOriginalLinksMap(combinedBacklinksMap: Map<string, Map<string, string>>): void {
    for (const oldPathLink of this.oldPathLinks) {
      const oldAttachmentFile = extractReferenceFile({ app: this.app, reference: oldPathLink, sourcePathOrFile: this.oldPath });
      if (!oldAttachmentFile) {
        continue;
      }
      const backlinksMap = new Map<string, Reference[]>([[this.newPath, [oldPathLink]]]);
      this.initBacklinksMap({
        combinedBacklinksMap,
        path: oldAttachmentFile.path,
        singleBacklinksMap: backlinksMap
      });
    }
  }

  public keys(): IterableIterator<string> {
    return this.map.keys();
  }

  public set(oldPath: string, newPath: string): void {
    this.map.set(oldPath, newPath);
  }

  /**
   * Whether an attachment this note links moves with it.
   *
   * It does when no other note links it. It also does when every other note linking it already keeps its
   * attachments where this note is going to. A batch move is a run of single renames, each handled on its own,
   * and moving only an unshared attachment left a shared one behind for good: the first note saw the second
   * still in the old folder, and the last saw the first, already moved and still linking it. A linker that stays
   * behind resolves elsewhere and keeps the attachment where it is.
   *
   * The second rule is skipped when attachment files are renamed, because a renamed attachment takes its name
   * from the one note being moved, which for a shared attachment is just whichever note happened to move last.
   *
   * See https://github.com/mnaoumov/obsidian-advanced-rename-and-delete-handler/issues/5.
   *
   * @param attachmentFile - The attachment this note links.
   * @param newAttachmentFolderPath - The attachment folder this note resolves to at its new path.
   * @returns Whether the attachment moves with this note.
   */
  private async canMoveLinkedAttachment(attachmentFile: TFile, newAttachmentFolderPath: string): Promise<boolean> {
    const backlinks = await getBacklinksOrIndexed(this.app, attachmentFile);
    this.abortSignal.throwIfAborted();
    const linkerPaths = new Set<string>(backlinks.keys());
    linkerPaths.delete(this.oldPath);
    linkerPaths.delete(this.newPath);
    linkerPaths.delete(this.vacatedOldPath);
    linkerPaths.delete(this.currentNewPath);
    if (linkerPaths.size === 0) {
      return true;
    }

    if (this.settingsManager.getSettings().shouldRenameAttachmentFiles) {
      return false;
    }

    for (const linkerPath of linkerPaths) {
      const linkerAttachmentFolderPath = await getAttachmentFolderPath({
        app: this.app,
        context: AttachmentPathContext.RenameNote,
        notePathOrFile: linkerPath
      });
      this.abortSignal.throwIfAborted();
      if (linkerAttachmentFolderPath !== newAttachmentFolderPath) {
        return false;
      }
    }

    return true;
  }

  private followLaterRenames(): void {
    this.currentNewPath = this.renameOriginCursor.resolve(this.newPath);
    this.vacatedOldPath = this.renameOriginCursor.resolveVacatedPath(this.oldPath);
    if (this.currentNewPath !== this.newPath || this.vacatedOldPath !== this.oldPath) {
      getLibDebugger('RenameDeleteHandler:fillRenameMap')(
        `Moving the attachments of ${this.oldPath} -> ${this.newPath} as ${this.vacatedOldPath} -> ${this.currentNewPath}, where later renames put them.`
      );
    }
  }

  private async getOldAttachmentFolderPath(oldFile: TFile): Promise<string> {
    using _registration = registerFiles(this.app, [oldFile]);
    using _cacheRegistration = this.oldCache && oldFile.deleted
      ? registerFileCacheForNonExistingFile({ app: this.app, cache: this.oldCache, pathOrFile: oldFile })
      : undefined;
    return await getAttachmentFolderPath({
      app: this.app,
      context: AttachmentPathContext.RenameNote,
      notePathOrFile: this.vacatedOldPath
    });
  }

  /**
   * Finds the folder to rename on an adapter that tells letter case apart. There a folder whose name differs only in case
   * can belong to another note, so it is looked up by its exact old path.
   *
   * @param oldFile - The note as it was at its old path.
   * @param newAttachmentFolderPath - The attachment folder the note resolves to at its new path.
   * @returns The folder, or `null` when its files have to be moved one by one: the new path is another folder already, or
   * differs in more than the case of the last segment.
   */
  private async getOldAttachmentFolderToRename(oldFile: TFile, newAttachmentFolderPath: string): Promise<null | TFolder> {
    const oldAttachmentFolderPath = await this.getOldAttachmentFolderPath(oldFile);
    const canRename = dirname(oldAttachmentFolderPath) === dirname(newAttachmentFolderPath)
      && isCaseOnlyRename(oldAttachmentFolderPath, newAttachmentFolderPath)
      && !getFolderOrNull({ app: this.app, pathOrFolder: newAttachmentFolderPath });
    return canRename ? getFolderOrNull({ app: this.app, pathOrFolder: oldAttachmentFolderPath }) : null;
  }

  /**
   * Makes the letter case of the note's own attachment folder follow a case-only rename of the note.
   *
   * The folder is renamed as a whole, whether or not the adapter tells letter case apart. On one that does not, the old
   * folder path resolves to the new one, so there is no pair of folders to move files between. On one that does, moving
   * the files one by one would leave the old folder behind, empty, beside the new one. Only the folder's own name is
   * touched, because its ancestors can be shared with other notes. The files inside report their own rename events, which
   * are handled like any other.
   *
   * @param oldFile - The note as it was at its old path.
   * @returns Where the folder is now, or `null` when it was not renamed.
   */
  private async renameOwnAttachmentFolderCase(oldFile: TFile): Promise<null | string> {
    if (!isCaseOnlyRename(this.vacatedOldPath, this.currentNewPath) || !this.settingsManager.getSettings().shouldRenameAttachmentFolder) {
      return null;
    }

    const newAttachmentFolderPath = await getAttachmentFolderPath({
      app: this.app,
      context: AttachmentPathContext.RenameNote,
      notePathOrFile: this.currentNewPath
    });
    const attachmentFolder = getDataAdapterEx(this.app).insensitive
      ? getFolderOrNull({ app: this.app, pathOrFolder: newAttachmentFolderPath })
      : await this.getOldAttachmentFolderToRename(oldFile, newAttachmentFolderPath);
    if (
      !attachmentFolder
      || attachmentFolder.name === basename(newAttachmentFolderPath)
      || !await hasOwnAttachmentFolder({
        app: this.app,
        context: AttachmentPathContext.RenameNote,
        path: this.currentNewPath
      })
    ) {
      return null;
    }

    this.abortSignal.throwIfAborted();
    const renamedAttachmentFolderPath = join(dirname(attachmentFolder.path), basename(newAttachmentFolderPath));
    await this.app.fileManager.renameFile(attachmentFolder, renamedAttachmentFolderPath);
    return renamedAttachmentFolderPath;
  }

  private async vacateAttachmentPath(oldAttachmentFile: TFile, newAttachmentFilePath: string): Promise<string> {
    if (isCaseOnlyRename(oldAttachmentFile.path, newAttachmentFilePath)) {
      const occupant = getFileOrNull({ app: this.app, pathOrFile: newAttachmentFilePath });
      if (!occupant || occupant === oldAttachmentFile) {
        // The path is free, or taken only by the attachment itself, so it is neither a conflict nor unavailable.
        return newAttachmentFilePath;
      }
    }

    if (this.settingsManager.getSettings().shouldDeleteConflictingAttachments) {
      const newAttachmentFile = getFileOrNull({ app: this.app, pathOrFile: newAttachmentFilePath });
      if (newAttachmentFile) {
        getLibDebugger('RenameDeleteHandler:fillRenameMap')(`Removing conflicting attachment ${newAttachmentFile.path}.`);
        await trashSafe(this.app, newAttachmentFile);
      }
      return newAttachmentFilePath;
    }

    const directory = dirname(newAttachmentFilePath);
    const extension = extname(newAttachmentFilePath);
    const baseName = basename(newAttachmentFilePath, extension);
    return this.app.vault.getAvailablePath(join(directory, baseName), extension.slice(1));
  }
}

/**
 * Resolves the settings the handler runs with.
 *
 * There is exactly one contributor — this plugin — which is the whole point of the plugin existing. The
 * library's version of this code had to aggregate a registry of contributors and
 * OR-merge their answers, because every consumer plugin brought its own; here that registry is gone, and
 * so is any question of whose setting wins.
 *
 * What remains is defaulting: the builder returns a `Partial`, so the two predicates and the empty-folder
 * behavior need a value when it does not supply one.
 */
class SettingsManager {
  private readonly settingsBuilder: () => Partial<RenameDeleteHandlerSettings>;

  public constructor(settingsBuilder: () => Partial<RenameDeleteHandlerSettings>) {
    this.settingsBuilder = settingsBuilder;
  }

  public getSettings(): Partial<RenameDeleteHandlerSettings> {
    const builtSettings = this.settingsBuilder();
    return {
      ...builtSettings,
      emptyFolderBehavior: builtSettings.emptyFolderBehavior ?? EmptyFolderBehavior.Keep,
      isNote: (path: string): boolean => builtSettings.isNote?.(path) ?? isNote(path),
      isPathIgnored: (path: string, isFolderPath?: boolean): boolean => builtSettings.isPathIgnored?.(path, isFolderPath) ?? false
    };
  }

  public isNoteEx(path: string): boolean {
    const settings = this.getSettings();
    return settings.isNote?.(path) ?? false;
  }
}

/**
 * Component that handles rename and delete events in Obsidian.
 * It listens to rename and delete events and updates links accordingly.
 * It also handles edge cases such as case-only renames and collisions with existing files.
 */
export class RenameDeleteHandlerComponent extends ComponentEx {
  /**
   * The abort signal component whose signal cancels in-flight rename operations.
   */
  protected readonly abortSignalComponent: AbortSignalComponent;

  /**
   * The Obsidian app instance.
   */
  protected readonly app: App;

  /**
   * Says which attachments a note deletion deleted.
   */
  protected readonly attachmentDeletionReporter: AttachmentDeletionReporter;

  /**
   * An optional reporter invoked once per backlink file whose links are updated during a rename/move,
   * with the running count of processed files and the total. When `null`, no progress is reported.
   */
  protected readonly linkUpdateProgressReporter: LinkUpdateProgressReporter | null;
  /**
   * The notice component used to report updated links to the user.
   */
  protected readonly pluginNoticeComponent: PluginNoticeComponent;
  /**
   * The resource lock component used to guard link updates, or `null` if none is used.
   */
  protected readonly resourceLockComponent: null | ResourceLockComponent;

  /**
   * Builds this plugin's rename/delete handler settings.
   */
  protected readonly settingsBuilder: () => Partial<RenameDeleteHandlerSettings>;

  /**
   * The manager that aggregates rename/delete handler settings across registered plugins.
   */
  protected readonly settingsManager: SettingsManager;

  private backlinkBatch: BacklinkBatch | null = null;

  private readonly deletedMetadataCacheMap = new Map<string, CachedMetadata>();

  private readonly handledRenames = new HandledRenames();

  private readonly interruptedRenameFinisher: InterruptedRenameFinisher;

  private readonly interruptedRenamesMap = new Map<string, InterruptedRename[]>();

  /**
   * Set while {@link moveMany} renames files, whose links it rewrites itself afterwards.
   */
  private isMovingMany = false;

  private readonly postponedLinkUpdatesComponent: PostponedLinkUpdatesComponent;

  private readonly renameJournal = new RenameJournal();

  private readonly rescueDecisionScope = new RescueDecisionScope();

  /**
   * Remembers across a restart which renames still have links to update.
   */
  private readonly unfinishedRenamesComponent: UnfinishedRenamesComponent;

  private readonly userDeletionTracker = new UserDeletionTracker();

  /**
   * Creates an instance of RenameDeleteHandlerComponent.
   *
   * @param params - The parameters for the RenameDeleteHandlerComponent.
   */
  public constructor(params: RenameDeleteHandlerComponentConstructorParams) {
    super();
    this.abortSignalComponent = params.abortSignalComponent;
    this.app = params.app;
    this.attachmentDeletionReporter = params.attachmentDeletionReporter;
    this.linkUpdateProgressReporter = params.linkUpdateProgressReporter ?? null;
    this.resourceLockComponent = params.resourceLockComponent;
    this.pluginNoticeComponent = params.pluginNoticeComponent;
    this.settingsBuilder = params.settingsBuilder;
    this.settingsManager = new SettingsManager(this.settingsBuilder);
    this.unfinishedRenamesComponent = new UnfinishedRenamesComponent({
      finishRenames: (renames): Promise<void> => this.interruptedRenameFinisher.finish(renames),
      openStore: (): Promise<UnfinishedRenamesStore> => LocalDataStore.open({ pluginId: params.pluginId, storeId: UNFINISHED_RENAMES_STORE_ID, vaultId: this.app.appId })
    });
    this.postponedLinkUpdatesComponent = new PostponedLinkUpdatesComponent({
      pluginNoticeComponent: this.pluginNoticeComponent,
      unfinishedRenamesComponent: this.unfinishedRenamesComponent
    });
    this.interruptedRenameFinisher = new InterruptedRenameFinisher({
      abortSignalComponent: this.abortSignalComponent,
      app: this.app,
      pluginNoticeComponent: this.pluginNoticeComponent,
      postponedLinkUpdatesComponent: this.postponedLinkUpdatesComponent,
      // Opened before the first rename this component can see, so a file renamed while the record is read is followed.
      renameJournalCursor: this.renameJournal.openCursor(),
      resourceLockComponent: this.resourceLockComponent,
      shouldShowNotice: (): boolean => this.settingsManager.getSettings().shouldShowLinkUpdateNotice !== false,
      shouldUpdateFileNameAliases: (): boolean | null => this.settingsManager.getSettings().shouldUpdateFileNameAliases ?? null
    });
  }

  /**
   * Moves many files at once, the way a script outside Obsidian would, and keeps every link pointing where it
   * pointed. First every link that a move affects is resolved, while the vault is still as it was: each moved
   * note's own links and every link to a moved file. Then all files move with no link update in between, and
   * each affected note is rewritten once, from that snapshot, against the final layout.
   *
   * Unlike {@link runInBatch}, nothing is done per file except the rename itself: attachments do not follow their
   * note implicitly, so put them in `plan` too. Links held in canvas files are not followed.
   *
   * @param plan - Each file to move, by its current path, with the path to move it to. No target may exist yet.
   * @returns A {@link Promise} that resolves once every file is moved and every affected note rewritten.
   */
  public async moveMany(plan: ReadonlyMap<string, string>): Promise<void> {
    if (this.isMovingMany || this.backlinkBatch) {
      throw new Error('A rename batch is already running.');
    }

    for (const [oldPath, newPath] of plan) {
      if (!getFileOrNull({ app: this.app, pathOrFile: oldPath })) {
        throw new Error(`Cannot move ${oldPath}: no such file.`);
      }
      if (this.app.vault.getAbstractFileByPath(newPath)) {
        throw new Error(`Cannot move ${oldPath} to ${newPath}: the target exists.`);
      }
    }

    // For each affected note: each of its links to a file, keyed by where the link sits, with the file it resolves to.
    const snapshot = new Map<string, Map<string, string>>();
    /*
     * The affected notes come from the backlink index, not from `metadataCache.resolvedLinks`. Obsidian fills a
     * note's `resolvedLinks` entry a step after it parses the note, so a note parsed just before the call can be
     * missing there: on a busy Android emulator a note holding links to two moved files was left out and never
     * rewritten (2026-11-01). The index reads the parsed cache itself.
     */
    const sourcePaths = new Set(plan.keys());
    for (const oldPath of plan.keys()) {
      for (const backlinkPath of getBacklinksForFileOrPath(this.app, oldPath).data.keys()) {
        sourcePaths.add(backlinkPath);
      }
    }
    for (const sourcePath of sourcePaths) {
      const cache = this.app.metadataCache.getCache(sourcePath);
      if (!cache) {
        continue;
      }
      const linkTargets = new Map<string, string>();
      for (const reference of getReferences({ cache })) {
        const target = extractReferenceFile({ app: this.app, reference, sourcePathOrFile: sourcePath });
        if (target && (plan.has(sourcePath) || plan.has(target.path))) {
          linkTargets.set(getReferenceKey(reference), target.path);
        }
      }
      if (linkTargets.size > 0) {
        snapshot.set(sourcePath, linkTargets);
      }
    }

    const unfinishedRenamesHold = this.unfinishedRenamesComponent.hold();
    try {
      await this.moveFiles(plan);
      await this.rewriteMovedFiles(plan, snapshot);
    } finally {
      unfinishedRenamesHold.release();
    }
  }

  /**
   * Loads the component
   */
  public override onload(): void {
    this.registerEvent(this.app.vault.on('delete', this.handleDelete.bind(this)));
    this.registerEvent(this.app.vault.on('rename', this.handleRename.bind(this)));
    this.registerEvent(this.app.metadataCache.on('deleted', this.handleMetadataDeleted.bind(this)));
    this.addChild(this.postponedLinkUpdatesComponent);
    this.addChild(this.unfinishedRenamesComponent);

    this.addChild(
      new FileManagerRunAsyncLinkUpdatePatchComponent({
        app: this.app,
        fileManager: this.app.fileManager,
        settingsManager: this.settingsManager
      })
    );

    this.addChild(
      new DeleteProtectionPatchComponent({
        app: this.app,
        attachmentDeletionReporter: this.attachmentDeletionReporter,
        pluginNoticeComponent: this.pluginNoticeComponent,
        rescueDecisionScope: this.rescueDecisionScope,
        settingsManager: this.settingsManager,
        userDeletionTracker: this.userDeletionTracker
      })
    );
  }

  /**
   * Runs `operation`, which renames many files, and rewrites each note that links to them once, after all of
   * them, instead of once per renamed file. Every rename still moves its file and attachments, and rewrites the
   * renamed note's own links, as it happens; only the rewrites of other notes' links are held back
   * ({@link BacklinkBatch}). A vault-wide move that touches a big list note hundreds of times touches it once.
   * If the operation fails, completed renames are finalized before its original error is rethrown.
   *
   * @param operation - Performs the renames. A rename must not reuse a path another rename in it frees.
   * @returns A {@link Promise} that resolves once every held-back link is rewritten.
   */
  public async runInBatch(operation: () => Promise<void>): Promise<void> {
    if (this.backlinkBatch) {
      throw new Error('A rename batch is already running.');
    }

    const backlinkBatch = new BacklinkBatch();
    this.backlinkBatch = backlinkBatch;
    // The batch rewrites links after its last rename's job is done.
    const unfinishedRenamesHold = this.unfinishedRenamesComponent.hold();
    let operationFailure: BatchOperationFailure | null = null;
    try {
      await operation();
    } catch (error) {
      operationFailure = { error };
    }

    try {
      await this.finalizeRenameBatch(backlinkBatch);
    } catch (error) {
      if (!operationFailure) {
        throw error;
      }
      // Report a finalization failure without replacing the caller's original rejection.
      printError(new Error('Failed to finalize a failed rename batch.', { cause: error }));
    } finally {
      unfinishedRenamesHold.release();
    }
    if (operationFailure) {
      throw operationFailure.error;
    }
  }

  /**
   * Stops every File Explorer from re-sorting until the returned function is called, which sorts each once.
   *
   * @returns The function that restores sorting.
   */
  private deferFileExplorerSorting(): () => void {
    const views = this.app.workspace.getLeavesOfType(FILE_EXPLORER_VIEW_TYPE).map((leaf): unknown => leaf.view).filter(isSortableView);
    const requestSorts = views.map((view) => view.requestSort);
    for (const view of views) {
      // The view's own property shadows the debounced sort; the original is put back below.
      Object.assign(view, { requestSort: noop });
    }
    return (): void => {
      for (const [index, view] of views.entries()) {
        Object.assign(view, { requestSort: requestSorts[index] ?? noop });
        view.requestSort();
      }
    };
  }

  private async finalizeRenameBatch(backlinkBatch: BacklinkBatch): Promise<void> {
    try {
      // The batch's rename handlers are queued; each adds its snapshot to the batch when it runs.
      await flushQueue();
    } finally {
      this.backlinkBatch = null;
    }

    await editRenameBacklinksOrPostpone({
      abortSignal: this.abortSignalComponent.abortSignal,
      app: this.app,
      getNewTargetPath: (oldTargetPath) => backlinkBatch.resolve(oldTargetPath),
      linkUpdateProgressReporter: this.linkUpdateProgressReporter,
      pluginNoticeComponent: this.pluginNoticeComponent,
      postponedLinkUpdatesComponent: this.postponedLinkUpdatesComponent,
      renameJournal: this.renameJournal,
      resourceLockComponent: this.resourceLockComponent,
      shouldUpdateFileNameAliases: this.settingsManager.getSettings().shouldUpdateFileNameAliases,
      snapshot: backlinkBatch.getResolvedSnapshot()
    });

    /*
     * A renamed note's own links were rewritten when it moved, against the vault as it stood then. A link to a
     * file that moved LATER in the batch was missed both ways: it no longer resolved from the note's new folder
     * when the target moved, so it was not in the target's snapshot either. Resolve each still-dangling link from
     * where the note was before the batch, and follow the target through the batch's renames.
     */
    const postponedLinkUpdates: PostponedLinkUpdate[] = [];
    for (const [currentPath, originalPath] of backlinkBatch.getRenamedFiles()) {
      if (!isNote(currentPath) || !getFileOrNull({ app: this.app, pathOrFile: currentPath })) {
        continue;
      }
      try {
        await this.repairDanglingReferences(currentPath, originalPath, (path) => backlinkBatch.resolve(path));
      } catch (error) {
        if (!isFileSystemTimeoutError(error)) {
          throw error;
        }
        const cursor = this.renameJournal.openCursor();
        postponedLinkUpdates.push({
          dispose: cursor.dispose,
          getNotePath: () => cursor.resolve(currentPath),
          update: () => this.repairDanglingReferences(cursor.resolve(currentPath), originalPath, (path) => cursor.resolve(backlinkBatch.resolve(path)))
        });
      }
    }
    this.postponedLinkUpdatesComponent.postpone(postponedLinkUpdates);
  }

  private handleDelete(file: TAbstractFile): void {
    // Asked inside the event: the tracker knows only while the deletion is running.
    const isUserDeletion = this.userDeletionTracker.isUserDeletion(file);

    /*
     * Entered synchronously, as the deletion is ENQUEUED rather than as it runs. A folder deletion is
     * replayed before these handlers are queued, and the replay's own scope closes as soon as it returns
     * — so entering here is what carries the user's answers across the gap to the handlers the replay
     * just produced. See `RescueDecisionScope`.
     */
    this.rescueDecisionScope.enter();
    this.attachmentDeletionReporter.enter();

    addToQueue({
      operationFunction: async (abortSignal) => {
        try {
          await new DeleteHandler({
            abortSignal,
            app: this.app,
            attachmentDeletionReporter: this.attachmentDeletionReporter,
            deletedMetadataCacheMap: this.deletedMetadataCacheMap,
            file,
            isUserDeletion,
            pluginNoticeComponent: this.pluginNoticeComponent,
            rescueDecisionScope: this.rescueDecisionScope,
            settingsManager: this.settingsManager
          }).handle();
        } finally {
          /*
           * Reached even when the handler throws or aborts: the queue runs every item it accepted, and
           * an operation that failed still has to close the scope its enqueueing opened.
           */
          this.rescueDecisionScope.exit();
          this.attachmentDeletionReporter.exit();
        }
      },
      operationName: `Handle delete: ${file.path}`
    });
  }

  /**
   * Queues the work for a renamed file, if there is any for this plugin.
   *
   * @param file - The file, at its new path.
   * @param oldPath - The path it left.
   * @returns Whether the rename is written down as one whose links this plugin updates.
   */
  private handleFileRename(file: TFile, oldPath: string): boolean {
    const newPath = file.path;

    getLibDebugger('RenameDeleteHandler:handleRename')(`Handle Rename ${oldPath} -> ${newPath}`);
    if (this.handledRenames.has(oldPath, newPath)) {
      this.handledRenames.delete(oldPath, newPath);
      // An attachment that a note's job moved: the same job still has to rewrite the links to it.
      this.unfinishedRenamesComponent.record({ newPath, oldPath });
      return true;
    }

    /*
     * A rename occurring inside a foreign plugin's in-flight locked transaction (which locks the
     * affected folder subtree, e.g. `Advanced Note Composer`'s folder merge) is orchestrated by that
     * transaction's owner, which takes responsibility for its own link consistency. Reacting to it
     * here would (a) perturb Obsidian's native post-rename link update and leave links dangling, and
     * (b) collide with the foreign transaction — an async abort from this handler aborts an
     * already-committed transaction, throwing "Cannot roll back a committed transaction". This
     * handler's own attachment moves are already excluded above via `handledRenames`, so a lock still
     * held here always belongs to a foreign operation; stay out of its way. See
     * https://github.com/mnaoumov/obsidian-advanced-note-composer/issues/146.
     */
    if (isResourceLockedForPathByAncestor(this.app, oldPath) || isResourceLockedForPathByAncestor(this.app, newPath)) {
      getLibDebugger('RenameDeleteHandler:handleRename')(
        `Skipping rename handler of ${oldPath} -> ${newPath} as it occurs inside a foreign locked transaction.`
      );
      return false;
    }

    const settings = this.settingsManager.getSettings();
    if (!settings.shouldHandleRenames && !settings.shouldRenameAttachmentFolder && !settings.shouldRenameAttachmentFiles) {
      return false;
    }

    if (this.isNoOpRename(settings, oldPath, newPath)) {
      getLibDebugger('RenameDeleteHandler:handleRename')(
        `Skipping rename handler of ${oldPath} -> ${newPath} as it is not a note and there is nothing to do with link updates disabled.`
      );
      return false;
    }

    if (settings.isPathIgnored?.(oldPath)) {
      getLibDebugger('RenameDeleteHandler:handleRename')(`Skipping rename handler of old path ${oldPath} as the path is ignored.`);
      return false;
    }

    if (settings.isPathIgnored?.(newPath)) {
      getLibDebugger('RenameDeleteHandler:handleRename')(`Skipping rename handler of new path ${newPath} as the path is ignored.`);
      return false;
    }

    const oldCache = this.app.metadataCache.getCache(oldPath) ?? this.app.metadataCache.getCache(newPath);
    /*
     * Synchronous, inside the vault `rename` event, so a folder rename of F files runs F of these back to back
     * before anything yields. Obsidian's `getBacklinksForFile` would make each one a whole-vault walk that
     * resolves every reference; the index compares one hash per note and resolves only the references of the
     * notes that could link here.
     */
    const oldPathBacklinksMap = getBacklinksForFileOrPath(this.app, getBacklinkLookupPath(oldPath, newPath)).data;
    // Taken with the capture above, so the job can follow a linking note renamed before it gets to run.
    const renameJournalCursor = this.renameJournal.openCursor();
    /*
     * Never advanced, so the attachment move can follow the note and the folder it left through every rename since
     * this one, such as `Folder notes` renaming the note's folder from this very event (issue #11).
     */
    const renameOriginCursor = this.renameJournal.openCursor();
    // Held until the job is done, so a rename that Obsidian is closed in the middle of is finished on the next load.
    const unfinishedRenamesHold = settings.shouldHandleRenames ? this.unfinishedRenamesComponent.hold() : null;
    if (unfinishedRenamesHold) {
      this.unfinishedRenamesComponent.record({ newPath, oldPath });
    }
    addToQueue({
      abortSignal: this.abortSignalComponent.abortSignal,
      operationFunction: async (abortSignal) => {
        try {
          await new RenameHandler({
            abortSignal,
            app: this.app,
            backlinkBatch: this.backlinkBatch,
            handledRenames: this.handledRenames,
            interruptedRenamesMap: this.interruptedRenamesMap,
            linkUpdateProgressReporter: this.linkUpdateProgressReporter,
            newPath,
            oldCache,
            oldPath,
            oldPathBacklinksMap,
            pluginNoticeComponent: this.pluginNoticeComponent,
            postponedLinkUpdatesComponent: this.postponedLinkUpdatesComponent,
            renameJournal: this.renameJournal,
            renameJournalCursor,
            renameOriginCursor,
            resourceLockComponent: this.resourceLockComponent,
            settingsManager: this.settingsManager
          }).handle();
        } finally {
          renameJournalCursor.dispose();
          renameOriginCursor.dispose();
          unfinishedRenamesHold?.release();
        }
      },
      operationName: `Handle rename: ${oldPath} -> ${newPath}`
    });
    return unfinishedRenamesHold !== null;
  }

  private handleMetadataDeleted(file: TAbstractFile, previousCache: CachedMetadata | null): void {
    new MetadataDeletedHandler({
      deletedMetadataCacheMap: this.deletedMetadataCacheMap,
      file,
      previousCache,
      settingsManager: this.settingsManager
    }).handle();
  }

  private handleRename(file: TAbstractFile, oldPath: string): void {
    // Before every early return: a queued job may still name this file by the path it just left.
    this.renameJournal.record(oldPath, file.path);
    if (this.isMovingMany) {
      if (isFile(file)) {
        this.unfinishedRenamesComponent.record({ newPath: file.path, oldPath });
      }
      return;
    }
    this.backlinkBatch?.recordRename(oldPath, file.path);

    if (!isFile(file)) {
      return;
    }

    if (!this.handleFileRename(file, oldPath)) {
      // Not this plugin's to update, but a job already queued may still need to know where the file went.
      this.unfinishedRenamesComponent.record({ isFollowedOnly: true, newPath: file.path, oldPath });
    }
  }

  /**
   * With link rewriting off, the handler's only remaining jobs are moving a NOTE's attachments and pruning
   * the folder a moved file vacated. A non-note rename needs neither when empty folders are kept, so there
   * is nothing to queue.
   *
   * @param settings - The aggregated rename/delete handler settings.
   * @param oldPath - The path the file was renamed from.
   * @param newPath - The path the file was renamed to.
   * @returns `true` when the handler would do no work for this rename.
   */
  private isNoOpRename(settings: Partial<RenameDeleteHandlerSettings>, oldPath: string, newPath: string): boolean {
    return !settings.shouldHandleRenames
      && !(settings.isNote?.(oldPath) ?? false)
      && !(settings.isNote?.(newPath) ?? false)
      && (settings.emptyFolderBehavior ?? EmptyFolderBehavior.Keep) === EmptyFolderBehavior.Keep;
  }

  /**
   * Moves the files of {@link moveMany}, with no link update in between, and cleans up the folders they leave.
   *
   * @param plan - The moves, by old path.
   */
  private async moveFiles(plan: ReadonlyMap<string, string>): Promise<void> {
    /*
     * The File Explorer re-sorts every folder it shows after each rename it sees, which costs time in proportion to
     * the size of the vault: 4,096 renames out of one folder spent most of ten minutes sorting. It sorts once, after.
     */
    const restoreSorting = this.deferFileExplorerSorting();

    const oldFolderPaths = new Set<string>();
    this.isMovingMany = true;
    try {
      for (const [oldPath, newPath] of plan) {
        const folderPath = dirname(newPath);
        if (!getFolderOrNull({ app: this.app, pathOrFolder: folderPath })) {
          await createFolderSafe(this.app, folderPath);
        }
        oldFolderPaths.add(dirname(oldPath));
        await this.app.vault.rename(getFile({ app: this.app, pathOrFile: oldPath }), newPath);
      }

      await cleanupEmptyFolders({
        app: this.app,
        emptyFolderBehavior: this.settingsManager.getSettings().emptyFolderBehavior ?? EmptyFolderBehavior.Keep,
        folderPaths: [...oldFolderPaths]
      });
    } finally {
      this.isMovingMany = false;
      restoreSorting();
    }
  }

  /**
   * Rewrites the links of a note renamed in a batch that name no file from where the note is now.
   *
   * @param notePath - Where the note is now.
   * @param originalPath - Where it was before the batch.
   * @param resolveTargetPath - Follows a path from before the batch to where its file is now.
   */
  private async repairDanglingReferences(notePath: string, originalPath: string, resolveTargetPath: (path: string) => string): Promise<void> {
    await editReferences({
      app: this.app,
      pathOrFile: notePath,
      pluginNoticeComponent: this.pluginNoticeComponent,
      referenceConverter: (reference) => {
        const { linkPath } = splitSubpath(reference.link);
        if (!linkPath || this.app.metadataCache.getFirstLinkpathDest(linkPath, notePath)) {
          return null;
        }
        const oldTargetPath = join(dirname(originalPath), linkPath);
        const newTargetPath = [resolveTargetPath(oldTargetPath), resolveTargetPath(`${oldTargetPath}.md`)]
          .find((path) => getFileOrNull({ app: this.app, pathOrFile: path }) !== null);
        if (!newTargetPath) {
          return null;
        }
        return updateLink(normalizeOptionalProperties<UpdateLinkParams>({
          app: this.app,
          newSourcePathOrFile: notePath,
          newTargetPathOrFile: newTargetPath,
          oldTargetPathOrFile: oldTargetPath,
          reference,
          shouldUpdateFileNameAlias: this.settingsManager.getSettings().shouldUpdateFileNameAliases
        }));
      },
      resourceLockComponent: this.resourceLockComponent,
      shouldFailOnMissingFile: false
    });
  }

  /**
   * Rewrites the links of every note {@link moveMany} affects, once all files are moved.
   *
   * @param plan - The moves, by old path.
   * @param snapshot - For each affected note, its links, keyed by where they sit, with the path each resolved to
   * before the moves.
   */
  private async rewriteMovedFiles(plan: ReadonlyMap<string, string>, snapshot: ReadonlyMap<string, Map<string, string>>): Promise<void> {
    // Each note is its own file, so the rewrites are independent; a few at a time keep the file system busy.
    const pending = [...snapshot];
    const postponedLinkUpdates: PostponedLinkUpdate[] = [];
    // All of them end before this does, because the caller forgets the renames after it.
    const results = await Promise.allSettled(Array.from({ length: MOVE_MANY_REWRITE_CONCURRENCY }, async () => {
      for (let next = pending.pop(); next; next = pending.pop()) {
        const postponedLinkUpdate = await this.rewriteMovedReferencesOrGetPostponed(plan, ...next);
        if (postponedLinkUpdate) {
          postponedLinkUpdates.push(postponedLinkUpdate);
        }
      }
    }));
    this.postponedLinkUpdatesComponent.postpone(postponedLinkUpdates);
    const failure = results.find((result) => result.status === 'rejected');
    if (failure) {
      throw failure.reason;
    }
  }

  /**
   * Rewrites one note's links after {@link moveMany}, from the snapshot taken before the moves.
   *
   * @param params - Where the note was and is, and how to find what its links named before and name now.
   * @returns A {@link Promise} that resolves once the note is rewritten.
   */
  private async rewriteMovedReferences(params: RenameDeleteHandlerComponentRewriteMovedReferencesParams): Promise<void> {
    const { getNewTargetPath, getOldTargetPath, newSourcePath, oldSourcePath } = params;
    const shouldUpdateFileNameAlias = this.settingsManager.getSettings().shouldUpdateFileNameAliases;
    await editReferences({
      app: this.app,
      pathOrFile: newSourcePath,
      pluginNoticeComponent: this.pluginNoticeComponent,
      referenceConverter: (reference) => {
        const oldTargetPath = getOldTargetPath(reference);
        if (oldTargetPath === null) {
          return null;
        }
        return updateLink(normalizeOptionalProperties<UpdateLinkParams>({
          app: this.app,
          newSourcePathOrFile: newSourcePath,
          newTargetPathOrFile: getNewTargetPath(oldTargetPath),
          oldSourcePathOrFile: oldSourcePath,
          oldTargetPathOrFile: oldTargetPath,
          reference,
          shouldUpdateFileNameAlias
        }));
      },
      resourceLockComponent: this.resourceLockComponent
    });
  }

  /**
   * Rewrites one note's links after {@link moveMany}, and hands the rewrite back for later when the vault is too busy.
   *
   * @param plan - The moves, by old path.
   * @param oldSourcePath - The path the note had before the moves.
   * @param linkTargets - Its links, keyed by where they sit, with the path each resolved to before the moves.
   * @returns The rewrite to try again later, or `null` once the note is rewritten.
   */
  private async rewriteMovedReferencesOrGetPostponed(
    plan: ReadonlyMap<string, string>,
    oldSourcePath: string,
    linkTargets: Map<string, string>
  ): Promise<null | PostponedLinkUpdate> {
    const newSourcePath = plan.get(oldSourcePath) ?? oldSourcePath;
    try {
      await this.rewriteMovedReferences({
        getNewTargetPath,
        getOldTargetPath: (reference) => linkTargets.get(getReferenceKey(reference)) ?? null,
        newSourcePath,
        oldSourcePath
      });
      return null;
    } catch (error) {
      if (!isFileSystemTimeoutError(error)) {
        throw error;
      }
    }

    // By the later try the note can be edited, which moves its links, so they are known by their text from here on.
    const cache = this.app.metadataCache.getCache(newSourcePath);
    const oldTargetPaths = new Map<string, string>();
    for (const reference of cache ? getReferences({ cache }) : []) {
      const oldTargetPath = linkTargets.get(getReferenceKey(reference));
      if (oldTargetPath !== undefined) {
        oldTargetPaths.set(getLinkIdentityKey(reference), oldTargetPath);
      }
    }

    const cursor = this.renameJournal.openCursor();
    return {
      dispose: cursor.dispose,
      getNotePath: (): string => cursor.resolve(newSourcePath),
      update: async (): Promise<void> => {
        const notePath = cursor.resolve(newSourcePath);
        if (!getFileOrNull({ app: this.app, pathOrFile: notePath })) {
          return;
        }
        await this.rewriteMovedReferences({
          getNewTargetPath: (oldTargetPath) => cursor.resolve(getNewTargetPath(oldTargetPath)),
          getOldTargetPath: (reference) => oldTargetPaths.get(getLinkIdentityKey(reference)) ?? null,
          newSourcePath: notePath,
          oldSourcePath
        });
      }
    };

    function getNewTargetPath(oldTargetPath: string): string {
      return plan.get(oldTargetPath) ?? oldTargetPath;
    }
  }
}

/**
 * Tells whether a file is on disk, waiting out a busy vault.
 *
 * @param app - The Obsidian app instance.
 * @param path - The path to look at.
 * @returns Whether something is there.
 */
async function checkExistsOnDisk(app: App, path: string): Promise<boolean> {
  return await retryOnFileSystemTimeout({
    operationFunction: () => app.vault.adapter.exists(path),
    operationName: `Check ${path}`
  });
}

/**
 * Moves an attachment a deletion would otherwise strand to wherever the consuming plugin says it belongs.
 *
 * Shared by both delete paths — the note delete in {@link DeleteHandler} and the folder delete replayed by
 * {@link DeleteProtectionPatchComponent} — because both reach the same point: {@link deleteIfNotUsed} has
 * decided the attachment must survive, and without this it would survive in a folder nothing owns any more.
 *
 * A consumer that does not implement {@link RenameDeleteHandlerSettings.getRescuePath}, or that answers
 * `null`, gets exactly the behavior it had before this existed: the attachment stays put.
 *
 * @param params - The parameters for the function.
 * @returns A {@link Promise} that resolves to whether the attachment was moved.
 */
async function didRescueStillUsedAttachment(params: DidRescueStillUsedAttachmentParams): Promise<boolean> {
  const settings = params.settingsManager.getSettings();
  if (!settings.getRescuePath) {
    return false;
  }

  const attachmentPath = params.rescueParams.file.path;
  const rescueDestination = await settings.getRescuePath({
    attachmentPath,
    rescueDecisionScope: params.rescueDecisionScope,
    survivingNotePaths: params.rescueParams.survivingNotePaths
  });

  if (rescueDestination === null) {
    getLibDebugger('RenameDeleteHandler:didRescueStillUsedAttachment')(`No rescue path for ${attachmentPath}; keeping it where it is.`);
    return false;
  }

  const unitFolderMove = planUnitFolderMove({
    rescueDestination,
    rootFolderPath: params.rootFolderPath
  });

  if (rescueDestination.unitFolderPath !== null && !unitFolderMove) {
    /*
     * The attachment is one file of a folder that has to travel whole, and that folder is not going
     * anywhere — it already sits at its destination, or it is the very folder being deleted. Moving the
     * lone file out would split the unit, which is exactly the damage this understands how to avoid, so
     * the attachment is kept where it is instead.
     */
    getLibDebugger('RenameDeleteHandler:didRescueStillUsedAttachment')(
      `${attachmentPath} belongs to the attachment unit folder ${rescueDestination.unitFolderPath}, which cannot move; keeping it where it is.`
    );
    return false;
  }

  try {
    /*
     * An attachment designated as part of a unit travels as the whole folder. Moving the lone file would
     * leave its siblings behind and the unit arrives broken — the defect this branch exists to fix.
     *
     * `renameSafe` creates the destination folder, resolves a collision via `getSafeRenamePath`, and moves
     * through `app.fileManager.renameFile`, so the surviving notes' links follow the attachment either way.
     */
    const newAttachmentPath = unitFolderMove
      ? await moveUnitFolder({
        app: params.app,
        attachmentPath,
        unitFolderMove
      })
      : await renameSafe({
        app: params.app,
        newPath: rescueDestination.attachmentPath,
        oldPathOrAbstractFile: params.rescueParams.file
      });

    if (newAttachmentPath === null || newAttachmentPath === attachmentPath) {
      /*
       * The attachment is already where it belongs — or its unit folder could not be resolved. The former
       * is the normal second look at a file the folder delete just rescued: the owning note's own deletion
       * is reported afterwards and walks its links again. Nothing moved, so nothing is claimed — the caller
       * keeps it in place, which is the truth.
       */
      getLibDebugger('RenameDeleteHandler:didRescueStillUsedAttachment')(`${attachmentPath} already sits at its rescue path; nothing to move.`);
      return false;
    }

    /*
     * The move fires `vault.on('rename')`, so this handler's own `RenameHandler` picks it up like any other
     * attachment move. It is deliberately NOT registered in `handledRenames`:
     * `FileManagerRunAsyncLinkUpdatePatchComponent` already discards Obsidian's native link update while
     * `shouldHandleRenames` is on, so suppressing the handler as well would leave dangling exactly the links
     * this rescue exists to preserve. Let the rewrite settle before the delete walk carries on.
     */
    await waitForPendingLinkUpdates(params.app);

    getLibDebugger('RenameDeleteHandler:didRescueStillUsedAttachment')(`Rescued ${attachmentPath} to ${newAttachmentPath}.`);
    params.pluginNoticeComponent.showNotice(`Attachment ${attachmentPath} is still used by other notes. It was moved to ${newAttachmentPath}.`);
    return true;
  } catch (error) {
    /*
     * A rescue that half happened must not read as success — reporting `false` falls back to keeping the
     * attachment in place with the `attachmentIsStillUsed` notice, which is still safe.
     */
    printError(new Error(`Failed to rescue ${attachmentPath} to ${unitFolderMove?.newFolderPath ?? rescueDestination.attachmentPath}`, { cause: error }));
    return false;
  }
}

/**
 * Rewrites, in each linking note of `snapshot`, the links that pointed at a renamed file, so they point at its new
 * path. Used per rename, and once for a whole batch ({@link BacklinkBatch}).
 *
 * A linking note the busy vault times out on, retries included, does not stop the others: it is left as it was and
 * handed back.
 *
 * @param params - The snapshot and how to find each renamed file's new path.
 * @returns The part of the snapshot that was not rewritten because the vault was too busy.
 */
async function editRenameBacklinks(params: EditRenameBacklinksParams): Promise<Map<string, Map<string, string>>> {
  const renamedFilePaths = getObsidianLibState('renamedFilePaths', new Set<string>()).value;
  const renamedLinks = getObsidianLibState('renamedLinkPaths', new Set<string>()).value;
  const linkIndexes = new Map<string, number>();
  const snapshot = new Map<string, Map<string, string>>();
  const timedOutHolders = new Map<string, Map<string, string>>();
  const openFilePaths = getOpenFilePaths(params.app);
  for (const [backlinkPath, linkKeyToPathMap] of params.snapshot) {
    try {
      const shouldEdit = await retryOnFileSystemTimeout({
        abortSignal: params.abortSignal,
        operationFunction: () => shouldEditHolder(backlinkPath, linkKeyToPathMap),
        operationName: `Read ${backlinkPath}`
      });
      if (shouldEdit) {
        snapshot.set(backlinkPath, linkKeyToPathMap);
      }
    } catch (error) {
      if (!isFileSystemTimeoutError(error)) {
        throw error;
      }
      timedOutHolders.set(backlinkPath, linkKeyToPathMap);
    }
  }

  const total = snapshot.size;
  while (snapshot.size > 0) {
    try {
      await editBacklinksSnapshot(normalizeOptionalProperties<EditBacklinksSnapshotParams<string>>({
        abortSignal: params.abortSignal,
        app: params.app,
        linkUpdateProgressReporter: ({ currentPath }) => {
          snapshot.delete(currentPath);
          params.linkUpdateProgressReporter?.({ currentPath, processed: total - snapshot.size, total });
        },
        pluginNoticeComponent: params.pluginNoticeComponent,
        referenceConverter,
        referenceIdentityKeyProvider: getLinkIdentityKey,
        resourceLockComponent: params.resourceLockComponent,
        shouldFailOnMissingFile: false,
        // The converter logs every link it declines, so it has to be shown the ones the snapshot does not name.
        shouldVisitUnmatchedReferences: true,
        snapshot
      }));
    } catch (error) {
      // The library edits the notes one by one, in order, and reports each one it is done with, so the first left failed.
      const [timedOutHolder] = snapshot;
      if (!isFileSystemTimeoutError(error) || !timedOutHolder) {
        throw error;
      }
      const [backlinkPath, linkKeyToPathMap] = timedOutHolder;
      timedOutHolders.set(backlinkPath, linkKeyToPathMap);
      snapshot.delete(backlinkPath);
      forgetUpdatedLinks(backlinkPath);
    }
  }

  return timedOutHolders;

  async function shouldEditHolder(backlinkPath: string, linkKeyToPathMap: Map<string, string>): Promise<boolean> {
    /*
     * The library locks a holder before it reads it, and the lock shows in the holder's tab and refuses typing. The
     * renamed note is always a holder of its own links, so every rename of an open note flashed the lock, even when
     * nothing in it changed (issue #13). An open holder is therefore checked without the lock first. A closed one is
     * not: its lock shows nowhere, and checking it would read every holder of a mass rename twice.
     */
    return (!isCanvasFile(backlinkPath) || await shouldEditCanvasHolder(params.app, backlinkPath, linkKeyToPathMap))
      && (!openFilePaths.has(backlinkPath) || await shouldEditMarkdownHolder(params, backlinkPath, linkKeyToPathMap));
  }

  function referenceConverter({ payload: oldAttachmentPath, reference, sourcePath: newBacklinkPath }: BacklinkConversionParams<string>): null | string {
    /*
     * Obsidian's canvas plugin re-points a file node at a moved file by itself, so a canvas's file nodes are left to
     * it. Rewriting one here would race that plugin; only the text nodes are this handler's to rewrite.
     */
    if (isCanvasFileNodeReference(reference)) {
      return null;
    }

    const linkIndex = (linkIndexes.get(newBacklinkPath) ?? 0) + 1;
    linkIndexes.set(newBacklinkPath, linkIndex);

    if (!oldAttachmentPath) {
      /*
       * A link that is not in the snapshot was either never ours to rewrite, or was already
       * rewritten by someone else (leaving it correct). Either way there is nothing to do -
       * but log it, because a silent skip here is exactly how
       * https://github.com/mnaoumov/obsidian-custom-attachment-location/issues/60 stayed
       * invisible: every skipped link left a broken embed and reported nothing.
       */
      getLibDebugger('RenameDeleteHandler:updateBacklinks')(
        `No snapshot entry for link ${toJson(reference)} in ${newBacklinkPath}; leaving it unchanged.`
      );
      return null;
    }

    renamedFilePaths.add(newBacklinkPath);
    renamedLinks.add(`${newBacklinkPath}//${String(linkIndex)}`);

    return updateLink(normalizeOptionalProperties<UpdateLinkParams>({
      app: params.app,
      newSourcePathOrFile: newBacklinkPath,
      newTargetPathOrFile: params.getNewTargetPath(oldAttachmentPath),
      oldTargetPathOrFile: oldAttachmentPath,
      reference,
      shouldUpdateFileNameAlias: params.shouldUpdateFileNameAliases
    }));
  }
}

/**
 * Runs {@link editRenameBacklinks}, and keeps each linking note the busy vault timed out on to be rewritten later.
 *
 * @param params - The rewrite's parameters, and where to keep what is left.
 */
async function editRenameBacklinksOrPostpone(params: EditRenameBacklinksOrPostponeParams): Promise<void> {
  // Taken before the rewrite, so a linking note renamed while the others are rewritten is followed.
  const holderCursor = params.renameJournal.openCursor();
  try {
    const timedOutHolders = await editRenameBacklinks(params);
    params.postponedLinkUpdatesComponent.postpone(
      [...timedOutHolders].map(([backlinkPath, linkKeyToPathMap]): PostponedLinkUpdate => {
        const noteCursor = holderCursor.fork();
        const targetCursor = params.renameJournal.openCursor();
        const newTargetPaths = new Map([...linkKeyToPathMap.values()].map((oldTargetPath) => [oldTargetPath, params.getNewTargetPath(oldTargetPath)]));
        return {
          dispose: (): void => {
            noteCursor.dispose();
            targetCursor.dispose();
          },
          getNotePath: () => noteCursor.resolve(backlinkPath),
          update: async (abortSignal): Promise<void> => {
            const notePath = noteCursor.resolve(backlinkPath);
            const stillTimedOutHolders = await editRenameBacklinks({
              ...params,
              abortSignal,
              getNewTargetPath: (oldTargetPath) => targetCursor.resolve(newTargetPaths.get(oldTargetPath) ?? oldTargetPath),
              linkUpdateProgressReporter: null,
              snapshot: new Map([[notePath, linkKeyToPathMap]])
            });
            if (stillTimedOutHolders.size > 0) {
              throw new Error(FILE_SYSTEM_TIMEOUT_MESSAGE);
            }
            // The postponed updates have a notice of their own, so the next rename's does not count them.
            forgetUpdatedLinks(notePath);
          }
        };
      })
    );
  } finally {
    holderCursor.dispose();
  }
}

/**
 * Lists the notes that would still reference a file once everything being deleted alongside it is gone.
 *
 * The same rule {@link deleteIfNotUsed} applies internally, restated here because the pre-pass has to know
 * WHICH notes survive — {@link deleteIfNotUsed} only hands that to its rescue callback, and by then the
 * walk has already started.
 *
 * @param params - The file, and the notes disappearing with it.
 * @returns The paths of the notes that keep the file alive. Empty means the file is free to go.
 */
async function findSurvivingNotePaths(params: FindSurvivingNotePathsParams): Promise<string[]> {
  const backlinks = await getBacklinksForFileSafe({ app: params.app, pathOrFile: params.file });
  for (const deletedNotePath of params.deletedNotePaths) {
    backlinks.clear(deletedNotePath);
  }
  return backlinks.keys();
}

/**
 * Takes a note's links out of what the next "Updated ... links" notice counts.
 *
 * @param notePath - The note's path.
 */
function forgetUpdatedLinks(notePath: string): void {
  getObsidianLibState('renamedFilePaths', new Set<string>()).value.delete(notePath);
  const renamedLinks = getObsidianLibState('renamedLinkPaths', new Set<string>()).value;
  for (const renamedLink of renamedLinks) {
    if (renamedLink.startsWith(`${notePath}//`)) {
      renamedLinks.delete(renamedLink);
    }
  }
}

/**
 * Tells which path to look up the backlinks of a renamed file by.
 *
 * It is the old path, where a stand-in for the file is registered for the lookup. Obsidian resolves links without regard
 * to letter case on every platform, though, so after a case-only rename a link in the old case resolves to the renamed
 * file and never to the stand-in. The two are one file only on an adapter that does not tell letter case apart, so on
 * Linux the lookup by the old path found nothing and the links kept the old case.
 *
 * @param oldPath - The path the file was renamed from.
 * @param currentPath - The path the file is at.
 * @returns The path whose backlinks are the links to the renamed file.
 */
function getBacklinkLookupPath(oldPath: string, currentPath: string): string {
  return isCaseOnlyRename(oldPath, currentPath) ? currentPath : oldPath;
}

/**
 * Finds the notes that link to a file. The library checks each one against its text, which reads it; when the vault is
 * too busy for that, the links Obsidian has indexed are the answer, because a rename that knows most of its links is
 * better than one that rewrites none.
 *
 * The indexed links are the answer as well for a path the vault lists no file at any more. A note and its attachment
 * folder moved together outside Obsidian are reported one after the other, so an attachment can leave its path between
 * the plan of the moves and this lookup, and the library throws `File not found` for it. That error ended the whole job
 * and left the links to the renamed note as they were.
 *
 * @param app - The Obsidian app instance.
 * @param pathOrFile - The file, or its path.
 * @returns The links to it, by linking note.
 */
async function getBacklinksOrIndexed(app: App, pathOrFile: string | TFile): Promise<Map<string, Reference[]>> {
  try {
    const backlinks = await retryOnFileSystemTimeout({
      operationFunction: () => getBacklinksForFileSafe({ app, pathOrFile }),
      operationName: `Find the links to ${typeof pathOrFile === 'string' ? pathOrFile : pathOrFile.path}`
    });
    return backlinks.data;
  } catch (error) {
    if (!isFileSystemTimeoutError(error) && getFileOrNull({ app, pathOrFile })) {
      throw error;
    }
    return getBacklinksForFileOrPath(app, pathOrFile).data;
  }
}

const MOVE_MANY_REWRITE_CONCURRENCY = 8;
const FILE_EXPLORER_VIEW_TYPE = 'file-explorer';

/**
 * Names the record of unfinished renames, and the version of its shape.
 */
const UNFINISHED_RENAMES_STORE_ID = 'unfinished-renames-v1';

/**
 * The part of Obsidian's File Explorer view that re-sorts its tree.
 */
interface SortableView {
  readonly requestSort: () => void;
}

/**
 * Lists the files open in a workspace leaf.
 *
 * @param app - The Obsidian app instance.
 * @returns The paths of the files any leaf shows.
 */
function getOpenFilePaths(app: App): Set<string> {
  const paths = new Set<string>();
  app.workspace.iterateAllLeaves((leaf) => {
    if (leaf.view instanceof FileView && leaf.view.file) {
      paths.add(leaf.view.file.path);
    }
  });
  return paths;
}

/**
 * Where a reference sits in its note, which a rename leaves unchanged.
 *
 * @param reference - A reference from the note's metadata cache.
 * @returns The body offset of a link or embed, or the frontmatter key of a property link.
 */
function getReferenceKey(reference: Reference): string {
  return 'key' in reference ? `frontmatter:${(reference as FrontmatterLinkCache).key}` : `body:${String((reference as ReferenceCache).position.start.offset)}`;
}

/**
 * Checks whether two paths differ only in letter case. On an adapter that does not tell letter case apart both name the
 * same file. On one that does they can name two, so a caller that acts on the new path checks what is there.
 *
 * Such a rename needs no detour through a temporary name: links that still carry the old case keep resolving to the
 * file, so they are found as its backlinks and rewritten in one step.
 *
 * @param oldPath - The path before the rename.
 * @param newPath - The path after the rename.
 * @returns Whether the rename changes only the letter case.
 */
function isCaseOnlyRename(oldPath: string, newPath: string): boolean {
  return oldPath !== newPath && oldPath.toLowerCase() === newPath.toLowerCase();
}

/**
 * Tells whether a view can re-sort its tree on request, as the File Explorer does.
 *
 * @param view - Any view.
 * @returns Whether it has `requestSort`.
 */
function isSortableView(view: unknown): view is SortableView {
  return typeof (view as Partial<SortableView>).requestSort === 'function';
}

/**
 * Moves a whole attachment unit folder, and reports where the linked attachment ended up inside it.
 *
 * @param params - The planned move, and the attachment whose new path is wanted.
 * @returns The attachment's path after the move, or `null` when the folder could not be resolved.
 */
async function moveUnitFolder(params: MoveUnitFolderParams): Promise<null | string> {
  const unitFolder = getFolderOrNull({ app: params.app, pathOrFolder: params.unitFolderMove.oldFolderPath });
  if (!unitFolder) {
    getLibDebugger('RenameDeleteHandler:moveUnitFolder')(
      `Cannot move the attachment unit folder ${params.unitFolderMove.oldFolderPath}; it could not be resolved.`
    );
    return null;
  }

  const newUnitFolderPath = await renameSafe({
    app: params.app,
    newPath: params.unitFolderMove.newFolderPath,
    oldPathOrAbstractFile: unitFolder
  });

  // The whole tree moved, so the attachment is wherever it was inside it, only rebased.
  return rebasePathOntoFolder({
    newFolderPath: newUnitFolderPath,
    oldFolderPath: params.unitFolderMove.oldFolderPath,
    path: params.attachmentPath
  });
}

/**
 * Moves out every attachment unit folder a deletion would otherwise tear apart, BEFORE the deletion walks
 * the tree.
 *
 * Doing it during the walk cannot work. {@link deleteIfNotUsed} lists a folder's children as paths and
 * walks them in order: a sibling reached before the linked attachment has no surviving backlink and is
 * deleted outright, so the unit is already gutted by the time the rescue hook fires; a sibling reached
 * after it no longer resolves, which reports the child as kept and leaves the folder the user actually
 * deleted standing. Moving the folder first means the walk never sees any of it.
 *
 * Only the folder case needs this. An attachment rescued on its own is moved by
 * {@link didRescueStillUsedAttachment} as it always was.
 *
 * @param params - The folder about to be walked, and everything needed to ask where its attachments belong.
 * @returns A {@link Promise} that resolves when every unit folder that had to move has moved.
 */
async function rescueStillUsedUnitFolders(params: RescueStillUsedUnitFoldersParams): Promise<void> {
  const settings = params.settingsManager.getSettings();
  if (!settings.getRescuePath) {
    return;
  }

  /*
   * Captured as PATHS, not as files: a `TFile` follows its own move, so the object cannot answer whether an
   * earlier move in this loop already carried it out of the tree. The path can.
   */
  const candidatePaths: string[] = [];
  Vault.recurseChildren(params.rootFolder, (child) => {
    if (isFile(child) && (params.shouldProtectIfStillUsed?.(child) ?? true)) {
      candidatePaths.push(child.path);
    }
  });

  for (const candidatePath of candidatePaths) {
    const candidateFile = getFileOrNull({ app: params.app, pathOrFile: candidatePath });
    if (!candidateFile) {
      /*
       * An earlier iteration moved the unit folder holding this file. It is out of the deletion's way, and
       * the answer that moved it governs the whole unit — asking again would offer to split it.
       */
      continue;
    }

    const survivingNotePaths = await findSurvivingNotePaths({
      app: params.app,
      deletedNotePaths: params.deletedNotePaths,
      file: candidateFile
    });

    if (survivingNotePaths.length === 0) {
      continue;
    }

    const rescueDestination = await settings.getRescuePath({
      attachmentPath: candidatePath,
      rescueDecisionScope: params.rescueDecisionScope,
      survivingNotePaths
    });

    if (rescueDestination === null) {
      continue;
    }

    const unitFolderMove = planUnitFolderMove({
      rescueDestination,
      rootFolderPath: params.rootFolder.path
    });

    if (!unitFolderMove) {
      continue;
    }

    try {
      const newAttachmentPath = await moveUnitFolder({
        app: params.app,
        attachmentPath: candidatePath,
        unitFolderMove
      });

      if (newAttachmentPath === null) {
        continue;
      }

      await waitForPendingLinkUpdates(params.app);

      getLibDebugger('RenameDeleteHandler:rescueStillUsedUnitFolders')(
        `Rescued the attachment unit folder ${unitFolderMove.oldFolderPath} to ${unitFolderMove.newFolderPath}.`
      );
      params.pluginNoticeComponent.showNotice(
        `Attachment ${candidatePath} is still used by other notes. Its folder was moved to ${unitFolderMove.newFolderPath}.`
      );
    } catch (error) {
      /*
       * A unit folder that could not be moved is left where it is, and the walk carries on: the attachment
       * is then kept in place by the rescue hook with the `attachmentIsStillUsed` notice, which is still
       * safe — the unit is torn apart rather than lost.
       */
      printError(new Error(`Failed to rescue the attachment unit folder ${unitFolderMove.oldFolderPath} to ${unitFolderMove.newFolderPath}`, { cause: error }));
    }
  }
}

/**
 * Puts back a property swapped out for a moment: the own property it had, or none, so a method inherited from the
 * prototype is inherited again.
 *
 * @param $object - The object the property was swapped on.
 * @param key - The property's key.
 * @param descriptor - Its own property descriptor before the swap, `undefined` when it had none.
 */
function restoreProperty($object: object, key: string, descriptor: PropertyDescriptor | undefined): void {
  if (descriptor) {
    Object.defineProperty($object, key, descriptor);
  } else {
    Reflect.deleteProperty($object, key);
  }
}

/**
 * Tells whether a canvas holder in a rename's backlinks snapshot is handed to `editBacklinksSnapshot`.
 *
 * The library rewrites a canvas holder's links from the content it rewrites, so every offset is current even when
 * one note rename moves several attachments that a single text node embeds (issue #10). It re-serializes the canvas
 * whenever it applies changes, even none, so a canvas whose text nodes hold none of the snapshot's links is not
 * opened at all: its file nodes are Obsidian's canvas plugin's to re-point. Nothing is rewritten in a canvas while
 * the core Canvas plugin is disabled.
 *
 * @param app - The Obsidian app instance.
 * @param canvasPath - The canvas holder's path.
 * @param linkKeyToPathMap - The holder's snapshot entry, keyed by {@link getLinkIdentityKey}.
 * @returns Whether the canvas has a text-node link to rewrite.
 */
async function shouldEditCanvasHolder(app: App, canvasPath: string, linkKeyToPathMap: Map<string, string>): Promise<boolean> {
  if (!app.internalPlugins.getEnabledPluginById(InternalPluginName.Canvas)) {
    return false;
  }

  const references = await getCanvasReferences(app, canvasPath);
  return references.some((reference) => isCanvasTextNodeReference(reference) && linkKeyToPathMap.has(getLinkIdentityKey(reference)));
}

/**
 * Checks, without locking it, whether rewriting a markdown holder's snapshot links would change it.
 *
 * It converts each link the way {@link editRenameBacklinks} does, minus the bookkeeping for the notice, so the answer
 * is the rewrite's own. A canvas, or a holder that is gone, is left to the rewrite.
 *
 * @param params - The rewrite's parameters.
 * @param backlinkPath - The holder's path.
 * @param linkKeyToPathMap - The holder's snapshot entry, keyed by {@link getLinkIdentityKey}.
 * @returns Whether the rewrite would change the holder.
 */
async function shouldEditMarkdownHolder(params: EditRenameBacklinksParams, backlinkPath: string, linkKeyToPathMap: Map<string, string>): Promise<boolean> {
  const file = getFileOrNull({ app: params.app, pathOrFile: backlinkPath });
  if (!file || !isMarkdownFile(file)) {
    return true;
  }

  const content = await params.app.vault.read(file);
  params.abortSignal.throwIfAborted();
  const newContent = await editReferencesInContent({
    abortSignal: params.abortSignal,
    app: params.app,
    content,
    referenceConverter: (reference) => {
      if (isCanvasFileNodeReference(reference)) {
        return null;
      }

      const oldTargetPath = linkKeyToPathMap.get(getLinkIdentityKey(reference));
      return oldTargetPath
        ? updateLink(normalizeOptionalProperties<UpdateLinkParams>({
          app: params.app,
          newSourcePathOrFile: backlinkPath,
          newTargetPathOrFile: params.getNewTargetPath(oldTargetPath),
          oldTargetPathOrFile: oldTargetPath,
          reference,
          shouldUpdateFileNameAlias: params.shouldUpdateFileNameAliases
        }))
        : null;
    }
  });
  return newContent !== content;
}

/* v8 ignore stop */

export { EmptyFolderBehavior } from '@mnaoumov/obsidian-lib/vault';
