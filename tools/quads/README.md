# Campus quad photos (`tools/quads/`)

Finds one openly licensed campus photo per school on Wikimedia Commons, has it
curated by a person or a vision model, optimizes it to 960×640 WebP + JPEG and
uploads it to the public `campus-photos` Storage bucket
(`supabase/migrations/20261211120000_campus_photos_bucket.sql`). The
attribution record is `data/campus-quads.json`.

All intermediate output goes to `scratch/campus-quad-archive/` (gitignored):

```
scratch/campus-quad-archive/
  selection.json                 schools chosen for this run
  candidates/<slug>/             candidates.json + c0..c3.jpg thumbnails
  review/review-NN.jpg           review grids (one row per school)
  decisions.json                 curation decisions (manual or vision)
  optimized/<slug>.<hash8>.webp  and .jpg — the files to upload
  approved.json                  full records for approved photos
  pilot-contact-sheet*.jpg       labeled sheet(s) of approved photos
  campus-quads.dryrun.json       manifest preview from a dry-run upload
```

## Pipeline

| Step | Command | Network |
| --- | --- | --- |
| 1. Harvest | `python3 tools/quads/harvest_commons.py --pilot 50` | Wikidata, Commons |
| 2. Review grids | `python3 tools/quads/curate_photos.py review` | none |
| 3a. Decide (manual) | write `decisions.json` from the grids | none |
| 3b. Decide (vision) | `python3 tools/quads/curate_photos.py vision --max-usd 1` | OpenRouter |
| 4. Optimize + sheet | `python3 tools/quads/curate_photos.py apply --decisions <file>` | none |
| 5. Upload (dry run) | `python3 tools/quads/upload_quads.py` | none |
| 6. Upload (real) | `python3 tools/quads/upload_quads.py --apply --env .env` | Supabase Storage |

### 1. Harvest

School universe: `web/public/data/discovery/v1/schools-core.*.json` (override
with `--schools-file`). A school is CDS-covered when any of its `cds` blocks is
non-null.

Selection: `--pilot N` (deterministic diverse sample), `--slug a,b` (slugs or
aliases), or `--all-cds`. `--resume` skips schools that already have a
`candidates.json` (written last and atomically, so a killed run never leaves
a partial one); `--skip-starter` drops the eleven homepage starter-set
schools; `--list-only` prints the selection. `--max-downloads N` (default 4)
sets the thumbnails per school, and the license shortlist grows to
`max(10, 2N)` so rejected files leave alternates. The target lists used for
full runs carry `ipeds_id` instead of `unitid`; both are read.

The pilot pool is CDS-covered schools in IPEDS regions 1–8, minus the eleven
homepage starter-set schools, minus schools with a published admit rate under
15% (the stand-in for the "elite bubble": there is no ranking field). Quotas
are filled in order (HBCU 6, HSI 6, tribal 1, women's 2, liberal arts
[Carnegie 21] 8, R1 5, other public 10, other private 6) and topped up to N;
each pick goes to the least-represented region, ties broken by a stable hash
of the slug, so the same data always gives the same 50.

Per school:

- **Wikidata** – one SPARQL query per 40 schools on IPEDS UNITID (`P1771`)
  for the QID, Commons category (`P373`) and lead image (`P18`); fallback
  `wbsearchentities` on the name, keeping the first educational hit whose
  label or description names the school's state (rejected if it carries a
  different UNITID).
- **Commons** – files in the category, up to 6 campus-like subcategories, the
  P18 image and a full-text search (`"<name>" (quad OR campus OR lawn OR
  hall)`, kept only when the file names the school). Filters: JPEG/PNG,
  width ≥ 1200, height ≥ 640, aspect 1.20–2.20, and a filename/category
  denylist (logos, seals, maps, flags, portraits, sports venues, interiors,
  signs, plaques, cars, parking, construction…).
- **License** – `licenses.py` requires both `extmetadata.LicenseShortName`
  and the file's wikitext to carry an allowlisted license (PD-*, CC0, CC BY
  or CC BY-SA 2.0/2.5/3.0/4.0, jurisdiction ports included) and rejects any
  NC/ND/fair-use/non-free/copyrighted template, GFDL without CC, version 1.0
  and anything unrecognized. CC BY/BY-SA files without an author are rejected.
- **Download** – the top 4 by rank (Featured/Quality assessments, title words
  like quad/lawn/campus/hall, P18, resolution). Commons only serves standard
  thumbnail widths (a 1200px request returns HTTP 400), so the harvester asks
  for 1280px, or 1920px when the shot is so wide that 1280px would leave it
  under 640px tall.

The harvester sends `User-Agent: QuadfileCampusPhotos/1.0 (https://quadfile.org)`,
waits 0.25 s between requests and backs off on 429/5xx (honoring
`Retry-After`).

### 2–4. Curate

