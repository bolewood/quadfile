// Landing-page → direct CDS document URL resolver. Walks every <a href>
// on the hint page, filters to CDS-keyword matches, categorizes into
// document (.pdf/.xlsx/.docx) vs subpage (HTML or no extension), and for
// subpages follows one hop to find the real documents. Ranks the resulting
// set and returns a discriminated union so callers can distinguish
// resolved-happy-path from the four failure modes that demand different
// responses: transient (retry), upstream gone (mark removed), no CDS found
// (permanent, needs human), and unsupported content type (permanent).

import { DOMParser, type Element as DomElement } from "jsr:@b-fuze/deno-dom";
import { normalizeYear } from "./year.ts";
// A cycle (schools.ts imports USER_AGENT from here), safe because neither module
// reads the other's exports until a function runs.
import { resolveSchoolCampusRule } from "./schools.ts";

// Mozilla-compatible UA. A plain "<name>/0.1" UA was getting
// 403'd by Bepress-hosted Digital Commons sites (Fairfield, others) and
// likely by other WAFs tuned to block non-browser UAs. Keeping the
// project identity in the comment so we're honest about who we are
// while passing naive UA filters. The format (Mozilla/5.0 (compatible;
// name/version; +url)) is the convention used by most crawler bots.
export const USER_AGENT =
  "Mozilla/5.0 (compatible; Quadfile/0.1; +https://www.quadfile.org)";
export const LANDING_TIMEOUT_MS = 30_000;
export const SUBPAGE_TIMEOUT_MS = 15_000;
const MAX_SUBPAGES_PER_SCHOOL = 25;

