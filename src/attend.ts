import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium, type BrowserContext, type Page } from 'playwright';
import { loadConfig, type Config } from './config.js';
import { sendDiscordAlert } from './notify.js';
import {
  attemptDirectLogin,
  findChoiceButton,
  findCourseElement,
  findJoinButton,
  hasAnyMcButtons,
  isAuthExpired,
  isButtonSelected,
} from './selectors.js';

const ICLICKER_COURSES_URL = 'https://student.iclicker.com/#/courses';

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function randomIntInclusive(min: number, max: number): number {
  return Math.floor(Math.random() * (max - min + 1)) + min;
}

async function tryRecoverAuth(
  page: Page,
  context: BrowserContext,
  config: Config,
): Promise<boolean> {
  if (!config.iclickerEmail || !config.iclickerPassword) {
    return false;
  }

  console.log('[attend] Session expired; attempting automated direct login...');
  const loggedIn = await attemptDirectLogin(page, config.iclickerEmail, config.iclickerPassword);
  if (!loggedIn) {
    console.error('[attend] Automated direct login failed.');
    return false;
  }

  const storageStatePath = path.join(config.userDataDir, 'storage-state.json');
  await context.storageState({ path: storageStatePath }).catch((err) => {
    console.warn('[attend] Could not save refreshed storage-state.json:', err);
  });

  const targetUrl = config.courseUrl ?? ICLICKER_COURSES_URL;
  await page.goto(targetUrl, { waitUntil: 'domcontentloaded' });
  await page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => undefined);

  if (await isAuthExpired(page)) {
    return false;
  }

  console.log('[attend] Automated direct login succeeded and session refreshed.');
  return true;
}

async function handleAuthExpired(
  page: Page,
  context: BrowserContext,
  config: Config,
): Promise<number> {
  const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
  const screenshotPath = path.join(config.logsDir, `auth-expired-${timestamp}.png`);
  await page.screenshot({ path: screenshotPath, fullPage: true }).catch((err) => {
    console.error('[attend] Failed to capture auth-expired screenshot:', err);
  });

  console.error(`[attend] Authentication expired at ${page.url()}. Screenshot saved to ${screenshotPath}`);
  await sendDiscordAlert(
    config.discordWebhookUrl,
    'iClicker session expired — re-run login and sync-auth.sh',
  );
  await context.close().catch(() => undefined);
  return 1;
}

