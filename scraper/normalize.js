/**
 * normalize.js
 * Transforms the raw token pool into a structured, named token set.
 * Preserves source context (route, selector, element label) on every token
 * so the report can show where each value was found.
 */

// ─── Color utilities ──────────────────────────────────────────────────────────

function parseRgb(val) {
  if (!val) return null;

  const rgba = val.match(/rgba?\(\s*([\d.]+),\s*([\d.]+),\s*([\d.]+)(?:,\s*([\d.]+))?\s*\)/);
  if (rgba) {
    return {
      r: parseFloat(rgba[1]),
      g: parseFloat(rgba[2]),
      b: parseFloat(rgba[3]),
      a: rgba[4] !== undefined ? parseFloat(rgba[4]) : 1,
    };
  }

  const hex = val.match(/^#([0-9a-f]{3,8})$/i);
  if (hex) {
    let h = hex[1];
    if (h.length === 3) h = h.split('').map(c => c + c).join('');
    return {
      r: parseInt(h.slice(0, 2), 16),
      g: parseInt(h.slice(2, 4), 16),
      b: parseInt(h.slice(4, 6), 16),
      a: h.length === 8 ? parseInt(h.slice(6, 8), 16) / 255 : 1,
    };
  }

  return null;
}

function toHex({ r, g, b, a }) {
  const toH = v => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, '0');
  const hex = `#${toH(r)}${toH(g)}${toH(b)}`;
  return a < 1 ? hex + toH(a * 255) : hex;
}

function colorDistance(a, b) {
  return Math.sqrt(
    Math.pow(a.r - b.r, 2) +
    Math.pow(a.g - b.g, 2) +
    Math.pow(a.b - b.b, 2)
  );
}

