/**
 * @file
 *
 * What the library's first-run notice says for this plugin.
 *
 * The defaults are a no-op so that being asked to install this plugin — which the plugins depending on it do
 * — is harmless. That leaves one user it is not harmless for: someone on an older version, whose defaults
 * handled renames, who never changed a setting. Nothing of theirs is on disk to keep, so the upgrade quietly
 * switches their rename handling off, and they find out weeks later from a broken link.
 *
 * A first run cannot tell that user apart from a fresh install — both show up as a missing `data.json` — so the
 * message speaks to both. That is why it replaces the library's own text.
 */

/**
 * Builds the message of the first-run notice.
 *
 * @returns The message.
 */
export function createFirstRunNoticeMessage(): DocumentFragment {
  return createFragment((f) => {
    f.appendText('Installed, and doing nothing yet: Obsidian still handles renames and deletions on its own.');
    f.createEl('br');
    f.appendText('With the recommended settings, links and attachments follow a renamed or moved note, and deleting a note asks before it deletes the attachments only that note used.');
    f.createEl('br');
    f.appendText('If you used an earlier version and never changed its settings, rename handling used to be on. Turn it back on to keep it.');
  });
}
