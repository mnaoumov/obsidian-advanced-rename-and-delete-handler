import type { App } from 'obsidian';

import { castTo } from '@mnaoumov/typescript-lib/object-utils';
import { ensureNonNullable } from '@mnaoumov/typescript-lib/type-guards';
import {
  beforeEach,
  describe,
  expect,
  it,
  vi
} from 'vitest';

import { AttachmentDeletionConfirmationMode } from '../settings/plugin-settings.ts';
import { showAttachmentDeletionConfirmationModal } from './attachment-deletion-confirmation-modal.ts';
import { createAttachmentDeletionSelector } from './attachment-deletion-selector.ts';

vi.mock('./attachment-deletion-confirmation-modal.ts', () => ({
  showAttachmentDeletionConfirmationModal: vi.fn()
}));

const app = castTo<App>({});
const DELETED_NOTE_PATH = 'Reports/Orphans.md';
const KEPT_BY_USER = ['a.png'];

beforeEach(() => {
  vi.mocked(showAttachmentDeletionConfirmationModal).mockResolvedValue(KEPT_BY_USER);
});

function create(mode: AttachmentDeletionConfirmationMode): NonNullable<ReturnType<typeof createAttachmentDeletionSelector>> {
  return ensureNonNullable(createAttachmentDeletionSelector({ app, mode, threshold: 2 }));
}

describe('createAttachmentDeletionSelector', () => {
  it('should build no hook under Never, so the handler never collects', () => {
    expect(createAttachmentDeletionSelector({ app, mode: AttachmentDeletionConfirmationMode.Never, threshold: 2 })).toBeNull();
  });

  it('should ask under Always, and return what the user kept selected', async () => {
    const result = await create(AttachmentDeletionConfirmationMode.Always)({
      attachmentPaths: ['a.png'],
      deletedNotePath: DELETED_NOTE_PATH
    });

    expect(result).toBe(KEPT_BY_USER);
    expect(showAttachmentDeletionConfirmationModal).toHaveBeenCalledWith({
      app,
      attachmentPaths: ['a.png'],
      deletedNotePath: DELETED_NOTE_PATH
    });
  });

  it('should not ask about an empty list', async () => {
    const result = await create(AttachmentDeletionConfirmationMode.Always)({
      attachmentPaths: [],
      deletedNotePath: DELETED_NOTE_PATH
    });

    expect(result).toEqual([]);
    expect(showAttachmentDeletionConfirmationModal).not.toHaveBeenCalled();
  });

  it('should delete without asking up to the threshold', async () => {
    const attachmentPaths = ['a.png', 'b.png'];
    const result = await create(AttachmentDeletionConfirmationMode.WhenMoreThanThreshold)({
      attachmentPaths,
      deletedNotePath: DELETED_NOTE_PATH
    });

    expect(result).toBe(attachmentPaths);
    expect(showAttachmentDeletionConfirmationModal).not.toHaveBeenCalled();
  });

  it('should ask above the threshold', async () => {
    const result = await create(AttachmentDeletionConfirmationMode.WhenMoreThanThreshold)({
      attachmentPaths: ['a.png', 'b.png', 'c.png'],
      deletedNotePath: DELETED_NOTE_PATH
    });

    expect(result).toBe(KEPT_BY_USER);
  });
});
