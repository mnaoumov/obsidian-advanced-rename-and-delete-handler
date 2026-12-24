import {
  describe,
  expect,
  it
} from 'vitest';

import { createFirstRunNoticeMessage } from './first-run-notice-message.ts';

describe('createFirstRunNoticeMessage', () => {
  it('should say the plugin does nothing until something is turned on', () => {
    expect(createFirstRunNoticeMessage().textContent).toContain('doing nothing yet');
  });

  it('should say what the recommended settings do', () => {
    expect(createFirstRunNoticeMessage().textContent).toContain('With the recommended settings');
  });

  // A user upgrading from a version whose defaults handled renames, who never changed a setting, is the
  // reason the plugin has a message of its own, so it has to speak to them, not only to a fresh install.
  it('should tell an upgrading user that rename handling used to be on', () => {
    expect(createFirstRunNoticeMessage().textContent).toContain('rename handling used to be on');
  });
});