export async function runAttendance(config: Config): Promise<number> {
  fs.mkdirSync(config.userDataDir, { recursive: true });
  fs.mkdirSync(config.logsDir, { recursive: true });

  const courseLabel = config.courseName ?? config.courseUrl ?? 'Unknown Course';
  console.log(
    `[attend] Starting session for "${courseLabel}" (choice=${config.targetChoice}, duration=${config.durationMinutes}m)`,
  );

  const context = await chromium.launchPersistentContext(config.userDataDir, {
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  });

  const storageStatePath = path.join(config.userDataDir, 'storage-state.json');
  if (fs.existsSync(storageStatePath)) {
    try {
      const raw = fs.readFileSync(storageStatePath, 'utf-8');
      const state = JSON.parse(raw) as {
        cookies?: Parameters<BrowserContext['addCookies']>[0];
        origins?: Array<{ origin: string; localStorage: Array<{ name: string; value: string }> }>;
      };
      if (state.cookies && state.cookies.length > 0) {
        await context.addCookies(state.cookies);
      }
      if (state.origins && state.origins.length > 0) {
        await context.addInitScript((origins) => {
          const match = origins.find((o) => o.origin === window.location.origin);
          if (!match) return;
          for (const item of match.localStorage) {
            if (window.localStorage.getItem(item.name) === null) {
              window.localStorage.setItem(item.name, item.value);
            }
          }
        }, state.origins);
      }
      console.log('[attend] Loaded cross-platform storage-state.json.');
    } catch (err) {
      console.warn('[attend] Failed to load storage-state.json:', err);
    }
  }

  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[attend] Received ${signal}, closing browser context cleanly...`);
    await context.close().catch(() => undefined);
  };

  const onSigint = () => void shutdown('SIGINT');
  const onSigterm = () => void shutdown('SIGTERM');
  process.once('SIGINT', onSigint);
  process.once('SIGTERM', onSigterm);

  try {
    const page = context.pages()[0] ?? (await context.newPage());
    const targetUrl = config.courseUrl ?? ICLICKER_COURSES_URL;

    await page.goto(targetUrl, { waitUntil: 'domcontentloaded' });
    await page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => undefined);

    if (await isAuthExpired(page)) {
      const recovered = await tryRecoverAuth(page, context, config);
      if (!recovered) {
        return await handleAuthExpired(page, context, config);
      }
    }

    if (!config.courseUrl && config.courseName) {
      const courseEl = await findCourseElement(page, config.courseName);
      if (!courseEl) {
        console.warn(`[attend] Course "${config.courseName}" not immediately found on dashboard.`);
      } else {
        await courseEl.click();
        await page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => undefined);
        if (await isAuthExpired(page)) {
          const recovered = await tryRecoverAuth(page, context, config);
          if (!recovered) {
            return await handleAuthExpired(page, context, config);
          }
        }
      }
    }

    const startTime = Date.now();
    const endTime = startTime + config.durationMinutes * 60_000;
    let answeredCount = 0;
    let answeredCurrentPoll = false;
    let clickScheduled = false;

    await sendDiscordAlert(
      config.discordWebhookUrl,
      `Started ${courseLabel} (choice=${config.targetChoice}, duration=${config.durationMinutes}m)`,
    );

    while (!shuttingDown && Date.now() < endTime) {
      if (await isAuthExpired(page)) {
        const recovered = await tryRecoverAuth(page, context, config);
        if (!recovered) {
          return await handleAuthExpired(page, context, config);
        }
      }

      // 1. Check for Join / Join Session button
      const joinBtn = await findJoinButton(page);
      if (joinBtn) {
        console.log('[attend] Join button detected; waiting 1.5s before clicking...');
        await sleep(1500);
        if (shuttingDown) break;
        const stillVisible = await joinBtn.isVisible().catch(() => false);
        const stillEnabled = await joinBtn.isEnabled().catch(() => false);
        if (stillVisible && stillEnabled) {
          await joinBtn.click();
          console.log(`[attend] Clicked Join button at ${new Date().toISOString()}`);
          await sleep(config.pollIntervalMs);
          continue;
        }
      }

      // 2. Check for MC poll buttons
      const pollActive = await hasAnyMcButtons(page);
      if (!pollActive) {
        if (answeredCurrentPoll || clickScheduled) {
          console.log('[attend] Poll closed / waiting screen detected; resetting poll state.');
        }
        answeredCurrentPoll = false;
        clickScheduled = false;
      } else if (!answeredCurrentPoll && !clickScheduled) {
        const choiceBtn = await findChoiceButton(page, config.targetChoice);
        if (choiceBtn) {
          if (await isButtonSelected(choiceBtn)) {
            console.log(
              `[attend] Option ${config.targetChoice} is already selected; marking poll answered.`,
            );
            answeredCurrentPoll = true;
          } else {
            clickScheduled = true;
            const delayMs = randomIntInclusive(config.minDelayMs, config.maxDelayMs);
            console.log(
              `[attend] Active poll detected; scheduling click on "${config.targetChoice}" in ${delayMs}ms.`,
            );
            await sleep(delayMs);

            if (shuttingDown) break;

            const attached = await choiceBtn.isVisible().catch(() => false);
            const enabled = await choiceBtn.isEnabled().catch(() => false);
            const alreadySelected = await isButtonSelected(choiceBtn);

            if (attached && enabled && !alreadySelected) {
              await choiceBtn.click();
              answeredCount += 1;
              answeredCurrentPoll = true;
              console.log(
                `[attend] Selected "${config.targetChoice}" at ${new Date().toISOString()} (total answered: ${answeredCount})`,
              );
              await sendDiscordAlert(
                config.discordWebhookUrl,
                `Answered poll #${answeredCount} on ${courseLabel}: selected "${config.targetChoice}"`,
              );
            } else {
              console.log('[attend] Target button disappeared or became selected before click.');
              if (alreadySelected) {
                answeredCurrentPoll = true;
              }
            }
            clickScheduled = false;
          }
        }
      }

      const remaining = endTime - Date.now();
      if (remaining <= 0 || shuttingDown) break;
      await sleep(Math.min(config.pollIntervalMs, remaining));
    }

    await context.close().catch(() => undefined);
    await sendDiscordAlert(
      config.discordWebhookUrl,
      `Finished ${courseLabel}: answered ${answeredCount} polls`,
    );
    console.log(`[attend] Session complete. Answered ${answeredCount} polls.`);
    return 0;
  } finally {
    process.removeListener('SIGINT', onSigint);
    process.removeListener('SIGTERM', onSigterm);
    await context.close().catch(() => undefined);
  }
}

const isMain =
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href;

if (isMain) {
  const config = loadConfig({ requireCourse: true });
  runAttendance(config)
    .then((code) => {
      process.exit(code);
    })
    .catch((err) => {
      console.error('[attend] Fatal error:', err);
      process.exit(1);
    });
}
