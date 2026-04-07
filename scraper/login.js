/**
 * login.js
 * Opens a headed browser, lets you log in to Precious Plastic Community,
 * then saves the session so all future scrapes reuse it silently.
 *
 * Usage:
 *   node scraper/login.js
 */

import { chromium } from 'playwright';
import { readFileSync } from 'fs';
import { mkdirSync } from 'fs';
import * as readline from 'readline';
import 'dotenv/config';

const config = JSON.parse(readFileSync('./config.json', 'utf8'));

// ─── Helpers ────────────────────────────────────────────────────────────────

function prompt(question) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  return new Promise(resolve => rl.question(question, ans => { rl.close(); resolve(ans); }));
}

function log(msg)  { console.log(`\n  ✦  ${msg}`); }
function ok(msg)   { console.log(`  ✓  ${msg}`); }
function warn(msg) { console.log(`  ⚠  ${msg}`); }

// ─── Main ────────────────────────────────────────────────────────────────────

async function login() {
  mkdirSync('./profiles', { recursive: true });

  log('Launching browser…');
  const browser = await chromium.launch({ headless: false, slowMo: 50 });
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    userAgent:
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
  });

  const page = await context.newPage();

  // ── Auto-fill if credentials are in .env ──────────────────────────────────
  const email    = process.env.PP_EMAIL;
  const password = process.env.PP_PASSWORD;

  log(`Navigating to ${config.loginUrl}`);
  await page.goto(config.loginUrl, { waitUntil: 'domcontentloaded' });

  if (email && password) {
    log('Credentials found in .env — attempting auto-fill…');
    try {
      // Wait for the login form (adjust selectors if the site changes)
      await page.waitForSelector('input[type="email"], input[name="email"], input[id*="email"]', { timeout: 8000 });

      await page.fill('input[type="email"], input[name="email"], input[id*="email"]', email);
      await page.fill('input[type="password"]', password);
      await page.click('button[type="submit"]');

      ok('Credentials submitted. Waiting for redirect…');
    } catch {
      warn('Auto-fill failed (form selectors may have changed). Please log in manually in the browser window.');
    }
  } else {
    warn('No credentials in .env — please log in manually in the browser window that just opened.');
    warn('Tip: copy .env.example → .env and fill in your credentials for auto-fill next time.');
  }

  // ── Wait for you to confirm you're logged in ──────────────────────────────
  console.log('\n  ─────────────────────────────────────────────────────');
  console.log('  Once you are fully logged in and see the main app,');
  console.log('  come back here and press Enter to save the session.');
  console.log('  ─────────────────────────────────────────────────────');
  await prompt('  → Press Enter when ready: ');

  // ── Save session ──────────────────────────────────────────────────────────
  await context.storageState({ path: config.sessionFile });
  ok(`Session saved to ${config.sessionFile}`);
  ok('You can now run: npm run scrape');

  await browser.close();
}

login().catch(err => {
  console.error('\n  ✗  Login failed:', err.message);
  process.exit(1);
});
