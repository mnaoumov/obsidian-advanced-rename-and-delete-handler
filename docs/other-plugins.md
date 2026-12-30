# Living with other plugins

## One owner per vault

Several plugins used to carry their own copy of this rename and delete handler, and two handlers acting on one rename corrupt links between them. So this plugin is the single owner of that behavior in a vault.

Rather than compete, it stands aside while one of those plugins is enabled at a version that still owns its handler. It stays enabled and does nothing, and its settings tab says which plugin it is waiting for and what version to update to. Update that plugin and this one picks the work back up on its own — no restart, and nothing here to switch back on.

## Plugins that depend on this one

Other plugins, such as `Custom Attachment Location`, ask you to install this one. Being asked to install something should never change how your vault behaves, which is why every behavior here is off until you turn it on.

The settings tab lists the enabled plugins that declare this one as a dependency, each with a button to that plugin's own settings — the answer to "why is this in my vault" before you remove it.

A plugin that handed its old settings over offers them through a dialog, which shows each proposed value next to the current one. You approve, edit or decline each row, and nothing is written unless you press OK. How a plugin does that is in [Plugin API](./plugin-api.md).

## Next to `Consistent Attachments and Links`

Since version 7, `Consistent Attachments and Links` can move and delete attachments with their notes by itself, and it does not need this plugin. The two work together: while this plugin is enabled, that one leaves moves and deletions to it, so nothing is handled twice.

It does so whenever this plugin is enabled, even if every behavior here is still off. Then neither plugin moves or deletes the attachments of a note. Choose which one does it:

1. **This plugin**: turn on `Should handle renames`, `Should rename attachment folder` and `Should handle deletions` in its settings.
2. **`Consistent Attachments and Links`**: turn on its own options for the attachments of a note, and disable this plugin, unless another plugin you use needs it.

Both plugins add a `Delete empty folders` command, so the command palette shows it twice. Each copy follows the settings of its own plugin, and this plugin's settings tab reminds you of the overlap. You can use either one.
