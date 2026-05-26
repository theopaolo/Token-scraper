import { writeFileSync } from 'fs';

function normalizeValue(val) {
  let v = val.trim().toLowerCase();
  v = v.replace(/\s+/g, ' ');
  if (v === '0px' || v === '0rem' || v === '0em') v = '0';
  return v;
}

export function analyzeTokens(flatTokens) {
  const byValue = {};

  for (const [name, token] of Object.entries(flatTokens)) {
    const norm = normalizeValue(token.$value);
    if (!byValue[norm]) byValue[norm] = [];
    byValue[norm].push({ name, type: token.$type, value: token.$value, routes: token._routes ?? [] });
  }

  const duplicateGroups = [];
  let duplicateCount = 0;

  for (const [value, entries] of Object.entries(byValue)) {
    if (entries.length > 1) {
      duplicateGroups.push({
        value: entries[0].value,
        count: entries.length,
        tokens: entries.map(e => e.name),
        type: entries[0].type,
      });
      duplicateCount += entries.length - 1;
    }
  }

  duplicateGroups.sort((a, b) => b.count - a.count);

  const total = Object.keys(flatTokens).length;
  const unique = Object.keys(byValue).length;

  return {
    total,
    unique,
    duplicateCount,
    duplicationRatio: total > 0 ? Math.round((duplicateCount / total) * 100) : 0,
    grade: gradeHealth(duplicateCount, total),
    groups: duplicateGroups,
  };
}

function gradeHealth(dupes, total) {
  if (total === 0) return { score: '-', label: 'No tokens' };
  const ratio = dupes / total;
  if (ratio < 0.05) return { score: 'A', label: 'Excellent — minimal duplication' };
  if (ratio < 0.15) return { score: 'B', label: 'Good — some redundancy' };
  if (ratio < 0.30) return { score: 'C', label: 'Fair — needs cleanup' };
  if (ratio < 0.50) return { score: 'D', label: 'Poor — significant duplication' };
  return { score: 'F', label: 'Critical — heavy duplication, needs refactor' };
}

export function deduplicateTokens(flatTokens) {
  const byValue = {};

  for (const [name, token] of Object.entries(flatTokens)) {
    const norm = normalizeValue(token.$value);
    if (!byValue[norm]) byValue[norm] = { canonical: null, aliases: [], token: null };

    const entry = byValue[norm];
    const isBetter = !entry.canonical
      || preferName(name, entry.canonical)
      || (token._routes?.length ?? 0) > (entry.token._routes?.length ?? 0);

    if (isBetter) {
      if (entry.canonical) entry.aliases.push(entry.canonical);
      entry.canonical = name;
      entry.token = token;
    } else {
      entry.aliases.push(name);
    }
  }

  const clean = {};
  const aliasMap = {};

  for (const { canonical, aliases, token } of Object.values(byValue)) {
    clean[canonical] = { ...token };
    if (aliases.length) {
      aliasMap[canonical] = aliases;
    }
  }

  return { clean, aliasMap };
}

function preferName(candidate, current) {
  const semanticWeight = (n) => {
    if (n.startsWith('color.brand') || n.startsWith('color.action')) return 10;
    if (n.startsWith('color.neutral')) return 8;
    if (n.startsWith('typography.')) return 8;
    if (n.startsWith('spacing.')) return 8;
    if (n.startsWith('borderRadius.')) return 8;
    if (n.startsWith('shadow.')) return 8;
    if (n.startsWith('cssVar.')) return 2;
    return 5;
  };
  return semanticWeight(candidate) > semanticWeight(current);
}

