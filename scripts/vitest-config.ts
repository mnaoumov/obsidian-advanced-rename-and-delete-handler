import type { ObsidianPluginVitestConfigContext } from '@mnaoumov/obsidian-dev-toolkit/test-runners/vitest-config';
import type { TestProjectConfiguration } from 'vitest/config';

import { defineObsidianPluginVitestConfig } from '@mnaoumov/obsidian-dev-toolkit/test-runners/vitest-config';

/**
 * The screenshot-capture suites that write
 * `images/screenshots/screenshot-*.png`.
 *
 * They are named `*.desktop-capture.` / `*.android-capture.` rather than
 * `*.desktop.` / `*.android.` so they match NONE of the standard project globs.
 * That keeps them out of `npm run test:integration` entirely — capturing is an
 * explicit operation (`npm run capture:screenshots`), not something every test
 * run does. Folding them into the standard projects would rewrite ten PNGs on
 * every run and dirty the tree mid-release.
 */
const DESKTOP_CAPTURE_TEST_FILES = 'src/demo-vault-and-screenshots/screenshots.desktop-capture.integration.test.ts';
const ANDROID_CAPTURE_TEST_FILES = 'src/**/*.android-capture.integration.test.ts';

/**
 * The README's demo films, which write PNG frames into `demo-films/` for `encode-demo-films`
 * (`npm run capture:films`).
 *
 * They share the `*.desktop-capture.` suffix with the desktop store shots, so each of the two desktop
 * capture projects names its files: refreshing the screenshots must not re-record the film, and the other
 * way round.
 */
const FILMS_CAPTURE_DESKTOP_TEST_FILES = 'src/captures/*.desktop-capture.integration.test.ts';

/**
 * A film waits for every state behind each of its frames, one after another, which far exceeds the
 * desktop project's default test timeout.
 */
const FILM_TIMEOUT_IN_MILLISECONDS = 300_000;

/**
 * The AVD the mobile shots are taken on: 900x1600 at density 320, which is
 * exactly the size the community store asks for, so the capture needs no crop,
 * no rescale and no letterbox. The shared `obsidian_test` AVD is a Pixel 10 Pro
 * XL at 1344x2994 (~9:20) and cannot produce it; resizing that one at runtime
 * destroys the Appium session, because the display change recreates the
 * activity and with it the WebView the session is attached to.
 *
 * Needs one-time provisioning, and all three steps are non-obvious:
 *
 * 1. The harness never installs the Obsidian APK. It launches the emulator and
 *    starts `md.obsidian`, so a fresh AVD fails with `Activity class
 *    {md.obsidian/md.obsidian.MainActivity} does not exist`.
 * 2. An install only persists if the emulator SAVES ITS SNAPSHOT. The harness
 *    launches with `-no-snapshot-save`, which discards everything the session
 *    did: an `adb install` under that flag reports `Success` and the package is
 *    gone on the next boot. Boot WITHOUT the flag, install, then `adb emu kill`.
 * 3. Obsidian's first-run onboarding has to be completed by hand once. Until
 *    someone taps through the vault-creation flow, the app sits on its welcome
 *    screen, `layoutReady` never becomes true, and setup fails after the FULL
 *    timeout with `Obsidian layout did not become ready`.
 */
const SCREENSHOT_AVD_NAME = 'obsidian_screenshots';

/**
 * The Obsidian the desktop shots are photographed on, pinned deliberately.
 *
 * Nothing in these three frames depends on the Obsidian version for its CONTENT — they are this plugin's
 * settings tab, its rename notice, and its blocked notice against a stub installed by the suite itself —
 * but the CHROME around them does, and an unpinned capture photographs whatever the harness happens to
 * provision. Measured 2026-09-03: two back-to-back capture runs produced byte-identical PNGs
 * for all three shots, so the suite is deterministic, while both of the committed shots 2 and 3 differed
 * from those runs — the breadcrumb had moved from centred to left-aligned and the ribbon spacing had
 * tightened, because the harness had moved on to the Catalyst `obsidian-1.14.0.asar` since they were taken.
 * That is the whole of the "every run rewrites two shots" symptom this pin closes: not per-run noise, but a
 * committed set photographed on an Obsidian the harness no longer boots.
 *
 * `public-latest` rather than a fixed number, because a store screenshot should show the Obsidian a store
 * reader is running: following the public line keeps the chrome current and keeps a Catalyst build ahead of
 * public release out of the listing. It moves when Obsidian ships, which is a drift worth having — unlike
 * the harness's provisioning, it moves with the audience.
 *
 * This deliberately overrides the `OBSIDIAN_VERSION` escape hatch `@mnaoumov/obsidian-dev-toolkit` honours on
 * `integration-tests:desktop`, for the capture project only. A capture is not a test run, and a listing
 * photographed against an arbitrary version is the defect above.
 *
 * **There is deliberately NO installer pin here, unlike the sibling suite in
 * `obsidian-app-update-notifier`.** That one freezes `obsidianInstallerVersion` because its frame has to
 * show the installer BEHIND the app — the shot is of an update notice. No frame here reads the
 * installer version at all, so pinning it would be a constant nothing depends on.
 */
