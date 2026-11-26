import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { chromium } from 'playwright';
import { loadConfig } from './config.js';

const ICLICKER_HOME_URL = 'https://student.iclicker.com/';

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

  console.log('[login] Complete SSO/login in the browser until you reach the courses dashboard.');
  console.log('[login] Press ENTER in this terminal while the browser is still open to save and exit.');

  await new Promise<void>((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      rl.close();
      resolve();
    };

    const rl = readline.createInterface({
      input: process.stdin,
      output: process.stdout,
    });

    rl.once('line', finish);
    context.once('close', finish);
  });

  const storageStatePath = path.join(userDataDir, 'storage-state.json');
  await context.storageState({ path: storageStatePath }).catch((err) => {
    console.warn('[login] Could not export storage-state.json (browser may already be closed):', err);
  });

  await context.close().catch(() => undefined);
  console.log(`[login] Session state saved to ${userDataDir} (including storage-state.json).`);
}

main().catch((err) => {
  console.error('[login] Fatal error:', err);
  process.exit(1);
});
