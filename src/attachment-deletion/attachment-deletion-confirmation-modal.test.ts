// @vitest-environment jsdom

import type { App as AppOriginal } from 'obsidian';

import { castTo } from '@mnaoumov/typescript-lib/object-utils';
import { ensureNonNullable } from '@mnaoumov/typescript-lib/type-guards';
import {
  ButtonComponent,
  Modal,
  ToggleComponent
} from 'obsidian';
import { App } from 'obsidian-test-mocks/obsidian';
import {
  beforeEach,
  describe,
  expect,
  it,
  vi
} from 'vitest';

import { showAttachmentDeletionConfirmationModal } from './attachment-deletion-confirmation-modal.ts';

const ATTACHMENT_PATHS = ['99 System/script.js', '_attachments/image.png', 'Fonts/font.ttf'];

const originalModalOpen = Modal.prototype.open;

let app: AppOriginal;
let buttonHandlers: Map<ButtonComponent, (mouseEvent: MouseEvent) => unknown>;
let openedModal: Modal | null;
let toggleHandlers: ((isEnabled: boolean) => void)[];

beforeEach(() => {
  app = App.createConfigured__().asOriginalType__();
  buttonHandlers = new Map<ButtonComponent, (mouseEvent: MouseEvent) => unknown>();
  openedModal = null;
  toggleHandlers = [];

  vi.spyOn(Modal.prototype, 'open').mockImplementation(function openMock(this: Modal): void {
    captureOpenedModal(this);
    originalModalOpen.call(this);
  });

  vi.spyOn(ButtonComponent.prototype, 'onClick').mockImplementation(
    function onClickMock(this: ButtonComponent, callback: (mouseEvent: MouseEvent) => unknown): ButtonComponent {
      buttonHandlers.set(this, callback);
      return this;
    }
  );

  vi.spyOn(ToggleComponent.prototype, 'onChange').mockImplementation(
    function onChangeMock(this: ToggleComponent, callback: (isEnabled: boolean) => void): ToggleComponent {
      toggleHandlers.push(callback);
      return this;
    }
  );
});

function captureOpenedModal(modal: Modal): void {
  openedModal = modal;
}

function pressButton(buttonText: string): void {
  for (const [buttonComponent, handler] of buttonHandlers) {
    if (buttonComponent.buttonEl.textContent === buttonText) {
      handler(castTo<MouseEvent>({}));
      return;
    }
  }

  throw new Error(`The dialog has no "${buttonText}" button`);
}

function show(): ReturnType<typeof showAttachmentDeletionConfirmationModal> {
  return showAttachmentDeletionConfirmationModal({
    app,
    attachmentPaths: ATTACHMENT_PATHS,
    deletedNotePath: 'Reports/Orphans.md'
  });
}

describe('showAttachmentDeletionConfirmationModal', () => {
  it('should list every file with a toggle, and name the deleted note', async () => {
    const resultPromise = show();
    const modal = ensureNonNullable(openedModal);

    expect(toggleHandlers).toHaveLength(ATTACHMENT_PATHS.length);
    expect(modal.contentEl.textContent).toContain('Reports/Orphans.md');
    for (const attachmentPath of ATTACHMENT_PATHS) {
      expect(modal.contentEl.textContent).toContain(attachmentPath);
    }

    pressButton('Keep all');
    await resultPromise;
  });

  it('should delete every file when the user confirms without changing anything', async () => {
    const resultPromise = show();

    pressButton('Delete selected');

    expect(await resultPromise).toEqual(ATTACHMENT_PATHS);
  });

  it('should keep a file the user turned off', async () => {
    const resultPromise = show();

    ensureNonNullable(toggleHandlers[0])(false);
    pressButton('Delete selected');

    expect(await resultPromise).toEqual(['_attachments/image.png', 'Fonts/font.ttf']);
  });

  it('should delete a file turned off and back on', async () => {
    const resultPromise = show();

    ensureNonNullable(toggleHandlers[1])(false);
    ensureNonNullable(toggleHandlers[1])(true);
    pressButton('Delete selected');

    expect(await resultPromise).toEqual(ATTACHMENT_PATHS);
  });

  it('should delete nothing when the user keeps all', async () => {
    const resultPromise = show();

    pressButton('Keep all');

    expect(await resultPromise).toEqual([]);
  });

  it('should delete nothing when the dialog is dismissed', async () => {
    const resultPromise = show();

    ensureNonNullable(openedModal).close();

    expect(await resultPromise).toEqual([]);
  });
});
