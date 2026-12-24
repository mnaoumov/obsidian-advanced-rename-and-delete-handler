import type { DataHandler } from '@mnaoumov/obsidian-lib/data-handler';
import type { PluginEventSource } from '@mnaoumov/obsidian-lib/plugin/plugin-event-source';
import type {
  SettingsRecoveryCopy,
  SettingsRecoveryStore
} from '@mnaoumov/obsidian-lib/settings-recovery';
import type {
  App as AppOriginal,
  Plugin
} from 'obsidian';
import type { Mock } from 'vitest';

import { PluginDataHandler } from '@mnaoumov/obsidian-lib/data-handler';
import {
  noop,
  noopAsync
} from '@mnaoumov/typescript-lib/function';
import { ensureNonNullable } from '@mnaoumov/typescript-lib/type-guards';
import { strictProxy } from '@mnaoumov/typescript-test-toolkit/strict-proxy';
import { App } from 'obsidian-test-mocks/obsidian';
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi
} from 'vitest';

import { PluginSettingsComponent } from './plugin-settings-component.ts';
import { PluginSettings } from './plugin-settings.ts';

interface StoredDataFile {
  readonly component: PluginSettingsComponent;
  readonly failReads: (message: string) => void;
  readonly getText: () => string;
  readonly keepCopy: Mock<SettingsRecoveryStore['keep']>;
  readonly restoreReads: () => void;
}

const DATA_PATH = '.obsidian/plugins/test-plugin/data.json';
const TIMEOUT_MESSAGE = 'File system operation timed out.';

let app: AppOriginal;
let saveData: Mock<DataHandler['saveData']>;

beforeEach(() => {
  app = App.createConfigured__().asOriginalType__();
  saveData = vi.fn<DataHandler['saveData']>(() => noopAsync());
});

function createComponent(): PluginSettingsComponent {
  return new PluginSettingsComponent({
    app,
    dataHandler: strictProxy<DataHandler>({}),
    pluginEventSource: strictProxy<PluginEventSource>({})
  });
}

/**
 * Builds the component on the library's real data handler, over a stored `data.json` whose reads can be made to fail.
 *
 * The failures copy Obsidian's own shape, which is what made them look like a missing file: `loadData` answers
 * `undefined` for any failed read, and `exists` answers `false` for every failure but the queue's timeout. An
 * `exists` that rejected for the rest would hide the defect.
 *
 * @param text - The stored text.
 * @returns The component and the controls of its file.
 */
function createWithStoredFile(text: string): StoredDataFile {
  let storedText = text;
  const keepCopy = vi.fn<SettingsRecoveryStore['keep']>(() => Promise.resolve(strictProxy<SettingsRecoveryCopy>({ id: 'copy' })));
  let failure: Error | null = null;

  async function access<T>(read: () => T): Promise<T> {
    await noopAsync();
    if (failure) {
      throw failure;
    }
    return read();
  }

  const adapter = app.vault.adapter;
  vi.spyOn(adapter, 'stat').mockImplementation(() => access(() => ({ ctime: 0, mtime: 0, size: storedText.length, type: 'file' })));
  vi.spyOn(adapter, 'read').mockImplementation(() => access(() => storedText));
  vi.spyOn(adapter, 'exists').mockImplementation(async () => {
    await noopAsync();
    if (failure?.message === TIMEOUT_MESSAGE) {
      throw failure;
    }
    return failure === null;
  });

  const plugin = strictProxy<Plugin>({
    app,
    async loadData(): Promise<unknown> {
      try {
        return JSON.parse(await adapter.read(DATA_PATH));
      } catch {
        return undefined;
      }
    },
    manifest: strictProxy<Plugin['manifest']>({
      // eslint-disable-next-line unicorn/name-replacements -- The name is Obsidian's.
      dir: '.obsidian/plugins/test-plugin',
      id: 'test-plugin',
      name: 'Test Plugin'
    }),
    async saveData(data: unknown): Promise<void> {
      await noopAsync();
      storedText = JSON.stringify(data) ?? '';
    }
  });

  return {
    component: new PluginSettingsComponent({
      app,
      dataHandler: new PluginDataHandler(plugin, { recoveryStore: strictProxy<SettingsRecoveryStore>({ keep: keepCopy }) }),
      pluginEventSource: strictProxy<PluginEventSource>({
        on: vi.fn().mockReturnValue({ asyncEventSource: { offref: vi.fn() } })
      })
    }),
    failReads(message): void {
      failure = new Error(message);
    },
    getText: () => storedText,
    keepCopy,
    restoreReads(): void {
      failure = null;
    }
  };
}

async function loadComponent(data: unknown): Promise<PluginSettingsComponent> {
  const component = new PluginSettingsComponent({
    app,
    dataHandler: strictProxy<DataHandler>({
      loadData: vi.fn<DataHandler['loadData']>().mockResolvedValue(data),
      // No device-local recovery copies: what is under test is loading and saving, not the recovery path.
      recoveryStore: null,
      saveData
    }),
    pluginEventSource: strictProxy<PluginEventSource>({
      on: vi.fn().mockReturnValue({ asyncEventSource: { offref: vi.fn() } })
    })
  });
  await component.loadWithPromises();
  return component;
}

