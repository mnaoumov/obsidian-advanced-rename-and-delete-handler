import dedent from 'dedent';
import {
  describe,
  expect,
  it
} from 'vitest';

import type { BaseRenameContext } from './base-expression-rewriter.ts';

import {
  findBaseFences,
  hasBaseFenceOpener,
  rewriteBaseDocument,
  rewriteMarkdownBases
} from './base-document-rewriter.ts';

const context: BaseRenameContext = {
  fileRenames: new Map([['Old/Plan.md', 'New/Plan.md']]),
  isFileNameInUse: () => false,
  renames: new Map([['Old', 'New'], ['Old/Plan.md', 'New/Plan.md']])
};

describe('rewriteBaseDocument', () => {
  it('should rewrite global filters, formulas and view filters, keeping the YAML around them', () => {
    const source = `${dedent`
      # A comment
      filters:
        and:
          - file.inFolder("Old")
          - not:
              - 'file.path == "Old/Plan.md"'
      formulas:
        inOld: "file.path.startsWith(\"Old/\")"
        count: 1
      properties:
        note.folder:
          displayName: file.inFolder("Old")
      views:
        - type: table
          filters:
            or:
              - file.inFolder("Old") # trailing
        - plain
    `}\r\n`;

    expect(rewriteBaseDocument(source, context)).toEqual({
      rewrittenCount: 4,
      skippedCount: 0,
      text: `${dedent`
        # A comment
        filters:
          and:
            - file.inFolder("New")
            - not:
                - 'file.path == "New/Plan.md"'
        formulas:
          inOld: "file.path.startsWith(\"New/\")"
          count: 1
        properties:
          note.folder:
            displayName: file.inFolder("Old")
        views:
          - type: table
            filters:
              or:
                - file.inFolder("New") # trailing
          - plain
      `}\r\n`
    });
  });

  it('should rewrite a block scalar in place', () => {
    const source = 'filters: |\n  file.inFolder("Old")\n  && x\n';

    expect(rewriteBaseDocument(source, context).text).toBe('filters: |\n  file.inFolder("New")\n  && x\n');
  });

  it('should write a scalar double-quoted when the splice would not read back', () => {
    const quoting: BaseRenameContext = { ...context, renames: new Map([['Old', 'It\'s']]) };

    expect(rewriteBaseDocument('filters: \'file.inFolder("Old")\'\n', quoting).text).toBe('filters: "file.inFolder(\\"It\'s\\")"\n');
  });

  it('should fall back when the changed text appears twice in the scalar', () => {
    const source = 'filters: \'"Old" == "Old" || file.inFolder("Old")\'\n';

    expect(rewriteBaseDocument(source, context).text).toBe('filters: "\\"Old\\" == \\"Old\\" || file.inFolder(\\"New\\")"\n');
  });

  it('should skip anchored scalars and aliases', () => {
    const source = 'filters: &a file.inFolder("Old")\nformulas:\n  x: file.inFolder("Old")\n';
    const aliased = 'filters: *a\n';

    expect(rewriteBaseDocument(aliased, context).text).toBe(aliased);
    expect(rewriteBaseDocument(source, context).text).toBe('filters: &a file.inFolder("Old")\nformulas:\n  x: file.inFolder("New")\n');
  });

  it('should leave invalid YAML, tagged scalars, a non-map root and a document with nothing to change alone', () => {
    for (const source of ['filters: [', 'filters: !x file.inFolder("Old")', '- file.inFolder("Old")', 'filters: file.inFolder("Other")', 'filters: 1']) {
      expect(rewriteBaseDocument(source, context)).toEqual({ rewrittenCount: 0, skippedCount: 0, text: source });
    }
  });

  it('should report skipped names', () => {
    const ambiguous: BaseRenameContext = { ...context, fileRenames: new Map([['a/Plan.md', 'a/Roadmap.md']]), isFileNameInUse: () => true };

    expect(rewriteBaseDocument('filters: link("Plan")', ambiguous)).toEqual({ rewrittenCount: 0, skippedCount: 1, text: 'filters: link("Plan")' });
  });

  it('should quote a plain scalar whose splice would add a key', () => {
    const source = 'filters: file.inFolder("Old")\n';
    const breaking: BaseRenameContext = { ...context, renames: new Map([['Old', 'New\nfilters: x']]) };

    expect(rewriteBaseDocument(source, breaking).text).toBe('filters: "file.inFolder(\\"New\\\\nfilters: x\\")"\n');
  });
});

describe('findBaseFences', () => {
  it('should find base blocks and skip examples', () => {
    const source = dedent`
      text\r
      \`\`\`base\r
      a\r
      \`\`\`\r
      \`\`\`\`md\r
      \`\`\`base\r
      example\r
      \`\`\`\r
      \`\`\`\`\r
      <!--\r
      \`\`\`base\r
      commented\r
      \`\`\`\r
      -->\r
      <pre>\r
      \`\`\`base\r
      raw\r
      \`\`\`\r
      </pre>\r
      <pre>one line</pre>\r
      <!-- one line -->\r
      \`\`\` js \`x\`\r
      ~~~ Base extra\r
      b\r
      \`\`\`\r
      ~~~~\r
      \`\`\`base\r
      unclosed
    `;

    expect(findBaseFences(source).map((fence) => source.slice(fence.bodyStart, fence.bodyEnd))).toEqual(['a\r\n', 'b\r\n```\r\n', 'unclosed']);
  });

  it('should skip a block of another language', () => {
    expect(findBaseFences('```js\nx\n```\n')).toEqual([]);
  });
});

describe('hasBaseFenceOpener', () => {
  it('should spot a base fence opener', () => {
    expect(hasBaseFenceOpener('x\n```base\n')).toBe(true);
    expect(hasBaseFenceOpener('~~~ BASE')).toBe(true);
    expect(hasBaseFenceOpener('```baseline')).toBe(false);
  });
});

describe('rewriteMarkdownBases', () => {
  it('should rewrite inside base blocks only', () => {
    const source = 'file.inFolder("Old")\n```base\nfilters: file.inFolder("Old")\n```\n```base\nfilters: x\n```\n';

    expect(rewriteMarkdownBases(source, context)).toEqual({
      rewrittenCount: 1,
      skippedCount: 0,
      text: 'file.inFolder("Old")\n```base\nfilters: file.inFolder("New")\n```\n```base\nfilters: x\n```\n'
    });
  });

  it('should not parse a note without a base block', () => {
    expect(rewriteMarkdownBases('file.inFolder("Old")', context).text).toBe('file.inFolder("Old")');
  });
});
