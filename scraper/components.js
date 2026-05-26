import { writeFileSync, mkdirSync } from 'fs';
import chroma from 'chroma-js';

// ─── Token resolver ─────────────────────────────────────────────────────────

function buildTokenIndex(cleanTokens) {
  const index = {};
  for (const [name, token] of Object.entries(cleanTokens)) {
    const varName = `--${name.replace(/\./g, '-')}`;
    const val = token.$value;

    if (name.startsWith('color.')) {
      try { index[chroma(val).hex()] = varName; } catch {}
    } else {
      index[val] = varName;
      index[String(val)] = varName;
    }
  }
  return index;
}

function resolveColor(val, index) {
  if (!val || val === 'rgba(0, 0, 0, 0)' || val === 'transparent') return null;
  try {
    const hex = chroma(val).hex();
    if (index[hex]) return index[hex];
    let closest = null, minDist = Infinity;
    for (const [refHex, varName] of Object.entries(index)) {
      if (!refHex.startsWith('#')) continue;
      const dist = chroma.deltaE(hex, refHex);
      if (dist < minDist) { minDist = dist; closest = varName; }
    }
    if (minDist < 8) return closest;
  } catch {}
  return val;
}

// ─── Component classification ───────────────────────────────────────────────

function classifySnap(snap) {
  const tag = snap.tag;
  const role = snap.role;
  const cls = snap.html?.match(/class="([^"]*)"/)?.[1] || '';

  if (tag === 'button' || role === 'button') return 'button';
  if (tag === 'input' || tag === 'select' || tag === 'textarea') return 'input';
  if (tag === 'a') {
    const def = snap.states?.default || {};
    const hasBg = def['background-color'] && def['background-color'] !== 'rgba(0, 0, 0, 0)' && def['background-color'] !== 'transparent';
    const hasBorder = def['border-top-width'] && def['border-top-width'] !== '0px' && def['border-top-style'] !== 'none';
    if (hasBg || hasBorder) return 'button';
    return 'link';
  }
  if (tag === 'nav' || role === 'navigation') return 'nav';
  if (role === 'dialog' || role === 'alertdialog') return 'modal';
  if (role === 'alert' || cls.includes('alert') || cls.includes('toast')) return 'alert';
  if (cls.includes('card')) return 'card';
  if (cls.includes('badge') || cls.includes('chip') || cls.includes('pill')) return 'badge';
  return 'other';
}

function variantSig(snap) {
  const def = snap.states?.default || {};
  return `${def['background-color'] || '-'}|${def['border-top-color'] || '-'}|${def['border-top-width'] || '-'}`;
}

// ─── Brief builder ──────────────────────────────────────────────────────────

function describeColor(val, index) {
  const resolved = resolveColor(val, index);
  if (!resolved) return null;
  if (resolved.startsWith('--')) return resolved;
  try { return chroma(val).hex(); } catch { return val; }
}

function describeButton(snap, index) {
  const def = snap.states?.default || {};
  const bg = describeColor(def['background-color'], index);
  const color = describeColor(def['color'], index);
  const border = def['border-top-width'] && def['border-top-width'] !== '0px' && def['border-top-style'] !== 'none'
    ? describeColor(def['border-top-color'], index)
    : null;
  const radius = def['border-radius'] || null;
  const padding = def['padding-top'] && def['padding-right']
    ? `${def['padding-top']} ${def['padding-right']}`
    : null;

  let variant = 'filled';
  if (!bg || bg === 'transparent' || bg === 'rgba(0, 0, 0, 0)') {
    variant = border ? 'outlined' : 'ghost';
  }

  const parts = [`${variant}`];
  if (bg && variant === 'filled') parts.push(`bg: ${bg}`);
  if (color) parts.push(`text: ${color}`);
  if (border) parts.push(`border: ${border}`);
  if (radius && radius !== '0px') parts.push(`radius: ${radius}`);
  if (padding) parts.push(`padding: ${padding}`);

  const stateChanges = [];
  for (const state of ['hover', 'focus', 'active']) {
    const s = snap.states?.[state];
    if (!s) continue;
    const changes = [];
    const sBg = s['background-color'];
    if (sBg && sBg !== def['background-color']) {
      const resolved = describeColor(sBg, index);
      if (resolved) changes.push(`bg -> ${resolved}`);
    }
    const sColor = s['color'];
    if (sColor && sColor !== def['color']) {
      const resolved = describeColor(sColor, index);
      if (resolved) changes.push(`text -> ${resolved}`);
    }
    const sShadow = s['box-shadow'];
    if (sShadow && sShadow !== def['box-shadow'] && sShadow !== 'none') {
      changes.push(`shadow added`);
    }
    if (changes.length) stateChanges.push(`${state}: ${changes.join(', ')}`);
  }

  return { label: snap.text || 'Button', variant, description: parts.join(', '), states: stateChanges };
}

