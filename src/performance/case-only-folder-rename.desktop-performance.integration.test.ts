import type { MetadataCache } from 'obsidian';

import {
  ContextId,
  evalInObsidian,
  pollInObsidian
} from 'obsidian-integration-testing';
import { getTemporaryVault } from 'obsidian-integration-testing/vitest-global-setup-plugin';
import {
  describe,
  expect,
  it
} from 'vitest';

import {
  CASE_RENAME_ATTACHMENT_COUNT,
  CASE_RENAME_NEW_FOLDER,
  CASE_RENAME_NOTE,
  CASE_RENAME_OLD_FOLDER,
  PLUGIN_ID
} from '../../scripts/generate-performance-vault.ts';

/*
 * Times a case-only rename of a folder of 33 attachments, the vault rename that took about a minute a file
 * (2026-11-30). On a case-insensitive disk the handler used to move each file to `__temp__<name>`, rewrite its links
 * there, and rename it back through a job queued behind every other file of the folder, so every file cost two
 * renames, two link rewrites and two of Obsidian's whole-vault `runAsyncLinkUpdate` walks, and links sat on temporary
 * names until the last file had taken its first step. Now a link in the old case is an ordinary backlink of the
 * renamed file and is rewritten once.
 *
 * The suite asserts the outcome (no temporary name, every embed resolving in the new case) and the cost that scales
 * with the file count: at most one walk and one rename per file. It logs the elapsed time, which is the number this
 * suite exists to report, but does not assert it, because it depends on the machine.
 *
 * The rename is FIRED and the polls run in Node, for the reason `docs/agents/integration-tests.md` gives under the transport cap.
 */

const SCENARIO_TIMEOUT_IN_MS = 600_000;
const INDEX_WAIT_IN_MS = 120_000;
const RENAME_WAIT_IN_MS = 480_000;

/**
 * Whole-vault walks a case-only rename of one file may cost: Obsidian's own `runAsyncLinkUpdate`, once per
 * `renameFile`. The folder rename itself is one more.
 */
const MAX_WALKS = CASE_RENAME_ATTACHMENT_COUNT + 1;

interface CaseRenameContext {
  // eslint-disable-next-line typescript-dev-toolkit/readonly-interface-members -- The running integration probe updates this state across callbacks.
  originalIterateAllRefs?: MetadataCache['iterateAllRefs'];
  // eslint-disable-next-line typescript-dev-toolkit/readonly-interface-members -- The running integration probe updates this state across callbacks.
  renameCount?: number;
  // eslint-disable-next-line typescript-dev-toolkit/readonly-interface-members -- The running integration probe updates this state across callbacks.
  renameError?: string;
  // eslint-disable-next-line typescript-dev-toolkit/readonly-interface-members -- The running integration probe updates this state across callbacks.
  startedAt?: number;
  // eslint-disable-next-line typescript-dev-toolkit/readonly-interface-members -- The running integration probe updates this state across callbacks.
  temporaryPaths?: string[];
  // eslint-disable-next-line typescript-dev-toolkit/readonly-interface-members -- The running integration probe updates this state across callbacks.
  unregisterRenameListener?: () => void;
  // eslint-disable-next-line typescript-dev-toolkit/readonly-interface-members -- The running integration probe updates this state across callbacks.
  walkCount?: number;
}

interface CaseRenameStats {
  readonly elapsedInMilliseconds: number;
  readonly renameCount: number;
  readonly temporaryPaths: readonly string[];
  readonly walkCount: number;
}

interface EmbedProbe {
  readonly elapsedInMilliseconds: number;
  readonly newCaseEmbedCount: number;
  readonly renameError: null | string;
  readonly staleEmbeds: readonly string[];
}

interface ProbeEmbedsParams {
  readonly isNewCaseExpected: boolean;
  readonly start?: boolean;
  readonly timeoutInMilliseconds: number;
}

