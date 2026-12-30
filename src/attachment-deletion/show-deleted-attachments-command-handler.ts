import { GlobalCommandHandler } from '@mnaoumov/obsidian-lib/command-handlers/global-command-handler';

/**
 * Lists the attachments deleted with notes on this device.
 */
export class ShowDeletedAttachmentsCommandHandler extends GlobalCommandHandler {
  private readonly showLog: (this: void) => Promise<void>;

  /**
   * Creates the command.
   *
   * @param showLog - Opens the list.
   */
  public constructor(showLog: (this: void) => Promise<void>) {
    super({
      icon: 'history',
      id: 'show-recently-deleted-attachments',
      name: 'Show recently deleted attachments'
    });

    this.showLog = showLog;
  }

  protected override async execute(): Promise<void> {
    await this.showLog();
  }
}
