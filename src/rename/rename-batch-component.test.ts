import type {
  App,
  EventRef,
  TAbstractFile,
  TFile
} from 'obsidian';
import type { MockInstance } from 'vitest';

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

import type { RenameBatchHandler } from './rename-batch-component.ts';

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

let files: TAbstractFile[];
let listeners: RenameListener[];

function createComponent(handlers: readonly RenameBatchHandler[]): RenameBatchComponent {
  const app = castTo<App>({
    vault: {
      getAbstractFileByPath: (path: string): null | TAbstractFile => files.find((file) => file.path === path) ?? null,
      offref: vi.fn(),
      on: (_name: string, listener: RenameListener): EventRef => {
        listeners.push(listener);
        return castTo<EventRef>({});
      }
    }
  });
  const component = new RenameBatchComponent({ app, handlers });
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

function fireRename(oldPath: string, newPath: string): void {
  for (const listener of listeners) {
    listener(castTo<TAbstractFile>({ path: newPath }), oldPath);
  }
}

beforeEach(() => {
  files = [];
  listeners = [];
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

  it('should unload cleanly with nothing pending', () => {
    const component = createComponent([]);

    expect(() => {
      component.unload();
    }).not.toThrow();
  });
});
