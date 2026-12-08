import { evalInObsidian } from 'obsidian-integration-testing';
import {
  afterAll,
  beforeAll,
  describe,
  expect,
  it
} from 'vitest';

import type { PluginSettingsSnapshot } from '../settings/settings-snapshot.integration-helper.ts';

import {
  readPluginSettings,
  writePluginSettings
} from '../settings/settings-snapshot.integration-helper.ts';

/*
 * A script moved about 60 notes into kind subfolders, one awaited `renameFile` after another, under relative
 * links. Afterwards some moved notes still held their relative links as written from the old folder, and some
 * notes that never moved still named a moved note at its old path. Each rename's handler runs later, from a
 * serial queue, so by the time one note's handler rewrites that note's own links, the notes those links name
 * may have moved too.
 */

interface MoveResult {
  readonly contents: Record<string, string>;
  readonly unresolvedLinks: string[];
}

let originalSettings: PluginSettingsSnapshot;
beforeAll(async () => {
  originalSettings = await readPluginSettings();
  await writePluginSettings({ ...originalSettings, shouldHandleRenames: true });
});
afterAll(async () => {
  await writePluginSettings(originalSettings);
});

describe('notes moved one after another by awaited renameFile calls', () => {
  it('leaves every relative link resolving', async () => {
    const result = await evalInObsidian({
      async callback({ app, lib: { flushQueue, useVaultConfig, waitUntil } }): Promise<MoveResult> {
        // Under the transport's ~30s per-closure cap, not at it.
        const WAIT_TIMEOUT_IN_MILLISECONDS = 8000;
        const root = `sequential-moves-${Date.now().toString()}`;
        const files: Record<string, string> = {
          '@Bag.md': '[stadium](./Bag/stadium-bag.md)\n[storage](./Storage.md)\n',
          'aisle-nas.md': '# NAS\n',
          'Bag/stadium-bag.md': '# Stadium bag\n',
          'brass-drive.md': '[pc](./PC/velvet-pc.md)\n[nas](./aisle-nas.md)\n',
          'journey-drive.md': '[nas](./aisle-nas.md)\n[brass](./brass-drive.md)\n',
          'PC/velvet-pc.md': '[brass](../brass-drive.md)\n',
          'Script/about-nas.md': '[nas](../aisle-nas.md)\n',
          'Storage.md': '[brass](./brass-drive.md)\n[journey](./journey-drive.md)\n[nas](./aisle-nas.md)\n'
        };
        const moves: [string, string][] = [
          ['brass-drive.md', 'Drive/brass-drive.md'],
          ['journey-drive.md', 'Drive/journey-drive.md'],
          ['aisle-nas.md', 'NAS/aisle-nas.md'],
          ['@Bag.md', 'Bag/!.md']
        ];
        const vaultConfigOverride = await useVaultConfig({ values: { newLinkFormat: 'relative', useMarkdownLinks: true } });

        function getUnresolvedLinks(): string[] {
          const unresolved: string[] = [];
          for (const file of app.vault.getMarkdownFiles()) {
            if (!file.path.startsWith(`${root}/`)) {
              continue;
            }
            for (const link of app.metadataCache.getFileCache(file)?.links ?? []) {
              if (!app.metadataCache.getFirstLinkpathDest(link.link, file.path)) {
                unresolved.push(`${file.path.slice(root.length + 1)}: ${link.original}`);
              }
            }
          }
          return unresolved;
        }

        try {
          for (const folder of ['', '/Bag', '/PC', '/Script', '/Drive', '/NAS']) {
            await app.vault.createFolder(`${root}${folder}`);
          }
          for (const [path, content] of Object.entries(files)) {
            await app.vault.create(`${root}/${path}`, content);
          }
          await waitUntil({
            message: 'every link of the fixture resolves',
            predicate: () => {
              const linkCount = app.vault.getMarkdownFiles()
                .filter((file) => file.path.startsWith(`${root}/`))
                .reduce((count, file) => count + (app.metadataCache.getFileCache(file)?.links?.length ?? 0), 0);
              return linkCount === 11 && getUnresolvedLinks().length === 0;
            },
            timeoutInMilliseconds: WAIT_TIMEOUT_IN_MILLISECONDS
          });

          for (const [oldPath, newPath] of moves) {
            const file = app.vault.getFileByPath(`${root}/${oldPath}`);
            if (!file) {
              throw new Error(`No file at ${oldPath}`);
            }
            await app.fileManager.renameFile(file, `${root}/${newPath}`);
          }

          await waitUntil({
            message: 'every link resolves after the moves',
            predicate: () => getUnresolvedLinks().length === 0,
            timeoutInMilliseconds: WAIT_TIMEOUT_IN_MILLISECONDS
          }).catch(() => undefined);
          await flushQueue();
          await new Promise<void>((resolve) => {
            app.metadataCache.onCleanCache(resolve);
          });

          const contents: Record<string, string> = {};
          for (const file of app.vault.getMarkdownFiles()) {
            if (file.path.startsWith(`${root}/`)) {
              contents[file.path.slice(root.length + 1)] = await app.vault.read(file);
            }
          }
          return { contents, unresolvedLinks: getUnresolvedLinks() };
        } finally {
          await flushQueue();
          await vaultConfigOverride.restore();
          const folder = app.vault.getFolderByPath(root);
          if (folder) {
            await app.fileManager.trashFile(folder);
          }
        }
      }
    });
    expect(result.unresolvedLinks, JSON.stringify(result.contents, null, 2)).toEqual([]);
    expect(result.contents).toEqual({
      'Bag/!.md': '[stadium](./stadium-bag.md)\n[storage](../Storage.md)\n',
      'Bag/stadium-bag.md': '# Stadium bag\n',
      'Drive/brass-drive.md': '[pc](../PC/velvet-pc.md)\n[nas](../NAS/aisle-nas.md)\n',
      'Drive/journey-drive.md': '[nas](../NAS/aisle-nas.md)\n[brass](./brass-drive.md)\n',
      'NAS/aisle-nas.md': '# NAS\n',
      'PC/velvet-pc.md': '[brass](../Drive/brass-drive.md)\n',
      'Script/about-nas.md': '[nas](../NAS/aisle-nas.md)\n',
      'Storage.md': '[brass](./Drive/brass-drive.md)\n[journey](./Drive/journey-drive.md)\n[nas](./NAS/aisle-nas.md)\n'
    });
  });

  it('leaves every relative frontmatter markdown link resolving', async () => {
    const result = await evalInObsidian({
      async callback({ app, lib: { flushQueue, useVaultConfig, waitUntil } }): Promise<Record<string, string>> {
        // Under the transport's ~30s per-closure cap, not at it.
        const WAIT_TIMEOUT_IN_MILLISECONDS = 8000;
        const root = `sequential-frontmatter-moves-${Date.now().toString()}`;
        const files: Record<string, string> = {
          'aisle-nas.md': '# NAS\n',
          'journey-drive.md': '---\npartOf: "[aisle-nas](<./aisle-nas.md>)"\n---\n',
          'Script/about-nas.md': '---\nabout: "[aisle-nas](<../aisle-nas.md>)"\n---\n'
        };
        const moves: [string, string][] = [
          ['journey-drive.md', 'Drive/journey-drive.md'],
          ['aisle-nas.md', 'NAS/aisle-nas.md']
        ];
        const vaultConfigOverride = await useVaultConfig({ values: { newLinkFormat: 'relative', useMarkdownLinks: true } });
        try {
          for (const folder of ['', '/Script', '/Drive', '/NAS']) {
            await app.vault.createFolder(`${root}${folder}`);
          }
          for (const [path, content] of Object.entries(files)) {
            await app.vault.create(`${root}/${path}`, content);
          }
          await waitUntil({
            message: 'both frontmatter links of the fixture resolve',
            predicate: () =>
              ['journey-drive.md', 'Script/about-nas.md'].every((path) => {
                const link = app.metadataCache.getCache(`${root}/${path}`)?.frontmatterLinks?.[0];
                return !!link && app.metadataCache.getFirstLinkpathDest(link.link, `${root}/${path}`) !== null;
              }),
            timeoutInMilliseconds: WAIT_TIMEOUT_IN_MILLISECONDS
          });

          for (const [oldPath, newPath] of moves) {
            const file = app.vault.getFileByPath(`${root}/${oldPath}`);
            if (!file) {
              throw new Error(`No file at ${oldPath}`);
            }
            await app.fileManager.renameFile(file, `${root}/${newPath}`);
          }

          await waitUntil({
            message: 'both frontmatter links name the moved note',
            predicate: async () => {
              const contents = await Promise.all(['Drive/journey-drive.md', 'Script/about-nas.md'].map(async (path) => await app.vault.adapter.read(`${root}/${path}`)));
              return contents.every((content) => content.includes('NAS/aisle-nas.md'));
            },
            timeoutInMilliseconds: WAIT_TIMEOUT_IN_MILLISECONDS
          }).catch(() => undefined);
          await flushQueue();

          const contents: Record<string, string> = {};
          for (const file of app.vault.getMarkdownFiles()) {
            if (file.path.startsWith(`${root}/`)) {
              contents[file.path.slice(root.length + 1)] = await app.vault.read(file);
            }
          }
          return contents;
        } finally {
          await flushQueue();
          await vaultConfigOverride.restore();
          const folder = app.vault.getFolderByPath(root);
          if (folder) {
            await app.fileManager.trashFile(folder);
          }
        }
      }
    });
    expect(result).toEqual({
      'Drive/journey-drive.md': '---\npartOf: "[aisle-nas](<../NAS/aisle-nas.md>)"\n---\n',
      'NAS/aisle-nas.md': '# NAS\n',
      'Script/about-nas.md': '---\nabout: "[aisle-nas](<../NAS/aisle-nas.md>)"\n---\n'
    });
  });

  it('rewrites every embed of images moved one after another', async () => {
    const result = await evalInObsidian({
      async callback({ app, lib: { flushQueue, useVaultConfig, waitUntil } }): Promise<string> {
        // Under the transport's ~30s per-closure cap, not at it.
        const WAIT_TIMEOUT_IN_MILLISECONDS = 8000;
        const root = `sequential-image-moves-${Date.now().toString()}`;
        const imageNames = ['a', 'b', 'c', 'd', 'e'];
        const vaultConfigOverride = await useVaultConfig({ values: { newLinkFormat: 'relative', useMarkdownLinks: true } });
        try {
          await app.vault.createFolder(`${root}/Bag/!!files/!`);
          for (const name of imageNames) {
            await app.vault.createBinary(`${root}/Bag/!!files/${name}.png`, new ArrayBuffer(8));
          }
          const note = await app.vault.create(
            `${root}/Bag/!.md`,
            imageNames.map((name) => `![${name}](./!!files/${name}.png)`).join('\n')
          );
          await waitUntil({
            message: 'every embed of the note resolves',
            predicate: () => (app.metadataCache.getFileCache(note)?.embeds ?? []).filter((embed) => app.metadataCache.getFirstLinkpathDest(embed.link, note.path) !== null).length === imageNames.length,
            timeoutInMilliseconds: WAIT_TIMEOUT_IN_MILLISECONDS
          });

          for (const name of imageNames) {
            const image = app.vault.getFileByPath(`${root}/Bag/!!files/${name}.png`);
            if (!image) {
              throw new Error(`No image ${name}`);
            }
            await app.fileManager.renameFile(image, `${root}/Bag/!!files/!/${name}.png`);
          }

          await waitUntil({
            message: 'every embed is rewritten',
            predicate: async () => {
              const content = await app.vault.read(note);
              return content.split('!!files/!/').length === imageNames.length + 1;
            },
            timeoutInMilliseconds: WAIT_TIMEOUT_IN_MILLISECONDS
          }).catch(() => undefined);
          await flushQueue();
          return await app.vault.read(note);
        } finally {
          await flushQueue();
          await vaultConfigOverride.restore();
          const folder = app.vault.getFolderByPath(root);
          if (folder) {
            await app.fileManager.trashFile(folder);
          }
        }
      }
    });
    expect(result).toBe(['a', 'b', 'c', 'd', 'e'].map((name) => `![${name}](./!!files/!/${name}.png)`).join('\n'));
  });
});
