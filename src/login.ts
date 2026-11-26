import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { chromium } from 'playwright';
import { loadConfig } from './config.js';

const ICLICKER_HOME_URL = 'https://student.iclicker.com/';
const DASHBOARD_URL_REGEX = /student\.iclicker\.com\/#\/courses?/i;

async function main(): Promise<void> {
  const config = loadConfig({ requireCourse: false });
  const userDataDir = path.resolve(config.userDataDir);
  fs.mkdirSync(userDataDir, { recursive: true });

  console.log(`[login] Launching headed Chromium with persistent profile: ${userDataDir}`);
  const context = await chromium.launchPersistentContext(userDataDir, {
    headless: false,
  });

  const page = context.pages()[0] ?? (await context.newPage());
  await page.goto(ICLICKER_HOME_URL, { waitUntil: 'domcontentloaded' });

  console.log('[login] Complete SSO/login in the browser.');
  console.log('[login] It will auto-save once you reach the courses dashboard (or press ENTER to save manually).');

  let browserClosed = false;
  await new Promise<void>((resolve) => {
    let settled = false;
    const rl = readline.createInterface({
      input: process.stdin,
      output: process.stdout,
    });

    const finish = (closed = false) => {
      if (settled) return;
      settled = true;
      browserClosed = closed;
      rl.close();
      resolve();
    };

    rl.once('line', () => finish(false));
    context.once('close', () => finish(true));

    page
      .waitForURL(DASHBOARD_URL_REGEX, { timeout: 0 })
      .then(async () => {
        if (settled) return;
        console.log('[login] Courses dashboard detected! Waiting 2s for session storage to settle...');
        await new Promise((r) => setTimeout(r, 2000));
        finish(false);
      })
      .catch(() => undefined);
  });

  if (!browserClosed) {
    const storageStatePath = path.join(userDataDir, 'storage-state.json');
    await context.storageState({ path: storageStatePath }).catch((err) => {
      console.warn('[login] Could not export storage-state.json:', err);
    });
  }

  await context.close().catch(() => undefined);
  console.log(`[login] Session state saved to ${userDataDir}.`);
}

main().catch((err) => {
  console.error('[login] Fatal error:', err);
  process.exit(1);
});