export function buildCleanCSS(cleanTokens, aliasMap, sourceUrl) {
  const groups = {
    color: [], typography: [], spacing: [],
    radius: [], shadow: [], other: [],
  };

  for (const [path, token] of Object.entries(cleanTokens)) {
    if (path.startsWith('cssVar.')) continue;
    const varName = `--${path.replace(/\./g, '-')}`;
    const aliases = aliasMap[path];
    const aliasComment = aliases?.length
      ? `  /* replaces: ${aliases.map(a => '--' + a.replace(/\./g, '-')).join(', ')} */\n`
      : '';
    const formatComment = token.lch ? `  /* ${token.lch} | ${token.oklch} */\n` : '';
    const line = `${aliasComment}${formatComment}  ${varName}: ${token.$value};`;

    if (path.startsWith('color.')) groups.color.push(line);
    else if (path.startsWith('typography.')) groups.typography.push(line);
    else if (path.startsWith('spacing.')) groups.spacing.push(line);
    else if (path.startsWith('borderRadius.')) groups.radius.push(line);
    else if (path.startsWith('shadow.')) groups.shadow.push(line);
    else groups.other.push(line);
  }

  const sections = [];
  sections.push(`/* ==========================================================================`);
  sections.push(`   Clean Design Tokens — deduplicated from ${sourceUrl}`);
  sections.push(`   Generated: ${new Date().toISOString().split('T')[0]}`);
  sections.push(`   ========================================================================== */`);
  sections.push('');

  const labels = {
    color: 'Colors', typography: 'Typography', spacing: 'Spacing',
    radius: 'Border Radius', shadow: 'Shadows', other: 'Other',
  };
  for (const [key, label] of Object.entries(labels)) {
    if (groups[key].length) {
      sections.push(`  /* ── ${label} ── */`);
      sections.push(...groups[key]);
      sections.push('');
    }
  }

  return `:root {\n${sections.join('\n')}\n}\n`;
}

