import type { PluginGateComponent } from '@mnaoumov/obsidian-lib/components/plugin-gate-component';
import type { PluginSettingsTabBaseConstructorParams } from '@mnaoumov/obsidian-lib/plugin/plugin-settings-tab';
import type { SettingDefinitionItem } from 'obsidian';

import { appendCodeBlock } from '@mnaoumov/obsidian-lib/html-element';
import { PluginSettingsTabBase } from '@mnaoumov/obsidian-lib/plugin/plugin-settings-tab';

import type { PluginDependentsComponent } from '../plugin-api/plugin-dependents-component.ts';
import type { PluginSettings } from './plugin-settings.ts';

import { EmptyFolderBehavior } from '../rename-delete-handler/rename-delete-handler-component.ts';
import {
  ATTACHMENT_DELETION_CONFIRMATION_MODE_LABELS,
  AttachmentDeletionConfirmationMode,
  RescueAttachmentUsedByMultipleNotesMode
} from './plugin-settings.ts';

interface PluginSettingsTabConstructorParams extends PluginSettingsTabBaseConstructorParams<PluginSettings> {
  /**
   * Reaches the plugin's gate, ON DEMAND.
   *
   * A function rather than the component itself, because there is no component to hand over yet when this
   * tab is built: the base assigns `pluginGateComponent` only after the gate has loaded, and the gate loads
   * the feature surface — `onloadImpl`, where this tab is constructed — as it loads. Reading it eagerly
   * therefore throws. By the time a row renders, the assignment has long since happened.
   *
   * @returns The plugin gate component.
   */
  readonly getPluginGateComponent: (this: void) => PluginGateComponent;

  /**
   * The plugins that declare this one as a dependency, listed at the top of the tab.
   */
  readonly pluginDependentsComponent: PluginDependentsComponent;
}

export class PluginSettingsTab extends PluginSettingsTabBase<PluginSettings> {
  private readonly getPluginGateComponent: (this: void) => PluginGateComponent;
  private readonly pluginDependentsComponent: PluginDependentsComponent;

  public constructor(params: PluginSettingsTabConstructorParams) {
    super(params);
    this.getPluginGateComponent = params.getPluginGateComponent;
    this.pluginDependentsComponent = params.pluginDependentsComponent;
  }

