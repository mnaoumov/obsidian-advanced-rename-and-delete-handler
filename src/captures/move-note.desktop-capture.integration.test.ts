/**
 * @file
 *
 * Records the README's hero film: a note moved to another folder, its picture following it into the new
 * folder's `assets/`, and the full-path link to it in another note rewritten.
 *
 * It writes PNG frames and a manifest into `demo-films/move-note/` through `startFilm()`, and
 * `npm run capture:films` then encodes them into `images/films/` with `encode-demo-films`. The frames are
 * ignored by git; the GIF, the MP4 and the poster are committed.
 *
 * **The film ends on the frame it began with**, so the GIF does not jump when it repeats: the last step
 * moves the note back, and `encode-demo-films --loop=fail` refuses the film otherwise. Empty folders are
 * deleted (`emptyFolderBehavior: Delete`), so neither move leaves an empty `assets/` behind.
 *
 * Excluded from `npm run test:integration` by its file name, and routed by file to the
 * `capture-films:desktop` project in `scripts/vitest-config.ts`.
 */

import { startFilm } from '@mnaoumov/obsidian-dev-toolkit/demo-films/film-recorder';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import process from 'node:process';
import {
  applyObsidianTheme,
  captureObsidianScreenshot,
  evalInObsidian,
  pollInObsidian,
  readPngDimensions
} from 'obsidian-integration-testing';
import { getTemporaryVault } from 'obsidian-integration-testing/vitest-global-setup-plugin';
import {
  beforeAll,
  describe,
  expect,
  it
} from 'vitest';

interface CollapsibleFileItem {
  readonly setCollapsed: (isCollapsed: boolean) => void;
}

/**
 * The settings the film stages, typed loosely: the plugin's `EmptyFolderBehavior` enum cannot be imported here,
 * because its module loads `obsidian`, which only exists inside the app.
 */
interface FilmSettings {
  readonly emptyFolderBehavior: string;
  readonly shouldHandleRenames: boolean;
  readonly shouldRenameAttachmentFolder: boolean;
  readonly shouldShowLinkUpdateNotice: boolean;
}

interface FilmSettingsComponent {
  readonly editAndSave: (edit: (settings: FilmSettings) => void) => Promise<void>;
}

interface PluginWithSettingsComponent {
  readonly pluginSettingsComponent: FilmSettingsComponent;
}

const PLUGIN_ID = 'advanced-rename-and-delete-handler';

/**
 * The README film shape: 1200x720 CSS pixels, shown at width 600.
 */
const WIDTH_IN_PIXELS = 1200;
const HEIGHT_IN_PIXELS = 720;

const FILMS_DIRECTORY = join(process.cwd(), 'demo-films');
const FILM_NAME = 'move-note';

const INDEX_PATH = 'Index.md';
const OLD_FOLDER = 'Inbox';
const NEW_FOLDER = 'Trips';
const NOTE_NAME = 'Lisbon trip.md';
const OLD_NOTE_PATH = `${OLD_FOLDER}/${NOTE_NAME}`;
const NEW_NOTE_PATH = `${NEW_FOLDER}/${NOTE_NAME}`;
const OLD_PICTURE_PATH = `${OLD_FOLDER}/assets/tram.png`;
const NEW_PICTURE_PATH = `${NEW_FOLDER}/assets/tram.png`;

const PICTURE_BYTES = readFileSync(join(process.cwd(), 'demo-vault', 'Notes', '_attachments', 'picture.png'));

/**
 * A render settle: a poll can say the state behind a frame has arrived, never that its pixels have.
 */
const SETTLE_DELAY_IN_MILLISECONDS = 900;

const WAIT_TIMEOUT_IN_MILLISECONDS = 60_000;

