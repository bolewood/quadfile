# Self-hosted fonts

These are the site's three typefaces (plus two share-card TTFs, below), committed so the build never fetches
fonts over the network. `next/font/google` downloaded them from Google on
every Vercel build, and a failed download failed the whole build.

| File | Typeface | Axis range | Source |
|---|---|---|---|
| `newsreader-latin-wght-normal.woff2`, `newsreader-latin-wght-italic.woff2` | Newsreader | wght 200–800 | `@fontsource-variable/newsreader` 5.3.0 |
| `geist-latin-wght-normal.woff2` | Geist | wght 100–900 | `@fontsource-variable/geist` 5.3.0 |
| `jetbrains-mono-latin-wght-normal.woff2` | JetBrains Mono | wght 100–800 | `@fontsource-variable/jetbrains-mono` 5.3.0 |

Latin subset only, matching the old `subsets: ["latin"]`. All three are
licensed under the SIL Open Font License 1.1; see the `OFL-*.txt` files.

To update: `npm pack @fontsource-variable/<name>`, copy the
`files/<name>-latin-wght-*.woff2` files here, and bump the version above.

## Share-card TTFs

The Open Graph renderer (`next/og`) reads TTF or OTF, not WOFF2, so the default
share card (`../opengraph-image.tsx`) reads these static files with `fs`. Pages
never load them.

| File | Typeface | Source | Licence |
|---|---|---|---|
| `LibreCaslonText-Regular.ttf` | Libre Caslon Text 400 (the logo's typeface) | Quadfile identity package, wave 1 (2026-11-29) | `OFL-LibreCaslon.txt` |
| `JetBrainsMono-Regular.ttf` | JetBrains Mono 400 | Quadfile identity package, wave 1 (2026-11-29) | `OFL-JetBrainsMono.txt` |
