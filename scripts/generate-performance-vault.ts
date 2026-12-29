import type { PopulateFilesParams } from 'obsidian-integration-testing';

import { basename } from 'node:path/posix';
import process from 'node:process';

/**
 * The plugin under test. Must match `manifest.json`'s `id`; the
 * `bulk-delete.desktop-performance.integration.test.ts` test enables/disables it by
 * this id and the seeded `data.json` lives under `.obsidian/plugins/<id>/`.
 */
export const PLUGIN_ID = 'advanced-rename-and-delete-handler';

/**
 * Folder whose notes are bulk-deleted while the plugin is ENABLED (with
 * `shouldHandleDeletions` on). Each deletion drives one expensive attachment-path
 * resolution through the delete handler, so the count of resolutions over this folder is
 * the bottleneck signature.
 */
export const PERFORMANCE_VAULT_PRIMARY_FOLDER = 'bulk-enabled';

/**
 * Folder whose notes are bulk-deleted while the plugin is DISABLED — the tripwire
 * baseline. With no delete handler registered, deleting these notes must trigger zero
 * attachment-path resolutions.
 */
export const PERFORMANCE_VAULT_BASELINE_FOLDER = 'bulk-disabled';

/**
 * How many notes each of the two folders holds. The bottleneck is per-deleted-note, so
 * total vault size is irrelevant — only this count drives the linear cost. Overridable
 * via `RENAME_DELETE_PERF_VAULT_NOTE_COUNT` for a quicker (smaller) or harsher (larger)
 * run.
 */
const DEFAULT_PERFORMANCE_VAULT_NOTE_COUNT = 200;
export const PERFORMANCE_VAULT_NOTE_COUNT = Number(process.env['RENAME_DELETE_PERF_VAULT_NOTE_COUNT']) || DEFAULT_PERFORMANCE_VAULT_NOTE_COUNT;

/**
 * Root of the notes the `rename-walk` suite renames a folder of. Kept apart from the two bulk-delete folders,
 * which that suite counts by folder.
 */
export const RENAME_WALK_ROOT_FOLDER = 'rename-walk';

/**
 * The folder the `rename-walk` suite renames, one note per entry of {@link RENAME_WALK_MOVED_NOTE_COUNT}.
 */
export const RENAME_WALK_MOVED_FOLDER = `${RENAME_WALK_ROOT_FOLDER}/moved`;

/**
 * The notes that link to every moved note by its full path, so each of their links goes stale when the folder
 * moves and only the handler's own backlink capture can bring it back.
 */
export const RENAME_WALK_HOLDERS_FOLDER = `${RENAME_WALK_ROOT_FOLDER}/holders`;

/**
 * How many notes the renamed folder holds: F in "a folder rename of F files". Large enough that walks
 * proportional to it (2F + 1 before the fix) cannot pass for a constant.
 */
export const RENAME_WALK_MOVED_NOTE_COUNT = 40;

/**
 * How many holder notes link to the moved notes.
 */
export const RENAME_WALK_HOLDER_COUNT = 5;

/**
 * Root of the `delete-walk` suite's fixture. Kept apart from the two bulk-delete folders, which that suite counts
 * by folder.
 */
export const DELETE_WALK_ROOT_FOLDER = 'delete-walk';

/**
 * The folder the `delete-walk` suite deletes: {@link DELETE_WALK_ATTACHMENT_COUNT} attachments a note outside it
 * embeds, plus one attachment nothing embeds.
 */
export const DELETE_WALK_DELETED_FOLDER = `${DELETE_WALK_ROOT_FOLDER}/deleted`;

/**
 * How many embedded attachments the deleted folder holds: A in "a folder delete of A attachments". Large enough
 * that walks proportional to it cannot pass for a constant.
 */
export const DELETE_WALK_ATTACHMENT_COUNT = 20;

/**
 * The note outside the deleted folder that embeds every attachment in it, so each is still used and survives.
 */
const DELETE_WALK_HOLDER = `${DELETE_WALK_ROOT_FOLDER}/holder.md`;

/**
 * Root of the `base-rename` suite's fixture: one base, and {@link BASE_RENAME_EMBEDDER_COUNT} notes that embed it.
 */
export const BASE_RENAME_ROOT_FOLDER = 'base-rename';

/**
 * The base the `base-rename` suite renames.
 */
export const BASE_RENAME_BASE_PATH = `${BASE_RENAME_ROOT_FOLDER}/Bases/sub notes with up-Property (multiple views).base`;

