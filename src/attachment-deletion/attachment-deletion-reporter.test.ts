// @vitest-environment jsdom

import type {
  PluginNoticeComponent,
  PluginNoticeComponentShowNoticeOptions
} from '@mnaoumov/obsidian-lib/components/plugin-notice-component';

import { PluginNoticeMode } from '@mnaoumov/obsidian-lib/components/plugin-notice-component';
import { noopAsync } from '@mnaoumov/typescript-lib/function';
import { castTo } from '@mnaoumov/typescript-lib/object-utils';
import { ensureNonNullable } from '@mnaoumov/typescript-lib/type-guards';
import { strictProxy } from '@mnaoumov/typescript-test-toolkit/strict-proxy';
import {
  beforeEach,
  describe,
  expect,
  it,
  vi
} from 'vitest';

import type {
  AttachmentDeletion,
  AttachmentDeletionLog
} from './attachment-deletion-log.ts';

import { AttachmentDeletionReporter } from './attachment-deletion-reporter.ts';

interface ShownNotice {
  readonly options: PluginNoticeComponentShowNoticeOptions;
  readonly texts: readonly string[];
  readonly title: string;
}

let loggedDeletions: AttachmentDeletion[];
let notices: ShownNotice[];
let reporter: AttachmentDeletionReporter;
let shouldShowNotice: boolean;
const showDeletions = vi.fn<(deletions: readonly AttachmentDeletion[]) => Promise<void>>(noopAsync);

beforeEach(() => {
  vi.clearAllMocks();
  loggedDeletions = [];
  notices = [];
  shouldShowNotice = true;
  reporter = new AttachmentDeletionReporter({
    attachmentDeletionLog: strictProxy<AttachmentDeletionLog>({
      add(deletion: AttachmentDeletion): void {
        loggedDeletions.push(deletion);
      }
    }),
    pluginNoticeComponent: strictProxy<PluginNoticeComponent>({
      showNotice: castTo<PluginNoticeComponent['showNotice']>((message: DocumentFragment, options: PluginNoticeComponentShowNoticeOptions): void => {
        notices.push({
          options,
          texts: [...message.querySelectorAll('li')].map((itemEl) => itemEl.textContent),
          title: message.firstChild?.textContent ?? ''
        });
      })
    }),
    shouldShowNotice: (): boolean => shouldShowNotice,
    showDeletions
  });
});

function createPaths(count: number): string[] {
  return Array.from({ length: count }, (_value, index) => `image-${String(index + 1)}.png`);
}

function reportOne(notePath: string, attachmentPaths: readonly string[]): void {
  reporter.enter();
  reporter.report({ attachmentPaths, notePath });
  reporter.exit();
}

describe('AttachmentDeletionReporter', () => {
  it('should name the note and every attachment in a notice of its own', () => {
    reportOne('Note.md', ['a.png', 'b.png']);

    expect(notices).toEqual([{
      options: { buttons: [], mode: PluginNoticeMode.Separate },
      texts: ['a.png', 'b.png'],
      title: 'Deleted 2 attachments with Note.md:'
    }]);
    expect(loggedDeletions).toEqual([{ attachmentPaths: ['a.png', 'b.png'], deletedAt: expect.any(Number) as number, notePath: 'Note.md' }]);
  });

  it('should list five attachments without a button', () => {
    reportOne('Note.md', createPaths(5));

    expect(notices[0]?.texts).toEqual(createPaths(5));
    expect(notices[0]?.options.buttons).toEqual([]);
  });

  it('should cut a longer list and offer exactly the deletions it speaks for', async () => {
    reportOne('Earlier.md', ['earlier.png']);
    notices = [];
    reportOne('Note.md', createPaths(7));

    const notice = ensureNonNullable(notices[0]);
    expect(notice.title).toBe('Deleted 7 attachments with Note.md:');
    expect(notice.texts).toEqual([...createPaths(5), 'and 2 more']);

    const button = ensureNonNullable(notice.options.buttons?.[0]);
    expect(button.text).toBe('Show all');
    await button.onClick();
    expect(showDeletions).toHaveBeenCalledExactlyOnceWith([{ attachmentPaths: createPaths(7), deletedAt: expect.any(Number) as number, notePath: 'Note.md' }]);
  });

  it('should show one notice for the notes deleted together, and log each', () => {
    reporter.enter();
    reporter.enter();
    reporter.report({ attachmentPaths: ['a.png'], notePath: 'First.md' });
    reporter.exit();
    expect(notices).toEqual([]);

    reporter.report({ attachmentPaths: ['b.png'], notePath: 'Second.md' });
    reporter.exit();

    expect(notices).toHaveLength(1);
    expect(notices[0]?.title).toBe('Deleted 2 attachments with 2 notes:');
    expect(loggedDeletions.map((deletion) => deletion.notePath)).toEqual(['First.md', 'Second.md']);
  });

  it('should leave out the files of a folder deleted with its notes, until that deletion is over', () => {
    reporter.enterFolder('Folder');
    reporter.enter();
    // The walk of the folder is over before the note's handler reports.
    reporter.exit();
    reporter.report({ attachmentPaths: ['Folder/inner.png', 'Folder 2/outer.png'], notePath: 'Folder/Note.md' });
    reporter.exit();
    reportOne('Note.md', ['Folder/later.png']);

    expect(notices.map((notice) => notice.texts)).toEqual([['Folder 2/outer.png'], ['Folder/later.png']]);
    expect(loggedDeletions.map((deletion) => deletion.attachmentPaths)).toEqual([['Folder 2/outer.png'], ['Folder/later.png']]);
  });

  it('should not name an attachment again in the next notice', () => {
    reportOne('First.md', ['a.png']);
    reportOne('Second.md', ['b.png']);

    expect(notices.map((notice) => notice.texts)).toEqual([['a.png'], ['b.png']]);
  });

  it('should say nothing about a note that took no attachment with it', () => {
    reportOne('Note.md', []);

    expect(notices).toEqual([]);
    expect(loggedDeletions).toEqual([]);
  });

  it('should still log with the notice turned off', () => {
    shouldShowNotice = false;

    reportOne('Note.md', ['a.png']);

    expect(notices).toEqual([]);
    expect(loggedDeletions).toHaveLength(1);
  });
});
