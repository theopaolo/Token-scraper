/**
 * normalize.js
 * Transforms the raw token pool into a structured, named token set.
 * - Deduplicates and clusters colors
 * - Snaps spacing to a 4px grid
 * - Names tokens semantically based on usage context
 */

// ─── Color utilities (pure JS, no imports needed for bundling) ────────────────

function parseRgb(val) {
  if (!val) return null;

  // rgb(r, g, b) or rgba(r, g, b, a)
  const rgba = val.match(/rgba?\(\s*([\d.]+),\s*([\d.]+),\s*([\d.]+)(?:,\s*([\d.]+))?\s*\)/);
  if (rgba) {
    return {
      r: parseFloat(rgba[1]),
      g: parseFloat(rgba[2]),
      b: parseFloat(rgba[3]),
      a: rgba[4] !== undefined ? parseFloat(rgba[4]) : 1,
    };
  }

  // hex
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
  const toH = v => Math.round(v).toString(16).padStart(2, '0');
  const hex = `#${toH(r)}${toH(g)}${toH(b)}`;
  return a < 1 ? hex + toH(a * 255) : hex;
}

// Euclidean distance in RGB space (good enough for deduplication)
function colorDistance(a, b) {
  return Math.sqrt(
    Math.pow(a.r - b.r, 2) +
    Math.pow(a.g - b.g, 2) +
    Math.pow(a.b - b.b, 2)
  );
}

