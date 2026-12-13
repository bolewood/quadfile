# Quadfile — Design system

> **Read this before touching any frontend UI.** Same spirit as `AGENTS.md`.
> Public copy: [`VOICE.md`](VOICE.md).

**Canonical tokens:** [`web/src/app/tokens.css`](src/app/tokens.css)
**Live reference page:** [`/design-system/`](https://www.quadfile.org/design-system/) (also in repo at [`web/public/design-system/index.html`](public/design-system/index.html)). It is a static file in `public/`, so it is exempt from the no-Google-fonts rule below: it loads IBM Plex from Google Fonts for its own preview. Do not copy that into app code.
**Source handoff archive:** [`docs/design/`](../docs/design/) — original HTML/JSX prototypes from the Claude Design session

This system was hand-built in April 2026 from a Claude Design handoff and evolved in December 2026 (PRD 051 Option A "Library" foundation graduation `D1 A`). The short name for it is "daylight paper, deep ink, and quiet forest."

---

## Philosophy

> Read like a library, not a SaaS landing page.

Five principles, verbatim from the handoff:

1. **Read like a library, not a SaaS landing page.**
2. **One accent, used rarely.** When forest appears, it means *this*.
3. **Numbers are always tabular**, always next to their source section (§C, §H…).
4. **Rules, not shadows.** Density earned, not decorated.
5. **Never hide a source.** Every number links back to its CDS cell.

---

## Palette

Daylight cream paper, deep ink, and quiet forest green. No blue. Archival ochre and brick are held back for caution boxes and alarms — don't use them casually.

| Variable | Hex | Role |
|---|---|---|
| `--paper` | `#f7f5eb` | page background (daylight cream paper) |
| `--paper-card` | `#fffef8` | crisp reading plate / index cards |
| `--paper-note` / `--paper-2` | `#e9eddf` | warm sage note tint & table header fill |
| `--paper-3` | `#d6dccb` | strong separator / disabled fill |
| `--ink` | `#1e2822` | primary text (`13.91:1` on `--paper`) |
| `--ink-2` | `#414d43` | secondary text (`8.12:1` on `--paper`) |
| `--ink-3` | `#4b594c` | tertiary / meta (`6.78:1` on `--paper`, `6.23:1` on `--paper-2`) |
| `--ink-4` | `#9ea69c` | borders, dividers, decorative marks — never text |
| `--forest` | `#254f39` | primary Library accent (`8.52:1` on `--paper`, `9.21:1` on `--paper-card`) |
| `--forest-2` | `#3c6b52` | supporting sage forest |
| `--forest-ink` | `#183626` | button-hover, link-hover |
| `--ochre` | `#96501c` | archival caution border accent (`5.09:1` on `--caution-bg`) |
| `--ochre-ink` | `#7a3e12` | caution heading / small ochre text (`6.97:1` on `--caution-bg`) |
| `--caution-bg` | `#f6ead1` | amber archival caution box fill |
| `--brick` | `#8c2a1f` | alarm/destructive only |
| `--line` | `#c9c9b9` | crisp Library hairline |
| `--rule` | `rgba(30,40,34,.14)` | hairline between list items |
| `--rule-strong` | `rgba(30,40,34,.28)` | above section bands |

Text never goes lighter than `--ink-3` (`#4b594c`), which clears WCAG AA cleanly on both `--paper` (`6.78:1`) and `--paper-2` / `--paper-note` (`6.23:1`). `--ink-4` is for rules and marks only. Caution boxes use `--caution-bg` (`#f6ead1`), `--ochre` left border (`#96501c`), and `--ochre-ink` headings (`#7a3e12`).

Card tint for index-card–style panels and inputs: `var(--paper-card)` (`#fffef8`). Apply via `.cd-card` or `var(--paper-card)`, never hardcoded hexes.

**Focus indicator & `forced-colors` (`D2`):** Interactive focus uses a high-contrast `3px solid var(--forest)` ring with `outline-offset: 2px` and `box-shadow: 0 0 0 2px var(--paper)`, plus `@media (forced-colors: active) { outline: 3px solid Highlight; }`. Dark inked school headers (`.school-record .cd-school-header`) override `outline-color: var(--paper); box-shadow: none;`.

**Chart palette** (`--chart-ink`, `--chart-accent`, `--chart-grid`, `--chart-axis`, `--chart-faint`): primary series is `#1e2822` (`--chart-ink`); callouts and accent series are `#254f39` (`--chart-accent`); grid is `rgba(30,40,34,0.08)`. `--chart-axis` is for axis lines and tick marks only; axis and tick labels are text, so they use `--ink-3`. See [`docs/design/reference/recipe.jsx`](../docs/design/reference/recipe.jsx) for the reference scatter implementation.

**No blue anywhere.** Any blue that appears in current code is a palette bug and should migrate to forest + ink. The remaining instances are listed under "Known deltas" below.

---

## Typography

Production stack, self-hosted from [`src/app/fonts/`](src/app/fonts/README.md) and wired through `next/font/local` in [`web/src/app/layout.tsx`](src/app/layout.tsx):

> **Never load fonts from Google.** No `next/font/google` and no Google Fonts `<link>`/`@import`. It downloads on every build, and a failed download fails the Vercel build. To add or update a face, commit the woff2 file to `src/app/fonts/` (steps in its README). `src/lib/no-remote-fonts.test.ts` enforces this in CI.

| Family | Via `--font-*` var | Role |
|---|---|---|
| Newsreader | `--font-newsreader` → `--serif` | display headings, lede, pull-lines |
| Geist | `--font-geist` → `--sans` | body |
| JetBrains Mono | `--font-jetbrains` → `--mono` | meta captions, ledger rows, numbers |

Libre Caslon Text is the logo's typeface. Pages never load it: the logo is an outlined SVG, and only the share-card renderer reads its TTF (see Logo below).

> **Intentional variance from the standalone reference page:** `web/public/design-system/index.html` inline-overrides the font vars to IBM Plex for its own preview render. The designer did this inside the HTML file itself — the canonical token file uses Newsreader/Geist/JetBrains Mono. If you're not sure, `tokens.css` wins.

### Type scale (literal from the reference)

| Role | Family | Size / line-height / tracking |
|---|---|---|
| Display h1 | serif 400 | 56–76 / 1.0 / −0.02em |
| Section h2 | serif 400 | 30 / 1.1 / −0.015em |
| Lede (italic) | serif italic | 18 / 1.55 |
| Body | sans | 15–16 / 1.6 |
| Meta / caption | mono, uppercase | 11 / 0.08em tracking |

Numbers always use `font-variant-numeric: tabular-nums lining-nums` (`font-feature-settings: "tnum", "lnum"`) — apply via `.nums`, `.stat-num`, or `.cd-theme table` (`serif` headings use `lnum` rather than old-style numerals).

---

## Components

All `.cd-*` classes live in [`tokens.css`](src/app/tokens.css). Compose them; don't duplicate their styles.

### Logo — `<HeaderLockup />`, `<Lockup />`

The logo is a campus lantern beside the word *Quadfile* set in Libre Caslon Text. The files are in [`public/brand/`](public/brand/) as delivered by the designer, with the word converted to outlines, so no font loads for it. Use the files; never set the word in live text, even in another Caslon. Components are in [`src/components/Lockup.tsx`](src/components/Lockup.tsx).

| Part | Files | Use it for |
|---|---|---|
| Lockup | `quadfile-lockup-*.svg` | The default: header, footer, share cards, documents |
| Compact lockup | `quadfile-lockup-compact-*.svg` | Any lockup whose wordmark is below 32 px (wider gap so the eave doesn't crowd the *Q*) |
| Wordmark | `quadfile-wordmark-*.svg` | Where the lantern is already nearby, or space is tight |
| Mark | `quadfile-mark-*.svg` | The lantern alone, in square slots: icons, avatars |

There is no stacked lockup. In a square slot, use the mark alone.

**Colours.** Ink on paper or white is the default. Paper is for dark grounds, forest for rare emphasis, forest lantern + ink word is the one two-colour version, and black/white are for one-colour printing. Never split the word into two colours, never use blue, never put the logo on a photo.

**Dark mode.** The site has no dark theme: `tokens.css` keeps paper and ink whatever the OS setting, so the header and footer use the ink files in both. If a dark theme is added, switch to the paper files with it. `icon.svg` (the favicon) switches to paper on its own, because it sits in the browser's chrome, not on the page.

**Sizes on the site.** Header: full lockup 32 px tall at desktop widths; compact lockup 24 px tall at ≤ 820 px (the nav-row wrap breakpoint). Footer: compact lockup 20 px tall.

**Clear space and minimums.**
- Keep the wordmark's x-height (0.52 em of the wordmark size) clear on every side of the lockup, and a quarter of the mark's height around the mark alone.
- Smallest lockup: wordmark at 16 px (about 79 px wide); 20 mm in print.
- Smallest vector lantern: 24 px. Below that use the pixel-fitted 16 px favicon drawing (`favicon-16.png`, `icon.svg`), and never place that drawing above 32 px yourself.

**Former name.** Never set "Formerly collegedata.fyi" (or any former name) next to the mark. It stays as plain text in the footer, in a separate element from the lockup; `brand.test.tsx` checks this.

**Don'ts.** No tagline inside the lockup; no stretching, rotating, outlining, shadows, badges or crests; no recolouring the lantern except forest + ink.

**Icons.** `src/app/favicon.ico` (16 + 32), `src/app/icon.svg`, `src/app/apple-icon.png` (paper lantern on forest, 180 px) and `public/icon-192.png` / `public/icon-512.png` (listed in `src/app/manifest.ts`). The manifest uses paper for `theme_color` and `background_color`, never forest, which would turn the mobile browser bar green.

**Share card.** The default card ([`src/app/opengraph-image.tsx`](src/app/opengraph-image.tsx)) is drawn in code: white ground, 8 px forest band, the lockup, one line ("Every figure sourced and dated.") in Libre Caslon Text at 56 px, and sources in JetBrains Mono. The renderer needs TTFs, which live in `src/app/fonts/`.

### Buttons — `.cd-btn`, `.cd-btn--ghost`

Forest-filled rectangle (`var(--forest)` fill, `var(--paper-card)` text), 3 px border radius, swapping to `--forest-ink` on hover. The ghost variant uses `--paper-card` fill, `--forest` ink, and a `--forest` border (shifting to `--paper-note` on hover; inside dark `.school-record` headers, explicit `background: transparent` + `var(--paper)` border/ink preserves contrast).

```html
<a class="cd-btn">Primary</a>
<a class="cd-btn cd-btn--ghost">Ghost</a>
```

### Chips — `.cd-chip`, `.cd-chip--solid`, `.cd-chip--forest`

Small mono-cased pills. Default is outline-only. Use `--forest` to stamp "Extracted" status and `--solid` (ink-filled) to stamp "Verified" or similar high-signal positives.

### Cards — `.cd-card`, `.cd-card--cut`

Index-card panel on `var(--paper-card)` (`#fffef8`) with `--rule-strong` border and 3 px radius. Add `.cd-card--cut` for the corner-cut affect that mimics catalog-drawer stacking. Used for recipe cards.

### Rules — `.rule`, `.rule-2`, `.rule-d`

Flat separators. Use strong (`.rule-2`) above section bands, hairline (`.rule`) between ledger rows, dashed (`.rule-d`) for dense tabular context. No shadows anywhere.

### Sparkline

Inline typographic sparkline, baseline-aligned with prose numbers. Intended usage is **inside a sentence**, not as a chart chrome — e.g. *"The archive holds N schools ⤵ and M documents ⤵ covering 1998 through 2025."* (illustrative numbers) See [`web/src/components/Sparkline.tsx`](src/components/Sparkline.tsx). Only use with **real time-series data** — the handoff's synthetic `HX` arrays were explicitly called out as placeholder.

### Nav row — `.cd-nav-row`, `.cd-nav-links`

Lockup on the left, links on the right (`Browse`, `Match`, conditional pill `Shortlist (N)` when saved in browser, and `More` popover). Wraps under the lockup at ≤ 820 px and switches to the compact lockup cleanly so links never collide on mobile.

---

## Voice

**What we say** is in [`VOICE.md`](VOICE.md) (personas, site promise, glossary).
This section is **how it looks**.

Marginalia, ledger entries, catalog cards, editorial serif headlines with restrained forest-green italics on brand/home invitations (`V1 B`):

- **"Let’s look *it up.*"** (home hero invitation, restrained italic accent on the second clause in `--forest`)
- **"Real pricing, *before admission*."** or plain task headings (`/match`, `/browse`, `/coverage`, `/scholarships` stay unitalicized)
- **"The *Uncommon* Data Set"** (about hero)

Mono captions may lead with `§` and use uppercase tracking (0.08em). Numbers and IDs use tabular lining numerals (`tabular-nums lining-nums`); names are serif. Do not use operator words (`drain`, `extracted`, `browser rows`) in public captions — see `VOICE.md`.

---

## Known deltas (the live site vs. the reference)

Checked against `web/src` with `grep -rnE "(bg|text|border)-(blue|gray)-|bg-white"` on 2026-11-21. The earlier list (NetPriceByIncome bars, API page toggle, KeyStats/OutcomesBand cards, recipe blue dots, the error and not-found pages) is fixed. What is left is stock Tailwind blue/gray and white that predates the palette:

1. **`src/components/MarkdownView.tsx`**: `text-blue-600` links, `border-gray-200`, `bg-gray-50`/`bg-gray-100`, `text-gray-*`. Should use ink, `--rule` borders and forest links.
2. **`src/components/CopyButton.tsx`**: `bg-white`, `border-gray-300`, `text-gray-700`. Should use `.cd-btn` or `.cd-chip`.
3. **`src/components/StatsBar.tsx`** (not imported anywhere; delete or restyle) and the bullet marker in `src/app/privacy/page.tsx`: `text-gray-*` only (no blue). Lower priority.

None of these break functionality; they are palette-consistency debt. Re-run the grep above before editing this list.

---

## Operator surface isolation (`/pipeline-observation`, `/data-quality`, `/usage`)

[`/pipeline-observation`](https://www.quadfile.org/pipeline-observation) (`.po-page`), [`/data-quality`](https://www.quadfile.org/data-quality) (`.dq-page`), and [`/usage`](https://www.quadfile.org/usage) (`.usage-page`) remain isolated in `tokens.css` using the legacy warm-cream operator palette (`#f1ece1` paper, `#1c1e1b` ink, `#3f5b3a` forest, 2 px button radius, 2 px focus ring) so operator status screens do not shift unintentionally when public Library surfaces evolve. On [`/pipeline-observation`](https://www.quadfile.org/pipeline-observation), page-local lamp colors in [`web/src/app/pipeline-observation/pipeline-observation.css`](src/app/pipeline-observation/pipeline-observation.css) must not leak teal or blue.

| Token | Hex | Role |
|---|---|---|
| `--lamp-down` | `#d7263d` | overdue / error |
| `--lamp-late` | `#e0a106` | extraction ran and extracted nothing while files are still waiting (ink `#1c1400`) |
| `--lamp-capped` | `#d5e3cf` | daily extract cap or 25-minute deadline reached, files still waiting (ink `#27321f`) |
| `--lamp-ok` | `#1f7a4d` | scheduled clock healthy |
| `--lamp-slate` | `#5c5a54` | yearly, no heartbeat yet |
| `--lamp-lock` | `#6b3fa0` | M1 vendor lock chips |
| `--lamp-sso` | `#7a2f6a` | M1 SSO chips |
| `--lamp-waf` | `#c45c14` | M1 bot-challenge chips |

`run` reuses `--lamp-ok` with a CSS hatch plus the word `RUN`. Do not add a teal `--lamp-run`. Door cards (M1) stay `--paper` / `.cd-card`.

---

## How to consult the reference

Two ways to look at the system:

1. **Live page:** run `npm --prefix web run dev`, open [http://localhost:3000/design-system/](http://localhost:3000/design-system/). Same file that ships to production at `www.quadfile.org/design-system/`.
2. **Source handoff:** [`docs/design/`](../docs/design/) holds the original Claude Design export — HTML prototypes, JSX reference components, screenshots, the handoff README. Read [`docs/design/HANDOFF_README.md`](../docs/design/HANDOFF_README.md) first.

If the live page and `tokens.css` disagree with a prototype, `tokens.css` is the authority. If `tokens.css` and this document disagree, `tokens.css` is still the authority — update the doc.
