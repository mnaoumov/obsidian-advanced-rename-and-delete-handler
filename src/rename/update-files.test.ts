import type { TFile } from 'obsidian';

import { FILE_SYSTEM_TIMEOUT_MESSAGE } from '@mnaoumov/obsidian-lib/file-system-timeout';
import { noopAsync } from '@mnaoumov/typescript-lib/function';
import { castTo } from '@mnaoumov/typescript-lib/object-utils';
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi
} from 'vitest';

import { updateFiles } from './update-files.ts';

const alpha = castTo<TFile>({ path: 'alpha.md' });
const bravo = castTo<TFile>({ path: 'bravo.md' });
const charlie = castTo<TFile>({ path: 'charlie.md' });

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('updateFiles', () => {
  it('should wait out a vault that answers again', async () => {
    const updateFile = vi.fn<(file: TFile) => Promise<void>>().mockRejectedValueOnce(new Error(FILE_SYSTEM_TIMEOUT_MESSAGE)).mockResolvedValue(undefined);

    const promise = updateFiles([alpha], updateFile);
    await vi.runAllTimersAsync();

    expect(await promise).toEqual([]);
    expect(updateFile).toHaveBeenCalledTimes(2);
  });

  it('should hand back the files that keep timing out, trying each one after the first once', async () => {
    const calls: string[] = [];
    const promise = updateFiles([alpha, bravo, charlie], async (file) => {
      calls.push(file.path);
      await noopAsync();
      if (file !== bravo) {
        throw new Error(FILE_SYSTEM_TIMEOUT_MESSAGE);
      }
    });
    await vi.runAllTimersAsync();

    expect(await promise).toEqual([alpha, charlie]);
    expect(calls.filter((path) => path === 'alpha.md').length).toBeGreaterThan(1);
    expect(calls.slice(-2)).toEqual(['bravo.md', 'charlie.md']);
  });

  it('should pass on any other failure', async () => {
    await expect(updateFiles([alpha], () => Promise.reject(new Error('boom')))).rejects.toThrow('boom');
  });
});
