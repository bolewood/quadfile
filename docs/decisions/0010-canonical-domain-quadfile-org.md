# ADR 0010: Canonical domain is quadfile.org

**Date:** 2026-11-26
**Status:** Accepted
**Supersedes:** [ADR 0004 — Canonical domain is collegedata.fyi](0004-canonical-domain-collegedata-fyi.md)

## Decision

1. The site name is Quadfile. The canonical origin is `https://www.quadfile.org`.
2. The apex `quadfile.org` redirects to `www.quadfile.org` with a 301 (`web/src/lib/apex-redirect.ts`).
3. The public PostgREST API is served at `https://api.quadfile.org`. Runtime
   callers read their API origin from environment (`SUPABASE_URL` /
   `NEXT_PUBLIC_SUPABASE_URL`) and default to the project origin, so a
   credentialed request never depends on a redirect from the custom API host.
4. The old hosts stay up for 12 months after cutover, then are retired:
   - `collegedata.fyi` and `www.collegedata.fyi`: `/api/*` answers 308 and every
     other path answers 301, both to the same path on `https://www.quadfile.org`
     (`web/src/lib/old-site-redirect.ts`, placed first in `redirects()`). A
     retired school alias on an old host reaches its final page in at most two
     hops.
   - `api.collegedata.fyi`: handled by `web/src/lib/old-api-host.ts` (public
     storage objects redirect to `api.quadfile.org`; other requests are proxied
     to the project origin).
5. Old-host redirects (point 4) stay for the 12-month sunset. Separately, the
   old client identities are accepted for 30 days after cutover and then
   removed: the `X-CollegeData-Client` header family,
   `COLLEGEDATA_API_BASE` / `COLLEGEDATA_SNAPSHOT_DATE`, and the `collegedata-*`
   `X-Client-Info` values and User-Agents. New code sends the
   `X-Quadfile-Client` header, `QUADFILE_*` variables and `quadfile-*` identities.
6. Package names: `@quadfile/cli` and `@quadfile/mcp-server` (command `quadfile-mcp`). The MCP server reports the
   name `quadfile`.
7. The owner of record is Bolewood Group, LLC. The footer carries a plain-text
   note that the site was formerly collegedata.fyi.

## Consequences

- Canonical URLs, Open Graph URLs, JSON-LD, sitemaps and API envelopes use the
  new origin; no page head carries the old name.
- Historical PRDs, postmortems, plans, the changelog and applied migrations keep
  the old name as written.

## Amendments

- **2026-12-13 (Decision 7 — Shared footer cleanup):** During the Quadfile Library redesign (PRD 051, Phase 3 review), the project owner retired `"Formerly collegedata.fyi."` from the shared global footer (`web/src/components/Footer.tsx`), retaining `"Quadfile is a project of Bolewood Group, LLC."`. Historical Decision 7 above is preserved verbatim for the architectural record. Redirects, legacy API/client compatibility, domain retirement schedules, About, `/api`, and `llms.txt` remain governed separately under Decisions 4–5 and their scheduled sunset dates.
- **2026-12-14 (Phase 7B — `/api` promotional callout cleanup):** Consistent with the footer amendment above, `"Formerly collegedata.fyi."` was removed from the hero copy of [`/api`](../../web/src/app/api/page.tsx) while retaining a concise legacy migration note for `308` `/api/*` redirects, the transitional PostgREST host, and the `X-CollegeData-Client` header. `/about`'s bottom historical sentence and `/llms.txt`'s crawler transition note remain intact pending owner sunset review under Decisions 4–5.
- **2026-12-14 (RC2 closeout — `/about`, `/llms.txt`, `README.md`, and frozen scholarship ID):** Per explicit owner direction closing RC2, public-facing former-domain notices were removed from [`/about`](../../web/src/app/about/page.tsx), [`/llms.txt`](../../web/src/lib/llms-txt.ts), and [`README.md`](../../README.md). Necessary technical redirects (`web/src/lib/old-site-redirect.ts`, `web/src/lib/old-api-host.ts`, `web/src/proxy.ts`), browser storage keys (`cdfyi.*`), `X-CollegeData-Client` header compatibility docs (`/api`, `/privacy`, `/llms.txt`), and historical decision records remain preserved. The frozen scholarship bundle identifier (`collegedata-scholarships-v1-ad404057ba3f` in [`web/public/data/scholarships-v1.json`](../../web/public/data/scholarships-v1.json)) is preserved intact for `v1` checksum/consumer compatibility and scheduled for retirement in a future versioned `v2` scholarship dataset release.
