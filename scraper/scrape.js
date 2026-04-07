/**
 * scrape.js
 * Visits each route in config.json using the saved session,
 * extracts computed design tokens from the DOM, and writes
 * a raw token pool to output/tokens.raw.json.
 *
 * Each token value is tagged with { route, label, selector, tag, classes }
 * so the report can show exactly where each token was found.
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
 * routeMeta is passed in as a plain object { path, label }.
 */
function extractTokensFromPage(selectors, routeMeta) {
  const pool = {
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

  // ── CSS custom properties ──────────────────────────────────────────────────
  for (const sheet of document.styleSheets) {
    try {
      for (const rule of sheet.cssRules) {
        if (rule.style) {
          for (const prop of rule.style) {
            if (prop.startsWith('--')) {
              const val = rule.style.getPropertyValue(prop).trim();
              if (val) pool.cssVars.push({ name: prop, value: val, route: routeMeta.path, routeLabel: routeMeta.label });
            }
          }
        }
      }
    } catch { /* cross-origin sheets */ }
  }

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
    'border-radius',
    'z-index',
    'transition',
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

  // Build a short human-readable label for an element
  function elementLabel(el) {
    const tag = el.tagName.toLowerCase();
    const id  = el.id ? `#${el.id}` : '';
    // Take first 2 meaningful classes (skip utility noise like 'sc-xxx')
    const classes = [...el.classList]
      .filter(c => c.length > 2 && !c.match(/^(sc-|css-|js-)/))
      .slice(0, 2)
      .map(c => `.${c}`)
      .join('');
    return `${tag}${id}${classes}`;
  }

  for (const selector of selectors) {
    let elements;
    try { elements = document.querySelectorAll(selector); } catch { continue; }

    for (const el of elements) {
      const style   = getComputedStyle(el);
      const tag     = el.tagName.toLowerCase();
      const cls     = [...el.classList].join(' ');
      const label   = elementLabel(el);
      const context = { route: routeMeta.path, routeLabel: routeMeta.label, selector, tag, cls, label };

      for (const prop of props) {
        const val = style.getPropertyValue(prop).trim();
        if (!val || val === 'none' || val === 'normal' || val === 'auto' || val === '0px') continue;

        if (colorProps.has(prop)) {
          const c = parseColor(val);
          if (c) pool.colors.push({ value: c, prop, ...context });
        }

        if (spacingProps.has(prop)) {
          pool.spacings.push({ value: val, prop, ...context });
        }

        if (prop === 'font-family')    pool.fontFamilies.push({ value: val, ...context });
        if (prop === 'font-size')      pool.fontSizes.push({ value: val, ...context });
        if (prop === 'font-weight')    pool.fontWeights.push({ value: val, ...context });
        if (prop === 'line-height')    pool.lineHeights.push({ value: val, ...context });
        if (prop === 'letter-spacing') pool.letterSpacings.push({ value: val, ...context });
        if (prop === 'border-radius')  pool.radii.push({ value: val, ...context });

        if (prop === 'box-shadow' || prop === 'text-shadow') {
          pool.shadows.push({ value: val, prop, ...context });
        }

        if (prop === 'z-index' && val !== 'auto') {
          pool.zIndices.push({ value: val, ...context });
        }

        if (prop === 'transition') {
          pool.transitions.push({ value: val, ...context });
        }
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

  // Deduplicate CSS vars by name (keep last value, preserve route info)
  const varMap = {};
  for (const v of merged.cssVars) {
    if (!varMap[v.name]) varMap[v.name] = { ...v, routes: [] };
    if (!varMap[v.name].routes.includes(v.routeLabel)) {
      varMap[v.name].routes.push(v.routeLabel);
    }
  }
  merged.cssVars = Object.values(varMap);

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

      // Wait for app to render
      try {
        await page.waitForSelector(config.waitFor, { timeout: 10000 });
      } catch {
        warn(`Selector "${config.waitFor}" not found on ${route.label} — continuing anyway`);
      }

      // Scroll to trigger lazy-loaded elements
      await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight / 2));
      await page.waitForTimeout(800);
      await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
      await page.waitForTimeout(800);
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.waitForTimeout(400);

      // Take a thumbnail screenshot for the report
      const screenshotPath = `./output/screenshot-${route.label.toLowerCase().replace(/\s+/g, '-')}.png`;
      await page.screenshot({ path: screenshotPath, clip: { x: 0, y: 0, width: 1440, height: 900 } });
      ok(`Screenshot saved → ${screenshotPath}`);

      // Extract tokens — pass routeMeta as a plain serialisable object
      const routeMeta = { path: route.path, label: route.label };
      const pool = await page.evaluate(extractTokensFromPage, selectors, routeMeta);
      pools.push(pool);

      ok(`${route.label}: ${pool.colors.length} color values, ${pool.cssVars.length} CSS vars`);

    } catch (err) {
      warn(`Failed to scrape ${route.label}: ${err.message}`);
    } finally {
      await page.close();
    }
  }

  await browser.close();

  const merged = mergePools(pools);
  const outPath = './output/tokens.raw.json';
  writeFileSync(outPath, JSON.stringify(merged, null, 2));

  log('Raw token pool saved →');
  info(outPath);
  info(`Colors:     ${merged.colors.length} raw values`);
  info(`CSS vars:   ${merged.cssVars.length}`);
  info(`Font sizes: ${merged.fontSizes.length}`);
  info(`Spacings:   ${merged.spacings.length}`);
  info(`Radii:      ${merged.radii.length}`);
  info(`Shadows:    ${merged.shadows.length}`);
  console.log('\n  → Run next: npm run export\n');
}

scrape().catch(err => {
  console.error('\n  ✗  Scrape failed:', err.message);
  process.exit(1);
});
