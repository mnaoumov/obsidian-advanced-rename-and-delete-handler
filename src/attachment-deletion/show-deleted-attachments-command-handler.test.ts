import { noopAsync } from '@mnaoumov/typescript-lib/function';
import { castTo } from '@mnaoumov/typescript-lib/object-utils';
import {
  describe,
  expect,
  it,
  vi
} from 'vitest';

import { ShowDeletedAttachmentsCommandHandler } from './show-deleted-attachments-command-handler.ts';

interface CommandHandlerPrivate {
  readonly execute: () => Promise<void>;
}

describe('ShowDeletedAttachmentsCommandHandler', () => {
  it('should open the list', async () => {
    const showLog = vi.fn(noopAsync);
    const handler = new ShowDeletedAttachmentsCommandHandler(showLog);

    expect(handler.buildCommand().name).toBe('Show recently deleted attachments');
    await castTo<CommandHandlerPrivate>(handler).execute();

    expect(showLog).toHaveBeenCalledOnce();
  });
});