/**
 * The shapes the embedders reference the base in, one per embedder in turn. The reporter's base sat in a subfolder and
 * carried spaces and parentheses in its name, so each shape is one a vault like that can hold.
 */
const BASE_RENAME_REFERENCE_SHAPES: readonly ((basePath: string) => string)[] = [
  (basePath): string => `![[${basename(basePath)}]]`,
  (basePath): string => `![[${basename(basePath)}#Table]]`,
  (basePath): string => `![[${basePath}]]`,
  (basePath): string => `![[${basename(basePath)}|Sub notes]]`,
  (basePath): string => `![](<${basePath}>)`,
  (basePath): string => `---\nup: "[[${basename(basePath)}]]"\n---\n`
];

/**
 * The notes that reference {@link BASE_RENAME_BASE_PATH}, each in one of {@link BASE_RENAME_REFERENCE_SHAPES}.
 */
export const BASE_RENAME_EMBEDDERS_FOLDER = `${BASE_RENAME_ROOT_FOLDER}/embedders`;

/**
 * How many notes embed the base: the count the report of
 * https://github.com/mnaoumov/obsidian-advanced-rename-and-delete-handler/issues/3 names.
 */
export const BASE_RENAME_EMBEDDER_COUNT = 903;

/**
 * Root of the `case-only-folder-rename` suite's fixture: a note and the folder of attachments it embeds.
 */
export const CASE_RENAME_ROOT_FOLDER = 'case-rename';

/**
 * The attachment folder the `case-only-folder-rename` suite renames to {@link CASE_RENAME_NEW_FOLDER}, changing only
 * its letter case, as the vault rename that took about a minute a file did.
 */
export const CASE_RENAME_OLD_FOLDER = `${CASE_RENAME_ROOT_FOLDER}/!!files/2023-02-06 Decision`;

/**
 * {@link CASE_RENAME_OLD_FOLDER} in its new letter case.
 */
export const CASE_RENAME_NEW_FOLDER = `${CASE_RENAME_ROOT_FOLDER}/!!files/2023-02-06 DECISION`;

/**
 * The note that embeds every attachment of {@link CASE_RENAME_OLD_FOLDER} by a relative markdown link.
 */
export const CASE_RENAME_NOTE = `${CASE_RENAME_ROOT_FOLDER}/2023-02-06 DECISION.md`;

/**
 * How many attachments the renamed folder holds: the 33 of the vault rename.
 */
export const CASE_RENAME_ATTACHMENT_COUNT = 33;

/**
 * How many unrelated notes, {@link RENAME_WALK_BACKGROUND_LINKS_PER_NOTE} links each, surround the renamed folder, so a whole-vault walk costs something
 * and the vault is not trivially small.
 */
const RENAME_WALK_BACKGROUND_NOTE_COUNT = 1000;

/**
 * How many links each background note holds.
 */
const RENAME_WALK_BACKGROUND_LINKS_PER_NOTE = 5;

/**
 * How far apart a background note's links land, so they cross the vault rather than forming short chains.
 */
const RENAME_WALK_BACKGROUND_LINK_STRIDE = 97;

/**
 * Plugin data seeded before Obsidian opens.
 *
 * `shouldHandleDeletions` is what `DeleteHandler.handle()` gates the attachment-folder resolution on, which is
 * the bulk-delete suite's expensive path. `shouldHandleRenames` is what makes the handler capture and rewrite
 * backlinks on a rename, which is what the `rename-walk` suite counts; the bulk-delete suite renames nothing, so
 * it is unaffected. This plugin has no backup warning that would revert either on load.
 */
const SEEDED_PLUGIN_DATA = {
  shouldHandleDeletions: true,
  shouldHandleRenames: true
};

/**
 * Vault settings seeded with it. The bulk-delete suite deletes through Obsidian's own delete flow, the only one the
 * handler cleans up after, so the flow must not stop at a dialog or clean up attachments itself. Its hundreds of
 * notes go to the vault's own trash, not to the system one.
 */
const SEEDED_VAULT_CONFIG = {
  deleteUnlinkedAttachments: 'never',
  promptDelete: false,
  trashOption: 'local'
};

/**
 * Builds the file map for the performance vault, written to disk by
 * `TemporaryVault.populate()` after the plugin is copied in but before Obsidian opens it. The
 * vault holds two folders of plain notes (one deleted with the plugin enabled, one with
 * it disabled) plus the seeded plugin `data.json`.
 *
 * @returns A map of vault-relative paths to content.
 */
