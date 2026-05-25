#!/usr/bin/env node

import * as p from '@clack/prompts';
import { chromium } from 'playwright';
import { mkdirSync, writeFileSync, existsSync } from 'fs';
import { execSync } from 'child_process';
import { extractTokensFromPage, mergePools } from './scraper/scrape-core.js';
import {
  clusterColors, nameColors, normalizeTypography,
  normalizeSpacing, normalizeRadii, normalizeShadows, normalizeCssVars,
} from './scraper/normalize.js';
import { writeCSS, writeW3C, writeFigma, writeMarkdown, writeReport } from './scraper/output.js';
import { loginInteractive, loginWithCredentials, hasSession } from './scraper/auth.js';
import 'dotenv/config';

const DEFAULT_SELECTORS = [
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
  'p', 'a', 'button', 'input', 'select', 'textarea',
  'nav', 'header', 'footer', 'aside', 'main', 'section',
  '[role="dialog"]', '[role="alertdialog"]',
  '[role="card"]', '[role="tooltip"]', '[role="badge"]',
  'table', 'th', 'td', 'img', 'svg',
  "[class*='card']", "[class*='badge']", "[class*='tag']",
  "[class*='btn']", "[class*='button']",
  "[class*='modal']", "[class*='sidebar']",
  "[class*='toast']", "[class*='alert']",
  "[class*='chip']", "[class*='pill']",
  'div', 'span', 'li', 'ul', 'ol',
];

const SESSION_DIR = './profiles';
const SESSION_FILE = `${SESSION_DIR}/session.json`;