export function buildHealthReport(analysis, overview, sourceUrl, { brandAssets, borders, components, spacingScale, colorTokens } = {}) {
  const { total, unique, duplicateCount, duplicationRatio, grade, groups } = analysis;

  let md = `# CSS Health Report
> Source: ${sourceUrl}
> Generated: ${new Date().toISOString().split('T')[0]}

## Overview

| Metric | Value |
|---|---|
| Total tokens extracted | ${total} |
| Unique values | ${unique} |
| Duplicate tokens | ${duplicateCount} |
| Duplication ratio | ${duplicationRatio}% |
| **Health grade** | **${grade.score}** — ${grade.label} |

`;

  // ── CSS Overview stats ──
  if (overview) {
    const s = overview.summary;
    md += `## Page Stats

| Metric | Value |
|---|---|
| Elements | ${s.elements} |
| External stylesheets | ${s.externalStylesheets} |
| Inline style elements | ${s.inlineStyleElements} |
| Style rules | ${s.styleRules} |

**Selectors:** ${s.selectors.class} class, ${s.selectors.id} ID, ${s.selectors.type} type, ${s.selectors.universal} universal, ${s.selectors.attribute} attribute

`;

    // ── Colors by usage ──
    md += `## Colors by Usage\n\n`;
    for (const [usage, label] of [['background', 'Background colors'], ['text', 'Text colors'], ['border', 'Border colors'], ['fill', 'Fill colors']]) {
      const colors = overview.colors[usage];
      if (!colors.length) continue;
      md += `### ${label}: ${colors.length}\n\n`;
      md += `| Color | Occurrences |\n|---|---|\n`;
      md += colors.map(c => `| \`${c.value}\` | ${c.count} |`).join('\n');
      md += '\n\n';
    }

    // ── Font info ──
    if (overview.fonts.length) {
      md += `## Font Info\n\n`;
      for (const font of overview.fonts) {
        md += `### ${font.family}\n\n`;

        if (font.sizes.length) {
          md += `**font-size:**\n\n| Size | Occurrences |\n|---|---|\n`;
          md += font.sizes.map(s => `| ${s.value} | ${s.count} |`).join('\n');
          md += '\n\n';
        }
        if (font.weights.length) {
          md += `**font-weight:**\n\n| Weight | Occurrences |\n|---|---|\n`;
          md += font.weights.map(w => `| ${w.value} | ${w.count} |`).join('\n');
          md += '\n\n';
        }
        if (font.lineHeights.length) {
          md += `**line-height:**\n\n| Line height | Occurrences |\n|---|---|\n`;
          md += font.lineHeights.map(l => `| ${l.value} | ${l.count} |`).join('\n');
          md += '\n\n';
        }
      }
    }

    // ── Media queries ──
    if (overview.mediaQueries.length) {
      md += `## Media Queries\n\n| Query | Rules |\n|---|---|\n`;
      md += overview.mediaQueries.map(m => `| \`${m.query}\` | ${m.count} |`).join('\n');
      md += '\n\n';
    }

  }

  // ── Brand assets ──
  if (brandAssets) {
    md += `## Brand Assets\n\n`;
    if (brandAssets.logo) {
      const l = brandAssets.logo;
      md += `### Logo\n\n`;
      md += `| Property | Value |\n|---|---|\n`;
      md += `| Type | ${l.type} |\n`;
      if (l.src) md += `| Source | ${l.src} |\n`;
      md += `| Dimensions | ${l.width} x ${l.height}px |\n`;
      if (l.alt) md += `| Alt text | ${l.alt} |\n`;
      if (l.linkTo) md += `| Links to | ${l.linkTo} |\n`;
      md += '\n';
    }
    if (brandAssets.favicons.length) {
      md += `### Favicons & Meta Images\n\n`;
      md += `| Type | URL | Sizes |\n|---|---|---|\n`;
      md += brandAssets.favicons.map(f => `| ${f.rel} | ${f.href} | ${f.sizes || '-'} |`).join('\n');
      md += '\n\n';
    }
  }

  // ── Color formats (LCH/OKLCH) ──
  if (colorTokens && Object.keys(colorTokens).length) {
    md += `## Color Formats\n\n`;
    md += `| Token | Hex | LCH | OKLCH |\n|---|---|---|---|\n`;
    for (const [name, token] of Object.entries(colorTokens)) {
      if (token.lch) {
        md += `| \`${name}\` | \`${token.$value}\` | \`${token.lch}\` | \`${token.oklch}\` |\n`;
      }
    }
    md += '\n';
  }

  // ── Spacing scale ──
  if (spacingScale) {
    md += `## Spacing Scale\n\n`;
    md += `| Property | Value |\n|---|---|\n`;
    md += `| Base unit | ${spacingScale.base}px |\n`;
    md += `| Grid conformance | ${spacingScale.confidence}% |\n\n`;
  }

  // ── Borders ──
  if (borders?.length) {
    md += `## Border Combinations\n\n`;
    md += `| Border | Count | Elements |\n|---|---|---|\n`;
    md += borders.map(b => `| \`${b.width} ${b.style} ${b.color}\` | ${b.count} | ${b.elements.join(', ')} |`).join('\n');
    md += '\n\n';
  }

  // ── Components ──
  if (components) {
    if (components.buttons.length) {
      md += `## Button Variants (${components.buttons.length})\n\n`;
      for (const btn of components.buttons) {
        md += `### ${btn.label}\n\n`;
        for (const [state, styles] of Object.entries(btn.states)) {
          md += `**${state}:**\n`;
          for (const [prop, val] of Object.entries(styles)) {
            if (val) md += `- ${prop}: \`${val}\`\n`;
          }
          md += '\n';
        }
      }
    }
    if (components.inputs.length) {
      md += `## Input Variants (${components.inputs.length})\n\n`;
      for (const inp of components.inputs) {
        md += `### ${inp.type}\n\n`;
        for (const [state, styles] of Object.entries(inp.states)) {
          md += `**${state}:**\n`;
          for (const [prop, val] of Object.entries(styles)) {
            if (val) md += `- ${prop}: \`${val}\`\n`;
          }
          md += '\n';
        }
      }
    }
    if (components.links.length) {
      md += `## Link Variants (${components.links.length})\n\n`;
      for (const link of components.links) {
        md += `### ${link.text}\n\n`;
        for (const [state, styles] of Object.entries(link.states)) {
          md += `**${state}:**\n`;
          for (const [prop, val] of Object.entries(styles)) {
            if (val) md += `- ${prop}: \`${val}\`\n`;
          }
          md += '\n';
        }
      }
    }
  }

  // ── Breakpoints ──
  if (overview?.mediaQueries?.length) {
    const breakpoints = overview.mediaQueries
      .map(m => m.query.match(/min-width:\s*(\d+)px/)?.[1])
      .filter(Boolean)
      .map(Number)
      .sort((a, b) => b - a);
    if (breakpoints.length) {
      md += `## Breakpoints\n\n`;
      md += breakpoints.map(bp => `\`${bp}px\``).join(' -> ');
      md += '\n\n';
    }
  }

  // ── Duplicate groups ──
  if (groups.length) {
    md += `## Duplicate Groups

${groups.length} values are defined multiple times:\n\n`;

    for (const group of groups) {
      md += `### \`${group.value}\` (${group.count}x)\n`;
      md += group.tokens.map(t => `- \`--${t.replace(/\./g, '-')}\``).join('\n');
      md += '\n\n';
    }
  } else {
    md += `## No duplicates found\n\nAll token values are unique.\n`;
  }

  return md;
}

