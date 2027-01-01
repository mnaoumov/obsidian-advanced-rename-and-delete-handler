import type { Reference } from 'obsidian';

import { toJson } from '@mnaoumov/typescript-lib/object-utils';

/**
 * Builds the key under which a link is remembered while a rename is in flight.
 *
 * The rewrite has to match links captured BEFORE the attachments moved against the links the metadata cache
 * reports AFTER they moved, and the only thing that reliably survives that gap is the link's TEXT.
 * Deliberately excludes `position`: keying on the whole {@link Reference} meant that as soon as anything
 * edited the file in between — a co-installed plugin rewriting its own links, most often — every link below
 * the edit shifted its offsets, missed its key, and was skipped in silence, leaving the note with some embeds
 * rewritten and the rest broken. See
 * https://github.com/mnaoumov/obsidian-custom-attachment-location/issues/60.
 *
 * Two links with identical text in one file necessarily resolve to the same target, so collapsing them onto
 * one key loses nothing.
 *
 * @param link - The link to build the key for.
 * @returns The key identifying the link by its text alone.
 */
export function getLinkIdentityKey(link: Reference): string {
  return toJson({
    link: link.link,
    original: link.original
  });
}
