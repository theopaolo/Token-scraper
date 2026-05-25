import { chromium } from 'playwright';
import { existsSync } from 'fs';
import * as readline from 'readline';

function prompt(question) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  return new Promise(resolve => rl.question(question, ans => { rl.close(); resolve(ans); }));
}

export async function loginInteractive({ loginUrl, sessionFile }) {
  const browser = await chromium.launch({ headless: false, slowMo: 50 });
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    userAgent:
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
  });

  const page = await context.newPage();
  await page.goto(loginUrl, { waitUntil: 'domcontentloaded' });

  console.log('\n  ─────────────────────────────────────────────────────');
  console.log('  A browser window has opened. Log in to the site,');
  console.log('  then come back here and press Enter to save the session.');
  console.log('  ─────────────────────────────────────────────────────');
  await prompt('  → Press Enter when ready: ');

  await context.storageState({ path: sessionFile });
  await browser.close();

  return sessionFile;
}

export async function loginWithCredentials({ loginUrl, sessionFile, email, password }) {
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    userAgent:
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
  });

  const page = await context.newPage();
  await page.goto(loginUrl, { waitUntil: 'domcontentloaded' });

  try {
    await page.waitForSelector('input[type="email"], input[name="email"], input[id*="email"], input[name="username"], input[id*="username"]', { timeout: 8000 });
    const emailInput = await page.$('input[type="email"], input[name="email"], input[id*="email"], input[name="username"], input[id*="username"]');
    if (emailInput) await emailInput.fill(email);

    await page.fill('input[type="password"]', password);
    await page.click('button[type="submit"]');
    await page.waitForNavigation({ waitUntil: 'networkidle', timeout: 15000 });
  } catch {
    await browser.close();
    throw new Error('Auto-login failed — form selectors may differ. Try "Open browser" mode instead.');
  }

  await context.storageState({ path: sessionFile });
  await browser.close();

  return sessionFile;
}

export function hasSession(sessionFile) {
  return existsSync(sessionFile);
}