// Matches "common data set" (with flexible whitespace) or "cds" as a
// left-boundaried token not followed by another letter. The right-
// side guard is `(?![a-z])` rather than `\b` so that filenames with
// no separator between CDS and the year — like Lafayette's
// `CDS2025-2026.pdf` or Samford's `CDS2024_Section_A.pdf` — still
// match. `\bcds\b` would require a word boundary between `s` and
// the following digit/underscore, which is not a word boundary at
// all (both are word characters), and dropped every year on those
// schools' landing pages during the Stage B resolver rewrite.
// `(?![a-z])` still rejects `cdsomething`, `CDSummit`, and similar
// false positives where cds is a prefix of a different word.
const CDS_KEYWORDS_RE = /common[\s_-]*data[\s_-]*set|\bcds(?![a-z])/i;
const DOCUMENT_EXT_RE = /\.(pdf|xlsx|xls|xlsm|docx)(\?|#|$)/i;
// SharePoint sharing links encode the Office type in the path (/:b:/ PDF,
// /:x:/ Excel, /:w:/ Word, /:f:/ shared folder) instead of a filename extension.
// Ohio's 2025 CDS is a :x: link; Wesleyan links its archive as a :f: folder.
const SHAREPOINT_FILE_PATH_RE = /^\/:[xbw]:\//i;
const SHAREPOINT_FOLDER_PATH_RE = /^\/:f:\/[gs]\//i;

// Section-file detection deliberately scoped to filenames only.
// The earlier broader regex produced false positives when legit full-CDS
// anchors had link text like "Enrollment and First-Time Information" in
// the school's IR page hierarchy. Filenames are the only reliable signal.
// Cover both explicit `section_C` filenames and section-only publisher
// layouts such as KU's `/CDS/2025-2026/C.pdf` and Oxy's
// `CDS_C_2526_0.pdf`.
//
// `cds` is left-guarded with `(?<![a-z])`, not `\b`: `_` is a word
// character, so `\bcds` never matched Regent's `Regent_CDS_A_2012-2013.pdf`.
// The end year may be two or four digits (`2013-14` or `2013-2014`), and
// the letter may carry a revision digit (William & Mary `cds_2025-26_a1.pdf`).
// Also match leading section-title filenames like Amherst's
// `C. First-Time First-Year Admission 2025-26_0.pdf` and `A General Information_8.pdf`.
// Missing any of these archived Section A alone as if it were the full CDS.
const EXPLICIT_SECTION_MARKER_RE = /(?<![a-z])section[-_ ]?([a-j])(?:[-_ .0-9]|$)/i;
const LEADING_SECTION_TITLE_RE =
  /^(?:(?:19|20)\d{2}(?:[-_ ](?:\d{2}|\d{4}))?[-_ ]+)?([a-j])\.?\s+(?:general|enrollment|first[- ]?time|ftft|transfer|academic|student|annual|financial|instructional|degrees|disciplinary)/i;
const CDS_YEAR_SECTION_FILENAME_RE =
  /(?<![a-z])cds[-_ ]?\d{4}(?:[-_ ]?(?:\d{4}|\d{2}))?[-_ ]?([a-j])(?:[-_ .]|\d|$)/i;
const CDS_SECTION_FILENAME_RE = /(?<![a-z])cds[-_ ]?([a-j])(?:[-_ .]|\d|$)/i;
const SINGLE_SECTION_FILENAME_RE = /^([a-j])\d*\.pdf$/i;

// Decode percent-encoded filenames up to twice (Drupal commonly double-encodes
// spaces as `%2520`), leaving malformed `%` sequences untouched. Raw `url` is
// kept unchanged for HTTP fetches; decoded text is used only for classification.
function decodeUrlComponentRepeatedly(raw: string): string {
  let out = raw;
  for (let i = 0; i < 2; i++) {
    try {
      const next = decodeURIComponent(out);
      if (next === out) break;
      out = next;
    } catch {
      break;
    }
  }
  return out;
}

// Reference/supporting artifacts from school CDS pages. These often carry
// "CDS" and a year in the URL but are not institutional responses.
const REFERENCE_ARTIFACT_RE =
  /(?:^|[-_ .+])(?:appendix|definition|definitions|instructions|template|blank|glossary|(?:summary[-_ +]?of[-_ +]?)?changes)(?:[-_ .+]|$)/i;

// Whole-label anchored link text for standalone reference documents whose
// filename is abbreviated (e.g. `Def.pdf` labeled "Common Data Set Definitions").
// Anchored so a full CDS link like "CDS 2025-26 (includes definitions)" is kept.
const REFERENCE_ARTIFACT_LINK_TEXT_RE =
  /^(?:(?:[k-l]\.?\s+)?(?:(?:common\s+data\s+sets?|cds)\s+)?(?:(?:19|20)\d{2}(?:[-–](?:\d{2}|\d{4}))?\s+)?(?:definitions?|glossary|summary\s+of\s+changes|changes|instructions|blank\s+template|template|appendix))$/i;

function sectionLetterFromFilename(filename: string): string | null {
  const explicit = filename.match(EXPLICIT_SECTION_MARKER_RE);
  if (explicit) return explicit[1].toUpperCase();

  const leading = filename.match(LEADING_SECTION_TITLE_RE);
  if (leading) return leading[1].toUpperCase();

  const yearSection = filename.match(CDS_YEAR_SECTION_FILENAME_RE);
  if (yearSection) return yearSection[1].toUpperCase();

  const cdsSection = filename.match(CDS_SECTION_FILENAME_RE);
  if (cdsSection) return cdsSection[1].toUpperCase();

  const single = filename.match(SINGLE_SECTION_FILENAME_RE);
  if (single) return single[1].toUpperCase();

  return null;
}

// True when the only section signal is a letter trailing the year
// (`CDS_2013-2014_A.pdf`, `CDS_2022-2023a.pdf`). That shape is ambiguous:
// section-split publishers use it, but so do full-CDS revisions and
// "F"inal copies. pickCandidates trusts it only alongside lettered siblings.
function hasOnlyTrailingYearLetter(filename: string): boolean {
  return CDS_YEAR_SECTION_FILENAME_RE.test(filename) &&
    !EXPLICIT_SECTION_MARKER_RE.test(filename) &&
    !LEADING_SECTION_TITLE_RE.test(filename) &&
    !CDS_SECTION_FILENAME_RE.test(filename) &&
    !SINGLE_SECTION_FILENAME_RE.test(filename);
}

function isSectionFile(filename: string): boolean {
  return sectionLetterFromFilename(filename) !== null ||
    /(?:^|[-_ .])section[-_ ]?(?:appendix|definitions?)(?:[-_ .]|$)/i.test(filename);
}

function isReferenceArtifact(filename: string, linkText = ""): boolean {
  const decoded = decodeUrlComponentRepeatedly(filename);
  return REFERENCE_ARTIFACT_RE.test(decoded) ||
    REFERENCE_ARTIFACT_LINK_TEXT_RE.test(linkText.trim());
}

// Staging artifacts schools leave behind on their CMS. CSULB's
// cds_url_hint landing page exposes `cds_2015-2016_test.pdf` twice
// (once labeled "CDS 2015-2016", once labeled "CDS 2016-2017") and
// nothing else — so the resolver picks a test upload as the school's
// canonical CDS. Content-based year detection surfaced the bug by
// flagging CSULB as a year mismatch in the ADR 0007 Stage A harness
// (stored 2015-16, detected 2016-17). More generally: schools
// frequently leave `_test|_draft|_old|_copy|_backup|_archive` files
// sitting in their document roots after real uploads go live. We
// don't want to *drop* these anchors entirely, because a school whose
// only linked CDS is a test artifact is still better-archived than
// skipped — but we do want to deprioritize them so a clean sibling
// always wins. Ranking happens in findBestSourceAnchor below.
const TEST_ARTIFACT_RE =
  /[_\-.](?:test|draft|old|copy|backup|archive|bak|tmp|temp|staging|dev|preview)\b/i;

// SSRF defense. The resolver follows arbitrary URLs out of HTML, so a
// compromised school website could try to pivot into cloud metadata
// endpoints or private address space via the edge function's network
// context. We reject:
//   - non-http(s) schemes (javascript:, file:, ftp:, data:, ...)
//   - IP literals in RFC1918, loopback, link-local, cloud metadata, or ULA
//   - explicit localhost hostnames
// Names that resolve to private IPs via DNS are not pre-checked here, but
// Deno Deploy's sandbox has no route to Supabase internal services so the
// blast radius is bounded even if DNS-based exfiltration slipped through.
const PRIVATE_IP_PATTERNS: RegExp[] = [
  /^127\./,                                    // loopback
  /^10\./,                                     // RFC1918
  /^192\.168\./,                               // RFC1918
  /^172\.(1[6-9]|2\d|3[01])\./,                // RFC1918
  /^169\.254\./,                               // link-local + cloud metadata
  /^0\./,                                      // non-routable
  /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./,  // carrier-grade NAT
  /^::1$/,                                     // ipv6 loopback
  /^fe80:/i,                                   // ipv6 link-local
  /^fc00:/i,                                   // ipv6 ULA
  /^fd00:/i,                                   // ipv6 ULA
];

const BLOCKED_HOSTNAMES = new Set<string>([
  "localhost",
  "metadata.google.internal",
  "metadata",
]);

// Hosts whose documents look like CDS files but are NOT an individual
// school's filled CDS. Anchors pointing at these hosts get dropped during
// extraction even if their filename/text matches the CDS keyword filter.
//
// commondataset.org is the CDS Initiative's own site. It publishes the
// blank template, the Summary of Changes reference doc, and the value-
// options spec — all of which contain "CDS" in the filename and match
// the keyword filter. IR landing pages link to those references for
// context, and on pages that link both the reference AND the school's
// own CDS, the ranker used to pick the reference (more recent year in
// the filename) and archive it as the school's data. Surfaced by the
// tier probe when stanford, georgetown, and davidson all archived the
// exact same 326023-byte "Summary of Changes" docx, byte-for-byte
// identical SHA.
//
// Match is suffix-based so subdomains (www.commondataset.org, etc) are
// covered automatically. Add more entries if other upstream aggregators
// show the same false-positive pattern.
const EXCLUDED_DOCUMENT_HOSTS: string[] = [
  "commondataset.org",
  "nces.ed.gov",
];

function isExcludedDocumentHost(hostname: string): boolean {
  const h = hostname.toLowerCase();
  for (const suffix of EXCLUDED_DOCUMENT_HOSTS) {
    if (h === suffix || h.endsWith("." + suffix)) return true;
  }
  return false;
}

// Google Drive file-share URLs point at an HTML viewer, not the file
// itself. Our resolver's two-hop fetch lands on the viewer, sees
// text/html, and can't classify it as a document. The fix is to rewrite
// share URLs into the direct-download form before we try to follow them.
//
// Example input:
//   https://drive.google.com/file/d/1GIPKgVj1d86dkmLkHI_mZVCk_iY6kiCp/view?usp=sharing
// Example output:
//   https://drive.google.com/uc?export=download&id=1GIPKgVj1d86dkmLkHI_mZVCk_iY6kiCp
//
// Stanford hosts all 18 years of their CDS on Drive. The whole pattern
// is probably not unique to them — any school that lets their IR
// office use Drive for public document distribution lands here.
//
// The confirm=t parameter defeats Google's "virus scan warning" interstitial
// for larger files. Without it, Drive returns an HTML confirmation page
// instead of the binary bytes for files over ~25MB.
const GOOGLE_DRIVE_FILE_RE = /^https?:\/\/drive\.google\.com\/file\/d\/([^/]+)/i;
const GOOGLE_DRIVE_OPEN_RE = /^https?:\/\/drive\.google\.com\/open\?id=([^&]+)/i;
// Google Sheets share URL. Files in this form need a different download
// endpoint that returns the sheet as XLSX. Seen on some mirrored
// College Transitions entries where the CDS was uploaded as a Sheet.
const GOOGLE_SHEETS_RE = /^https?:\/\/docs\.google\.com\/spreadsheets\/d\/([^/]+)/i;
// Google Docs share URL. Same pattern as Sheets but exports as DOCX.
// A handful of CT mirror entries uploaded the CDS as a Google Doc.
const GOOGLE_DOCS_RE = /^https?:\/\/docs\.google\.com\/document\/d\/([^/]+)/i;

// Box share URLs (e.g. https://upenn.box.com/s/<id>) serve an HTML viewer,
// not the file itself. Downloaders land on the viewer HTML and classify
// the response as text/html, rejecting the candidate. The canonical
// direct-download form is /shared/static/<id> on the same host.
//
// Public-share examples:
//   https://upenn.box.com/s/ckv4frz37rzxa4u6bdiv2h4yzykqm4ef (HTML viewer)
//   https://upenn.app.box.com/s/ckv4frz37rzxa4u6bdiv2h4yzykqm4ef (HTML viewer)
// Both rewrite to:
//   https://upenn.box.com/shared/static/ckv4frz37rzxa4u6bdiv2h4yzykqm4ef
// Which 302s to a time-limited public.boxcloud.com URL serving the file.
//
// UPenn hosts 16+ years of CDS on Box. The whole pattern is probably not
// unique to them — any school whose IR office publishes through Box ends
// up here.
//
// The rewrite also canonicalizes <subdomain>.app.box.com → <subdomain>.box.com
// because the app. variant of /shared/static/<id> sometimes 404s while the
// non-app variant succeeds.
const BOX_SHARE_RE = /^(https?:\/\/)([^.]+)(?:\.app)?\.box\.com\/s\/([^/?#]+)/i;
const BOX_APP_SHARE_RE = /^(https?:\/\/)app\.box\.com\/s\/([^/?#]+)/i;

export function rewriteBoxUrl(url: string): string {
  const m = url.match(BOX_SHARE_RE);
  if (m) {
    const [, scheme, subdomain, fileId] = m;
    return `${scheme}${subdomain}.box.com/shared/static/${fileId}`;
  }
  const m2 = url.match(BOX_APP_SHARE_RE);
  if (m2) {
    const [, scheme, fileId] = m2;
    return `${scheme}app.box.com/shared/static/${fileId}`;
  }
  return url;
}

// Wayback Machine toolbar URLs (`/web/TIMESTAMP/https://...`) return an
// HTML wrapper, not the original bytes. The `id_` flag strips the
// wrapper. Some captures of PDFs larger than ~1 MB are also truncated
// on older snapshots; callers should pick a CDX row whose `length`
// matches the downloaded size. This rewrite only injects `id_`.
//
//   https://web.archive.org/web/20220701053930/https://example.edu/cds.pdf
//   → https://web.archive.org/web/20220701053930id_/https://example.edu/cds.pdf
const WAYBACK_RE =
  /^https?:\/\/web\.archive\.org\/web\/(\d{8,14})([a-z]{1,3}_)?\/(https?:\/\/.+)$/i;

export function rewriteWaybackUrl(url: string): string {
  const m = url.match(WAYBACK_RE);
  if (!m) return url;
  const [, timestamp, flags, original] = m;
  if ((flags ?? "").toLowerCase() === "id_") return url;
  return `https://web.archive.org/web/${timestamp}id_/${original}`;
}

export function rewriteGoogleDriveUrl(url: string): string {
  const fileMatch = url.match(GOOGLE_DRIVE_FILE_RE);
  if (fileMatch) {
    return `https://drive.google.com/uc?export=download&id=${fileMatch[1]}&confirm=t`;
  }
  const openMatch = url.match(GOOGLE_DRIVE_OPEN_RE);
  if (openMatch) {
    return `https://drive.google.com/uc?export=download&id=${openMatch[1]}&confirm=t`;
  }
  // Sheets live at a different endpoint. Use the /export?format=xlsx
  // shape so we get a real XLSX back that Tier 1 can read, rather than
  // the HTML viewer that /edit would return.
  const sheetsMatch = url.match(GOOGLE_SHEETS_RE);
  if (sheetsMatch) {
    return `https://docs.google.com/spreadsheets/d/${sheetsMatch[1]}/export?format=xlsx`;
  }
  // Google Docs: same pattern, DOCX export endpoint. Tier 3 (python-docx)
  // is a stub today, so extraction will route to 'failed' with a
  // wrong_content_type reason — but archiving still succeeds, which is
  // what mirror ingest cares about (preserve the file; extraction can
  // come later when Tier 3 ships).
  const docsMatch = url.match(GOOGLE_DOCS_RE);
  if (docsMatch) {
    return `https://docs.google.com/document/d/${docsMatch[1]}/export?format=docx`;
  }
  return url;
}

// Set `key=value` in a URL's query string without re-encoding the rest of it
// (share links carry opaque tokens we must not disturb).
function setQueryParam(url: string, key: string, value: string): string {
  const hashAt = url.indexOf("#");
  const base = hashAt === -1 ? url : url.slice(0, hashAt);
  const hash = hashAt === -1 ? "" : url.slice(hashAt);
  const qAt = base.indexOf("?");
  const path = qAt === -1 ? base : base.slice(0, qAt);
  const parts = qAt === -1 ? [] : base.slice(qAt + 1).split("&").filter(Boolean);
  const kept = parts.filter((p) => p.split("=")[0] !== key);
  kept.push(`${key}=${value}`);
  return `${path}?${kept.join("&")}${hash}`;
}

// Dropbox share links ending dl=0 return an HTML viewer; dl=1 returns the
// file. rlkey (the access key) is kept as is.
const DROPBOX_SHARE_PATH_RE = /^\/(?:scl\/fi|scl\/fo|s)\//;

export function rewriteDropboxUrl(url: string): string {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return url;
  }
  const host = parsed.hostname.toLowerCase();
  if (host !== "dropbox.com" && host !== "www.dropbox.com") return url;
  if (!DROPBOX_SHARE_PATH_RE.test(parsed.pathname)) return url;
  return setQueryParam(url, "dl", "1");
}

// SharePoint/OneDrive anonymous share links (/:b:/g/..., /:x:/s/...) serve
// the file only when asked to download. The /r/ form requires sign-in, so
// it is left alone.
const SHAREPOINT_SHARE_PATH_RE = /^\/:[bxw]:\/[gs]\//;

export function rewriteSharePointUrl(url: string): string {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return url;
  }
  if (!parsed.hostname.toLowerCase().endsWith(".sharepoint.com")) return url;
  if (!SHAREPOINT_SHARE_PATH_RE.test(parsed.pathname)) return url;
  return setQueryParam(url, "download", "1");
}

// Cascade CMS publishes files at the school's own host, but some pages
// link the CMS back end instead: <tenant>.cascadecms.com/renderfile/<hash>/
// <path>. That host redirects to the school's login; the same <path> on
// the page's own host serves the file (Central Washington, #617).
const CASCADE_RENDERFILE_RE = /^\/renderfile\/[0-9a-f]{16,}(\/.+)$/i;

export function rewriteCmsBackendUrl(url: string, pageUrl: string | URL): string {
  let parsed: URL;
  let page: URL;
  try {
    parsed = new URL(url);
    page = new URL(pageUrl);
  } catch {
    return url;
  }
  if (!parsed.hostname.toLowerCase().endsWith(".cascadecms.com")) return url;
  if (page.hostname.toLowerCase().endsWith(".cascadecms.com")) return url;
  const m = CASCADE_RENDERFILE_RE.exec(parsed.pathname);
  if (!m) return url;
  return new URL(m[1] + parsed.search, page.origin).toString();
}

// Every share-viewer / toolbar rewrite in one place. Callers that turn a
// link into download bytes must use this, so a new host is added once.
export function rewriteShareUrl(url: string): string {
  return rewriteWaybackUrl(
    rewriteSharePointUrl(
      rewriteDropboxUrl(rewriteBoxUrl(rewriteGoogleDriveUrl(url))),
    ),
  );
}

export function isSafeUrl(raw: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return false;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;

  const host = parsed.hostname.toLowerCase();
  if (BLOCKED_HOSTNAMES.has(host)) return false;
  if (host.endsWith(".localhost")) return false;
  for (const pat of PRIVATE_IP_PATTERNS) {
    if (pat.test(host)) return false;
  }
  return true;
}

export type AnchorKind = "document" | "subpage";
export type YearSource = "filename" | "url_path" | "link_text" | "unknown";

export interface CdsAnchor {
  url: string;
  filename: string;
  link_text: string;
  year: string | null;
  year_source: YearSource;
  kind: AnchorKind;
  is_section_file: boolean;
  is_test_artifact: boolean;
  parent_subpage_url?: string;
}

export interface ResolvedDocument {
  candidate_kind?: "single_document";
  url: string;
  cds_year: string;
  filename: string;
  is_section_file: boolean;
  is_test_artifact: boolean;
  discovered_via: "direct" | "landing" | "subpage";
  parent_subpage_url?: string;
  // The year's other full files on the page, in page order (a workbook and a
  // PDF of one report, or one file per campus). Never fetched on their own:
  // the archiver uses them only to keep a year on the file it already holds
  // (orderByHeldSource in archive.ts, #369).
  same_year_alternates?: ResolvedDocument[];
}

export interface ResolvedSectionPart {
  url: string;
  cds_year: string;
  filename: string;
  section: string;
  is_test_artifact: boolean;
  discovered_via: "direct" | "landing" | "subpage";
  parent_subpage_url?: string;
}

export interface ResolvedSectionPackage {
  candidate_kind: "section_package";
  url: string;
  cds_year: string;
  filename: string;
  is_section_file: true;
  is_test_artifact: boolean;
  discovered_via: "landing" | "subpage";
  parts: ResolvedSectionPart[];
}

export type ResolvedCandidate = ResolvedDocument | ResolvedSectionPackage;

// Sentinel cds_year for direct-doc hints whose filename carries no
// parseable year (e.g. `cds_all.pdf`, `common-data-set.pdf`, UCLA's
// `/file/<uuid>`). Per ADR 0007 Stage B the archiver writes the
// document anyway and defers year assignment to the extraction
// worker, which populates detected_year from page-1 content. The
// sentinel stays in cds_year as a historical marker; consumers read
// cds_manifest.canonical_year which COALESCEs detected_year over
// cds_year and suppresses the sentinel for any extracted row.
export const UNKNOWN_YEAR_SENTINEL = "unknown";

// Discriminated union so callers can classify failure modes. This replaces
// the earlier "return null for everything that isn't happy path" design,
// which collapsed transient network errors into "upstream gone" and caused
// the upstream-removal marker (now cds_documents.source_gone_at) to fire
// on DNS blips. Codex flagged it as the
// #1 critical finding in review.
//
// The `resolved` variant carries `docs: ResolvedCandidate[]` — a
// non-empty list of candidates — rather than a single doc, so the
// archiver can fan out into multiple cds_documents rows per school
// (ADR 0007 Stage B: one row per historical year for schools like
// Lafayette that expose 20 years on a single landing page). A candidate
// can also be a section package when a school publishes one CDS year as
// separate A/J section PDFs (CMU pattern).
//
// The optional `probe` field carries hosting-inference signal from
// the resolver's first fetchText call when one happened (Cases B/C/D
// in resolveCdsForSchool). Direct-doc hints (Case A) skip the hint
// fetch entirely and probe is undefined — archive.ts handles that by
// leaving CMS/WAF/auth_required as "unknown" in the observation.
// Added in PR 4 of the URL hint refactor plan.
export interface ResolveProbeData {
  finalUrl: string;
  contentType: string;
  headers: Record<string, string>;
  bodyLength: number;
  anchorCount: number; // CDS-ish anchor count on the landing page
  // Subpage links beyond MAX_SUBPAGES_PER_SCHOOL that the two-hop walk did
  // not follow. Absent/0 means nothing was dropped.
  subpagesDropped?: number;
}

// Splits subpage anchors into the ones the two-hop walk follows and a count
// of the ones it skips, so the cap is visible instead of silent.
export function capSubpages<T>(
  subpages: T[],
  max: number = MAX_SUBPAGES_PER_SCHOOL,
): { kept: T[]; dropped: number } {
  return {
    kept: subpages.slice(0, max),
    dropped: Math.max(0, subpages.length - max),
  };
}

export type ResolveResult =
  | { kind: "resolved"; docs: ResolvedCandidate[]; probe?: ResolveProbeData }
  | { kind: "upstream_gone"; status: number; reason: string; probe?: ResolveProbeData }
  | { kind: "transient"; reason: string; probe?: ResolveProbeData }
  | { kind: "http_403"; reason: string; probe?: ResolveProbeData }
  | { kind: "no_cds_found"; reason: string; probe?: ResolveProbeData }
  | { kind: "unsupported_content"; reason: string; probe?: ResolveProbeData }
  | { kind: "blocked_url"; reason: string };

export interface FetchResult {
  ok: boolean;
  status: number;
  contentType: string;
  text: string;
  finalUrl: string;
  // Selected response headers used for hosting-environment inference
  // (CMS, WAF, server). Only a small allowlist (HOSTING_HEADERS below)
  // is captured rather than the full Headers object — keeps the
  // surface small and avoids accidentally hauling around huge Set-Cookie
  // values. Empty {} on error or when the fetch never returned a
  // response.
  headers: Record<string, string>;
  error?: string;
}

// Headers we care about for hosting inference. Each appears in
// inferHosting() (PR 4 of the URL hint refactor plan). Captured here
// rather than reading the full Headers object to keep the FetchResult
// small. Lowercase keys; matched case-insensitively against response
// headers.
const HOSTING_HEADERS = [
  "server",
  "x-generator",
  "x-powered-by",
  "cf-ray", //          Cloudflare
  "x-amz-cf-id", //     CloudFront
  "x-akamai-transformed", // Akamai
  "x-fastly-request-id", // Fastly
  "x-cdn", //           generic CDN tag
];

function captureHostingHeaders(headers: Headers): Record<string, string> {
  const out: Record<string, string> = {};
  for (const name of HOSTING_HEADERS) {
    const value = headers.get(name);
    if (value !== null) out[name] = value;
  }
  return out;
}

export async function fetchText(
  url: string,
  timeoutMs: number,
): Promise<FetchResult> {
  if (!isSafeUrl(url)) {
    return {
      ok: false,
      status: 0,
      contentType: "",
      text: "",
      finalUrl: url,
      headers: {},
      error: "blocked unsafe URL",
    };
  }
  try {
    const r = await fetch(url, {
      headers: { "User-Agent": USER_AGENT },
      signal: AbortSignal.timeout(timeoutMs),
      redirect: "follow",
    });
    // Re-check the final URL after redirects: a school page could 302 us
    // to an internal address. isSafeUrl on the origin alone isn't enough.
    if (!isSafeUrl(r.url)) {
      return {
        ok: false,
        status: r.status,
        contentType: "",
        text: "",
        finalUrl: r.url,
        headers: {},
        error: "redirect target blocked as unsafe URL",
      };
    }
    const contentType = r.headers.get("content-type") ?? "";
    const text =
      r.ok && contentType.toLowerCase().includes("text/html") ? await r.text() : "";
    return {
      ok: r.ok,
      status: r.status,
      contentType,
      text,
      finalUrl: r.url,
      headers: captureHostingHeaders(r.headers),
    };
  } catch (e) {
    return {
      ok: false,
      status: 0,
      contentType: "",
      text: "",
      finalUrl: url,
      headers: {},
      error: (e as Error).message,
    };
  }
}

// The addresses that answered HTTP 403 during one check of a school. None is
// requested twice, whichever path leads back to it, and one refusal ends the
// guessing at parent, well-known and IR-hub pages (see `any`). Addresses the
// school links stay independent: a refused year does not stop the others.
// Tracked by exact address (without #fragment), before and after redirects. A
// different address that redirects to a refused one is still requested, since
// its target is not known until it answers.
export class RefusedUrls {
  // The first refused address that was the seed, a link or a file, not a guess.
  firstListed: string | null = null;
  #urls = new Set<string>();
  #pending = new Map<string, Promise<FetchResult>>();

  static #key(url: string): string {
    return url.split("#")[0];
  }

  get listed(): boolean {
    return this.firstListed !== null;
  }

  get any(): boolean {
    return this.#urls.size > 0;
  }

  has(url: string): boolean {
    return this.#urls.has(RefusedUrls.#key(url));
  }

  add(url: string, finalUrl: string = url, guessed = false): void {
    this.#urls.add(RefusedUrls.#key(url));
    this.#urls.add(RefusedUrls.#key(finalUrl));
    if (!guessed) this.firstListed ??= url;
  }

  // Wraps a page fetcher. Concurrent requests for one address share a response,
  // so parallel subpages cannot repeat a refusal either.
  fetcher(fetchPage: typeof fetchText = fetchText, guessed = false): typeof fetchText {
    return (url, timeoutMs) => {
      const key = RefusedUrls.#key(url);
      if (this.#urls.has(key)) {
        this.add(url, url, guessed);
        return Promise.resolve({
          ok: false,
          status: 403,
          contentType: "",
          text: "",
          finalUrl: url,
          headers: {},
          error: "not requested again after HTTP 403",
        });
      }
      const pending = this.#pending.get(key);
      if (pending) return pending;
      const request = fetchPage(url, timeoutMs).then((page) => {
        if (isRefusal(page)) this.add(url, page.finalUrl, guessed);
        return page;
      }).finally(() => this.#pending.delete(key));
      this.#pending.set(key, request);
      return request;
    };
  }
}

// `error` is set when the redirect target was blocked as unsafe; that is not
// the school refusing us.
function isRefusal(page: FetchResult): boolean {
  return page.status === 403 && !page.error;
}

// Public Google Drive folders. A school that publishes every CDS year in one
// shared folder (Trinity: 25 files in a folder and two subfolders) links the
// folder, not the files, so the page has no document anchors. Drive's
// `embeddedfolderview` returns the folder's entries as plain HTML without
// auth. We list it, treat each file as a candidate the way a `/file/d/` link
// is, and walk subfolders to a small depth. Only folders an anchor already
// tied to the CDS (link text or path matched CDS_KEYWORDS_RE) are opened, so
// an IR page's other Drive folders (IPEDS, newsletters) are never crawled.
const DRIVE_FOLDER_RE =
  /^https?:\/\/drive\.google\.com\/drive\/(?:u\/\d+\/)?folders\/([\w-]+)/i;
export const DRIVE_FOLDER_MAX_DEPTH = 2; // top folder is depth 0
export const DRIVE_FOLDER_MAX_FOLDERS = 12; // listings fetched per page
export const DRIVE_FOLDER_MAX_FILES = 200; // candidates kept per page

export interface DriveFolderRef {
  id: string;
  resourceKey: string | null;
}

export function parseDriveFolderUrl(url: string): DriveFolderRef | null {
  const m = url.match(DRIVE_FOLDER_RE);
  if (!m) return null;
  let resourceKey: string | null = null;
  try {
    resourceKey = new URL(url).searchParams.get("resourcekey");
  } catch { /* keep null */ }
  return { id: m[1], resourceKey };
}

function embeddedFolderViewUrl(f: DriveFolderRef): string {
  const key = f.resourceKey
    ? `&resourcekey=${encodeURIComponent(f.resourceKey)}`
    : "";
  return `https://drive.google.com/embeddedfolderview?id=${f.id}${key}`;
}

// `CDS 2025.pdf` carries one four-digit year, which normalizeYear (spans
// only) rejects. For a school's own folder it names the CDS for the year
// that starts then: 2025-26, not 2024-25 (Trinity's `CDS 2001.pdf` is the
// 2001-02 file). Only a hint: the worker's content check decides the year.
function driveEntryYear(title: string): string | null {
  const span = normalizeYear(title);
  if (span) return span;
  const m = title.match(/(?:^|[^0-9])(20\d{2})(?![0-9])/);
  if (!m) return null;
  const start = Number(m[1]);
  return `${start}-${String((start + 1) % 100).padStart(2, "0")}`;
}

export function parseDriveFolderListing(
  html: string,
): { files: CdsAnchor[]; folders: DriveFolderRef[] } {
  const files: CdsAnchor[] = [];
  const folders: DriveFolderRef[] = [];
  const doc = new DOMParser().parseFromString(html, "text/html");
  if (!doc) return { files, folders };
  for (const node of doc.querySelectorAll(".flip-entry a[href]")) {
    const el = node as unknown as DomElement;
    const href = (el.getAttribute("href") ?? "").trim();
    const title = (el.querySelector(".flip-entry-title")?.textContent ?? "")
      .replace(/\s+/g, " ").trim();
    const folder = parseDriveFolderUrl(href);
    if (folder) {
      folders.push(folder);
      continue;
    }
    if (!GOOGLE_DRIVE_FILE_RE.test(href) || !DOCUMENT_EXT_RE.test(title)) continue;
    const year = driveEntryYear(title);
    files.push({
      url: rewriteShareUrl(href),
      filename: title,
      link_text: title,
      year,
      year_source: year ? "filename" : "unknown",
      kind: "document",
      is_section_file: isSectionFile(title),
      is_test_artifact: TEST_ARTIFACT_RE.test(title),
    });
  }
  return { files, folders };
}

// Document candidates from every Drive folder among `anchors`, breadth first,
// within the depth, folder and file caps. Callers pass only CDS-gated anchors.
export async function driveFolderDocuments(
  anchors: CdsAnchor[],
  fetchPage: typeof fetchText = fetchText,
): Promise<CdsAnchor[]> {
  const seen = new Set<string>();
  let level: DriveFolderRef[] = [];
  for (const a of anchors) {
    const f = parseDriveFolderUrl(a.url);
    if (f && !seen.has(f.id)) {
      seen.add(f.id);
      level.push(f);
    }
  }
  const out: CdsAnchor[] = [];
  let fetched = 0;
  for (let depth = 0; depth <= DRIVE_FOLDER_MAX_DEPTH && level.length > 0; depth++) {
    const batch = level.slice(0, DRIVE_FOLDER_MAX_FOLDERS - fetched);
    fetched += batch.length;
    const pages = await Promise.all(
      batch.map((f) => fetchPage(embeddedFolderViewUrl(f), SUBPAGE_TIMEOUT_MS)),
    );
    level = [];
    for (const page of pages) {
      if (!page.ok) continue;
      const listing = parseDriveFolderListing(page.text);
      out.push(...listing.files);
      for (const f of listing.folders) {
        if (seen.has(f.id)) continue;
        seen.add(f.id);
        level.push(f);
      }
    }
  }
  return out.slice(0, DRIVE_FOLDER_MAX_FILES);
}

// Public SharePoint /:f:/ shared folders (e.g. Wesleyan IR): visiting the
// /:f:/ link with cookies collects a FedAuth cookie across the 302 into
// AllItems.aspx, whose embedded JSON lists FileLeafRef / FileRef entries.
// Each discovered file keeps parent_subpage_url = folderUrl so download
// walks the sharing link first to obtain the anonymous FedAuth cookie.
export function isSharePointFolderUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.hostname.toLowerCase().endsWith(".sharepoint.com") &&
      SHAREPOINT_FOLDER_PATH_RE.test(parsed.pathname);
  } catch {
    return false;
  }
}

async function fetchTextWithCookies(
  url: string,
  timeoutMs: number,
  refused?: RefusedUrls,
): Promise<FetchResult> {
  if (!isSafeUrl(url)) {
    return {
      ok: false,
      status: 0,
      contentType: "",
      text: "",
      finalUrl: url,
      headers: {},
      error: "blocked unsafe URL",
    };
  }
  const jar = new Map<string, string>();
  let current = url;
  try {
    for (let hop = 0; hop <= 8; hop++) {
      if (refused?.has(current)) {
        return { ok: false, status: 403, contentType: "", text: "", finalUrl: current, headers: {} };
      }
      const headers: Record<string, string> = { "User-Agent": USER_AGENT };
      if (jar.size > 0) {
        headers["Cookie"] = [...jar].map(([k, v]) => `${k}=${v}`).join("; ");
      }
      const r = await fetch(current, {
        headers,
        signal: AbortSignal.timeout(timeoutMs),
        redirect: "manual",
      });
      for (const line of r.headers.getSetCookie()) {
        const pair = line.split(";")[0];
        const eq = pair.indexOf("=");
        if (eq > 0) jar.set(pair.slice(0, eq).trim(), pair.slice(eq + 1).trim());
      }
      const loc = r.headers.get("location");
      if (r.status >= 300 && r.status < 400 && loc) {
        await r.body?.cancel();
        const next = new URL(loc, current).toString();
        if (!isSafeUrl(next)) {
          return {
            ok: false,
            status: r.status,
            contentType: "",
            text: "",
            finalUrl: next,
            headers: {},
            error: "redirect target blocked as unsafe URL",
          };
        }
        current = next;
        continue;
      }
      const contentType = r.headers.get("content-type") ?? "";
      const text =
        r.ok && contentType.toLowerCase().includes("text/html") ? await r.text() : "";
      return {
        ok: r.ok,
        status: r.status,
        contentType,
        text,
        finalUrl: current,
        headers: captureHostingHeaders(r.headers),
      };
    }
    return {
      ok: false,
      status: 0,
      contentType: "",
      text: "",
      finalUrl: current,
      headers: {},
      error: "too many redirects",
    };
  } catch (e) {
    return {
      ok: false,
      status: 0,
      contentType: "",
      text: "",
      finalUrl: current,
      headers: {},
      error: (e as Error).message,
    };
  }
}

export function parseSharePointFolderListing(
  html: string,
  finalUrl: string,
  folderUrl: string,
): CdsAnchor[] {
  let origin: string;
  let folderHost: string;
  try {
    const parsed = new URL(finalUrl || folderUrl);
    origin = `${parsed.protocol}//${parsed.host}`;
    folderHost = parsed.hostname.toLowerCase();
  } catch {
    return [];
  }
  if (!folderHost.endsWith(".sharepoint.com")) return [];

  const refs: string[] = [];
  const refRe = /"FileRef"\s*:\s*"([^"]+)"/g;
  let m: RegExpExecArray | null;
  while ((m = refRe.exec(html)) !== null) {
    const decoded = m[1].replace(/\\u002f/gi, "/").replace(/\\\//g, "/");
    refs.push(decoded);
  }
  const seen = new Set<string>();
  const out: CdsAnchor[] = [];
  for (const fileRef of refs) {
    const filename = fileRef.split("/").filter(Boolean).pop() ?? "";
    if (!filename || !DOCUMENT_EXT_RE.test(filename)) continue;
    if (!CDS_KEYWORDS_RE.test(filename) && !CDS_KEYWORDS_RE.test(fileRef)) continue;
    const siteMatch = fileRef.match(/^(\/(?:sites|teams)\/[^/]+)/i);
    const sitePrefix = siteMatch ? siteMatch[1] : "";
    const dlUrl =
      `${origin}${sitePrefix}/_layouts/15/download.aspx?SourceUrl=${encodeURIComponent(fileRef)}`;
    if (seen.has(dlUrl)) continue;
    seen.add(dlUrl);
    const year = driveEntryYear(filename);
    out.push({
      url: dlUrl,
      filename,
      link_text: filename,
      year,
      year_source: year ? "filename" : "unknown",
      kind: "document",
      is_section_file: isSectionFile(filename),
      is_test_artifact: TEST_ARTIFACT_RE.test(filename),
      parent_subpage_url: folderUrl,
    });
  }
  return out;
}

