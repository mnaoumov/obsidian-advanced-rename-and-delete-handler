import type { App as AppOriginal } from 'obsidian';

import { App } from 'obsidian-test-mocks/obsidian';
import {
  beforeEach,
  describe,
  expect,
  it,
  vi
} from 'vitest';

import {
  AttachmentDeletionLog,
  MAX_LOGGED_DELETIONS
} from './attachment-deletion-log.ts';

let app: AppOriginal;

beforeEach(() => {
  app = App.createConfigured__().asOriginalType__();
});

describe('AttachmentDeletionLog', () => {
  it('should be empty before the first deletion', () => {
    expect(new AttachmentDeletionLog(app).getDeletions()).toEqual([]);
  });

  it('should keep the deletions for the next session, oldest first', () => {
    const first = { attachmentPaths: ['a.png'], deletedAt: 1, notePath: 'First.md' };
    const second = { attachmentPaths: ['b.png', 'c.png'], deletedAt: 2, notePath: 'Second.md' };
    const log = new AttachmentDeletionLog(app);

    log.add(first);
    log.add(second);

    expect(new AttachmentDeletionLog(app).getDeletions()).toEqual([first, second]);
  });

  it('should forget the oldest deletion beyond the limit', () => {
    const log = new AttachmentDeletionLog(app);

    for (let index = 0; index <= MAX_LOGGED_DELETIONS; index++) {
      log.add({ attachmentPaths: ['a.png'], deletedAt: index, notePath: 'Note.md' });
    }

    const deletions = log.getDeletions();
    expect(deletions).toHaveLength(MAX_LOGGED_DELETIONS);
    expect(deletions[0]?.deletedAt).toBe(1);
    expect(deletions.at(-1)?.deletedAt).toBe(MAX_LOGGED_DELETIONS);
  });

  it('should report a storage that refuses the write without throwing', () => {
    vi.spyOn(app, 'saveLocalStorage').mockImplementation(() => {
      throw new Error('quota exceeded');
    });
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    new AttachmentDeletionLog(app).add({ attachmentPaths: ['a.png'], deletedAt: 1, notePath: 'Note.md' });

    expect(consoleErrorSpy).toHaveBeenCalled();
  });
});