const CAPTURE_OBSIDIAN_VERSION = 'public-latest';

const APPIUM_URL = 'http://localhost:4723';

/**
 * This AVD is cold-booted and rarely used, so Obsidian's first layout on it is
 * far slower than on the well-warmed shared one; the 90s default expires while
 * it is still starting up.
 */
const LAYOUT_READY_TIMEOUT_IN_MILLISECONDS = 240_000;

/**
 * The demo-vault button suite. It drives a real desktop Obsidian like the desktop project, but opens
 * a copy of the in-repo `demo-vault/` rather than an empty vault — hence its own `globalSetup` — and
 * needs its own suffix so the desktop project does not also collect it and open it against a vault
 * with no notes in it.
 */
const DEMO_VAULT_TEST_FILES = 'src/**/*.demo-vault.integration.test.ts';

/**
 * The Node-side helpers the integration suites share, such as
 * `src/settings/settings-snapshot.integration-helper.ts`.
 *
 * They are not `*.test.ts`, so the shared `coverageExclude` does not reach them, and the coverage gate runs
 * `unit-tests` only — where these never execute. Left in the report they would sit at 0% and drag the 100%
 * gate down with nothing able to raise it, because their bodies are `evalInObsidian` callbacks that only
 * ever run on the far side of the transport, inside a real Obsidian.
 */
const INTEGRATION_HELPER_FILES = 'src/**/*.integration-helper.ts';

/**
 * One `it` per note runs every button in that note, and each button re-opens the note, walks the
 * preview to find itself and then waits up to 15s for a result. A note with a dozen buttons therefore
 * blows well past the desktop project's 30s default — which fails the whole note with a bare vitest
 * timeout instead of naming the button that actually misbehaved.
 */
const DEMO_VAULT_TIMEOUT_IN_MILLISECONDS = 600_000;

/**
 * The desktop transport's per-command budget.
 *
 * A whole `evalInObsidian` callback is ONE `Runtime.evaluate`, so this bounds the entire staging + waiting +
 * assertion sequence a suite runs inside Obsidian, not a single round trip. The transport's own default is
 * 30s, which silently truncates any suite that raises its per-test budget to do real work: such a call is
 * killed at 30s while vitest is still waiting, and reported as `CDP command timed out ... Runtime.evaluate`,
 * naming neither the `waitUntil` that was pending nor the assertion that never ran.
 *
 * Set above the largest per-test budget in the suite, so the overrun is always reported by vitest, which
 * knows what was being awaited. Nothing hangs longer for it: vitest's own timeout is the backstop.
 *
 * **It is a backstop, NOT a budget a closure may spend.** This used to be justified by the note-move suites,
 * which moved thirty attachments and waited for the rewrite inside one call — and they each declared
 * 240 000 ms, i.e. exactly this number, so even raised it bounded nothing. They wait in Node now, one short
 * `pollInObsidian` `poll` at a time, and every closure in this repo is sized under the transport's 30s
 * DEFAULT rather than under this. That is what `obsidian-dev-toolkit/no-over-cap-wait-in-eval-in-obsidian`
 * enforces — at the default cap, with no per-project override — so a budget written against this number
 * would be red there, and would mean nothing on the Android and performance projects, which do not raise it.
 */
const CDP_COMMAND_TIMEOUT_IN_MILLISECONDS = 240_000;

