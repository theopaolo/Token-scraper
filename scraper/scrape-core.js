/**
 * scrape-core.js
 * Shared DOM extraction logic used by both scrape.js (auth-gated)
 * and extract.js (any public URL).
 */

/**
 * Runs inside the browser via page.evaluate().
 * Self-contained — no imports.
 */
export function extractTokensFromPage({ selectors, routeMeta, visibleOnly = true }) {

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

  const rootSelectors = new Set([':root', 'html', 'body', ':where(html)', ':where(:root)', '*']);
  for (const sheet of document.styleSheets) {
    try {
      for (const rule of sheet.cssRules) {
        if (!rule.style) continue;
        if (visibleOnly) {
          if (!rule.selectorText) continue;
          const sel = rule.selectorText.trim().toLowerCase();
          const isRoot = rootSelectors.has(sel) || sel === 'html, body' || sel === ':root, :host';
          if (!isRoot) continue;
        }
        for (const prop of rule.style) {
          if (prop.startsWith('--')) {
            const val = rule.style.getPropertyValue(prop).trim();
            if (val) pool.cssVars.push({ name: prop, value: val, route: routeMeta.path, routeLabel: routeMeta.label });
          }
        }
      }
    } catch {}
  }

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

  function isVisible(el) {
    if (!el.offsetParent && el.tagName !== 'HTML' && el.tagName !== 'BODY') {
      const style = getComputedStyle(el);
      if (style.display === 'none' || style.position !== 'fixed') return false;
    }
    const rect = el.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) return false;
    const style = getComputedStyle(el);
    if (style.visibility === 'hidden' || style.opacity === '0') return false;
    return true;
  }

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

  function captureAppearance(el) {
    const style  = getComputedStyle(el);
    const result = {};
    for (const p of snapProps) {
      const v = style.getPropertyValue(p).trim();
      if (!v || v === 'none' || v === 'normal' || v === 'auto') continue;
      if (v === 'rgba(0, 0, 0, 0)' || v === 'transparent') continue;
      result[p] = v;
    }
    return result;
  }

  // Phase 1: DOM elements, resting state
  for (const selector of selectors) {
    let elements;
    try { elements = document.querySelectorAll(selector); } catch { continue; }
    for (const el of elements) {
      if (visibleOnly && !isVisible(el)) continue;
      captureProps(getComputedStyle(el), {
        route: routeMeta.path, routeLabel: routeMeta.label,
        selector, tag: el.tagName.toLowerCase(),
        cls: [...el.classList].join(' '),
        label: elementLabel(el), state: 'default',
      });
    }
  }

  // Pseudo-class stylesheet for Phase 2 + 3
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

  // Phase 2 + 3: interactive elements
  const interactiveSels = [
    'button', 'a[href]', 'input', 'select', 'textarea',
    '[role="button"]',
    '[class*="badge"]', '[class*="tag"]', '[class*="chip"]', '[class*="pill"]',
    '[class*="card"]', '[class*="alert"]', '[class*="toast"]',
    '[class*="modal"]', '[class*="dialog"]',
    'nav', '[role="navigation"]',
    '[role="alert"]', '[role="dialog"]', '[role="alertdialog"]',
  ];

  const seenSnapKeys = new Set();

  for (const sel of interactiveSels) {
    let els;
    try { els = document.querySelectorAll(sel); } catch { continue; }

    for (const el of (visibleOnly ? Array.from(els).filter(isVisible) : Array.from(els)).slice(0, 30)) {
      const tag   = el.tagName.toLowerCase();
      const cls   = [...el.classList].join(' ');
      const label = elementLabel(el);

      for (const { state, cls: stateClass } of pseudoStates) {
        el.classList.add(stateClass);
        captureProps(getComputedStyle(el), {
          route: routeMeta.path, routeLabel: routeMeta.label,
          selector: sel, tag, cls, label, state: `:${state}`,
        });
        el.classList.remove(stateClass);
      }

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
          if (JSON.stringify(captured) !== JSON.stringify(defaultStyles)) {
            stateStyles[state] = captured;
          }
          el.classList.remove(stateClass);
        }

        function getElementText(el) {
          const aria = (el.getAttribute('aria-label') || '').trim();
          if (aria) return aria.slice(0, 60);
          const title = (el.getAttribute('title') || '').trim();
          if (title) return title.slice(0, 60);
          const raw = (el.textContent || '').trim().replace(/\s+/g, ' ');
          const clean = raw.replace(/[^ -ɏ]+/g, '').trim();
          if (clean.length > 1) return clean.slice(0, 60);
          const ph = (el.getAttribute('placeholder') || '').trim();
          if (ph) return ph.slice(0, 60);
          const val = (el.getAttribute('value') || '').trim();
          if (val) return val.slice(0, 60);
          return null;
        }
        const text = getElementText(el);
        if (!text) continue;

        // Capture clean outerHTML: strip framework noise
        function cleanOuterHTML(el) {
          const clone = el.cloneNode(true);
          const frameworkAttrs = /^(data-v-|data-react|data-radix|_ngcontent|ng-|data-svelte|data-testid)/;
          const frameworkClasses = /^(sc-|css-|js-|__s|svelte-|ng-|v-|_|tw-)/;

          function cleanNode(node) {
            if (node.nodeType !== 1) return;
            const toRemove = [];
            for (const attr of node.attributes) {
              if (frameworkAttrs.test(attr.name)) toRemove.push(attr.name);
            }
            for (const name of toRemove) node.removeAttribute(name);
            if (node.hasAttribute('style')) node.removeAttribute('style');

            if (node.classList.length) {
              const kept = [...node.classList].filter(c => !frameworkClasses.test(c) && c.length > 1);
              if (kept.length) node.setAttribute('class', kept.join(' '));
              else node.removeAttribute('class');
            }
            for (const child of node.children) cleanNode(child);
          }
          cleanNode(clone);

          return clone.outerHTML
            .replace(/\s{2,}/g, ' ')
            .replace(/> </g, '>\n<')
            .trim();
        }

        pool.snapshots.push({
          tag,
          text,
          type:        el.getAttribute('type')        || null,
          placeholder: el.getAttribute('placeholder') || null,
          role:        el.getAttribute('role')        || null,
          route:       routeMeta.path,
          routeLabel:  routeMeta.label,
          states:      stateStyles,
          html:        cleanOuterHTML(el),
        });
      }
    }
  }

  pseudoSheet.remove();
  return pool;
}

