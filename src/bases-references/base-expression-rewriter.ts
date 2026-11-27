/**
 * @file
 *
 * Rewrites the references to renamed files and folders inside one Bases expression, such as a filter or a formula.
 *
 * Obsidian's own link update never reads a `.base` file or a `base` code block, so a filter such as
 * `file.inFolder("Projects")` or `file.hasLink(link("Plan"))` keeps naming a path that is gone and the base comes back
 * empty. The expression is tokenized first, with every string literal one indivisible token, so text that only looks
 * like a reference inside a string is never mistaken for code. Only a string in one of the shapes below is touched:
 *
 * - `file.inFolder("<path>")`, `file.path.startsWith("<path>")`, `file.path == "<path>"` (or `!=`, either side):
 *   the path follows the rename of the file or of a folder above it.
 * - `file.name == "<name>"` and `file.basename == "<name>"` (or `!=`, either side): the name follows the rename.
 * - `link("<target>")`, keeping a `#heading` or `|alias` tail, and every `[[<target>]]` written inside a string:
 *   the target keeps its form, a full path with or without `.md` or a bare name.
 *
 * A bare name is rewritten only when it names exactly one renamed file and no file in the vault still has that name,
 * because otherwise the old name may mean another file.
 *
 * Adapted from Base Path Updater (tokenizer, string escapes, path shapes and boundaries) and Bases Rename Sync (link
 * targets, wikilinks in strings, name comparisons and the bare-name rule), both MIT. See `THIRD-PARTY-NOTICES.md`.
 */

import { ensureNonNullable } from '@mnaoumov/typescript-lib/type-guards';

/**
 * What the rewrite needs to know about a batch of renames.
 */
export interface BaseRenameContext {
  /**
   * Old path to new path, for the files of the batch only.
   */
  readonly fileRenames: ReadonlyMap<string, string>;

  /**
   * Whether a file in the vault, after the batch, still has this file name (with its extension).
   *
   * @param fileName - The file name.
   * @returns Whether the name is still in use.
   */
  readonly isFileNameInUse: (this: void, fileName: string) => boolean;

  /**
   * Old path to new path, for every file and folder of the batch.
   */
  readonly renames: ReadonlyMap<string, string>;
}

/**
 * The outcome of a rewrite.
 */
export interface BaseRewriteResult {
  /**
   * How many references were rewritten.
   */
  readonly rewrittenCount: number;

  /**
   * How many bare-name references were left alone because the old name may mean another file.
   */
  readonly skippedCount: number;

  /**
   * The rewritten text.
   */
  readonly text: string;
}

/**
 * What a string in a matched shape holds.
 */
type ReferenceKind = 'basename' | 'link' | 'name' | 'path';

interface ReferencePattern {
  /**
   * Whether the shape is a comparison, which must stand on its own between boundaries such as `(`, `&&` or `,`, so
   * that `x + "Old" == file.path` is never read as a comparison with `"Old"`.
   */
  readonly isComparison: boolean;
  readonly kind: ReferenceKind;

  /**
   * The token texts of the shape, with {@link STRING_SLOT} where the string goes.
   */
  readonly sequence: readonly string[];
}

interface StringToken extends Token {
  readonly value: string;
}

/**
 * The new text of a reference, `null` when it did not change, or {@link AMBIGUOUS} when a bare old name may mean
 * another file.
 */
type Target = null | string | typeof AMBIGUOUS;

interface Token {
  readonly end: number;
  readonly start: number;
  readonly text: string;
  readonly value: null | string;
}

const AMBIGUOUS = Symbol('ambiguous');
const MD_EXTENSION = '.md';
const STRING_SLOT = '<string>';
const UNKNOWN_INDEX = -1;
const LEFT_BOUNDARIES = new Set(['', ',', ':', '!', '?', '(', '[', '&&', '||']);
const RIGHT_BOUNDARIES = new Set(['', ',', ':', '?', ')', ']', '&&', '||']);
const ESCAPE_PATTERN = /\\(?<escape>u[\da-fA-F]{4}|x[\da-fA-F]{2}|.)/g;
const HEX_ESCAPE_PATTERN = /^(?:u[\da-fA-F]{4}|x[\da-fA-F]{2})$/;
const HEX_RADIX = 16;
const STRING_ESCAPES: ReadonlyMap<string, string> = new Map([
  ['"', '"'],
  ['/', '/'],
  ['\'', '\''],
  ['\\', '\\'],
  ['b', '\b'],
  ['f', '\f'],
  ['n', '\n'],
  ['r', '\r'],
  ['t', '\t'],
  ['v', '\v']
]);