beforeAll(async () => {
  const vault = getTemporaryVault();

  vault.populate({
    [`${NEW_FOLDER}/Kyoto trip.md`]: 'Temples, gardens and a day in Nara.\n',
    [INDEX_PATH]: `Trips I am planning:\n\n- [Lisbon trip](<${OLD_NOTE_PATH}>)\n- [Kyoto trip](<${NEW_FOLDER}/Kyoto trip.md>)\n`,
    [OLD_NOTE_PATH]: `Ride tram 28 up to the castle.\n\n![tram](<${OLD_PICTURE_PATH}>)\n`,
    [OLD_PICTURE_PATH]: PICTURE_BYTES
  });
  await vault.syncToDevice();

  await applyObsidianTheme({ theme: 'dark', vaultPath: vaultPath() });

  await pollInObsidian({
    input: { emptyFolderBehavior: 'Delete', indexPath: INDEX_PATH, oldPicturePath: OLD_PICTURE_PATH, pluginId: PLUGIN_ID },
    poll({ app, indexPath, oldPicturePath }): boolean {
      return app.vault.getFileByPath(oldPicturePath) !== null && app.workspace.getActiveFile()?.path === indexPath;
    },
    async start({ app, emptyFolderBehavior, indexPath, lib: { useVaultConfig }, pluginId }): Promise<void> {
      // The film's temporary vault is thrown away afterwards, so the override is never restored.
      await useVaultConfig({
        values: {
          alwaysUpdateLinks: true,
          attachmentFolderPath: './assets',
          newLinkFormat: 'absolute',
          useMarkdownLinks: true
        }
      });
      const plugin = app.plugins.getPlugin(pluginId) as null | PluginWithSettingsComponent;
      await plugin?.pluginSettingsComponent.editAndSave((settings) => {
        Object.assign(settings, {
          emptyFolderBehavior,
          shouldHandleRenames: true,
          shouldRenameAttachmentFolder: true,
          shouldShowLinkUpdateNotice: false
        });
      });
      for (const noticeEl of document.querySelectorAll('.notice')) {
        noticeEl.remove();
      }
      app.workspace.rightSplit.collapse();
      app.workspace.leftSplit.expand();
      const fileExplorerLeaf = app.workspace.getLeavesOfType('file-explorer')[0];
      if (fileExplorerLeaf) {
        await app.workspace.revealLeaf(fileExplorerLeaf);
      }
      const index = app.vault.getFileByPath(indexPath);
      if (index) {
        await app.workspace.getLeaf(false).openFile(index, { active: true, state: { mode: 'source', source: true } });
      }
    },
    timeoutInMilliseconds: WAIT_TIMEOUT_IN_MILLISECONDS,
    timeoutMessage: 'the staged vault never became readable',
    until: (isReady: boolean): boolean => isReady,
    vaultPath: vaultPath()
  });
});

describe('desktop demo film', () => {
  it('move-note - move a note and its picture and links follow', async () => {
    // The last frame comes back to the index from the note, so its Back arrow is lit. Visiting the note
    // first lights it in the opening frame too, or the loop would not close.
    await openNote(OLD_NOTE_PATH);
    await showIndex();

    const film = await startFilm({ filmsFolder: FILMS_DIRECTORY, name: FILM_NAME, theme: 'dark' });

    await film.shot(await shoot(), { caption: 'A note in Inbox, its picture in Inbox/assets', hold: 1.5 });

    await moveNote(OLD_NOTE_PATH, NEW_NOTE_PATH, NEW_PICTURE_PATH);
    await showIndex();
    await film.shot(await shoot(), { caption: 'Move it to Trips: the link to it follows', hold: 1.5 });

    await openNote(NEW_NOTE_PATH);
    await film.shot(await shoot(), { caption: 'Its picture moved too, and still shows', hold: 1.5 });

    await moveNote(NEW_NOTE_PATH, OLD_NOTE_PATH, OLD_PICTURE_PATH);
    await showIndex();
    await film.shot(await shoot(), { caption: 'A note in Inbox, its picture in Inbox/assets', hold: 0.5 });

    const manifest = await film.finish();
    expect(manifest.frames).toHaveLength(4);
  });
});

/**
 * Moves the note through Obsidian's file manager, the way a drag in the Files pane does, and waits until
 * its picture has arrived and the link in the index names the new path.
 */
