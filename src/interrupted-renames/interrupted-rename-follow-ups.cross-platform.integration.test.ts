import { evalInObsidian } from 'obsidian-integration-testing';
import {
  describe,
  expect,
  it
} from 'vitest';

/*
 * HTML paths, Bases, plain paths in properties and the warning about paths in settings wait until no rename has come
 * for a second, so closing Obsidian right after a rename used to lose all four. The suite renames a folder, disables the
 * plugin before that second is over, and enables it again. The plugin does not handle the renames themselves here,
 * which is its default, so the record of the link updates has no part in it.
 *
 * The settings file keeps the old path, because the plugin only warns about it. So a second warning on the load after
 * would say that the finished batch was not forgotten.
 */

const PLUGIN_ID = 'advanced-rename-and-delete-handler';

interface InterruptedFollowUpsResult {
  readonly baseAfter: string;
  readonly noteAfter: string;
  readonly noteBefore: string;
  readonly warningsAfterFirstLoad: readonly string[];
  readonly warningsAfterSecondLoad: readonly string[];
}

interface PluginLoadedPayloadLike {
  readonly pluginId: string;
}

describe('the follow-ups of a rename that the plugin is stopped right after', () => {
  it('run when the plugin loads again, once', async () => {
    const result = await evalInObsidian({
      async callback({ app, lib: { configureCommunityPlugin, waitUntil }, pluginId }): Promise<InterruptedFollowUpsResult> {
        // Under the transport's ~30s per-closure cap, not at it.
        const LOAD_TIMEOUT_IN_MILLISECONDS = 4000;
        const FINISH_TIMEOUT_IN_MILLISECONDS = 10_000;
        const QUIET_IN_MILLISECONDS = 2000;
        const WARNING_TEXT = 'Renamed paths are still named in settings';
        const SETTING_KEYS = ['shouldHandleRenames', 'shouldUpdateBasesReferences', 'shouldUpdateFrontmatterPaths', 'shouldUpdateHtmlLinks', 'shouldWarnAboutPathsInSettings'];
        const root = `interrupted-follow-ups-${String(Date.now())}`;
        const settingsPath = `${app.vault.configDir}/${root}.json`;
        const dataPath = `${app.vault.configDir}/plugins/${pluginId}/data.json`;
        const originalData = await app.vault.adapter.exists(dataPath)
          ? JSON.parse(await app.vault.adapter.read(dataPath)) as Record<string, unknown>
          : {};

        try {
          await configureCommunityPlugin({
            app,
            pluginId,
            settings: Object.fromEntries(SETTING_KEYS.map((key) => [key, key !== 'shouldHandleRenames']))
          });
          await app.vault.adapter.write(settingsPath, JSON.stringify({ folder: `${root}/Projects` }));
          await app.vault.createFolder(root);
          const folder = await app.vault.createFolder(`${root}/Projects`);
          await app.vault.create(`${root}/Projects/Plan.md`, 'plan\n');
          await app.vault.create(`${root}/Projects/pic.png`, '');
          const note = await app.vault.create(`${root}/note.md`, `---\nsource: ${root}/Projects/Plan.md\n---\n<img src="${root}/Projects/pic.png">\n`);
          const base = await app.vault.create(`${root}/view.base`, `filters:\n  and:\n    - file.inFolder("${root}/Projects")\n`);
          takeWarnings();

          await app.vault.rename(folder, `${root}/Archive`);
          await app.plugins.disablePlugin(pluginId);
          await sleep(QUIET_IN_MILLISECONDS);
          const noteBefore = await app.vault.read(note);

          await enablePlugin();
          // The last of the four, so the other three are done by then.
          await waitUntil({
            message: 'the warning about the settings is shown',
            predicate: () => findWarnings().length > 0,
            timeoutInMilliseconds: FINISH_TIMEOUT_IN_MILLISECONDS
          }).catch(() => undefined);
          const warningsAfterFirstLoad = takeWarnings();

          await app.plugins.disablePlugin(pluginId);
          await enablePlugin();
          await sleep(QUIET_IN_MILLISECONDS);
          return {
            baseAfter: withoutRoot(await app.vault.read(base)),
            noteAfter: withoutRoot(await app.vault.read(note)),
            noteBefore: withoutRoot(noteBefore),
            warningsAfterFirstLoad,
            warningsAfterSecondLoad: takeWarnings()
          };
        } finally {
          if (!app.plugins.getPlugin(pluginId)) {
            await app.plugins.enablePlugin(pluginId);
          }
          await configureCommunityPlugin({
            app,
            pluginId,
            settings: Object.fromEntries(SETTING_KEYS.map((key) => [key, originalData[key] ?? false]))
          });
          // Through the adapter, so the teardown does not travel back through the delete path this plugin patches.
          for (const path of [root, settingsPath]) {
            if (await app.vault.adapter.exists(path)) {
              await (path === root ? app.vault.adapter.rmdir(path, true) : app.vault.adapter.remove(path));
            }
          }
        }

        async function enablePlugin(): Promise<void> {
          let isLoaded = false;
          const eventRef = app.workspace.on('obsidian-lib:plugin-loaded', (payload: PluginLoadedPayloadLike) => {
            if (payload.pluginId === pluginId) {
              isLoaded = true;
            }
          });
          try {
            await app.plugins.enablePlugin(pluginId);
            await waitUntil({
              message: 'the plugin finishes loading',
              predicate: () => isLoaded,
              timeoutInMilliseconds: LOAD_TIMEOUT_IN_MILLISECONDS
            });
          } finally {
            app.workspace.offref(eventRef);
          }
        }

        function findWarnings(): Element[] {
          return [...activeDocument.querySelectorAll('.notice')].filter((element) => element.textContent.includes(WARNING_TEXT));
        }

        function takeWarnings(): string[] {
          return findWarnings().map((element) => {
            element.remove();
            return withoutRoot(element.textContent);
          });
        }

        function withoutRoot(text: string): string {
          return text.replaceAll(`${root}/`, '');
        }
      },
      input: { pluginId: PLUGIN_ID }
    });

    // The suite proves nothing unless the follow-ups were really cut short.
    expect(result.noteBefore).toBe('---\nsource: Projects/Plan.md\n---\n<img src="Projects/pic.png">\n');
    expect(result.noteAfter).toBe('---\nsource: Archive/Plan.md\n---\n<img src="Archive/pic.png">\n');
    expect(result.baseAfter).toBe('filters:\n  and:\n    - file.inFolder("Archive")\n');
    expect(result.warningsAfterFirstLoad).toEqual([expect.stringContaining('folder = Projects → Archive')]);
    expect(result.warningsAfterSecondLoad).toEqual([]);
  });
});
