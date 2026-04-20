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

## First-time setup

```bash
npm install
npx playwright install chromium
```

If you want auto-login, copy the example env file and fill in your credentials:
```bash
cp .env.example .env   # add PP_EMAIL and PP_PASSWORD
```
Without this the login script will open a browser and wait for you to log in manually — both work fine.

---

## How to use

### Step 1 — Save a login session (once)
```bash
npm run login
```
Opens a real browser window. Log in to the site, then come back to the terminal and press Enter. Your session is saved to `profiles/session.json`.

You only need to redo this when the session expires (~30 days), or when switching accounts.

### Step 2 — Scrape + export
```bash
npm run full
```
Visits all configured routes headlessly, extracts computed styles, normalises them into tokens, and writes all output files.

If you want to run the two steps separately:
```bash
npm run scrape   # → output/tokens.raw.json
npm run export   # → all final output files
```

---

## Output files


| File                       | Use for                                |
| -------------------------- | -------------------------------------- |
| `output/tokens.json`       | W3C standard format, archive / interop |
| `output/tokens-figma.json` | Import into Tokens Studio Figma plugin |
| `output/tokens.css`        | Paste into any web project             |
| `output/design-system.md`  | Attach to Claude as design context     |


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
<<<<<<< Updated upstream
```
=======
```

>>>>>>> Stashed changes
