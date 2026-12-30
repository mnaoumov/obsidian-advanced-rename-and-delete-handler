import type {
  App,
  TAbstractFile
} from 'obsidian';

import { configureCommunityPlugin } from '@mnaoumov/obsidian-lib/community-plugins';
import {
  Notice,
  TFolder
} from 'obsidian';

const PLUGIN_ID = 'advanced-rename-and-delete-handler';

const TARGET_PATH = 'Notes/Target note.md';
const RENAMED_TARGET_PATH = 'Notes/Target note renamed.md';
const ARCHIVE_TARGET_PATH = 'Archive/Target note.md';

const ILLUSTRATED_PATH = 'Notes/Illustrated note.md';
const SHARED_PATH = 'Notes/Shares the picture.md';
const FRAMED_PATH = 'Notes/Framed picture.md';
const PICTURE_PATH = 'Notes/_attachments/picture.png';
const RENAMED_PICTURE_PATH = 'Notes/_attachments/picture renamed.png';
const LINKS_BASE_PATH = 'Notes/Links to the target.base';
const CITING_PATH = 'Notes/Cites the target by path.md';

// The plugin rewrites HTML paths, Bases references and frontmatter paths once renames have stopped for a second; this leaves room for that.
const HTML_REWRITE_WAIT_IN_MILLISECONDS = 1500;

// Deepest last, so each folder's parent already exists when it is created.
const EMPTY_FOLDER_PATHS = ['Leftovers', 'Leftovers/Deeper'];

interface DemoSettingsPatch {
  readonly attachmentDeletionConfirmationMode?: string;
  readonly attachmentDeletionConfirmationThreshold?: number;
  readonly emptyFolderBehavior?: string;
  readonly excludePaths?: string[];
  readonly notePriorities?: string[];
  readonly rescueAttachmentUsedByMultipleNotesMode?: string;
  readonly shouldDeleteConflictingAttachments?: boolean;
  readonly shouldDeleteEmptyNoteFolders?: boolean;
  readonly shouldDeleteOnlyAttachmentsInAttachmentFolder?: boolean;
  readonly shouldHandleDeletions?: boolean;
  readonly shouldHandleRenames?: boolean;
  readonly shouldRenameAttachmentFiles?: boolean;
  readonly shouldRenameAttachmentFolder?: boolean;
  readonly shouldRescueSharedAttachments?: boolean;
  readonly shouldShowAttachmentDeletionNotice?: boolean;
  readonly shouldShowLinkUpdateNotice?: boolean;
  readonly shouldUpdateBasesReferences?: boolean;
  readonly shouldUpdateFileNameAliases?: boolean;
  readonly shouldUpdateFrontmatterPaths?: boolean;
  readonly shouldUpdateHtmlLinks?: boolean;
  readonly shouldWarnAboutPathsInSettings?: boolean;
  readonly treatAsAttachmentExtensions?: string[];
}

/**
 * Applies a settings patch, live, through the plugin's own settings component.
 *
 * Manual equivalent: change the same option in **Settings -> Community plugins -> Advanced Rename and
 * Delete Handler**.
 *
 * @param app - The Obsidian app.
 * @param patch - The settings to change.
 */
export async function changeSettings(app: App, patch: DemoSettingsPatch): Promise<void> {
  await configureCommunityPlugin({
    app,
    pluginId: PLUGIN_ID,
    settings: patch
  });
  new Notice('Applied.');
}

/**
 * Creates a small tree of folders holding nothing, so the sweep below has something to find.
 *
 * A button has to make them because git cannot ship an empty folder, which is also why a vault that has
 * been in use for a while accumulates them without anyone noticing.
 *
 * Manual equivalent: create `Leftovers` and `Leftovers/Deeper` from the File Explorer, and put no file in
 * either.
 *
 * @param app - The Obsidian app.
 */
export async function createEmptyFolders(app: App): Promise<void> {
  for (const folderPath of EMPTY_FOLDER_PATHS) {
    if (!app.vault.getFolderByPath(folderPath)) {
      await app.vault.createFolder(folderPath);
    }
  }

  new Notice('Created. Read the tree below, then press the sweep button.');
}

/**
 * Runs the vault-wide sweep that removes every folder holding nothing.
 *
 * Manual equivalent: the `Advanced Rename and Delete Handler: Delete empty folders` entry in the
 * Command Palette.
 *
 * @param app - The Obsidian app.
 */
export function deleteEmptyFolders(app: App): void {
  /*
   * Checked rather than fired and forgotten: `executeCommandById` answers `false` for an id it does not
   * know, so a command renamed out from under this button would otherwise do nothing at all and still look
   * like it worked — including to the suite that clicks every button in this vault.
   */
  const wasCommandFound = app.commands.executeCommandById(`${PLUGIN_ID}:delete-empty-folders`);
  if (!wasCommandFound) {
    throw new Error('The Delete empty folders command is not registered. Is the plugin enabled?');
  }

  new Notice('Sweeping. Read the tree below once the progress notice goes away.');
}

/**
 * Deletes the note that owns the shared picture, leaving the other note still pointing at it.
 *
 * Manual equivalent: delete `Notes/Illustrated note.md` from the File Explorer.
 *
 * @param app - The Obsidian app.
 */
export async function deleteIllustratedNote(app: App): Promise<void> {
  const note = app.vault.getFileByPath(ILLUSTRATED_PATH);
  if (!note) {
    new Notice('Already deleted — press the restore button to bring it back.');
    return;
  }

  // The delete flow of Obsidian's own interface. The plugin cleans up after no other deletion.
  await app.fileManager.promptForDeletion(note);
  new Notice('Deleted. Read the tree below to see what happened to the picture.');
}

