import {
  describe,
  expect,
  it
} from 'vitest';

import {
  findFrontmatter,
  listFrontmatterStrings,
  rewriteFrontmatterPaths
} from './frontmatter-path-rewriter.ts';

const RENAMES = new Map([
  ['pics/a.png', 'pics/b.png'],
  ['sources/2026/meeting.md', 'archive/meeting.md']
]);

function rewrite(source: string, renames: ReadonlyMap<string, string> = RENAMES): string {
  return rewriteFrontmatterPaths(source, renames).text;
}

describe('findFrontmatter', () => {
  it('should find the YAML between the fences', () => {
    const source = '---\na: 1\n---\nbody';
    const range = findFrontmatter(source);

    expect(range).not.toBeNull();
    expect(source.slice(range?.start, range?.end)).toBe('a: 1\n');
  });

  it('should handle CRLF, an empty block and a block that runs to the end', () => {
    const crlf = '---\r\na: 1\r\n---\r\n';
    const crlfRange = findFrontmatter(crlf);

    expect(crlf.slice(crlfRange?.start, crlfRange?.end)).toBe('a: 1\r\n');
    expect(findFrontmatter('---\n---\nbody')).toEqual({ end: 4, start: 4 });
    expect(findFrontmatter('---\na: 1\n---')).toEqual({ end: 9, start: 4 });
  });

  it('should find none without an opening or a closing fence', () => {
    expect(findFrontmatter('a: 1\n---\n')).toBeNull();
    expect(findFrontmatter('---\na: 1\n')).toBeNull();
    expect(findFrontmatter(' ---\na: 1\n---\n')).toBeNull();
  });
});

describe('listFrontmatterStrings', () => {
  it('should list nested string values but no keys', () => {
    expect(listFrontmatterStrings('---\nsource: a.md\nlist:\n  - b.md\n  - 3\nnested:\n  key: c.md\n---\n')).toEqual(['a.md', 'b.md', 'c.md']);
  });

  it('should list nothing without valid frontmatter', () => {
    expect(listFrontmatterStrings('no frontmatter')).toEqual([]);
    expect(listFrontmatterStrings('---\na: [\n---\n')).toEqual([]);
  });
});

describe('rewriteFrontmatterPaths', () => {
  it('should rewrite a plain, a quoted and a listed value equal to an old path', () => {
    const result = rewriteFrontmatterPaths(
      '---\nsource: sources/2026/meeting.md # where it came from\nquoted: \'pics/a.png\'\nlist:\n  - "pics/a.png"\n---\nsources/2026/meeting.md\n',
      RENAMES
    );

    expect(result.text).toBe(
      '---\nsource: archive/meeting.md # where it came from\nquoted: \'pics/b.png\'\nlist:\n  - "pics/b.png"\n---\nsources/2026/meeting.md\n'
    );
    expect(result.rewrittenCount).toBe(3);
  });

  it('should leave values that only resemble an old path', () => {
    const source = '---\na: sources/2026/meeting\nb: /sources/2026/meeting.md\nc: see sources/2026/meeting.md\nd: Sources/2026/meeting.md\ne: "[[sources/2026/meeting.md]]"\n---\n';

    expect(rewriteFrontmatterPaths(source, RENAMES)).toEqual({ rewrittenCount: 0, text: source });
  });

  it('should leave keys, anchors, tags and aliases alone', () => {
    const source = '---\npics/a.png: x\na: &anchor pics/a.png\nb: *anchor\nc: !custom pics/a.png\n---\n';

    expect(rewrite(source)).toBe(source);
  });

  it('should leave a note without frontmatter or with invalid frontmatter alone', () => {
    expect(rewrite('pics/a.png')).toBe('pics/a.png');
    expect(rewrite('---\na: pics/a.png\nb: [\n---\n')).toBe('---\na: pics/a.png\nb: [\n---\n');
  });

  it('should quote a new path that a plain scalar cannot hold', () => {
    expect(rewrite('---\na: old.md\n---\n', new Map([['old.md', 'new: #1.md']]))).toBe('---\na: "new: #1.md"\n---\n');
  });

  it('should quote a value whose source does not hold its path verbatim', () => {
    expect(rewrite('---\na: "old\\x2Emd"\n---\n', new Map([['old.md', 'new.md']]))).toBe('---\na: "new.md"\n---\n');
  });

  it('should keep CRLF line endings', () => {
    expect(rewrite('---\r\na: pics/a.png\r\n---\r\nbody')).toBe('---\r\na: pics/b.png\r\n---\r\nbody');
  });

  it('should ignore a rename onto the same path', () => {
    const source = '---\na: same.md\n---\n';

    expect(rewriteFrontmatterPaths(source, new Map([['same.md', 'same.md']]))).toEqual({ rewrittenCount: 0, text: source });
  });
});
