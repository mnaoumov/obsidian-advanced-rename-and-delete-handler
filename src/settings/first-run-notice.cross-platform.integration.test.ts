import { evalInObsidian } from 'obsidian-integration-testing';
import {
  afterAll,
  beforeAll,
  describe,
  expect,
  it
} from 'vitest';

import type { PluginSettingsSnapshot } from './settings-snapshot.integration-helper.ts';

import {
  readPluginSettings,
  writePluginSettings
} from './settings-snapshot.integration-helper.ts';

/*
 * The first-run notice, driven end to end: a vault with no `data.json` for this plugin is told, once, that the
 * plugin does nothing until something is turned on, and one click turns on the recommended settings.
 *
 * A missing `data.json` is the state of a fresh install and of an upgrade by a user who never changed a
 * setting — the user the no-op defaults would otherwise silently switch off. The suite reproduces it the only
 * way a real vault reaches it: the file is removed and the plugin is loaded again.
 *
 * Cross-platform: the manifest declares `isDesktopOnly: false`, and a phone reaches the same state.
 */

const PLUGIN_ID = 'advanced-rename-and-delete-handler';
const NOTICE_TEXT = 'doing nothing yet';

/*
 * Under the transport's ~30s per-closure cap, not at it. The whole closure is one transport call, so what
 * matters is the SUM of what it declares: two plugin loads, the notice, one or two effects of a button and the
 * settle, for 25 500 ms at most.
 *
 * The longest of them is a plugin disable/enable round trip, which is a load of this one plugin rather than of
 * the vault, so five seconds is generous for it. There is no long step here to move to `pollInObsidian`.
 */
const WAIT_TIMEOUT_IN_MILLISECONDS = 5000;

/*
 * The notice comes beside the plugin's load, not in it, so the end of the load does not prove that none is coming.
 */
const NO_NOTICE_SETTLE_IN_MILLISECONDS = 500;

interface FirstRunProbeResult {
  readonly appliedNoticeText: string;
  readonly appliedRecord: SettingsRecord;
  readonly isNoticeShownAgainOnReload: boolean;
  readonly noticeText: string;
  readonly openedTabId: string;
  readonly undoneRecord: SettingsRecord;
}

// The one field of the `obsidian-lib:plugin-loaded` payload this suite reads.
interface PluginLoadedPayloadLike {
  readonly pluginId: string;
}

type SettingsRecord = Readonly<Record<string, unknown>>;

interface UnreadableProbeResult {
  readonly customizedText: string;
  readonly isFirstRunNoticeShown: boolean;
  readonly textAfterLoad: string;
}

const RECOMMENDED_RECORD: SettingsRecord = {
  attachmentDeletionConfirmationMode: 'always',
  shouldDeleteOnlyAttachmentsInAttachmentFolder: true,
  shouldHandleDeletions: true,
  shouldHandleRenames: true,
  shouldRenameAttachmentFolder: true,
  shouldRescueSharedAttachments: true
};

const DEFAULT_RECORD: SettingsRecord = {
  attachmentDeletionConfirmationMode: 'never',
  shouldDeleteOnlyAttachmentsInAttachmentFolder: false,
  shouldHandleDeletions: false,
  shouldHandleRenames: false,
  shouldRenameAttachmentFolder: false,
  shouldRescueSharedAttachments: false
};

let originalSettings: PluginSettingsSnapshot;

/**
 * Loads the plugin with no `data.json`, clicks one button of the first-run notice, then loads the plugin again.
 *
 * @param buttonText - The button: `Go to settings`, or `Use recommended settings`, whose changes are then undone.
 * @returns What was seen.
 */
