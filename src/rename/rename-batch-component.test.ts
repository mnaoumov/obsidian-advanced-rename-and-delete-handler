import type {
  App,
  EventRef,
  TAbstractFile,
  TFile
} from 'obsidian';
import type {
  Mock,
  MockInstance
} from 'vitest';

import {
  noop,
  noopAsync
} from '@mnaoumov/typescript-lib/function';
import { castTo } from '@mnaoumov/typescript-lib/object-utils';
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi
} from 'vitest';

import type { FileRename } from '../interrupted-renames/rename-history.ts';
import type { UnfinishedRenamesStore } from '../interrupted-renames/unfinished-renames-component.ts';
import type { PluginSettingsComponent } from '../settings/plugin-settings-component.ts';
import type { RenameBatchHandler } from './rename-batch-component.ts';

import { PluginSettings } from '../settings/plugin-settings.ts';
import {
  RENAME_BATCH_DELAY_IN_MILLISECONDS,
  RenameBatchComponent,
  TIMED_OUT_FILES_DELAY_IN_MILLISECONDS
} from './rename-batch-component.ts';

interface Deferred<T> {
  readonly promise: Promise<T>;
  readonly resolve: (value: T) => void;
}

type RenameListener = (file: TAbstractFile, oldPath: string) => void;

vi.mock('@mnaoumov/obsidian-lib/metadata-cache', () => ({
  ensureMetadataCacheReady: noopAsync
}));

let files: TAbstractFile[];
let layoutReadyCallbacks: (() => void)[] | null;
let listeners: RenameListener[];
let records: Map<string, unknown>;
let settings: PluginSettings;
let whenLoadedFromFile: Mock<PluginSettingsComponent['whenLoadedFromFile']>;

/**
 * Stands in for the device-local store, which outlives the component like the real one outlives the plugin.
 */
const store: UnfinishedRenamesStore = {
  async clear(): Promise<void> {
    await noopAsync();
    records.clear();
  },
  close: noop,
  async entries(): Promise<[string, unknown][]> {
    await noopAsync();
    return [...records];
  },
  async set(key, value): Promise<void> {
    await noopAsync();
    records.set(key, value);
  }
};

function createComponent(handlers: readonly RenameBatchHandler[]): RenameBatchComponent {
  const app = castTo<App>({
    vault: {
      getAbstractFileByPath: (path: string): null | TAbstractFile => files.find((file) => file.path === path) ?? null,
      offref: vi.fn(),
      on: (_name: string, listener: RenameListener): EventRef => {
        listeners.push(listener);
        return castTo<EventRef>({});
      }
    },
    workspace: {
      onLayoutReady: (callback: () => void): void => {
        if (layoutReadyCallbacks) {
          layoutReadyCallbacks.push(callback);
        } else {
          callback();
        }
      }
    }
  });
  const component = new RenameBatchComponent({
    app,
    handlers,
    openStore: (): Promise<UnfinishedRenamesStore> => Promise.resolve(store),
    pluginSettingsComponent: castTo<PluginSettingsComponent>({ settings, whenLoadedFromFile })
  });
  component.load();
  return component;
}

/**
 * Creates a promise that is resolved from outside.
 *
 * @returns The promise and the function that resolves it.
 */
function createDeferred<T>(): Deferred<T> {
  let resolvePromise: (value: T) => void = noop;
  const promise = new Promise<T>((resolve) => {
    resolvePromise = resolve;
  });
  return { promise, resolve: resolvePromise };
}

/**
 * Creates a handler that has nothing to come back to.
 *
 * @returns The handler.
 */
function createHandler(): Mock<RenameBatchHandler> {
  return vi.fn<RenameBatchHandler>().mockResolvedValue([]);
}

function fireRename(oldPath: string, newPath: string): void {
  for (const listener of listeners) {
    listener(castTo<TAbstractFile>({ path: newPath }), oldPath);
  }
}

/**
 * Leaves files at these paths, and nowhere else.
 *
 * @param paths - The paths.
 */
function setFiles(...paths: readonly string[]): void {
  files = paths.map((path) => castTo<TAbstractFile>({ path }));
}

async function settle(): Promise<void> {
  await vi.advanceTimersByTimeAsync(0);
}

