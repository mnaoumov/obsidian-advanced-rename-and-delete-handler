# Advanced Rename and Delete Handler

[![Buy Me a Coffee](https://img.shields.io/badge/Buy%20Me%20a%20Coffee-ffdd00?logo=buy-me-a-coffee&logoColor=black)](https://www.buymeacoffee.com/mnaoumov) [![GitHub release](https://img.shields.io/github/v/release/mnaoumov/obsidian-advanced-rename-and-delete-handler)](https://github.com/mnaoumov/obsidian-advanced-rename-and-delete-handler/releases) [![Obsidian downloads](https://img.shields.io/badge/dynamic/json?url=https%3A%2F%2Fraw.githubusercontent.com%2Fobsidianmd%2Fobsidian-releases%2Fmaster%2Fcommunity-plugin-stats.json&query=%24%5B%27advanced-rename-and-delete-handler%27%5D.downloads&label=Obsidian%20downloads)](https://community.obsidian.md/plugins/advanced-rename-and-delete-handler) [![Minimum Obsidian version](https://img.shields.io/github/manifest-json/minAppVersion/mnaoumov/obsidian-advanced-rename-and-delete-handler?label=Obsidian)](https://github.com/mnaoumov/obsidian-advanced-rename-and-delete-handler/blob/main/manifest.json) [![Coverage: 100%](https://img.shields.io/badge/coverage-100%25-brightgreen)](https://github.com/mnaoumov/obsidian-advanced-rename-and-delete-handler)

Makes links, attachments and folders follow a note when you rename, move or delete it, so nothing is left broken or orphaned.

<!-- markdownlint-disable MD033 -->

<a href="https://github.com/mnaoumov/obsidian-advanced-rename-and-delete-handler/blob/HEAD/images/films/move-note.mp4"><picture><source media="(prefers-reduced-motion: reduce)" srcset="https://raw.githubusercontent.com/mnaoumov/obsidian-advanced-rename-and-delete-handler/HEAD/images/films/move-note.png"><img src="images/films/move-note.gif" alt="A note moved from Inbox to Trips: the link to it in Index is rewritten, and its picture moves from Inbox/assets to Trips/assets and still shows" width="600"></picture></a>

<!-- markdownlint-enable MD033 -->

- Links follow a renamed or moved note, display text included.
- Attachments travel with the note that owns them, folder and all.
- Deleting a note can clean up its own attachments and the folders left empty, never a file another note still uses.
- Paths Obsidian never updates are looked after too: HTML paths, Bases filters and plain paths in properties.
- Nothing changes until you turn it on, which takes one click, and the plugin can be confined to part of the vault.

## Quick start

1. Install the plugin from [the official Community Plugins repository](https://community.obsidian.md/plugins/advanced-rename-and-delete-handler) and enable it.
2. Click **Use recommended settings** in the notice a fresh install shows, or later in **Quick setup** at the top of the plugin's settings. Every behavior is off by default. The recommended settings turn on renames, attachment folders, shared attachments and deletions that ask first. To choose your own, switch on what you need.
3. Rename or move a note: the links to it and its attachments follow.

The documentation is an interactive demo vault, with buttons that perform the rename or the deletion and then print the vault as a tree. You can open it by:

1. [Browsing it online](https://mnaoumov.dev/obsidian-advanced-rename-and-delete-handler/), with nothing installed.
2. Running the `Advanced Rename and Delete Handler: Open demo vault` command, on desktop.
3. Downloading `advanced-rename-and-delete-handler-demo-vault.zip` from the [Releases](https://github.com/mnaoumov/obsidian-advanced-rename-and-delete-handler/releases).

## Feature tour

### Renaming and moving

Obsidian updates the links pointing at a renamed note and stops there. This plugin also moves the attachments the note owns, renames its attachment folder, can delete the folders the move leaves empty along with their empty parents, keeps link display text in step unless somebody gave the link their own words, and rewrites the paths Obsidian never reads: HTML `src` and `href` paths, paths and links inside Bases filters and formulas, and plain paths in properties (the YAML frontmatter at the top of the note). A path left in another plugin's settings is named in a notice.

<!-- markdownlint-disable MD033 -->

<a href="https://github.com/mnaoumov/obsidian-advanced-rename-and-delete-handler/blob/HEAD/images/screenshots/screenshot-desktop-2.png"><img src="images/screenshots/screenshot-desktop-2.png" alt="Rename a note and every link to it follows" width="600"></a>

<!-- markdownlint-enable MD033 -->

More: [Renaming a note](https://mnaoumov.dev/obsidian-advanced-rename-and-delete-handler/guides/renaming-a-note/)

### Deleting

Deleting a note can delete its own attachments and the folders it leaves empty, with or without their empty parents. It can keep to the note's attachment folder and ask before deleting, and it acts only on a note you delete in Obsidian on this device, never on a deletion that a sync brings. A notice names the attachments that went, `Show recently deleted attachments` lists them later, and `Delete empty folders` sweeps the whole vault, deepest folder first.

More: [Deleting a note](https://mnaoumov.dev/obsidian-advanced-rename-and-delete-handler/guides/deleting-a-note/)

### Shared attachments

An attachment two notes share is never deleted with one of them. It can move to the note that still uses it, and when several could adopt it the plugin asks which.

More: [Shared attachments](https://mnaoumov.dev/obsidian-advanced-rename-and-delete-handler/guides/shared-attachments/)

### What counts as a note

An `Excalidraw` drawing counts as an attachment, not a note, as does any file ending or `property:` match you add. Include and exclude path lists confine the plugin to part of the vault.

<!-- markdownlint-disable MD033 -->

<a href="https://github.com/mnaoumov/obsidian-advanced-rename-and-delete-handler/blob/HEAD/images/screenshots/screenshot-desktop-1.png"><img src="images/screenshots/screenshot-desktop-1.png" alt="Every rename and delete option, in one place" width="600"></a>

<!-- markdownlint-enable MD033 -->

More: [What counts as a note](https://mnaoumov.dev/obsidian-advanced-rename-and-delete-handler/guides/what-counts-as-a-note/), [Limiting the scope](https://mnaoumov.dev/obsidian-advanced-rename-and-delete-handler/guides/limiting-the-scope/)

### Living with other plugins

The plugin is the single owner of rename and delete handling in a vault. It lists the plugins that depend on it, and stands aside, saying why, while an older plugin that still carries its own copy is enabled.

<!-- markdownlint-disable MD033 -->

<a href="https://github.com/mnaoumov/obsidian-advanced-rename-and-delete-handler/blob/HEAD/images/screenshots/screenshot-desktop-3.png"><img src="images/screenshots/screenshot-desktop-3.png" alt="One owner per vault, and it says so rather than fighting" width="600"></a>

<!-- markdownlint-enable MD033 -->

More: [Living with other plugins](https://github.com/mnaoumov/obsidian-advanced-rename-and-delete-handler/blob/HEAD/docs/other-plugins.md)

## Documentation

- [Documentation](https://mnaoumov.dev/obsidian-advanced-rename-and-delete-handler/): the demo vault as a website, one guide per feature.
- [Renaming a note](https://mnaoumov.dev/obsidian-advanced-rename-and-delete-handler/guides/renaming-a-note/), [Deleting a note](https://mnaoumov.dev/obsidian-advanced-rename-and-delete-handler/guides/deleting-a-note/), [Shared attachments](https://mnaoumov.dev/obsidian-advanced-rename-and-delete-handler/guides/shared-attachments/), [What counts as a note](https://mnaoumov.dev/obsidian-advanced-rename-and-delete-handler/guides/what-counts-as-a-note/) and [Limiting the scope](https://mnaoumov.dev/obsidian-advanced-rename-and-delete-handler/guides/limiting-the-scope/): one guide each.
- [Living with other plugins](https://github.com/mnaoumov/obsidian-advanced-rename-and-delete-handler/blob/HEAD/docs/other-plugins.md): which plugins it stands aside for, and the plugins that depend on it.
- [For plugin developers](https://github.com/mnaoumov/obsidian-advanced-rename-and-delete-handler/blob/HEAD/docs/plugin-api.md): hand settings over, move many files at once, and subscribe to bulk operations, through the API declared in [`api.d.ts`](https://github.com/mnaoumov/obsidian-advanced-rename-and-delete-handler/blob/HEAD/api.d.ts) and [`api-contract.ts`](https://github.com/mnaoumov/obsidian-advanced-rename-and-delete-handler/blob/HEAD/api-contract.ts).
- [Debugging](https://mnaoumov.dev/obsidian-lib/guides/debugging/): debug messages for this plugin (id: `advanced-rename-and-delete-handler`) are hidden by default.
- [Changelog](https://github.com/mnaoumov/obsidian-advanced-rename-and-delete-handler/blob/HEAD/CHANGELOG.md)
- [Contributing](https://github.com/mnaoumov/obsidian-advanced-rename-and-delete-handler/blob/HEAD/CONTRIBUTING.md)
- [Beta versions](https://github.com/mnaoumov/obsidian-advanced-rename-and-delete-handler/releases): install the latest beta with [BRAT](https://community.obsidian.md/plugins/obsidian42-brat), by clicking [Install via BRAT](https://intradeus.github.io/http-protocol-redirector?r=obsidian://brat?plugin=https://github.com/mnaoumov/obsidian-advanced-rename-and-delete-handler).

## See also

[My other Obsidian resources](https://mnaoumov.dev/obsidian/)

| Plugin | Features | How `Advanced Rename and Delete Handler` differs |
| --- | --- | --- |
| [`Attachment Manager`](https://community.obsidian.md/plugins/attachment-manager) | Per-note attachment folder; rename/delete; pasted-image naming; visibility; overrides core settings | Same lifecycle goal; arbitrary existing layouts; shared attachments; include/exclude paths |
| [`Base Path Updater`](https://community.obsidian.md/plugins/base-path-updater) | Rewrites folder paths in Bases filters and formulas after a folder move; undo history | Overlapping Bases paths, plus links, attachments and HTML paths in notes; no undo history of its own |
| [`Bases Rename Sync`](https://community.obsidian.md/plugins/bases-rename-sync) | Rewrites `link()`, name and path references in `.base` files and base blocks on a rename | Overlapping Bases references, plus links, attachments and HTML paths in notes |
| [`Consistent Attachments`](https://community.obsidian.md/plugins/consistent-attachments) | Moves/copies attachments on note moves; shared-file choices; orphan/placement scans | Broader lifecycle scope: deletions too |
| [`Delete Note and Attachments`](https://github.com/mandavap/obsidian-delete-note-and-attachments) | Unlisted; explicit note-plus-embeds deletion; shared-use confirmation | Broader trigger: ordinary note deletion too |
| [`File Bundles`](https://community.obsidian.md/plugins/file-bundles) (my plugin) | Declared locked bundles; move, rename, duplicate and delete together | Alternative grouping: derives attachments from links and configured folders |
| [`Media Archive`](https://community.obsidian.md/plugins/media-archive) | Archives deleted/unused media; shared-use protection; two fixed folders | Different scope: each note's attachments and their lifecycle |
| [`Move Files`](https://community.obsidian.md/plugins/move-files) | Command gathers linked files into a note-specific folder and updates links | Different trigger: follows renames automatically |
| [`Note Attachment Folder`](https://community.obsidian.md/plugins/note-attachment-folder) | Same-name attachment folder per note; captures pastes; folder follows renames and moves; trashed with the note | Same lifecycle goal; any attachment layout rather than one folder per note; no paste capture |
| [`Note Folder Autorename`](https://community.obsidian.md/plugins/note-folder-autorename) | Folder-note convention; folder follows note moves/renames | Different grouping: linked attachments rather than one companion folder |
| [`Plain Path Relink`](https://community.obsidian.md/plugins/plain-path-relink) | Rewrites plain-text paths in properties and inline code after a move; logs mentions left unchanged | Overlapping property paths, plus HTML and Bases paths, attachments and deletions; no inline code or log |
| [`Remove Empty Assets`](https://community.obsidian.md/plugins/remove-empty-assets) | Periodic/startup/deletion cleanup of empty attachment folders | Broader cleanup: attachment files as well as folders |
| [`Remove Empty Folders`](https://community.obsidian.md/plugins/remove-empty-folders) | Explorer action removes empty folders one level per run | Broader sweep: whole vault, deepest first, in one command |
| [`Resource Link Refactor`](https://github.com/Todestrieb-0/Resource-Link-Refactor) | Unlisted; fixes attachment references after renames outside Obsidian; paths in properties and HTML attributes; optional attachment moves | Overlapping HTML paths; renames made inside Obsidian only; deletions too |
| [`Strip Images`](https://community.obsidian.md/plugins/strip-images) | Command removes image embeds and trashes unshared images; note stays | Different trigger: cleans attachments after deleting a note |
| [`Unlink on Delete`](https://community.obsidian.md/plugins/unlink-on-delete) | Turns incoming links into plain text when a file is deleted | Complementary cleanup: files left by a deletion rather than incoming links |

Last searched for similar plugins on 2026-11-26.

## Support

<!-- markdownlint-disable MD033 -->

<a href="https://www.buymeacoffee.com/mnaoumov" target="_blank"><img src="https://cdn.buymeacoffee.com/buttons/v2/default-yellow.png" alt="Buy Me A Coffee" height="60" width="217"></a>

<!-- markdownlint-enable MD033 -->

### Filing an issue (for AI agents and humans)

Open issues through the [issue forms](https://github.com/mnaoumov/obsidian-advanced-rename-and-delete-handler/issues/new/choose), not as blank issues.

To report a bug from inside Obsidian, run the `Advanced Rename and Delete Handler: Report a bug` command. It opens the bug form with the plugin version, the Obsidian version and your operating system already filled in. `Advanced Rename and Delete Handler: Request a feature` opens the feature request form with the plugin version filled in, and `Advanced Rename and Delete Handler: Start a discussion` opens a new question in the repository's Discussions.

Filing from the CLI or the API (`gh issue create --body`, or an AI agent filing for you) skips the form, and `gh issue create --template` cannot load an issue form. In that case, open the matching form in [`.github/ISSUE_TEMPLATE/`](https://github.com/mnaoumov/obsidian-advanced-rename-and-delete-handler/tree/HEAD/.github/ISSUE_TEMPLATE), copy every field as a `### <label>` heading in the form's order, and fill in each one. Always state the plugin version, the Obsidian version and your operating system.

## License

© [Michael Naumov](https://github.com/mnaoumov/)
