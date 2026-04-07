# Token Scraper

Extracts design tokens from an auth-gated website and exports them to:
- **Figma** via Tokens Studio plugin
- **CSS** custom properties
- **Claude** reference document

---

## Setup

```bash
npm install
npx playwright install chromium
cp .env.example .env   # fill in your credentials (optional, for auto-fill)
```

---

## File structure

```
token-scraper/
├── .env                  ← credentials (gitignored)
├── scraper/
│   ├── login.js          ← one-time auth session saver
│   ├── scrape.js         ← main scraping logic
│   ├── normalize.js      ← token deduplication + naming
│   └── export.js         ← output formatters
├── profiles/             ← saved browser sessions (gitignored)
├── output/
│   ├── tokens.json       ← W3C format
│   ├── tokens.css        ← CSS custom properties
│   ├── tokens-figma.json ← Tokens Studio format
│   └── design-system.md  ← Claude reference doc
└── package.json

```

---

## Workflow

### 1. Login (once)
```bash
npm run login
```
Opens a real browser → you log in → session is saved. Re-run only when the session expires (~30 days).

### 2. Scrape
```bash
npm run scrape
```
Visits all routes headlessly, extracts computed styles, saves `output/tokens.raw.json`.

### 3. Export
```bash
npm run export
```
Normalizes raw data → writes all output files.

### Or run scrape + export in one shot:
```bash
npm run full
```

---

## Output files

| File | Use for |
|---|---|
| `output/tokens.json` | W3C standard format, archive / interop |
| `output/tokens-figma.json` | Import into Tokens Studio Figma plugin |
| `output/tokens.css` | Paste into any web project |
| `output/design-system.md` | Attach to Claude as design context |

---

## Figma import

1. Install [Tokens Studio](https://tokens.studio/) plugin (free)
2. Open plugin → **Load from file** → select `output/tokens-figma.json`
3. Click **Apply to document** → Figma Variables and Styles are created

---

## Adding more routes

Edit `config.json` → `routes` array. Re-run `npm run scrape`.

---

## Session expired?

```bash
npm run login
```
