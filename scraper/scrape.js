/**
 * scrape.js
 * Visits each route in config.json using the saved session,
 * extracts computed design tokens from the DOM, and writes
 * a raw token pool to output/tokens.raw.json.
 *
 * Usage:
 *   node scraper/scrape.js
 */

import { chromium } from 'playwright';
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'fs';
import 'dotenv/config';

const config = JSON.parse(readFileSync('./config.json', 'utf8'));

// ─── Helpers ─────────────────────────────────────────────────────────────────

function log(msg)   { console.log(`\n  ✦  ${msg}`); }
function ok(msg)    { console.log(`  ✓  ${msg}`); }
function warn(msg)  { console.log(`  ⚠  ${msg}`); }
function info(msg)  { console.log(`     ${msg}`); }

function checkSession() {
  if (!existsSync(config.sessionFile)) {
    console.error('\n  ✗  No session found. Run first:\n\n     npm run login\n');
    process.exit(1);
  }
}

// ─── DOM evaluation (runs inside the browser) ────────────────────────────────

/**
 * This function is serialised and executed inside the page context.
 * It must be self-contained (no imports).
 */
function extractTokensFromPage(selectors) {
  const seen = new Set();
  const pool = {
    colors:       [],
    fontFamilies: [],
    fontSizes:    [],
    fontWeights:  [],
    lineHeights:  [],
    letterSpacings:[],
    spacings:     [],
    radii:        [],
    shadows:      [],
    zIndices:     [],
    transitions:  [],
    cssVars:      [],
  };

  // ── CSS custom properties (already tokenised!) ─────────────────────────────
  for (const sheet of document.styleSheets) {
    try {
      for (const rule of sheet.cssRules) {
        if (rule.style) {
          for (const prop of rule.style) {
            if (prop.startsWith('--')) {
              const val = rule.style.getPropertyValue(prop).trim();
              if (val) pool.cssVars.push({ name: prop, value: val });
            }
          }
        }
      }
    } catch { /* cross-origin sheets */ }
  }

  // Also grab vars from :root inline
  const rootStyle = getComputedStyle(document.documentElement);
  // (covered by the loop above in most cases)

  // ── Computed styles per element ────────────────────────────────────────────
  const props = [
    'color', 'background-color', 'border-color',
    'outline-color', 'text-decoration-color', 'caret-color',
    'box-shadow', 'text-shadow',
    'font-family', 'font-size', 'font-weight',
    'line-height', 'letter-spacing',
    'padding-top', 'padding-right', 'padding-bottom', 'padding-left',
    'margin-top', 'margin-right', 'margin-bottom', 'margin-left',
    'gap', 'row-gap', 'column-gap',
    'border-radius', 'border-top-left-radius',
    'border-top-right-radius', 'border-bottom-left-radius', 'border-bottom-right-radius',
    'z-index',
    'transition', 'animation',
  ];

  const colorProps = new Set([
    'color', 'background-color', 'border-color',
    'outline-color', 'text-decoration-color', 'caret-color',
  ]);
  const spacingProps = new Set([
    'padding-top', 'padding-right', 'padding-bottom', 'padding-left',
    'margin-top', 'margin-right', 'margin-bottom', 'margin-left',
    'gap', 'row-gap', 'column-gap',
  ]);

  function parseColor(val) {
    if (!val || val === 'transparent' || val === 'rgba(0, 0, 0, 0)') return null;
    return val;
  }

  function addUnique(arr, val) {
    if (val && !seen.has(arr + '|' + val)) {
      seen.add(arr + '|' + val);
      arr.push(val);
    }
  }

  for (const selector of selectors) {
    let elements;
    try { elements = document.querySelectorAll(selector); } catch { continue; }

    for (const el of elements) {
      const style = getComputedStyle(el);
      const tag   = el.tagName.toLowerCase();
      const cls   = [...el.classList].join(' ');

      for (const prop of props) {
        const val = style.getPropertyValue(prop).trim();
        if (!val || val === 'none' || val === 'normal' || val === 'auto') continue;

        // Colors
        if (colorProps.has(prop)) {
          const c = parseColor(val);
          if (c) pool.colors.push({ value: c, prop, tag, cls });
        }

        // Spacing
        if (spacingProps.has(prop)) {
          if (val !== '0px') pool.spacings.push({ value: val, prop, tag });
        }

        // Typography
        if (prop === 'font-family')   pool.fontFamilies.push({ value: val, tag });
        if (prop === 'font-size')     pool.fontSizes.push({ value: val, tag });
        if (prop === 'font-weight')   pool.fontWeights.push({ value: val, tag });
        if (prop === 'line-height')   pool.lineHeights.push({ value: val, tag });
        if (prop === 'letter-spacing' && val !== '0px') pool.letterSpacings.push({ value: val, tag });

        // Border radius
        if (prop === 'border-radius') pool.radii.push({ value: val, tag, cls });

        // Shadows
        if (prop === 'box-shadow' || prop === 'text-shadow') {
          pool.shadows.push({ value: val, prop, tag });
        }

        // Z-index
        if (prop === 'z-index' && val !== 'auto') {
          pool.zIndices.push({ value: val, tag, cls });
        }

        // Transitions
        if (prop === 'transition') pool.transitions.push({ value: val, tag });
      }
    }
  }

  return pool;
}

