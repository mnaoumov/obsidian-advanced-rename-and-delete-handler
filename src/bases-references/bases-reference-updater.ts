/**
 * @file
 *
 * Rewrites the references inside Bases that a batch of renames broke: in every `.base` file, and in every `base`
 * code block of a note.
 *
 * Obsidian's link update rewrites `[[links]]` in notes and properties, but never a base's filters or formulas, so a
 * base filtering on `file.inFolder("Projects")` or `link("Plan")` comes back empty after the folder or the note is
 * renamed. Only notes that may hold a `base` block are read: the updater remembers, per note, whether its text opens
 * one, and reads a note again only once its size or modification time changed. Every write goes through
 * `vault.process`, recomputed on the content it hands over, so an edit made meanwhile is never lost.
 */

import type { PluginNoticeComponent } from '@mnaoumov/obsidian-lib/components/plugin-notice-component';
import type {
  App,
  TFile
} from 'obsidian';

import type { PluginSettingsComponent } from '../settings/plugin-settings-component.ts';
import type {
  BaseRenameContext,
  BaseRewriteResult
} from './base-expression-rewriter.ts';

import { pluralize } from '../rename-delete-handler/pluralize.ts';
import { updateFiles } from '../rename/update-files.ts';
import {
  hasBaseFenceOpener,
  rewriteBaseDocument,
  rewriteMarkdownBases
} from './base-document-rewriter.ts';

interface BasesReferenceUpdaterConstructorParams {
  readonly app: App;
  readonly pluginNoticeComponent: PluginNoticeComponent;
  readonly pluginSettingsComponent: PluginSettingsComponent;
}

interface FenceIndexEntry {
  readonly hasBaseFenceOpener: boolean;
  readonly mtime: number;
  readonly size: number;
}

const BASE_EXTENSION = 'base';

export class BasesReferenceUpdater {
  private readonly app: App;
  private readonly fenceIndex = new Map<string, FenceIndexEntry>();
  private readonly pluginNoticeComponent: PluginNoticeComponent;
  private readonly pluginSettingsComponent: PluginSettingsComponent;

  public constructor(params: BasesReferenceUpdaterConstructorParams) {
    this.app = params.app;
    this.pluginNoticeComponent = params.pluginNoticeComponent;
    this.pluginSettingsComponent = params.pluginSettingsComponent;
  }

  /**
   * Rewrites what the batch broke, when `shouldUpdateBasesReferences` is on.
   *
   * @param renames - The batch, old path to new path, files and folders.
   * @param files - The files to look at, when an earlier run timed out on them. Every file of the vault by default.
   * @returns The files the vault was too busy for.
   */
  public async handleRenames(renames: ReadonlyMap<string, string>, files?: readonly TFile[]): Promise<readonly TFile[]> {
    const settings = this.pluginSettingsComponent.settings;
    if (!settings.shouldUpdateBasesReferences) {
      return [];
    }

    for (const oldPath of renames.keys()) {
      this.fenceIndex.delete(oldPath);
    }

    const fileRenames = new Map([...renames].filter(([, newPath]) => this.app.vault.getFileByPath(newPath) !== null));
    const fileNamesInUse = new Set(this.app.vault.getFiles().map((file) => file.name.toLowerCase()));
    const context: BaseRenameContext = {
      fileRenames,
      isFileNameInUse: (fileName) => fileNamesInUse.has(fileName.toLowerCase()),
      renames
    };

    let rewrittenCount = 0;
    let rewrittenFileCount = 0;
    let skippedCount = 0;

    const timedOutFiles = await updateFiles(files ?? this.app.vault.getFiles(), async (file) => {
      if (settings.isPathIgnored(file.path)) {
        return;
      }

      let rewrite: (content: string, context: BaseRenameContext) => BaseRewriteResult;
      if (file.extension === BASE_EXTENSION) {
        rewrite = rewriteBaseDocument;
      } else if (file.extension === 'md' && await this.hasBaseFenceOpener(file)) {
        rewrite = rewriteMarkdownBases;
      } else {
        return;
      }

      // A dry run on the cached text first, so a file the batch leaves alone is never written.
      const dryRun = rewrite(await this.app.vault.cachedRead(file), context);
      if (dryRun.rewrittenCount === 0) {
        skippedCount += dryRun.skippedCount;
        return;
      }

      let fileRewrittenCount = 0;
      await this.app.vault.process(file, (content) => {
        const result = rewrite(content, context);
        fileRewrittenCount = result.rewrittenCount;
        return result.text;
      });

      skippedCount += dryRun.skippedCount;
      if (!(fileRewrittenCount > 0)) {
        return;
      }

      rewrittenCount += fileRewrittenCount;
      rewrittenFileCount++;
    });

    const messages: string[] = [];
    if (rewrittenCount > 0 && settings.shouldShowLinkUpdateNotice) {
      messages.push(`Updated ${pluralize(rewrittenCount, 'reference')} inside Bases in ${pluralize(rewrittenFileCount, 'file')}.`);
    }

    if (skippedCount > 0) {
      messages.push(
        `Left ${pluralize(skippedCount, 'reference')} inside Bases unchanged, because each names a file by a bare name that another file still has. Name the file by its full path there.`
      );
    }

    if (messages.length > 0) {
      this.pluginNoticeComponent.showNotice(messages.join('\n'));
    }

    return timedOutFiles;
  }

  private async hasBaseFenceOpener(note: TFile): Promise<boolean> {
    const entry = this.fenceIndex.get(note.path);
    if (entry?.mtime === note.stat.mtime && entry.size === note.stat.size) {
      return entry.hasBaseFenceOpener;
    }

    const hasOpener = hasBaseFenceOpener(await this.app.vault.cachedRead(note));
    this.fenceIndex.set(note.path, {
      hasBaseFenceOpener: hasOpener,
      mtime: note.stat.mtime,
      size: note.stat.size
    });
    return hasOpener;
  }
}