/**
 * Extracts CSS overview stats — like Chrome DevTools CSS Overview panel.
 * Runs inside the browser via page.evaluate().
 */
export function extractCSSOverview() {

  const summary = {
    elements: document.querySelectorAll('*').length,
    externalStylesheets: 0,
    inlineStyleElements: document.querySelectorAll('style').length,
    styleRules: 0,
    mediaQueries: {},
    selectors: { class: 0, id: 0, type: 0, universal: 0, attribute: 0 },
  };

  // ── Colors by usage ──
  const colorsByUsage = { background: {}, text: {}, border: {}, fill: {} };

  // ── Font stats ──
  const fontStats = {};

  // ── Scan stylesheets ──
  for (const sheet of document.styleSheets) {
    try {
      if (sheet.href) summary.externalStylesheets++;
      for (const rule of sheet.cssRules) {
        if (rule.type === CSSRule.MEDIA_RULE) {
          const mq = rule.conditionText || rule.media.mediaText;
          if (mq) summary.mediaQueries[mq] = (summary.mediaQueries[mq] || 0) + rule.cssRules.length;
        }
        if (rule.selectorText) {
          summary.styleRules++;
          const sels = rule.selectorText.split(',');
          for (const s of sels) {
            const t = s.trim();
            if (t.startsWith('*')) summary.selectors.universal++;
            else if (t.includes('#')) summary.selectors.id++;
            else if (t.includes('.')) summary.selectors.class++;
            else if (t.includes('[')) summary.selectors.attribute++;
            else summary.selectors.type++;
          }
        }
      }
    } catch {}
  }

  // ── Scan visible elements ──
  const allElements = document.querySelectorAll('*');
  for (const el of allElements) {
    const style = getComputedStyle(el);
    const rect = el.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) continue;
    if (style.display === 'none' || style.visibility === 'hidden') continue;

    // Colors by usage
    const bg = style.backgroundColor;
    const fg = style.color;
    const bc = style.borderTopColor;

    if (bg && bg !== 'rgba(0, 0, 0, 0)' && bg !== 'transparent') {
      colorsByUsage.background[bg] = (colorsByUsage.background[bg] || 0) + 1;
    }
    if (fg && fg !== 'rgba(0, 0, 0, 0)') {
      colorsByUsage.text[fg] = (colorsByUsage.text[fg] || 0) + 1;
    }
    if (bc && bc !== 'rgba(0, 0, 0, 0)' && bc !== style.color) {
      colorsByUsage.border[bc] = (colorsByUsage.border[bc] || 0) + 1;
    }

    // SVG fills
    const fill = style.fill;
    if (fill && fill !== 'none' && fill !== 'rgb(0, 0, 0)' && el.closest('svg')) {
      colorsByUsage.fill[fill] = (colorsByUsage.fill[fill] || 0) + 1;
    }

    // Font stats
    const family = style.fontFamily;
    if (family) {
      if (!fontStats[family]) fontStats[family] = { sizes: {}, weights: {}, lineHeights: {} };
      const fs = style.fontSize;
      const fw = style.fontWeight;
      const lh = style.lineHeight;
      fontStats[family].sizes[fs] = (fontStats[family].sizes[fs] || 0) + 1;
      fontStats[family].weights[fw] = (fontStats[family].weights[fw] || 0) + 1;
      fontStats[family].lineHeights[lh] = (fontStats[family].lineHeights[lh] || 0) + 1;
    }

  }

  // Sort colors by occurrence count
  function sortByCount(obj) {
    return Object.entries(obj)
      .sort((a, b) => b[1] - a[1])
      .map(([value, count]) => ({ value, count }));
  }

  // Sort font stats by occurrence
  function sortFontProp(obj) {
    return Object.entries(obj).sort((a, b) => b[1] - a[1]).map(([value, count]) => ({ value, count }));
  }

  const fonts = Object.entries(fontStats).map(([family, stats]) => ({
    family,
    sizes: sortFontProp(stats.sizes),
    weights: sortFontProp(stats.weights),
    lineHeights: sortFontProp(stats.lineHeights),
  })).sort((a, b) => {
    const aTotal = a.sizes.reduce((s, x) => s + x.count, 0);
    const bTotal = b.sizes.reduce((s, x) => s + x.count, 0);
    return bTotal - aTotal;
  });

  return {
    summary,
    colors: {
      background: sortByCount(colorsByUsage.background),
      text: sortByCount(colorsByUsage.text),
      border: sortByCount(colorsByUsage.border),
      fill: sortByCount(colorsByUsage.fill),
    },
    fonts,
    mediaQueries: Object.entries(summary.mediaQueries)
      .sort((a, b) => b[1] - a[1])
      .map(([query, count]) => ({ query, count })),
  };
}