const REFERENCE_PATTERNS: readonly ReferencePattern[] = [
  { isComparison: false, kind: 'path', sequence: ['file', '.', 'inFolder', '(', STRING_SLOT, ')'] },
  { isComparison: false, kind: 'path', sequence: ['file', '.', 'path', '.', 'startsWith', '(', STRING_SLOT, ')'] },
  { isComparison: false, kind: 'link', sequence: ['link', '(', STRING_SLOT] },
  ...(['basename', 'name', 'path'] as const).flatMap((kind) =>
    ['==', '!='].flatMap((operator) => [
      { isComparison: true, kind, sequence: ['file', '.', kind, operator, STRING_SLOT] },
      { isComparison: true, kind, sequence: [STRING_SLOT, operator, 'file', '.', kind] }
    ])
  )
];

/**
 * Follows a path through the batch: its own rename, or the rename of the deepest folder above it.
 *
 * @param path - The path as written.
 * @param renames - Old path to new path.
 * @returns The new path, or `null` when the batch did not move it.
 */
export function movePathThroughRenames(path: string, renames: ReadonlyMap<string, string>): null | string {
  const exact = renames.get(path);
  if (exact !== undefined) {
    return exact === path ? null : exact;
  }

  let best: [oldPath: string, newPath: string] | null = null;
  for (const [oldPath, newPath] of renames) {
    if (oldPath !== '' && path.startsWith(`${oldPath}/`) && (best === null || oldPath.length > best[0].length)) {
      best = [oldPath, newPath];
    }
  }

  if (best === null) {
    return null;
  }

  const moved = `${best[1]}${path.slice(best[0].length)}`;
  return moved === path ? null : moved;
}

/**
 * Rewrites the references to renamed files and folders in one expression.
 *
 * @param expression - The expression text.
 * @param context - The batch.
 * @returns The rewritten expression and its counts. An expression the tokenizer refuses comes back unchanged.
 */
export function rewriteBaseExpression(expression: string, context: BaseRenameContext): BaseRewriteResult {
  const tokens = tokenize(expression);
  if (tokens === null) {
    return { rewrittenCount: 0, skippedCount: 0, text: expression };
  }

  const replacements = new Map<StringToken, string>();
  let rewrittenCount = 0;
  let skippedCount = 0;

  function addResult(token: StringToken, result: BaseRewriteResult): void {
    skippedCount += result.skippedCount;
    if (!(result.rewrittenCount > 0) || replacements.has(token)) {
      return;
    }

    replacements.set(token, encodeString(result.text, token.text.charAt(0)));
    rewrittenCount += result.rewrittenCount;
  }

  for (const [token, kind] of findReferences(tokens)) {
    addResult(token, rewriteReference(token.value, kind, context));
  }

  for (const token of tokens) {
    if (isStringToken(token) && token.value.includes('[[')) {
      addResult(token, rewriteWikilinks(token.value, context));
    }
  }

  let text = expression;
  for (const [token, replacement] of [...replacements].sort(([a], [b]) => b.start - a.start)) {
    text = text.slice(0, token.start) + replacement + text.slice(token.end);
  }

  return { rewrittenCount, skippedCount, text };
}

/**
 * Rewrites every `[[target]]` in a string, keeping each one's `#heading`, `^block` or `|alias` tail.
 *
 * @param value - The string's value.
 * @param context - The batch.
 * @returns The rewritten string and its counts.
 */