function describeInput(snap, index) {
  const def = snap.states?.default || {};
  const bg = describeColor(def['background-color'], index);
  const border = def['border-top-width'] && def['border-top-width'] !== '0px'
    ? `${def['border-top-width']} ${def['border-top-style'] || 'solid'}`
    : null;
  const type = snap.type || snap.tag;

  const parts = [type];
  if (bg) parts.push(`bg: ${bg}`);
  if (border) parts.push(`border: ${border}`);
  if (def['border-radius'] && def['border-radius'] !== '0px') parts.push(`radius: ${def['border-radius']}`);

  return { label: snap.text || snap.placeholder || type, type, description: parts.join(', ') };
}

function describeLink(snap, index) {
  const def = snap.states?.default || {};
  const color = describeColor(def['color'], index);
  const decoration = def['text-decoration-line'] || null;

  const parts = [];
  if (color) parts.push(`color: ${color}`);
  if (decoration && decoration !== 'none') parts.push(`decoration: ${decoration}`);

  return { label: snap.text || 'Link', description: parts.join(', ') || 'default styling' };
}

function describeGeneric(snap, index) {
  const def = snap.states?.default || {};
  const bg = describeColor(def['background-color'], index);
  const border = def['border-top-color'] ? describeColor(def['border-top-color'], index) : null;
  const radius = def['border-radius'];

  const parts = [];
  if (bg) parts.push(`bg: ${bg}`);
  if (border) parts.push(`border: ${border}`);
  if (radius && radius !== '0px') parts.push(`radius: ${radius}`);

  return { label: snap.text || 'Component', description: parts.join(', ') || 'see screenshot' };
}

// ─── Main extraction ────────────────────────────────────────────────────────

export function extractComponents(snapshots, cleanTokens) {
  const index = buildTokenIndex(cleanTokens);

  const classified = {};
  for (const snap of snapshots) {
    const type = classifySnap(snap);
    if (type === 'other') continue;
    if (!classified[type]) classified[type] = [];
    classified[type].push(snap);
  }

  const inventory = {};

  for (const [type, snaps] of Object.entries(classified)) {
    // Deduplicate by visual signature
    const seen = new Set();
    const unique = snaps.filter(s => {
      const sig = variantSig(s);
      if (seen.has(sig)) return false;
      seen.add(sig);
      return true;
    });

    const describer = type === 'button' ? describeButton
      : type === 'input' ? describeInput
      : type === 'link' ? describeLink
      : describeGeneric;

    inventory[type] = unique.map(s => ({
      ...describer(s, index),
      route: s.routeLabel,
    }));
  }

  return inventory;
}

// ─── Output: components.json ────────────────────────────────────────────────

export function writeComponentsJSON(inventory, outputDir) {
  const dir = `${outputDir}/components`;
  mkdirSync(dir, { recursive: true });
  const path = `${dir}/components.json`;
  writeFileSync(path, JSON.stringify(inventory, null, 2));
  return path;
}

// ─── Output: components.md — the component brief ───────────────────────────

export function writeComponentsBrief(inventory, sourceUrl, outputDir) {
  const dir = `${outputDir}/components`;
  mkdirSync(dir, { recursive: true });

  const date = new Date().toISOString().split('T')[0];
  const host = sourceUrl.replace(/^https?:\/\//, '');

  let md = `# Component Brief\n`;
  md += `> ${host} — ${date}\n`;
  md += `> Use with: \`tokens.clean.css\` + screenshots\n\n`;

  const totalCount = Object.values(inventory).reduce((s, v) => s + v.length, 0);
  md += `**${totalCount} component variants** identified across ${Object.keys(inventory).length} types.\n\n`;

  const typeOrder = ['button', 'input', 'link', 'card', 'nav', 'badge', 'alert', 'modal'];

  for (const type of typeOrder) {
    const items = inventory[type];
    if (!items?.length) continue;

    md += `## ${type.charAt(0).toUpperCase() + type.slice(1)}s (${items.length})\n\n`;

    for (const item of items) {
      md += `- **${item.label}** — ${item.description}\n`;
      if (item.states?.length) {
        for (const state of item.states) {
          md += `  - ${state}\n`;
        }
      }
    }
    md += '\n';
  }

  md += `---\n\n`;
  md += `### How to use this brief\n\n`;
  md += `1. Open the page screenshot to see the actual components\n`;
  md += `2. Reference \`tokens.clean.css\` for all design token values\n`;
  md += `3. Token names prefixed with \`--\` map directly to CSS custom properties\n`;
  md += `4. Build components using the tokens — don't hardcode colors or spacing\n`;

  const path = `${dir}/components.md`;
  writeFileSync(path, md);
  return path;
}
