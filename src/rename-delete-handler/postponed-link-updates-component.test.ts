import type { PluginNoticeComponent } from '@mnaoumov/obsidian-lib/components/plugin-notice-component';
import type { NoticeButton } from '@mnaoumov/obsidian-lib/notice-buttons';
import type { Mock } from 'vitest';

import { FILE_SYSTEM_TIMEOUT_MESSAGE } from '@mnaoumov/obsidian-lib/file-system-timeout';
import { invokeAsyncSafely } from '@mnaoumov/typescript-lib/async';
import { noop } from '@mnaoumov/typescript-lib/function';
import { castTo } from '@mnaoumov/typescript-lib/object-utils';
import { ensureNonNullable } from '@mnaoumov/typescript-lib/type-guards';
import { strictProxy } from '@mnaoumov/typescript-test-toolkit/strict-proxy';
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi
} from 'vitest';

import type {
  UnfinishedRenamesComponent,
  UnfinishedRenamesHold
} from '../interrupted-renames/unfinished-renames-component.ts';
import type { PostponedLinkUpdate } from './postponed-link-updates-component.ts';

import {
  MAX_LISTED_NOTES,
  MAX_POSTPONED_LINK_UPDATE_DELAY_IN_MILLISECONDS,
  POSTPONED_LINK_UPDATE_DELAY_IN_MILLISECONDS,
  PostponedLinkUpdatesComponent
} from './postponed-link-updates-component.ts';

interface Deferred<T> {
  readonly promise: Promise<T>;
  readonly resolve: (value: T) => void;
}

interface UpdateMock extends PostponedLinkUpdate {
  readonly dispose: Mock<PostponedLinkUpdate['dispose']>;
  readonly update: Mock<PostponedLinkUpdate['update']>;
}

let component: PostponedLinkUpdatesComponent;
let hold: Mock<UnfinishedRenamesComponent['hold']>;
let releaseHold: Mock<UnfinishedRenamesHold['release']>;
let showNotice: Mock<PluginNoticeComponent['showNotice']>;

/**
 * Creates a promise that is resolved from outside.
 *
 * @returns The promise and the function that resolves it.
 */
function createDeferred<T>(): Deferred<T> {
  let resolvePromise: (value: T) => void = noop;
  const promise = new Promise<T>((resolve) => {
    resolvePromise = resolve;
  });
  return { promise, resolve: resolvePromise };
}

function createUpdate(notePath: string): UpdateMock {
  return {
    dispose: vi.fn<PostponedLinkUpdate['dispose']>(),
    getNotePath: () => notePath,
    update: vi.fn<PostponedLinkUpdate['update']>().mockResolvedValue(undefined)
  };
}

function lastButton(): NoticeButton {
  return ensureNonNullable(ensureNonNullable(showNotice.mock.lastCall)[1]?.buttons?.[0]);
}

function lastNotice(): DocumentFragment {
  return castTo<DocumentFragment>(ensureNonNullable(showNotice.mock.lastCall)[0]);
}

function pressButton(button: NoticeButton): void {
  invokeAsyncSafely(async () => {
    await button.onClick();
  });
}

function timeout(): Error {
  return new Error(FILE_SYSTEM_TIMEOUT_MESSAGE);
}

beforeEach(() => {
  vi.useFakeTimers();
  showNotice = vi.fn<PluginNoticeComponent['showNotice']>();
  releaseHold = vi.fn<UnfinishedRenamesHold['release']>();
  hold = vi.fn<UnfinishedRenamesComponent['hold']>(() => ({ release: releaseHold }));
  component = new PostponedLinkUpdatesComponent({
    pluginNoticeComponent: strictProxy<PluginNoticeComponent>({ showNotice }),
    unfinishedRenamesComponent: strictProxy<UnfinishedRenamesComponent>({ hold })
  });
  component.load();
});

