import type { AbortSignalComponent } from '@mnaoumov/obsidian-lib/components/abort-signal-component';
import type { PluginNoticeComponent } from '@mnaoumov/obsidian-lib/components/plugin-notice-component';
import type {
  App as AppOriginal,
  Notice,
  TFile
} from 'obsidian';
import type { Mock } from 'vitest';

import { FILE_SYSTEM_TIMEOUT_MESSAGE } from '@mnaoumov/obsidian-lib/file-system-timeout';
import { SilentError } from '@mnaoumov/typescript-lib/error';
import { noop } from '@mnaoumov/typescript-lib/function';
import { castTo } from '@mnaoumov/typescript-lib/object-utils';
import {
  dirname,
  join
} from '@mnaoumov/typescript-lib/path';
import { ensureNonNullable } from '@mnaoumov/typescript-lib/type-guards';
import { strictProxy } from '@mnaoumov/typescript-test-toolkit/strict-proxy';
import {
  App,
  MetadataCache
} from 'obsidian-test-mocks/obsidian';
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi
} from 'vitest';

import type {
  PostponedLinkUpdate,
  PostponedLinkUpdatesComponent
} from '../rename-delete-handler/postponed-link-updates-component.ts';
import type { FileRename } from './rename-history.ts';

import { RenameJournal } from '../rename-delete-handler/rename-journal.ts';
import { InterruptedRenameFinisher } from './interrupted-rename-finisher.ts';

let abortController: AbortController;
let app: AppOriginal;
let isCanvasEnabled: boolean;
let postpone: Mock<PostponedLinkUpdatesComponent['postpone']>;
let renameJournal: RenameJournal;
let shouldShowNotice: boolean;
let showNotice: Mock<PluginNoticeComponent['showNotice']>;

/**
 * Opens a vault as an interrupted rename left it, and the finisher on it.
 *
 * @param files - The files, by path.
 * @returns The finisher.
 */
function createFinisher(files: Record<string, string>): InterruptedRenameFinisher {
  app = App.createConfigured__({ files }).asOriginalType__();
  Object.assign(app, { internalPlugins: { getEnabledPluginById: (): null | object => isCanvasEnabled ? {} : null } });
  app.workspace.layoutReady = true;
  app.vault.setConfig('newLinkFormat', 'shortest');
  // The mock has no lookup by name, and resolves a link without regard to the note it is in.
  Object.assign(app.metadataCache, { uniqueFileLookup: { add: noop, remove: noop } });
  vi.spyOn(app.metadataCache, 'getFirstLinkpathDest').mockImplementation(findTarget);
  Object.defineProperty(app.metadataCache, 'getLinkpathDest', {
    value: (linkPath: string, sourcePath: string): TFile[] => {
      const file = findTarget(linkPath, sourcePath);
      return file ? [file] : [];
    }
  });
  return new InterruptedRenameFinisher({
    abortSignalComponent: strictProxy<AbortSignalComponent>({ abortSignal: abortController.signal }),
    app,
    pluginNoticeComponent: castTo<PluginNoticeComponent>({ showNotice }),
    postponedLinkUpdatesComponent: strictProxy<PostponedLinkUpdatesComponent>({ postpone }),
    renameJournalCursor: renameJournal.openCursor(),
    resourceLockComponent: null,
    shouldShowNotice: () => shouldShowNotice,
    shouldUpdateFileNameAliases: (): null => null
  });
}

function findTarget(linkPath: string, sourcePath: string): null | TFile {
  const path = linkPath.startsWith('.') ? join(dirname(sourcePath), linkPath) : linkPath;
  return app.vault.getFiles().find((file) => [file.basename, file.name, file.path, file.path.replace(/\.md$/, '')].includes(path)) ?? null;
}

/**
 * Finishes an interrupted rename in a vault too busy to read its canvas.
 *
 * @param content - The canvas.
 * @returns The update that was left for later, with the vault no longer busy.
 */
async function postponeCanvas(content: string): Promise<PostponedLinkUpdate> {
  vi.useFakeTimers();
  const finisher = createFinisher({ 'board.canvas': content, 'new/alpha.md': '' });
  const timeout = new Error(FILE_SYSTEM_TIMEOUT_MESSAGE);
  const spies = [vi.spyOn(app.vault, 'read').mockRejectedValue(timeout), vi.spyOn(app.vault, 'cachedRead').mockRejectedValue(timeout)];
  const finishPromise = finisher.finish([{ newPath: 'new/alpha.md', oldPath: 'old/alpha.md' }]);
  await vi.runAllTimersAsync();
  await finishPromise;
  vi.useRealTimers();
  for (const spy of spies) {
    spy.mockRestore();
  }
  return ensureNonNullable(ensureNonNullable(postpone.mock.lastCall)[0][0]);
}