export function rewriteWikilinks(value: string, context: BaseRenameContext): BaseRewriteResult {
  let rewrittenCount = 0;
  let skippedCount = 0;
  const text = replaceMatches(value, /\[\[(?<target>[^\]|#^]+)(?<tail>[#^|][^\]]*)?\]\]/g, (match) => {
    const newTarget = followLinkTarget(getGroup(match, 'target'), context);
    if (newTarget === AMBIGUOUS) {
      skippedCount++;
      return null;
    }

    if (newTarget === null) {
      return null;
    }

    rewrittenCount++;
    return `[[${newTarget}${getGroup(match, 'tail')}]]`;
  });
  return { rewrittenCount, skippedCount, text };
}

function decodeEscape(escape: string): string {
  return HEX_ESCAPE_PATTERN.test(escape) ? String.fromCodePoint(Number.parseInt(escape.slice(1), HEX_RADIX)) : ensureNonNullable(STRING_ESCAPES.get(escape));
}

/**
 * Reads a string literal the way Bases does, with JavaScript's escapes.
 *
 * @param text - The literal, quotes included.
 * @returns Its value, or `null` when it holds an escape Bases does not know.
 */
function decodeString(text: string): null | string {
  const body = text.slice(1, -1);
  const isEveryEscapeKnown = [...body.matchAll(ESCAPE_PATTERN)].every((match) => {
    const escape = getGroup(match, 'escape');
    return HEX_ESCAPE_PATTERN.test(escape) || STRING_ESCAPES.has(escape);
  });
  return isEveryEscapeKnown ? replaceMatches(body, ESCAPE_PATTERN, (match) => decodeEscape(getGroup(match, 'escape'))) : null;
}

function encodeString(value: string, quote: string): string {
  const doubleQuoted = JSON.stringify(value);
  return quote === '"' ? doubleQuoted : `'${doubleQuoted.slice(1, -1).replaceAll('\\"', '"').replaceAll('\'', '\\\'')}'`;
}

/**
 * Finds every string that stands in a reference shape.
 *
 * @param tokens - The expression's tokens.
 * @returns Each string token with the kind of reference it holds, first shape first.
 */
function findReferences(tokens: readonly Token[]): Map<StringToken, ReferenceKind> {
  const references = new Map<StringToken, ReferenceKind>();
  for (let index = 0; index < tokens.length; index++) {
    for (const pattern of REFERENCE_PATTERNS) {
      const token = matchPattern(tokens, index, pattern);
      if (token !== null && !references.has(token)) {
        references.set(token, pattern.kind);
      }
    }
  }

  return references;
}

/**
 * Follows a link target through the batch, keeping its form.
 *
 * @param rawTarget - The target as written: a path with or without `.md`, or a bare name.
 * @param context - The batch.
 * @returns The new target.
 */
function followLinkTarget(rawTarget: string, context: BaseRenameContext): Target {
  const target = rawTarget.trim();
  if (!target.includes('/')) {
    return renameName(target, false, context) ?? renameName(target, true, context);
  }

  if (target.endsWith(MD_EXTENSION) || context.renames.has(target)) {
    return movePathThroughRenames(target, context.renames);
  }

  // Any other path without `.md` names a note, so the note's own rename wins over the move of a folder above it.
  const moved = movePathThroughRenames(`${target}${MD_EXTENSION}`, context.renames);
  return moved?.endsWith(MD_EXTENSION) ? moved.slice(0, -MD_EXTENSION.length) : moved;
}

function getBasename(path: string): string {
  const fileName = getFileName(path);
  return fileName.endsWith(MD_EXTENSION) ? fileName.slice(0, -MD_EXTENSION.length) : fileName;
}

function getFileName(path: string): string {
  return path.slice(path.lastIndexOf('/') + 1);
}

/**
 * Reads a named group of a match.
 *
 * @param match - A match of a pattern that declares the group.
 * @param name - The group's name.
 * @returns The group's text, or an empty string when the group did not take part in the match.
 */
function getGroup(match: RegExpExecArray, name: string): string {
  return ensureNonNullable(match.groups)[name] ?? '';
}

function isStringToken(token: Token | undefined): token is StringToken {
  return token !== undefined && token.value !== null;
}

/**
 * Matches a shape at a token index.
 *
 * @param tokens - The expression's tokens.
 * @param index - Where the shape would start.
 * @param pattern - The shape.
 * @returns The string token in the shape's slot, or `null` when the shape does not stand there.
 */
function matchPattern(tokens: readonly Token[], index: number, pattern: ReferencePattern): null | StringToken {
  // Out of range reads as an empty string, which both boundary sets hold.
  function textAt(offset: number): string {
    return tokens[index + offset]?.text ?? '';
  }

  const before = textAt(UNKNOWN_INDEX);
  if (before === '.' || (pattern.isComparison && !LEFT_BOUNDARIES.has(before))) {
    return null;
  }

  if (pattern.isComparison && !RIGHT_BOUNDARIES.has(textAt(pattern.sequence.length))) {
    return null;
  }

  let slotToken: null | StringToken = null;
  for (const [offset, expected] of pattern.sequence.entries()) {
    const token = tokens[index + offset];
    if (expected === STRING_SLOT && isStringToken(token)) {
      slotToken = token;
    } else if (token?.value !== null || token.text !== expected) {
      return null;
    }
  }

  return slotToken;
}

/**
 * Follows a bare file name or basename through the batch's file renames.
 *
 * @param name - The name as written.
 * @param isBasename - Whether `name` is a basename, so a note's `.md` is left off.
 * @param context - The batch.
 * @returns The new name.
 */
function renameName(name: string, isBasename: boolean, context: BaseRenameContext): Target {
  const getName = isBasename ? getBasename : getFileName;
  const newNames = new Set<string>();
  let oldFileName = '';
  for (const [oldPath, newPath] of context.fileRenames) {
    if (getName(oldPath) !== name) {
      continue;
    }

    oldFileName = getFileName(oldPath);
    newNames.add(getName(newPath));
  }

  if (newNames.size === 0 || (newNames.size === 1 && newNames.has(name))) {
    return null;
  }

  if (newNames.size > 1 || context.isFileNameInUse(oldFileName)) {
    return AMBIGUOUS;
  }

  return ensureNonNullable([...newNames][0]);
}

/**
 * Replaces every match of a global pattern with what the callback returns, keeping a match it returns `null` for.
 *
 * @param text - The text.
 * @param pattern - A global pattern.
 * @param replacer - The replacement for a match, or `null` to keep it.
 * @returns The new text.
 */
function replaceMatches(text: string, pattern: RegExp, replacer: (match: RegExpExecArray) => null | string): string {
  let result = '';
  let lastIndex = 0;
  for (const match of text.matchAll(pattern)) {
    result += text.slice(lastIndex, match.index) + (replacer(match) ?? match[0]);
    lastIndex = match.index + match[0].length;
  }

  return result + text.slice(lastIndex);
}

/**
 * Rewrites the string of one matched shape.
 *
 * @param value - The string's value.
 * @param kind - What the string holds.
 * @param context - The batch.
 * @returns The rewritten string and its counts.
 */
function rewriteReference(value: string, kind: ReferenceKind, context: BaseRenameContext): BaseRewriteResult {
  let target: Target;
  let tail = '';
  if (kind === 'link') {
    const tailIndex = value.search(/[#|]/);
    const hasTail = tailIndex !== UNKNOWN_INDEX;
    tail = hasTail ? value.slice(tailIndex) : '';
    target = followLinkTarget(hasTail ? value.slice(0, tailIndex) : value, context);
  } else if (kind === 'path') {
    target = movePathThroughRenames(value, context.renames);
  } else {
    target = renameName(value, kind === 'basename', context);
  }

  if (target === AMBIGUOUS) {
    return { rewrittenCount: 0, skippedCount: 1, text: value };
  }

  return target === null ? { rewrittenCount: 0, skippedCount: 0, text: value } : { rewrittenCount: 1, skippedCount: 0, text: `${target}${tail}` };
}

/**
 * Splits an expression into tokens, each string literal one token.
 *
 * @param expression - The expression.
 * @returns The tokens, or `null` for an expression holding a regular expression, a comment, an unterminated string or
 * an escape Bases does not know, which only a full grammar could read safely.
 */
function tokenize(expression: string): null | Token[] {
  const tokens: Token[] = [];
  const pattern = /\s+|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[\p{L}\p{N}_$]+|==|!=|&&|\|\||\S/gu;
  for (const match of expression.matchAll(pattern)) {
    const text = match[0];
    if (/^\s+$/.test(text)) {
      continue;
    }

    if (['\'', '"', '/'].includes(text)) {
      return null;
    }

    let value: null | string = null;
    if (/^["']/.test(text)) {
      value = decodeString(text);
      if (value === null) {
        return null;
      }
    }

    tokens.push({ end: match.index + text.length, start: match.index, text, value });
  }

  return tokens;
}