/**
 * Moves the target note into `Archive/`, so its attachments travel with it.
 *
 * Manual equivalent: drag `Notes/Target note.md` onto the `Archive` folder in the File Explorer.
 *
 * @param app - The Obsidian app.
 */
export async function moveTargetToArchive(app: App): Promise<void> {
  const note = app.vault.getFileByPath(TARGET_PATH);
  if (!note) {
    new Notice('Not where it started — press the restore button first.');
    return;
  }

  await app.fileManager.renameFile(note, ARCHIVE_TARGET_PATH);
  new Notice('Moved. Read the tree below, and the links in the notes that point here.');
}

/**
 * Prints the vault as a tree, so the effect of a rename or a delete is visible rather than described.
 *
 * @param app - The Obsidian app.
 * @returns The tree, one path per line.
 */
export function printVaultTree(app: App): string {
  const lines: string[] = [];
  appendFolder(app.vault.getRoot(), '', lines);
  return lines.join('\n');
}

/**
 * Reads the note that names the target note by its plain path in its frontmatter, once the rename batch has settled,
 * so you can see whether the path followed the note.
 *
 * @param app - The Obsidian app.
 * @returns The note's content.
 */
export async function readCitingNote(app: App): Promise<string> {
  await waitForHtmlRewrite();
  const note = app.vault.getFileByPath(CITING_PATH);
  return note ? (await app.vault.read(note)) : 'The citing note is missing.';
}

/**
 * Reads the note that frames the picture through an HTML tag, so you can see whether its path followed the picture.
 *
 * @param app - The Obsidian app.
 * @returns The note's content.
 */
export async function readFramedNote(app: App): Promise<string> {
  const note = app.vault.getFileByPath(FRAMED_PATH);
  return note ? (await app.vault.read(note)) : 'The framed note is missing.';
}

/**
 * Reads the base that lists the notes linking the target note, once the rename batch has settled, so you can see
 * whether its `link()` followed the note.
 *
 * @param app - The Obsidian app.
 * @returns The base's content.
 */
export async function readLinksBase(app: App): Promise<string> {
  await waitForHtmlRewrite();
  const base = app.vault.getFileByPath(LINKS_BASE_PATH);
  return base ? (await app.vault.read(base)) : 'The base is missing.';
}

/**
 * Reads the note that shares the picture, so you can see whether its embed still resolves.
 *
 * @param app - The Obsidian app.
 * @returns The note's content.
 */
export async function readSharingNote(app: App): Promise<string> {
  const note = app.vault.getFileByPath(SHARED_PATH);
  return note ? (await app.vault.read(note)) : 'The sharing note is missing.';
}

/**
 * Renames the picture, then waits for the HTML paths to be rewritten.
 *
 * Manual equivalent: rename `Notes/_attachments/picture.png` in the File Explorer.
 *
 * @param app - The Obsidian app.
 */
export async function renamePicture(app: App): Promise<void> {
  const picture = app.vault.getFileByPath(PICTURE_PATH);
  if (!picture) {
    new Notice('Already renamed — press the restore button to put it back.');
    return;
  }

  await app.fileManager.renameFile(picture, RENAMED_PICTURE_PATH);
  await waitForHtmlRewrite();
  new Notice('Renamed. Read the framed note below.');
}

/**
 * Renames the target note, so you can watch every link pointing at it get rewritten.
 *
 * Manual equivalent: rename `Notes/Target note.md` in the File Explorer.
 *
 * @param app - The Obsidian app.
 */
export async function renameTargetNote(app: App): Promise<void> {
  const note = app.vault.getFileByPath(TARGET_PATH);
  if (!note) {
    new Notice('Already renamed — press the restore button to put it back.');
    return;
  }

  await app.fileManager.renameFile(note, RENAMED_TARGET_PATH);
  new Notice('Renamed. Look at the links in the notes that point at it.');
}

/**
 * Puts every note and folder this vault's buttons move back where it started.
 *
 * Manual equivalent: undo the rename, the move, and the deletion by hand.
 *
 * @param app - The Obsidian app.
 */
export async function restoreVault(app: App): Promise<void> {
  const restorations: [from: string, to: string][] = [
    [RENAMED_TARGET_PATH, TARGET_PATH],
    [ARCHIVE_TARGET_PATH, TARGET_PATH],
    [RENAMED_PICTURE_PATH, PICTURE_PATH]
  ];

  for (const [from, to] of restorations) {
    const note = app.vault.getFileByPath(from);
    if (note) {
      await app.fileManager.renameFile(note, to);
    }
  }

  new Notice('Restored what could be moved back. A deleted note has to come back from your trash.');
  await waitForHtmlRewrite();
}

function appendFolder(folder: TFolder, indent: string, lines: string[]): void {
  for (const child of sortedChildren(folder)) {
    lines.push(`${indent}${child.name}${child instanceof TFolder ? '/' : ''}`);
    if (child instanceof TFolder) {
      appendFolder(child, `${indent}  `, lines);
    }
  }
}

function sortedChildren(folder: TFolder): TAbstractFile[] {
  return [...folder.children]
    .filter((child) => !child.name.startsWith('.') && child.name !== '_assets')
    .sort((a, b) => a.name.localeCompare(b.name));
}

async function waitForHtmlRewrite(): Promise<void> {
  await new Promise((resolve) => {
    window.setTimeout(resolve, HTML_REWRITE_WAIT_IN_MILLISECONDS);
  });
}