export const config = defineObsidianPluginVitestConfig({
  customProjects(context: ObsidianPluginVitestConfigContext): TestProjectConfiguration[] {
    return [
      {
        test: {
          ...context.desktop,
          /*
           * Merged rather than assigned. `editContext` runs BEFORE this and has already put the CDP
           * transport and its `commandTimeoutInMilliseconds` on `context.desktop`; assigning a fresh
           * object here would silently drop that budget back to the transport's 30s default, for the one
           * project whose closures do the most waiting.
           */
          environmentOptions: {
            ...context.desktop.environmentOptions,
            obsidianTransport: {
              ...(context.desktop.environmentOptions?.['obsidianTransport'] as Record<string, unknown> | undefined),
              obsidianVersion: CAPTURE_OBSIDIAN_VERSION,
              type: 'obsidian-cdp'
            }
          },
          include: [DESKTOP_CAPTURE_TEST_FILES],
          name: 'capture-screenshots:desktop'
        }
      },
      {
        test: {
          ...context.desktop,
          include: [FILMS_CAPTURE_DESKTOP_TEST_FILES],
          name: 'capture-films:desktop',
          testTimeout: FILM_TIMEOUT_IN_MILLISECONDS
        }
      },
      {
        test: {
          ...context.android,
          environmentOptions: {
            obsidianTransport: {
              appiumUrl: APPIUM_URL,
              avdName: SCREENSHOT_AVD_NAME,
              layoutReadyTimeoutInMilliseconds: LAYOUT_READY_TIMEOUT_IN_MILLISECONDS,
              type: 'obsidian-android-appium'
            }
          },
          include: [ANDROID_CAPTURE_TEST_FILES],
          name: 'capture-screenshots:android'
        }
      },
      {
        test: {
          ...context.desktop,
          globalSetup: ['./scripts/demo-vault-global-setup.ts'],
          include: [DEMO_VAULT_TEST_FILES],
          name: 'integration-tests:demo-vault',
          testTimeout: DEMO_VAULT_TIMEOUT_IN_MILLISECONDS
        }
      }
    ];
  },

  /*
   * Seeds `@mnaoumov/obsidian-dev-toolkit`'s integration-test harness plugin alongside the plugin under test, so an
   * `evalInObsidian` closure reaches the whole library surface as `lib.<helper>` — `lib.lockResourceForPath`
   * and `lib.flushQueue` among them, which the suppression suites need to stage a foreign locked
   * transaction and to drain the handler's queue. Without it `lib` carries only the harness's own helpers.
   *
   * `integration-test-vitest-global-setup` REPLACES `obsidian-integration-testing/vitest-global-setup-plugin`
   * (it does everything that one does, plus the seeding) — listing both would create the vault twice.
   *
   * Edited here rather than per project because the context members are live: `customProjects` runs after
   * this and spreads `context.desktop` / `context.android`, so the capture projects inherit the same wiring.
   *
   * The two projects that bring their own `populate` keep their own `globalSetup`, which composes
   * `getIntegrationTestPluginPopulate()` in by hand instead: `integration-tests:demo-vault` populates the
   * demo vault, `integration-tests:desktop-performance` the two bulk-delete folders and the seeded
   * `shouldHandleDeletions`. Their `setupFiles` are still the shared pair.
   */
  editContext(context: ObsidianPluginVitestConfigContext): void {
    context.coverageExclude.push(INTEGRATION_HELPER_FILES);

    const sharedSetupFiles = [
      'obsidian-integration-testing/vitest-setup',
      '@mnaoumov/obsidian-dev-toolkit/integration-test-setup'
    ];

    for (const project of [context.android, context.desktop, context.desktopPerformance]) {
      project.globalSetup = ['@mnaoumov/obsidian-dev-toolkit/integration-test-vitest-global-setup'];
      project.setupFiles = [...sharedSetupFiles];
    }

    /*
     * Merged rather than assigned: the context seeds `obsidianTransport.obsidianVersion` here when the
     * `OBSIDIAN_VERSION` environment variable is set, and overwriting the object would drop the pin.
     */
    context.desktop.environmentOptions = {
      ...context.desktop.environmentOptions,
      obsidianTransport: {
        ...(context.desktop.environmentOptions?.['obsidianTransport'] as Record<string, unknown> | undefined),
        commandTimeoutInMilliseconds: CDP_COMMAND_TIMEOUT_IN_MILLISECONDS,
        type: 'obsidian-cdp'
      }
    };

    context.desktopPerformance.globalSetup = ['./scripts/vitest-global-setup-performance.ts'];
  }
});