async function runFirstRun(buttonText: 'Go to settings' | 'Use recommended settings'): Promise<FirstRunProbeResult> {
  return await evalInObsidian({
    async callback({
      app,
      buttonText: textOfButton,
      lib: { waitUntil },
      noticeText,
      pluginId,
      settleInMilliseconds,
      timeoutInMilliseconds
    }): Promise<FirstRunProbeResult> {
      const APPLIED_NOTICE_TEXT = 'These settings were changed';
      const dataPath = `${app.vault.configDir}/plugins/${pluginId}/data.json`;
      const adapter = app.vault.adapter;
      const storedText = await adapter.read(dataPath);

      function findNotice(text: string): HTMLElement | null {
        return [...document.querySelectorAll<HTMLElement>('.notice')].find((noticeEl) => noticeEl.textContent.includes(text)) ?? null;
      }

      // A click on the notice does not close it, and one that is fading out would be read as a new one.
      function removeNotices(): void {
        for (const noticeEl of document.querySelectorAll('.notice')) {
          noticeEl.remove();
        }
      }

      function clickButton(text: string, name: string): void {
        const button = [...(findNotice(text)?.querySelectorAll('button') ?? [])].find((buttonEl) => buttonEl.textContent === name);
        if (!button) {
          throw new Error(`the notice "${text}" has no "${name}" button`);
        }
        button.click();
      }

      async function readRecord(): Promise<SettingsRecord> {
        return JSON.parse(await adapter.read(dataPath)) as SettingsRecord;
      }

      async function reloadPlugin(prepare: () => Promise<void>): Promise<void> {
        let isLoaded = false;
        const eventRef = app.workspace.on('obsidian-lib:plugin-loaded', (payload: PluginLoadedPayloadLike) => {
          if (payload.pluginId === pluginId) {
            isLoaded = true;
          }
        });

        try {
          await app.plugins.disablePlugin(pluginId);
          // The harness vault may have shown this very notice at startup, for the same reason.
          removeNotices();
          await prepare();
          await app.plugins.enablePlugin(pluginId);
          await waitUntil({
            message: 'the plugin finishes loading',
            predicate: () => isLoaded,
            timeoutInMilliseconds
          });
        } finally {
          app.workspace.offref(eventRef);
        }
      }

      try {
        await reloadPlugin(async () => {
          await adapter.remove(dataPath);
        });
        await waitUntil({
          message: 'the first-run notice',
          predicate: () => findNotice(noticeText) !== null,
          timeoutInMilliseconds
        });
        const shownText = findNotice(noticeText)?.textContent ?? '';

        let appliedNoticeText = '';
        let openedTabId = '';
        clickButton(noticeText, textOfButton);
        await waitUntil({
          message: `what "${textOfButton}" does`,
          predicate: () => app.setting.activeTab !== null || findNotice(APPLIED_NOTICE_TEXT) !== null,
          timeoutInMilliseconds
        });
        const appliedRecord = await readRecord();
        if (app.setting.activeTab) {
          openedTabId = app.setting.activeTab.id;
          app.setting.close();
        } else {
          appliedNoticeText = findNotice(APPLIED_NOTICE_TEXT)?.textContent ?? '';
          clickButton(APPLIED_NOTICE_TEXT, 'Undo');
          await waitUntil({
            message: 'the undo is reported',
            predicate: () => findNotice('The earlier settings are back.') !== null,
            timeoutInMilliseconds
          });
        }
        const undoneRecord = await readRecord();

        // The file is there now, so loading again must stay quiet.
        await reloadPlugin(async () => {
          // Nothing to stage.
        });
        await sleep(settleInMilliseconds);

        return {
          appliedNoticeText,
          appliedRecord,
          isNoticeShownAgainOnReload: findNotice(noticeText) !== null,
          noticeText: shownText,
          openedTabId,
          undoneRecord
        };
      } finally {
        // Two of the settings the preset sets are not in the published API, so the suite's snapshot cannot restore them.
        await app.plugins.disablePlugin(pluginId);
        await adapter.write(dataPath, storedText);
        removeNotices();
        await app.plugins.enablePlugin(pluginId);
      }
    },
    input: {
      buttonText,
      noticeText: NOTICE_TEXT,
      pluginId: PLUGIN_ID,
      settleInMilliseconds: NO_NOTICE_SETTLE_IN_MILLISECONDS,
      timeoutInMilliseconds: WAIT_TIMEOUT_IN_MILLISECONDS
    }
  });
}

beforeAll(async () => {
  originalSettings = await readPluginSettings();
});

afterAll(async () => {
  await writePluginSettings(originalSettings);
});

