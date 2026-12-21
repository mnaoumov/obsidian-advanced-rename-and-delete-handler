/**
 * @file
 *
 * Decides whether a file a deleted note linked to lies inside that note's attachment folder, for
 * `shouldDeleteOnlyAttachmentsInAttachmentFolder` (issue #16).
 */

/**
 * Checks whether a path lies inside an attachment folder.
 *
 * A folder holds its whole subtree, because an attachment-location plugin may sort attachments into subfolders.
 * The vault root is the exception: every file is somewhere under it, so a vault whose attachments go to the root
 * would get no guard at all. There only the files directly in the root count, which is where Obsidian puts them.
 *
 * @param path - The path of the file a deletion would remove.
 * @param attachmentFolderPath - The deleted note's attachment folder, `''` or `'/'` for the vault root.
 * @returns `true` when the file lies inside the folder.
 */
export function isInsideAttachmentFolder(path: string, attachmentFolderPath: string): boolean {
  const folderPath = attachmentFolderPath.replaceAll(/^\/+|\/+$/g, '');
  return folderPath === '' ? !path.includes('/') : path.toLowerCase().startsWith(`${folderPath.toLowerCase()}/`);
}