export async function sharePointFolderDocuments(
  anchors: CdsAnchor[],
  fetchPage: typeof fetchTextWithCookies = fetchTextWithCookies,
): Promise<CdsAnchor[]> {
  const seen = new Set<string>();
  const out: CdsAnchor[] = [];
  for (const a of anchors) {
    if (!isSharePointFolderUrl(a.url) || seen.has(a.url)) continue;
    seen.add(a.url);
    const page = await fetchPage(a.url, SUBPAGE_TIMEOUT_MS);
    if (!page.ok || !page.text) continue;
    out.push(...parseSharePointFolderListing(page.text, page.finalUrl, a.url));
  }
  return out.slice(0, DRIVE_FOLDER_MAX_FILES);
}

// Inline HTML CDS detection: pages (or subpages) that publish Section C tables
// directly in HTML rather than linking a PDF/XLSX (Northeastern, UVA 2025-26).
const INLINE_HTML_REJECT_RE =
  /just a moment|cf-mitigated|verify you are human|checking your browser|incapsula incident|access denied|404 not found|page not found|please sign in|login\.microsoftonline/i;

export function extractInlineHtmlCdsYear(html: string, url: string): string | null {
  const fromUrl = normalizeYear(url);
  if (fromUrl) return fromUrl;
  const stripped = html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ");
  // Multi-year interactive CDS pages (e.g. Northeastern) often show an older
  // year selector heading near the top of the raw HTML while publishing newer
  // Section C tables below; prefer the C1/C21 Fall cohort year when present.
  const c1FallMatch = stripped.match(
    /first-time,?\s+first-year[^.?!]{0,220}?applied[^.?!]{0,120}?\bin\s+fall\s+(20\d{2})\b/i,
  );
  if (c1FallMatch) {
    const start = Number(c1FallMatch[1]);
    return `${start}-${String((start + 1) % 100).padStart(2, "0")}`;
  }
  const c21FallMatch = stripped.match(
    /for\s+(?:the\s+)?fall\s+(20\d{2})\s+entering\s+class\b(?=.{0,400}early\s+decision)/i,
  );
  if (c21FallMatch) {
    const start = Number(c21FallMatch[1]);
    return `${start}-${String((start + 1) % 100).padStart(2, "0")}`;
  }
  const headSlice = stripped.slice(0, 8000);
  const direct = normalizeYear(headSlice);
  if (direct) return direct;
  const fallMatch = stripped.match(/for\s+(?:the\s+)?fall\s+(20\d{2})\b|\bin\s+fall\s+(20\d{2})\b/i);
  if (fallMatch) {
    const start = Number(fallMatch[1] ?? fallMatch[2]);
    return `${start}-${String((start + 1) % 100).padStart(2, "0")}`;
  }
  return null;
}

export function isInlineHtmlCdsPage(html: string): boolean {
  if (!html) return false;
  const lower = html.toLowerCase();
  if (INLINE_HTML_REJECT_RE.test(lower.slice(0, 64 * 1024))) return false;
  if (!lower.includes("<table") || (!lower.includes("<td") && !lower.includes("<th"))) {
    return false;
  }
  const hasC1 = /first[- ]?time,?\s+first[- ]?year/i.test(lower);
  const hasAdmissionsOrEarly =
    lower.includes("early decision") ||
    lower.includes("early action") ||
    lower.includes("waiting list") ||
    lower.includes("common data set");
  if (!hasC1 || !hasAdmissionsOrEarly) return false;
  // Require numeric count data in table cells (allowing inline formatting tags
  // like <td><strong>33,513</strong></td>) so empty outlines aren't archived.
  return /<td[^>]*>\s*(?:<[^>]+>\s*)*[\d,]{2,9}\s*(?:<\/[^>]+>\s*)*<\/td>/i.test(html);
}

