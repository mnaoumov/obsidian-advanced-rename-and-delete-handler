import type { DataHandler } from '@mnaoumov/obsidian-lib/data-handler';
import type { PathOrAbstractFile } from '@mnaoumov/obsidian-lib/file-system';
import type { PluginEventSource } from '@mnaoumov/obsidian-lib/plugin/plugin-event-source';
import type { GenericObject } from '@mnaoumov/typescript-lib/type-guards';
import type { App } from 'obsidian';

import { PluginSettingsComponentBase } from '@mnaoumov/obsidian-lib/components/plugin-settings-component';
import {
  isNote,
  isTreatedAsAttachment
} from '@mnaoumov/obsidian-lib/file-system';
import { pathsValidator } from '@mnaoumov/obsidian-lib/path-settings';

import { EmptyFolderBehavior } from '../rename-delete-handler/rename-delete-handler-component.ts';
import { PluginSettings } from './plugin-settings.ts';

interface PluginSettingsComponentConstructorParams {
  readonly app: App;
  readonly dataHandler: DataHandler;
  readonly pluginEventSource: PluginEventSource;
}

export class PluginSettingsComponent extends PluginSettingsComponentBase<PluginSettings> {
  private readonly app: App;

  public constructor(params: PluginSettingsComponentConstructorParams) {
    super({
      dataHandler: params.dataHandler,
      pluginEventSource: params.pluginEventSource,
      pluginSettingsClass: PluginSettings
    });
    this.app = params.app;
  }

  /**
   * Whether the path is a note this plugin should treat as one.
   *
   * A file whose extension makes it a note is still an attachment when
   * {@link PluginSettingsComponent.isTreatedAsAttachment} says so — an `Excalidraw` drawing being the case
   * that motivated the setting.
   *
   * @param pathOrFile - The path or file to test.
   * @returns `true` when the path is a note.
   */
  public isNoteEx(pathOrFile: null | PathOrAbstractFile): boolean {
    return pathOrFile !== null && isNote(pathOrFile) && !this.isTreatedAsAttachment(pathOrFile);
  }

  /**
   * Whether the path names an attachment despite its extension, per
   * {@link PluginSettings.treatAsAttachmentExtensions}.
   *
   * Lives here rather than on the settings object because a `property:` entry reads the file's frontmatter,
   * which needs the app. A file the metadata cache has not read yet matches no `property:` entry, so it stays
   * a note until the cache has it — the side that moves and trashes less.
   *
   * @param pathOrFile - The path or file to test.
   * @returns `true` when the path is treated as an attachment.
   */
  public isTreatedAsAttachment(pathOrFile: PathOrAbstractFile): boolean {
    return isTreatedAsAttachment({
      app: this.app,
      attachmentExtensions: this.settings.treatAsAttachmentExtensions,
      pathOrFile
    });
  }

  /**
   * Keeps a settings record from before {@link PluginSettings.shouldDeleteEmptyNoteFolders} existed doing what it did.
   *
   * Such a record that deletes empty folders at all also deleted the folder a deleted note left empty, so it loads
   * the new setting as `true`; the default `false` would quietly stop that. A record that keeps empty folders, or
   * already holds the setting, is left alone.
   *
   * @param record - The record read from `data.json`.
   * @returns A {@link Promise} that resolves when the record is converted.
   */
  protected override async onLoadRecord(record: GenericObject): Promise<void> {
    const emptyFolderBehavior: unknown = record['emptyFolderBehavior'];
    if (
      !Object.hasOwn(record, EMPTY_NOTE_FOLDERS_PROPERTY_NAME)
      && emptyFolderBehavior !== undefined
      && emptyFolderBehavior !== EmptyFolderBehavior.Keep
    ) {
      record[EMPTY_NOTE_FOLDERS_PROPERTY_NAME] = true;
    }

    await super.onLoadRecord(record);
  }

  /**
   * Reports an include or exclude entry that is neither a valid glob nor a valid regular expression, naming the entry and
   * the reason. Without it the library silently falls back to the list's default for the whole list.
   */
  protected override registerValidators(): void {
    super.registerValidators();
    this.registerValidator('excludePaths', pathsValidator);
    this.registerValidator('includePaths', pathsValidator);
  }
}

const EMPTY_NOTE_FOLDERS_PROPERTY_NAME: keyof PluginSettings = 'shouldDeleteEmptyNoteFolders';
