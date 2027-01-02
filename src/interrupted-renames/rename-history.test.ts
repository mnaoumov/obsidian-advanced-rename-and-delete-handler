import {
  describe,
  expect,
  it
} from 'vitest';

import type { FileRename } from './rename-history.ts';

import { RenameHistory } from './rename-history.ts';

function createHistory(renames: readonly FileRename[], laterRenames: ReadonlyMap<string, string> = new Map()): RenameHistory {
  return new RenameHistory({ followLaterRenames: (path) => laterRenames.get(path) ?? path, renames });
}

describe('RenameHistory', () => {
  it('should call a path ambiguous only when files that are in different places now left it', () => {
    const history = createHistory([
      { newPath: 'c.md', oldPath: 'b.md' },
      { newPath: 'b.md', oldPath: 'a.md' },
      { newPath: 'a.md', oldPath: 'b.md' },
      { newPath: 'd.md', oldPath: 'a.md' }
    ]);

    expect(history.isAmbiguous('a.md')).toBe(false);
    expect(history.isAmbiguous('b.md')).toBe(true);
  });

  it('should know nothing of a file that was not renamed', () => {
    const history = createHistory([{ newPath: 'b.md', oldPath: 'a.md' }]);

    expect(history.getCurrentPath('other.md')).toBeNull();
    expect(history.getFormerPaths('other.md')).toEqual([]);
  });

  it('should follow a file renamed more than once from each path it left', () => {
    const history = createHistory([
      { newPath: 'b.md', oldPath: 'a.md' },
      { newPath: 'c.md', oldPath: 'b.md' }
    ]);

    expect(history.getOldPaths()).toHaveLength(2);
    expect(history.getCurrentPath('a.md')).toBe('c.md');
    expect(history.getCurrentPath('b.md')).toBe('c.md');
    expect(history.getFormerPaths('c.md')).toEqual(['b.md', 'a.md']);
  });

  it('should lead a path that two files left to the last of them, and keep their histories apart', () => {
    const history = createHistory([
      { newPath: 'first.md', oldPath: 'a.md' },
      { newPath: 'a.md', oldPath: 'other.md' },
      { newPath: 'second.md', oldPath: 'a.md' }
    ]);

    expect(history.getCurrentPath('a.md')).toBe('second.md');
    expect(history.getCurrentPath('other.md')).toBe('second.md');
    expect(history.getFormerPaths('first.md')).toEqual(['a.md']);
    expect(history.getFormerPaths('second.md')).toEqual(['a.md', 'other.md']);
  });

  it('should follow a rename that is not the plugin\'s to update, without listing the path it left', () => {
    const history = createHistory([
      { newPath: 'b.md', oldPath: 'a.md' },
      { isFollowedOnly: true, newPath: 'ignored/b.md', oldPath: 'b.md' }
    ]);

    expect(history.getCurrentPath('a.md')).toBe('ignored/b.md');
    expect(history.getFormerPaths('ignored/b.md')).toEqual(['b.md', 'a.md']);
    expect(history.getOldPaths()).toEqual(['a.md']);
  });

  it('should follow the renames made after the listed ones', () => {
    const history = createHistory(
      [{ newPath: 'b.md', oldPath: 'a.md' }],
      new Map([['b.md', 'later.md']])
    );

    expect(history.getCurrentPath('a.md')).toBe('later.md');
    expect(history.getFormerPaths('later.md')).toEqual(['a.md']);
  });
});
