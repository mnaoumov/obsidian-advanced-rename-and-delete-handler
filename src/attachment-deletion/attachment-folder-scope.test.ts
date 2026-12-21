import {
  describe,
  expect,
  it
} from 'vitest';

import { isInsideAttachmentFolder } from './attachment-folder-scope.ts';

describe('isInsideAttachmentFolder', () => {
  it('should accept a file directly in the folder', () => {
    expect(isInsideAttachmentFolder('_attachments/image.png', '_attachments')).toBe(true);
  });

  it('should accept a file in a subfolder of the folder', () => {
    expect(isInsideAttachmentFolder('_attachments/Note/image.png', '_attachments')).toBe(true);
  });

  it('should refuse a file outside the folder', () => {
    expect(isInsideAttachmentFolder('99 System/Scripts/script.js', '_attachments')).toBe(false);
  });

  it('should refuse a sibling folder whose name only starts with the folder name', () => {
    expect(isInsideAttachmentFolder('_attachments-old/image.png', '_attachments')).toBe(false);
  });

  it('should refuse the folder path itself', () => {
    expect(isInsideAttachmentFolder('_attachments', '_attachments')).toBe(false);
  });

  it('should ignore case, the way the vault resolves links', () => {
    expect(isInsideAttachmentFolder('_Attachments/image.png', '_attachments')).toBe(true);
  });

  it('should ignore leading and trailing slashes on the folder', () => {
    expect(isInsideAttachmentFolder('Notes/assets/image.png', '/Notes/assets/')).toBe(true);
  });

  it('should accept only files directly in the root when the folder is the vault root', () => {
    expect(isInsideAttachmentFolder('image.png', '')).toBe(true);
    expect(isInsideAttachmentFolder('image.png', '/')).toBe(true);
    expect(isInsideAttachmentFolder('99 System/model.json', '/')).toBe(false);
  });
});
