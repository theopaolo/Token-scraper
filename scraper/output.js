import { writeFileSync, readFileSync, readdirSync } from 'fs';

function save(path, content) {
  writeFileSync(path, content);
  return path;
}

// ─── CSS custom properties ───────────────────────────────────────────────────

export function buildCSS(flatTokens, sourceUrl) {
  const groups = {
    color: [], typography: [], spacing: [],
    radius: [], shadow: [], cssVar: [], other: [],
  };

  for (const [path, token] of Object.entries(flatTokens)) {
    const varName = `--${path.replace(/\./g, '-')}`;
    const line = `  ${varName}: ${token.$value};`;

    if (path.startsWith('cssVar.')) groups.cssVar.push(line);
    else if (path.startsWith('color.')) groups.color.push(line);
    else if (path.startsWith('typography.')) groups.typography.push(line);
    else if (path.startsWith('spacing.')) groups.spacing.push(line);
    else if (path.startsWith('borderRadius.')) groups.radius.push(line);
    else if (path.startsWith('shadow.')) groups.shadow.push(line);
    else groups.other.push(line);
  }

  const sections = [];
  sections.push(`/* ==========================================================================`);
  sections.push(`   Design Tokens — extracted from ${sourceUrl}`);
  sections.push(`   Generated: ${new Date().toISOString().split('T')[0]}`);
  sections.push(`   ========================================================================== */`);
  sections.push('');

  const labels = {
    color: 'Colors', typography: 'Typography', spacing: 'Spacing',
    radius: 'Border Radius', shadow: 'Shadows', cssVar: 'Source CSS Variables', other: 'Other',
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

export function writeCSS(flatTokens, sourceUrl, outputDir) {
  const path = `${outputDir}/tokens.css`;
  return save(path, buildCSS(flatTokens, sourceUrl));
}

// ─── W3C Design Token Format ─────────────────────────────────────────────────

function buildW3C(flatTokens) {
  const out = {};
  for (const [path, token] of Object.entries(flatTokens)) {
    const parts = path.split('.');
    let node = out;
    for (let i = 0; i < parts.length - 1; i++) {
      node[parts[i]] = node[parts[i]] ?? {};
      node = node[parts[i]];
    }
    const clean = Object.fromEntries(Object.entries(token).filter(([k]) => !k.startsWith('_')));
    node[parts.at(-1)] = clean;
  }
  return out;
}

export function writeW3C(flatTokens, outputDir) {
  const path = `${outputDir}/tokens.json`;
  return save(path, JSON.stringify(buildW3C(flatTokens), null, 2));
}

// ─── Tokens Studio / Figma format ────────────────────────────────────────────

const TS_TYPE_MAP = {
  color: 'color', sizing: 'sizing', dimension: 'sizing', spacing: 'spacing',
  borderRadius: 'borderRadius', boxShadow: 'boxShadow', fontFamilies: 'fontFamilies',
  fontWeights: 'fontWeights', fontSizes: 'fontSizes', lineHeights: 'lineHeights',
  letterSpacing: 'letterSpacing', opacity: 'opacity', number: 'other', other: 'other',
};

function parseShadowForTS(cssValue) {
  const parts = cssValue.split(/\s+/);
  const colorMatch = cssValue.match(/rgba?\([^)]+\)|#[0-9a-f]{3,8}/i);
  return {
    x: parts[0] ?? '0', y: parts[1] ?? '0',
    blur: parts[2] ?? '0', spread: parts[3] ?? '0',
    color: colorMatch ? colorMatch[0] : '#00000020', type: 'dropShadow',
  };
}

function buildFigma(flatTokens) {
  const global = {};
  for (const [path, token] of Object.entries(flatTokens)) {
    if (path.startsWith('cssVar.') || !token.$value) continue;
    const parts = path.split('.');
    let node = global;
    for (let i = 0; i < parts.length - 1; i++) {
      node[parts[i]] = node[parts[i]] ?? {};
      node = node[parts[i]];
    }
    const tsType = TS_TYPE_MAP[token.$type] ?? 'other';
    let value = token.$value;
    if (tsType === 'boxShadow') value = parseShadowForTS(token.$value);
    node[parts.at(-1)] = { value, type: tsType };
  }
  return { $metadata: { tokenSetOrder: ['global'] }, $themes: [], global };
}

export function writeFigma(flatTokens, outputDir) {
  const path = `${outputDir}/tokens-figma.json`;
  return save(path, JSON.stringify(buildFigma(flatTokens), null, 2));
}

// ─── Markdown reference doc ──────────────────────────────────────────────────

function buildMarkdown(flatTokens, sourceUrl, routeLabels, { brandAssets, spacingScale } = {}) {
  const cats = {
    'Brand Colors': Object.entries(flatTokens).filter(([k]) => k.startsWith('color.brand') || k.startsWith('color.action')),
    'Neutral Colors': Object.entries(flatTokens).filter(([k]) => k.startsWith('color.neutral')),
    'Typography': Object.entries(flatTokens).filter(([k]) => k.startsWith('typography.')),
    'Spacing': Object.entries(flatTokens).filter(([k]) => k.startsWith('spacing.')),
    'Border Radius': Object.entries(flatTokens).filter(([k]) => k.startsWith('borderRadius.')),
    'Shadows': Object.entries(flatTokens).filter(([k]) => k.startsWith('shadow.')),
  };
  const row = ([k, t]) => `| \`${k}\` | \`${t.$value}\` | ${(t._routes ?? []).join(', ')} |`;
  const section = (title, rows) => rows.length
    ? `\n## ${title}\n\n| Token | Value | Seen on |\n|---|---|---|\n${rows.map(row).join('\n')}\n` : '';

  let md = `# Design System Reference
> Auto-generated by Token Scraper on ${new Date().toISOString().split('T')[0]}
> Source: ${sourceUrl}
> Routes scraped: ${routeLabels.join(', ')}

`;

  if (brandAssets?.logo) {
    const l = brandAssets.logo;
    md += `## Logo\n\n`;
    md += `| Property | Value |\n|---|---|\n`;
    md += `| Type | ${l.type} |\n`;
    if (l.src) md += `| Source | ${l.src} |\n`;
    md += `| Dimensions | ${l.width} x ${l.height}px |\n`;
    if (l.alt) md += `| Alt text | ${l.alt} |\n`;
    if (l.linkTo) md += `| Links to | ${l.linkTo} |\n`;
    md += '\n';
  }

  if (brandAssets?.favicons.length) {
    md += `## Favicons & Meta Images\n\n`;
    md += `| Type | URL | Sizes |\n|---|---|---|\n`;
    for (const f of brandAssets.favicons) {
      md += `| ${f.rel} | ${f.href} | ${f.sizes || '-'} |\n`;
    }
    md += '\n';
  }

  md += Object.entries(cats).map(([t, r]) => section(t, r)).join('');

  if (spacingScale) {
    md += `\n## Spacing Scale\n\nBase unit: **${spacingScale.base}px** (${spacingScale.confidence}% of values on-grid)\n`;
  }

  md += `\n---\n*${Object.keys(flatTokens).length} tokens total.*\n`;
  return md;
}

export function writeMarkdown(flatTokens, sourceUrl, routeLabels, outputDir, extras = {}) {
  const path = `${outputDir}/design-system.md`;
  return save(path, buildMarkdown(flatTokens, sourceUrl, routeLabels, extras));
}

// ─── Stack report ───────────────────────────────────────────────────────────

function buildStackReport(sourceUrl, { frameworkInfo, varPrefixes } = {}) {
  let md = `# Stack Report\n`;
  md += `> Source: ${sourceUrl}\n`;
  md += `> Generated: ${new Date().toISOString().split('T')[0]}\n\n`;

  if (!frameworkInfo?.detected.length) {
    md += `No frameworks or libraries detected.\n`;
    return md;
  }

  md += `## Detected Frameworks & Libraries\n\n`;
  md += `| Framework | Confidence | Evidence |\n|---|---|---|\n`;
  for (const f of frameworkInfo.detected) {
    md += `| ${f.name} | ${Math.round(f.confidence * 100)}% | ${f.evidence} |\n`;
  }
  md += '\n';

  if (frameworkInfo.varPrefixes && Object.keys(frameworkInfo.varPrefixes).length) {
    const sorted = Object.entries(frameworkInfo.varPrefixes)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 15);
    md += `## CSS Variable Prefixes\n\n`;
    md += `| Prefix | Count |\n|---|---|\n`;
    for (const [prefix, count] of sorted) {
      md += `| \`--${prefix}-*\` | ${count} |\n`;
    }
    md += '\n';
  }

  return md;
}

export function writeStackReport(sourceUrl, frameworkInfo, outputDir) {
  const path = `${outputDir}/stack-report.md`;
  return save(path, buildStackReport(sourceUrl, { frameworkInfo }));
}

// ─── HTML report ─────────────────────────────────────────────────────────────

function isLightHex(hex) {
  const m = hex.match(/^#([0-9a-f]{6})/i);
  if (!m) return true;
  const r = parseInt(m[1].slice(0, 2), 16);
  const g = parseInt(m[1].slice(2, 4), 16);
  const b = parseInt(m[1].slice(4, 6), 16);
  return (r * 0.299 + g * 0.587 + b * 0.114) > 160;
}

function routePills(routes = []) {
  return routes.map(r => `<span class="route-pill" data-r="${r}">${r}</span>`).join('');
}

function colorCard([name, token]) {
  const routes = token._routes ?? [];
  const light = isLightHex(token.$value);
  return `
  <div class="token-card" data-routes="${routes.join(',')}" data-category="color">
    <div class="swatch" style="background:${token.$value}">
      <span class="swatch-hex" style="color:${light ? '#111' : '#fff'}">${token.$value}</span>
    </div>
    <div class="card-body">
      <div class="token-name">${name}</div>
      <div class="route-pills">${routePills(routes)}</div>
    </div>
  </div>`;
}

function typoCard([name, token]) {
  const routes = token._routes ?? [];
  let preview = '';
  if (name.includes('fontSize'))   preview = `<div class="typo-preview" style="font-size:${token.$value};line-height:1.3">Aa</div>`;
  if (name.includes('fontFamily')) preview = `<div class="typo-preview" style="font-family:${token.$value};font-size:18px">Aa — ${token.$value.split(',')[0]}</div>`;
  if (name.includes('fontWeight')) preview = `<div class="typo-preview" style="font-weight:${token.$value};font-size:18px">Aa</div>`;
  if (name.includes('lineHeight')) preview = `<div class="typo-preview" style="line-height:${token.$value};font-size:12px;background:rgba(99,102,241,0.08);padding:4px 8px;border-radius:4px">Line<br>height</div>`;
  return `
  <div class="token-card" data-routes="${routes.join(',')}" data-category="typography">
    ${preview}
    <div class="card-body">
      <div class="token-name">${name}</div>
      <div class="token-value">${token.$value}</div>
      <div class="route-pills">${routePills(routes)}</div>
    </div>
  </div>`;
}

function spacingCard([name, token]) {
  const routes = token._routes ?? [];
  const px = parseFloat(token.$value);
  const barW = Math.min(px * 2, 180);
  const barH = Math.min(Math.max(px, 4), 40);
  return `
  <div class="token-card" data-routes="${routes.join(',')}" data-category="spacing">
    <div class="spacing-preview">
      <div class="spacing-bar" style="width:${barW}px;height:${barH}px"></div>
      <span class="spacing-val">${token.$value}</span>
    </div>
    <div class="card-body">
      <div class="token-name">${name}</div>
      <div class="route-pills">${routePills(routes)}</div>
    </div>
  </div>`;
}

function radiusCard([name, token]) {
  const routes = token._routes ?? [];
  const val = parseFloat(token.$value) >= 999 ? '50%' : token.$value;
  return `
  <div class="token-card" data-routes="${routes.join(',')}" data-category="radius">
    <div class="radius-preview">
      <div class="radius-box" style="border-radius:${val}"></div>
    </div>
    <div class="card-body">
      <div class="token-name">${name}</div>
      <div class="token-value">${token.$value}</div>
      <div class="route-pills">${routePills(routes)}</div>
    </div>
  </div>`;
}

function shadowCard([name, token]) {
  const routes = token._routes ?? [];
  return `
  <div class="token-card" data-routes="${routes.join(',')}" data-category="shadow">
    <div class="shadow-preview">
      <div class="shadow-box" style="box-shadow:${token.$value}"></div>
    </div>
    <div class="card-body">
      <div class="token-name">${name}</div>
      <div class="token-value mono">${token.$value}</div>
      <div class="route-pills">${routePills(routes)}</div>
    </div>
  </div>`;
}

export function writeReport(flatTokens, snapshots, sourceUrl, routeLabels, outputDir) {
  const byCategory = {
    'Brand Colors': Object.entries(flatTokens).filter(([k]) => k.startsWith('color.brand') || k.startsWith('color.action')),
    'Neutral Colors': Object.entries(flatTokens).filter(([k]) => k.startsWith('color.neutral')),
    'Typography': Object.entries(flatTokens).filter(([k]) => k.startsWith('typography.')),
    'Spacing': Object.entries(flatTokens).filter(([k]) => k.startsWith('spacing.')),
    'Border Radius': Object.entries(flatTokens).filter(([k]) => k.startsWith('borderRadius.')),
    'Shadows': Object.entries(flatTokens).filter(([k]) => k.startsWith('shadow.')),
  };

  let screenshotFiles = [];
  try {
    screenshotFiles = readdirSync(outputDir)
      .filter(f => f.startsWith('screenshot-') && f.endsWith('.png'))
      .map(f => ({ file: f, label: f.replace('screenshot-', '').replace('.png', '') }));
  } catch {}

  const screenshotSection = screenshotFiles.length ? `
  <section class="report-section" id="section-screenshots">
    <h2>Route Screenshots <span class="count">${screenshotFiles.length}</span></h2>
    <div class="screenshot-grid">
      ${screenshotFiles.map(({ file, label }) => `
      <div class="screenshot-card" data-routes="${routeLabels.find(r => r.toLowerCase().replace(/\s+/g, '-') === label) ?? label}">
        <img src="${file}" alt="${label}" loading="lazy" />
        <div class="screenshot-label">${label}</div>
      </div>`).join('')}
    </div>
  </section>` : '';

  function section(id, title, entries, cardFn) {
    if (!entries.length) return '';
    return `
    <section class="report-section" id="section-${id}">
      <h2>${title} <span class="count">${entries.length}</span></h2>
      <div class="card-grid">${entries.map(e => cardFn(e)).join('')}</div>
    </section>`;
  }

  const filterPills = ['All', ...routeLabels].map((r, i) =>
    `<button class="filter-pill${i === 0 ? ' active' : ''}" data-route="${r}">${r}</button>`
  ).join('');

  const navLinks = [
    ['section-colors', 'Brand Colors'], ['section-neutrals', 'Neutrals'],
    ['section-typography', 'Typography'], ['section-spacing', 'Spacing'],
    ['section-radii', 'Radii'], ['section-shadows', 'Shadows'],
    ['section-screenshots', 'Screenshots'],
  ].map(([id, label]) => `<a href="#${id}" class="nav-link">${label}</a>`).join('');

  const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Design Token Report</title>
  <style>
    *,*::before,*::after{box-sizing:border-box;margin:0;padding:0}
    :root{--bg:#0f1117;--surface:#1a1d27;--surface2:#22263a;--border:#2d3148;--text:#e2e8f0;--muted:#7c85a2;--accent:#6366f1;--accent2:#818cf8;--pill-bg:#2d3148;--r:10px;--font:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;--mono:'SF Mono','Fira Code',monospace}
    body{font-family:var(--font);background:var(--bg);color:var(--text);display:grid;grid-template-columns:210px 1fr;min-height:100vh}
    .sidebar{position:sticky;top:0;height:100vh;overflow-y:auto;background:var(--surface);border-right:1px solid var(--border);padding:24px 14px;display:flex;flex-direction:column;gap:4px}
    .sidebar h1{font-size:11px;font-weight:700;letter-spacing:.1em;text-transform:uppercase;color:var(--muted);margin-bottom:14px;padding-bottom:12px;border-bottom:1px solid var(--border)}
    .nav-link{display:block;padding:6px 10px;border-radius:6px;color:var(--muted);text-decoration:none;font-size:13px;transition:background .12s,color .12s}
    .nav-link:hover{background:var(--surface2);color:var(--text)}
    .sidebar-meta{margin-top:auto;font-size:11px;color:var(--muted);line-height:1.7;padding-top:14px;border-top:1px solid var(--border)}
    .sidebar-meta a{color:var(--accent2);text-decoration:none}
    main{padding:36px 44px;max-width:1400px}
    .page-header{margin-bottom:28px}.page-header h1{font-size:24px;font-weight:700}.page-header p{color:var(--muted);font-size:13px;margin-top:5px}.page-header a{color:var(--accent2);text-decoration:none}
    .filters{display:flex;gap:6px;flex-wrap:wrap;margin-bottom:32px;padding:14px 18px;background:var(--surface);border:1px solid var(--border);border-radius:var(--r)}
    .filters label{font-size:11px;color:var(--muted);text-transform:uppercase;letter-spacing:.06em;align-self:center;margin-right:4px}
    .filter-pill{padding:4px 13px;border-radius:20px;border:1px solid var(--border);background:transparent;color:var(--muted);font-size:12px;cursor:pointer;transition:all .12s}
    .filter-pill:hover{border-color:var(--accent);color:var(--text)}.filter-pill.active{background:var(--accent);border-color:var(--accent);color:#fff}
    .report-section{margin-bottom:52px;scroll-margin-top:20px}
    .report-section h2{font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:.09em;color:var(--muted);margin-bottom:18px;display:flex;align-items:center;gap:8px}
    .count{font-size:10px;background:var(--surface2);border:1px solid var(--border);border-radius:20px;padding:1px 8px;color:var(--muted);font-weight:400}
    .card-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(240px,1fr));gap:14px}
    .token-card{background:var(--surface);border:1px solid var(--border);border-radius:var(--r);overflow:hidden;transition:border-color .14s,transform .14s}
    .token-card:hover{border-color:var(--accent);transform:translateY(-2px)}.token-card.hidden{display:none!important}
    .card-body{padding:12px 14px}
    .token-name{font-size:11px;font-weight:600;color:var(--accent2);margin-bottom:5px;word-break:break-all}
    .token-value{font-size:10px;color:var(--muted);font-family:var(--mono);margin-bottom:6px}.token-value.mono{font-size:9px;word-break:break-all}
    .route-pills{display:flex;flex-wrap:wrap;gap:3px;margin-bottom:10px}
    .route-pill{font-size:9px;padding:2px 7px;background:var(--pill-bg);border-radius:20px;color:var(--muted)}
    .swatch{height:72px;display:flex;align-items:flex-end;padding:7px}.swatch-hex{font-size:10px;font-family:var(--mono);font-weight:600}
    .typo-preview{padding:14px;border-bottom:1px solid var(--border);min-height:60px;display:flex;align-items:center;overflow:hidden}
    .spacing-preview{padding:14px;border-bottom:1px solid var(--border);min-height:56px;display:flex;align-items:center;gap:10px}
    .spacing-bar{background:var(--accent);border-radius:3px;opacity:.65;min-width:4px;min-height:4px}.spacing-val{font-size:10px;font-family:var(--mono);color:var(--muted)}
    .radius-preview{padding:14px;border-bottom:1px solid var(--border);min-height:68px;display:flex;align-items:center;justify-content:center}
    .radius-box{width:48px;height:48px;background:var(--accent);opacity:.65}
    .shadow-preview{padding:18px;border-bottom:1px solid var(--border);min-height:72px;display:flex;align-items:center;justify-content:center;background:#fff}
    .shadow-box{width:48px;height:48px;background:#fff;border-radius:6px}
    .screenshot-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(280px,1fr));gap:14px}
    .screenshot-card{border:1px solid var(--border);border-radius:var(--r);overflow:hidden;background:var(--surface)}
    .screenshot-card img{width:100%;height:170px;object-fit:cover;object-position:top;display:block}
    .screenshot-label{padding:9px 13px;font-size:12px;font-weight:600;color:var(--muted)}
  </style>
</head>
<body>
<nav class="sidebar">
  <h1>Token Report</h1>
  ${navLinks}
  <div class="sidebar-meta">
    ${new Date().toISOString().split('T')[0]}<br>
    <a href="${sourceUrl}" target="_blank">${sourceUrl.replace('https://', '')}</a>
  </div>
</nav>
<main>
  <div class="page-header">
    <h1>Design Token Report</h1>
    <p>Source: <a href="${sourceUrl}">${sourceUrl}</a> &nbsp;&middot;&nbsp;
       ${Object.keys(flatTokens).filter(k => !k.startsWith('cssVar.')).length} tokens &nbsp;&middot;&nbsp;
       ${snapshots.length} component snapshots</p>
  </div>
  <div class="filters"><label>Route:</label>${filterPills}</div>
  ${section('colors', 'Brand Colors', byCategory['Brand Colors'], colorCard)}
  ${section('neutrals', 'Neutral Colors', byCategory['Neutral Colors'], colorCard)}
  ${section('typography', 'Typography', byCategory['Typography'], typoCard)}
  ${section('spacing', 'Spacing', byCategory['Spacing'], spacingCard)}
  ${section('radii', 'Border Radius', byCategory['Border Radius'], radiusCard)}
  ${section('shadows', 'Shadows', byCategory['Shadows'], shadowCard)}
  ${screenshotSection}
</main>
<script>
  const pills=document.querySelectorAll('.filter-pill');
  const cards=document.querySelectorAll('.token-card,.screenshot-card');
  pills.forEach(pill=>{pill.addEventListener('click',()=>{
    pills.forEach(p=>p.classList.remove('active'));pill.classList.add('active');
    const route=pill.dataset.route;
    cards.forEach(card=>{
      if(route==='All'){card.classList.remove('hidden')}
      else{const r=(card.dataset.routes||'').split(',').map(s=>s.trim());card.classList.toggle('hidden',!r.includes(route))}
    });
  })});
</script>
</body>
</html>`;

  const path = `${outputDir}/report.html`;
  return save(path, html);
}