// Relative luminance (WCAG)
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
  // Parse + count usage
  const countMap = {};
  for (const { value, prop, tag, cls } of rawColors) {
    const rgb = parseRgb(value);
    if (!rgb || rgb.a < 0.05) continue; // skip near-transparent
    const hex = toHex(rgb);
    if (!countMap[hex]) {
      countMap[hex] = { hex, rgb, count: 0, props: new Set(), tags: new Set() };
    }
    countMap[hex].count++;
    countMap[hex].props.add(prop);
    countMap[hex].tags.add(tag);
  }

  const entries = Object.values(countMap).sort((a, b) => b.count - a.count);

  // Cluster: merge colors within a distance of 18 (visually very similar)
  const THRESHOLD = 18;
  const clusters = [];
  const assigned = new Set();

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

    // Representative = most-used hex in the cluster
    const rep = cluster.reduce((a, b) => a.count > b.count ? a : b);
    clusters.push({
      hex:   rep.hex,
      rgb:   rep.rgb,
      count: cluster.reduce((s, c) => s + c.count, 0),
      props: new Set(cluster.flatMap(c => [...c.props])),
      tags:  new Set(cluster.flatMap(c => [...c.tags])),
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

  // Neutrals → gray scale 100–900
  neutrals.forEach((c, i) => {
    const step = Math.round((i / Math.max(neutrals.length - 1, 1)) * 8) * 100 + 100;
    tokens[`color.neutral.${step}`] = { $value: c.hex, $type: 'color', _count: c.count };
  });

  // First branded = primary, second = secondary, rest = accent-N
  branded.forEach((c, i) => {
    let name;
    if (i === 0) name = 'color.brand.primary';
    else if (i === 1) name = 'color.brand.secondary';
    else name = `color.brand.accent${i - 1}`;

    // Check for semantic hints
    const props = [...c.props];
    const tags  = [...c.tags];
    if (props.includes('background-color') && tags.some(t => ['button', '[class*="btn"]'].includes(t))) {
      name = name.replace('brand', 'action');
    }

    tokens[name] = { $value: c.hex, $type: 'color', _count: c.count };
  });

  // CSS vars override: if the site already has semantic var names, use them
  return tokens;
}

// ─── Typography normalization ─────────────────────────────────────────────────

export function normalizeTypography(raw) {
  const tokens = {};

  // Font families — deduplicate, pick top 2
  const families = dedupByValue(raw.fontFamilies)
    .slice(0, 3)
    .map((f, i) => {
      const name = i === 0 ? 'typography.fontFamily.primary' : `typography.fontFamily.${i === 1 ? 'secondary' : 'mono'}`;
      return [name, { $value: f.value.replace(/"/g, ''), $type: 'fontFamily' }];
    });
  families.forEach(([k, v]) => { tokens[k] = v; });

  // Font sizes — deduplicate, sort descending, name by scale
  const scaleNames = ['display', 'h1', 'h2', 'h3', 'h4', 'h5', 'body-lg', 'body', 'body-sm', 'caption', 'overline'];
  const sizes = dedupByValue(raw.fontSizes)
    .map(f => parseFloat(f.value))
    .filter(Boolean)
    .sort((a, b) => b - a);
  const uniqueSizes = [...new Set(sizes)];
  uniqueSizes.forEach((size, i) => {
    const name = `typography.fontSize.${scaleNames[i] ?? `step-${i}`}`;
    tokens[name] = { $value: `${size}px`, $type: 'dimension' };
  });

  // Font weights
  const weights = { 400: 'regular', 500: 'medium', 600: 'semibold', 700: 'bold', 800: 'extrabold', 900: 'black' };
  const seenWeights = new Set(raw.fontWeights.map(f => f.value));
  seenWeights.forEach(w => {
    const label = weights[w] ?? `weight-${w}`;
    tokens[`typography.fontWeight.${label}`] = { $value: w, $type: 'fontWeight' };
  });

  // Line heights
  const seenLH = [...new Set(raw.lineHeights.map(f => f.value))].sort();
  seenLH.forEach((lh, i) => {
    tokens[`typography.lineHeight.${i}`] = { $value: lh, $type: 'number' };
  });

  return tokens;
}

// ─── Spacing normalization ────────────────────────────────────────────────────

export function normalizeSpacing(rawSpacings) {
  const pxValues = rawSpacings
    .map(s => parseFloat(s.value))
    .filter(v => v > 0 && v < 200);

  const unique = [...new Set(pxValues)].sort((a, b) => a - b);

  // Snap to 4px grid
  const snapped = [...new Set(unique.map(v => Math.round(v / 4) * 4))].sort((a, b) => a - b);

  const tokens = {};
  snapped.forEach((v, i) => {
    tokens[`spacing.${i + 1}`] = { $value: `${v}px`, $type: 'dimension' };
  });
  return tokens;
}

// ─── Border radius ────────────────────────────────────────────────────────────

export function normalizeRadii(rawRadii) {
  const names = ['none', 'sm', 'md', 'lg', 'xl', 'full'];
  const values = [...new Set(rawRadii.map(r => r.value))].sort((a, b) => parseFloat(a) - parseFloat(b));

  const tokens = {};
  values.forEach((v, i) => {
    const isRound = parseFloat(v) >= 999 || v.includes('50%');
    const name = isRound ? 'full' : (names[i] ?? `r${i}`);
    tokens[`borderRadius.${name}`] = { $value: v, $type: 'dimension' };
  });
  return tokens;
}

// ─── Shadows ─────────────────────────────────────────────────────────────────

export function normalizeShadows(rawShadows) {
  const names = ['xs', 'sm', 'md', 'lg', 'xl'];
  const values = [...new Set(rawShadows.filter(s => s.prop === 'box-shadow').map(s => s.value))]
    .filter(v => v !== 'none');

  const tokens = {};
  values.forEach((v, i) => {
    tokens[`shadow.${names[i] ?? `shadow-${i}`}`] = { $value: v, $type: 'shadow' };
  });
  return tokens;
}

// ─── CSS vars → tokens ────────────────────────────────────────────────────────

export function normalizeCssVars(cssVars) {
  const tokens = {};
  for (const { name, value } of cssVars) {
    // Convert --color-brand-primary → color.brand.primary
    const key = name.replace(/^--/, '').replace(/-([a-z])/g, (_, c) => `.${c}`);
    tokens[`cssVar.${key}`] = { $value: value, $type: guessType(value) };
  }
  return tokens;
}

function guessType(val) {
  if (val.match(/^#|^rgb/)) return 'color';
  if (val.match(/px$/))     return 'dimension';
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