async function read(path: string): Promise<string> {
  return await app.vault.read(ensureNonNullable(app.vault.getFileByPath(path)));
}

/**
 * Renames a file the way the handler sees it: the journal hears of it.
 *
 * @param rename - The rename.
 */
async function renameNow(rename: FileRename): Promise<void> {
  await app.vault.rename(ensureNonNullable(app.vault.getFileByPath(rename.oldPath)), rename.newPath);
  // The mock leaves the cache of a renamed note at its old path.
  const cache = app.metadataCache.getCache(rename.oldPath);
  if (cache) {
    MetadataCache.fromOriginalType2__(app.metadataCache).setCache__(rename.newPath, cache);
  }
  renameJournal.record(rename.oldPath, rename.newPath);
}

beforeEach(() => {
  abortController = new AbortController();
  isCanvasEnabled = true;
  postpone = vi.fn<PostponedLinkUpdatesComponent['postpone']>();
  renameJournal = new RenameJournal();
  shouldShowNotice = true;
  showNotice = vi.fn<PluginNoticeComponent['showNotice']>(() => castTo<Notice>({ hide: noop, setMessage: noop }));
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('InterruptedRenameFinisher', () => {
  it('should not look at the vault when no rename was interrupted', async () => {
    const finisher = createFinisher({ 'holder.md': '[[gone]]' });
    const getMarkdownFiles = vi.spyOn(app.vault, 'getMarkdownFiles');

    await finisher.finish([]);

    expect(getMarkdownFiles).not.toHaveBeenCalled();
    renameJournal.record('a.md', 'b.md');
    expect(renameJournal.size).toBe(0);
  });

  it('should rewrite the links that still name an old path and say so', async () => {
    const finisher = createFinisher({
      'holder.md': '[[old/alpha|x]] [[old/alpha#Part|y]] [[new/alpha|z]]',
      'new/alpha.md': '',
      'other.md': '[[gone]] [[#Heading]]'
    });
    const process = vi.spyOn(app.vault, 'process');

    await finisher.finish([{ newPath: 'new/alpha.md', oldPath: 'old/alpha.md' }]);

    expect(await read('holder.md')).toBe('[[alpha|x]] [[alpha#Part|y]] [[new/alpha|z]]');
    expect(process.mock.calls.map(([file]) => file.path)).toEqual(['holder.md']);
    expect(showNotice).toHaveBeenCalledExactlyOnceWith('The plugin was stopped before it updated all links to renamed files. Updated the remaining 2 links in 1 file.');
  });

  it('should read a moved note\'s own relative link from where the note was', async () => {
    const finisher = createFinisher({
      'deep/er/moved.md': '[x](./still.md) [y](./also-moved.md)',
      'notes/still.md': '',
      'target/also-moved.md': ''
    });
    app.vault.setConfig('newLinkFormat', 'relative');

    await finisher.finish([
      { newPath: 'deep/er/moved.md', oldPath: 'notes/moved.md' },
      { newPath: 'target/also-moved.md', oldPath: 'notes/also-moved.md' }
    ]);

    expect(await read('deep/er/moved.md')).toBe('[x](../../notes/still.md) [y](../../target/also-moved.md)');
  });

  it('should leave a link to a renamed file that is gone since', async () => {
    const finisher = createFinisher({ 'holder.md': '[[old/alpha]]' });

    await finisher.finish([{ newPath: 'new/alpha.md', oldPath: 'old/alpha.md' }]);

    expect(await read('holder.md')).toBe('[[old/alpha]]');
    expect(showNotice).not.toHaveBeenCalled();
  });

  it('should follow files renamed while it waits and while it works', async () => {
    const finisher = createFinisher({
      'holder-1.md': '[[old/alpha|x]]',
      'holder-2.md': '[[old/alpha|x]]',
      'new/alpha.md': ''
    });
    await renameNow({ newPath: 'newer/alpha.md', oldPath: 'new/alpha.md' });
    const originalProcess = app.vault.process.bind(app.vault);
    vi.spyOn(app.vault, 'process').mockImplementationOnce(async (...arguments_) => {
      const content = await originalProcess(...arguments_);
      await renameNow({ newPath: 'newest/bravo.md', oldPath: 'newer/alpha.md' });
      await renameNow({ newPath: 'holder-3.md', oldPath: 'holder-2.md' });
      return content;
    });

    await finisher.finish([{ newPath: 'new/alpha.md', oldPath: 'old/alpha.md' }]);

    expect(await read('holder-3.md')).toBe('[[bravo|x]]');
  });

  it('should finish the other notes when one is not indexed', async () => {
    const finisher = createFinisher({ 'holder.md': '[[old/alpha|x]]', 'new/alpha.md': '', 'not-indexed.md': '[[old/alpha|x]]' });
    const originalGetFileCache = app.metadataCache.getFileCache.bind(app.metadataCache);
    vi.spyOn(app.metadataCache, 'getFileCache').mockImplementation((file) => file.path === 'not-indexed.md' ? null : originalGetFileCache(file));

    await finisher.finish([{ newPath: 'new/alpha.md', oldPath: 'old/alpha.md' }]);

    expect(await read('holder.md')).toBe('[[alpha|x]]');
    expect(await read('not-indexed.md')).toBe('[[old/alpha|x]]');
  });

  it('should say nothing when the link update notice is off', async () => {
    shouldShowNotice = false;
    const finisher = createFinisher({ 'holder.md': '[[old/alpha|x]]', 'new/alpha.md': '' });

    await finisher.finish([{ newPath: 'new/alpha.md', oldPath: 'old/alpha.md' }]);

    expect(await read('holder.md')).toBe('[[alpha|x]]');
    expect(showNotice).not.toHaveBeenCalled();
  });

  it('should rewrite a canvas', async () => {
    const finisher = createFinisher({
      'board.canvas': JSON.stringify({ edges: [], nodes: [{ file: 'old/alpha.md', id: '1', type: 'file' }, { id: '2', text: '[[old/alpha|x]]', type: 'text' }] }),
      'new/alpha.md': ''
    });

    await finisher.finish([{ newPath: 'new/alpha.md', oldPath: 'old/alpha.md' }]);

    expect(JSON.parse(await read('board.canvas'))).toMatchObject({ nodes: [{ file: 'new/alpha.md' }, { text: '[[alpha|x]]' }] });
  });

  it('should leave a canvas alone while the core plugin is disabled', async () => {
    isCanvasEnabled = false;
    const content = JSON.stringify({ edges: [], nodes: [{ file: 'old/alpha.md', id: '1', type: 'file' }] });
    const finisher = createFinisher({ 'board.canvas': content, 'new/alpha.md': '' });

    await finisher.finish([{ newPath: 'new/alpha.md', oldPath: 'old/alpha.md' }]);

    expect(await read('board.canvas')).toBe(content);
  });

  it('should finish the notes when a canvas cannot be read', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(noop);
    const finisher = createFinisher({ 'board.canvas': '{ not json', 'holder.md': '[[old/alpha|x]]', 'new/alpha.md': '' });
    const originalRead = app.vault.read.bind(app.vault);
    vi.spyOn(app.vault, 'read').mockImplementation((file) => file.path === 'board.canvas' ? Promise.reject(new Error('unreadable')) : originalRead(file));
    vi.spyOn(app.vault, 'cachedRead').mockImplementation((file) => file.path === 'board.canvas' ? Promise.reject(new Error('unreadable')) : originalRead(file));

    await finisher.finish([{ newPath: 'new/alpha.md', oldPath: 'old/alpha.md' }]);

    expect(await read('holder.md')).toBe('[[alpha|x]]');
    expect(consoleError).toHaveBeenCalled();
  });

  it('should follow a canvas renamed while another one is read', async () => {
    const content = JSON.stringify({ edges: [], nodes: [{ file: 'old/alpha.md', id: '1', type: 'file' }] });
    const finisher = createFinisher({ 'a.canvas': content, 'b.canvas': content, 'new/alpha.md': '' });
    const originalRead = app.vault.read.bind(app.vault);
    vi.spyOn(app.vault, 'read').mockImplementation(async (file) => {
      if (file.path === 'b.canvas' && !app.vault.getFileByPath('c.canvas')) {
        await renameNow({ newPath: 'c.canvas', oldPath: 'a.canvas' });
      }
      return await originalRead(file);
    });

    await finisher.finish([{ newPath: 'new/alpha.md', oldPath: 'old/alpha.md' }]);

    expect(await read('c.canvas')).toContain('new/alpha.md');
    expect(await read('b.canvas')).toContain('new/alpha.md');
  });

  it('should read a canvas later when the vault is too busy for it', async () => {
    const update = await postponeCanvas('{ "edges": [], "nodes": [{ "file": "old/alpha.md", "id": "1", "type": "file" }] }');
    expect(update.getNotePath()).toBe('board.canvas');

    await renameNow({ newPath: 'board-2.canvas', oldPath: 'board.canvas' });
    await renameNow({ newPath: 'newer/alpha.md', oldPath: 'new/alpha.md' });
    const process = vi.spyOn(app.vault, 'process').mockRejectedValueOnce(new Error('the try failed'));
    await expect(update.update(new AbortController().signal)).rejects.toThrow();
    process.mockRestore();
    await renameNow({ newPath: 'newest/alpha.md', oldPath: 'newer/alpha.md' });
    await update.update(new AbortController().signal);

    expect(update.getNotePath()).toBe('board-2.canvas');
    expect(await read('board-2.canvas')).toContain('newest/alpha.md');
  });

  it('should leave a canvas read later alone when no link in it is broken, or when it is gone', async () => {
    const update = await postponeCanvas('{ "edges": [], "nodes": [{ "file": "new/alpha.md", "id": "1", "type": "file" }] }');
    const process = vi.spyOn(app.vault, 'process');

    await update.update(new AbortController().signal);
    await app.vault.delete(ensureNonNullable(app.vault.getFileByPath('board.canvas')));
    await update.update(new AbortController().signal);

    expect(process).not.toHaveBeenCalled();
  });

  it('should go on with the other notes when one cannot be written', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(noop);
    const finisher = createFinisher({ 'a.md': '[[old/alpha|x]]', 'b.md': '[[old/alpha|x]]', 'new/alpha.md': '' });
    vi.spyOn(app.vault, 'process').mockRejectedValueOnce(new Error('read-only'));

    await finisher.finish([{ newPath: 'new/alpha.md', oldPath: 'old/alpha.md' }]);

    expect(await read('a.md')).toBe('[[old/alpha|x]]');
    expect(await read('b.md')).toBe('[[alpha|x]]');
    expect(consoleError).toHaveBeenCalled();
    expect(showNotice).toHaveBeenCalledWith(expect.stringContaining('1 link in 1 file'));
  });

  it('should hand a note the vault is too busy for to the later tries', async () => {
    vi.useFakeTimers();
    const finisher = createFinisher({ 'holder.md': '[[old/alpha|x]]', 'new/alpha.md': '' });
    const process = vi.spyOn(app.vault, 'process').mockRejectedValue(new Error(FILE_SYSTEM_TIMEOUT_MESSAGE));

    const finishPromise = finisher.finish([{ newPath: 'new/alpha.md', oldPath: 'old/alpha.md' }]);
    await vi.runAllTimersAsync();
    await finishPromise;
    vi.useRealTimers();

    const update = ensureNonNullable(ensureNonNullable(postpone.mock.lastCall)[0][0]);
    expect(update.getNotePath()).toBe('holder.md');
    expect(showNotice).not.toHaveBeenCalledWith(expect.stringContaining('Updated the remaining'));

    process.mockRestore();
    await renameNow({ newPath: 'holder-2.md', oldPath: 'holder.md' });
    await update.update(new AbortController().signal);
    expect(update.getNotePath()).toBe('holder-2.md');
    expect(await read('holder-2.md')).toBe('[[alpha|x]]');

    await app.vault.delete(ensureNonNullable(app.vault.getFileByPath('holder-2.md')));
    await expect(update.update(new AbortController().signal)).resolves.toBeUndefined();
  });

  it('should stop when the plugin unloads', async () => {
    const finisher = createFinisher({ 'a.md': '[[old/alpha|x]]', 'b.md': '[[old/alpha|x]]', 'new/alpha.md': '' });
    const originalProcess = app.vault.process.bind(app.vault);
    vi.spyOn(app.vault, 'process').mockImplementationOnce(async (...arguments_) => {
      const content = await originalProcess(...arguments_);
      abortController.abort(new SilentError('unloaded'));
      return content;
    });

    await expect(finisher.finish([{ newPath: 'new/alpha.md', oldPath: 'old/alpha.md' }])).rejects.toThrow('unloaded');

    expect(await read('b.md')).toBe('[[old/alpha|x]]');
    expect(showNotice).not.toHaveBeenCalled();
  });
});
