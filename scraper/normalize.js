import chroma from 'chroma-js';
import namer from 'color-namer';

// ─── Color clustering ─────────────────────────────────────────────────────────

function toChroma(val) {
  try { return chroma(val); }
  catch { return null; }
}

function isNeutral(c) {
  const [, s] = c.hsl();
  return isNaN(s) || s < 0.08;
}

export function clusterColors(rawColors) {
  const countMap = {};

  for (const entry of rawColors) {
    const c = toChroma(entry.value);
    if (!c || c.alpha() < 0.05) continue;
    const hex = c.hex();

    if (!countMap[hex]) {
      countMap[hex] = { hex, chroma: c, count: 0, usages: [] };
    }
    countMap[hex].count++;
    if (countMap[hex].usages.length < 8) {
      countMap[hex].usages.push({
        prop: entry.prop, tag: entry.tag, label: entry.label,
        selector: entry.selector, route: entry.route, routeLabel: entry.routeLabel,
      });
    }
  }

  const entries = Object.values(countMap).sort((a, b) => b.count - a.count);

  const THRESHOLD = 10;
  const clusters = [];
  const assigned = new Set();

  for (const entry of entries) {
    if (assigned.has(entry.hex)) continue;
    const cluster = [entry];
    assigned.add(entry.hex);

    for (const other of entries) {
      if (assigned.has(other.hex)) continue;
      if (chroma.deltaE(entry.chroma, other.chroma) < THRESHOLD) {
        cluster.push(other);
        assigned.add(other.hex);
      }
    }

    const rep = cluster.reduce((a, b) => a.count > b.count ? a : b);

    const allUsages = cluster.flatMap(c => c.usages);
    const seenUsage = new Set();
    const usages = allUsages.filter(u => {
      const key = `${u.routeLabel}|${u.prop}|${u.tag}`;
      if (seenUsage.has(key)) return false;
      seenUsage.add(key);
      return true;
    }).slice(0, 10);

    const routes = [...new Set(allUsages.map(u => u.routeLabel))];

    clusters.push({
      hex: rep.hex,
      chroma: rep.chroma,
      count: cluster.reduce((s, c) => s + c.count, 0),
      usages, routes,
      variants: cluster.map(c => c.hex),
    });
  }

  return clusters.sort((a, b) => b.count - a.count);
}

// ─── Color naming ─────────────────────────────────────────────────────────────

function colorSlug(hex) {
  try {
    const names = namer(hex, { pick: ['ntc'] });
    return names.ntc[0].name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/-+$/, '');
  } catch {
    return hex.replace('#', '');
  }
}

export function nameColors(clusters) {
  const neutrals = clusters.filter(c => isNeutral(c.chroma))
    .sort((a, b) => chroma(b.hex).luminance() - chroma(a.hex).luminance());
  const branded = clusters.filter(c => !isNeutral(c.chroma))
    .sort((a, b) => b.count - a.count);

  const tokens = {};
  const usedNames = new Set();

  function uniqueName(base) {
    if (!usedNames.has(base)) { usedNames.add(base); return base; }
    for (let i = 2; ; i++) {
      const n = `${base}-${i}`;
      if (!usedNames.has(n)) { usedNames.add(n); return n; }
    }
  }

  function colorFormats(hex) {
    try {
      const c = chroma(hex);
      const [l, ch, h] = c.lch();
      const lch = `lch(${l.toFixed(2)}% ${ch.toFixed(2)} ${(h || 0).toFixed(2)})`;
      const [ol, oc, oh] = c.oklch();
      const oklch = `oklch(${(ol * 100).toFixed(2)}% ${oc.toFixed(3)} ${(oh || 0).toFixed(2)})`;
      return { lch, oklch };
    } catch {
      return {};
    }
  }

  neutrals.forEach((c) => {
    const lum = Math.round(chroma(c.hex).luminance() * 900) + 100;
    const step = Math.round(lum / 100) * 100;
    const name = uniqueName(`color.neutral.${step}`);
    tokens[name] = {
      $value: c.hex, $type: 'color',
      _count: c.count, _usages: c.usages, _routes: c.routes, _variants: c.variants,
      ...colorFormats(c.hex),
    };
  });

  branded.forEach((c, i) => {
    const slug = colorSlug(c.hex);
    let prefix;
    if (i === 0) prefix = 'color.brand';
    else if (i === 1) prefix = 'color.brand';
    else prefix = 'color.accent';

    const usedOnButton = c.usages.some(u =>
      u.prop === 'background-color' && (u.tag === 'button' || u.cls?.includes('btn'))
    );
    if (usedOnButton) prefix = 'color.action';

    const name = uniqueName(`${prefix}.${slug}`);
    tokens[name] = {
      $value: c.hex, $type: 'color',
      _count: c.count, _usages: c.usages, _routes: c.routes, _variants: c.variants,
      ...colorFormats(c.hex),
    };
  });

  return tokens;
}

// ─── Typography normalization ────────────────────────────────────────────────

