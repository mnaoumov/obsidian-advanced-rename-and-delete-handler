import {
  describe,
  expect,
  it
} from 'vitest';

import type { BaseRenameContext } from './base-expression-rewriter.ts';

import {
  movePathThroughRenames,
  rewriteBaseExpression,
  rewriteWikilinks
} from './base-expression-rewriter.ts';

function createContext(renames: Record<string, string>, fileNamesInUse: readonly string[] = [], folderPaths: readonly string[] = []): BaseRenameContext {
  const renameMap = new Map(Object.entries(renames));
  return {
    fileRenames: new Map([...renameMap].filter(([oldPath]) => !folderPaths.includes(oldPath))),
    isFileNameInUse: (fileName) => fileNamesInUse.includes(fileName),
    renames: renameMap
  };
}

function rewrite(expression: string, context: BaseRenameContext): string {
  return rewriteBaseExpression(expression, context).text;
}

describe('movePathThroughRenames', () => {
  const renames = new Map([['a', 'b'], ['a/c', 'x/c'], ['same', 'same']]);

  it('should follow the path itself, then the deepest folder above it', () => {
    expect(movePathThroughRenames('a', renames)).toBe('b');
    expect(movePathThroughRenames('a/c/d.md', renames)).toBe('x/c/d.md');
    expect(movePathThroughRenames('a/e.md', renames)).toBe('b/e.md');
    expect(movePathThroughRenames('a/', renames)).toBe('b/');
  });

  it('should answer null for a path the batch did not move', () => {
    expect(movePathThroughRenames('ab/c', renames)).toBeNull();
    expect(movePathThroughRenames('same', renames)).toBeNull();
    expect(movePathThroughRenames('same/x', renames)).toBeNull();
    expect(movePathThroughRenames('x', new Map([['', 'y']]))).toBeNull();
  });
});

