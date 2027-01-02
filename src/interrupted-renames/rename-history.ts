/**
 * @file
 *
 * Answers, from a list of renames in the order they happened, where a file that had some path is now, and which
 * paths a file had before.
 */

/**
 * One rename of a file, or of a folder in the record of the rename follow-ups.
 */
export interface FileRename {
  /**
   * Set for a rename whose links are not the plugin's to update, such as one of an ignored path. It only says where a
   * file renamed before it went, and no link that names its old path is rewritten.
   */
  readonly isFollowedOnly?: boolean;

  /**
   * The path the file got.
   */
  readonly newPath: string;

  /**
   * The path it had.
   */
  readonly oldPath: string;
}

interface RenameHistoryConstructorParams {
  /**
   * Follows a path from the end of `renames` to now, through the renames made since.
   */
  readonly followLaterRenames: (path: string) => string;

  /**
   * The renames, oldest first.
   */
  readonly renames: readonly FileRename[];
}

/**
 * The renames of an interrupted session, read both ways.
 */
export class RenameHistory {
  /**
   * The old paths that files which are in different places now left in turn.
   */
  private readonly ambiguousOldPaths = new Set<string>();

  /**
   * Where the file that left each old path is now. A path that several files left in turn leads to the last of them.
   */
  private readonly currentPaths = new Map<string, string>();

  private readonly formerPathsByCurrentPath = new Map<string, readonly string[]>();

  private readonly oldPaths = new Set<string>();

  public constructor(params: RenameHistoryConstructorParams) {
    const formerPaths = new Map<string, readonly string[]>();
    for (const { isFollowedOnly, newPath, oldPath } of params.renames) {
      if (!isFollowedOnly) {
        this.oldPaths.add(oldPath);
      }
      const pathsBefore = formerPaths.get(oldPath) ?? [];
      formerPaths.delete(oldPath);
      formerPaths.set(newPath, [oldPath, ...pathsBefore]);
    }
    for (const [path, paths] of formerPaths) {
      this.formerPathsByCurrentPath.set(params.followLaterRenames(path), paths);
    }

    // Backwards, so the rest of a file's way is known when one of its renames is reached.
    const nextPaths = new Map<string, string>();
    for (const { newPath, oldPath } of [...params.renames].reverse()) {
      const currentPath = nextPaths.get(newPath) ?? params.followLaterRenames(newPath);
      nextPaths.set(oldPath, currentPath);
      const lastCurrentPath = this.currentPaths.get(oldPath);
      if (lastCurrentPath === undefined) {
        this.currentPaths.set(oldPath, currentPath);
      } else if (lastCurrentPath !== currentPath) {
        this.ambiguousOldPaths.add(oldPath);
      }
    }
  }

  /**
   * Finds where the file that left a path is now.
   *
   * @param oldPath - The path the file had.
   * @returns Its path now, or `null` when no file left that path.
   */
  public getCurrentPath(oldPath: string): null | string {
    return this.currentPaths.get(oldPath) ?? null;
  }

  /**
   * Lists the paths a file had.
   *
   * @param currentPath - Its path now.
   * @returns The paths it had before, the latest first.
   */
  public getFormerPaths(currentPath: string): readonly string[] {
    return this.formerPathsByCurrentPath.get(currentPath) ?? [];
  }

  /**
   * Lists the paths whose links are to be rewritten.
   *
   * @returns The paths.
   */
  public getOldPaths(): readonly string[] {
    return [...this.oldPaths];
  }

  /**
   * Checks whether more than one file left a path, so nothing says which of them a text that names it means.
   *
   * @param oldPath - The path.
   * @returns Whether more than one did.
   */
  public isAmbiguous(oldPath: string): boolean {
    return this.ambiguousOldPaths.has(oldPath);
  }
}
