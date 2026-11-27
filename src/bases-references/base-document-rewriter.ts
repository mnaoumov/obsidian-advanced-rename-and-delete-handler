/**
 * @file
 *
 * Rewrites the references to renamed files and folders in a base's YAML: a `.base` file, or the body of a `base`
 * code block in a note.
 *
 * Only the expressions are read: the global `filters` (through any `and`, `or` and `not`), every formula, and each
 * view's `filters`. A changed scalar is spliced back into the source, so its quoting, the comments and the line
 * endings around it stay as they were. When the spliced YAML does not read back as the rewritten expressions, such
 * as a new name with a quote inside a single-quoted scalar, every changed scalar is written double-quoted instead.
 * A source that is not valid YAML is left alone.
 *
 * Adapted from Base Path Updater (the scalar walk, the scalar replacement and the `base` fence finder), MIT. See
 * `THIRD-PARTY-NOTICES.md`.
 */

import type { Scalar } from 'yaml';

import { ensureNonNullable } from '@mnaoumov/typescript-lib/type-guards';
import {
  isMap,
  isScalar,
  isSeq,
  parseDocument
} from 'yaml';

import type {
  BaseRenameContext,
  BaseRewriteResult
} from './base-expression-rewriter.ts';

import { rewriteBaseExpression } from './base-expression-rewriter.ts';

/**
 * Where one complete `base` code block sits in a note.
 */
export interface BaseFence {
  /**
   * The end of the block's body, where its closing fence line starts.
   */
  readonly bodyEnd: number;

  /**
   * The start of the block's body, after its opening fence line.
   */
  readonly bodyStart: number;
}

interface ExpressionScalar {
  readonly range: readonly [number, number];
  readonly value: string;
}

interface OpenFence {
  readonly bodyStart: number;
  readonly isBase: boolean;
  readonly marker: string;
}

interface ScalarEdit {
  readonly end: number;
  readonly fallbackValue: string;
  readonly start: number;
  readonly value: null | string;
}

const COMMENT_OPENER = '<!--';
const COMMENT_CLOSER = '-->';
const CRLF = '\r\n';
const UNKNOWN_INDEX = -1;

interface SourceLine {
  readonly content: string;
  readonly end: number;
  readonly start: number;
}

/**
 * Finds every complete `base` code block in a note, skipping blocks inside another fence, an HTML comment or a raw
 * HTML block, where they are examples rather than bases.
 *
 * @param source - The note's text.
 * @returns The blocks, in order.
 */
export function findBaseFences(source: string): BaseFence[] {
  const fences: BaseFence[] = [];
  let openFence: null | OpenFence = null;
  // The text that ends an HTML comment or a raw HTML block the scan is inside, whose lines are never fences.
  let skipUntil: null | string = null;
  for (const line of splitLines(source)) {
    if (skipUntil !== null) {
      skipUntil = line.content.toLowerCase().includes(skipUntil) ? null : skipUntil;
    } else if (openFence === null) {
      openFence = readOpeningFence(line);
      skipUntil = openFence === null ? readSkipUntil(line.content) : null;
    } else if (isClosingFence(line.content, openFence.marker)) {
      if (openFence.isBase) {
        fences.push({ bodyEnd: line.start, bodyStart: openFence.bodyStart });
      }

      openFence = null;
    }
  }

  if (openFence?.isBase) {
    fences.push({ bodyEnd: source.length, bodyStart: openFence.bodyStart });
  }

  return fences;
}

/**
 * Cheap test for whether a note may hold a `base` code block, before it is parsed.
 *
 * @param source - The note's text.
 * @returns Whether a line opens a `base` fence.
 */
