import type { PluginNoticeComponent } from '@mnaoumov/obsidian-lib/components/plugin-notice-component';
import type { App as AppOriginal } from 'obsidian';
import type { Mock } from 'vitest';

import {
  noop,
  noopAsync
} from '@mnaoumov/typescript-lib/function';
import { castTo } from '@mnaoumov/typescript-lib/object-utils';
import { ensureNonNullable } from '@mnaoumov/typescript-lib/type-guards';
import { waitForAllAsyncOperations } from '@mnaoumov/typescript-test-toolkit/async-operation-tracking';
import { strictProxy } from '@mnaoumov/typescript-test-toolkit/strict-proxy';
import { App } from 'obsidian-test-mocks/obsidian';
import {
  beforeEach,
  describe,
  expect,
  it,
  vi
} from 'vitest';

import type { PluginSettingsComponent } from './plugin-settings-component.ts';

import { FirstLoadNoticeComponent } from './first-load-notice-component.ts';

const PLUGIN_ID = 'advanced-rename-and-delete-handler';

interface AppSettingLike {
  readonly open: ReturnType<typeof vi.fn>;
  readonly openTabById: ReturnType<typeof vi.fn>;
}

// `app.setting` is the one member the notice reaches that obsidian-test-mocks does not model.
interface SettingLike {
  // eslint-disable-next-line typescript-dev-toolkit/readonly-interface-members -- The test setup replaces this mock member while staging the fixture.
  setting: AppSettingLike;
}

let app: AppOriginal;
let showNotice: Mock<PluginNoticeComponent['showNotice']>;

beforeEach(() => {
  app = App.createConfigured__().asOriginalType__();
  castTo<SettingLike>(app).setting = {
    open: vi.fn(),
    openTabById: vi.fn()
  };
  showNotice = vi.fn<PluginNoticeComponent['showNotice']>();
});

describe('FirstLoadNoticeComponent', () => {
  describe('when the first read found no data.json', () => {
    it('should say the plugin does nothing until something is turned on', async () => {
      await loadComponent(true);

      expect(showNotice).toHaveBeenCalledOnce();
      expect(noticeMessage().textContent).toContain('doing nothing yet');
      expect(showNotice).toHaveBeenCalledWith(expect.anything(), { isPermanent: true });
    });

    // A user upgrading from a version whose defaults handled renames, who never changed a setting, is the
    // reason the notice exists — so it has to speak to them, not only to a fresh install.
    it('should tell an upgrading user that rename handling used to be on', async () => {
      await loadComponent(true);

      expect(noticeMessage().textContent).toContain('rename handling used to be on');
    });

    it('should open this plugin\'s settings from its button', async () => {
      await loadComponent(true);

      ensureNonNullable(noticeMessage().querySelector('button')).click();

      const setting = castTo<SettingLike>(app).setting;
      expect(setting.open).toHaveBeenCalledOnce();
      expect(setting.openTabById).toHaveBeenCalledWith(PLUGIN_ID);
    });
  });

  describe('when the first read found a data.json', () => {
    it('should not show a notice', async () => {
      await loadComponent(false);

      expect(showNotice).not.toHaveBeenCalled();
    });
  });

  // A failed read never completes the wait. Awaiting it kept Obsidian waiting for this plugin forever.
  it('should not hold the load while the first read has not completed', () => {
    let completeFirstRead: () => void = noop;
    const component = createComponent({
      isFirstInstall: false,
      whenLoadedFromFile: () =>
        new Promise<void>((resolve) => {
          completeFirstRead = resolve;
        })
    });

    // Nothing asynchronous is left in the load itself.
    expect(component.loadWithPromises()).toBeNull();
    expect(showNotice).not.toHaveBeenCalled();

    // The test setup waits for every pending operation before the next test.
    completeFirstRead();
  });

  it('should not show a notice when the plugin is unloaded before the first read completes', async () => {
    const component = createComponent({ isFirstInstall: true, whenLoadedFromFile: () => noopAsync() });
    component.load();
    component.unload();
    // The notice is shown beside the load, not in it.
    await waitForAllAsyncOperations();

    expect(showNotice).not.toHaveBeenCalled();
  });
});

function createComponent(pluginSettingsComponent: Pick<PluginSettingsComponent, 'isFirstInstall' | 'whenLoadedFromFile'>): FirstLoadNoticeComponent {
  return new FirstLoadNoticeComponent({
    app,
    pluginId: PLUGIN_ID,
    pluginNoticeComponent: strictProxy<PluginNoticeComponent>({ showNotice }),
    pluginSettingsComponent: strictProxy<PluginSettingsComponent>(pluginSettingsComponent)
  });
}

async function loadComponent(isFirstInstall: boolean): Promise<void> {
  createComponent({ isFirstInstall, whenLoadedFromFile: () => noopAsync() }).load();
  // The notice is shown beside the load, not in it.
  await waitForAllAsyncOperations();
}

function noticeMessage(): DocumentFragment {
  return castTo<DocumentFragment>(ensureNonNullable(showNotice.mock.calls[0])[0]);
}
