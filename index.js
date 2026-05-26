#!/usr/bin/env node

import * as p from '@clack/prompts';
import { chromium } from 'playwright';
import { mkdirSync, writeFileSync, readFileSync, existsSync, unlinkSync } from 'fs';
import { execSync } from 'child_process';
import { PurgeCSS } from 'purgecss';
import AxeBuilder from '@axe-core/playwright';
import { extractTokensFromPage, extractCSSOverview, detectFrameworks, discoverRoutes, extractBrandAssets, extractBorders, mergePools } from './scraper/scrape-core.js';
import {
  clusterColors, nameColors, normalizeTypography,
  normalizeSpacing, normalizeRadii, normalizeShadows, normalizeCssVars, detectSpacingScale,
} from './scraper/normalize.js';
import { writeCSS, writeW3C, writeFigma, writeMarkdown, writeStackReport, writeReport } from './scraper/output.js';
import { analyzeTokens, deduplicateTokens, structureComponents, writeCleanCSS, writeHealthReport } from './scraper/analyze.js';
import { extractComponents, writeComponentsJSON, writeComponentsBrief } from './scraper/components.js';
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

function mergeOverviews(overviews) {
  if (!overviews.length) return null;
  if (overviews.length === 1) return overviews[0];

  const merged = {
    summary: { ...overviews[0].summary },
    colors: { background: {}, text: {}, border: {}, fill: {} },
    fonts: {},
    mediaQueries: {},
  };

  for (const ov of overviews) {
    merged.summary.elements += ov === overviews[0] ? 0 : ov.summary.elements;
    merged.summary.styleRules += ov === overviews[0] ? 0 : ov.summary.styleRules;

    for (const usage of ['background', 'text', 'border', 'fill']) {
      for (const { value, count } of ov.colors[usage]) {
        merged.colors[usage][value] = (merged.colors[usage][value] || 0) + count;
      }
    }

    for (const font of ov.fonts) {
      if (!merged.fonts[font.family]) merged.fonts[font.family] = { sizes: {}, weights: {}, lineHeights: {} };
      for (const { value, count } of font.sizes) merged.fonts[font.family].sizes[value] = (merged.fonts[font.family].sizes[value] || 0) + count;
      for (const { value, count } of font.weights) merged.fonts[font.family].weights[value] = (merged.fonts[font.family].weights[value] || 0) + count;
      for (const { value, count } of font.lineHeights) merged.fonts[font.family].lineHeights[value] = (merged.fonts[font.family].lineHeights[value] || 0) + count;
    }

    for (const { query, count } of ov.mediaQueries) {
      merged.mediaQueries[query] = (merged.mediaQueries[query] || 0) + count;
    }

  }

  const sortByCount = (obj) => Object.entries(obj).sort((a, b) => b[1] - a[1]).map(([value, count]) => ({ value, count }));

  return {
    summary: merged.summary,
    colors: {
      background: sortByCount(merged.colors.background),
      text: sortByCount(merged.colors.text),
      border: sortByCount(merged.colors.border),
      fill: sortByCount(merged.colors.fill),
    },
    fonts: Object.entries(merged.fonts).map(([family, stats]) => ({
      family,
      sizes: sortByCount(stats.sizes),
      weights: sortByCount(stats.weights),
      lineHeights: sortByCount(stats.lineHeights),
    })).sort((a, b) => b.sizes.reduce((s, x) => s + x.count, 0) - a.sizes.reduce((s, x) => s + x.count, 0)),
    mediaQueries: sortByCount(merged.mediaQueries),
  };
}