export function hasBaseFenceOpener(source: string): boolean {
  return /(?:^|[\r\n]) {0,3}(?:`{3,}|~{3,})[ \t]*base(?:[ \t\r\n]|$)/i.test(source);
}

/**
 * Rewrites a base's YAML.
 *
 * @param source - The YAML.
 * @param context - The batch.
 * @returns The rewritten YAML and its counts.
 */
export function rewriteBaseDocument(source: string, context: BaseRenameContext): BaseRewriteResult {
  const document = parseDocument(source, { uniqueKeys: true });
  if (document.errors.length > 0) {
    return { rewrittenCount: 0, skippedCount: 0, text: source };
  }

  const expectedValues: string[] = [];
  const edits: ScalarEdit[] = [];
  let rewrittenCount = 0;
  let skippedCount = 0;

  for (const scalar of collectExpressionScalars(document.contents)) {
    const result = rewriteBaseExpression(scalar.value, context);
    skippedCount += result.skippedCount;
    expectedValues.push(result.text);
    if (result.rewrittenCount === 0) {
      continue;
    }

    rewrittenCount += result.rewrittenCount;
    const [start, end] = scalar.range;
    const scalarSource = source.slice(start, end);
    edits.push({
      end,
      // A JSON string is a YAML double-quoted scalar with the same value, so this one always reads back.
      fallbackValue: JSON.stringify(result.text) + scalarSource.slice(scalarSource.trimEnd().length),
      start,
      value: spliceChangedText(scalarSource, scalar.value, result.text)
    });
  }

  if (edits.length === 0) {
    return { rewrittenCount: 0, skippedCount, text: source };
  }

  const sortedEdits = [...edits].sort((a, b) => b.start - a.start);
  const splicedText = applyEdits(source, sortedEdits, (edit) => edit.value ?? edit.fallbackValue);
  const text = doesReadAs(splicedText, expectedValues) ? splicedText : applyEdits(source, sortedEdits, (edit) => edit.fallbackValue);
  return { rewrittenCount, skippedCount, text };
}

/**
 * Rewrites the body of every `base` code block in a note.
 *
 * @param source - The note's text.
 * @param context - The batch.
 * @returns The rewritten note and its counts.
 */
export function rewriteMarkdownBases(source: string, context: BaseRenameContext): BaseRewriteResult {
  if (!hasBaseFenceOpener(source)) {
    return { rewrittenCount: 0, skippedCount: 0, text: source };
  }

  let text = source;
  let rewrittenCount = 0;
  let skippedCount = 0;
  for (const fence of findBaseFences(source).reverse()) {
    const result = rewriteBaseDocument(source.slice(fence.bodyStart, fence.bodyEnd), context);
    rewrittenCount += result.rewrittenCount;
    skippedCount += result.skippedCount;
    text = text.slice(0, fence.bodyStart) + result.text + text.slice(fence.bodyEnd);
  }

  return { rewrittenCount, skippedCount, text };
}

function applyEdits(source: string, sortedEdits: readonly ScalarEdit[], getValue: (edit: ScalarEdit) => string): string {
  let text = source;
  for (const edit of sortedEdits) {
    text = text.slice(0, edit.start) + getValue(edit) + text.slice(edit.end);
  }

  return text;
}

/**
 * Lists a base's expression scalars in document order: the global filters, the formulas, then each view's filters.
 * An aliased, anchored or tagged scalar is left out, since it may be shared or mean something else.
 *
 * @param root - The document's root node.
 * @returns The scalars.
 */
function collectExpressionScalars(root: unknown): ExpressionScalar[] {
  const scalars: ExpressionScalar[] = [];

  function addExpression(node: unknown): void {
    if (!isScalar(node) || !isStringScalar(node) || node.anchor !== undefined || node.tag !== undefined) {
      return;
    }

    // A parsed node always carries its range.
    const range = ensureNonNullable(node.range);
    scalars.push({ range: [range[0], range[1]], value: node.value });
  }

  function addFilters(node: unknown): void {
    if (isScalar(node)) {
      addExpression(node);
    } else if (isSeq(node)) {
      for (const item of node.items) {
        addFilters(item);
      }
    } else if (isMap(node)) {
      for (const key of ['and', 'or', 'not']) {
        addFilters(node.get(key, true));
      }
    }
  }

  if (!isMap(root)) {
    return scalars;
  }

  addFilters(root.get('filters', true));
  const formulas = root.get('formulas', true);
  if (isMap(formulas)) {
    for (const pair of formulas.items) {
      addExpression(pair.value);
    }
  }

  const views = root.get('views', true);
  if (isSeq(views)) {
    for (const view of views.items) {
      if (isMap(view)) {
        addFilters(view.get('filters', true));
      }
    }
  }

  return scalars;
}

function doesReadAs(text: string, expectedValues: readonly string[]): boolean {
  const document = parseDocument(text, { uniqueKeys: true });
  if (document.errors.length > 0) {
    return false;
  }

  const values = collectExpressionScalars(document.contents).map((scalar) => scalar.value);
  return values.length === expectedValues.length && values.every((value, index) => value === expectedValues[index]);
}

function getGroup(match: null | RegExpExecArray, name: string): string {
  return match?.groups?.[name] ?? '';
}

function isClosingFence(content: string, openingMarker: string): boolean {
  const closing = getGroup(/^ {0,3}(?<marker>`{3,}|~{3,})[ \t]*$/.exec(content), 'marker');
  return closing !== '' && closing.startsWith(openingMarker.charAt(0)) && closing.length >= openingMarker.length;
}

