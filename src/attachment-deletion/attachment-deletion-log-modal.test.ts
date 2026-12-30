// @vitest-environment jsdom

import type { App as AppOriginal } from 'obsidian';

import { ensureNonNullable } from '@mnaoumov/typescript-lib/type-guards';
import { Modal } from 'obsidian';
import { App } from 'obsidian-test-mocks/obsidian';
import {
  beforeEach,
  describe,
  expect,
  it,
  vi
} from 'vitest';

import type { AttachmentDeletion } from './attachment-deletion-log.ts';

import { showAttachmentDeletionLogModal } from './attachment-deletion-log-modal.ts';

const originalModalOpen = Modal.prototype.open;

let app: AppOriginal;
let openedModal: Modal | null;

beforeEach(() => {
  app = App.createConfigured__().asOriginalType__();
  openedModal = null;
  vi.spyOn(Modal.prototype, 'open').mockImplementation(function openMock(this: Modal): void {
    captureOpenedModal(this);
    originalModalOpen.call(this);
  });
});

function captureOpenedModal(modal: Modal): void {
  openedModal = modal;
}

async function readModalTexts(deletions: readonly AttachmentDeletion[]): Promise<string[]> {
  const promise = showAttachmentDeletionLogModal({ app, deletions });
  const modal = ensureNonNullable(openedModal);
  const texts = [...modal.contentEl.querySelectorAll(':scope p, :scope .attachment-deletion-log > div, :scope li')].map((el) => el.textContent);
  modal.close();
  await promise;
  return texts;
}

describe('showAttachmentDeletionLogModal', () => {
  it('should list the deletions newest first, with the time, the note and every file', async () => {
    const [, ...texts] = await readModalTexts([
      { attachmentPaths: ['a.png'], deletedAt: 1000, notePath: 'First.md' },
      { attachmentPaths: ['b.png', 'c.png'], deletedAt: 2000, notePath: 'Second.md' }
    ]);

    expect(texts).toEqual([
      `${new Date(2000).toLocaleString()}: Second.md`,
      'b.png',
      'c.png',
      `${new Date(1000).toLocaleString()}: First.md`,
      'a.png'
    ]);
  });

  it('should say so when nothing was deleted', async () => {
    expect(await readModalTexts([])).toEqual(['No attachment has been deleted with a note on this device yet.']);
  });
});