`review` renders grids of 8 schools × up to 4 candidates, labeled with index,
license and size. Look at every grid and write `decisions.json`:

```json
{
  "macalester-college": {"pick": 1, "quality_score": 4, "homepage_eligible": true,
                         "place_name": "Old Main", "alt": "Brick Old Main behind a green lawn",
                         "crop_y": 0.4},
  "lone-star-college-system": {"pick": null, "reject_reason": "only parking lots"}
}
```

`homepage_eligible` is for genuinely striking outdoor quad or campus shots
with good light and composition, and requires `quality_score >= 4`.
`crop_y` (0 top – 1 bottom, default 0.5) positions the 3:2 crop on tall
frames.

`vision` asks an OpenRouter vision model (default `google/gemini-2.5-flash`,
`--model` to change) for the same decision per school, writes
`decisions-vision.json` and logs tokens and dollars in `vision-spend.json`,
stopping at `--max-usd`. Always look at the resulting contact sheet before
uploading: the model's picks are a first pass, not the decision.

The prompt puts each candidate's Commons file name, author, license and size
directly before its image. The model names the landmark, rejects candidates
whose author credit is not printable on a family-facing site, and may suggest
`crop_y` (clamped to 0.3–0.7). An answer with an unknown pick, a score outside
1–5 or an empty `place_name`/`alt` counts as malformed. 429/5xx replies,
network errors and malformed answers are retried 3 times with backoff; after
that the school is recorded as `vision_parse_error` and the run goes on.
Both output files are rewritten atomically every 20 schools. `--resume`
keeps them, so `--max-usd` caps the whole run and only undecided or errored
schools are asked again. `--skip-decisions decisions.json` leaves out schools
a manual decisions file approved; its rejections are asked again.
`curate_photos.author_flag` is the hard word-list check on author credits.

`apply` and `sheets` take `--prefix` (default `pilot-contact-sheet`) and
`--homepage-only`; `sheets` re-renders from `approved.json` without
re-optimizing.

`apply` center-crops to 3:2, resizes to 960×640, converts to sRGB, strips all
metadata (EXIF, GPS, XMP, ICC) and saves WebP and JPEG at quality 80. The
object name embeds the first 8 hex digits of the WebP's SHA-256, so a changed
photo gets a new URL and the immutable cache header stays correct.

### 5–6. Upload

`upload_quads.py` is a dry run by default: it prints every object, size and
header, and writes the manifest preview to the scratch dir. It does not write
`data/campus-quads.json`, so the repo never lists photos that are not in the
bucket.

`--apply` (needs `SUPABASE_SERVICE_ROLE_KEY`; the origin comes from
`SUPABASE_URL`, see `tools/common/site.py`) skips objects that already exist,
uploads the rest to `campus-photos/quads/<school_id>.<hash8>.{webp,jpg}` with
`Cache-Control: public, max-age=31536000, immutable` and
`User-Agent: quadfile-pipeline/campus-quads-upload`. A raw binary upload
stores that header as-is and the public URL serves it; only multipart
uploads take bare seconds. A HEAD on a missing object returns
`private, no-cache` with the not-found reply, which is not the stored value.
It then merges the rows into
`data/campus-quads.json` (sorted by `school_id`, validated by `manifest.py`).
It writes the same bytes to `web/src/data/campus-quads.json`, the copy the
site reads (Next cannot import files outside `web/`); a web test fails if
the two differ. Apply the bucket migration from `main` first.

`manifest.daily_order(manifest, date)` gives the deterministic per-day order
of homepage-eligible photos.

## Scaling past the pilot

```
python3 tools/quads/harvest_commons.py --all-cds --skip-starter --max-downloads 8 --resume
python3 tools/quads/curate_photos.py vision --max-usd 3.5 --resume \
    --skip-decisions scratch/campus-quad-archive/decisions.json   # first pass
# merge with the manual decisions, inspect the contact sheets, fix by hand
python3 tools/quads/curate_photos.py apply --decisions decisions-merged.json --prefix full-contact-sheet
python3 tools/quads/curate_photos.py sheets --prefix full-homepage-contact-sheet --homepage-only
python3 tools/quads/upload_quads.py                          # dry run, read it
python3 tools/quads/upload_quads.py --apply --env .env
```

Batches of 200 with `--slug` work the same way. The 50-school pilot
harvested in 142 s (about 3 s and 11 HTTP requests per school at the polite
request rate), so all CDS-covered schools take well under an hour.

Known failure modes from the pilot (see the pilot report in scratch): event
and press photos with no telltale filename words, street names that contain
ranking words ("Lawn Ave"), parked cars in otherwise good mall shots, and
schools whose Commons category is sparse or missing. The harvester cannot
catch these; the review step must.

## Tests

```
python3 -m pytest tools/quads/test_quads.py tools/api_usage/test_pipeline_identity.py
python3 tools/ops/check_runtime_api_host.py
```
