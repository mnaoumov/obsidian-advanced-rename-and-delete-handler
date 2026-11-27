import dedent from 'dedent';
import { evalInObsidian } from 'obsidian-integration-testing';
import {
  describe,
  expect,
  it
} from 'vitest';

/*
 * Obsidian's link update never reads a `.base` file or a `base` code block, so `shouldUpdateBasesReferences` does.
 * This moves a folder and then renames a note inside it, as one batch, while a `.base` file and a note's `base` block
 * filter on that folder and link to that note four ways. It waits for the batch to settle and reads both back.
 *
 * It runs with renames left to Obsidian, the default: the rewrite does not depend on this plugin's link handler.
 * The setting is not in the published API, so it goes in through `configureCommunityPlugin`, and the closure puts
 * back what `data.json` held.
 *
 * Cross-platform: Bases run on phones too.
 */

const PLUGIN_ID = 'advanced-rename-and-delete-handler';

interface BasesReferenceUpdateResult {
  readonly baseContent: string;
  readonly noteContent: string;
  readonly noticeTexts: readonly string[];
}

describe('References inside Bases after a rename', () => {
  it('follow the moved folder and the renamed note', async () => {
    const result = await renameAndRead();

    expect(result.baseContent).toBe(`${dedent`
      filters:
        and:
          - file.inFolder("rdh-bases/Archive")
          - 'file.path.startsWith("rdh-bases/Archive/")'
      formulas:
        linksPlan: file.hasLink(link("rdh Roadmap"))
      views:
        - type: table
          name: Table
          filters:
            or:
              - file.basename == "rdh Roadmap"
              - note.related.contains("[[rdh-bases/Archive/rdh Roadmap|plan]]")
    `}\n`);
    expect(result.noteContent).toBe(`${dedent`
      file.inFolder("rdh-bases/Projects")

      \`\`\`base
      filters: file.inFolder("rdh-bases/Archive")
      \`\`\`
    `}\n`);
    expect(result.noticeTexts).toEqual([expect.stringContaining('Updated 6 references inside Bases in 2 files.')]);
  });
});

async function renameAndRead(): Promise<BasesReferenceUpdateResult> {
  return await evalInObsidian({
    async callback({
      app,
      lib: {
        configureCommunityPlugin,
        waitUntil
      },
      pluginId
    }): Promise<BasesReferenceUpdateResult> {
      const FOLDER = 'rdh-bases';
      // Under the transport's ~30s per-closure cap, not at it. Charged twice: the rewrite, then the notice.
      const WAIT_TIMEOUT_IN_MILLISECONDS = 10_000;

      const dataPath = `${app.vault.configDir}/plugins/${pluginId}/data.json`;
      const originalData = await app.vault.adapter.exists(dataPath)
        ? JSON.parse(await app.vault.adapter.read(dataPath)) as Record<string, unknown>
        : {};
      const originalShouldUpdateBasesReferences = originalData['shouldUpdateBasesReferences'] ?? false;

      try {
        await configureCommunityPlugin({
          app,
          pluginId,
          settings: { shouldUpdateBasesReferences: true }
        });

        await app.vault.createFolder(`${FOLDER}/Projects`);
        await app.vault.create(`${FOLDER}/Projects/rdh Plan.md`, '');
        const base = await app.vault.create(
          `${FOLDER}/view.base`,
          [
            'filters:',
            '  and:',
            `    - file.inFolder("${FOLDER}/Projects")`,
            `    - 'file.path.startsWith("${FOLDER}/Projects/")'`,
            'formulas:',
            '  linksPlan: file.hasLink(link("rdh Plan"))',
            'views:',
            '  - type: table',
            '    name: Table',
            '    filters:',
            '      or:',
            '        - file.basename == "rdh Plan"',
            `        - note.related.contains("[[${FOLDER}/Projects/rdh Plan|plan]]")`,
            ''
          ].join('\n')
        );
        const note = await app.vault.create(
          `${FOLDER}/note.md`,
          [
            `file.inFolder("${FOLDER}/Projects")`,
            '',
            '```base',
            `filters: file.inFolder("${FOLDER}/Projects")`,
            '```',
            ''
          ].join('\n')
        );
        const baseContentBefore = await app.vault.read(base);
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
          message: 'the base and the note are rewritten once the batch settles',
          predicate: async () => {
            const baseContent = await app.vault.read(base);
            const noteContent = await app.vault.read(note);
            return baseContent !== baseContentBefore && noteContent.includes('Archive');
          },
          timeoutInMilliseconds: WAIT_TIMEOUT_IN_MILLISECONDS
        });
        await waitUntil({
          message: 'the notice is shown',
          predicate: () => [...document.querySelectorAll('.notice')].some((noticeEl) => !noticesBefore.has(noticeEl) && noticeEl.textContent.includes('Bases')),
          timeoutInMilliseconds: WAIT_TIMEOUT_IN_MILLISECONDS
        });

        return {
          baseContent: await app.vault.read(base),
          noteContent: await app.vault.read(note),
          noticeTexts: [...document.querySelectorAll('.notice')]
            .filter((noticeEl) => !noticesBefore.has(noticeEl))
            .map((noticeEl) => noticeEl.textContent)
            .filter((text) => text.includes('Bases'))
        };
      } finally {
        await configureCommunityPlugin({
          app,
          pluginId,
          settings: { shouldUpdateBasesReferences: originalShouldUpdateBasesReferences }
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
