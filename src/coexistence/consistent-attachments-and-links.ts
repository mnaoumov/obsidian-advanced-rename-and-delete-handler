/**
 * @file
 *
 * Everything this plugin knows about `Consistent Attachments and Links`, whose `delete-empty-folders` command
 * overlaps with this plugin's.
 *
 * Both plugins register that id under the same English name. Obsidian namespaces command ids per plugin,
 * so nothing fails to register — the user simply sees the command twice, with nothing but the plugin name
 * to tell the copies apart, and running either one sweeps the vault again.
 *
 * That is annoying rather than destructive, so this is declared as a WARNING and both plugins keep
 * running — unlike the BLOCKING conflicts `Plugin.getPluginConflicts` declares beside it, which hold this
 * plugin's feature surface shut, because two rename/delete handlers acting on one rename corrupt links.
 */

/**
 * The versions of that plugin whose `delete-empty-folders` command overlaps with this plugin's.
 *
 * Each bound is load-bearing:
 *
 * - Below `4.0.0` that plugin handles renames and deletes beside this one, which the `Block` conflict
 *   `Plugin.getPluginConflicts` declares for the same plugin id already covers. Warning about the duplicated
 *   command as well would put two notices on screen for one plugin, the second of them about a command this
 *   plugin is not registering anyway, since its feature surface is shut.
 * - From `4.1.0` to the last 6.x release the command is not there.
 * - `7.0.0` registers it again. That range has no upper end, because the command is a feature of that plugin.
 *   It is no reason to block: from `7.0.0` on that plugin leaves moves and deletions to this one while this
 *   one is enabled.
 */
export const CONSISTENT_ATTACHMENTS_AND_LINKS_DELETE_EMPTY_FOLDERS_VERSION_RANGE = '>=4.0.0 <4.1.0 || >=7.0.0';

/**
 * The plugin id, as listed in Obsidian's community plugin registry.
 */
export const CONSISTENT_ATTACHMENTS_AND_LINKS_PLUGIN_ID = 'consistent-attachments-and-links';

/**
 * The display name, used when telling the user which plugin the command is duplicated with.
 */
export const CONSISTENT_ATTACHMENTS_AND_LINKS_PLUGIN_NAME = 'Consistent Attachments and Links';
