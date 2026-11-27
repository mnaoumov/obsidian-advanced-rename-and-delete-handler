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
import { FrontmatterPathUpdater } from './frontmatter-path-updater.ts';

let app: AppOriginal;
let settings: PluginSettings;
let showNotice: ReturnType<typeof vi.fn>;

function createUpdater(files: Record<string, string>): FrontmatterPathUpdater {
  app = App.createConfigured__({ files }).asOriginalType__();
  return new FrontmatterPathUpdater({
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
async function renameAndHandle(updater: FrontmatterPathUpdater, renames: Record<string, string>): Promise<void> {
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
  settings.shouldUpdateFrontmatterPaths = true;
  showNotice = vi.fn();
});

describe('FrontmatterPathUpdater', () => {
  it('should do nothing while the setting is off', async () => {
    settings.shouldUpdateFrontmatterPaths = false;
    const updater = createUpdater({ 'note.md': '---\nsource: src/a.md\n---\n', 'src/a.md': '' });

    await renameAndHandle(updater, { 'src/a.md': 'src/b.md' });

    expect(await read('note.md')).toBe('---\nsource: src/a.md\n---\n');
  });

  it('should rewrite only the notes that name a renamed file, and announce it', async () => {
    const updater = createUpdater({
      'notes/one.md': '---\nsource: Old/a.md\nimage: Old/pic.png\n---\nOld/a.md in the body\n',
      'notes/other.md': '---\nsource: Elsewhere/a.md\n---\n',
      'notes/two.md': '---\nsources:\n  - Old/a.md\n---\n',
      'Old/a.md': '',
      'Old/pic.png': ''
    });
    const process = vi.spyOn(app.vault, 'process');

    await renameAndHandle(updater, { 'Old': 'New', 'Old/a.md': 'New/a.md', 'Old/pic.png': 'New/pic.png' });

    expect(await read('notes/one.md')).toBe('---\nsource: New/a.md\nimage: New/pic.png\n---\nOld/a.md in the body\n');
    expect(await read('notes/two.md')).toBe('---\nsources:\n  - New/a.md\n---\n');
    expect(await read('notes/other.md')).toBe('---\nsource: Elsewhere/a.md\n---\n');
    expect(process.mock.calls.map(([file]) => file.path).sort()).toEqual(['notes/one.md', 'notes/two.md']);
    expect(showNotice).toHaveBeenCalledWith('Updated 3 paths in the frontmatter of 2 notes.');
  });

  it('should leave a value equal to a renamed folder alone', async () => {
    const updater = createUpdater({ 'Done/a.md': '', 'note.md': '---\nstatus: Done\n---\n' });

    await renameAndHandle(updater, { 'Done': 'Finished', 'Done/a.md': 'Finished/a.md' });

    expect(await read('note.md')).toBe('---\nstatus: Done\n---\n');
    expect(showNotice).not.toHaveBeenCalled();
  });

  it('should rewrite the renamed note itself', async () => {
    const updater = createUpdater({ 'a.md': '---\nself: a.md\n---\n' });

    await renameAndHandle(updater, { 'a.md': 'b.md' });

    expect(await read('b.md')).toBe('---\nself: b.md\n---\n');
  });

  it('should skip an ignored note and stay silent when the notice is off', async () => {
    settings.excludePaths = ['ignored'];
    settings.shouldShowLinkUpdateNotice = false;
    const updater = createUpdater({ 'a.md': '', 'ignored/note.md': '---\nx: a.md\n---\n', 'note.md': '---\nx: a.md\n---\n' });

    await renameAndHandle(updater, { 'a.md': 'b.md' });

    expect(await read('ignored/note.md')).toBe('---\nx: a.md\n---\n');
    expect(await read('note.md')).toBe('---\nx: b.md\n---\n');
    expect(showNotice).not.toHaveBeenCalled();
  });

  it('should read a note again only once it changed', async () => {
    const updater = createUpdater({ 'a.md': '', 'b.md': '', 'note.md': 'no frontmatter' });
    const cachedRead = vi.spyOn(app.vault, 'cachedRead');

    await renameAndHandle(updater, { 'a.md': 'c.md' });
    await renameAndHandle(updater, { 'b.md': 'd.md' });

    expect(cachedRead.mock.calls.filter(([file]) => file.path === 'note.md')).toHaveLength(1);

    await app.vault.modify(ensureNonNullable(app.vault.getFileByPath('note.md')), '---\nx: c.md\n---\n');
    await renameAndHandle(updater, { 'c.md': 'e.md' });

    expect(await read('note.md')).toBe('---\nx: e.md\n---\n');
  });

  it('should not count a note whose content changed before the write', async () => {
    const updater = createUpdater({ 'a.md': '', 'note.md': '---\nx: a.md\n---\n' });
    const note = ensureNonNullable(app.vault.getFileByPath('note.md'));
    vi.spyOn(app.vault, 'process').mockImplementationOnce(async (_file, function_) => {
      await app.vault.modify(note, 'x');
      return function_('x');
    });

    await renameAndHandle(updater, { 'a.md': 'b.md' });

    expect(showNotice).not.toHaveBeenCalled();
  });

  it('should do nothing for a batch of folders only', async () => {
    const updater = createUpdater({ 'note.md': '---\nx: Empty\n---\n' });
    await app.vault.createFolder('Empty');
    const cachedRead = vi.spyOn(app.vault, 'cachedRead');

    await renameAndHandle(updater, { Empty: 'Full' });

    expect(cachedRead).not.toHaveBeenCalled();
  });
});
