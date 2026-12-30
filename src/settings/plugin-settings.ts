import { PathSettings } from '@mnaoumov/obsidian-lib/path-settings';

import { EmptyFolderBehavior } from '../rename-delete-handler/rename-delete-handler-component.ts';

/**
 * When deleting a note asks before it deletes the files only that note referenced (issue #16).
 */
export enum AttachmentDeletionConfirmationMode {
  /**
   * Ask every time the deletion would delete at least one file.
   */
  Always = 'always',

  /**
   * Never ask: delete them, as every release before this setting did.
   */
  Never = 'never',

  /**
   * Ask only when the deletion would delete more files than
   * {@link PluginSettings.attachmentDeletionConfirmationThreshold}.
   */
  WhenMoreThanThreshold = 'whenMoreThanThreshold'
}

/**
 * What to do when several notes survive a deletion and the note-priority list names no owner among
 * them — the list is empty, nothing in it matched, or the best rank is shared.
 *
 * An enum rather than a toggle because the box this governs is expected to grow more ways of settling
 * the same question, the way its sibling in `Custom Attachment Location` has.
 */
export enum RescueAttachmentUsedByMultipleNotesMode {
  /**
   * Ask which of the notes adopts the attachment, naming them and saying why the list settled nothing.
   */
  Prompt = 'prompt',

  /**
   * Leave the attachment where it is without asking.
   */
  Skip = 'skip'
}

/**
 * What the settings tab, and the list of changes a preset makes, call each {@link AttachmentDeletionConfirmationMode}.
 */
export const ATTACHMENT_DELETION_CONFIRMATION_MODE_LABELS: Readonly<Record<AttachmentDeletionConfirmationMode, string>> = {
  /* eslint-disable perfectionist/sort-objects -- The dropdown offers them in this order. */
  [AttachmentDeletionConfirmationMode.Never]: 'Never',
  [AttachmentDeletionConfirmationMode.WhenMoreThanThreshold]: 'When more than the threshold',
  [AttachmentDeletionConfirmationMode.Always]: 'Always'
  /* eslint-enable perfectionist/sort-objects -- The dropdown offers them in this order. */
};

const DEFAULT_ATTACHMENT_DELETION_CONFIRMATION_THRESHOLD = 10;

export class PluginSettings {
  /**
   * When deleting a note asks before deleting the files only that note referenced.
   *
   * Never by default, like every behavior here, so an upgrade changes nobody's deletions. Not in the published
   * API, since no consumer ever owned it.
   */
  public attachmentDeletionConfirmationMode = AttachmentDeletionConfirmationMode.Never;

  /**
   * How many files a note deletion may delete without asking, under
   * {@link AttachmentDeletionConfirmationMode.WhenMoreThanThreshold}.
   */
  public attachmentDeletionConfirmationThreshold = DEFAULT_ATTACHMENT_DELETION_CONFIRMATION_THRESHOLD;

  /**
   * What to do with a folder a deletion or a move has left empty.
   */
  public emptyFolderBehavior: EmptyFolderBehavior = EmptyFolderBehavior.Keep;

  /**
   * The note-priority list that decides which surviving note adopts an attachment a deletion would
   * otherwise strand. Empty means the user has expressed no preference, and a tie is left unresolved.
   */
  public notePriorities: readonly string[] = [];

  /**
   * What to do when the note-priority list settles nothing and the attachment would be left behind.
   *
   * Asking is the default: the rescue itself is off by default, so a user who reaches this has already
   * asked for surviving attachments to be moved, and being told which notes tie is the only way they
   * can act on it.
   */
  public rescueAttachmentUsedByMultipleNotesMode = RescueAttachmentUsedByMultipleNotesMode.Prompt;

  /**
   * Whether an attachment that collides with an existing file at the destination replaces it.
   *
   * Destructive, so off by default.
   */
  public shouldDeleteConflictingAttachments = false;

  /**
   * Whether {@link emptyFolderBehavior} also applies to the folder a deleted note leaves empty, not only to the
   * attachment folders it leaves empty.
   *
   * Off by default: the folder a note sat in is usually one the user made to file notes in, and Obsidian itself
   * never deletes it with its last note. A settings record from before this setting existed that already deletes
   * empty folders loads it as `true` instead, because that is what such a record used to do (see
   * `PluginSettingsComponent.onLoadRecord`).
   */
  public shouldDeleteEmptyNoteFolders = false;

  /**
   * Whether deleting a note deletes only the files it referenced that lie inside its attachment folder, leaving a
   * script, font or standalone file elsewhere in the vault alone even when nothing else references it (issue #16).
   *
   * Off by default, like every behavior here. Not in the published API, since no consumer ever owned it.
   */
  public shouldDeleteOnlyAttachmentsInAttachmentFolder = false;

  /**
   * Whether deleting a note also deletes the attachments only that note referenced.
   *
   * Destructive, so off by default.
   */
  public shouldHandleDeletions = false;