export function structureComponents(snapshots) {
  const components = { buttons: [], inputs: [], links: [] };

  for (const snap of snapshots) {
    const tag = snap.tag;
    const cls = snap.states?.default?.['font-family'] ? '' : '';
    const def = snap.states?.default || {};

    if (tag === 'button' || tag === 'a' && def['cursor'] === 'pointer' || snap.role === 'button') {
      const variant = {
        label: snap.text || 'Button',
        classes: snap.states?.default ? Object.keys(snap.states.default).length : 0,
        states: {},
      };
      for (const [state, styles] of Object.entries(snap.states || {})) {
        variant.states[state] = {
          backgroundColor: styles['background-color'] || null,
          color: styles['color'] || null,
          padding: formatPadding(styles),
          borderRadius: styles['border-radius'] || null,
          border: formatBorder(styles),
          boxShadow: styles['box-shadow'] || null,
          outline: styles['outline-color'] && styles['outline-style'] !== 'none'
            ? `${styles['outline-color']} ${styles['outline-style']} ${styles['outline-width']}`
            : null,
          fontSize: styles['font-size'] || null,
          fontWeight: styles['font-weight'] || null,
        };
      }
      components.buttons.push(variant);
    }

    else if (['input', 'select', 'textarea'].includes(tag)) {
      const variant = {
        type: snap.type || tag,
        placeholder: snap.placeholder || null,
        states: {},
      };
      for (const [state, styles] of Object.entries(snap.states || {})) {
        variant.states[state] = {
          backgroundColor: styles['background-color'] || null,
          color: styles['color'] || null,
          border: formatBorder(styles),
          borderRadius: styles['border-radius'] || null,
          padding: formatPadding(styles),
          boxShadow: styles['box-shadow'] || null,
          fontSize: styles['font-size'] || null,
        };
      }
      components.inputs.push(variant);
    }

    else if (tag === 'a') {
      const variant = {
        text: snap.text || 'Link',
        states: {},
      };
      for (const [state, styles] of Object.entries(snap.states || {})) {
        variant.states[state] = {
          color: styles['color'] || null,
          textDecoration: styles['text-decoration-line'] || null,
          fontWeight: styles['font-weight'] || null,
        };
      }
      components.links.push(variant);
    }
  }

  // Deduplicate buttons by visual signature (bg+color+padding)
  components.buttons = deduplicateBySignature(components.buttons, b => {
    const d = b.states.default || {};
    return `${d.backgroundColor}|${d.color}|${d.padding}|${d.borderRadius}`;
  });
  components.links = deduplicateBySignature(components.links, l => {
    const d = l.states.default || {};
    return `${d.color}|${d.textDecoration}`;
  });

  return components;
}

function formatPadding(styles) {
  const t = styles['padding-top'], r = styles['padding-right'];
  const b = styles['padding-bottom'], l = styles['padding-left'];
  if (!t && !r && !b && !l) return null;
  if (t === b && r === l) return `${t} ${r}`;
  return `${t || '0px'} ${r || '0px'} ${b || '0px'} ${l || '0px'}`;
}

function formatBorder(styles) {
  const w = styles['border-top-width'];
  const s = styles['border-top-style'];
  const c = styles['border-top-color'];
  if (!w || w === '0px' || s === 'none') return null;
  return `${w} ${s} ${c}`;
}

function deduplicateBySignature(items, keyFn) {
  const seen = new Set();
  return items.filter(item => {
    const key = keyFn(item);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export function writeCleanCSS(cleanTokens, aliasMap, sourceUrl, outputDir) {
  const path = `${outputDir}/tokens.clean.css`;
  writeFileSync(path, buildCleanCSS(cleanTokens, aliasMap, sourceUrl));
  return path;
}

export function writeHealthReport(analysis, overview, sourceUrl, outputDir, extras = {}) {
  const path = `${outputDir}/health-report.md`;
  writeFileSync(path, buildHealthReport(analysis, overview, sourceUrl, extras));
  return path;
}
