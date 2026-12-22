/**
 * @file
 *
 * Rewrites the plain-text paths in notes' frontmatter that a batch of renames broke.
 *
 * The updater remembers, per note, the string values its frontmatter holds, and reads a note again only once its size
 * or modification time changed, so the first batch reads every note and later ones read only the changed notes. A
 * note is rewritten only when one of those values is a renamed file's old path. Every write goes through
 * `vault.process`, recomputed on the content it hands over, so an edit made meanwhile is never lost.
 */

import type { PluginNoticeComponent } from '@mnaoumov/obsidian-lib/components/plugin-notice-component';
import type {
  App,
  TFile
} from 'obsidian';

import type { PluginSettingsComponent } from '../settings/plugin-settings-component.ts';

import { pluralize } from '../rename-delete-handler/pluralize.ts';
import { updateFiles } from '../rename/update-files.ts';
import {
  listFrontmatterStrings,
  rewriteFrontmatterPaths
} from './frontmatter-path-rewriter.ts';

interface FrontmatterIndexEntry {
  readonly mtime: number;
  readonly size: number;
  readonly values: ReadonlySet<string>;
}

interface FrontmatterPathUpdaterConstructorParams {
  readonly app: App;
  readonly pluginNoticeComponent: PluginNoticeComponent;
  readonly pluginSettingsComponent: PluginSettingsComponent;
}

export class FrontmatterPathUpdater {
  private readonly app: App;
  private readonly index = new Map<string, FrontmatterIndexEntry>();
  private readonly pluginNoticeComponent: PluginNoticeComponent;
  private readonly pluginSettingsComponent: PluginSettingsComponent;

  public constructor(params: FrontmatterPathUpdaterConstructorParams) {
    this.app = params.app;
    this.pluginNoticeComponent = params.pluginNoticeComponent;
    this.pluginSettingsComponent = params.pluginSettingsComponent;
  }

  /**
   * Rewrites what the batch broke, when `shouldUpdateFrontmatterPaths` is on.
   *
   * @param renames - The batch, old path to new path, files and folders.
   * @param files - The files to look at, when an earlier run timed out on them. Every file of the vault by default.
   * @returns The files the vault was too busy for.
   */
  public async handleRenames(renames: ReadonlyMap<string, string>, files?: readonly TFile[]): Promise<readonly TFile[]> {
    const settings = this.pluginSettingsComponent.settings;
    if (!settings.shouldUpdateFrontmatterPaths) {
      return [];
    }

    for (const oldPath of renames.keys()) {
      this.index.delete(oldPath);
    }

    // A folder's own entry is left out: its files arrive in the batch one by one, and a bare folder name is too
    // likely to be a word.
    const fileRenames = new Map([...renames].filter(([oldPath, newPath]) => oldPath !== newPath && this.app.vault.getFileByPath(newPath) !== null));
    if (fileRenames.size === 0) {
      return [];
    }

    let rewrittenCount = 0;
    let rewrittenFileCount = 0;

    const timedOutFiles = await updateFiles(files ?? this.app.vault.getMarkdownFiles(), async (note) => {
      if (settings.isPathIgnored(note.path)) {
        return;
      }

      const values = await this.getFrontmatterStrings(note);
      if ([...fileRenames.keys()].every((oldPath) => !values.has(oldPath))) {
        return;
      }

      let noteRewrittenCount = 0;
      await this.app.vault.process(note, (content) => {
        const result = rewriteFrontmatterPaths(content, fileRenames);
        noteRewrittenCount = result.rewrittenCount;
        return result.text;
      });

      if (!(noteRewrittenCount > 0)) {
        return;
      }

      rewrittenCount += noteRewrittenCount;
      rewrittenFileCount++;
    });

    if (rewrittenCount > 0 && settings.shouldShowLinkUpdateNotice) {
      this.pluginNoticeComponent.showNotice(`Updated ${pluralize(rewrittenCount, 'path')} in the properties of ${pluralize(rewrittenFileCount, 'note')}.`);
    }

    return timedOutFiles;
  }

  private async getFrontmatterStrings(note: TFile): Promise<ReadonlySet<string>> {
    const entry = this.index.get(note.path);
    if (entry?.mtime === note.stat.mtime && entry.size === note.stat.size) {
      return entry.values;
    }

    const values = new Set(listFrontmatterStrings(await this.app.vault.cachedRead(note)));
    this.index.set(note.path, {
      mtime: note.stat.mtime,
      size: note.stat.size,
      values
    });
    return values;
  }
}