describe('The first-run notice', () => {
  it('says once in a vault with no data.json that the plugin does nothing yet, and opens its settings', async () => {
    const result = await runFirstRun('Go to settings');

    expect(result.noticeText).toContain('With the recommended settings');
    expect(result.noticeText).toContain('rename handling used to be on');
    expect(result.openedTabId).toBe(PLUGIN_ID);
    expect(result.appliedRecord).toMatchObject(DEFAULT_RECORD);
    expect(result.isNoticeShownAgainOnReload).toBe(false);
  });

  // Issue #18: a new user gets a working plugin in one click, and can take it back.
  it('turns on the recommended settings in one click, and undoes them', async () => {
    const result = await runFirstRun('Use recommended settings');

    expect(result.appliedNoticeText).toContain('Should handle renames: off → on');
    expect(result.appliedNoticeText).toContain('Ask before deleting attachments: Never → Always');
    expect(result.appliedRecord).toMatchObject(RECOMMENDED_RECORD);
    expect(result.undoneRecord).toMatchObject(DEFAULT_RECORD);
    expect(result.isNoticeShownAgainOnReload).toBe(false);
  });
  /*
   * Issue #18: a `data.json` that is there but cannot be read used to be taken for a missing one, so the plugin saved
   * its defaults over it and showed this notice. The adapter fails the way Obsidian's own does for a locked file:
   * `read` and `stat` reject, while `exists` answers `false`.
   */
  it('stays quiet and leaves the file alone when data.json is there but cannot be read', async () => {
    const result = await evalInObsidian({
      async callback({
        app,
        lib: { waitUntil },
        noticeText,
        pluginId,
        settleInMilliseconds,
        timeoutInMilliseconds
      }): Promise<UnreadableProbeResult> {
        const dataPath = `${app.vault.configDir}/plugins/${pluginId}/data.json`;
        const adapter = app.vault.adapter;
        const storedText = await adapter.read(dataPath);
        const customizedText = JSON.stringify({ shouldHandleDeletions: true, shouldHandleRenames: true });
        const originalMethods = {
          exists: adapter.exists,
          read: adapter.read,
          stat: adapter.stat
        };

        function hasNotice(text: string): boolean {
          return [...document.querySelectorAll<HTMLElement>('.notice')].some((noticeEl) => noticeEl.textContent.includes(text));
        }

        function closeNotices(): void {
          for (const noticeEl of document.querySelectorAll<HTMLElement>('.notice')) {
            noticeEl.remove();
          }
        }

        function failWhenDataFile(path: string): void {
          if (path === dataPath) {
            throw new Error('EPERM: operation not permitted');
          }
        }

        await app.plugins.disablePlugin(pluginId);
        closeNotices();
        await waitUntil({
          message: 'the earlier notices are gone',
          predicate: () => !hasNotice(noticeText),
          timeoutInMilliseconds
        });

        try {
          await adapter.write(dataPath, customizedText);
          Object.assign(adapter, {
            async exists(path: string, isCaseSensitive?: boolean): Promise<boolean> {
              return path !== dataPath && await originalMethods.exists.call(adapter, path, isCaseSensitive);
            },
            async read(path: string): Promise<string> {
              failWhenDataFile(path);
              return await originalMethods.read.call(adapter, path);
            },
            async stat(path: string): ReturnType<typeof adapter.stat> {
              failWhenDataFile(path);
              return await originalMethods.stat.call(adapter, path);
            }
          });

          // The load fails on purpose, and whether Obsidian passes that on is not what this pins.
          await app.plugins.enablePlugin(pluginId).catch(() => false);
          await waitUntil({
            message: 'the notice about the unreadable settings file',
            predicate: () => hasNotice('could not be read'),
            timeoutInMilliseconds
          });
          await sleep(settleInMilliseconds);
          const isFirstRunNoticeShown = hasNotice(noticeText);
          const textAfterLoad = await originalMethods.read.call(adapter, dataPath);

          return { customizedText, isFirstRunNoticeShown, textAfterLoad };
        } finally {
          Object.assign(adapter, originalMethods);
          await app.plugins.disablePlugin(pluginId);
          await adapter.write(dataPath, storedText);
          closeNotices();
          await app.plugins.enablePlugin(pluginId);
        }
      },
      input: {
        noticeText: NOTICE_TEXT,
        pluginId: PLUGIN_ID,
        settleInMilliseconds: NO_NOTICE_SETTLE_IN_MILLISECONDS,
        timeoutInMilliseconds: WAIT_TIMEOUT_IN_MILLISECONDS
      }
    });

    expect(result.isFirstRunNoticeShown).toBe(false);
    expect(result.textAfterLoad).toBe(result.customizedText);
  });
});