export function normalizeTypography(raw) {
  const tokens = {};

  const families = dedupByValue(raw.fontFamilies).slice(0, 3);
  families.forEach((f, i) => {
    const name = i === 0 ? 'typography.fontFamily.primary'
               : i === 1 ? 'typography.fontFamily.secondary'
               :            'typography.fontFamily.mono';
    tokens[name] = {
      $value: f.value.replace(/"/g, ''), $type: 'fontFamilies',
      _usages: [{ tag: f.tag, routeLabel: f.routeLabel }], _routes: [f.routeLabel],
    };
  });

  const scaleNames = ['display', 'h1', 'h2', 'h3', 'h4', 'h5', 'body-lg', 'body', 'body-sm', 'caption', 'overline'];
  const sizeGroups = {};
  for (const f of raw.fontSizes) {
    const px = parseFloat(f.value);
    if (!px) continue;
    if (!sizeGroups[px]) sizeGroups[px] = { px, usages: [], routes: new Set() };
    if (sizeGroups[px].usages.length < 5) sizeGroups[px].usages.push({ tag: f.tag, label: f.label, routeLabel: f.routeLabel });
    sizeGroups[px].routes.add(f.routeLabel);
  }
  Object.values(sizeGroups).sort((a, b) => b.px - a.px).forEach(({ px, usages, routes }, i) => {
    tokens[`typography.fontSize.${scaleNames[i] ?? `step-${i}`}`] = {
      $value: `${px}px`, $type: 'fontSizes', _usages: usages, _routes: [...routes],
    };
  });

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
      $value: String(value), $type: 'fontWeights', _usages: usages, _routes: [...routes],
    };
  });

  const lhGroups = {};
  for (const f of raw.lineHeights) {
    if (!lhGroups[f.value]) lhGroups[f.value] = { value: f.value, usages: [], routes: new Set() };
    if (lhGroups[f.value].usages.length < 3) lhGroups[f.value].usages.push({ tag: f.tag, routeLabel: f.routeLabel });
    lhGroups[f.value].routes.add(f.routeLabel);
  }
  Object.values(lhGroups).sort((a, b) => parseFloat(a.value) - parseFloat(b.value)).forEach(({ value, usages, routes }, i) => {
    tokens[`typography.lineHeight.${i}`] = {
      $value: value, $type: 'lineHeights', _usages: usages, _routes: [...routes],
    };
  });

  return tokens;
}

// ─── Spacing normalization ──────────────────────────────────────────────────

export function detectSpacingScale(rawSpacings) {
  const values = [];
  for (const s of rawSpacings) {
    const px = parseFloat(s.value);
    if (px > 0 && px <= 200) values.push(px);
  }
  if (!values.length) return null;

  const candidates = [4, 8, 6, 5, 10];
  let bestBase = 4;
  let bestScore = 0;

  for (const base of candidates) {
    const onGrid = values.filter(v => v % base === 0).length;
    const score = onGrid / values.length;
    if (score > bestScore) { bestScore = score; bestBase = base; }
  }

  return { base: bestBase, confidence: Math.round(bestScore * 100) };
}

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
  Object.values(groups).sort((a, b) => a.px - b.px).forEach(({ px, usages, routes }, i) => {
    tokens[`spacing.${i + 1}`] = {
      $value: `${px}px`, $type: 'spacing', _usages: usages, _routes: [...routes],
    };
  });

  return tokens;
}

// ─── Border radius ──────────────────────────────────────────────────────────

export function normalizeRadii(rawRadii) {
  const names = ['none', 'sm', 'md', 'lg', 'xl', '2xl', '3xl'];
  const groups = {};

  for (const r of rawRadii) {
    if (!groups[r.value]) groups[r.value] = { value: r.value, usages: [], routes: new Set() };
    if (groups[r.value].usages.length < 5) groups[r.value].usages.push({ tag: r.tag, label: r.label, routeLabel: r.routeLabel });
    groups[r.value].routes.add(r.routeLabel);
  }

  const tokens = {};
  Object.values(groups).sort((a, b) => parseFloat(a.value) - parseFloat(b.value)).forEach(({ value, usages, routes }, i) => {
    const isRound = parseFloat(value) >= 999 || value.includes('50%') || value.includes('9999');
    const name = isRound ? 'full' : (names[i] ?? `r${i}`);
    tokens[`borderRadius.${name}`] = {
      $value: value, $type: 'borderRadius', _usages: usages, _routes: [...routes],
    };
  });

  return tokens;
}

// ─── Shadows ────────────────────────────────────────────────────────────────

export function normalizeShadows(rawShadows) {
  const names = ['xs', 'sm', 'md', 'lg', 'xl'];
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
      $value: value, $type: 'boxShadow', _usages: usages, _routes: [...routes],
    };
  });

  return tokens;
}

// ─── CSS vars → supplementary tokens ────────────────────────────────────────

export function normalizeCssVars(cssVars) {
  const tokens = {};
  for (const v of cssVars) {
    const key = v.name.replace(/^--/, '').replace(/-([a-z0-9])/g, (_, c) => `.${c}`);
    tokens[`cssVar.${key}`] = {
      $value: v.value, $type: guessType(v.value), _routes: v.routes ?? [v.routeLabel],
    };
  }
  return tokens;
}

function guessType(val) {
  if (!val) return 'other';
  if (val.match(/^[\d.]+$/)) return 'number';
  if (val.match(/px$|rem$|em$/)) return 'sizing';
  if (val.match(/^#[0-9a-f]{3,8}$/i) || val.match(/^rgba?\(/) || val.match(/^hsla?\(/)) return 'color';
  return 'other';
}

// ─── Utility ────────────────────────────────────────────────────────────────

function dedupByValue(arr) {
  const seen = new Set();
  return arr.filter(({ value }) => {
    if (seen.has(value)) return false;
    seen.add(value);
    return true;
  });
}