  /**
   * Groups the rows by the event they answer to, rather than listing twelve toggles flat.
   *
   * Each group leads with the switch that turns its behavior on, so the rows under it read as its details.
   * For deletions that is the whole story — everything below `Should handle deletions` is dead while it is
   * off. Renames are looser: `Should handle renames` governs the link update, while moving and renaming the
   * attachments are switches of their own, because moving a note's attachments with it is useful whoever
   * updates the links. `Scope` is last because it narrows both of the groups above it.
   *
   * `Quick setup` comes first, because a user whose install does nothing yet needs it before any single switch.
   *
   * The plugins depending on this one come next, when there are any: they are the answer to "why is
   * this plugin in my vault", which is the question a user has when they open this tab wondering whether to
   * remove it.
   *
   * The order within each group is unchanged from the flat tab, and matches the demo vault's own
   * progression: renaming, then deleting, then what counts as a note and how to limit the plugin.
   *
   * @returns The setting definitions.
   */
  protected override getSettingDefinitionItems(): SettingDefinitionItem[] {
    return [
      // The overlap banner has to travel as a ROW: Obsidian renders the declarative definitions and never
      // calls `display()` once `getSettingDefinitions()` is non-empty, so there is no container to write
      // into otherwise. The row body is emptied first, leaving the Setting element as a bare host for the
      // banner. The row exists only while a warning conflict holds, since the library renders nothing
      // otherwise and an empty row is still a divider and a block of padding.
      this.settingEx({
        name: '',
        render: (setting) => {
          setting.settingEl.empty();
          this.getPluginGateComponent().renderConflictWarningBanner(setting.settingEl);
        },
        searchable: false,
        visible: () => this.getPluginGateComponent().hasActiveWarningConflicts()
      }),
      this.quickSetupEx(),
      this.settingGroupEx({
        heading: 'Plugins that depend on this one',
        items: [
          this.settingEx({
            desc: 'These enabled plugins declare this one as a dependency. Disabling or uninstalling it stops them until it is back. Select one to open its settings.',
            name: 'Required by',
            render: (setting) => {
              for (const dependent of this.pluginDependentsComponent.getDependents()) {
                setting.addButton((button) => {
                  button
                    .setButtonText(`${dependent.pluginName} ${dependent.pluginVersion}`)
                    .onClick(() => {
                      this.app.setting.openTabById(dependent.pluginId);
                    });
                });
              }
            }
          })
        ],
        // A predicate rather than a fixed value: this builder runs when the tab is registered, before any
        // dependent has loaded, while the predicate is evaluated each time the tab is shown.
        visible: () => this.pluginDependentsComponent.getDependents().length > 0
      }),
      this.settingGroupEx({
        heading: 'Renames and moves',
        items: [
          this.settingEx({
            desc: createFragment((f) => {
              f.appendText('Whether to handle renames and moves at all.');
              f.createEl('br');
              f.appendText('When enabled, this plugin updates the links pointing at a renamed or moved file, replacing Obsidian\'s own link update.');
              f.createEl('br');
              f.appendText('When disabled, Obsidian updates the links on its own, and file name aliases are left as they are. Moving and renaming attachments are separate switches below, and work either way.');
              f.createEl('br');
              f.appendText('Off by default, like everything else here: installing this plugin changes nothing until you turn something on.');
            }),
            name: 'Should handle renames',
            render: (setting) => {
              setting.addToggle((toggle) => {
                this.bind({
                  propertyName: 'shouldHandleRenames',
                  valueComponent: toggle
                });
              });
            }
          }),
          this.settingEx({
            desc: 'Whether renaming a note also rewrites the display text of the links that pointed at its old name.',
            name: 'Should update file name aliases',
            render: (setting) => {
              setting.addToggle((toggle) => {
                this.bind({
                  propertyName: 'shouldUpdateFileNameAliases',
                  valueComponent: toggle
                });
              });
            }
          }),
          this.settingEx({
            desc: 'Whether renaming a note also renames or moves its attachment folder alongside it.',
            name: 'Should rename attachment folder',
            render: (setting) => {
              setting.addToggle((toggle) => {
                this.bind({
                  propertyName: 'shouldRenameAttachmentFolder',
                  valueComponent: toggle
                });
              });
            }
          }),
          this.settingEx({
            desc: 'Whether renaming a note also renames the attachment files that travel with it, so their names keep matching the note.',
            name: 'Should rename attachment files',
            render: (setting) => {
              setting.addToggle((toggle) => {
                this.bind({
                  propertyName: 'shouldRenameAttachmentFiles',
                  valueComponent: toggle
                });
              });
            }
          }),
          this.settingEx({
            desc: createFragment((f) => {
              f.appendText('Whether an attachment that collides with an existing file at the destination replaces it.');
              f.createEl('br');
              f.appendText('⚠️ This deletes the file already at the destination. When disabled, the moved attachment is renamed instead.');
            }),
            name: 'Should delete conflicting attachments',
            render: (setting) => {
              setting.addToggle((toggle) => {
                this.bind({
                  propertyName: 'shouldDeleteConflictingAttachments',
                  valueComponent: toggle
                });
              });
            }
          }),
          this.settingEx({
            desc: createFragment((f) => {
              f.appendText('Whether a rename or move that updated links ends with a notice saying how many links in how many files.');
              f.createEl('br');
              f.appendText('When disabled, a successful rename shows nothing. Warnings and errors still show.');
            }),
            name: 'Should show link update notice',
            render: (setting) => {
              setting.addToggle((toggle) => {
                this.bind({
                  propertyName: 'shouldShowLinkUpdateNotice',
                  valueComponent: toggle
                });
              });
            }
          }),
          this.settingEx({
            desc: createFragment((f) => {
              f.appendText('Whether a rename or move also rewrites the HTML paths it broke, such as ');
              appendCodeBlock(f, '<img src="assets/photo.png">');
              f.appendText('. Obsidian finds the file behind such a path but never updates it.');
              f.createEl('br');
              f.appendText('Works whether or not this plugin handles renames. The first rename after turning it on reads every note once.');
            }),
            name: 'Should update HTML links',
            render: (setting) => {
              setting.addToggle((toggle) => {
                this.bind({
                  propertyName: 'shouldUpdateHtmlLinks',
                  valueComponent: toggle
                });
              });
            }
          }),
          this.settingEx({
            desc: createFragment((f) => {
              f.appendText('Whether a rename or move also rewrites the paths and names it broke inside Bases, such as ');
              appendCodeBlock(f, 'file.inFolder("Projects")');
              f.appendText(' or ');
              appendCodeBlock(f, 'link("Plan")');
              f.appendText(', in a base file or a base code block. Obsidian never updates them, so the base comes back empty.');
              f.createEl('br');
              f.appendText('A file named by its bare name is left alone when another file still has that name.');
            }),
            name: 'Should update references inside Bases',
            render: (setting) => {
              setting.addToggle((toggle) => {
                this.bind({
                  propertyName: 'shouldUpdateBasesReferences',
                  valueComponent: toggle
                });
              });
            }
          }),
          this.settingEx({
            desc: createFragment((f) => {
              f.appendText('Whether a rename or move also rewrites a plain-text path held in properties (frontmatter), such as ');
              appendCodeBlock(f, 'source: sources/meeting.md');
              f.appendText('. Obsidian updates only the links in properties, not bare paths.');
              f.createEl('br');
              f.appendText('Only a value equal to the old path, extension included, is rewritten.');
            }),
            name: 'Should update plain paths in properties',
            render: (setting) => {
              setting.addToggle((toggle) => {
                this.bind({
                  propertyName: 'shouldUpdateFrontmatterPaths',
                  valueComponent: toggle
                });
              });
            }
          }),
          this.settingEx({
            desc: createFragment((f) => {
              f.appendText('Whether a rename or move that leaves its old path in the settings of Obsidian or another plugin, such as a templates folder, ends with a notice naming each setting.');
              f.createEl('br');
              f.appendText('Nothing is changed for you: a plugin keeps its settings in memory and would overwrite a fix made under it.');
            }),
            name: 'Should warn about paths in settings',
            render: (setting) => {
              setting.addToggle((toggle) => {
                this.bind({
                  propertyName: 'shouldWarnAboutPathsInSettings',
                  valueComponent: toggle
                });
              });
            }
          })
        ]
      }),
      this.settingGroupEx({
        heading: 'Deletions',
        items: [
          this.settingEx({
            desc: createFragment((f) => {
              f.appendText('Whether deleting a note also deletes the attachments only that note referenced.');
              f.createEl('br');
              f.appendText('⚠️ An attachment still referenced by another note is never deleted, but everything else the note owned is.');
              f.createEl('br');
              f.appendText('Only a note you delete in Obsidian on this device counts. A deletion that a sync or another plugin makes deletes nothing else.');
            }),
            name: 'Should handle deletions',
            render: (setting) => {
              setting.addToggle((toggle) => {
                this.bind({
                  propertyName: 'shouldHandleDeletions',
                  valueComponent: toggle
                });
              });
            }
          }),
          this.settingEx({
            desc: createFragment((f) => {
              f.appendText('Whether deleting a note deletes only the files it referenced that lie inside its attachment folder.');
              f.createEl('br');
              f.appendText('When enabled, a script, font, drawing library or other standalone file elsewhere in the vault stays, even when the deleted note was the only one referencing it. When the attachment folder is the vault root, only the files directly in the root count.');
            }),
            name: 'Should delete only attachments in the attachment folder',
            render: (setting) => {
              setting.addToggle((toggle) => {
                this.bind({
                  propertyName: 'shouldDeleteOnlyAttachmentsInAttachmentFolder',
                  valueComponent: toggle
                });
              });
            }
          }),
          this.settingEx({
            desc: createFragment((f) => {
              f.appendText('Whether deleting a note asks before it deletes the files only that note referenced.');
              f.createEl('br');
              f.appendText('Always asks whenever at least one file would be deleted. When more than the threshold asks only when the deletion would delete more files than the threshold below. Never deletes them without asking.');
              f.createEl('br');
              f.appendText('The dialog lists every file with a toggle, so you can keep any of them. Keep all, or closing the dialog, deletes none.');
            }),
            name: 'Ask before deleting attachments',
            render: (setting) => {
              setting.addDropdown((dropdown) => {
                dropdown.addOptions(ATTACHMENT_DELETION_CONFIRMATION_MODE_LABELS);
                this.bind({
                  propertyName: 'attachmentDeletionConfirmationMode',
                  valueComponent: dropdown
                });
              });
            }
          }),
          this.settingEx({
            desc: 'How many files deleting a note may delete without asking, when the row above asks only above the threshold.',
            disabled: () => this.pluginSettingsComponent.settings.attachmentDeletionConfirmationMode !== AttachmentDeletionConfirmationMode.WhenMoreThanThreshold,
            name: 'Attachment deletion threshold',
            render: (setting) => {
              setting.addNumber((numberComponent) => {
                this.bind({
                  propertyName: 'attachmentDeletionConfirmationThreshold',
                  valueComponent: numberComponent
                });
              });
            }
          }),
          this.settingEx({
            desc: createFragment((f) => {
              f.appendText('Whether deleting a note ends with a notice naming the attachments deleted with it.');
              f.createEl('br');
              f.appendText('With the notice off, the ');
              appendCodeBlock(f, 'Show recently deleted attachments');
              f.appendText(' command still lists them.');
            }),
            name: 'Should show attachment deletion notice',
            render: (setting) => {
              setting.addToggle((toggle) => {
                this.bind({
                  propertyName: 'shouldShowAttachmentDeletionNotice',
                  valueComponent: toggle
                });
              });
            }
          }),
          this.settingEx({
            desc: createFragment((f) => {
              f.appendText('Whether an attachment that survives a deletion, because another note still references it, is moved into that note\'s attachment folder.');
              f.createEl('br');
              f.appendText('When disabled, the attachment stays where the deleted note had put it.');
            }),
            name: 'Should rescue shared attachments',
            render: (setting) => {
              setting.addToggle((toggle) => {
                this.bind({
                  propertyName: 'shouldRescueSharedAttachments',
                  valueComponent: toggle
                });
              });
            }
          }),
          this.settingEx({
            desc: createFragment((f) => {
              f.appendText('Which note adopts an attachment several notes reference, highest priority first.');
              f.createEl('br');
              f.appendText('Insert each entry on a new line. An entry is an extension such as ');
              appendCodeBlock(f, '.md');
              f.appendText(', a ');
              appendCodeBlock(f, 'property:name=value');
              f.appendText(' match, or a ');
              appendCodeBlock(f, '/regular expression/');
              f.appendText('.');
              f.createEl('br');
              f.appendText('If the setting is empty, or two notes tie, the list settles nothing and the row below decides what happens.');
            }),
            name: 'Note priorities',
            render: (setting) => {
              setting.addMultipleText((multipleText) => {
                this.bind({
                  propertyName: 'notePriorities',
                  valueComponent: multipleText
                });
              });
            }
          }),
          this.settingEx({
            desc: createFragment((f) => {
              f.appendText('What to do when the priority list above settles nothing — it is empty, nothing in it matches, or two notes tie.');
              f.createEl('br');
              f.appendText('Ask shows the notes keeping the attachment alive, says why the list did not decide, and moves the attachment into whichever one you pick.');
              f.createEl('br');
              f.appendText('Leave it in place keeps the attachment, and the folder holding it, exactly where they are.');
            }),
            name: 'When several notes could adopt the attachment',
            render: (setting) => {
              setting.addDropdown((dropdown) => {
                dropdown.addOptions({
                  [RescueAttachmentUsedByMultipleNotesMode.Prompt]: 'Ask which note adopts it',
                  [RescueAttachmentUsedByMultipleNotesMode.Skip]: 'Leave it in place'
                });
                this.bind({
                  propertyName: 'rescueAttachmentUsedByMultipleNotesMode',
                  valueComponent: dropdown
                });
              });
            }
          })
        ]
      }),
      this.settingGroupEx({
        heading: 'Empty folders',
        items: [
          this.settingEx({
            desc: createFragment((f) => {
              f.appendText('What to do with an attachment folder that a move or a deletion has left empty, such as the old attachment folder of a moved note.');
              f.createEl('br');
              appendCodeBlock(f, 'Delete with empty parents');
              f.appendText(' also deletes every folder above it that is left empty.');
            }),
            name: 'Empty folder behavior',
            render: (setting) => {
              setting.addDropdown((dropdown) => {
                dropdown.addOptions({
                  /* eslint-disable perfectionist/sort-objects -- Need to keep enum order. */
                  [EmptyFolderBehavior.Keep]: 'Keep',
                  [EmptyFolderBehavior.Delete]: 'Delete',
                  [EmptyFolderBehavior.DeleteWithEmptyParents]: 'Delete with empty parents'
                  /* eslint-enable perfectionist/sort-objects -- Need to keep enum order. */
                });
                this.bind({
                  propertyName: 'emptyFolderBehavior',
                  valueComponent: dropdown
                });
              });
            }
          }),
          this.settingEx({
            desc: createFragment((f) => {
              f.appendText('Whether the folder a deleted note leaves empty is deleted too, the way ');
              appendCodeBlock(f, 'Empty folder behavior');
              f.appendText(' says.');
              f.createEl('br');
              f.appendText('When disabled, only the attachment folders a deletion leaves empty are deleted, and the note\'s own folder stays.');
            }),
            name: 'Should delete empty note folders',
            render: (setting) => {
              setting.addToggle((toggle) => {
                this.bind({
                  propertyName: 'shouldDeleteEmptyNoteFolders',
                  valueComponent: toggle
                });
              });
            }
          })
        ]
      }),
      this.settingGroupEx({
        heading: 'Scope',
        items: [
          this.settingEx({
            desc: createFragment((f) => {
              f.appendText('Files matching these entries are attachments even though their extension says otherwise.');
              f.createEl('br');
              f.appendText('Insert each entry on a new line. An entry is an extension such as ');
              appendCodeBlock(f, '.excalidraw.md');
              f.appendText(', or a ');
              appendCodeBlock(f, 'property:name');
              f.appendText(' or ');
              appendCodeBlock(f, 'property:name=value');
              f.appendText(' property match such as ');
              appendCodeBlock(f, 'property:excalidraw-plugin');
              f.appendText(', which is how ');
              appendCodeBlock(f, 'Excalidraw');
              f.appendText(' marks a drawing stored as markdown.');
              f.createEl('br');
              f.appendText('A property entry matches a markdown file only once Obsidian has indexed it.');
            }),
            name: 'Treat as attachment extensions',
            render: (setting) => {
              setting.addMultipleText((multipleText) => {
                this.bind({
                  propertyName: 'treatAsAttachmentExtensions',
                  valueComponent: multipleText
                });
              });
            }
          }),
          this.settingEx({
            desc: createFragment((f) => {
              f.appendText('Handle only the following paths.');
              f.createEl('br');
              f.appendText('Insert each entry on a new line. An entry is a path from the vault root such as ');
              appendCodeBlock(f, 'Archive/Old');
              f.appendText(', a glob such as ');
              appendCodeBlock(f, '*.pdf');
              f.appendText(' or ');
              appendCodeBlock(f, 'Attachments/**/*.pdf');
              f.appendText(', or a ');
              appendCodeBlock(f, '/regular expression/flags');
              f.appendText('.');
              f.createEl('br');
              f.appendText('A glob without ');
              appendCodeBlock(f, '/');
              f.appendText(' matches a name at any depth, and one ending in ');
              appendCodeBlock(f, '/');
              f.appendText(' matches folders only. Every entry matches case-insensitively; escape ');
              appendCodeBlock(f, '*');
              f.appendText(', ');
              appendCodeBlock(f, '?');
              f.appendText(' or ');
              appendCodeBlock(f, '[');
              f.appendText(' with ');
              appendCodeBlock(f, '\\');
              f.appendText(' to match it literally.');
              f.createEl('br');
              f.appendText('If the setting is empty, the whole vault is handled.');
            }),
            name: 'Include paths',
            render: (setting) => {
              setting.addMultipleText((multipleText) => {
                this.bind({
                  propertyName: 'includePaths',
                  valueComponent: multipleText
                });
              });
            }
          }),
          this.settingEx({
            desc: createFragment((f) => {
              f.appendText('Leave the following paths alone.');
              f.createEl('br');
              f.appendText('Insert each entry on a new line. An entry is a path from the vault root such as ');
              appendCodeBlock(f, 'Archive/Old');
              f.appendText(', a glob such as ');
              appendCodeBlock(f, '*.pdf');
              f.appendText(' or ');
              appendCodeBlock(f, 'Attachments/**/*.pdf');
              f.appendText(', or a ');
              appendCodeBlock(f, '/regular expression/flags');
              f.appendText('.');
              f.createEl('br');
              f.appendText('A glob without ');
              appendCodeBlock(f, '/');
              f.appendText(' matches a name at any depth, and one ending in ');
              appendCodeBlock(f, '/');
              f.appendText(' matches folders only. Every entry matches case-insensitively; escape ');
              appendCodeBlock(f, '*');
              f.appendText(', ');
              appendCodeBlock(f, '?');
              f.appendText(' or ');
              appendCodeBlock(f, '[');
              f.appendText(' with ');
              appendCodeBlock(f, '\\');
              f.appendText(' to match it literally.');
              f.createEl('br');
              f.appendText('If the setting is empty, no paths are excluded.');
            }),
            name: 'Exclude paths',
            render: (setting) => {
              setting.addMultipleText((multipleText) => {
                this.bind({
                  propertyName: 'excludePaths',
                  valueComponent: multipleText
                });
              });
            }
          })
        ]
      })
    ];
  }
}
