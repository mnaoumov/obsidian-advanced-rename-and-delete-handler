import dedent from 'dedent';
import { evalInObsidian } from 'obsidian-integration-testing';
import {
  describe,
  expect,
  it
} from 'vitest';

/*
 * Obsidian's link update rewrites a property only when its value is a link, so `shouldUpdateFrontmatterPaths`
 * rewrites a bare path. This moves a folder and then renames a note inside it, as one batch, while another note's
 * frontmatter names that note and an image in the folder by their full paths, once plainly, once quoted and once in a
 * list. It waits for the batch to settle and reads the note back: the frontmatter follows, the same path in the body
 * does not, and neither does a value that names the folder.
 *
 * It runs with renames left to Obsidian, the default: the rewrite does not depend on this plugin's link handler.
 * The setting is not in the published API, so it goes in through `configureCommunityPlugin`, and the closure puts
 * back what `data.json` held.
 *
 * Cross-platform: properties are edited on phones too.
 */

const PLUGIN_ID = 'advanced-rename-and-delete-handler';

interface FrontmatterPathUpdateResult {
  readonly noteContent: string;
  readonly noticeTexts: readonly string[];
}

describe('Plain paths in properties after a rename', () => {
  it('follow the moved folder and the renamed note', async () => {
    const result = await renameAndRead();

    expect(result.noteContent).toBe(`${dedent`
      ---
      source: rdh-fm/Archive/rdh Roadmap.md
      cover: "rdh-fm/Archive/rdh pic.png"
      sources:
        - rdh-fm/Archive/rdh Roadmap.md
      folder: rdh-fm/Projects
      ---
      rdh-fm/Projects/rdh Plan.md
    `}\n`);
    expect(result.noticeTexts).toEqual([expect.stringContaining('Updated 3 paths in the properties of 1 note.')]);
  });
});

async function renameAndRead(): Promise<FrontmatterPathUpdateResult> {
  return await evalInObsidian({
    async callback({
      app,
      lib: {
        configureCommunityPlugin,
        waitUntil
      },
      pluginId
    }): Promise<FrontmatterPathUpdateResult> {
      const FOLDER = 'rdh-fm';
      // Under the transport's ~30s per-closure cap, not at it. Charged twice: the rewrite, then the notice.
      const WAIT_TIMEOUT_IN_MILLISECONDS = 10_000;

      const dataPath = `${app.vault.configDir}/plugins/${pluginId}/data.json`;
      const originalData = await app.vault.adapter.exists(dataPath)
        ? JSON.parse(await app.vault.adapter.read(dataPath)) as Record<string, unknown>
        : {};
      const originalShouldUpdateFrontmatterPaths = originalData['shouldUpdateFrontmatterPaths'] ?? false;

      try {
        await configureCommunityPlugin({
          app,
          pluginId,
          settings: { shouldUpdateFrontmatterPaths: true }
        });

        await app.vault.createFolder(`${FOLDER}/Projects`);
        await app.vault.create(`${FOLDER}/Projects/rdh Plan.md`, '');
        await app.vault.createBinary(`${FOLDER}/Projects/rdh pic.png`, new ArrayBuffer(0));
        const note = await app.vault.create(
          `${FOLDER}/note.md`,
          [
            '---',
            `source: ${FOLDER}/Projects/rdh Plan.md`,
            `cover: "${FOLDER}/Projects/rdh pic.png"`,
            'sources:',
            `  - ${FOLDER}/Projects/rdh Plan.md`,
            `folder: ${FOLDER}/Projects`,
            '---',
            `${FOLDER}/Projects/rdh Plan.md`,
            ''
          ].join('\n')
        );
        const noticesBefore = new Set(document.querySelectorAll('.notice'));

        const projectsFolder = app.vault.getFolderByPath(`${FOLDER}/Projects`);
        if (projectsFolder === null) {
          throw new Error('The staged folder is missing.');
        }

        await app.fileManager.renameFile(projectsFolder, `${FOLDER}/Archive`);
        const plan = app.vault.getFileByPath(`${FOLDER}/Archive/rdh Plan.md`);
        if (plan === null) {
          throw new Error('The staged note did not move with its folder.');
        }

        await app.fileManager.renameFile(plan, `${FOLDER}/Archive/rdh Roadmap.md`);
        await waitUntil({
          message: 'the note is rewritten once the batch settles',
          predicate: async () => {
            const noteContent = await app.vault.read(note);
            return noteContent.includes('Roadmap');
          },
          timeoutInMilliseconds: WAIT_TIMEOUT_IN_MILLISECONDS
        });
        await waitUntil({
          message: 'the notice is shown',
          predicate: () => [...document.querySelectorAll('.notice')].some((noticeEl) => !noticesBefore.has(noticeEl) && noticeEl.textContent.includes('in the properties of')),
          timeoutInMilliseconds: WAIT_TIMEOUT_IN_MILLISECONDS
        });

        return {
          noteContent: await app.vault.read(note),
          noticeTexts: [...document.querySelectorAll('.notice')]
            .filter((noticeEl) => !noticesBefore.has(noticeEl))
            .map((noticeEl) => noticeEl.textContent)
            .filter((text) => text.includes('in the properties of'))
        };
      } finally {
        await configureCommunityPlugin({
          app,
          pluginId,
          settings: { shouldUpdateFrontmatterPaths: originalShouldUpdateFrontmatterPaths }
        });
        // Through the adapter, so the teardown does not travel back through the delete path this plugin patches.
        if (await app.vault.adapter.exists(FOLDER)) {
          await app.vault.adapter.rmdir(FOLDER, true);
        }
      }
    },
    input: {
      pluginId: PLUGIN_ID
    }
  });
}
