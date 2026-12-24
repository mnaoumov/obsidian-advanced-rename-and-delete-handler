import type { DataHandler } from '@mnaoumov/obsidian-lib/data-handler';
import type { PathOrAbstractFile } from '@mnaoumov/obsidian-lib/file-system';
import type { PluginEventSource } from '@mnaoumov/obsidian-lib/plugin/plugin-event-source';
import type { SettingsPreset } from '@mnaoumov/obsidian-lib/settings-presets';
import type { StringKeys } from '@mnaoumov/typescript-lib/type';
import type { GenericObject } from '@mnaoumov/typescript-lib/type-guards';
import type { App } from 'obsidian';

import { PluginSettingsComponentBase } from '@mnaoumov/obsidian-lib/components/plugin-settings-component';
import {
  isNote,
  isTreatedAsAttachment
} from '@mnaoumov/obsidian-lib/file-system';
import { pathsValidator } from '@mnaoumov/obsidian-lib/path-settings';

import { EmptyFolderBehavior } from '../rename-delete-handler/rename-delete-handler-component.ts';
import {
  ATTACHMENT_DELETION_CONFIRMATION_MODE_LABELS,
  AttachmentDeletionConfirmationMode,
  PluginSettings
} from './plugin-settings.ts';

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
   * Offers one preset, which the first-run notice and the `Quick setup` row apply.
   *
   * The defaults do nothing on purpose (see {@link PluginSettings.shouldHandleRenames}), so this is how a new user
   * gets the behavior the plugin is for in one click. It turns deletions on only together with the two settings that
   * keep them careful: nothing outside the note's attachment folder is deleted, and the user is always asked first.
   *
   * @returns The preset.
   */
  public override getPresets(): readonly SettingsPreset<PluginSettings>[] {
    return [{
      description: 'Links and attachments follow a renamed or moved note, an attachment another note still uses moves to that note, and deleting a note asks before it deletes the attachments only that note used.',
      id: 'recommended',
      name: 'Recommended',
      settings: {
        attachmentDeletionConfirmationMode: AttachmentDeletionConfirmationMode.Always,
        shouldDeleteOnlyAttachmentsInAttachmentFolder: true,
        shouldHandleDeletions: true,
        shouldHandleRenames: true,
        shouldRenameAttachmentFolder: true,
        shouldRescueSharedAttachments: true
      }
    }];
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
   * Names a setting the way the settings tab does, in the list of changes a preset makes.
   *
   * @param propertyName - The property name.
   * @returns The name.
   */
  protected override getSettingDisplayName(propertyName: StringKeys<PluginSettings>): string {
    switch (propertyName) {
      case 'attachmentDeletionConfirmationMode': {
        return 'Ask before deleting attachments';
      }
      case 'shouldDeleteOnlyAttachmentsInAttachmentFolder': {
        return 'Should delete only attachments in the attachment folder';
      }
      default: {
        return super.getSettingDisplayName(propertyName);
      }
    }
  }

  /**
   * Shows a value the way the settings tab does, in the list of changes a preset makes.
   *
   * @param propertyName - The property name.
   * @param value - The value.
   * @returns The text.
   */
  protected override getSettingValueText(propertyName: StringKeys<PluginSettings>, value: unknown): string {
    return propertyName === 'attachmentDeletionConfirmationMode'
      ? ATTACHMENT_DELETION_CONFIRMATION_MODE_LABELS[value as AttachmentDeletionConfirmationMode]
      : super.getSettingValueText(propertyName, value);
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
