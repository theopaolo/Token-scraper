/**
 * scrape.js
 * Visits each route in config.json using the saved session,
 * extracts computed design tokens + component snapshots from the DOM.
 *
 * Three passes per page:
 *   Phase 1 — all DOM elements in resting state (token values)
 *   Phase 2 — interactive elements in :hover/:focus/:active (token values)
 *   Phase 3 — component snapshots with all 4 states (for visual report)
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
 * Self-contained — no imports. Passed as a serialised string to the browser.
 */
function extractTokensFromPage({ selectors, routeMeta }) {

  // ── Pool ────────────────────────────────────────────────────────────────────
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
    snapshots:     [],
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
    } catch {}
  }

  // ── Token props ────────────────────────────────────────────────────────────
  const tokenProps = [
    'color', 'background-color', 'border-color',
    'outline-color', 'text-decoration-color', 'caret-color',
    'box-shadow', 'text-shadow',
    'font-family', 'font-size', 'font-weight',
    'line-height', 'letter-spacing',
    'padding-top', 'padding-right', 'padding-bottom', 'padding-left',
    'margin-top', 'margin-right', 'margin-bottom', 'margin-left',
    'gap', 'row-gap', 'column-gap',
    'border-radius', 'z-index', 'transition',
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

  // ── Appearance props captured per snapshot state ───────────────────────────
  const snapProps = [
    'background-color', 'color',
    'border-top-color', 'border-right-color', 'border-bottom-color', 'border-left-color',
    'border-top-width', 'border-right-width', 'border-bottom-width', 'border-left-width',
    'border-top-style', 'border-right-style', 'border-bottom-style', 'border-left-style',
    'border-radius',
    'box-shadow',
    'outline-color', 'outline-width', 'outline-style', 'outline-offset',
    'padding-top', 'padding-right', 'padding-bottom', 'padding-left',
    'font-size', 'font-weight', 'font-family', 'line-height', 'letter-spacing',
    'text-decoration-line', 'text-transform',
    'opacity', 'cursor',
  ];

  function parseColor(val) {
    if (!val || val === 'transparent' || val === 'rgba(0, 0, 0, 0)') return null;
    return val;
  }

  function elementLabel(el) {
    const tag = el.tagName.toLowerCase();
    const id  = el.id ? `#${el.id}` : '';
    const classes = [...el.classList]
      .filter(c => c.length > 2 && !c.match(/^(sc-|css-|js-|__s)/))
      .slice(0, 2).map(c => `.${c}`).join('');
    return `${tag}${id}${classes}`;
  }

  // ── Capture token properties from a computed style ─────────────────────────
  function captureProps(style, context) {
    for (const prop of tokenProps) {
      const val = style.getPropertyValue(prop).trim();
      if (!val || val === 'none' || val === 'normal' || val === 'auto') continue;

      if (colorProps.has(prop)) {
        const c = parseColor(val);
        if (c) pool.colors.push({ value: c, prop, ...context });
      }
      if (spacingProps.has(prop) && val !== '0px') {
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
      if (prop === 'transition') pool.transitions.push({ value: val, ...context });
    }
  }

  // ── Capture visual appearance snapshot for one state ──────────────────────
  function captureAppearance(el) {
    const style  = getComputedStyle(el);
    const result = {};
    for (const p of snapProps) {
      const v = style.getPropertyValue(p).trim();
      // Skip empties and transparents — keep 0px (valid for radius/padding)
      if (!v || v === 'none' || v === 'normal' || v === 'auto') continue;
      if (v === 'rgba(0, 0, 0, 0)' || v === 'transparent') continue;
      result[p] = v;
    }
    return result;
  }

  // ── Phase 1: all DOM elements, resting state ───────────────────────────────
  for (const selector of selectors) {
    let elements;
    try { elements = document.querySelectorAll(selector); } catch { continue; }
    for (const el of elements) {
      captureProps(getComputedStyle(el), {
        route: routeMeta.path, routeLabel: routeMeta.label,
        selector, tag: el.tagName.toLowerCase(),
        cls: [...el.classList].join(' '),
        label: elementLabel(el), state: 'default',
      });
    }
  }

  // ── Build pseudo-class stylesheet (shared by Phase 2 + 3) ─────────────────
  const pseudoStates = [
    { state: 'hover',  cls: '__s-hover'  },
    { state: 'focus',  cls: '__s-focus'  },
    { state: 'active', cls: '__s-active' },
  ];

  const ruleTexts = [];
  for (const sheet of document.styleSheets) {
    try {
      for (const rule of sheet.cssRules) {
        if (!rule.selectorText) continue;
        for (const { state, cls } of pseudoStates) {
          const pseudo = `:${state}`;
          if (rule.selectorText.includes(pseudo)) {
            const safe   = pseudo.replace(':', '\\:');
            const newSel = rule.selectorText.replace(new RegExp(safe, 'g'), `.${cls}`);
            ruleTexts.push(`${newSel} { ${rule.style.cssText} }`);
          }
        }
      }
    } catch {}
  }

  const pseudoSheet = document.createElement('style');
  pseudoSheet.textContent = ruleTexts.join('\n');
  document.head.appendChild(pseudoSheet);

  // ── Phase 2 + 3: interactive elements across all states ───────────────────
  const interactiveSels = [
    'button', 'a[href]', 'input', 'select', 'textarea',
    '[role="button"]',
    '[class*="badge"]', '[class*="tag"]', '[class*="chip"]', '[class*="pill"]',
  ];

  const seenSnapKeys = new Set();

  for (const sel of interactiveSels) {
    let els;
    try { els = document.querySelectorAll(sel); } catch { continue; }

    for (const el of Array.from(els).slice(0, 30)) {
      const tag   = el.tagName.toLowerCase();
      const cls   = [...el.classList].join(' ');
      const label = elementLabel(el);

      // Phase 2 — token capture per state
      for (const { state, cls: stateClass } of pseudoStates) {
        el.classList.add(stateClass);
        captureProps(getComputedStyle(el), {
          route: routeMeta.path, routeLabel: routeMeta.label,
          selector: sel, tag, cls, label, state: `:${state}`,
        });
        el.classList.remove(stateClass);
      }

      // Phase 3 — component snapshot (deduplicated by tag + first class + route)
      const firstClass = [...el.classList]
        .filter(c => c.length > 2 && !c.match(/^(sc-|css-|js-|__s)/))
        .slice(0, 1).join('');
      const snapKey = `${routeMeta.label}|${tag}|${firstClass}`;

      if (!seenSnapKeys.has(snapKey)) {
        seenSnapKeys.add(snapKey);

        const defaultStyles = captureAppearance(el);
        const stateStyles   = { default: defaultStyles };

        for (const { state, cls: stateClass } of pseudoStates) {
          el.classList.add(stateClass);
          const captured = captureAppearance(el);
          // Only store state if it differs from default
          if (JSON.stringify(captured) !== JSON.stringify(defaultStyles)) {
            stateStyles[state] = captured;
          }
          el.classList.remove(stateClass);
        }

        // Collect text — priority: aria-label > title > visible text (no icons) > placeholder > value
        function getElementText(el) {
          const aria = (el.getAttribute('aria-label') || '').trim();
          if (aria) return aria.slice(0, 60);

          const title = (el.getAttribute('title') || '').trim();
          if (title) return title.slice(0, 60);

          // Strip icon glyphs (SVG text, unicode symbols, single chars) from textContent
          const raw = (el.textContent || '').trim().replace(/\s+/g, ' ');
          // Remove characters outside basic latin + latin ext (catches most icon fonts / emoji)
          const clean = raw.replace(/[^\u0020-\u024F]+/g, '').trim();
          if (clean.length > 1) return clean.slice(0, 60);

          const ph = (el.getAttribute('placeholder') || '').trim();
          if (ph) return ph.slice(0, 60);

          const val = (el.getAttribute('value') || '').trim();
          if (val) return val.slice(0, 60);

          return null; // will be filtered out
        }
        const text = getElementText(el);

        // Skip icon-only snapshots — they have no label and only show a blank box
        if (!text) continue;

        pool.snapshots.push({
          tag,
          text,
          type:        el.getAttribute('type')        || null,
          placeholder: el.getAttribute('placeholder') || null,
          role:        el.getAttribute('role')        || null,
          route:       routeMeta.path,
          routeLabel:  routeMeta.label,
          states:      stateStyles,
        });
      }
    }
  }

  pseudoSheet.remove();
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
    snapshots:     [],
  };

  for (const pool of pools) {
    for (const key of Object.keys(merged)) {
      if (pool[key]) merged[key].push(...pool[key]);
    }
  }

  // Deduplicate CSS vars by name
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

  const pools    = [];
  const selectors = config.targetSelectors;

  for (const route of config.routes) {
    const url = config.baseUrl + route.path;
    log(`Scraping [${route.label}] → ${url}`);

    const page = await context.newPage();

    try {
      await page.goto(url, { waitUntil: 'networkidle', timeout: 30000 });

      if (isLoginPage(page.url())) {
        warn('Session expired — redirect to login detected.');
        warn('Please run: npm run login');
        await browser.close();
        process.exit(1);
      }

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

      // Screenshot for the report
      const screenshotPath = `./output/screenshot-${route.label.toLowerCase().replace(/\s+/g, '-')}.png`;
      await page.screenshot({ path: screenshotPath, clip: { x: 0, y: 0, width: 1440, height: 900 } });
      ok(`Screenshot saved → ${screenshotPath}`);

      const routeMeta = { path: route.path, label: route.label };
      const pool      = await page.evaluate(extractTokensFromPage, { selectors, routeMeta });
      pools.push(pool);

      ok(`${route.label}: ${pool.colors.length} color values, ${pool.cssVars.length} CSS vars, ${pool.snapshots.length} component snapshots`);

    } catch (err) {
      warn(`Failed to scrape ${route.label}: ${err.message}`);
    } finally {
      await page.close();
    }
  }

  await browser.close();

  const merged  = mergePools(pools);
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
  info(`Snapshots:  ${merged.snapshots.length} component snapshots`);
  console.log('\n  → Run next: npm run export\n');
}

scrape().catch(err => {
  console.error('\n  ✗  Scrape failed:', err.message);
  process.exit(1);
});