afterEach(() => {
  component.unload();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('PostponedLinkUpdatesComponent', () => {
  it('should do nothing for no updates', () => {
    component.postpone([]);

    expect(showNotice).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('should name each waiting note once in a notice that stays', () => {
    component.postpone([createUpdate('alpha.md')]);
    component.postpone([createUpdate('alpha.md'), createUpdate('bravo.md')]);

    expect(showNotice).toHaveBeenLastCalledWith(expect.anything(), { buttons: [expect.objectContaining({ shouldHideNotice: false, text: 'Try now' })], isPermanent: true });
    // The notice puts each name on a line of its own, and the text of the lines runs together.
    expect(lastNotice().textContent).toContain(['alpha.md', 'bravo.md'].join(''));
  });

  it('should count the notes past the listed ones', () => {
    component.postpone(Array.from({ length: MAX_LISTED_NOTES + 2 }, (_value, index) => createUpdate(`note-${String(index)}.md`)));

    expect(lastNotice().textContent).toContain('…and 2 more.');
  });

  it('should update the links later and say so', async () => {
    const update = createUpdate('alpha.md');
    component.postpone([update]);
    expect(update.update).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(POSTPONED_LINK_UPDATE_DELAY_IN_MILLISECONDS);

    expect(update.update).toHaveBeenCalledOnce();
    expect(update.dispose).toHaveBeenCalledOnce();
    expect(showNotice).toHaveBeenLastCalledWith('The postponed link updates went through in 1 note.');

    await vi.advanceTimersByTimeAsync(2 * POSTPONED_LINK_UPDATE_DELAY_IN_MILLISECONDS);
    expect(update.update).toHaveBeenCalledOnce();
  });

  it('should wait twice as long after each try that times out, up to the longest wait', async () => {
    const update = createUpdate('alpha.md');
    update.update.mockRejectedValue(timeout());
    component.postpone([update]);

    let delay = POSTPONED_LINK_UPDATE_DELAY_IN_MILLISECONDS;
    for (let tryNumber = 1; tryNumber <= 7; tryNumber++) {
      await vi.advanceTimersByTimeAsync(delay - 1);
      expect(update.update).toHaveBeenCalledTimes(tryNumber - 1);
      await vi.advanceTimersByTimeAsync(1);
      expect(update.update).toHaveBeenCalledTimes(tryNumber);
      delay = Math.min(delay * 2, MAX_POSTPONED_LINK_UPDATE_DELAY_IN_MILLISECONDS);
    }

    expect(update.dispose).not.toHaveBeenCalled();
    expect(showNotice).toHaveBeenCalledOnce();
  });

  it('should try at once when asked to, one run at a time', async () => {
    const result = createDeferred<undefined>();
    const update = createUpdate('alpha.md');
    update.update.mockReturnValue(result.promise);
    component.postpone([update]);
    const button = lastButton();

    pressButton(button);
    pressButton(button);
    const later = createUpdate('bravo.md');
    component.postpone([later]);
    await vi.advanceTimersByTimeAsync(0);
    result.resolve(undefined);
    await vi.advanceTimersByTimeAsync(0);

    expect(update.update).toHaveBeenCalledOnce();
    expect(update.dispose).toHaveBeenCalledOnce();
    expect(later.update).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(2 * POSTPONED_LINK_UPDATE_DELAY_IN_MILLISECONDS);
    expect(later.update).toHaveBeenCalledOnce();
  });

  it('should give up on an update that fails for another reason', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const update = createUpdate('alpha.md');
    update.update.mockRejectedValue(new Error('boom'));
    component.postpone([update]);

    await vi.advanceTimersByTimeAsync(POSTPONED_LINK_UPDATE_DELAY_IN_MILLISECONDS);

    expect(consoleError).toHaveBeenCalled();
    expect(update.dispose).toHaveBeenCalledOnce();
    expect(showNotice).toHaveBeenCalledOnce();
  });

  it('should keep the renames recorded until the last update went through', async () => {
    const alpha = createUpdate('alpha.md');
    const bravo = createUpdate('bravo.md');
    bravo.update.mockRejectedValueOnce(timeout());
    component.postpone([alpha]);
    component.postpone([bravo]);
    expect(hold).toHaveBeenCalledOnce();

    await vi.advanceTimersByTimeAsync(POSTPONED_LINK_UPDATE_DELAY_IN_MILLISECONDS);
    expect(alpha.dispose).toHaveBeenCalledOnce();
    expect(releaseHold).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(2 * POSTPONED_LINK_UPDATE_DELAY_IN_MILLISECONDS);
    expect(releaseHold).toHaveBeenCalledOnce();

    component.postpone([createUpdate('charlie.md')]);
    expect(hold).toHaveBeenCalledTimes(2);
  });

  it('should keep the renames recorded when the unload cuts the updates short', () => {
    component.postpone([createUpdate('alpha.md')]);

    component.unload();

    expect(releaseHold).not.toHaveBeenCalled();
  });

  it('should release every update on unload', () => {
    const update = createUpdate('alpha.md');
    component.postpone([update]);
    const button = lastButton();

    component.unload();
    pressButton(button);

    expect(update.dispose).toHaveBeenCalledOnce();
    expect(update.update).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('should release an update that is postponed after the unload', () => {
    component.unload();
    const update = createUpdate('alpha.md');
    component.postpone([update]);

    expect(update.dispose).toHaveBeenCalledOnce();
    expect(showNotice).not.toHaveBeenCalled();
  });

  it('should stop a run the unload interrupts', async () => {
    const result = createDeferred<undefined>();
    const alpha = createUpdate('alpha.md');
    alpha.update.mockReturnValue(result.promise);
    const bravo = createUpdate('bravo.md');
    component.postpone([alpha, bravo]);
    await vi.advanceTimersByTimeAsync(POSTPONED_LINK_UPDATE_DELAY_IN_MILLISECONDS);

    component.unload();
    result.resolve(undefined);
    await vi.advanceTimersByTimeAsync(0);

    expect(alpha.dispose).toHaveBeenCalledOnce();
    expect(bravo.dispose).toHaveBeenCalledOnce();
    expect(bravo.update).not.toHaveBeenCalled();
  });

  it('should not run an update whose turn comes after the unload', async () => {
    const release = createDeferred<undefined>();
    const { addToQueue } = await import('@mnaoumov/obsidian-lib/queue');
    addToQueue({ operationFunction: () => release.promise });
    const update = createUpdate('alpha.md');
    component.postpone([update]);
    pressButton(lastButton());

    component.unload();
    release.resolve(undefined);
    await vi.advanceTimersByTimeAsync(0);

    expect(update.update).not.toHaveBeenCalled();
  });
});