describe('rewriteBaseExpression', () => {
  const folderMove = createContext({ 'Old': 'New', 'Old/Plan.md': 'New/Plan.md' }, [], ['Old']);

  it('should move folder paths in inFolder, startsWith and path comparisons', () => {
    expect(rewrite('file.inFolder("Old")', folderMove)).toBe('file.inFolder("New")');
    expect(rewrite('file.inFolder(\'Old/sub\')', folderMove)).toBe('file.inFolder(\'New/sub\')');
    expect(rewrite('file.path.startsWith("Old/")', folderMove)).toBe('file.path.startsWith("New/")');
    expect(rewrite('file.path == "Old/Plan.md" && x', folderMove)).toBe('file.path == "New/Plan.md" && x');
    expect(rewrite('!("Old/Plan.md" != file.path)', folderMove)).toBe('!("New/Plan.md" != file.path)');
  });

  it('should count what it rewrote', () => {
    expect(rewriteBaseExpression('file.inFolder("Old") || file.inFolder("Old/a")', folderMove)).toEqual({
      rewrittenCount: 2,
      skippedCount: 0,
      text: 'file.inFolder("New") || file.inFolder("New/a")'
    });
  });

  it('should leave strings in other shapes alone', () => {
    for (
      const expression of [
        'note.folder == "Old"',
        'this.file.inFolder("Old")',
        'file.path == "Old" + x',
        'x + "Old" == file.path',
        'file.inFolder("Old", 1)',
        'file.path.startsWith("Old", 1)',
        'file.path.endsWith("Old")',
        'file.inFolder(x)',
        'file.path',
        'file.size == "Old"',
        'other == "Old"'
      ]
    ) {
      expect(rewrite(expression, folderMove)).toBe(expression);
    }
  });

  it('should refuse expressions only a full grammar could read', () => {
    for (const expression of ['file.inFolder("Old") / 2', 'file.inFolder("Old', 'file.inFolder("\\q")']) {
      expect(rewrite(expression, folderMove)).toBe(expression);
    }
  });

  it('should keep escapes and quotes valid', () => {
    const context = createContext({ 'It\'s': 'Say "hi"' }, [], ['It\'s']);

    expect(rewrite('file.inFolder(\'It\\\'s\')', context)).toBe('file.inFolder(\'Say "hi"\')');
    expect(rewrite('file.inFolder("It\'s")', context)).toBe('file.inFolder("Say \\"hi\\"")');
    expect(rewrite('file.inFolder("\\u0049t\\x27s") && "\\n\\t\\r\\b\\f\\v\\/\\\\"', context)).toBe('file.inFolder("Say \\"hi\\"") && "\\n\\t\\r\\b\\f\\v\\/\\\\"');
  });

  it('should rename name and basename comparisons', () => {
    const context = createContext({ 'a/Plan.md': 'a/Roadmap.md' });

    expect(rewrite('file.basename == "Plan"', context)).toBe('file.basename == "Roadmap"');
    expect(rewrite('"Plan.md" != file.name', context)).toBe('"Roadmap.md" != file.name');
    expect(rewrite('file.name == "Plan"', context)).toBe('file.name == "Plan"');
  });

  it('should leave a name comparison alone when only the folder changed', () => {
    const context = createContext({ 'a/Plan.md': 'b/Plan.md' });

    expect(rewrite('file.basename == "Plan"', context)).toBe('file.basename == "Plan"');
  });

  it('should skip a bare name another file still has, or that two renamed files had', () => {
    const inUse = createContext({ 'a/Plan.md': 'a/Roadmap.md' }, ['Plan.md']);
    const twice = createContext({ 'a/Plan.md': 'a/One.md', 'b/Plan.md': 'b/Two.md' });

    expect(rewriteBaseExpression('file.basename == "Plan"', inUse)).toEqual({ rewrittenCount: 0, skippedCount: 1, text: 'file.basename == "Plan"' });
    expect(rewriteBaseExpression('link("Plan")', twice)).toEqual({ rewrittenCount: 0, skippedCount: 1, text: 'link("Plan")' });
  });

  it('should rewrite link() targets in every form, keeping the tail', () => {
    const context = createContext({ 'a/Plan.md': 'b/Roadmap.md', 'pic.png': 'img.png' });

    expect(rewrite('file.hasLink(link("Plan"))', context)).toBe('file.hasLink(link("Roadmap"))');
    expect(rewrite('link("Plan.md#Goals", "x")', context)).toBe('link("Roadmap.md#Goals", "x")');
    expect(rewrite('link(\'a/Plan|alias\')', context)).toBe('link(\'b/Roadmap|alias\')');
    expect(rewrite('link("a/Plan.md")', context)).toBe('link("b/Roadmap.md")');
    expect(rewrite('link("pic.png")', context)).toBe('link("img.png")');
    expect(rewrite('link("Other")', context)).toBe('link("Other")');
    expect(rewrite('link("a/Other")', context)).toBe('link("a/Other")');
    expect(rewrite('link("a/Other.md")', context)).toBe('link("a/Other.md")');
    expect(rewrite('x.link("Plan")', context)).toBe('x.link("Plan")');
  });

  it('should prefer a note\'s own rename over the move of its folder', () => {
    const context = createContext({ 'a': 'b', 'a/pic.png': 'b/pic.png', 'a/Plan.md': 'b/Roadmap.md', 'a/x.md': 'a/x.txt', 'c/old.png': 'c/new.png' }, [], ['a']);

    expect(rewrite('link("c/old.png")', context)).toBe('link("c/new.png")');

    expect(rewrite('link("a/Plan")', context)).toBe('link("b/Roadmap")');
    expect(rewrite('link("a/pic.png")', context)).toBe('link("b/pic.png")');
    expect(rewrite('link("a/x")', context)).toBe('link("a/x.txt")');
    expect(rewrite('link("a/sub/y")', context)).toBe('link("b/sub/y")');
  });

  it('should rewrite wikilinks written inside strings', () => {
    const context = createContext({ 'a/Plan.md': 'a/Roadmap.md' });

    expect(rewriteBaseExpression('note.related.contains("[[Plan]] and [[Plan#Goals|g]] and [[Other]]")', context)).toEqual({
      rewrittenCount: 2,
      skippedCount: 0,
      text: 'note.related.contains("[[Roadmap]] and [[Roadmap#Goals|g]] and [[Other]]")'
    });
  });

  it('should count a skipped link()', () => {
    const context = createContext({ 'a/Plan.md': 'a/Roadmap.md' }, ['Plan.md']);

    expect(rewriteBaseExpression('link("Plan")', context).skippedCount).toBe(1);
  });
});

describe('rewriteWikilinks', () => {
  it('should count a skipped bare name and keep a path that did not move', () => {
    const context = createContext({ 'a/Plan.md': 'a/Roadmap.md' }, ['Plan.md']);

    expect(rewriteWikilinks('[[Plan]] [[c/d]]', context)).toEqual({ rewrittenCount: 0, skippedCount: 1, text: '[[Plan]] [[c/d]]' });
  });
});