/**
 * Detects CSS frameworks and component libraries by scanning
 * class names, CSS variable prefixes, and data attributes.
 * Runs inside the browser via page.evaluate().
 */
export function detectFrameworks() {
  const signals = {};

  const allClasses = new Set();
  for (const el of document.querySelectorAll('[class]')) {
    for (const c of el.classList) allClasses.add(c);
  }
  const classStr = [...allClasses].join(' ');

  const varPrefixes = {};
  for (const sheet of document.styleSheets) {
    try {
      for (const rule of sheet.cssRules) {
        if (!rule.style) continue;
        for (const prop of rule.style) {
          if (prop.startsWith('--')) {
            const prefix = prop.match(/^--([a-z]+)-/)?.[1];
            if (prefix) varPrefixes[prefix] = (varPrefixes[prefix] || 0) + 1;
          }
        }
      }
    } catch {}
  }

  const dataAttrs = new Set();
  for (const el of document.querySelectorAll('*')) {
    for (const attr of el.attributes) {
      if (attr.name.startsWith('data-')) dataAttrs.add(attr.name);
    }
  }

  // Tailwind
  const twClasses = [...allClasses].filter(c => c.match(/^(flex|grid|p-|m-|px-|py-|mx-|my-|text-|bg-|border-|rounded-|shadow-|w-|h-|gap-|space-|min-|max-)/));
  if (twClasses.length > 10 || (varPrefixes.tw && varPrefixes.tw > 5)) {
    signals.tailwind = { confidence: Math.min(twClasses.length / 20, 1), evidence: `${twClasses.length} utility classes, ${varPrefixes.tw || 0} --tw- vars` };
  }

  // Bootstrap
  const bsClasses = [...allClasses].filter(c => c.match(/^(btn|col-|row|container|navbar|modal|card|alert|badge|dropdown|nav-|form-)/));
  if (bsClasses.length > 5 || varPrefixes.bs > 3) {
    signals.bootstrap = { confidence: Math.min(bsClasses.length / 15, 1), evidence: `${bsClasses.length} BS classes, ${varPrefixes.bs || 0} --bs- vars` };
  }

  // Vue (Oruga, Vuetify, PrimeVue, Quasar)
  if ([...dataAttrs].some(a => a.match(/^data-v-/))) {
    signals.vue = { confidence: 0.9, evidence: 'data-v-* scoped attributes' };
  }
  if (varPrefixes.oruga) signals.oruga = { confidence: 0.8, evidence: `${varPrefixes.oruga} --oruga- vars` };
  if (classStr.includes('v-btn') || classStr.includes('v-card')) signals.vuetify = { confidence: 0.8, evidence: 'v-btn/v-card classes' };
  if (classStr.includes('p-button') || classStr.includes('p-card')) signals.primevue = { confidence: 0.8, evidence: 'p-button/p-card classes' };
  if (classStr.includes('q-btn') || classStr.includes('q-page')) signals.quasar = { confidence: 0.8, evidence: 'q-btn/q-page classes' };

  // React signals
  if ([...dataAttrs].some(a => a === 'data-reactroot' || a === 'data-reactid')) {
    signals.react = { confidence: 0.9, evidence: 'data-reactroot attribute' };
  }
  if (document.querySelector('#__next')) signals.nextjs = { confidence: 0.9, evidence: '#__next root' };
  if (classStr.match(/^(chakra-|css-)/m)) signals.chakra = { confidence: 0.7, evidence: 'chakra- class prefix' };
  if ([...dataAttrs].some(a => a.startsWith('data-radix'))) signals.radix = { confidence: 0.8, evidence: 'data-radix-* attributes' };
  if (varPrefixes.mantine) signals.mantine = { confidence: 0.8, evidence: `${varPrefixes.mantine} --mantine- vars` };

  // Svelte
  if ([...allClasses].some(c => c.match(/^s-[a-zA-Z0-9_-]+$/)) || [...dataAttrs].some(a => a.match(/^data-svelte/))) {
    signals.svelte = { confidence: 0.7, evidence: 'svelte scoped classes or data-svelte attributes' };
  }
  if (document.querySelector('#svelte') || document.querySelector('[data-sveltekit]')) {
    signals.sveltekit = { confidence: 0.9, evidence: 'SvelteKit markers' };
  }

  // Angular
  if ([...dataAttrs].some(a => a.match(/^_ngcontent/) || a.match(/^ng-/)) || classStr.includes('ng-')) {
    signals.angular = { confidence: 0.8, evidence: '_ngcontent/ng- attributes' };
  }
  if (varPrefixes.mat) signals.angular_material = { confidence: 0.8, evidence: `${varPrefixes.mat} --mat- vars` };

  // Bulma
  const bulmaClasses = [...allClasses].filter(c => c.match(/^(is-|has-|column|columns|hero|level|tile|navbar)/));
  if (bulmaClasses.length > 5) {
    signals.bulma = { confidence: Math.min(bulmaClasses.length / 10, 1), evidence: `${bulmaClasses.length} Bulma classes` };
  }

  // Sort by confidence
  const detected = Object.entries(signals)
    .sort((a, b) => b[1].confidence - a[1].confidence)
    .map(([name, info]) => ({ name, ...info }));

  return { detected, varPrefixes };
}