async function main() {
  console.clear();

  p.intro('Token Scraper');

  // ── 1. URL ─────────────────────────────────────────────────────────────────

  const url = await p.text({
    message: 'What is the URL to scrape?',
    placeholder: 'https://example.com',
    validate: (val) => {
      try { new URL(val); } catch { return 'Please enter a valid URL'; }
    },
  });
  if (p.isCancel(url)) { p.cancel('Cancelled.'); process.exit(0); }

  let parsed;
  try { parsed = new URL(url); } catch { p.cancel('Invalid URL.'); process.exit(1); }
  const baseUrl = `${parsed.protocol}//${parsed.host}`;

  // ── 2. Additional routes ───────────────────────────────────────────────────

  const routesInput = await p.text({
    message: 'Additional routes to scrape? (comma-separated, leave empty for just the URL)',
    placeholder: '/about, /pricing, /docs',
    defaultValue: '',
  });
  if (p.isCancel(routesInput)) { p.cancel('Cancelled.'); process.exit(0); }

  let routes = [];
  if (parsed.pathname !== '/') routes.push(parsed.pathname);
  if (routesInput) {
    routes.push(...routesInput.split(',').map(r => r.trim()).filter(Boolean));
  }
  if (!routes.length) routes = ['/'];

  // ── 3. Authentication ──────────────────────────────────────────────────────

  const needsAuth = await p.confirm({
    message: 'Does this site require authentication?',
    initialValue: false,
  });
  if (p.isCancel(needsAuth)) { p.cancel('Cancelled.'); process.exit(0); }

  let sessionFile = null;

  if (needsAuth) {
    const authMethod = await p.select({
      message: 'How would you like to authenticate?',
      options: [
        { value: 'browser',     label: 'Open browser',     hint: 'log in manually in a browser window' },
        { value: 'credentials', label: 'Enter credentials', hint: 'email/username + password' },
        { value: 'env',         label: 'Use .env file',     hint: 'reads AUTH_EMAIL and AUTH_PASSWORD from .env' },
        { value: 'session',     label: 'Reuse session',     hint: 'use a previously saved session' },
      ],
    });
    if (p.isCancel(authMethod)) { p.cancel('Cancelled.'); process.exit(0); }

    mkdirSync(SESSION_DIR, { recursive: true });

    const loginUrl = await p.text({
      message: 'What is the login page URL?',
      placeholder: `${baseUrl}/login`,
      defaultValue: `${baseUrl}/login`,
    });
    if (p.isCancel(loginUrl)) { p.cancel('Cancelled.'); process.exit(0); }

    if (authMethod === 'browser') {
      const s = p.spinner();
      s.start('Opening browser for login...');
      s.stop('Browser opened');
      try {
        sessionFile = await loginInteractive({ loginUrl, sessionFile: SESSION_FILE });
        p.log.success('Session saved successfully');
      } catch (err) {
        p.log.error(`Login failed: ${err.message}`);
        process.exit(1);
      }

    } else if (authMethod === 'credentials') {
      const email = await p.text({
        message: 'Email or username:',
        placeholder: 'user@example.com',
      });
      if (p.isCancel(email)) { p.cancel('Cancelled.'); process.exit(0); }

      const password = await p.password({
        message: 'Password:',
      });
      if (p.isCancel(password)) { p.cancel('Cancelled.'); process.exit(0); }

      const s = p.spinner();
      s.start('Logging in...');
      try {
        sessionFile = await loginWithCredentials({ loginUrl, sessionFile: SESSION_FILE, email, password });
        s.stop('Logged in successfully');
      } catch (err) {
        s.stop('Login failed');
        p.log.error(err.message);
        process.exit(1);
      }

    } else if (authMethod === 'env') {
      const email = process.env.AUTH_EMAIL;
      const password = process.env.AUTH_PASSWORD;
      if (!email || !password) {
        p.log.error('AUTH_EMAIL and AUTH_PASSWORD must be set in .env');
        process.exit(1);
      }
      const s = p.spinner();
      s.start('Logging in with .env credentials...');
      try {
        sessionFile = await loginWithCredentials({ loginUrl, sessionFile: SESSION_FILE, email, password });
        s.stop('Logged in successfully');
      } catch (err) {
        s.stop('Login failed');
        p.log.error(err.message);
        process.exit(1);
      }

    } else if (authMethod === 'session') {
      if (!hasSession(SESSION_FILE)) {
        p.log.error(`No saved session found at ${SESSION_FILE}. Use another auth method first.`);
        process.exit(1);
      }
      sessionFile = SESSION_FILE;
      p.log.success('Using saved session');
    }
  }

  // ── 4. Stylelint ───────────────────────────────────────────────────────────

  const useLint = await p.confirm({
    message: 'Run stylelint to clean up the CSS output?',
    initialValue: true,
  });
  if (p.isCancel(useLint)) { p.cancel('Cancelled.'); process.exit(0); }

  // ── 5. Output formats ──────────────────────────────────────────────────────

  const outputs = await p.multiselect({
    message: 'Which output formats do you want?',
    options: [
      { value: 'css',    label: 'CSS custom properties',  hint: 'tokens.css — :root { --token: value }' },
      { value: 'w3c',    label: 'W3C Design Tokens JSON', hint: 'tokens.json — standard format' },
      { value: 'figma',  label: 'Figma Tokens Studio',    hint: 'tokens-figma.json — for Tokens Studio plugin' },
      { value: 'md',     label: 'Design system reference', hint: 'design-system.md — markdown doc' },
      { value: 'report', label: 'HTML visual report',     hint: 'report.html — interactive token gallery' },
    ],
    required: true,
    initialValues: ['css'],
  });
  if (p.isCancel(outputs)) { p.cancel('Cancelled.'); process.exit(0); }

  // ── 6. Output directory ────────────────────────────────────────────────────

  const outputDir = await p.text({
    message: 'Output directory:',
    placeholder: './output',
    defaultValue: './output',
  });
  if (p.isCancel(outputDir)) { p.cancel('Cancelled.'); process.exit(0); }

  // ── Scrape ─────────────────────────────────────────────────────────────────

  mkdirSync(outputDir, { recursive: true });

  const s = p.spinner();
  s.start('Launching browser...');

  const browser = await chromium.launch({ headless: true });
  const contextOptions = {
    viewport: { width: 1440, height: 900 },
    userAgent:
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
  };
  if (sessionFile) contextOptions.storageState = sessionFile;

  const context = await browser.newContext(contextOptions);

  const pools = [];
  const routeLabels = [];

  for (const route of routes) {
    const fullUrl = route.startsWith('http') ? route : baseUrl + route;
    const label = route === '/' ? 'Home' : route.replace(/^\//, '').replace(/\//g, '-');
    routeLabels.push(label);

    s.message(`Scraping ${label}...`);

    const page = await context.newPage();
    try {
      await page.goto(fullUrl, { waitUntil: 'networkidle', timeout: 30000 });

      await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight / 2));
      await page.waitForTimeout(600);
      await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
      await page.waitForTimeout(600);
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.waitForTimeout(300);

      const screenshotPath = `${outputDir}/screenshot-${label.toLowerCase()}.png`;
      await page.screenshot({ path: screenshotPath, clip: { x: 0, y: 0, width: 1440, height: 900 } });

      const routeMeta = { path: route, label };
      const pool = await page.evaluate(extractTokensFromPage, {
        selectors: DEFAULT_SELECTORS,
        routeMeta,
      });
      pools.push(pool);
    } catch (err) {
      p.log.warn(`Failed to scrape ${label}: ${err.message}`);
    } finally {
      await page.close();
    }
  }

  await browser.close();

  if (!pools.length) {
    s.stop('Scraping failed');
    p.log.error('No pages were scraped successfully.');
    process.exit(1);
  }

  s.stop(`Scraped ${pools.length} page(s)`);

  // ── Normalize ──────────────────────────────────────────────────────────────

  const s2 = p.spinner();
  s2.start('Normalizing tokens...');

  const merged = mergePools(pools);

  const clusters = clusterColors(merged.colors);
  const colorTokens = nameColors(clusters);
  const typographyTokens = normalizeTypography(merged);
  const spacingTokens = normalizeSpacing(merged.spacings);
  const radiiTokens = normalizeRadii(merged.radii);
  const shadowTokens = normalizeShadows(merged.shadows);
  const cssVarTokens = normalizeCssVars(merged.cssVars);

  const flatTokens = {
    ...colorTokens,
    ...typographyTokens,
    ...spacingTokens,
    ...radiiTokens,
    ...shadowTokens,
    ...cssVarTokens,
  };

  const totalTokens = Object.keys(flatTokens).length;

  s2.stop(`Found ${totalTokens} tokens`);

  // ── Export ─────────────────────────────────────────────────────────────────

  const s3 = p.spinner();
  s3.start('Writing output files...');

  writeFileSync(`${outputDir}/tokens.raw.json`, JSON.stringify(merged, null, 2));

  const writtenFiles = [];

  if (outputs.includes('css')) {
    writtenFiles.push(writeCSS(flatTokens, baseUrl, outputDir));
  }
  if (outputs.includes('w3c')) {
    writtenFiles.push(writeW3C(flatTokens, outputDir));
  }
  if (outputs.includes('figma')) {
    writtenFiles.push(writeFigma(flatTokens, outputDir));
  }
  if (outputs.includes('md')) {
    writtenFiles.push(writeMarkdown(flatTokens, baseUrl, routeLabels, outputDir));
  }
  if (outputs.includes('report')) {
    writtenFiles.push(writeReport(flatTokens, merged.snapshots ?? [], baseUrl, routeLabels, outputDir));
  }

  s3.stop('Files written');

  // ── Stylelint ──────────────────────────────────────────────────────────────

  if (useLint && outputs.includes('css')) {
    const s4 = p.spinner();
    s4.start('Running stylelint...');
    try {
      execSync(`npx stylelint "${outputDir}/tokens.css" --fix --config .stylelintrc.json`, {
        stdio: 'pipe', cwd: process.cwd(),
      });
      s4.stop('Stylelint passed');
    } catch {
      s4.stop('Stylelint applied fixes');
    }
  }

  // ── Summary ────────────────────────────────────────────────────────────────

  p.note(
    [
      `Source:  ${baseUrl}`,
      `Routes:  ${routeLabels.join(', ')}`,
      `Tokens:  ${totalTokens}`,
      `  Colors:      ${Object.keys(colorTokens).length}`,
      `  Typography:  ${Object.keys(typographyTokens).length}`,
      `  Spacing:     ${Object.keys(spacingTokens).length}`,
      `  Radii:       ${Object.keys(radiiTokens).length}`,
      `  Shadows:     ${Object.keys(shadowTokens).length}`,
      `  CSS vars:    ${Object.keys(cssVarTokens).length}`,
      '',
      ...writtenFiles.map(f => `  ${f}`),
    ].join('\n'),
    'Done'
  );

  p.outro('Tokens extracted successfully!');
}

main().catch(err => {
  p.log.error(err.message);
  process.exit(1);
});
