import type {
  App as AppOriginal,
  TFile,
  TFolder
} from 'obsidian';

import { App } from 'obsidian-test-mocks/obsidian';
import {
  beforeEach,
  describe,
  expect,
  it
} from 'vitest';

import { UserDeletionTracker } from './user-deletion-tracker.ts';

let app: AppOriginal;
let folder: TFolder;
let note: TFile;
let tracker: UserDeletionTracker;

beforeEach(async () => {
  app = App.createConfigured__().asOriginalType__();
  folder = await app.vault.createFolder('Folder');
  note = await app.vault.create('Folder/Note.md', '');
  tracker = new UserDeletionTracker();
});

describe('UserDeletionTracker', () => {
  it('should count a file deleted from its own prompt as the user\'s, and only while it is being deleted', async () => {
    const answers: boolean[] = [];

    const result = await tracker.trackPrompt(note, async () => {
      answers.push(tracker.isUserDeletion(note));
      const trashResult = await tracker.trackTrash(note, () => {
        answers.push(tracker.isUserDeletion(note));
        return Promise.resolve(true);
      });
      answers.push(tracker.isUserDeletion(note));
      return trashResult;
    });

    expect(result).toBe(true);
    expect(answers).toEqual([false, true, false]);
  });

  it('should count everything in a deleted folder', async () => {
    let isNoteCounted = false;

    await tracker.trackPrompt(folder, () =>
      tracker.trackTrash(folder, () => {
        isNoteCounted = tracker.isUserDeletion(note);
        return Promise.resolve(true);
      }));

    expect(isNoteCounted).toBe(true);
    expect(tracker.isUserDeletion(note)).toBe(false);
  });

  it('should not count a file trashed without a prompt', async () => {
    let isNoteCounted = true;

    await tracker.trackTrash(note, () => {
      isNoteCounted = tracker.isUserDeletion(note);
      return Promise.resolve(true);
    });

    expect(isNoteCounted).toBe(false);
  });

  it('should not count another file trashed while a prompt is open', async () => {
    const otherNote = await app.vault.create('Other.md', '');
    let isOtherNoteCounted = true;

    await tracker.trackPrompt(note, () =>
      tracker.trackTrash(otherNote, () => {
        isOtherNoteCounted = tracker.isUserDeletion(otherNote);
        return Promise.resolve(true);
      }));

    expect(isOtherNoteCounted).toBe(false);
  });

  it('should forget a prompt that was cancelled', async () => {
    let isNoteCounted = true;

    await tracker.trackPrompt(note, () => Promise.resolve(false));
    await tracker.trackTrash(note, () => {
      isNoteCounted = tracker.isUserDeletion(note);
      return Promise.resolve(true);
    });

    expect(isNoteCounted).toBe(false);
  });

  it('should forget a file whose deletion failed', async () => {
    const error = new Error('Failed to delete');

    await expect(tracker.trackPrompt(note, () => tracker.trackTrash(note, () => Promise.reject(error)))).rejects.toBe(error);

    expect(tracker.isUserDeletion(note)).toBe(false);
  });
});