/**
 * Extracts logo and favicon/meta images from the page.
 * Runs inside the browser via page.evaluate().
 */
export function extractBrandAssets() {
  const assets = { logo: null, favicons: [] };

  // Logo: look for header/nav img or SVG with "logo" in class/id/alt/src
  const logoSelectors = [
    'header img[class*="logo" i]', 'header img[id*="logo" i]', 'header img[alt*="logo" i]',
    'nav img[class*="logo" i]', 'nav img[id*="logo" i]', 'nav img[alt*="logo" i]',
    'header svg', 'nav svg',
    'a[class*="logo" i] img', 'a[class*="logo" i] svg',
    'img[class*="logo" i]', 'img[id*="logo" i]', 'img[alt*="logo" i]', 'img[src*="logo" i]',
    '[class*="logo" i] img', '[class*="logo" i] svg',
  ];

  for (const sel of logoSelectors) {
    try {
      const el = document.querySelector(sel);
      if (!el) continue;
      const rect = el.getBoundingClientRect();
      if (rect.width < 20 || rect.height < 10) continue;

      const isSvg = el.tagName === 'svg' || el.tagName === 'SVG';
      const src = isSvg ? null : (el.src || el.currentSrc || null);
      const parentLink = el.closest('a');

      assets.logo = {
        type: isSvg ? 'svg' : 'img',
        src,
        width: Math.round(rect.width * 100) / 100,
        height: Math.round(rect.height * 100) / 100,
        alt: el.getAttribute('alt') || null,
        linkTo: parentLink?.href || null,
      };
      break;
    } catch {}
  }

  // Favicons and meta images
  const iconLinks = document.querySelectorAll(
    'link[rel="icon"], link[rel="shortcut icon"], link[rel="apple-touch-icon"], link[rel="mask-icon"]'
  );
  for (const link of iconLinks) {
    assets.favicons.push({
      rel: link.rel,
      href: link.href,
      sizes: link.getAttribute('sizes') || null,
      type: link.getAttribute('type') || null,
    });
  }

  // og:image
  const ogImage = document.querySelector('meta[property="og:image"]');
  if (ogImage?.content) {
    assets.favicons.push({ rel: 'og:image', href: ogImage.content, sizes: null, type: null });
  }

  // favicon.ico fallback
  if (!assets.favicons.some(f => f.href?.includes('favicon'))) {
    assets.favicons.push({ rel: 'favicon', href: new URL('/favicon.ico', location.origin).href, sizes: null, type: null });
  }

  return assets;
}