describe('PluginSettingsComponent', () => {
  it('should create default settings from the PluginSettings class', () => {
    const settings = createComponent().defaultSettings;

    expect(settings.shouldHandleRenames).toBe(false);
    expect(settings.treatAsAttachmentExtensions).toEqual(['.excalidraw.md', 'property:excalidraw-plugin']);
  });

  describe('the recommended preset', () => {
    it('should turn on the handling, with deletions asking first and keeping to the attachment folder', async () => {
      const component = await loadComponent({});

      await component.applyPreset(ensureNonNullable(component.getPresets()[0]));

      expect(component.getPresets()).toHaveLength(1);
      expect(component.settings).toMatchObject({
        attachmentDeletionConfirmationMode: 'always',
        shouldDeleteOnlyAttachmentsInAttachmentFolder: true,
        shouldHandleDeletions: true,
        shouldHandleRenames: true,
        shouldRenameAttachmentFolder: true,
        shouldRescueSharedAttachments: true
      });
    });

    it('should leave a setting it does not name alone', async () => {
      const component = await loadComponent({ rescueAttachmentUsedByMultipleNotesMode: 'skip' });

      await component.applyPreset(ensureNonNullable(component.getPresets()[0]));

      expect(component.settings.rescueAttachmentUsedByMultipleNotesMode).toBe('skip');
    });

    // The list is what the user agrees to, so it has to use the words of the settings tab.
    it('should list its changes in the words of the settings tab', async () => {
      const component = await loadComponent({});

      const changes = component.getPresetChanges(ensureNonNullable(component.getPresets()[0]));

      expect(changes.map(({ name, newValueText, oldValueText }) => [name, oldValueText, newValueText])).toEqual(expect.arrayContaining([
        ['Ask before deleting attachments', 'Never', 'Always'],
        ['Should delete only attachments in the attachment folder', 'off', 'on'],
        ['Should handle renames', 'off', 'on']
      ]));
    });
  });

  // The first-run notice relies on this to show once, and nothing else in the plugin writes a missing file.
  it('should leave a complete data.json behind when the first load finds none', async () => {
    await loadComponent(null);

    expect(saveData).toHaveBeenCalledOnce();
    expect(saveData).toHaveBeenCalledWith(expect.objectContaining({ shouldHandleRenames: false }));
  });

  // The first-run notice shows on this flag, so a file that is there but could not be read must not raise it.
  describe('isFirstInstall', () => {
    it('should be true when the first read finds no data.json', async () => {
      const component = await loadComponent(null);

      expect(component.isFirstInstall).toBe(true);
    });

    it('should be false when the first read finds settings', async () => {
      const component = await loadComponent({ shouldHandleRenames: true });

      expect(component.isFirstInstall).toBe(false);
      expect(component.settings.shouldHandleRenames).toBe(true);
    });
  });

  // Issue #18: a `data.json` that could not be read was taken for a missing one, and the defaults were saved over it.
  describe.each([TIMEOUT_MESSAGE, 'EBUSY: resource busy or locked'])('when every read of data.json fails with "%s"', (message) => {
    const CUSTOMIZED_TEXT = JSON.stringify({ shouldHandleDeletions: true, shouldHandleRenames: true });

    beforeEach(() => {
      vi.spyOn(console, 'error').mockImplementation(noop);
      vi.useFakeTimers();
    });

    afterEach(() => {
      vi.useRealTimers();
      vi.restoreAllMocks();
    });

    it('should leave the stored settings alone on the initial load, and refuse a later save', async () => {
      const file = createWithStoredFile(CUSTOMIZED_TEXT);
      file.failReads(message);

      const loadResultPromise = Promise.allSettled([file.component.loadWithPromises()]);
      await vi.runAllTimersAsync();
      const [loadResult] = await loadResultPromise;
      file.restoreReads();

      expect(file.getText()).toBe(CUSTOMIZED_TEXT);
      expect(loadResult.status).toBe('rejected');
      expect(file.component.isFirstInstall).toBe(false);

      // Memory holds nothing but defaults now, so a save would lose the stored settings just the same.
      await expect(file.component.setLibraryRecordValue('key', 1)).rejects.toThrow('never loaded');
      expect(file.getText()).toBe(CUSTOMIZED_TEXT);
    });

    it('should keep the settings across a reload, and in the save after it', async () => {
      const file = createWithStoredFile(CUSTOMIZED_TEXT);
      await file.component.loadWithPromises();
      const textAfterLoad = file.getText();
      file.failReads(message);

      // Settled either way: what matters is what the file and the memory hold afterwards.
      const reloadResultPromise = Promise.allSettled([file.component.onExternalSettingsChange()]);
      await vi.runAllTimersAsync();
      await reloadResultPromise;
      file.restoreReads();

      expect(file.getText()).toBe(textAfterLoad);

      await file.component.setLibraryRecordValue('key', 1);
      expect(JSON.parse(file.getText())).toMatchObject({ shouldHandleDeletions: true, shouldHandleRenames: true });
      expect(file.component.settings.shouldHandleRenames).toBe(true);
      // The save went over a file whose last read failed, so what it held was kept first.
      expect(file.keepCopy).toHaveBeenLastCalledWith(expect.objectContaining({ rawText: textAfterLoad }));
    });
  });

  describe('path list validation', () => {
    it('should name an include or exclude entry that is not a valid regular expression', async () => {
      const component = await loadComponent({});
      const settings = new PluginSettings();
      settings.excludePaths = ['/(unclosed/'];
      settings.includePaths = ['/[/'];

      const result = await component.validate(settings);

      expect(result.excludePaths).toContain('/(unclosed/');
      expect(result.includePaths).toContain('/[/');
    });

    it('should accept plain paths, globs and regular expressions with flags', async () => {
      const component = await loadComponent({});
      const settings = new PluginSettings();
      settings.excludePaths = ['Archive', '*.pdf', 'tmp*/', String.raw`/\.locked$/i`];

      expect(await component.validate(settings)).toEqual({});
    });
  });

  describe('shouldDeleteEmptyNoteFolders on a record from before it existed', () => {
    // Such a record also deleted the folder a deleted note left empty, so upgrading must not stop that.
    it('should load as true when the record already deletes empty folders', async () => {
      const component = await loadComponent({ emptyFolderBehavior: 'Delete' });

      expect(component.settings.shouldDeleteEmptyNoteFolders).toBe(true);
    });

    it('should load as false when the record keeps empty folders', async () => {
      const component = await loadComponent({ emptyFolderBehavior: 'Keep' });

      expect(component.settings.shouldDeleteEmptyNoteFolders).toBe(false);
    });

    it('should load as false when the record names no empty folder behavior', async () => {
      const component = await loadComponent({ shouldHandleRenames: true });

      expect(component.settings.shouldDeleteEmptyNoteFolders).toBe(false);
    });

    it('should keep the value a record already holds', async () => {
      const component = await loadComponent({ emptyFolderBehavior: 'DeleteWithEmptyParents', shouldDeleteEmptyNoteFolders: false });

      expect(component.settings.shouldDeleteEmptyNoteFolders).toBe(false);
    });
  });

  describe('isNoteEx', () => {
    it('should report a markdown file as a note', () => {
      expect(createComponent().isNoteEx('note.md')).toBe(true);
    });

    it('should reject a non-note file', () => {
      expect(createComponent().isNoteEx('image.png')).toBe(false);
    });

    it('should reject a null path', () => {
      expect(createComponent().isNoteEx(null)).toBe(false);
    });

    it('should reject a note whose extension is configured as an attachment', () => {
      /*
       * `.excalidraw.md` is a note by extension and a drawing by intent. Rejecting it is the whole reason
       * this method exists rather than calling the library's `isNote` directly.
       */
      expect(createComponent().isNoteEx('drawing.excalidraw.md')).toBe(false);
    });

    it('should reject a plain markdown drawing marked by its excalidraw-plugin property', async () => {
      await app.vault.create('drawing.md', '');
      vi.spyOn(app.metadataCache, 'getFileCache').mockReturnValue({ frontmatter: { 'excalidraw-plugin': 'parsed' } });

      expect(createComponent().isNoteEx('drawing.md')).toBe(false);
    });
  });

  describe('isTreatedAsAttachment', () => {
    it('should match an extension entry', () => {
      expect(createComponent().isTreatedAsAttachment('drawing.excalidraw.md')).toBe(true);
    });

    it('should match a property entry against the cached frontmatter', async () => {
      await app.vault.create('drawing.md', '');
      vi.spyOn(app.metadataCache, 'getFileCache').mockReturnValue({ frontmatter: { 'excalidraw-plugin': 'parsed' } });

      expect(createComponent().isTreatedAsAttachment('drawing.md')).toBe(true);
    });

    it('should leave a markdown file without the property a note', async () => {
      await app.vault.create('note.md', '');
      vi.spyOn(app.metadataCache, 'getFileCache').mockReturnValue({ frontmatter: { tags: ['a'] } });

      expect(createComponent().isTreatedAsAttachment('note.md')).toBe(false);
    });

    // The cold-cache answer: a drawing Obsidian has not indexed yet stays a note, the side that moves less.
    it('should leave a markdown file the cache has not read yet a note', async () => {
      await app.vault.create('drawing.md', '');
      vi.spyOn(app.metadataCache, 'getFileCache').mockReturnValue(null);

      expect(createComponent().isTreatedAsAttachment('drawing.md')).toBe(false);
    });

    it('should honour a property entry with a value', async () => {
      await app.vault.create('drawing.md', '');
      vi.spyOn(app.metadataCache, 'getFileCache').mockReturnValue({ frontmatter: { 'excalidraw-plugin': 'raw' } });
      const component = await loadComponent({ treatAsAttachmentExtensions: ['property:excalidraw-plugin=parsed'] });

      expect(component.isTreatedAsAttachment('drawing.md')).toBe(false);
    });
  });
});