// ─── Session expiry detection ─────────────────────────────────────────────────

function isLoginPage(url) {
  return url.includes('/sign-in') || url.includes('/login') || url.includes('/auth');
}

// ─── Merge pools across routes ────────────────────────────────────────────────

function mergePools(pools) {
  const merged = {
    colors:        [],
    fontFamilies:  [],
    fontSizes:     [],
    fontWeights:   [],
    lineHeights:   [],
    letterSpacings:[],
    spacings:      [],
    radii:         [],
    shadows:       [],
    zIndices:      [],
    transitions:   [],
    cssVars:       [],
  };

  for (const pool of pools) {
    for (const key of Object.keys(merged)) {
      if (pool[key]) merged[key].push(...pool[key]);
    }
  }

  // Deduplicate CSS vars by name (keep last value)
  const varMap = {};
  for (const v of merged.cssVars) varMap[v.name] = v.value;
  merged.cssVars = Object.entries(varMap).map(([name, value]) => ({ name, value }));

  return merged;
}

// ─── Main ─────────────────────────────────────────────────────────────────────

async function scrape() {
  checkSession();
  mkdirSync('./output', { recursive: true });

  log('Launching headless browser…');
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({
    storageState: config.sessionFile,
    viewport: { width: 1440, height: 900 },
    userAgent:
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
  });

  const pools = [];
  const selectors = config.targetSelectors;

  for (const route of config.routes) {
    const url = config.baseUrl + route.path;
    log(`Scraping [${route.label}] → ${url}`);

    const page = await context.newPage();

    try {
      await page.goto(url, { waitUntil: 'networkidle', timeout: 30000 });

      // Session expiry check
      if (isLoginPage(page.url())) {
        warn('Session expired — redirect to login detected.');
        warn('Please run: npm run login');
        await browser.close();
        process.exit(1);
      }

      // Wait for the app to render
      try {
        await page.waitForSelector(config.waitFor, { timeout: 10000 });
      } catch {
        warn(`Selector "${config.waitFor}" not found on ${route.label} — continuing anyway`);
      }

      // Scroll to trigger lazy-loaded elements
      await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight / 2));
      await page.waitForTimeout(1000);
      await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
      await page.waitForTimeout(1000);

      // Extract tokens
      const pool = await page.evaluate(extractTokensFromPage, selectors);
      pools.push(pool);

      const colorCount = pool.colors.length;
      const varCount   = pool.cssVars.length;
      ok(`${route.label}: ${colorCount} color values, ${varCount} CSS vars collected`);

    } catch (err) {
      warn(`Failed to scrape ${route.label}: ${err.message}`);
    } finally {
      await page.close();
    }
  }

  await browser.close();

  // Merge & save raw output
  const merged = mergePools(pools);
  const outPath = './output/tokens.raw.json';
  writeFileSync(outPath, JSON.stringify(merged, null, 2));

  log('Raw token pool saved →');
  info(outPath);
  info(`Colors:       ${merged.colors.length} raw values`);
  info(`CSS vars:     ${merged.cssVars.length}`);
  info(`Font sizes:   ${merged.fontSizes.length}`);
  info(`Spacings:     ${merged.spacings.length}`);
  info(`Radii:        ${merged.radii.length}`);
  info(`Shadows:      ${merged.shadows.length}`);
  console.log('\n  → Run next: npm run export\n');
}

scrape().catch(err => {
  console.error('\n  ✗  Scrape failed:', err.message);
  process.exit(1);
});