  /**
   * Whether renames and moves are handled at all — this plugin's link update, replacing Obsidian's own.
   *
   * Off by default, together with {@link shouldRenameAttachmentFolder}, so that installing this plugin
   * changes nothing on its own. Other plugins declare it as a dependency and ask the user to install it,
   * and being asked to install something has to be harmless. The values such a plugin used to hold arrive
   * through `migrateSettings` instead, where the user is shown what would change.
   */
  public shouldHandleRenames = false;

  /**
   * Whether renaming a note renames the attachment files that travel with it.
   */
  public shouldRenameAttachmentFiles = false;

  /**
   * Whether renaming a note renames (or moves) its attachment folder alongside it.
   *
   * Independent of {@link shouldHandleRenames}: the attachment move runs with link updates off, so this
   * has to be off as well for a fresh install to do nothing.
   */
  public shouldRenameAttachmentFolder = false;

  /**
   * Whether an attachment that survives a deletion — because another note still references it — is
   * moved into that note's attachment folder rather than left where the deleted note had put it.
   */
  public shouldRescueSharedAttachments = false;

  /**
   * Whether deleting a note ends with a notice naming the attachments deleted with it (issue #20).
   *
   * On by default: it shows only when {@link shouldHandleDeletions} deleted something, and a file that goes without a
   * word is missed only later. The log behind the `Show recently deleted attachments` command is kept either way. Not in
   * the published API, since no consumer ever owned it.
   */
  public shouldShowAttachmentDeletionNotice = true;

  /**
   * Whether a rename or move that updated links ends with an `Updated N links in M files.` notice.
   *
   * On by default, because that is what every release before this setting did. It silences only that success
   * notice: warnings and errors still show. Not in the published API, since no consumer ever owned it.
   */
  public shouldShowLinkUpdateNotice = true;

  /**
   * Whether a rename rewrites the references inside Bases it broke, such as `file.inFolder("Projects")` or
   * `link("Plan")` in a `.base` file or a `base` code block.
   *
   * Obsidian's link update never reads a base's filters or formulas. Off by default like every behavior here. Not in
   * the published API, since no consumer ever owned it.
   */
  public shouldUpdateBasesReferences = false;

  /**
   * Whether renaming a note rewrites the display text of the links that pointed at its old name.
   */
  public shouldUpdateFileNameAliases = true;

  /**
   * Whether a rename rewrites a plain-text path a note's frontmatter holds, such as `source: sources/meeting.md`,
   * when the value equals the renamed file's old path.
   *
   * Obsidian's link update rewrites only bracketed links in properties. Off by default like every behavior here. Not
   * in the published API, since no consumer ever owned it.
   */
  public shouldUpdateFrontmatterPaths = false;

  /**
   * Whether a rename rewrites the HTML `src` and `href` paths it broke, such as `<img src="assets/x.png">`.
   *
   * Obsidian resolves such a path like a link but never updates it. Off by default like every behavior here, and
   * because the first rename after it is turned on reads every note once. Not in the published API, since no
   * consumer ever owned it.
   */
  public shouldUpdateHtmlLinks = false;

  /**
   * Whether a rename that leaves its old path in the settings of Obsidian or another plugin ends with a notice naming
   * each one, such as a templates folder that moved.
   *
   * Warns only: a plugin's settings are its own, and it overwrites a file rewritten under it. Not in the published
   * API, since no consumer ever owned it.
   */
  public shouldWarnAboutPathsInSettings = false;

  /**
   * Entries that make a file an attachment even though its extension says otherwise — the canonical
   * case being an `Excalidraw` drawing, which is stored as markdown. An entry is an extension such as
   * `.excalidraw.md`, or a `property:name` / `property:name=value` frontmatter match: `Excalidraw` itself
   * recognizes a drawing by its `excalidraw-plugin` property, so one saved without the compound extension
   * is still a drawing.
   */
  public treatAsAttachmentExtensions: readonly string[] = ['.excalidraw.md', 'property:excalidraw-plugin'];

  /**
   * Paths this plugin leaves alone entirely. An entry is a plain path from the vault root, a glob (`*`, `**`,
   * `?`, `[abc]`; no `/` matches a name at any depth, a trailing `/` matches folders only), or a `/pattern/flags`
   * regular expression. Every entry matches case-insensitively.
   */
  public get excludePaths(): string[] {
    return this._pathSettings.excludePaths;
  }

  public set excludePaths(value: string[]) {
    this._pathSettings.excludePaths = value;
  }

  /**
   * Paths this plugin is limited to. Empty — the default — means the whole vault.
   */
  public get includePaths(): string[] {
    return this._pathSettings.includePaths;
  }

  public set includePaths(value: string[]) {
    this._pathSettings.includePaths = value;
  }

  private readonly _pathSettings = new PathSettings();

  public isPathIgnored(path: string, isFolder = false): boolean {
    return this._pathSettings.isPathIgnored(path, isFolder);
  }
}