function luminance({ r, g, b }) {
  const c = [r, g, b].map(v => {
    v /= 255;
    return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
}

function isNeutral({ r, g, b }) {
  return Math.max(Math.abs(r - g), Math.abs(g - b), Math.abs(r - b)) < 20;
}

// ─── Color clustering ─────────────────────────────────────────────────────────

export function clusterColors(rawColors) {
  const countMap = {};

  for (const entry of rawColors) {
    const rgb = parseRgb(entry.value);
    if (!rgb || rgb.a < 0.05) continue;
    const hex = toHex(rgb);

    if (!countMap[hex]) {
      countMap[hex] = { hex, rgb, count: 0, usages: [] };
    }
    countMap[hex].count++;
    // Store a deduplicated usage sample (max 8 per color)
    if (countMap[hex].usages.length < 8) {
      countMap[hex].usages.push({
        prop:       entry.prop,
        tag:        entry.tag,
        label:      entry.label,
        selector:   entry.selector,
        route:      entry.route,
        routeLabel: entry.routeLabel,
      });
    }
  }

  const entries = Object.values(countMap).sort((a, b) => b.count - a.count);

  const THRESHOLD = 18;
  const clusters  = [];
  const assigned  = new Set();

  for (const entry of entries) {
    if (assigned.has(entry.hex)) continue;
    const cluster = [entry];
    assigned.add(entry.hex);

    for (const other of entries) {
      if (assigned.has(other.hex)) continue;
      if (colorDistance(entry.rgb, other.rgb) < THRESHOLD) {
        cluster.push(other);
        assigned.add(other.hex);
      }
    }

    const rep = cluster.reduce((a, b) => a.count > b.count ? a : b);

    // Merge usages across cluster, deduplicate by route+prop+tag
    const allUsages = cluster.flatMap(c => c.usages);
    const seenUsage = new Set();
    const usages = allUsages.filter(u => {
      const key = `${u.routeLabel}|${u.prop}|${u.tag}`;
      if (seenUsage.has(key)) return false;
      seenUsage.add(key);
      return true;
    }).slice(0, 10);

    // Collect unique routes
    const routes = [...new Set(allUsages.map(u => u.routeLabel))];

    clusters.push({
      hex:      rep.hex,
      rgb:      rep.rgb,
      count:    cluster.reduce((s, c) => s + c.count, 0),
      usages,
      routes,
      variants: cluster.map(c => c.hex),
    });
  }

  return clusters.sort((a, b) => b.count - a.count);
}

// ─── Color naming ─────────────────────────────────────────────────────────────

export function nameColors(clusters) {
  const neutrals = clusters.filter(c => isNeutral(c.rgb)).sort((a, b) => luminance(b.rgb) - luminance(a.rgb));
  const branded  = clusters.filter(c => !isNeutral(c.rgb)).sort((a, b) => b.count - a.count);

  const tokens = {};

  neutrals.forEach((c, i) => {
    const step = Math.round((i / Math.max(neutrals.length - 1, 1)) * 8) * 100 + 100;
    tokens[`color.neutral.${step}`] = {
      $value:   c.hex,
      $type:    'color',
      _count:   c.count,
      _usages:  c.usages,
      _routes:  c.routes,
      _variants:c.variants,
    };
  });

  branded.forEach((c, i) => {
    let name;
    if (i === 0)      name = 'color.brand.primary';
    else if (i === 1) name = 'color.brand.secondary';
    else              name = `color.brand.accent${i - 1}`;

    // Promote to action if used on button backgrounds
    const usedOnButton = c.usages.some(u =>
      u.prop === 'background-color' && (u.tag === 'button' || u.cls?.includes('btn'))
    );
    if (usedOnButton) name = name.replace('brand', 'action');

    tokens[name] = {
      $value:   c.hex,
      $type:    'color',
      _count:   c.count,
      _usages:  c.usages,
      _routes:  c.routes,
      _variants:c.variants,
    };
  });

  return tokens;
}

// ─── Typography normalization ─────────────────────────────────────────────────

export function normalizeTypography(raw) {
  const tokens = {};

  // Font families
  const families = dedupByValue(raw.fontFamilies).slice(0, 3);
  families.forEach((f, i) => {
    const name = i === 0 ? 'typography.fontFamily.primary'
               : i === 1 ? 'typography.fontFamily.secondary'
               :            'typography.fontFamily.mono';
    tokens[name] = {
      $value:  f.value.replace(/"/g, ''),
      $type:   'fontFamilies',
      _usages: [{ tag: f.tag, routeLabel: f.routeLabel }],
      _routes: [f.routeLabel],
    };
  });

  // Font sizes — deduplicated, sorted descending
  const scaleNames = ['display', 'h1', 'h2', 'h3', 'h4', 'h5', 'body-lg', 'body', 'body-sm', 'caption', 'overline'];
  const sizeGroups = {};
  for (const f of raw.fontSizes) {
    const px = parseFloat(f.value);
    if (!px) continue;
    if (!sizeGroups[px]) sizeGroups[px] = { px, usages: [], routes: new Set() };
    if (sizeGroups[px].usages.length < 5) sizeGroups[px].usages.push({ tag: f.tag, label: f.label, routeLabel: f.routeLabel });
    sizeGroups[px].routes.add(f.routeLabel);
  }
  const uniqueSizes = Object.values(sizeGroups).sort((a, b) => b.px - a.px);
  uniqueSizes.forEach(({ px, usages, routes }, i) => {
    tokens[`typography.fontSize.${scaleNames[i] ?? `step-${i}`}`] = {
      $value:  `${px}px`,
      $type:   'fontSizes',
      _usages: usages,
      _routes: [...routes],
    };
  });

  // Font weights
  const weightNames = { 100: 'thin', 200: 'extralight', 300: 'light', 400: 'regular', 500: 'medium', 600: 'semibold', 700: 'bold', 800: 'extrabold', 900: 'black' };
  const weightGroups = {};
  for (const f of raw.fontWeights) {
    if (!weightGroups[f.value]) weightGroups[f.value] = { value: f.value, usages: [], routes: new Set() };
    if (weightGroups[f.value].usages.length < 5) weightGroups[f.value].usages.push({ tag: f.tag, routeLabel: f.routeLabel });
    weightGroups[f.value].routes.add(f.routeLabel);
  }
  Object.values(weightGroups).forEach(({ value, usages, routes }) => {
    const label = weightNames[value] ?? `weight-${value}`;
    tokens[`typography.fontWeight.${label}`] = {
      $value:  String(value),
      $type:   'fontWeights',
      _usages: usages,
      _routes: [...routes],
    };
  });

  // Line heights
  const lhGroups = {};
  for (const f of raw.lineHeights) {
    if (!lhGroups[f.value]) lhGroups[f.value] = { value: f.value, usages: [], routes: new Set() };
    if (lhGroups[f.value].usages.length < 3) lhGroups[f.value].usages.push({ tag: f.tag, routeLabel: f.routeLabel });
    lhGroups[f.value].routes.add(f.routeLabel);
  }
  Object.values(lhGroups).sort((a, b) => parseFloat(a.value) - parseFloat(b.value)).forEach(({ value, usages, routes }, i) => {
    tokens[`typography.lineHeight.${i}`] = {
      $value:  value,
      $type:   'lineHeights',
      _usages: usages,
      _routes: [...routes],
    };
  });

  return tokens;
}

// ─── Spacing normalization ────────────────────────────────────────────────────

export function normalizeSpacing(rawSpacings) {
  const groups = {};

  for (const s of rawSpacings) {
    const px = parseFloat(s.value);
    if (!px || px <= 0 || px > 200) continue;
    const snapped = Math.round(px / 4) * 4;
    if (!groups[snapped]) groups[snapped] = { px: snapped, usages: [], routes: new Set() };
    if (groups[snapped].usages.length < 5) groups[snapped].usages.push({ prop: s.prop, tag: s.tag, label: s.label, routeLabel: s.routeLabel });
    groups[snapped].routes.add(s.routeLabel);
  }

  const tokens = {};
  Object.values(groups)
    .sort((a, b) => a.px - b.px)
    .forEach(({ px, usages, routes }, i) => {
      tokens[`spacing.${i + 1}`] = {
        $value:  `${px}px`,
        $type:   'spacing',
        _usages: usages,
        _routes: [...routes],
      };
    });

  return tokens;
}

// ─── Border radius ────────────────────────────────────────────────────────────

export function normalizeRadii(rawRadii) {
  const names  = ['none', 'sm', 'md', 'lg', 'xl', '2xl', '3xl'];
  const groups = {};

  for (const r of rawRadii) {
    if (!groups[r.value]) groups[r.value] = { value: r.value, usages: [], routes: new Set() };
    if (groups[r.value].usages.length < 5) groups[r.value].usages.push({ tag: r.tag, label: r.label, routeLabel: r.routeLabel });
    groups[r.value].routes.add(r.routeLabel);
  }

  const tokens = {};
  Object.values(groups)
    .sort((a, b) => parseFloat(a.value) - parseFloat(b.value))
    .forEach(({ value, usages, routes }, i) => {
      const isRound = parseFloat(value) >= 999 || value.includes('50%') || value.includes('9999');
      const name = isRound ? 'full' : (names[i] ?? `r${i}`);
      tokens[`borderRadius.${name}`] = {
        $value:  value,
        $type:   'borderRadius',
        _usages: usages,
        _routes: [...routes],
      };
    });

  return tokens;
}

// ─── Shadows ─────────────────────────────────────────────────────────────────

export function normalizeShadows(rawShadows) {
  const names  = ['xs', 'sm', 'md', 'lg', 'xl'];
  const groups = {};

  for (const s of rawShadows) {
    if (s.prop !== 'box-shadow' || s.value === 'none') continue;
    if (!groups[s.value]) groups[s.value] = { value: s.value, usages: [], routes: new Set() };
    if (groups[s.value].usages.length < 5) groups[s.value].usages.push({ tag: s.tag, label: s.label, routeLabel: s.routeLabel });
    groups[s.value].routes.add(s.routeLabel);
  }

  const tokens = {};
  Object.values(groups).forEach(({ value, usages, routes }, i) => {
    tokens[`shadow.${names[i] ?? `shadow-${i}`}`] = {
      $value:  value,
      $type:   'boxShadow',
      _usages: usages,
      _routes: [...routes],
    };
  });

  return tokens;
}

// ─── CSS vars → supplementary tokens ─────────────────────────────────────────

export function normalizeCssVars(cssVars) {
  const tokens = {};
  for (const v of cssVars) {
    const key = v.name.replace(/^--/, '').replace(/-([a-z0-9])/g, (_, c) => `.${c}`);
    tokens[`cssVar.${key}`] = {
      $value:  v.value,
      $type:   guessType(v.value),
      _routes: v.routes ?? [v.routeLabel],
    };
  }
  return tokens;
}

function guessType(val) {
  if (!val) return 'other';
  if (val.match(/^#[0-9a-f]{3,8}$/i) || val.match(/^rgba?\(/)) return 'color';
  if (val.match(/px$/))     return 'sizing';
  if (val.match(/^[\d.]+$/)) return 'number';
  return 'other';
}

// ─── Utility ─────────────────────────────────────────────────────────────────

function dedupByValue(arr) {
  const seen = new Set();
  return arr.filter(({ value }) => {
    if (seen.has(value)) return false;
    seen.add(value);
    return true;
  });
}
