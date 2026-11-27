/**
 * @file
 *
 * Rewrites the plain-text vault paths a note's frontmatter holds, such as `source: sources/2026/meeting.md`, when the
 * file each one names was renamed or moved.
 *
 * Obsidian's link update rewrites a property only when its value is a `[[link]]` or a `[markdown](link)`, so a bare
 * path keeps naming a file that is gone. A value is rewritten only when it equals a renamed file's old path exactly,
 * extension and case included: a path is not a link, so `meeting` or `/sources/2026/meeting.md` may mean something
 * else, and a value that merely contains the path is prose. Keys are never touched, nor an aliased, anchored or
 * tagged value. A changed scalar is spliced back into the source, so its quoting and the comments around it stay;
 * when the spliced YAML does not read back as the new paths, such as a new path that needs quoting in a plain
 * scalar, every changed scalar is written double-quoted instead. Frontmatter that is not valid YAML is left alone.
 *
 * Adapted from Plain Path Relink (the exact-path match, extension included), MIT. See `THIRD-PARTY-NOTICES.md`.
 */

import type { Scalar } from 'yaml';

import { ensureNonNullable } from '@mnaoumov/typescript-lib/type-guards';
import {
  isMap,
  isScalar,
  isSeq,
  parseDocument
} from 'yaml';

/**
 * Where a note's frontmatter YAML sits.
 */
export interface FrontmatterRange {
  /**
   * The end of the YAML, where the closing `---` line starts.
   */
  readonly end: number;

  /**
   * The start of the YAML, after the opening `---` line.
   */
  readonly start: number;
}

/**
 * The outcome of rewriting one note.
 */
export interface FrontmatterRewriteResult {
  /**
   * How many values were rewritten.
   */
  readonly rewrittenCount: number;

  /**
   * The note's text after the rewrite.
   */
  readonly text: string;
}

interface PathScalar {
  readonly range: readonly [number, number];
  readonly value: string;
}

interface ScalarEdit {
  readonly end: number;
  readonly fallbackValue: string;
  readonly start: number;
  readonly value: string;
}

/**
 * Finds a note's frontmatter: a first line `---`, up to the next line `---`.
 *
 * @param source - The note's text.
 * @returns Where its YAML sits, or `null` when it has none.
 */
export function findFrontmatter(source: string): FrontmatterRange | null {
  const opening = /^---[ \t]*(?:\r\n|\n|\r)/.exec(source);
  if (opening === null) {
    return null;
  }

  const start = opening[0].length;
  if (/^---[ \t]*(?:\r\n|\n|\r|$)/.test(source.slice(start))) {
    return { end: start, start };
  }

  const closing = /(?:\r\n|\n|\r)---[ \t]*(?:\r\n|\n|\r|$)/.exec(source.slice(start));
  if (closing === null) {
    return null;
  }

  const lineBreakLength = ensureNonNullable(/^(?:\r\n|\n|\r)/.exec(closing[0]))[0].length;
  return { end: start + closing.index + lineBreakLength, start };
}

/**
 * Lists every string value a note's frontmatter holds, for a cheap test of whether a batch can touch the note.
 *
 * @param source - The note's text.
 * @returns The values, or an empty list when the note has no valid frontmatter.
 */
export function listFrontmatterStrings(source: string): string[] {
  const range = findFrontmatter(source);
  if (range === null) {
    return [];
  }

  const document = parseDocument(source.slice(range.start, range.end));
  return document.errors.length > 0 ? [] : collectPathScalars(document.contents).map((scalar) => scalar.value);
}

/**
 * Rewrites every frontmatter value that equals a renamed file's old path.
 *
 * @param source - The note's text.
 * @param fileRenames - Old path to new path, for the renamed files only.
 * @returns The rewritten note and how many values changed.
 */
export function rewriteFrontmatterPaths(source: string, fileRenames: ReadonlyMap<string, string>): FrontmatterRewriteResult {
  const unchanged = { rewrittenCount: 0, text: source };
  const range = findFrontmatter(source);
  if (range === null) {
    return unchanged;
  }

  const yamlSource = source.slice(range.start, range.end);
  const document = parseDocument(yamlSource);
  if (document.errors.length > 0) {
    return unchanged;
  }

  const expectedValues: string[] = [];
  const edits: ScalarEdit[] = [];
  for (const scalar of collectPathScalars(document.contents)) {
    const newPath = fileRenames.get(scalar.value);
    if (newPath === undefined || newPath === scalar.value) {
      expectedValues.push(scalar.value);
      continue;
    }

    expectedValues.push(newPath);
    const [start, end] = scalar.range;
    const scalarSource = yamlSource.slice(start, end);
    const trailing = scalarSource.slice(scalarSource.trimEnd().length);
    const index = scalarSource.indexOf(scalar.value);
    const isVerbatimOnce = index !== -1 && !scalarSource.includes(scalar.value, index + 1);
    // A JSON string is a YAML double-quoted scalar with the same value, so this one always reads back.
    const fallbackValue = JSON.stringify(newPath) + trailing;
    edits.push({
      end,
      fallbackValue,
      start,
      value: isVerbatimOnce ? scalarSource.slice(0, index) + newPath + scalarSource.slice(index + scalar.value.length) : fallbackValue
    });
  }

  if (edits.length === 0) {
    return unchanged;
  }

  const sortedEdits = [...edits].sort((a, b) => b.start - a.start);
  const splicedYaml = applyEdits(yamlSource, sortedEdits, (edit) => edit.value);
  const yaml = doesReadAs(splicedYaml, expectedValues) ? splicedYaml : applyEdits(yamlSource, sortedEdits, (edit) => edit.fallbackValue);
  return {
    rewrittenCount: edits.length,
    text: source.slice(0, range.start) + yaml + source.slice(range.end)
  };
}

function applyEdits(source: string, sortedEdits: readonly ScalarEdit[], getValue: (edit: ScalarEdit) => string): string {
  let text = source;
  for (const edit of sortedEdits) {
    text = text.slice(0, edit.start) + getValue(edit) + text.slice(edit.end);
  }

  return text;
}

/**
 * Lists the frontmatter's string values in document order, through nested maps and lists. Keys are left out, and
 * so is an aliased, anchored or tagged value, since it may be shared or mean something else.
 *
 * @param root - The document's root node.
 * @returns The scalars.
 */
function collectPathScalars(root: unknown): PathScalar[] {
  const scalars: PathScalar[] = [];

  function visit(node: unknown): void {
    if (isScalar(node)) {
      if (isStringScalar(node) && node.anchor === undefined && node.tag === undefined) {
        // A parsed node always carries its range.
        const range = ensureNonNullable(node.range);
        scalars.push({ range: [range[0], range[1]], value: node.value });
      }
    } else if (isSeq(node)) {
      for (const item of node.items) {
        visit(item);
      }
    } else if (isMap(node)) {
      for (const pair of node.items) {
        visit(pair.value);
      }
    }
  }

  visit(root);
  return scalars;
}

function doesReadAs(yaml: string, expectedValues: readonly string[]): boolean {
  const document = parseDocument(yaml);
  if (document.errors.length > 0) {
    return false;
  }

  const values = collectPathScalars(document.contents).map((scalar) => scalar.value);
  return values.length === expectedValues.length && values.every((value, index) => value === expectedValues[index]);
}

function isStringScalar(node: Scalar): node is Scalar<string> {
  return typeof node.value === 'string';
}