async function moveNote(fromPath: string, toPath: string, pictureToPath: string): Promise<void> {
  await pollInObsidian({
    input: { fromPath, indexPath: INDEX_PATH, pictureToPath, toPath },
    async poll({ app, indexPath, pictureToPath: picturePath, toPath: notePath }): Promise<boolean> {
      const index = app.vault.getFileByPath(indexPath);
      const note = app.vault.getFileByPath(notePath);
      if (!index || !note || !app.vault.getFileByPath(picturePath)) {
        return false;
      }
      const indexContent = await app.vault.read(index);
      const noteContent = await app.vault.read(note);
      return indexContent.includes(`<${notePath}>`) && noteContent.includes(`<${picturePath}>`);
    },
    start({ app, fromPath: notePath, toPath: newPath }): void {
      const note = app.vault.getFileByPath(notePath);
      if (!note) {
        throw new Error(`${notePath} is not in the vault.`);
      }
      // Fired, not awaited: the poll proves the move and the handler's follow-up both finished.
      app.fileManager.renameFile(note, newPath).catch((error: unknown) => {
        console.error(error);
      });
    },
    timeoutInMilliseconds: WAIT_TIMEOUT_IN_MILLISECONDS,
    timeoutMessage: `the move to ${toPath} never finished with its picture and link`,
    until: (isDone: boolean): boolean => isDone,
    vaultPath: vaultPath()
  });
  await evalInObsidian({
    async callback({ lib: { flushQueue } }): Promise<void> {
      await flushQueue();
    },
    vaultPath: vaultPath()
  });
}

/**
 * Opens a note in Live Preview, so its picture renders.
 */
async function openNote(notePath: string): Promise<void> {
  await pollInObsidian({
    input: { notePath },
    poll({ app, notePath: path }): boolean {
      return app.workspace.getActiveFile()?.path === path && document.querySelector('.workspace-leaf.mod-active .image-embed img') !== null;
    },
    async start({ app, notePath: path }): Promise<void> {
      const note = app.vault.getFileByPath(path);
      if (note) {
        await app.workspace.getLeaf(false).openFile(note, { active: true, state: { mode: 'source', source: false } });
      }
    },
    timeoutInMilliseconds: WAIT_TIMEOUT_IN_MILLISECONDS,
    timeoutMessage: `${notePath} never showed its picture`,
    until: (isShown: boolean): boolean => isShown,
    vaultPath: vaultPath()
  });
  await settle();
}

async function settle(): Promise<void> {
  await evalInObsidian({
    async callback({ settleDelayInMilliseconds }): Promise<void> {
      const focusedEl: unknown = document.activeElement;
      if (focusedEl instanceof HTMLElement) {
        focusedEl.blur();
      }
      await sleep(settleDelayInMilliseconds);
    },
    input: { settleDelayInMilliseconds: SETTLE_DELAY_IN_MILLISECONDS },
    vaultPath: vaultPath()
  });
}

async function shoot(): Promise<Uint8Array> {
  const bytes = await captureObsidianScreenshot({
    heightInPixels: HEIGHT_IN_PIXELS,
    vaultPath: vaultPath(),
    widthInPixels: WIDTH_IN_PIXELS
  });

  expect(readPngDimensions(bytes)).toStrictEqual({
    heightInPixels: HEIGHT_IN_PIXELS,
    widthInPixels: WIDTH_IN_PIXELS
  });

  return bytes;
}

/**
 * Opens the index in Source mode, so the link paths are on screen, with both folders expanded in the
 * Files pane.
 */
async function showIndex(): Promise<void> {
  await pollInObsidian({
    input: { folders: [OLD_FOLDER, NEW_FOLDER], indexPath: INDEX_PATH },
    poll({ app, folders, indexPath }): boolean {
      const titles = [...document.querySelectorAll('.nav-folder-title')];
      const areExpanded = folders.every((folder) => {
        const title = titles.find((element) => element instanceof HTMLElement && element.dataset['path'] === folder);
        return title?.parentElement?.classList.contains('is-collapsed') === false;
      });
      return areExpanded && app.workspace.getActiveFile()?.path === indexPath;
    },
    async start({ app, folders, indexPath }): Promise<void> {
      const fileExplorer = app.workspace.getLeavesOfType('file-explorer')[0]?.view;
      const fileItems = fileExplorer ? Reflect.get(fileExplorer, 'fileItems') as Record<string, CollapsibleFileItem | undefined> : {};
      for (const path of [...folders, ...folders.map((folder) => `${folder}/assets`)]) {
        fileItems[path]?.setCollapsed(false);
      }
      const index = app.vault.getFileByPath(indexPath);
      if (index) {
        await app.workspace.getLeaf(false).openFile(index, { active: true, state: { mode: 'source', source: true } });
      }
    },
    timeoutInMilliseconds: WAIT_TIMEOUT_IN_MILLISECONDS,
    timeoutMessage: 'the index never showed with both folders expanded',
    until: (isReady: boolean): boolean => isReady,
    vaultPath: vaultPath()
  });
  await settle();
}

function vaultPath(): string {
  return getTemporaryVault().path;
}
