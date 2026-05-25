/**
 * scrape-core.js
 * Shared DOM extraction logic used by both scrape.js (auth-gated)
 * and extract.js (any public URL).
 */

/**
 * Runs inside the browser via page.evaluate().
 * Self-contained — no imports.
 */
export function extractTokensFromPage({ selectors, routeMeta }) {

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

  // Phase 1: all DOM elements, resting state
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
  ];

  const seenSnapKeys = new Set();

  for (const sel of interactiveSels) {
    let els;
    try { els = document.querySelectorAll(sel); } catch { continue; }

    for (const el of Array.from(els).slice(0, 30)) {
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
