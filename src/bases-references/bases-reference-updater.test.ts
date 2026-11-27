import type { PluginNoticeComponent } from '@mnaoumov/obsidian-lib/components/plugin-notice-component';
import type { App as AppOriginal } from 'obsidian';

import { castTo } from '@mnaoumov/typescript-lib/object-utils';
import { ensureNonNullable } from '@mnaoumov/typescript-lib/type-guards';
import { App } from 'obsidian-test-mocks/obsidian';
import {
  beforeEach,
  describe,
  expect,
  it,
  vi
} from 'vitest';

import type { PluginSettingsComponent } from '../settings/plugin-settings-component.ts';

import { PluginSettings } from '../settings/plugin-settings.ts';
import { BasesReferenceUpdater } from './bases-reference-updater.ts';

let app: AppOriginal;
let settings: PluginSettings;
let showNotice: ReturnType<typeof vi.fn>;

function createUpdater(files: Record<string, string>): BasesReferenceUpdater {
  app = App.createConfigured__({ files }).asOriginalType__();
  return new BasesReferenceUpdater({
    app,
    pluginNoticeComponent: castTo<PluginNoticeComponent>({ showNotice }),
    pluginSettingsComponent: castTo<PluginSettingsComponent>({ settings })
  });
}

async function read(path: string): Promise<string> {
  return await app.vault.read(ensureNonNullable(app.vault.getFileByPath(path)));
}

/**
 * Renames through the vault, the way the batch component sees it, and hands the updater the batch.
 *
 * @param updater - The updater.
 * @param renames - Old path to new path.
 */
async function renameAndHandle(updater: BasesReferenceUpdater, renames: Record<string, string>): Promise<void> {
  for (const [oldPath, newPath] of Object.entries(renames)) {
    const file = app.vault.getAbstractFileByPath(oldPath);
    if (file !== null) {
      await app.vault.rename(file, newPath);
    }
  }

  await updater.handleRenames(new Map(Object.entries(renames)));
}

beforeEach(() => {
  settings = new PluginSettings();
  settings.shouldUpdateBasesReferences = true;
  showNotice = vi.fn();
});

describe('BasesReferenceUpdater', () => {
  it('should do nothing while the setting is off', async () => {
    settings.shouldUpdateBasesReferences = false;
    const updater = createUpdater({ 'Old/Plan.md': '', 'view.base': 'filters: file.inFolder("Old")' });

    await renameAndHandle(updater, { 'Old': 'New', 'Old/Plan.md': 'New/Plan.md' });

    expect(await read('view.base')).toBe('filters: file.inFolder("Old")');
  });

  it('should rewrite base files and base blocks, and announce it', async () => {
    const updater = createUpdater({
      'notes/embed.md': '```base\nfilters: file.inFolder("Old")\n```\n',
      'notes/plain.md': 'file.inFolder("Old")',
      'Old/Plan.md': '',
      'other.base': 'filters: file.inFolder("Elsewhere")',
      'pic.png': '',
      'view.base': 'filters:\n  - file.inFolder("Old")\n  - file.hasLink(link("Old/Plan"))\n'
    });
    const process = vi.spyOn(app.vault, 'process');

    await renameAndHandle(updater, { 'Old': 'New', 'Old/Plan.md': 'New/Plan.md' });

    expect(await read('view.base')).toBe('filters:\n  - file.inFolder("New")\n  - file.hasLink(link("New/Plan"))\n');
    expect(await read('notes/embed.md')).toBe('```base\nfilters: file.inFolder("New")\n```\n');
    expect(await read('notes/plain.md')).toBe('file.inFolder("Old")');
    expect(process.mock.calls.map(([file]) => file.path).sort()).toEqual(['notes/embed.md', 'view.base']);
    expect(showNotice).toHaveBeenCalledWith('Updated 3 references inside Bases in 2 files.');
  });

  it('should skip an ignored file and stay silent when the notice is off', async () => {
    settings.excludePaths = ['ignored'];
    settings.shouldShowLinkUpdateNotice = false;
    const updater = createUpdater({ 'ignored/view.base': 'filters: file.inFolder("Old")', 'Old/a.md': '', 'view.base': 'filters: file.inFolder("Old")' });

    await renameAndHandle(updater, { 'Old': 'New', 'Old/a.md': 'New/a.md' });

    expect(await read('ignored/view.base')).toBe('filters: file.inFolder("Old")');
    expect(await read('view.base')).toBe('filters: file.inFolder("New")');
    expect(showNotice).not.toHaveBeenCalled();
  });

  it('should leave a bare name another file still has, and say so', async () => {
    const updater = createUpdater({ 'a/Plan.md': '', 'b/Plan.md': '', 'view.base': 'filters: link("Plan")' });

    await renameAndHandle(updater, { 'a/Plan.md': 'a/Roadmap.md' });

    expect(await read('view.base')).toBe('filters: link("Plan")');
    expect(showNotice).toHaveBeenCalledWith(
      'Left 1 reference inside Bases unchanged, because each names a file by a bare name that another file still has. Name the file by its full path there.'
    );
  });

  it('should read a note again only once it changed', async () => {
    const updater = createUpdater({ 'a.md': '', 'b.md': '', 'note.md': 'no base here' });
    const cachedRead = vi.spyOn(app.vault, 'cachedRead');

    await renameAndHandle(updater, { 'a.md': 'c.md' });
    await renameAndHandle(updater, { 'b.md': 'd.md' });

    expect(cachedRead.mock.calls.filter(([file]) => file.path === 'note.md')).toHaveLength(1);

    await app.vault.modify(ensureNonNullable(app.vault.getFileByPath('note.md')), '```base\nfilters: link("c")\n```\n');
    await renameAndHandle(updater, { 'c.md': 'e.md' });

    expect(await read('note.md')).toBe('```base\nfilters: link("e")\n```\n');
  });

  it('should not count a file whose content changed under the dry run', async () => {
    const updater = createUpdater({ 'Old/a.md': '', 'view.base': 'filters: file.inFolder("Old")' });
    const view = ensureNonNullable(app.vault.getFileByPath('view.base'));
    vi.spyOn(app.vault, 'process').mockImplementationOnce(async (_file, function_) => {
      await app.vault.modify(view, 'filters: x');
      return function_('filters: x');
    });

    await renameAndHandle(updater, { 'Old': 'New', 'Old/a.md': 'New/a.md' });

    expect(showNotice).not.toHaveBeenCalled();
  });
});