export function generatePerformanceVault(): PopulateFilesParams {
  const files: PopulateFilesParams = {
    '.obsidian/app.json': JSON.stringify(SEEDED_VAULT_CONFIG),
    [`.obsidian/plugins/${PLUGIN_ID}/data.json`]: JSON.stringify(SEEDED_PLUGIN_DATA)
  };

  for (const folder of [PERFORMANCE_VAULT_PRIMARY_FOLDER, PERFORMANCE_VAULT_BASELINE_FOLDER]) {
    for (let noteIndex = 0; noteIndex < PERFORMANCE_VAULT_NOTE_COUNT; noteIndex++) {
      files[`${folder}/note-${String(noteIndex)}.md`] = `# Note ${String(noteIndex)}\n`;
    }
  }

  for (let noteIndex = 0; noteIndex < RENAME_WALK_BACKGROUND_NOTE_COUNT; noteIndex++) {
    const links = Array.from({ length: RENAME_WALK_BACKGROUND_LINKS_PER_NOTE }, (_, linkIndex) => {
      const targetIndex = (noteIndex + 1 + linkIndex * RENAME_WALK_BACKGROUND_LINK_STRIDE) % RENAME_WALK_BACKGROUND_NOTE_COUNT;
      return `[[background-${String(targetIndex)}]]`;
    }).join(' ');
    files[`${RENAME_WALK_ROOT_FOLDER}/background/background-${String(noteIndex)}.md`] = `${links}\n`;
  }

  const holderLinks: string[] = [];
  for (let noteIndex = 0; noteIndex < RENAME_WALK_MOVED_NOTE_COUNT; noteIndex++) {
    files[`${RENAME_WALK_MOVED_FOLDER}/moved-${String(noteIndex)}.md`] = `[[background-${String(noteIndex)}]]\n`;
    holderLinks.push(`[[${RENAME_WALK_MOVED_FOLDER}/moved-${String(noteIndex)}]]`);
  }

  for (let holderIndex = 0; holderIndex < RENAME_WALK_HOLDER_COUNT; holderIndex++) {
    files[`${RENAME_WALK_HOLDERS_FOLDER}/holder-${String(holderIndex)}.md`] = `${holderLinks.join('\n')}\n`;
  }

  files[BASE_RENAME_BASE_PATH] = 'views:\n  - type: table\n    name: Table\n';
  for (let embedderIndex = 0; embedderIndex < BASE_RENAME_EMBEDDER_COUNT; embedderIndex++) {
    const shape = BASE_RENAME_REFERENCE_SHAPES[embedderIndex % BASE_RENAME_REFERENCE_SHAPES.length];
    const reference = shape?.(BASE_RENAME_BASE_PATH) ?? '';
    const content = reference.startsWith('---') ? `${reference}# Embedder ${String(embedderIndex)}\n` : `# Embedder ${String(embedderIndex)}\n\n${reference}\n`;
    files[`${BASE_RENAME_EMBEDDERS_FOLDER}/embedder-${String(embedderIndex)}.md`] = content;
  }

  const holderEmbeds: string[] = [];
  for (let attachmentIndex = 0; attachmentIndex < DELETE_WALK_ATTACHMENT_COUNT; attachmentIndex++) {
    const attachmentPath = `${DELETE_WALK_DELETED_FOLDER}/attachment-${String(attachmentIndex)}.png`;
    files[attachmentPath] = 'not really a png';
    holderEmbeds.push(`![[${attachmentPath}]]`);
  }
  // Nothing embeds this one, so a walk that visits every child deletes it.
  files[`${DELETE_WALK_DELETED_FOLDER}/unused.png`] = 'not really a png';
  files[DELETE_WALK_HOLDER] = `${holderEmbeds.join('\n')}\n`;

  const caseRenameEmbeds: string[] = [];
  const caseRenameFolderName = basename(CASE_RENAME_OLD_FOLDER);
  for (let attachmentIndex = 0; attachmentIndex < CASE_RENAME_ATTACHMENT_COUNT; attachmentIndex++) {
    const attachmentName = `page-${String(attachmentIndex)}.png`;
    files[`${CASE_RENAME_OLD_FOLDER}/${attachmentName}`] = 'not really a png';
    caseRenameEmbeds.push(`![](<!!files/${caseRenameFolderName}/${attachmentName}>)`);
  }
  files[CASE_RENAME_NOTE] = `${caseRenameEmbeds.join('\n')}\n`;

  return files;
}
