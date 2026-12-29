/**
 * @file
 *
 * Decides what happens to each of the link updates Obsidian collected for a rename that this plugin handles.
 *
 * A folder rename collects one update per resolved link of the whole vault, so the same source and target paths
 * come up over and over. In a 77,250-file vault, 221,609 path checks covered 65,265 distinct paths. Everything asked
 * per path is therefore asked once per path here.
 */

import type { LinkUpdate } from '@obsidian-typings/obsidian-public-latest';
import type { App } from 'obsidian';

import { CANVAS_FILE_EXTENSION } from '@mnaoumov/obsidian-lib/file-system';
import { hasBacklinkCachePlugin } from '@mnaoumov/obsidian-lib/metadata-cache';
import { filterInPlace } from '@mnaoumov/typescript-lib/array';
import { getLibDebugger } from '@mnaoumov/typescript-lib/debug';
import { InternalPluginName } from '@obsidian-typings/obsidian-public-latest/implementations';

/**
 * Parameters for {@link takeOverLinkUpdates}.
 */
export interface TakeOverLinkUpdatesParams {
  /**
   * The Obsidian app instance.
   */
  readonly app: App;

  /**
   * Whether the rename handler leaves a path alone. Called once per distinct path.
   */
  readonly isPathIgnored: (this: void, path: string) => boolean;

  /**
   * The link updates Obsidian collected. Filtered in place, because Obsidian applies this very array afterwards.
   */
  readonly linkUpdates: LinkUpdate[];
}

/**
 * Removes every link update except those whose source or target is ignored, which stay Obsidian's to apply, prompt
 * included.
 *
 * @param params - The parameters.
 * @returns The removed updates whose target is a canvas and whose source is not. They are still Obsidian's to apply,
 * but without its prompt. Empty while the canvas plugin is off or a backlink cache plugin indexes canvases.
 */
export function takeOverLinkUpdates(params: TakeOverLinkUpdatesParams): LinkUpdate[] {
  const { app, isPathIgnored, linkUpdates } = params;
  const pathIgnoredMap = new Map<string, boolean>();
  const shouldReturnCanvasTargets = app.internalPlugins.getEnabledPluginById(InternalPluginName.Canvas) !== null && !hasBacklinkCachePlugin(app);
  const canvasTargetLinkUpdates: LinkUpdate[] = [];

  filterInPlace(linkUpdates, (linkUpdate) => {
    const { resolvedFile, sourceFile } = linkUpdate;
    if (isPathIgnoredCached(sourceFile.path) || isPathIgnoredCached(resolvedFile.path)) {
      return true;
    }

    /*
     * A canvas holding the link is rewritten by the handler itself, in `editRenameBacklinks`. Obsidian's canvas
     * updater would apply this rename's offsets to a text node an earlier rename has already rewritten.
     */
    if (shouldReturnCanvasTargets && sourceFile.extension !== CANVAS_FILE_EXTENSION && resolvedFile.extension === CANVAS_FILE_EXTENSION) {
      canvasTargetLinkUpdates.push(linkUpdate);
    }

    return false;
  });

  return canvasTargetLinkUpdates;

  function isPathIgnoredCached(path: string): boolean {
    let isIgnored = pathIgnoredMap.get(path);
    if (isIgnored === undefined) {
      isIgnored = isPathIgnored(path);
      pathIgnoredMap.set(path, isIgnored);
      if (isIgnored) {
        getLibDebugger('RenameDeleteHandler:runAsyncLinkUpdate')(`Roll back to default link update of ${path} as the path is ignored.`);
      }
    }
    return isIgnored;
  }
}
