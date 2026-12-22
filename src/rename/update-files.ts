/**
 * @file
 *
 * Runs an update over many files of a vault that can be too busy to read some of them.
 */

import type { TFile } from 'obsidian';

import {
  isFileSystemTimeoutError,
  retryOnFileSystemTimeout
} from '@mnaoumov/obsidian-lib/file-system-timeout';

/**
 * Updates files one by one, past the ones Obsidian gives up on with "File system operation timed out.".
 *
 * The first such file is waited out for a few seconds. After one the wait did not help, each further file gets a
 * single try, or a vault that answers nothing would hold the update for seconds per note.
 *
 * @param files - The files to update.
 * @param updateFile - Updates one file. It has to be safe to run again after a failure.
 * @returns The files that were not updated because the vault was too busy.
 */
export async function updateFiles(files: Iterable<TFile>, updateFile: (this: void, file: TFile) => Promise<void>): Promise<readonly TFile[]> {
  const timedOutFiles: TFile[] = [];
  for (const file of files) {
    try {
      if (timedOutFiles.length > 0) {
        await updateFile(file);
        continue;
      }

      await retryOnFileSystemTimeout({
        operationFunction: () => updateFile(file),
        operationName: `Update ${file.path}`
      });
    } catch (error) {
      if (!isFileSystemTimeoutError(error)) {
        throw error;
      }
      timedOutFiles.push(file);
    }
  }
  return timedOutFiles;
}