const MAX_HYBRID_HTML_SUBPAGES = 5;
const MAX_SECTION_PACKAGE_YEARS = 3;
const MAX_HTML_SECTION_TREE_YEARS = 3;
const MAX_INLINE_HTML_YEARS = 8;
const BARE_YEAR_HTML_FILE_RE = /\/(?:19|20)\d{2}\.html?$/i;

function isBareYearHtmlSubpage(url: string): boolean {
  try {
    return BARE_YEAR_HTML_FILE_RE.test(new URL(url).pathname);
  } catch {
    return false;
  }
}

export function bareFallYear(url: string, linkText = ""): string | null {
  try {
    const pathname = decodeURIComponent(new URL(url).pathname);
    const matches = [...pathname.matchAll(/\/((?:19|20)\d{2})(?=\/|\.[a-z0-9]{1,5}$|$)/gi)];
    if (matches.length > 0) {
      const start = Number(matches[matches.length - 1][1]);
      if (start >= 1995 && start <= 2030) {
        return `${start}-${String((start + 1) % 100).padStart(2, "0")}`;
      }
    }
  } catch { /* fall through to link text */ }
  const textMatch = linkText.trim().match(/^((?:19|20)\d{2})$/);
  if (textMatch) {
    const start = Number(textMatch[1]);
    if (start >= 1995 && start <= 2030) {
      return `${start}-${String((start + 1) % 100).padStart(2, "0")}`;
    }
  }
  return null;
}

export function htmlSectionLetter(url: string, linkText = ""): string | null {
  let pathname = url;
  try {
    pathname = decodeURIComponent(new URL(url).pathname);
  } catch { /* keep raw url */ }
  const pathMarker = pathname.match(EXPLICIT_SECTION_MARKER_RE);
  if (pathMarker) return pathMarker[1].toUpperCase();

  const text = `${linkText} ${pathname}`.toLowerCase();
  if (/general[-_\s]+info(?:rmation)?\b/.test(text)) return "A";
  if (
    /enrollment\b.*\bpersistence\b|\bpersistence\b.*\benrollment\b/.test(text) ||
    /(?:^|\/)enrollment\/?$/i.test(pathname) ||
    /^(?:b[\.\s:-]+)?enrollment$/i.test(linkText.trim())
  ) {
    return "B";
  }
  if (/(?:first[- ]?time|freshm[ae]n).{0,35}admission|\badmission.{0,20}(?:first[- ]?time|freshm[ae]n)/.test(text)) {
    return "C";
  }
  if (/transfer\b.{0,25}admission/.test(text)) return "D";
  if (/academic[-_\s]+offerings/.test(text)) return "E";
  if (/student[-_\s]+life/.test(text)) return "F";
  if (/annual[-_\s]+expenses/.test(text)) return "G";
  if (/financial[-_\s]+aid/.test(text)) return "H";
  if (/instructional[-_\s]+faculty|class[-_\s]+size/.test(text)) return "I";
  if (/degrees[-_\s]+conferred|disciplinary/.test(text)) return "J";
  return null;
}

function urlDirectoryPrefix(rawUrl: string): { origin: string; dir: string } | null {
  try {
    const u = new URL(rawUrl);
    const idx = u.pathname.lastIndexOf("/");
    return { origin: u.origin, dir: idx >= 0 ? u.pathname.slice(0, idx + 1) : "/" };
  } catch {
    return null;
  }
}

export function buildHtmlSectionPackage(
  entries: Array<{ url: string; link_text: string; filename?: string; section: string; is_test_artifact?: boolean }>,
  cdsYear: string,
  discoveredVia: "landing" | "subpage",
): ResolvedSectionPackage | null {
  const bySection = new Map<string, { url: string; filename: string; section: string; is_test_artifact: boolean }>();
  for (const e of entries) {
    if (bySection.has(e.section)) continue;
    let filename = e.filename ?? "";
    if (!filename) {
      try {
        filename = decodeURIComponent(new URL(e.url).pathname.split("/").filter(Boolean).pop() ?? "");
      } catch { /* ignore */ }
    }
    bySection.set(e.section, {
      url: e.url,
      filename: filename || `section-${e.section.toLowerCase()}.html`,
      section: e.section,
      is_test_artifact: Boolean(e.is_test_artifact),
    });
  }
  if (bySection.size < 2 || !bySection.has("C")) return null;
  const sorted = Array.from(bySection.values()).sort((a, b) => a.section.localeCompare(b.section));
  const parts: ResolvedSectionPart[] = sorted.map((item) => ({
    url: item.url,
    cds_year: cdsYear,
    filename: item.filename,
    section: item.section,
    is_test_artifact: item.is_test_artifact,
    discovered_via: discoveredVia,
  }));
  const sections = parts.map((p) => p.section).join("");
  return {
    candidate_kind: "section_package",
    url: parts[0].url,
    cds_year: cdsYear,
    filename: `cds-${cdsYear}-sections-${sections}.html`,
    is_section_file: true,
    is_test_artifact: false,
    discovered_via: discoveredVia,
    parts,
  };
}

function coversFullYear(candidate: ResolvedCandidate): boolean {
  return (
    candidate.cds_year !== UNKNOWN_YEAR_SENTINEL &&
    (candidate.candidate_kind === "section_package" ||
      (!candidate.is_section_file && !candidate.is_test_artifact))
  );
}

export function mergeInlineDocs(
  primary: ResolvedCandidate | null,
  extras: ResolvedCandidate[],
): ResolvedCandidate[] {
  const out: ResolvedCandidate[] = [];
  const coveredYears = new Set<string>();
  const add = (doc: ResolvedCandidate) => {
    if (doc.cds_year !== UNKNOWN_YEAR_SENTINEL) {
      if (coveredYears.has(doc.cds_year)) return;
      coveredYears.add(doc.cds_year);
    }
    out.push(doc);
  };
  // Put full HTML section packages ahead of any single-section HTML page for the same year.
  for (const extra of extras) {
    if (extra.candidate_kind === "section_package") add(extra);
  }
  if (primary) add(primary);
  for (const extra of extras) add(extra);
  if (out.length <= MAX_INLINE_HTML_YEARS) return out;
  return [...out]
    .sort((a, b) => {
      if (a.cds_year === UNKNOWN_YEAR_SENTINEL && b.cds_year !== UNKNOWN_YEAR_SENTINEL) return 1;
      if (b.cds_year === UNKNOWN_YEAR_SENTINEL && a.cds_year !== UNKNOWN_YEAR_SENTINEL) return -1;
      return b.cds_year.localeCompare(a.cds_year);
    })
    .slice(0, MAX_INLINE_HTML_YEARS);
}

function inlineHtmlCandidate(
  html: string,
  pageUrl: string,
  discoveredVia: "landing" | "subpage",
  fallbackYear: string | null = null,
): ResolvedDocument | null {
  if (!isInlineHtmlCdsPage(html)) return null;
  const year = extractInlineHtmlCdsYear(html, pageUrl) ?? fallbackYear ?? UNKNOWN_YEAR_SENTINEL;
  let filename = "index.html";
  try {
    const last = decodeURIComponent(new URL(pageUrl).pathname.split("/").filter(Boolean).pop() ?? "");
    if (last) filename = last;
  } catch { /* keep fallback */ }
  return {
    candidate_kind: "single_document",
    url: pageUrl,
    cds_year: year,
    filename,
    is_section_file: false,
    is_test_artifact: false,
    discovered_via: discoveredVia,
  };
}

// A page can name the URL its relative links resolve against with
// <base href>. Whitman, Lake Forest and Washington and Lee link their CDS
// files as "documents/offices/.../CDS-2025-26.pdf" under
// <base href="https://www.whitman.edu/">. Resolved against the page URL
// instead, every one of those links is a 404, and the school's archive run
// ends in dead_url with the listing page in plain sight.
//
// As in a browser: the first <base> that has an href wins, wherever it sits in
// the page, and it may itself be relative to the page. A <base> inside inline
// SVG or MathML is not an HTML base element and is skipped. Anything that is
// not http(s) is ignored.
function insideForeignContent(el: DomElement): boolean {
  for (let p = el.parentElement; p; p = p.parentElement) {
    const tag = (p.tagName ?? "").toLowerCase();
    if (tag === "svg" || tag === "math") return true;
  }
  return false;
}

export function documentBaseUrl(
  doc: { querySelectorAll(selectors: string): Iterable<unknown> },
  pageUrl: string,
): URL {
  const page = new URL(pageUrl);
  let href = "";
  for (const node of doc.querySelectorAll("base[href]")) {
    const el = node as DomElement;
    if (insideForeignContent(el)) continue;
    href = (el.getAttribute("href") ?? "").trim();
    break;
  }
  if (!href) return page;
  try {
    const base = new URL(href, page);
    if (base.protocol === "http:" || base.protocol === "https:") return base;
  } catch {
    // fall through to the page URL
  }
  return page;
}

