import type { Mock } from 'vitest';

import {
  noop,
  noopAsync
} from '@mnaoumov/typescript-lib/function';
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi
} from 'vitest';

import type { FileRename } from './rename-history.ts';
import type { UnfinishedRenamesStore } from './unfinished-renames-component.ts';

import { UnfinishedRenamesComponent } from './unfinished-renames-component.ts';

/**
 * Stands in for the device-local store, which outlives the component like the real one outlives the plugin.
 */
class StoreStub implements UnfinishedRenamesStore {
  public clearCount = 0;
  public closeCount = 0;
  public readonly records = new Map<string>();

  public async clear(): Promise<void> {
    await noopAsync();
    this.clearCount++;
    this.records.clear();
  }

  public close(): void {
    this.closeCount++;
  }

  public async entries(): Promise<[string, unknown][]> {
    await noopAsync();
    return [...this.records].sort(([key1], [key2]) => key1.localeCompare(key2));
  }

  public async set(key: string, value: unknown): Promise<void> {
    await noopAsync();
    this.records.set(key, value);
  }
}

const RENAME_1: FileRename = { newPath: 'new/1.md', oldPath: 'old/1.md' };
const RENAME_2: FileRename = { newPath: 'new/2.md', oldPath: 'old/2.md' };
const RENAME_3: FileRename = { newPath: 'new/3.md', oldPath: 'old/3.md' };

let finishRenames: Mock<(renames: readonly FileRename[]) => Promise<void>>;
let store: StoreStub;

/**
 * Loads a component on the shared store, as the plugin does when Obsidian starts.
 *
 * @returns The component, once it has read what was left.
 */
async function loadComponent(): Promise<UnfinishedRenamesComponent> {
  const component = new UnfinishedRenamesComponent({
    finishRenames,
    openStore: async (): Promise<UnfinishedRenamesStore> => {
      await noopAsync();
      return store;
    }
  });
  component.load();
  await settle();
  return component;
}

async function settle(): Promise<void> {
  await vi.advanceTimersByTimeAsync(0);
}

beforeEach(() => {
  vi.useFakeTimers();
  store = new StoreStub();
  finishRenames = vi.fn<(renames: readonly FileRename[]) => Promise<void>>().mockResolvedValue(undefined);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('UnfinishedRenamesComponent', () => {
  it('should finish on the next load the renames that an unload cut short, in order', async () => {
    const component = await loadComponent();
    component.hold();
    component.record(RENAME_1);
    component.record(RENAME_2);
    await settle();
    component.record(RENAME_3);
    component.unload();
    await settle();
    expect(store.closeCount).toBe(1);

    await loadComponent();

    expect(finishRenames).toHaveBeenLastCalledWith([RENAME_1, RENAME_2, RENAME_3]);
    expect(store.records.size).toBe(0);
  });

  it('should forget the renames once all the work on them is done', async () => {
    const component = await loadComponent();
    const hold1 = component.hold();
    const hold2 = component.hold();
    component.record(RENAME_1);
    await settle();

    hold1.release();
    hold1.release();
    await settle();
    expect(store.records.size).toBe(1);

    hold2.release();
    await settle();
    expect(store.records.size).toBe(0);
  });

  it('should keep the renames when work ends because of the unload', async () => {
    const component = await loadComponent();
    const hold = component.hold();
    component.record(RENAME_1);
    await settle();

    component.unload();
    hold.release();
    await settle();

    expect(store.records.size).toBe(1);
  });

  it('should write nothing down for a rename no work holds the record for', async () => {
    const component = await loadComponent();

    component.record(RENAME_1);
    await settle();

    expect(store.records.size).toBe(0);
  });

  it('should leave the store alone when the work is done before the write, and for work that renamed nothing', async () => {
    const component = await loadComponent();
    const set = vi.spyOn(store, 'set');
    const hold = component.hold();
    component.record(RENAME_1);
    hold.release();
    component.hold().release();
    await settle();

    expect(set).not.toHaveBeenCalled();
    expect(store.clearCount).toBe(0);
  });

  it('should not lose a rename recorded right after the last work before it was done', async () => {
    const component = await loadComponent();
    const hold = component.hold();
    component.record(RENAME_1);
    await settle();
    hold.release();
    component.hold();
    component.record(RENAME_2);
    await settle();

    expect([...store.records.values()]).toEqual([[RENAME_2]]);
  });

  it('should keep what was left while it is being finished, next to the renames made meanwhile', async () => {
    store.records.set('0000000000000007', [RENAME_1]);
    let finish: () => void = noop;
    finishRenames.mockReturnValue(
      new Promise((resolve) => {
        finish = resolve;
      })
    );
    const component = await loadComponent();
    const hold = component.hold();
    component.record(RENAME_2);
    hold.release();
    await settle();
    expect([...store.records.values()]).toEqual([[RENAME_1], [RENAME_2]]);

    finish();
    await settle();
    expect(store.records.size).toBe(0);
  });

  it('should not start to finish what was left after an unload', async () => {
    store.records.set('0000000000000001', [RENAME_1]);
    const component = new UnfinishedRenamesComponent({ finishRenames, openStore: (): Promise<UnfinishedRenamesStore> => Promise.resolve(store) });
    component.load();
    component.unload();
    await settle();

    expect(finishRenames).not.toHaveBeenCalled();
    expect(store.records.size).toBe(1);
  });

  it('should go on without a record when the store cannot be opened', async () => {
    const consoleWarn = vi.spyOn(console, 'warn').mockImplementation(noop);
    const component = new UnfinishedRenamesComponent({ finishRenames, openStore: (): Promise<UnfinishedRenamesStore> => Promise.reject(new Error('no store')) });
    component.load();
    await settle();

    const hold = component.hold();
    component.record(RENAME_1);
    await settle();
    hold.release();
    component.unload();
    await settle();

    expect(consoleWarn).toHaveBeenCalledOnce();
    expect(finishRenames).toHaveBeenCalledWith([]);
  });
});