function buildA11yReport(results, sourceUrl) {
  let md = `# Accessibility Report (axe-core)
> Source: ${sourceUrl}
> Generated: ${new Date().toISOString().split('T')[0]}
> Standard: WCAG 2.1 AA + best practices

`;

  for (const result of results) {
    md += `## ${result.route}\n\n`;

    if (result.violations.length === 0) {
      md += `All checks passing.\n\n`;
    } else {
      md += `### Violations (${result.violations.length})\n\n`;
      for (const v of result.violations) {
        const impact = v.impact ? `[${v.impact.toUpperCase()}]` : '';
        md += `#### ${impact} ${v.help}\n\n`;
        md += `- Rule: \`${v.id}\`\n`;
        md += `- WCAG: ${v.tags.filter(t => t.startsWith('wcag')).join(', ') || 'best-practice'}\n`;
        md += `- Impact: ${v.impact || 'unknown'}\n`;
        md += `- [Learn more](${v.helpUrl})\n\n`;

        if (v.nodes.length) {
          md += `**Affected elements (${v.nodes.length}):**\n\n`;
          for (const node of v.nodes.slice(0, 5)) {
            md += `- \`${node.target.join(' > ')}\`\n`;
            if (node.failureSummary) {
              md += `  ${node.failureSummary.split('\n')[0]}\n`;
            }
          }
          if (v.nodes.length > 5) {
            md += `- _...and ${v.nodes.length - 5} more_\n`;
          }
          md += '\n';
        }
      }
    }

    if (result.incomplete?.length) {
      md += `### Needs Review (${result.incomplete.length})\n\n`;
      for (const inc of result.incomplete) {
        md += `- **${inc.help}** (\`${inc.id}\`) — ${inc.nodes.length} element(s)\n`;
      }
      md += '\n';
    }

    md += `### Summary\n\n`;
    md += `| | Count |\n|---|---|\n`;
    md += `| Passing | ${result.passes.length} |\n`;
    md += `| Violations | ${result.violations.length} |\n`;
    md += `| Needs review | ${result.incomplete?.length ?? 0} |\n`;
    md += `| Not applicable | ${result.inapplicable?.length ?? 0} |\n\n`;
  }

  return md;
}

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

  // ── 4. Scan mode ────────────────────────────────────────────────────────────

  const scanMode = await p.select({
    message: 'How should we extract tokens?',
    options: [
      { value: 'visible', label: 'Page only',   hint: 'only visible elements + :root vars — clean, focused' },
      { value: 'full',    label: 'Full source',  hint: 'all stylesheets + all elements — broader, noisier' },
      { value: 'crawl',   label: 'Auto-crawl',   hint: 'discover internal links and scrape them too' },
    ],
  });
  if (p.isCancel(scanMode)) { p.cancel('Cancelled.'); process.exit(0); }

  // ── 5. Stylelint ───────────────────────────────────────────────────────────

  const useLint = await p.confirm({
    message: 'Run stylelint to clean up the CSS output?',
    initialValue: true,
  });
  if (p.isCancel(useLint)) { p.cancel('Cancelled.'); process.exit(0); }

  // ── 6. Accessibility audit ──────────────────────────────────────────────────

  const useA11y = await p.confirm({
    message: 'Run accessibility audit? (axe-core WCAG evaluation)',
    initialValue: true,
  });
  if (p.isCancel(useA11y)) { p.cancel('Cancelled.'); process.exit(0); }

  // ── 7. Output formats ──────────────────────────────────────────────────────

  const outputs = await p.multiselect({
    message: 'Which output formats do you want?',
    options: [
      { value: 'css',    label: 'CSS custom properties',   hint: 'tokens.css — full extraction' },
      { value: 'clean',  label: 'Clean CSS (deduplicated)', hint: 'tokens.clean.css — one token per unique value' },
      { value: 'health', label: 'CSS health report',       hint: 'health-report.md — duplication analysis & grade' },
      { value: 'w3c',    label: 'W3C Design Tokens JSON',  hint: 'tokens.json — standard format' },
      { value: 'figma',  label: 'Figma Tokens Studio',     hint: 'tokens-figma.json — for Tokens Studio plugin' },
      { value: 'md',     label: 'Design system reference',  hint: 'design-system.md — markdown doc' },
      { value: 'report', label: 'HTML visual report',      hint: 'report.html — interactive token gallery' },
      { value: 'components', label: 'Component brief',       hint: 'components/ — inventory of UI patterns with token refs' },
    ],
    required: true,
    initialValues: ['clean', 'health'],
  });
  if (p.isCancel(outputs)) { p.cancel('Cancelled.'); process.exit(0); }

  // ── 7. Output directory ────────────────────────────────────────────────────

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
  const htmlContents = [];
  const overviews = [];
  const a11yResults = [];
  let frameworkInfo = null;
  let brandAssets = null;
  let borders = [];

  // Auto-crawl: discover routes from the first page
  if (scanMode === 'crawl') {
    s.message('Discovering routes...');
    const discoveryPage = await context.newPage();
    try {
      const startUrl = routes[0]?.startsWith('http') ? routes[0] : baseUrl + (routes[0] || '/');
      await discoveryPage.goto(startUrl, { waitUntil: 'networkidle', timeout: 30000 });
      const discovered = await discoveryPage.evaluate(discoverRoutes, baseUrl);
      const existing = new Set(routes);
      const newRoutes = discovered.filter(r => !existing.has(r)).slice(0, 15);
      if (newRoutes.length) {
        routes.push(...newRoutes);
        p.log.info(`Discovered ${newRoutes.length} routes: ${newRoutes.join(', ')}`);
      } else {
        p.log.info('No additional routes discovered');
      }
    } catch (err) {
      p.log.warn(`Route discovery failed: ${err.message}`);
    } finally {
      await discoveryPage.close();
    }
  }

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
      await page.screenshot({ path: screenshotPath, fullPage: true });

      const routeMeta = { path: route, label };
      const pool = await page.evaluate(extractTokensFromPage, {
        selectors: DEFAULT_SELECTORS,
        routeMeta,
        visibleOnly: scanMode !== 'full',
      });
      pools.push(pool);

      const overview = await page.evaluate(extractCSSOverview);
      overviews.push(overview);

      if (!frameworkInfo) {
        frameworkInfo = await page.evaluate(detectFrameworks);
        if (frameworkInfo.detected.length) {
          const top = frameworkInfo.detected.slice(0, 3).map(f => f.name).join(', ');
          p.log.info(`Stack detected: ${top}`);
        }

        brandAssets = await page.evaluate(extractBrandAssets);
        if (brandAssets?.logo) {
          p.log.info(`Logo found: ${brandAssets.logo.type} (${brandAssets.logo.width}x${brandAssets.logo.height}px)`);
        }
      }

      const pageBorders = await page.evaluate(extractBorders);
      borders.push(...pageBorders);

      if (useA11y) {
        try {
          const axeResults = await new AxeBuilder({ page })
            .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'best-practice'])
            .analyze();
          a11yResults.push({ route: label, ...axeResults });
        } catch {}
      }

      const html = await page.content();
      htmlContents.push(html);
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

  // Merge CSS overview data across pages
  const mergedOverview = mergeOverviews(overviews);

  const clusters = clusterColors(merged.colors);
  const colorTokens = nameColors(clusters);
  const typographyTokens = normalizeTypography(merged);
  const spacingScale = detectSpacingScale(merged.spacings);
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

  // ── Analyze & deduplicate ─────────────────────────────────────────────────

  const analysis = analyzeTokens(flatTokens);
  const { clean: cleanTokens, aliasMap } = deduplicateTokens(flatTokens);
  const cleanCount = Object.keys(cleanTokens).length;

  const components = structureComponents(merged.snapshots ?? []);

  // Deduplicate borders across pages
  const borderMap = {};
  for (const b of borders) {
    const key = `${b.width}|${b.style}|${b.color}`;
    if (!borderMap[key]) borderMap[key] = { ...b, elements: [...b.elements] };
    else {
      borderMap[key].count += b.count;
      for (const el of b.elements) {
        if (!borderMap[key].elements.includes(el)) borderMap[key].elements.push(el);
      }
    }
  }
  const dedupedBorders = Object.values(borderMap).sort((a, b) => b.count - a.count);

  if (analysis.duplicateCount > 0) {
    p.log.info(`Health: ${analysis.grade.score} — ${analysis.duplicateCount} duplicates found (${analysis.duplicationRatio}%), ${cleanCount} unique tokens`);
  } else {
    p.log.success('Health: A — no duplicate values found');
  }

  // ── Export ─────────────────────────────────────────────────────────────────

  const s3 = p.spinner();
  s3.start('Writing output files...');

  writeFileSync(`${outputDir}/tokens.raw.json`, JSON.stringify(merged, null, 2));

  const writtenFiles = [];

  if (outputs.includes('css')) {
    writtenFiles.push(writeCSS(flatTokens, baseUrl, outputDir));
  }
  if (outputs.includes('clean')) {
    writtenFiles.push(writeCleanCSS(cleanTokens, aliasMap, baseUrl, outputDir));
  }
  if (outputs.includes('health')) {
    writtenFiles.push(writeHealthReport(analysis, mergedOverview, baseUrl, outputDir, {
      brandAssets, borders: dedupedBorders, components, spacingScale, colorTokens,
    }));
  }
  if (outputs.includes('w3c')) {
    writtenFiles.push(writeW3C(flatTokens, outputDir));
  }
  if (outputs.includes('figma')) {
    writtenFiles.push(writeFigma(flatTokens, outputDir));
  }
  if (outputs.includes('md')) {
    writtenFiles.push(writeMarkdown(flatTokens, baseUrl, routeLabels, outputDir, { brandAssets, spacingScale }));
  }
  if (outputs.includes('report')) {
    writtenFiles.push(writeReport(flatTokens, merged.snapshots ?? [], baseUrl, routeLabels, outputDir));
  }

  // ── Component library ──────────────────────────────────────────────────────

  if (outputs.includes('components') && (merged.snapshots ?? []).length) {
    const componentInventory = extractComponents(merged.snapshots, cleanTokens);
    const totalComponents = Object.values(componentInventory).reduce((s, v) => s + v.length, 0);

    if (totalComponents > 0) {
      writtenFiles.push(writeComponentsJSON(componentInventory, outputDir));
      writtenFiles.push(writeComponentsBrief(componentInventory, baseUrl, outputDir));
      const types = Object.entries(componentInventory).map(([t, v]) => `${v.length} ${t}`).join(', ');
      p.log.info(`Components: ${types}`);
    } else {
      p.log.info('Components: no recognizable components found');
    }
  }

  // ── Accessibility report ────────────────────────────────────────────────────

  if (useA11y && a11yResults.length) {
    const a11yPath = `${outputDir}/a11y-report.md`;
    writeFileSync(a11yPath, buildA11yReport(a11yResults, baseUrl));
    writtenFiles.push(a11yPath);

    const a11yViolations = a11yResults.reduce((sum, r) => sum + r.violations.length, 0);
    const a11yPasses = a11yResults.reduce((sum, r) => sum + r.passes.length, 0);
    if (a11yViolations > 0) {
      p.log.warn(`Accessibility: ${a11yViolations} violation(s) found across ${a11yResults.length} page(s)`);
    } else {
      p.log.success(`Accessibility: all ${a11yPasses} checks passing`);
    }
  }

  s3.stop('Files written');

  // ── Stylelint — normalize colors, collapse shorthands, fix notation ────────

  const cssFiles = [];
  if (outputs.includes('css')) cssFiles.push(`${outputDir}/tokens.css`);
  if (outputs.includes('clean')) cssFiles.push(`${outputDir}/tokens.clean.css`);

  if (useLint && cssFiles.length) {
    const s4 = p.spinner();
    s4.start('Stylelint — normalizing values...');
    for (const file of cssFiles) {
      try {
        execSync(`npx stylelint "${file}" --fix --config .stylelintrc.json`, {
          stdio: 'pipe', cwd: process.cwd(),
        });
      } catch {}
    }
    s4.stop('Stylelint — colors, shorthands, and notation normalized');
  }

  // ── PurgeCSS — remove vars not referenced in the actual page HTML ─────────

  if (cssFiles.length && htmlContents.length) {
    const s5 = p.spinner();
    s5.start('PurgeCSS — removing unreferenced variables...');

    const htmlPath = `${outputDir}/_pages.html`;
    writeFileSync(htmlPath, htmlContents.join('\n'));

    let purgedCount = 0;
    for (const file of cssFiles) {
      try {
        const before = readFileSync(file, 'utf8');
        const beforeCount = (before.match(/--[\w-]+\s*:/g) || []).length;

        const result = await new PurgeCSS().purge({
          content: [htmlPath],
          css: [{ raw: before }],
          variables: true,
          safelist: {
            variables: [
              /^--color-/,
              /^--typography-/,
              /^--spacing-/,
              /^--borderRadius-/,
              /^--shadow-/,
            ],
          },
        });

        if (result[0]?.css) {
          writeFileSync(file, result[0].css);
          const afterCount = (result[0].css.match(/--[\w-]+\s*:/g) || []).length;
          purgedCount += beforeCount - afterCount;
        }
      } catch {}
    }

    try { unlinkSync(htmlPath); } catch {}

    if (purgedCount > 0) {
      s5.stop(`PurgeCSS — removed ${purgedCount} unreferenced variable(s)`);
    } else {
      s5.stop('PurgeCSS — all variables are in use');
    }
  }

  // ── Stack report (always written when frameworks detected) ──────────────────

  if (frameworkInfo?.detected.length) {
    const stackPath = writeStackReport(baseUrl, frameworkInfo, outputDir);
    writtenFiles.push(stackPath);
  }

  // ── Index report ───────────────────────────────────────────────────────────

  const date = new Date().toISOString().split('T')[0];
  const host = baseUrl.replace('https://', '').replace('http://', '');

  let idx = `# Extraction Summary\n`;
  idx += `> ${host} — ${date}\n\n`;

  idx += `**${totalTokens} tokens** extracted → **${cleanCount} unique** | Grade: **${analysis.grade.score}**\n\n`;

  idx += `## At a Glance\n\n`;
  idx += `| | |\n|---|---|\n`;
  idx += `| Routes | ${routeLabels.join(', ')} |\n`;
  idx += `| Scan mode | ${scanMode} |\n`;
  if (frameworkInfo?.detected.length) {
    idx += `| Stack | ${frameworkInfo.detected.map(f => f.name).join(', ')} |\n`;
  }
  if (brandAssets?.logo) {
    idx += `| Logo | ${brandAssets.logo.type} (${brandAssets.logo.width}x${brandAssets.logo.height}px) |\n`;
  }
  if (spacingScale) {
    idx += `| Spacing | ${spacingScale.base}px base (${spacingScale.confidence}% on-grid) |\n`;
  }
  if (components.buttons.length || components.inputs.length || components.links.length) {
    idx += `| Components | ${components.buttons.length} button, ${components.inputs.length} input, ${components.links.length} link variants |\n`;
  }
  idx += `| Health | ${analysis.grade.score} — ${analysis.duplicateCount} duplicates (${analysis.duplicationRatio}%) |\n`;
  if (a11yResults.length) {
    const v = a11yResults.reduce((s, r) => s + r.violations.length, 0);
    const pass = a11yResults.reduce((s, r) => s + r.passes.length, 0);
    idx += `| A11y | ${v} violations / ${pass} passing |\n`;
  }
  idx += '\n';

  idx += `## Files\n\n`;
  const fileDescriptions = {
    'tokens.css': 'Full token extraction',
    'tokens.clean.css': 'Deduplicated clean tokens',
    'tokens.json': 'W3C Design Token format',
    'tokens-figma.json': 'Tokens Studio / Figma',
    'design-system.md': 'Design system reference (logo, tokens, spacing)',
    'health-report.md': 'CSS health analysis & duplicates',
    'stack-report.md': 'Framework & library detection',
    'a11y-report.md': 'Accessibility audit (axe-core)',
    'report.html': 'Interactive visual report',
    'tokens.raw.json': 'Raw extraction data',
    'components.json': 'Component inventory with token refs',
    'components.md': 'Component brief — what to build with which tokens',
  };
  for (const f of writtenFiles) {
    const basename = f.split('/').pop();
    const relPath = f.replace(outputDir + '/', './');
    const desc = fileDescriptions[basename] || '';
    idx += `- [${basename}](${relPath})${desc ? ` — ${desc}` : ''}\n`;
  }
  idx += '\n';

  const idxPath = `${outputDir}/report.md`;
  writeFileSync(idxPath, idx);
  writtenFiles.push(idxPath);

  // ── Summary ────────────────────────────────────────────────────────────────

  p.note(
    [
      `Source:  ${baseUrl}`,
      `Routes:  ${routeLabels.join(', ')}`,
      ...(frameworkInfo?.detected.length ? [
        `Stack:   ${frameworkInfo.detected.map(f => `${f.name} (${Math.round(f.confidence * 100)}%)`).join(', ')}`,
      ] : []),
      '',
      `Tokens:  ${totalTokens} extracted → ${cleanCount} unique`,
      `  Colors:      ${Object.keys(colorTokens).length}`,
      `  Typography:  ${Object.keys(typographyTokens).length}`,
      `  Spacing:     ${Object.keys(spacingTokens).length}`,
      `  Radii:       ${Object.keys(radiiTokens).length}`,
      `  Shadows:     ${Object.keys(shadowTokens).length}`,
      `  CSS vars:    ${Object.keys(cssVarTokens).length}`,
      '',
      ...(spacingScale ? [`Spacing: ${spacingScale.base}px base (${spacingScale.confidence}% on-grid)`] : []),
      ...(brandAssets?.logo ? [`Logo:    ${brandAssets.logo.type} (${brandAssets.logo.width}x${brandAssets.logo.height}px)`] : []),
      ...(components.buttons.length ? [`Components: ${components.buttons.length} button, ${components.inputs.length} input, ${components.links.length} link variants`] : []),
      '',
      `Health:  ${analysis.grade.score} — ${analysis.grade.label}`,
      `  Duplicates:  ${analysis.duplicateCount} (${analysis.duplicationRatio}%)`,
      `  Groups:      ${analysis.groups.length} shared values`,
      ...(dedupedBorders.length ? [`  Borders:     ${dedupedBorders.length} combinations`] : []),
      ...(mergedOverview ? [
        `  Media queries: ${mergedOverview.mediaQueries.length}`,
      ] : []),
      ...(a11yResults.length ? [
        `  A11y:        ${a11yResults.reduce((s, r) => s + r.violations.length, 0)} violations / ${a11yResults.reduce((s, r) => s + r.passes.length, 0)} passing (axe-core)`,
      ] : []),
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