export function extractCdsAnchors(html: string, baseUrl: string): CdsAnchor[] {
  const doc = new DOMParser().parseFromString(html, "text/html");
  if (!doc) return [];

  const base = documentBaseUrl(doc, baseUrl);
  const all: CdsAnchor[] = [];

  for (const node of doc.querySelectorAll("a[href]")) {
    const el = node as unknown as DomElement;
    const href = (el.getAttribute("href") ?? "").trim();
    if (!href) continue;
    if (/^(#|mailto:|tel:|javascript:)/i.test(href)) continue;

    const linkText = (el.textContent ?? "").replace(/\s+/g, " ").trim();

    let absoluteUrl: string;
    try {
      absoluteUrl = new URL(href, base).toString();
    } catch {
      continue;
    }

    // Rewrite Google Drive / Box / Wayback URLs into raw-byte form
    // before any classification. Without this, the subsequent two-hop
    // fetch lands on a viewer/toolbar HTML page and we can't classify
    // it as a document.
    absoluteUrl = rewriteShareUrl(absoluteUrl);
    absoluteUrl = rewriteCmsBackendUrl(absoluteUrl, base);

    const parsed = new URL(absoluteUrl);

    // Drop anchors pointing at upstream aggregator sites that host CDS
    // reference documents (blank template, Summary of Changes, etc).
    // See EXCLUDED_DOCUMENT_HOSTS comment above.
    if (isExcludedDocumentHost(parsed.hostname)) continue;
    // A rendered copy of a CDS *page* is not a CDS document.
    if (PAGE_EXPORT_PATH_RE.test(parsed.pathname)) continue;

    const pathSegments = parsed.pathname.split("/").filter(Boolean);
    const filename = decodeUrlComponentRepeatedly(
      pathSegments[pathSegments.length - 1] ?? "",
    );
    const fullPath = decodeUrlComponentRepeatedly(parsed.pathname);

    const isLeadingSectionDoc =
      DOCUMENT_EXT_RE.test(filename) && LEADING_SECTION_TITLE_RE.test(filename);

    // Deliberately excludes hostname to avoid false-matching every
    // commondataset.org link (e.g. the CDS Initiative's brochure).
    if (
      !isLeadingSectionDoc &&
      !CDS_KEYWORDS_RE.test(filename) &&
      !CDS_KEYWORDS_RE.test(linkText) &&
      !CDS_KEYWORDS_RE.test(fullPath)
    ) continue;

    let year: string | null = normalizeYear(filename);
    let yearSource: YearSource = year ? "filename" : "unknown";
    if (!year) {
      year = normalizeYear(fullPath);
      if (year) yearSource = "url_path";
    }
    if (!year) {
      year = normalizeYear(linkText);
      if (year) yearSource = "link_text";
    }

    const kind: AnchorKind =
      DOCUMENT_EXT_RE.test(filename) ||
        (parsed.hostname.endsWith("sharepoint.com") &&
          SHAREPOINT_FILE_PATH_RE.test(parsed.pathname))
        ? "document"
        : "subpage";

    all.push({
      url: absoluteUrl,
      filename,
      link_text: linkText,
      year,
      year_source: yearSource,
      kind,
      // Section marker checked only against filename. Link text like
      // "Enrollment and General Information" on a CDS overview page would
      // otherwise flag a full CDS as a section file and demote it.
      is_section_file: isSectionFile(filename),
      is_test_artifact: TEST_ARTIFACT_RE.test(filename),
    });
  }

  // Dedupe by URL (minus fragment). Earlier "first wins" deduplication
  // dropped year-bearing duplicates behind yearless ones on schools that
  // link the same CDS twice on a landing page with different anchor text.
  // Rules, in order:
  //   1. Anchor with a year beats anchor without
  //   2. Anchor with a more recent year beats anchor with an older year
  //   3. Earlier anchor (document order) wins ties
  const byUrl = new Map<string, CdsAnchor>();
  for (const a of all) {
    const key = a.url.split("#")[0];
    const prior = byUrl.get(key);
    if (!prior) {
      byUrl.set(key, a);
      continue;
    }
    const priorHasYear = prior.year !== null;
    const currHasYear = a.year !== null;
    if (!priorHasYear && currHasYear) {
      byUrl.set(key, a);
    } else if (priorHasYear && currHasYear && a.year! > prior.year!) {
      byUrl.set(key, a);
    }
  }

  return Array.from(byUrl.values());
}

// Patterns for recognizing "download" links on item pages that don't have
// a file extension and don't carry CDS keywords in the link text. Used as
// a fallback when the strict extractCdsAnchors pass finds no document
// anchors on a subpage — which is the Digital Commons / Bepress / DSpace
// item-page shape (Fairfield being the concrete example from tonight's
// failed_permanent rows).
const DOWNLOAD_TEXT_RE =
  /\b(download|full[\s-]?text|view[\s-]?pdf|open[\s-]?access|pdf)\b/i;
// `attachments?`: BookStack serves uploaded files at /attachments/<id>.
const DOWNLOAD_URL_RE =
  /\b(viewcontent|bitstream|download|getfile|attachments?|fulltext)\b/i;

// Wiki/CMS "export this page" endpoints (BookStack /export/pdf, …) render
// the HTML page itself. They are never a school's CDS file. Arkansas State
// 2024-25 and 2025-26 were archived as one-line "View the latest CDS >>"
// PDFs this way while the real files sat at /attachments/<id>.
const PAGE_EXPORT_PATH_RE = /\/export\/(?:pdf|html|plaintext|markdown|zip)\/?$/i;

export function isPageExportUrl(url: string): boolean {
  try {
    return PAGE_EXPORT_PATH_RE.test(new URL(url).pathname);
  } catch {
    return false;
  }
}

// Scans a subpage HTML for anchors that look like document download links
// even when they don't carry a file extension or CDS keyword. Used only as
// a fallback in the two-hop walk — the parent subpage already confirmed
// CDS context, so anchors here are trusted to be the download for the
// CDS item the parent was pointing at. Caller fills year from parent.
// Content-type is confirmed at download time in downloadWithCaps, so a
// false-positive here becomes a clean PermanentError downstream rather
// than corrupted data.
export function findDownloadLinks(html: string, baseUrl: string): CdsAnchor[] {
  const doc = new DOMParser().parseFromString(html, "text/html");
  if (!doc) return [];

  const base = documentBaseUrl(doc, baseUrl);
  const seen = new Set<string>();
  const out: CdsAnchor[] = [];

  for (const node of doc.querySelectorAll("a[href]")) {
    const el = node as unknown as DomElement;
    const href = (el.getAttribute("href") ?? "").trim();
    if (!href) continue;
    if (/^(#|mailto:|tel:|javascript:)/i.test(href)) continue;

    const linkText = (el.textContent ?? "").replace(/\s+/g, " ").trim();

    let absoluteUrl: string;
    try {
      absoluteUrl = new URL(href, base).toString();
    } catch {
      continue;
    }

    // Same Drive / Box / Wayback / CMS back-end rewrites as extractCdsAnchors.
    absoluteUrl = rewriteShareUrl(absoluteUrl);
    absoluteUrl = rewriteCmsBackendUrl(absoluteUrl, base);

    const parsed = new URL(absoluteUrl);
    if (isExcludedDocumentHost(parsed.hostname)) continue;
    if (PAGE_EXPORT_PATH_RE.test(parsed.pathname)) continue;

    const fullPath = decodeURIComponent(parsed.pathname + parsed.search);
    const matchesText = DOWNLOAD_TEXT_RE.test(linkText);
    const matchesUrl = DOWNLOAD_URL_RE.test(fullPath);
    if (!matchesText && !matchesUrl) continue;

    const key = absoluteUrl.split("#")[0];
    if (seen.has(key)) continue;
    seen.add(key);

    const pathSegments = parsed.pathname.split("/").filter(Boolean);
    const filename = decodeURIComponent(
      pathSegments[pathSegments.length - 1] ?? "",
    );

    out.push({
      url: absoluteUrl,
      filename,
      link_text: linkText,
      year: null,
      year_source: "unknown",
      kind: "document",
      is_section_file: false,
      is_test_artifact: TEST_ARTIFACT_RE.test(filename),
    });
  }

  return out;
}

// Document candidates on one child page of the two-hop walk. `parent` is
// the landing-page anchor that led here; its year fills in when the
// child anchor has none.
export function extractSubpageDocuments(
  html: string,
  finalUrl: string,
  parent: Pick<CdsAnchor, "year" | "year_source"> & Partial<Pick<CdsAnchor, "link_text">>,
): CdsAnchor[] {
  const anchors = extractCdsAnchors(html, finalUrl);
  const inferredParentYear = parent.year ?? bareFallYear(finalUrl, parent.link_text ?? "");
  const inferredParentYearSource: YearSource = parent.year
    ? parent.year_source
    : (inferredParentYear ? "url_path" : parent.year_source);
  const withParentYear = (a: CdsAnchor): CdsAnchor => ({
    ...a,
    kind: "document",
    year: a.year ?? inferredParentYear,
    year_source: a.year ? a.year_source : inferredParentYearSource,
  });

  const out = anchors.filter((a) => a.kind === "document").map(withParentYear);

  // Only when the child links no real file: CDS-labelled links to
  // extension-less download endpoints (BookStack "/attachments/2113"
  // titled "View the latest CDS (25-26)") are the documents.
  // downloadWithCaps validates the bytes before archiving.
  if (out.length === 0) {
    for (const a of anchors) {
      if (
        a.kind === "subpage" &&
        DOWNLOAD_URL_RE.test(decodeURIComponent(new URL(a.url).pathname))
      ) {
        out.push(withParentYear(a));
      }
    }
  }

  // Fallback for Digital Commons / Bepress / DSpace item pages where
  // the real PDF download link has no file extension and no CDS
  // keyword. The CDS context was established on the parent subpage,
  // so we trust any download-pattern anchor on the child and let
  // downloadWithCaps validate the content-type before archiving.
  if (out.length === 0) {
    for (const a of findDownloadLinks(html, finalUrl)) {
      out.push({
        ...a,
        year: inferredParentYear,
        year_source: inferredParentYearSource,
      });
    }
  }
  return out;
}

// Ranks candidate document anchors and returns the best single one.
// Legacy single-pick helper kept for tests and any caller that still
// wants "the one" document. The main resolveCdsForSchool path uses
// pickCandidates below, which returns every qualifying anchor so the
// archiver can fan out into multiple cds_documents rows (ADR 0007
// Stage B).
//
//   1. Full CDS beats section files
//   2. Non-reference files beat definitions/appendices/templates
//   3. Non-test files beat test/draft/backup staging artifacts
//   4. Anchors with a year beat anchors without
//   5. More recent year beats older
//   6. Within ties, document order wins (earlier in HTML = more prominent)
export function findBestSourceAnchor(
  anchors: CdsAnchor[],
): CdsAnchor | null {
  const docs = anchors.filter((a) => a.kind === "document");
  if (docs.length === 0) return null;

  const ranked = [...docs].sort((a, b) => {
    if (a.is_section_file !== b.is_section_file) {
      return a.is_section_file ? 1 : -1;
    }
    const aReference = isReferenceArtifact(a.filename, a.link_text);
    const bReference = isReferenceArtifact(b.filename, b.link_text);
    if (aReference !== bReference) return aReference ? 1 : -1;
    if (a.is_test_artifact !== b.is_test_artifact) {
      return a.is_test_artifact ? 1 : -1;
    }
    const aHas = a.year !== null;
    const bHas = b.year !== null;
    if (aHas !== bHas) return aHas ? -1 : 1;
    if (a.year && b.year) {
      if (a.year !== b.year) return a.year < b.year ? 1 : -1;
    }
    return 0;
  });

  return ranked[0];
}

// pickCandidates — ADR 0007 Stage B candidate selection.
//
// Transforms a list of document-kind anchors into a list of
// ResolvedDocument candidates the archiver should fan out into. The
// rules are deliberately conservative to keep the unique constraint
// on (school_id, sub_institutional, cds_year) working without schema
// surgery:
//
//   1. Deduplicate by URL. extractCdsAnchors already does intra-HTML
//      dedup; this also catches duplicates across subpage walk results.
//   2. Drop reference artifacts (definitions, appendices, templates).
//   3. For each year, choose one candidate:
//      - full clean CDS
//      - full test/draft artifact if that is the only full response
//      - Section C when the school publishes the current year by section
//   4. Year-less candidates keep the older collision-avoidance behavior:
//      one year-less candidate is allowed only when no year-known
//      candidate exists; multiple year-less candidates return null.
//
// Return value of null means "fail this school with no_cds_found."
// Empty array means "no document-kind anchors at all" — caller's
// choice how to classify.
export function pickCandidates(
  docs: CdsAnchor[],
  discoveredVia: "landing" | "subpage",
  campus: CampusRule | null = null,
): ResolvedCandidate[] | null {
  // Before the one-per-year choice, so this campus's file can still win its year.
  if (campus) docs = docs.filter((d) => !namesOtherCampus(d.url, d.filename, campus));
  if (docs.length === 0) return [];

  // Dedupe by URL (minus fragment). extractCdsAnchors does this on
  // its own output, but subpage walk results can collide across
  // parallel fetches.
  const byUrl = new Map<string, CdsAnchor>();
  for (const d of docs) {
    const key = d.url.split("#")[0];
    if (!byUrl.has(key)) byUrl.set(key, d);
  }
  const unique = Array.from(byUrl.values())
    .filter((d) => !isReferenceArtifact(d.filename, d.link_text));

  const withYear = unique.filter((a) => a.year !== null);
  const withoutYear = unique.filter((a) => a.year === null);

  const chosen: ResolvedCandidate[] = [];
  if (withYear.length > 0) {
    const byYear = new Map<string, CdsAnchor[]>();
    for (const d of withYear) {
      const year = d.year!;
      byYear.set(year, [...(byYear.get(year) ?? []), d]);
    }

    for (const [, group] of byYear) {
      const fullClean = group.filter((d) => !d.is_section_file && !d.is_test_artifact);
      const fullTest = group.filter((d) => !d.is_section_file && d.is_test_artifact);
      const sectionParts = group
        .map((d) => ({ anchor: d, section: sectionLetterFromFilename(d.filename) }))
        .filter((d): d is { anchor: CdsAnchor; section: string } => d.section !== null)
        .sort((a, b) => a.section.localeCompare(b.section));

      if (fullClean.length > 0) {
        const first = anchorToResolvedDocument(fullClean[0], discoveredVia);
        if (fullClean.length > 1) {
          first.same_year_alternates = fullClean.slice(1).map((d) =>
            anchorToResolvedDocument(d, discoveredVia)
          );
        }
        chosen.push(first);
      } else if (fullTest.length > 0) {
        chosen.push(anchorToResolvedDocument(fullTest[0], discoveredVia));
      } else if (sectionParts.length >= 2) {
        chosen.push(sectionPackageFromAnchors(sectionParts, discoveredVia));
      } else {
        const sectionC = group.find((d) => sectionLetterFromFilename(d.filename) === "C");
        if (sectionC) {
          chosen.push(anchorToResolvedDocument(sectionC, discoveredVia));
        } else if (
          group.length === 1 && !group[0].is_test_artifact &&
          hasOnlyTrailingYearLetter(group[0].filename)
        ) {
          // Lone `CDS_2020-2021F.pdf`-style file: no siblings to make it a
          // section, so it is the year's CDS (Fitchburg, Ferrum).
          chosen.push({ ...anchorToResolvedDocument(group[0], discoveredVia), is_section_file: false });
        }
      }
    }
  } else if (unique.length === 1) {
    // Single year-less candidate — sentinel is safe, no collision.
    const only = anchorToResolvedDocument(unique[0], discoveredVia);
    if (hasOnlyTrailingYearLetter(unique[0].filename)) only.is_section_file = false;
    chosen.push(only);
  } else if (withoutYear.length > 1) {
    // Multiple year-less candidates. Out of Stage B scope.
    return null;
  }

  if (chosen.length === 0) return [];

  const sectionPackages = chosen
    .filter((c): c is ResolvedSectionPackage => c.candidate_kind === "section_package")
    .sort((a, b) => b.cds_year.localeCompare(a.cds_year));
  if (sectionPackages.length <= MAX_SECTION_PACKAGE_YEARS) {
    return chosen;
  }
  const keptPackageYears = new Set(
    sectionPackages.slice(0, MAX_SECTION_PACKAGE_YEARS).map((p) => p.cds_year),
  );
  return chosen.filter((c) =>
    c.candidate_kind !== "section_package" || keptPackageYears.has(c.cds_year)
  );
}

// applyPinnedUrls — operator pins from school_overrides.yaml.
//
// A school that publishes one CDS per campus lists about twenty full, clean
// files for the same year, and pickCandidates takes the first. For Penn State
// that is Abington, so the University Park slug was re-pointed at Abington's
// file on every nightly run. A pin names the file for one year: it replaces
// whatever was chosen for that year, and is added when the resolver found
// documents for other years but none for that one. Other years are untouched.
// A pin whose URL fails the safety check is ignored. The caller applies pins
// only after a successful resolve, so they do not rescue a page that yields
// no documents at all.
export function applyPinnedUrls(
  docs: ResolvedCandidate[],
  pins: { url: string; year: string }[],
): ResolvedCandidate[] {
  const pinnedByYear = new Map<string, ResolvedDocument>();
  for (const pin of pins) {
    const url = rewriteShareUrl(pin.url);
    if (!isSafeUrl(url) || pinnedByYear.has(pin.year)) continue;
    let filename = "";
    try {
      filename = decodeURIComponent(new URL(url).pathname.split("/").filter(Boolean).pop() ?? "");
    } catch {
      continue;
    }
    pinnedByYear.set(pin.year, {
      candidate_kind: "single_document",
      url,
      cds_year: pin.year,
      filename,
      is_section_file: false,
      is_test_artifact: false,
      discovered_via: "direct",
    });
  }
  if (pinnedByYear.size === 0) return docs;
  const out: ResolvedCandidate[] = [];
  const used = new Set<string>();
  for (const doc of docs) {
    const pinned = pinnedByYear.get(doc.cds_year);
    if (!pinned) {
      out.push(doc);
    } else if (!used.has(doc.cds_year)) {
      out.push(pinned);
      used.add(doc.cds_year);
    }
  }
  for (const [year, pinned] of pinnedByYear) {
    if (!used.has(year)) out.push(pinned);
  }
  return out;
}

function anchorToResolvedDocument(
  d: CdsAnchor,
  discoveredVia: "landing" | "subpage",
): ResolvedDocument {
  return {
    candidate_kind: "single_document",
    url: d.url,
    cds_year: d.year ?? UNKNOWN_YEAR_SENTINEL,
    filename: d.filename,
    is_section_file: d.is_section_file,
    is_test_artifact: d.is_test_artifact,
    discovered_via: discoveredVia,
    ...(d.parent_subpage_url ? { parent_subpage_url: d.parent_subpage_url } : {}),
  };
}

function sectionPackageFromAnchors(
  sectionParts: { anchor: CdsAnchor; section: string }[],
  discoveredVia: "landing" | "subpage",
): ResolvedSectionPackage {
  const parts = sectionParts.map(({ anchor, section }) => ({
    url: anchor.url,
    cds_year: anchor.year ?? UNKNOWN_YEAR_SENTINEL,
    filename: anchor.filename,
    section,
    is_test_artifact: anchor.is_test_artifact,
    discovered_via: discoveredVia,
  }));
  const year = parts[0]?.cds_year ?? UNKNOWN_YEAR_SENTINEL;
  const sections = parts.map((p) => p.section).join("");
  return {
    candidate_kind: "section_package",
    url: parts[0]?.url ?? "",
    cds_year: year,
    filename: `cds-${year}-sections-${sections}.pdf`,
    is_section_file: true,
    is_test_artifact: parts.every((p) => p.is_test_artifact),
    discovered_via: discoveredVia,
    parts,
  };
}

// Translates a content-type header into an extension symbol. Shared with
// storage.ts — kept local here so the resolver can classify direct-file
// landing responses without pulling storage.ts into resolve.ts's import
// graph (the storage module depends on the supabase client).
function extensionFromContentType(
  contentType: string,
): "pdf" | "xlsx" | "xls" | "xlsm" | "docx" | null {
  const ct = contentType.toLowerCase();
  if (ct.includes("application/pdf")) return "pdf";
  if (ct.includes("officedocument.spreadsheetml.sheet")) return "xlsx";
  if (ct.includes("ms-excel.sheet.macroenabled")) return "xlsm";
  if (ct.includes("application/vnd.ms-excel")) return "xls";
  if (ct.includes("officedocument.wordprocessingml.document")) return "docx";
  return null;
}

// Walk up the URL path of a direct-document hint and return ancestor URLs
// that could plausibly be CDS landing pages. A school like Boston College
// has `cds_url_hint: .../irp/ir/cds/BC-2022-2023-CDS.pdf` — stripping the
// filename lands on `.../irp/ir/cds/` which, if indexed, lists every year
// the school published. Without this walk, the resolver archives only the
// specific year in the hint and never finds sibling years.
//
// Strategy: ONLY return ancestors whose path contains at least one
// CDS-related segment ("cds", "common-data-set", "ir", "oir", "irp", ...).
// That keeps us from blindly hammering generic Drupal `/sites/default/files/`
// or WordPress `/wp-content/uploads/<date>/` paths that reliably 403 and
// have nothing to do with CDS. For schools whose CDS lives at a semantic
// URL (`/ir/cds/`, `/oira/common-data-set/`), the walk succeeds cheaply;
// for schools with opaque upload-dir URLs, we skip silently and return
// just the direct doc (pre-upgrade behavior).
const MAX_PARENT_LEVELS = 3;
const CDS_LIKE_PATH_SEGMENT_RE =
  /^(cds|common-data-set|common-data-sets|common_data_set|institutional-research|institutional_research|ir|irr|iea|oir|oira|iro|irp|other-reports|university-data)$/i;

function pathHasCdsLikeSegment(segments: string[]): boolean {
  return segments.some((s) => CDS_LIKE_PATH_SEGMENT_RE.test(s));
}

export function parentLandingCandidates(hint: string): string[] {
  let parsed: URL;
  try {
    parsed = new URL(hint);
  } catch {
    return [];
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return [];

  const segments = parsed.pathname.split("/").filter(Boolean);
  if (segments.length === 0) return [];

  // Strip filename; now segments represent the direct-parent directory.
  const withoutFilename = segments.slice(0, -1);
  if (withoutFilename.length === 0) return [];

  const origin = `${parsed.protocol}//${parsed.host}`;
  const out: string[] = [];

  for (let i = 0; i < MAX_PARENT_LEVELS && i < withoutFilename.length; i++) {
    const ancestorSegments = withoutFilename.slice(0, withoutFilename.length - i);
    if (ancestorSegments.length === 0) break;

    // Only include ancestors whose path has a CDS-related segment. This
    // excludes the common Drupal/WordPress upload trees and other generic
    // file stores.
    if (!pathHasCdsLikeSegment(ancestorSegments)) continue;

    const pathPart = ancestorSegments.join("/");
    out.push(`${origin}/${pathPart}/`);
  }
  return out;
}

// Fetch each candidate ancestor URL; the first one that returns HTML with
// at least one CDS-like document anchor wins. Return that ancestor's
// resolved candidates. Returns [] if no ancestor yielded CDS docs.
//
// This is called ONLY when the hint is a direct document URL. Landing-
// page hints already get the full Case C treatment and don't need this.
async function findSiblingDocsFromParents(
  hint: string,
  campus: CampusRule | null,
  refused: RefusedUrls,
): Promise<ResolvedCandidate[]> {
  const candidates = parentLandingCandidates(hint);
  const guess = refused.fetcher(fetchText, true);
  for (const ancestorUrl of candidates) {
    const resp = await guess(ancestorUrl, SUBPAGE_TIMEOUT_MS);
    if (refused.any) return [];
    if (!resp.ok) continue;
    const ct = resp.contentType.toLowerCase();
    if (!ct.includes("text/html")) continue;

    const anchors = extractCdsAnchors(resp.text, resp.finalUrl);
    const docs = anchors.filter((a) => a.kind === "document");
    if (docs.length === 0) continue;

    const picked = pickCandidates(docs, "landing", campus);
    if (picked && picked.length > 0) {
      return picked;
    }
  }
  return [];
}

// Well-known CDS landing-page paths that IR sites commonly host. Used as a
// last-resort fallback when a direct-PDF hint's parent walk yields nothing
// (typically because the hint lives under /wp-content/uploads/ or
// /sites/default/files/, where no ancestor has a CDS-like path segment).
//
// Real-world coverage examples (spot-checked 2026-04-17):
//   Cornell:  irp.dpb.cornell.edu/wp-content/uploads/.../CDS-2024-2025-v1.pdf (404, stale)
//             → irp.dpb.cornell.edu/common-data-set returns 17 CDS files
//   Brown:    oir.brown.edu/sites/default/files/2020-04/CDS2009_2010.pdf
//             → oir.brown.edu/institutional-data/common-data-set returns 5 CDS files
//   Williams: www.williams.edu/institutional-research/files/2019/08/2010-2011_... (stale)
//             → www.williams.edu/institutional-research/common-data-set/ returns 28 PDFs
//
// Paths surveyed from manual_urls.yaml and docs/top100_with_urls.csv; sorted
// by observed prevalence + genericness (most-generic first, subdomain-specific
// roots before site-root-with-IR-prefix variants). Each probe is one HTTP GET
// against the hint's host, so 15 × 15s = ~4m worst case per affected school.
// In practice most probes return 404 quickly; the fallback only fires when
// the parent walk already failed, which is ~20-25% of direct-PDF schools.
const WELL_KNOWN_CDS_LANDING_PATHS: readonly string[] = [
  // Subdomain-root or short landing (e.g. ir.school.edu/common-data-set)
  "/common-data-set/",
  "/common-data-set",
  "/common-data-sets/",
  "/cds/",
  "/cds",
  "/commondataset/",
  // Site root with IR-office prefix (e.g. www.school.edu/ir/common-data-set/)
  "/institutional-research/common-data-set/",
  "/ir/common-data-set/",
  "/oir/common-data-set/",
  "/institutionalresearch/common-data-set/",
  "/institutional-research/cds/",
  "/ir/cds/",
  // Variants observed at specific schools (Brown, Cornell, Vanderbilt, etc.)
  "/institutional-data/common-data-set",
  "/reports/common-data-set",
  "/reports/cds-reports/",
  // Mixed IR report hubs (OU posts CDS on /irr/other-reports, not /ir/cds/)
  "/irr/other-reports",
  "/irr/other-reports/",
  "/irr/common-data-set/",
  "/institutional-research/reports/",
  "/ir/reports/",
  // Ohio University IEA mixed hub (2025 CDS is a SharePoint card on this page)
  "/iea/university-data",
  "/iea/university-data/",
];

export function wellKnownPathUrls(hint: string): string[] {
  let parsed: URL;
  try {
    parsed = new URL(hint);
  } catch {
    return [];
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return [];
  const origin = `${parsed.protocol}//${parsed.host}`;
  return WELL_KNOWN_CDS_LANDING_PATHS.map((p) => origin + p);
}

async function findDocsViaWellKnownPaths(
  hint: string,
  campus: CampusRule | null,
  refused: RefusedUrls,
): Promise<ResolvedCandidate[]> {
  const guess = refused.fetcher(fetchText, true);
  for (const url of wellKnownPathUrls(hint)) {
    if (refused.any) return [];
    const resp = await guess(url, SUBPAGE_TIMEOUT_MS);
    if (!resp.ok) continue;
    const ct = resp.contentType.toLowerCase();
    if (!ct.includes("text/html")) continue;

    const anchors = extractCdsAnchors(resp.text, resp.finalUrl);
    const docs = anchors.filter((a) => a.kind === "document");
    if (docs.length === 0) continue;

    const picked = pickCandidates(docs, "landing", campus);
    if (picked && picked.length > 0) {
      return picked;
    }
  }
  return [];
}

// Homepage seeds from institution_directory often 404 the CDS-specific
// well-known paths. Tulsa Community College's files live on
// /about-tcc/institutional-research, which is one hop off the homepage.
// Cap extra fetches so a marketing homepage cannot fan out.
const MAX_IR_HUB_FETCHES = 6;
const MAX_ABOUT_FETCHES = 1;
const WELL_KNOWN_IR_HUB_PATHS: readonly string[] = [
  "/institutional-research",
  "/institutional-research/",
  "/ir",
  "/ir/",
  "/institutional-effectiveness",
  "/institutional-effectiveness/",
  "/about/institutional-research",
  "/about/institutional-research/",
  "/oir",
  "/ie",
];
const IR_SUBDOMAIN_LABELS = ["ir", "oir", "oira", "ira", "ie"] as const;
const IR_TEXT_RE =
  /institutional\s+(?:research|effectiveness|analysis|assessment|planning)|office of institutional|fact[\s-]?books?|\b(?:OIR|OIRA|IRA|IEA)\b|(?<![A-Za-z])IR(?![A-Za-z])/i;
const IR_PATH_RE =
  /\/(?:institutional[-_ ]?(?:research|effectiveness|analysis|assessment)|office-of-institutional-[^/]+|fact[-_]?books?|factbook|oir|oira|ira|iea)(?:\/|$)/i;
const IR_SHORT_PATH_RE = /(?:^|\/)ir(?:\/|$)/i;
const ABOUT_TEXT_RE = /^about(?:\s|$)|about (?:us|the (?:college|university|school)\b)/i;
const ABOUT_PATH_RE = /\/about(?:-[a-z0-9]+)?(?:\/|$)/i;
const IR_SKIP_PATH_RE =
  /\/(?:admissions?|apply|financial-aid|news|athletics|library|bookstore|careers?|jobs?|alumni|give|donate|login)(?:\/|$)/i;

function registrableDomain(host: string): string {
  const trimmed = host.toLowerCase().replace(/^www\./, "");
  const parts = trimmed.split(".");
  if (parts.length >= 2) return parts.slice(-2).join(".");
  return trimmed;
}

function isIrSubdomain(host: string, pageHost: string): boolean {
  const h = host.toLowerCase().replace(/^www\./, "");
  const p = pageHost.toLowerCase().replace(/^www\./, "");
  const label = h.split(".")[0] ?? "";
  if (!IR_SUBDOMAIN_LABELS.includes(label as typeof IR_SUBDOMAIN_LABELS[number])) {
    return false;
  }
  return h === p || h.endsWith("." + p) || registrableDomain(h) === registrableDomain(p);
}

function sameInstitutionHost(url: string, pageUrl: string): boolean {
  let parsed: URL;
  let page: URL;
  try {
    parsed = new URL(url);
    page = new URL(pageUrl);
  } catch {
    return false;
  }
  const host = parsed.hostname.toLowerCase().replace(/^www\./, "");
  const pageHost = page.hostname.toLowerCase().replace(/^www\./, "");
  if (!host || !pageHost) return false;
  if (host === pageHost || host.endsWith("." + pageHost) || pageHost.endsWith("." + host)) {
    return true;
  }
  return isIrSubdomain(host, pageHost);
}

function pathLooksLikeIr(path: string): boolean {
  const decoded = decodeURIComponent(path);
  return IR_PATH_RE.test(decoded) || IR_SHORT_PATH_RE.test(decoded);
}

function htmlAnchors(html: string, baseUrl: string): Array<{ url: string; text: string }> {
  const doc = new DOMParser().parseFromString(html, "text/html");
  if (!doc) return [];
  const base = documentBaseUrl(doc, baseUrl);
  const out: Array<{ url: string; text: string }> = [];
  for (const node of doc.querySelectorAll("a[href]")) {
    const el = node as unknown as DomElement;
    const href = (el.getAttribute("href") ?? "").trim();
    if (!href || /^(#|mailto:|tel:|javascript:)/i.test(href)) continue;
    let absolute: string;
    try {
      absolute = new URL(href, base).toString().split("#")[0];
    } catch {
      continue;
    }
    out.push({
      url: absolute,
      text: (el.textContent ?? "").replace(/\s+/g, " ").trim(),
    });
  }
  return out;
}

export function extractIrHubLinks(
  html: string,
  baseUrl: string,
  limit = MAX_IR_HUB_FETCHES,
): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const anchor of htmlAnchors(html, baseUrl)) {
    if (seen.has(anchor.url) || out.length >= limit) continue;
    if (!sameInstitutionHost(anchor.url, baseUrl)) continue;
    let path = "";
    try {
      path = new URL(anchor.url).pathname;
    } catch {
      continue;
    }
    if (IR_SKIP_PATH_RE.test(path)) continue;
    if (!IR_TEXT_RE.test(anchor.text) && !pathLooksLikeIr(path)) continue;
    seen.add(anchor.url);
    out.push(anchor.url);
  }
  return out;
}

export function extractAboutLinks(
  html: string,
  baseUrl: string,
  limit = MAX_ABOUT_FETCHES,
): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  const landing = baseUrl.split("#")[0];
  for (const anchor of htmlAnchors(html, baseUrl)) {
    if (seen.has(anchor.url) || out.length >= limit) continue;
    if (anchor.url === landing) continue;
    if (!sameInstitutionHost(anchor.url, baseUrl)) continue;
    let path = "";
    try {
      path = new URL(anchor.url).pathname;
    } catch {
      continue;
    }
    if (IR_SKIP_PATH_RE.test(path)) continue;
    if (!ABOUT_TEXT_RE.test(anchor.text) && !ABOUT_PATH_RE.test(path)) continue;
    seen.add(anchor.url);
    out.push(anchor.url);
  }
  return out;
}

export function wellKnownIrHubUrls(
  pageUrl: string,
  limit = MAX_IR_HUB_FETCHES,
): string[] {
  let parsed: URL;
  try {
    parsed = new URL(pageUrl);
  } catch {
    return [];
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return [];
  const origin = `${parsed.protocol}//${parsed.host}`;
  const urls: string[] = [];
  for (const path of WELL_KNOWN_IR_HUB_PATHS) {
    if (urls.length >= limit) break;
    urls.push(origin + path);
  }
  return urls;
}

export function irSubdomainHomepages(pageUrl: string): string[] {
  let parsed: URL;
  try {
    parsed = new URL(pageUrl);
  } catch {
    return [];
  }
  const host = parsed.hostname.toLowerCase().replace(/^www\./, "");
  if (!host) return [];
  return IR_SUBDOMAIN_LABELS.map((label) => `https://${label}.${host}/`);
}

function collectIrHubCandidates(
  html: string,
  pageUrl: string,
  aboutPages: Array<{ url: string; html: string }> = [],
): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  const add = (url: string) => {
    if (!url || seen.has(url) || out.length >= MAX_IR_HUB_FETCHES) return;
    if (url.split("#")[0] === pageUrl.split("#")[0]) return;
    seen.add(url);
    out.push(url);
  };
  for (const url of extractIrHubLinks(html, pageUrl)) add(url);
  for (const about of aboutPages) {
    for (const url of extractIrHubLinks(about.html, about.url)) add(url);
  }
  for (const url of wellKnownIrHubUrls(pageUrl)) add(url);
  for (const url of irSubdomainHomepages(pageUrl).slice(0, 2)) add(url);
  return out;
}

async function docsFromHtmlLanding(
  html: string,
  finalUrl: string,
  campus: CampusRule | null,
): Promise<ResolvedCandidate[]> {
  const anchors = extractCdsAnchors(html, finalUrl);
  const docs = anchors.filter((a) => a.kind === "document");
  if (docs.length === 0) return [];
  return pickCandidates(docs, "landing", campus) ?? [];
}

async function findDocsViaIrHubs(
  html: string,
  pageUrl: string,
  campus: CampusRule | null,
  refused: RefusedUrls,
): Promise<ResolvedCandidate[]> {
  const guess = refused.fetcher(fetchText, true);
  const aboutLinks = extractAboutLinks(html, pageUrl).filter((url) => isSafeUrl(url));
  const aboutPages: Array<{ url: string; html: string }> = [];
  for (const aboutUrl of aboutLinks.slice(0, MAX_ABOUT_FETCHES)) {
    if (refused.any) return [];
    const resp = await guess(aboutUrl, SUBPAGE_TIMEOUT_MS);
    if (!resp.ok || !resp.contentType.toLowerCase().includes("text/html")) continue;
    aboutPages.push({ url: resp.finalUrl, html: resp.text });
    const direct = await docsFromHtmlLanding(resp.text, resp.finalUrl, campus);
    if (direct.length > 0) return direct;
  }

  for (const url of collectIrHubCandidates(html, pageUrl, aboutPages)) {
    if (refused.any) return [];
    if (!isSafeUrl(url)) continue;
    const resp = await guess(url, SUBPAGE_TIMEOUT_MS);
    if (!resp.ok || !resp.contentType.toLowerCase().includes("text/html")) continue;
    const picked = await docsFromHtmlLanding(resp.text, resp.finalUrl, campus);
    if (picked.length > 0) return picked;
  }
  return [];
}

async function resolvedOrNoCds(
  hintHtml: string,
  hintUrl: string,
  reason: string,
  probe: ResolveProbeData,
  campus: CampusRule | null,
  refused: RefusedUrls,
): Promise<ResolveResult> {
  const docs = await findDocsViaIrHubs(hintHtml, hintUrl, campus, refused);
  if (docs.length > 0) {
    return { kind: "resolved", docs, probe };
  }
  const inlineDoc = inlineHtmlCandidate(hintHtml, hintUrl, "landing");
  if (inlineDoc) {
    return { kind: "resolved", docs: [inlineDoc], probe };
  }
  return { kind: "no_cds_found", reason, probe };
}

// Top-level resolver. Given a hint URL, returns a ResolveResult discriminated
// union. See the type for the possible kinds. Callers branch on kind:
// resolved → archive every doc in `docs`; upstream_gone → mark removed;
// transient → retry later; http_403 → permanent for this check, the site
// refused us; no_cds_found / unsupported_content → permanent
// failure for human review; blocked_url → permanent (SSRF defense tripped).
//
// ADR 0007 Stage B: `docs` is a non-empty list. Direct-doc hints return
// a single candidate (with cds_year set to the parsed year or the
// UNKNOWN_YEAR_SENTINEL if the filename had no parseable year). Landing
// pages return every CDS-ish document anchor that passes pickCandidates'
// scope rules — which for the common case means one row per historical
// year for schools like Lafayette that expose a long archive on one
// page.
// Merge a direct-file hint with the documents found on the school's page:
// dedupe by URL, then put the preferred file for the hint's own year first.
//
// The hint is a pointer recorded when the school list was built. When the
// page now lists a different file for that year (a revision posted under a
// new name), the archiver stored one and then the other on every run:
// Worcester State 2024-25 flipped between WSU-Common-Data-Set-2024-2025.pdf
// (the hint) and ...-2024-2025-w-2025-AY-Cost.pdf (the page) 25 times, and
// each flip sent the document back for extraction.
//
// Both stay in the list, the preferred one first. archiveOneSchool archives
// one file per year and takes the next candidate for a year only when the
// one before it failed, so the other file is a fallback, not a second write.
// The page is the school's current choice and is preferred, unless it has
// only a section file or a draft for that year while the hint is a clean
// full file.
export function mergeHintWithPageDocs(
  directDoc: ResolvedDocument,
  pageDocs: ResolvedCandidate[],
): ResolvedCandidate[] {
  const directKey = directDoc.url.split("#")[0];
  const byUrl = new Map<string, ResolvedCandidate>();
  byUrl.set(directKey, directDoc);
  for (const d of pageDocs) {
    const key = d.url.split("#")[0];
    if (!byUrl.has(key)) byUrl.set(key, d);
  }
  const merged = Array.from(byUrl.values());
  if (directDoc.cds_year === UNKNOWN_YEAR_SENTINEL) return merged;
  const sameYear = merged.filter((d) =>
    d !== directDoc && d.cds_year === directDoc.cds_year
  );
  if (sameYear.length === 0) return merged;
  const lesser = (d: ResolvedCandidate) => d.is_section_file || d.is_test_artifact;
  const hintPreferred = !lesser(directDoc) && sameYear.every(lesser);
  if (hintPreferred) return merged; // the hint is already first
  return [
    ...sameYear,
    directDoc,
    ...merged.filter((d) => d !== directDoc && !sameYear.includes(d)),
  ];
}

// Campus guard. A multi-campus system lists one file per campus for the same
// year, and the resolver keeps one per year: on 2026-11-24 it filed UMN
// Rochester's `_ro_` PDF as Twin Cities (#706). school_overrides.yaml names, per
// school, the campus tokens in file names that are and are not this campus.
export type CampusRule = { accept: string[]; reject: string[] };

// Whole tokens only ("ro" must not match "rochester"). A file name carrying an
// accept token is this campus's whatever its folder says; otherwise a reject
// token anywhere in the URL or file name rejects it. A file that names no
// campus is kept.
export function namesOtherCampus(url: string, filename: string, rule: CampusRule): boolean {
  const tokens = (text: string) =>
    decodeUrlComponentRepeatedly(text).toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  const name = tokens(filename);
  if (rule.accept.some((t) => name.includes(t))) return false;
  const all = [...tokens(url), ...name];
  return rule.reject.some((t) => all.includes(t));
}

// Drops what pickCandidates never saw (the hint itself, inline HTML, section
// packages), so no path out of the resolver can return another campus's file.
function withoutOtherCampuses(
  result: ResolveResult,
  rule: CampusRule,
  schoolId: string | undefined,
): ResolveResult {
  if (result.kind !== "resolved") return result;
  const rejected: string[] = [];
  const docs = result.docs.filter((doc) => {
    const files = doc.candidate_kind === "section_package" ? doc.parts : [doc];
    const bad = files.filter((f) => namesOtherCampus(f.url, f.filename, rule));
    rejected.push(...bad.map((f) => f.url));
    return bad.length === 0;
  });
  if (rejected.length === 0) return result;
  console.log(JSON.stringify({ event: "other_campus_rejected", school_id: schoolId ?? null, urls: rejected }));
  if (docs.length > 0) return { ...result, docs };
  return {
    kind: "no_cds_found",
    reason: "every candidate names another campus (campus_tokens)",
    probe: result.probe,
  };
}

export async function resolveCdsForSchool(
  hint: string,
  schoolId?: string,
  campusRule?: CampusRule | null, // default: the school's school_overrides.yaml entry
  refused: RefusedUrls = new RefusedUrls(), // the caller's, so downloads honour it too
): Promise<ResolveResult> {
  let campus = campusRule ?? null;
  if (campusRule === undefined && schoolId) {
    try {
      campus = await resolveSchoolCampusRule(schoolId);
    } catch (e) {
      // Nothing is accepted that the campus guard could not check.
      return { kind: "transient", reason: (e as Error).message };
    }
  }
  const found = await resolveHint(hint, schoolId, campus, refused);
  const result = campus ? withoutOtherCampuses(found, campus, schoolId) : found;
  // The search stopped at a refusal, so "nothing found" would claim too much.
  if (result.kind === "no_cds_found" && refused.any) {
    return { ...result, kind: "http_403", reason: `a page answered HTTP 403; ${result.reason}` };
  }
  return result;
}

async function resolveHint(
  hint: string,
  schoolId: string | undefined, // only used to label the subpages_capped log line
  campus: CampusRule | null,
  refused: RefusedUrls,
): Promise<ResolveResult> {
  const fetchLinked = refused.fetcher();
  const fetchFolder = refused.fetcher((url, ms) => fetchTextWithCookies(url, ms, refused));
  if (!isSafeUrl(hint)) {
    return { kind: "blocked_url", reason: "hint URL failed safety check" };
  }

  // Case A: direct document hint. schools.yaml points straight at the
  // file. Archive the document, AND try the directory ancestors to find
  // any sibling years the school also publishes.
  //
  // 63% of schools.yaml hints are direct PDFs (e.g. Boston College points
  // at a specific 2022-23 PDF). Without the parent walk we'd archive only
  // that year and walk past every other year in the same directory. The
  // parent walk is best-effort: if an ancestor 403s (which ends the walk and
  // the well-known probes) or none has CDS anchors, we still return the direct doc (current pre-upgrade behavior).
  const rewrittenHint = rewriteShareUrl(hint);
  if (DOCUMENT_EXT_RE.test(hint) || DOCUMENT_EXT_RE.test(rewrittenHint)) {
    const parsed = new URL(rewrittenHint);
    const filename = decodeURIComponent(
      parsed.pathname.split("/").filter(Boolean).pop() ?? "",
    );
    const year = normalizeYear(rewrittenHint) ?? normalizeYear(filename);
    const directDoc: ResolvedDocument = {
      candidate_kind: "single_document",
      url: rewrittenHint,
      cds_year: year ?? UNKNOWN_YEAR_SENTINEL,
      filename,
      is_section_file: isSectionFile(filename),
      is_test_artifact: TEST_ARTIFACT_RE.test(filename),
      discovered_via: "direct",
    };

    const siblings = await findSiblingDocsFromParents(hint, campus, refused);

    // Well-known-paths fallback. Fires only when the parent walk yielded
    // no siblings, which happens when the hint lives under /wp-content/
    // /uploads/ or /sites/default/files/ (no CDS-like ancestor segments).
    // Probes /common-data-set, /institutional-data/common-data-set, etc.
    // on the hint's host. Spot-check 2026-04-17 confirmed this is how we
    // discover Cornell's 17 years and Brown's 5 years — schools whose
    // hints are stale but whose IR landing pages are alive at conventional
    // URLs.
    const fallback = siblings.length === 0
      ? await findDocsViaWellKnownPaths(hint, campus, refused)
      : [];

    // A hint that names another campus must not take its year from the siblings.
    const pageDocs = [...siblings, ...fallback];
    return {
      kind: "resolved",
      docs: campus && namesOtherCampus(directDoc.url, filename, campus) && pageDocs.length > 0
        ? pageDocs
        : mergeHintWithPageDocs(directDoc, pageDocs),
    };
  }

  const landing = await fetchLinked(hint, LANDING_TIMEOUT_MS);

  // Probe data captured from the landing fetch — used by archive.ts
  // to populate school_hosting_observations. anchorCount is set after
  // anchor extraction below; we initialize to 0 here and refine.
  // Failure paths still surface probe so auth-wall / dead-URL
  // observations are recorded.
  let subpagesDropped = 0;
  const buildProbe = (anchorCount: number): ResolveProbeData => ({
    finalUrl: landing.finalUrl,
    contentType: landing.contentType,
    headers: landing.headers,
    bodyLength: landing.text.length,
    anchorCount,
    ...(subpagesDropped > 0 ? { subpagesDropped } : {}),
  });

  if (!landing.ok) {
    const probe = buildProbe(0);
    if (landing.status === 404 || landing.status === 410) {
      return {
        kind: "upstream_gone",
        status: landing.status,
        reason: `landing HTTP ${landing.status}`,
        probe,
      };
    }
    if (isRefusal(landing)) {
      return { kind: "http_403", reason: "landing HTTP 403 (refused)", probe };
    }
    const statusReason = landing.status === 405
      ? `landing HTTP ${landing.status} — blocked for automated requests (works in a browser)`
      : `landing HTTP ${landing.status}`;
    return {
      kind: "transient",
      reason: landing.error ?? statusReason,
      probe,
    };
  }

  const ct = landing.contentType.toLowerCase();

  // Case B: landing redirected to a supported document MIME directly.
  // Some schools host their CDS behind an opaque download URL that
  // 302s to the PDF. Same year-fallback treatment as Case A.
  const directExt = extensionFromContentType(ct);
  if (directExt) {
    const parsed = new URL(landing.finalUrl);
    const filename = decodeURIComponent(
      parsed.pathname.split("/").filter(Boolean).pop() ?? "",
    );
    const year = normalizeYear(filename) ?? normalizeYear(landing.finalUrl);
    return {
      kind: "resolved",
      docs: [{
        candidate_kind: "single_document",
        url: landing.finalUrl,
        cds_year: year ?? UNKNOWN_YEAR_SENTINEL,
        filename,
        is_section_file: isSectionFile(filename),
        is_test_artifact: TEST_ARTIFACT_RE.test(filename),
        discovered_via: "direct",
      }],
      probe: buildProbe(0),
    };
  }

  if (!ct.includes("text/html")) {
    return {
      kind: "unsupported_content",
      reason: `landing content-type ${landing.contentType || "(none)"}`,
      probe: buildProbe(0),
    };
  }

  // Case C: HTML landing page. Extract every CDS-ish document anchor
  // and let pickCandidates decide how many to return.
  const pageAnchors = extractCdsAnchors(landing.text, landing.finalUrl);
  // A hint that is itself a Drive or SharePoint folder is the operator's own CDS pointer.
  const hintFolder: CdsAnchor[] =
    (parseDriveFolderUrl(hint) || isSharePointFolderUrl(hint))
      ? [{
        url: hint,
        filename: "",
        link_text: "",
        year: null,
        year_source: "unknown",
        kind: "subpage",
        is_section_file: false,
        is_test_artifact: false,
      }]
      : [];
  const folderInput = [...pageAnchors, ...hintFolder];
  const [driveDocs, spDocs] = await Promise.all([
    driveFolderDocuments(folderInput, fetchLinked),
    sharePointFolderDocuments(folderInput, fetchFolder),
  ]);
  const anchors = [...pageAnchors, ...driveDocs, ...spDocs];
  const landingDocs = anchors.filter((a) => a.kind === "document");

  const inlineLandingDoc = inlineHtmlCandidate(landing.text, landing.finalUrl, "landing");

  if (landingDocs.length > 0) {
    const candidates = pickCandidates(landingDocs, "landing", campus);
    if (candidates === null) {
      if (inlineLandingDoc) {
        return {
          kind: "resolved",
          docs: [inlineLandingDoc],
          probe: buildProbe(landingDocs.length),
        };
      }
      return {
        kind: "no_cds_found",
        reason: "landing has multiple CDS-ish docs but none carry a year signal (Stage B limitation)",
        probe: buildProbe(landingDocs.length),
      };
    }
    if (candidates.length > 0) {
      if (
        inlineLandingDoc &&
        inlineLandingDoc.cds_year !== UNKNOWN_YEAR_SENTINEL &&
        !candidates.some((c) => c.cds_year === inlineLandingDoc.cds_year && coversFullYear(c))
      ) {
        candidates.push(inlineLandingDoc);
      }
      // Bounded hybrid check (e.g. Kennesaw State): when landing already has
      // older PDFs, still inspect up to 5 HTML subpages that point to a newer
      // or uncovered recent cycle (year >= 2024-25 or labeled "current").
      const coveredFullYears = new Set(
        candidates
          .filter((c) => coversFullYear(c))
          .map((c) => c.cds_year),
      );
      const hybridSubpages = anchors
        .filter((a) => {
          if (a.kind !== "subpage" || isSharePointFolderUrl(a.url)) return false;
          const subYear = a.year ?? bareFallYear(a.url, a.link_text);
          if (subYear && coveredFullYears.has(subYear)) return false;
          return Boolean(
            (subYear && subYear >= "2024-25") ||
              /\bcurrent\b/i.test(a.link_text),
          );
        })
        .slice(0, MAX_HYBRID_HTML_SUBPAGES);
      if (hybridSubpages.length > 0) {
        const hybridDocs = await Promise.all(
          hybridSubpages.map(async (sub) => {
            const resp = await fetchLinked(sub.url, SUBPAGE_TIMEOUT_MS);
            if (!resp.ok || !resp.contentType.toLowerCase().includes("text/html")) return null;
            return inlineHtmlCandidate(
              resp.text,
              resp.finalUrl,
              "subpage",
              sub.year ?? bareFallYear(sub.url, sub.link_text),
            );
          }),
        );
        for (const hDoc of hybridDocs) {
          if (!hDoc || hDoc.cds_year === UNKNOWN_YEAR_SENTINEL) continue;
          if (!coveredFullYears.has(hDoc.cds_year)) {
            coveredFullYears.add(hDoc.cds_year);
            candidates.push(hDoc);
          }
        }
      }
      return {
        kind: "resolved",
        docs: candidates,
        probe: buildProbe(landingDocs.length),
      };
    }
  }

  // Case D: two-hop fallback. Landing has subpage anchors; follow one
  // hop each and collect document candidates from the child pages.
  const allSubpageAnchors = anchors.filter((a) => a.kind === "subpage" && !isSharePointFolderUrl(a.url));

  // Detect landing-page HTML section trees grouped by (year, directory) — e.g. Auburn's
  // /2025/section-a.php..section-j.php — so we build up to MAX_HTML_SECTION_TREE_YEARS
  // packages directly without burning subpage fetch slots on every section anchor.
  const landingTreeGroups = new Map<string, {
    year: string;
    entries: Array<{ url: string; link_text: string; filename?: string; section: string; is_test_artifact?: boolean }>;
  }>();
  for (const a of allSubpageAnchors) {
    const sec = htmlSectionLetter(a.url, a.link_text);
    const effYear = a.year ?? bareFallYear(a.url, a.link_text);
    const dir = urlDirectoryPrefix(a.url);
    if (!sec || !effYear || !dir) continue;
    const key = `${effYear}\0${dir.origin}${dir.dir}`;
    const existing = landingTreeGroups.get(key) ?? { year: effYear, entries: [] };
    existing.entries.push({
      url: a.url,
      link_text: a.link_text,
      filename: a.filename,
      section: sec,
      is_test_artifact: a.is_test_artifact,
    });
    landingTreeGroups.set(key, existing);
  }
  const landingTreeSectionUrls = new Set<string>();
  const landingTreePackages: ResolvedSectionPackage[] = [];
  const sortedTreeGroups = [...landingTreeGroups.values()].sort((a, b) =>
    b.year.localeCompare(a.year)
  );
  const builtTreeYears = new Set<string>();
  for (const group of sortedTreeGroups) {
    const pkg = buildHtmlSectionPackage(group.entries, group.year, "landing");
    if (!pkg) continue;
    for (const entry of group.entries) landingTreeSectionUrls.add(entry.url);
    if (!builtTreeYears.has(group.year) && builtTreeYears.size < MAX_HTML_SECTION_TREE_YEARS) {
      builtTreeYears.add(group.year);
      landingTreePackages.push(pkg);
    }
  }

  const remainingSubpageAnchors = landingTreeSectionUrls.size > 0
    ? allSubpageAnchors.filter((a) => !landingTreeSectionUrls.has(a.url))
    : allSubpageAnchors;
  const prioritizedSubpages = [...remainingSubpageAnchors].sort((a, b) => {
    const ya = a.year ?? bareFallYear(a.url, a.link_text) ?? "";
    const yb = b.year ?? bareFallYear(b.url, b.link_text) ?? "";
    return yb.localeCompare(ya);
  });
  let bareYearHtmlCount = 0;
  const boundedSubpages = prioritizedSubpages.filter((a) => {
    if (!isBareYearHtmlSubpage(a.url)) return true;
    bareYearHtmlCount += 1;
    return bareYearHtmlCount <= MAX_INLINE_HTML_YEARS;
  });
  const capped = capSubpages(boundedSubpages);
  const subpages = capped.kept;
  subpagesDropped = capped.dropped;
  if (subpagesDropped > 0) {
    console.warn(JSON.stringify({
      event: "subpages_capped",
      school_id: schoolId ?? null,
      url: landing.finalUrl,
      followed: subpages.length,
      dropped: subpagesDropped,
    }));
  }

  if (subpages.length === 0) {
    const mergedLandingOnly = mergeInlineDocs(inlineLandingDoc, landingTreePackages);
    if (mergedLandingOnly.length > 0) {
      return {
        kind: "resolved",
        docs: mergedLandingOnly,
        probe: buildProbe(landingDocs.length),
      };
    }
    return await resolvedOrNoCds(
      landing.text,
      landing.finalUrl,
      "landing parsed, no CDS-ish document anchors and no subpages",
      buildProbe(landingDocs.length),
      campus,
      refused,
    );
  }

  const landingOrigin = (() => {
    try { return new URL(landing.finalUrl).origin; } catch { return ""; }
  })();
  const bareTreeAllowedYears = new Set(
    subpages
      .map((s) => s.year ?? bareFallYear(s.url, s.link_text))
      .filter((y): y is string => Boolean(y))
      .sort((a, b) => b.localeCompare(a))
      .slice(0, MAX_HTML_SECTION_TREE_YEARS),
  );

  const allSubDocs: CdsAnchor[] = [];
  const subInlineDocs: ResolvedCandidate[] = [...landingTreePackages];
  const landingSectionFetched: Array<{
    url: string;
    link_text: string;
    filename: string;
    section: string;
    year: string | null;
    html: string;
  }> = [];
  const subResults = await Promise.all(
    subpages.map(async (sub) => {
      const resp = await fetchLinked(sub.url, SUBPAGE_TIMEOUT_MS);
      if (!resp.ok) return [] as CdsAnchor[];
      const subCt = resp.contentType.toLowerCase();
      const subExt = extensionFromContentType(subCt);
      if (subExt) {
        const parsed = new URL(resp.finalUrl);
        const filename = decodeURIComponent(
          parsed.pathname.split("/").filter(Boolean).pop() ?? "",
        );
        const year = normalizeYear(filename) ?? sub.year;
        return [{
          url: resp.finalUrl,
          filename,
          link_text: sub.link_text,
          year,
          year_source: (year ? "filename" : "unknown") as YearSource,
          kind: "document" as AnchorKind,
          is_section_file: isSectionFile(filename),
          is_test_artifact: TEST_ARTIFACT_RE.test(filename),
        }];
      }
      // Non-HTML response with an unrecognized content-type (e.g.
      // application/octet-stream from Google Drive direct-download, or
      // a bare 200 from a CGI endpoint). Inherit the parent subpage's
      // year if it had one and let downloadWithCaps do magic-byte
      // sniffing on the actual bytes.
      if (!subCt.includes("text/html")) {
        if (!sub.year) return [];
        const parsed = new URL(resp.finalUrl);
        const filename = decodeURIComponent(
          parsed.pathname.split("/").filter(Boolean).pop() ?? "",
        );
        return [{
          url: resp.finalUrl,
          filename,
          link_text: sub.link_text,
          year: sub.year,
          year_source: sub.year_source,
          kind: "document" as AnchorKind,
          is_section_file: isSectionFile(filename),
          is_test_artifact: TEST_ARTIFACT_RE.test(filename),
        }];
      }
      const subAnchors = extractCdsAnchors(resp.text, resp.finalUrl);
      const [subDriveDocs, subSpDocs] = await Promise.all([
        driveFolderDocuments(subAnchors, fetchLinked),
        sharePointFolderDocuments(subAnchors, fetchFolder),
      ]);
      const docs = [
        ...extractSubpageDocuments(resp.text, resp.finalUrl, sub),
        ...subDriveDocs,
        ...subSpDocs,
      ];
      if (docs.length === 0) {
        const subEffectiveYear = sub.year ?? bareFallYear(sub.url, sub.link_text);
        const directSection = htmlSectionLetter(resp.finalUrl, sub.link_text);
        // Check child links for a 2-hop HTML section tree sharing sub's directory
        // (e.g. Auburn /2025/section-a.php -> section-b..j, Willamette by-year/2022/).
        const dirPrefix = urlDirectoryPrefix(resp.finalUrl);
        const siblingSections: Array<{ url: string; link_text: string; filename?: string; section: string; is_test_artifact?: boolean }> = [];
        if (directSection) {
          siblingSections.push({
            url: resp.finalUrl,
            link_text: sub.link_text,
            section: directSection,
          });
        }
        if (dirPrefix && (!subEffectiveYear || bareTreeAllowedYears.has(subEffectiveYear))) {
          for (const a of subAnchors) {
            if (a.kind !== "subpage") continue;
            try {
              const u = new URL(a.url);
              if (u.origin !== dirPrefix.origin || !u.pathname.startsWith(dirPrefix.dir)) continue;
            } catch { continue; }
            const sec = htmlSectionLetter(a.url, a.link_text);
            if (sec) siblingSections.push({ url: a.url, link_text: a.link_text, filename: a.filename, section: sec, is_test_artifact: a.is_test_artifact });
          }
        }
        const treePkg = subEffectiveYear
          ? buildHtmlSectionPackage(siblingSections, subEffectiveYear, "subpage")
          : null;
        if (treePkg) {
          subInlineDocs.push(treePkg);
        } else if (directSection && sub.url.startsWith(landingOrigin)) {
          landingSectionFetched.push({
            url: resp.finalUrl,
            link_text: sub.link_text,
            filename: sub.filename,
            section: directSection,
            year: sub.year,
            html: resp.text,
          });
        } else {
          const subInline = inlineHtmlCandidate(resp.text, resp.finalUrl, "subpage", subEffectiveYear);
          if (subInline) subInlineDocs.push(subInline);
        }
      }
      return docs;
    }),
  );

  for (const docs of subResults) allSubDocs.push(...docs);

  // 1-hop landing HTML section tree (e.g. UCNJ linking A..J directly from landing).
  if (landingSectionFetched.length >= 2) {
    const byTreeYear = new Map<string, typeof landingSectionFetched>();
    const unyearSections: typeof landingSectionFetched = [];
    for (const item of landingSectionFetched) {
      if (item.year) {
        byTreeYear.set(item.year, [...(byTreeYear.get(item.year) ?? []), item]);
      } else {
        unyearSections.push(item);
      }
    }
    if (unyearSections.length >= 2) {
      const cItem = unyearSections.find((item) => item.section === "C");
      const inferredYear = cItem
        ? (extractInlineHtmlCdsYear(cItem.html, cItem.url) ?? UNKNOWN_YEAR_SENTINEL)
        : UNKNOWN_YEAR_SENTINEL;
      if (inferredYear !== UNKNOWN_YEAR_SENTINEL) {
        byTreeYear.set(inferredYear, [...(byTreeYear.get(inferredYear) ?? []), ...unyearSections]);
      }
    }
    for (const [pkgYear, items] of byTreeYear) {
      const pkg = buildHtmlSectionPackage(items, pkgYear, "subpage");
      if (pkg) subInlineDocs.push(pkg);
    }
  }

  if (allSubDocs.length === 0) {
    const mergedInline = mergeInlineDocs(inlineLandingDoc, subInlineDocs);
    if (mergedInline.length > 0) {
      return { kind: "resolved", docs: mergedInline, probe: buildProbe(landingDocs.length) };
    }
    return await resolvedOrNoCds(
      landing.text,
      landing.finalUrl,
      "two-hop walk found no document anchors",
      buildProbe(landingDocs.length),
      campus,
      refused,
    );
  }

  const subCandidates = pickCandidates(allSubDocs, "subpage", campus);
  if (subCandidates === null) {
    const mergedInline = mergeInlineDocs(inlineLandingDoc, subInlineDocs);
    if (mergedInline.length > 0) {
      return { kind: "resolved", docs: mergedInline, probe: buildProbe(landingDocs.length) };
    }
    return {
      kind: "no_cds_found",
      reason: "two-hop walk found multiple CDS-ish docs but none carry a year signal (Stage B limitation)",
      probe: buildProbe(landingDocs.length),
    };
  }
  if (subCandidates.length === 0) {
    const mergedInline = mergeInlineDocs(inlineLandingDoc, subInlineDocs);
    if (mergedInline.length > 0) {
      return { kind: "resolved", docs: mergedInline, probe: buildProbe(landingDocs.length) };
    }
    return await resolvedOrNoCds(
      landing.text,
      landing.finalUrl,
      "two-hop walk found no qualifying document candidates",
      buildProbe(landingDocs.length),
      campus,
      refused,
    );
  }
  for (const subInline of subInlineDocs) {
    if (
      subInline.cds_year !== UNKNOWN_YEAR_SENTINEL &&
      !subCandidates.some((c) => c.cds_year === subInline.cds_year && coversFullYear(c))
    ) {
      subCandidates.push(subInline);
    }
  }
  if (
    inlineLandingDoc &&
    inlineLandingDoc.cds_year !== UNKNOWN_YEAR_SENTINEL &&
    !subCandidates.some((c) => c.cds_year === inlineLandingDoc.cds_year && coversFullYear(c))
  ) {
    subCandidates.push(inlineLandingDoc);
  }
  return {
    kind: "resolved",
    docs: subCandidates,
    probe: buildProbe(landingDocs.length),
  };
}