describe('case-only folder rename', () => {
  it('rewrites the links of a folder of 33 attachments once each, with no temporary name', async () => {
    const contextId = new ContextId<CaseRenameContext>();
    const vaultPath = getTemporaryVault().path;

    try {
      const indexed = await probeEmbeds({ isNewCaseExpected: false, timeoutInMilliseconds: INDEX_WAIT_IN_MS });
      expect(indexed.staleEmbeds).toEqual([]);

      await evalInObsidian({
        async callback({ app, context, pluginId }): Promise<void> {
          if (!app.plugins.enabledPlugins.has(pluginId)) {
            await app.plugins.enablePlugin(pluginId);
          }

          context.walkCount = 0;
          context.renameCount = 0;
          context.temporaryPaths = [];
          const metadataCache = app.metadataCache;
          const originalIterateAllRefs = metadataCache.iterateAllRefs.bind(metadataCache);
          context.originalIterateAllRefs = originalIterateAllRefs;
          metadataCache.iterateAllRefs = (callback): void => {
            context.walkCount = (context.walkCount ?? 0) + 1;
            originalIterateAllRefs(callback);
          };
          const eventRef = app.vault.on('rename', (file) => {
            context.renameCount = (context.renameCount ?? 0) + 1;
            if (file.name.startsWith('__temp__')) {
              context.temporaryPaths?.push(file.path);
            }
          });
          context.unregisterRenameListener = (): void => {
            app.vault.offref(eventRef);
          };
        },
        contextId,
        input: { pluginId: PLUGIN_ID },
        vaultPath
      });

      const renamed = await probeEmbeds({ isNewCaseExpected: true, start: true, timeoutInMilliseconds: RENAME_WAIT_IN_MS }).catch(
        async (error: unknown) => {
          const report = await evalInObsidian({
            async callback({ app, context, notePath }): Promise<string> {
              const note = app.vault.getFileByPath(notePath);
              const noteContent = note ? await app.vault.read(note) : null;
              return JSON.stringify({
                noteContent: noteContent?.slice(0, 2000) ?? null,
                renameCount: context.renameCount,
                temporaryPaths: context.temporaryPaths,
                walkCount: context.walkCount
              });
            },
            contextId,
            input: { notePath: CASE_RENAME_NOTE },
            vaultPath
          });
          throw new Error(`${String(error)}; ${report}`);
        }
      );
      if (renamed.renameError !== null) {
        throw new Error(`the folder rename rejected: ${renamed.renameError}`);
      }

      await drainQueue();

      const stats = await evalInObsidian({
        callback({ context }): CaseRenameStats {
          return {
            elapsedInMilliseconds: Date.now() - (context.startedAt ?? Date.now()),
            renameCount: context.renameCount ?? -1,
            temporaryPaths: context.temporaryPaths ?? [],
            walkCount: context.walkCount ?? -1
          };
        },
        contextId,
        vaultPath
      });

      console.warn(
        `case-only folder rename of ${String(CASE_RENAME_ATTACHMENT_COUNT)} attachments: links in the new case after ${String(renamed.elapsedInMilliseconds)} ms, queue drained after ${String(stats.elapsedInMilliseconds)} ms, ${String(stats.walkCount)} whole-vault walks, ${String(stats.renameCount)} rename events`
      );

      expect(stats.temporaryPaths).toEqual([]);
      expect(renamed.staleEmbeds).toEqual([]);
      expect(renamed.newCaseEmbedCount).toBe(CASE_RENAME_ATTACHMENT_COUNT);
      expect(stats.walkCount).toBeLessThanOrEqual(MAX_WALKS);
      // The folder and each file report one rename each.
      expect(stats.renameCount).toBe(CASE_RENAME_ATTACHMENT_COUNT + 1);
    } finally {
      await drainQueue();
      await evalInObsidian({
        callback({ app, context }): void {
          if (context.originalIterateAllRefs) {
            app.metadataCache.iterateAllRefs = context.originalIterateAllRefs;
          }
          context.unregisterRenameListener?.();
        },
        contextId,
        vaultPath
      });
      await contextId.dispose();
    }

    /**
     * Drains the handler's operation queue. A rejection is swallowed: this also runs on the failure path, and a stuck
     * queue must not replace the assertion that actually failed.
     */
    async function drainQueue(): Promise<void> {
      try {
        await evalInObsidian({
          async callback({ lib: { flushQueue } }): Promise<void> {
            await flushQueue();
            await flushQueue();
          },
          vaultPath
        });
      } catch {
        // Reported by whatever the scenario itself found, which is the more useful failure.
      }
    }

    /**
     * Polls, from Node, until every embed of the note resolves into the folder in the expected case, optionally firing
     * the case-only folder rename first.
     *
     * @param params - The case the embeds must name, whether to fire the rename, and the poll's budget.
     * @returns The last probe.
     */
    async function probeEmbeds(params: ProbeEmbedsParams): Promise<EmbedProbe> {
      return await pollInObsidian({
        contextId,
        input: {
          attachmentCount: CASE_RENAME_ATTACHMENT_COUNT,
          expectedFolder: params.isNewCaseExpected ? CASE_RENAME_NEW_FOLDER : CASE_RENAME_OLD_FOLDER,
          isStarting: params.start ?? false,
          newFolder: CASE_RENAME_NEW_FOLDER,
          notePath: CASE_RENAME_NOTE,
          oldFolder: CASE_RENAME_OLD_FOLDER
        },
        poll({ app, attachmentCount, context, expectedFolder, newFolder, notePath, oldFolder }): EmbedProbe {
          const otherFolder = expectedFolder === newFolder ? oldFolder : newFolder;
          const otherFolderName = otherFolder.slice(otherFolder.lastIndexOf('/') + 1);
          const note = app.vault.getFileByPath(notePath);
          const embeds = note ? app.metadataCache.getFileCache(note)?.embeds ?? [] : [];
          let newCaseEmbedCount = 0;
          const staleEmbeds: string[] = [];
          for (const embed of embeds) {
            const target = app.metadataCache.getFirstLinkpathDest(embed.link, notePath);
            // A link may be written in the shortest form, with no folder in it; it must not name the folder in the other case.
            if (target?.path.startsWith(`${expectedFolder}/`) && !embed.link.includes(otherFolderName) && !embed.link.includes('__temp__')) {
              newCaseEmbedCount++;
            } else {
              staleEmbeds.push(embed.original);
            }
          }
          if (embeds.length !== attachmentCount) {
            staleEmbeds.push(`${String(embeds.length)} embeds indexed`);
          }
          return {
            elapsedInMilliseconds: context.startedAt === undefined ? 0 : Date.now() - context.startedAt,
            newCaseEmbedCount,
            renameError: context.renameError ?? null,
            staleEmbeds
          };
        },
        start({ app, context, isStarting, newFolder, oldFolder }): void {
          if (!isStarting) {
            return;
          }
          const folder = app.vault.getFolderByPath(oldFolder);
          if (!folder) {
            throw new Error(`Folder ${oldFolder} not found.`);
          }
          context.startedAt = Date.now();
          app.fileManager.renameFile(folder, newFolder).catch((error: unknown) => {
            context.renameError = error instanceof Error ? error.message : String(error);
          });
        },
        timeoutInMilliseconds: params.timeoutInMilliseconds,
        timeoutMessage: 'the embeds never all resolved in the expected case',
        until: (probe: EmbedProbe): boolean => probe.renameError !== null || probe.staleEmbeds.length === 0,
        vaultPath
      });
    }
  }, SCENARIO_TIMEOUT_IN_MS);
});