beforeEach(() => {
  files = [];
  layoutReadyCallbacks = null;
  listeners = [];
  records = new Map();
  settings = new PluginSettings();
  settings.shouldUpdateFrontmatterPaths = true;
  whenLoadedFromFile = vi.fn<PluginSettingsComponent['whenLoadedFromFile']>().mockResolvedValue(undefined);
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('RenameBatchComponent', () => {
  it('should hand on one batch once the renames have stopped for the delay', async () => {
    const batches: Map<string, string>[] = [];
    createComponent([
      async (renames): Promise<readonly TFile[]> => {
        batches.push(new Map(renames));
        await noopAsync();
        return [];
      }
    ]);

    fireRename('a', 'b');
    await vi.advanceTimersByTimeAsync(RENAME_BATCH_DELAY_IN_MILLISECONDS - 1);
    fireRename('c', 'd');
    await vi.advanceTimersByTimeAsync(RENAME_BATCH_DELAY_IN_MILLISECONDS - 1);

    expect(batches).toEqual([]);

    await vi.advanceTimersByTimeAsync(1);

    expect(batches).toEqual([new Map([['a', 'b'], ['c', 'd']])]);

    fireRename('e', 'f');
    await vi.advanceTimersByTimeAsync(RENAME_BATCH_DELAY_IN_MILLISECONDS);

    expect(batches).toEqual([new Map([['a', 'b'], ['c', 'd']]), new Map([['e', 'f']])]);
  });

  it('should fold a path renamed twice into one entry from its first path to its last', async () => {
    const handler = vi.fn(async (): Promise<readonly TFile[]> => {
      await noopAsync();
      return [];
    });
    createComponent([handler]);

    fireRename('a', 'b');
    fireRename('b', 'c');
    await vi.advanceTimersByTimeAsync(RENAME_BATCH_DELAY_IN_MILLISECONDS);

    expect(handler).toHaveBeenCalledWith(new Map([['a', 'c']]));
  });

  it('should run every handler in order, past one that fails', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const calls: string[] = [];
    createComponent([
      async (): Promise<readonly TFile[]> => {
        calls.push('first');
        await noopAsync();
        throw new Error('boom');
      },
      async (): Promise<readonly TFile[]> => {
        calls.push('second');
        await noopAsync();
        return [];
      }
    ]);

    fireRename('a', 'b');
    await vi.advanceTimersByTimeAsync(RENAME_BATCH_DELAY_IN_MILLISECONDS);

    expect(calls).toEqual(['first', 'second']);
    expect(consoleError).toHaveBeenCalledWith('A rename follow-up failed', expect.any(Error));
    consoleError.mockRestore();
  });

  it('should drop a pending batch on unload', async () => {
    const handler = vi.fn(async (): Promise<readonly TFile[]> => {
      await noopAsync();
      return [];
    });
    const component = createComponent([handler]);

    fireRename('a', 'b');
    component.unload();
    await vi.advanceTimersByTimeAsync(RENAME_BATCH_DELAY_IN_MILLISECONDS);

    expect(handler).not.toHaveBeenCalled();
  });

  describe('when the vault was too busy for some files', () => {
    let note: TFile;
    let warn: MockInstance<typeof console.warn>;

    beforeEach(() => {
      note = castTo<TFile>({ path: 'note.md' });
      files = [note];
      warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    });

    afterEach(() => {
      warn.mockRestore();
    });

    it('should run again over those files, following the renames made since', async () => {
      const handler = vi.fn<RenameBatchHandler>().mockResolvedValueOnce([note]).mockResolvedValue([]);
      createComponent([handler]);

      fireRename('a', 'b');
      fireRename('c', 'd');
      await vi.advanceTimersByTimeAsync(RENAME_BATCH_DELAY_IN_MILLISECONDS);
      fireRename('b', 'e');
      await vi.advanceTimersByTimeAsync(TIMED_OUT_FILES_DELAY_IN_MILLISECONDS);

      expect(warn).toHaveBeenCalledWith(expect.any(String), ['note.md']);
      expect(handler).toHaveBeenLastCalledWith(new Map([['a', 'e'], ['c', 'd']]), [note]);
      const callCount = handler.mock.calls.length;
      await vi.advanceTimersByTimeAsync(TIMED_OUT_FILES_DELAY_IN_MILLISECONDS);
      expect(handler).toHaveBeenCalledTimes(callCount);
    });

    it('should leave out a file deleted meanwhile', async () => {
      const handler = vi.fn<RenameBatchHandler>().mockResolvedValueOnce([note]).mockResolvedValue([]);
      createComponent([handler]);

      fireRename('a', 'b');
      await vi.advanceTimersByTimeAsync(RENAME_BATCH_DELAY_IN_MILLISECONDS);
      files = [];
      await vi.advanceTimersByTimeAsync(TIMED_OUT_FILES_DELAY_IN_MILLISECONDS);

      expect(handler).toHaveBeenLastCalledWith(new Map([['a', 'b']]), []);
    });

    it('should not run again after the unload', async () => {
      const handler = vi.fn<RenameBatchHandler>().mockResolvedValue([note]);
      const component = createComponent([handler]);

      fireRename('a', 'b');
      await vi.advanceTimersByTimeAsync(RENAME_BATCH_DELAY_IN_MILLISECONDS);
      component.unload();
      await vi.advanceTimersByTimeAsync(TIMED_OUT_FILES_DELAY_IN_MILLISECONDS);

      expect(handler).toHaveBeenCalledOnce();
    });

    it('should not keep files a run hands back after the unload', async () => {
      const result = createDeferred<readonly TFile[]>();
      const handler = vi.fn<RenameBatchHandler>(() => result.promise);
      const component = createComponent([handler]);

      fireRename('a', 'b');
      await vi.advanceTimersByTimeAsync(RENAME_BATCH_DELAY_IN_MILLISECONDS);
      component.unload();
      result.resolve([note]);
      await vi.advanceTimersByTimeAsync(TIMED_OUT_FILES_DELAY_IN_MILLISECONDS);

      expect(handler).toHaveBeenCalledOnce();
      expect(warn).not.toHaveBeenCalled();
    });
  });

  describe('when a batch is cut short', () => {
    async function cutShort(...renames: readonly FileRename[]): Promise<void> {
      const component = createComponent([createHandler()]);
      for (const { newPath, oldPath } of renames) {
        fireRename(oldPath, newPath);
      }
      component.unload();
      listeners = [];
      await settle();
    }

    it('should hand it on when the plugin loads again, once', async () => {
      await cutShort({ newPath: 'new', oldPath: 'old' }, { newPath: 'new/a.md', oldPath: 'old/a.md' });
      setFiles('new', 'new/a.md');
      const handler = createHandler();
      createComponent([handler]);
      await settle();

      expect(handler.mock.calls).toEqual([[new Map([['old', 'new'], ['old/a.md', 'new/a.md']])]]);
      expect(records.size).toBe(0);
    });

    it.each(['shouldUpdateBasesReferences', 'shouldUpdateFrontmatterPaths', 'shouldUpdateHtmlLinks', 'shouldWarnAboutPathsInSettings'] as const)('should write it down with only %s on', async (key) => {
      settings = new PluginSettings();
      settings[key] = true;
      await cutShort({ newPath: 'b', oldPath: 'a' });

      expect(records.size).toBe(1);
    });

    it('should write nothing down with every follow-up off', async () => {
      settings = new PluginSettings();
      await cutShort({ newPath: 'b', oldPath: 'a' });

      expect(records.size).toBe(0);
    });

    it('should name every path a file had, because any of them may have been written', async () => {
      await cutShort({ newPath: 'b', oldPath: 'a' }, { newPath: 'c', oldPath: 'b' });
      setFiles('c');
      const handler = createHandler();
      createComponent([handler]);
      await settle();

      expect(handler).toHaveBeenCalledWith(new Map([['a', 'c'], ['b', 'c']]));
    });

    it('should leave out a path that is taken again, and a file that is gone', async () => {
      await cutShort({ newPath: 'c', oldPath: 'b' }, { newPath: 'b', oldPath: 'a' }, { newPath: 'e', oldPath: 'd' });
      setFiles('b', 'c');
      const handler = createHandler();
      createComponent([handler]);
      await settle();

      expect(handler).toHaveBeenCalledExactlyOnceWith(new Map([['a', 'b']]));
    });

    it('should lead a path that two files left to itself, because nothing says which one a text means', async () => {
      await cutShort({ newPath: 'c', oldPath: 'b' }, { newPath: 'b', oldPath: 'a' }, { newPath: 'd', oldPath: 'b' });
      setFiles('c', 'd');
      const handler = createHandler();
      createComponent([handler]);
      await settle();

      expect(handler).toHaveBeenCalledExactlyOnceWith(new Map([['a', 'd'], ['b', 'b']]));
    });

    it('should keep it for the next load when the settings cannot be read', async () => {
      await cutShort({ newPath: 'b', oldPath: 'a' });
      setFiles('b');
      const handler = createHandler();
      whenLoadedFromFile.mockRejectedValueOnce(new Error('The settings cannot be read.'));
      const component = createComponent([handler]);
      await settle();

      expect(handler).not.toHaveBeenCalled();
      expect(records.size).toBe(1);

      component.unload();
      createComponent([handler]);
      await settle();

      expect(handler).toHaveBeenCalledExactlyOnceWith(new Map([['a', 'b']]));
      expect(records.size).toBe(0);
    });

    it('should leave the handlers that have not run to the next load when the plugin unloads', async () => {
      const result = createDeferred<readonly TFile[]>();
      const handler = createHandler();
      const component = createComponent([vi.fn<RenameBatchHandler>(() => result.promise), handler]);
      await settle();
      fireRename('a', 'b');
      await vi.advanceTimersByTimeAsync(RENAME_BATCH_DELAY_IN_MILLISECONDS);
      component.unload();
      result.resolve([]);
      await settle();

      expect(handler).not.toHaveBeenCalled();
      expect(records.size).toBe(1);
    });

    it('should run no handler when nothing of it is left to do', async () => {
      await cutShort({ newPath: 'b', oldPath: 'a' });
      const handler = createHandler();
      createComponent([handler]);
      await settle();

      expect(handler).not.toHaveBeenCalled();
      expect(records.size).toBe(0);
    });

    it('should wait for the layout, and follow the files renamed meanwhile', async () => {
      await cutShort({ newPath: 'b', oldPath: 'a' });
      const callbacks: (() => void)[] = [];
      layoutReadyCallbacks = callbacks;
      const handler = createHandler();
      createComponent([handler]);
      await settle();
      fireRename('x', 'y');
      fireRename('b', 'c');
      await vi.advanceTimersByTimeAsync(RENAME_BATCH_DELAY_IN_MILLISECONDS);
      expect(handler.mock.calls).toEqual([[new Map([['b', 'c'], ['x', 'y']])]]);

      setFiles('c', 'y');
      for (const callback of callbacks) {
        callback();
      }
      await settle();

      expect(handler).toHaveBeenCalledTimes(2);
      expect(handler).toHaveBeenLastCalledWith(new Map([['a', 'c']]));
      expect(records.size).toBe(0);
    });

    it('should keep it when the plugin unloads again before the layout is ready', async () => {
      await cutShort({ newPath: 'b', oldPath: 'a' });
      setFiles('b');
      const callbacks: (() => void)[] = [];
      layoutReadyCallbacks = callbacks;
      const handler = createHandler();
      const component = createComponent([handler]);
      await settle();
      component.unload();
      for (const callback of callbacks) {
        callback();
      }
      await settle();

      expect(handler).not.toHaveBeenCalled();
      expect(records.size).toBe(1);
    });

    it('should keep the record while a handler works, and while files wait for another run', async () => {
      const note = castTo<TFile>({ path: 'note.md' });
      files = [note];
      const warn = vi.spyOn(console, 'warn').mockImplementation(noop);
      const result = createDeferred<readonly TFile[]>();
      createComponent([vi.fn<RenameBatchHandler>().mockReturnValueOnce(result.promise).mockResolvedValue([])]);
      await settle();
      fireRename('a', 'b');
      await vi.advanceTimersByTimeAsync(RENAME_BATCH_DELAY_IN_MILLISECONDS);
      expect(records.size).toBe(1);

      result.resolve([note]);
      await settle();
      expect(records.size).toBe(1);

      await vi.advanceTimersByTimeAsync(TIMED_OUT_FILES_DELAY_IN_MILLISECONDS);
      expect(records.size).toBe(0);
      warn.mockRestore();
    });
  });

  it('should unload cleanly with nothing pending', () => {
    const component = createComponent([]);

    expect(() => {
      component.unload();
    }).not.toThrow();
  });
});