/**
 * Extracts border combinations from visible elements.
 * Runs inside the browser via page.evaluate().
 */
export function extractBorders() {
  const combos = {};

  for (const el of document.querySelectorAll('*')) {
    const style = getComputedStyle(el);
    const rect = el.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) continue;
    if (style.display === 'none' || style.visibility === 'hidden') continue;

    const sides = ['Top', 'Right', 'Bottom', 'Left'];
    for (const side of sides) {
      const width = style.getPropertyValue(`border-${side.toLowerCase()}-width`);
      const bStyle = style.getPropertyValue(`border-${side.toLowerCase()}-style`);
      const color = style.getPropertyValue(`border-${side.toLowerCase()}-color`);

      if (!width || width === '0px' || bStyle === 'none' || !color || color === 'rgba(0, 0, 0, 0)') continue;

      const key = `${width}|${bStyle}|${color}`;
      if (!combos[key]) {
        combos[key] = { width, style: bStyle, color, count: 0, elements: new Set() };
      }
      combos[key].count++;
      if (combos[key].elements.size < 5) {
        const tag = el.tagName.toLowerCase();
        const role = el.getAttribute('role');
        combos[key].elements.add(role || tag);
      }
    }
  }

  return Object.values(combos)
    .filter(c => c.count >= 2)
    .sort((a, b) => b.count - a.count)
    .map(c => ({ ...c, elements: [...c.elements] }));
}

/**
 * Discovers internal links on the page for auto-crawl.
 * Runs inside the browser via page.evaluate().
 */
export function discoverRoutes(baseOrigin) {
  const links = new Set();
  for (const a of document.querySelectorAll('a[href]')) {
    try {
      const url = new URL(a.href, document.location.origin);
      if (url.origin !== baseOrigin) continue;
      if (url.hash && url.pathname === document.location.pathname) continue;
      if (url.pathname.match(/\.(png|jpg|jpeg|gif|svg|pdf|zip|css|js|ico|woff|woff2|ttf|eot)$/i)) continue;
      links.add(url.pathname);
    } catch {}
  }
  return [...links].sort();
}

export function mergePools(pools) {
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