function isStringScalar(node: Scalar): node is Scalar<string> {
  return typeof node.value === 'string';
}

function readOpeningFence(line: SourceLine): null | OpenFence {
  const match = /^ {0,3}(?<marker>`{3,}|~{3,})(?<info>.*)$/.exec(line.content);
  const marker = getGroup(match, 'marker');
  const info = getGroup(match, 'info');
  return marker === '' || (marker.startsWith('`') && info.includes('`')) ? null : { bodyStart: line.end, isBase: /^base$/i.test(info.trim().split(/[ \t]/, 1).join('')), marker };
}

/**
 * Reads whether a line opens an HTML comment or a raw HTML block that it does not also close.
 *
 * @param content - The line.
 * @returns The text that closes it, or `null`.
 */
function readSkipUntil(content: string): null | string {
  const commentIndex = content.indexOf(COMMENT_OPENER);
  if (commentIndex !== UNKNOWN_INDEX) {
    return content.includes(COMMENT_CLOSER, commentIndex + COMMENT_OPENER.length) ? null : COMMENT_CLOSER;
  }

  const rawTag = getGroup(/^ {0,3}<(?<tag>script|pre|style|textarea)(?=[\s>/])/i.exec(content), 'tag');
  const close = `</${rawTag.toLowerCase()}>`;
  return rawTag === '' || content.toLowerCase().includes(close) ? null : close;
}

/**
 * Replaces, in a scalar's source, the one stretch where the old and the new expression differ.
 *
 * Each changed string literal is a token of the old expression, so it appears verbatim in a plain or block scalar,
 * and in a quoted one unless it holds that scalar's quote.
 *
 * @param source - The scalar's source.
 * @param oldValue - The expression before.
 * @param newValue - The expression after.
 * @returns The scalar's new source, or `null` when the old stretch does not appear in it exactly once.
 */
function spliceChangedText(source: string, oldValue: string, newValue: string): null | string {
  let prefixLength = 0;
  while (prefixLength < oldValue.length && prefixLength < newValue.length && oldValue[prefixLength] === newValue[prefixLength]) {
    prefixLength++;
  }

  let suffixLength = 0;
  while (
    suffixLength < oldValue.length - prefixLength
    && suffixLength < newValue.length - prefixLength
    && oldValue[oldValue.length - 1 - suffixLength] === newValue[newValue.length - 1 - suffixLength]
  ) {
    suffixLength++;
  }

  const oldStretch = oldValue.slice(prefixLength, oldValue.length - suffixLength);
  const newStretch = newValue.slice(prefixLength, newValue.length - suffixLength);
  const index = source.indexOf(oldStretch);
  return oldStretch === '' || index === -1 || source.includes(oldStretch, index + 1) ? null : source.slice(0, index) + newStretch + source.slice(index + oldStretch.length);
}

function splitLines(source: string): SourceLine[] {
  const lines: SourceLine[] = [];
  let index = 0;
  while (index < source.length) {
    const start = index;
    while (index < source.length && source[index] !== '\n' && source[index] !== '\r') {
      index++;
    }

    const content = source.slice(start, index);
    if (source.startsWith(CRLF, index)) {
      index += CRLF.length;
    } else if (index < source.length) {
      index++;
    }

    lines.push({ content, end: index, start });
  }

  return lines;
}
