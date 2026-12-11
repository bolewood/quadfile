/**
 * Curated open-licensed campus quad photographs (Wikimedia Commons: Public
 * Domain, CC0, CC BY, or CC BY-SA). Keyed by canonical `school_id` slug so the
 * same registry powers both the homepage's daily "Quad of the day" and
 * individual school pages.
 *
 * Two sources:
 * - STARTER_QUADS: the first eleven, served from `public/` (hand-picked).
 * - data/campus-quads.json (web copy: src/data/): the attribution manifest written by
 *   tools/quads/upload_quads.py for photos in the public `campus-photos`
 *   Storage bucket. URLs are built from the Supabase Storage origin
 *   (campusPhotoUrl), never from the display API host.
 */

// Byte-identical copy of data/campus-quads.json (Next cannot import outside
// web/); upload_quads.py writes both and featured-quads.test.ts compares them.
import campusQuadsManifest from "@/data/campus-quads.json";
import { campusPhotoUrl } from "./format";

export type FeaturedQuad = {
  /** Canonical Quadfile `school_id` slug (links to `/schools/${schoolSlug}`). */
  schoolSlug: string;
  schoolName: string;
  placeName: string;
  location: string;
  webpSrc: string;
  jpgSrc: string;
  width: number;
  height: number;
  alt: string;
  author: string;
  license: string;
  /** License deed (Creative Commons); null for Public Domain. */
  licenseUrl: string | null;
  commonsUrl: string;
};

const CC_BY_SA_4 = "https://creativecommons.org/licenses/by-sa/4.0/";
const CC_BY_SA_3 = "https://creativecommons.org/licenses/by-sa/3.0/";
const CC_BY_SA_2 = "https://creativecommons.org/licenses/by-sa/2.0/";
const CC_BY_4 = "https://creativecommons.org/licenses/by/4.0/";
const CC_BY_3 = "https://creativecommons.org/licenses/by/3.0/";
const CC_BY_2 = "https://creativecommons.org/licenses/by/2.0/";

// Ordered to interleave public flagships, HBCUs, liberal arts colleges, and
// research universities rather than clustering top-20 elites together.
export const STARTER_QUADS: readonly FeaturedQuad[] = [
  {
    schoolSlug: "unc",
    schoolName: "University of North Carolina at Chapel Hill",
    placeName: "Polk Place",
    location: "Chapel Hill, NC",
    webpSrc: "/quads/unc-polk-place.webp",
    jpgSrc: "/quads/unc-polk-place.jpg",
    width: 960,
    height: 640,
    alt: "Brick walkways crossing the shaded green lawn of Polk Place toward sunlit Wilson Library at the University of North Carolina at Chapel Hill.",
    author: "Ildar Sagdejev",
    license: "CC BY-SA 4.0",
    licenseUrl: CC_BY_SA_4,
    commonsUrl: "https://commons.wikimedia.org/wiki/File:2008-07-21_Polk_Place_from_South_Building_entrance.jpg",
  },
  {
    schoolSlug: "morehouse-college",
    schoolName: "Morehouse College",
    placeName: "Graves Hall and the lawn",
    location: "Atlanta, GA",
    webpSrc: "/quads/morehouse-graves-hall.webp",
    jpgSrc: "/quads/morehouse-graves-hall.jpg",
    width: 960,
    height: 640,
    alt: "Red-brick Samuel T. Graves Hall framed by green magnolia trees across an open campus lawn at Morehouse College.",
    author: "Marc Merlin",
    license: "CC BY-SA 4.0",
    licenseUrl: CC_BY_SA_4,
    commonsUrl: "https://commons.wikimedia.org/wiki/File:Samuel_T._Graves_Hall_at_Morehouse_College,_June_2015.jpg",
  },
  {
    schoolSlug: "purdue",
    schoolName: "Purdue University",
    placeName: "Cary Quadrangle",
    location: "West Lafayette, IN",
    webpSrc: "/quads/purdue-cary-quad.webp",
    jpgSrc: "/quads/purdue-cary-quad.jpg",
    width: 960,
    height: 640,
    alt: "Brick Collegiate Gothic towers and manicured courtyard lawns of Cary Quadrangle at Purdue University in warm late-afternoon light.",
    author: "Julian Herzog",
    license: "CC BY 4.0",
    licenseUrl: CC_BY_4,
    commonsUrl: "https://commons.wikimedia.org/wiki/File:Cary_Quad_Purdue_University_2016_03.jpg",
  },
  {
    schoolSlug: "swarthmore",
    schoolName: "Swarthmore College",
    placeName: "Magill Walk and Parrish Hall",
    location: "Swarthmore, PA",
    webpSrc: "/quads/swarthmore-parrish-hall.webp",
    jpgSrc: "/quads/swarthmore-parrish-hall.jpg",
    width: 960,
    height: 640,
    alt: "Leaf-strewn stone steps and twin lampposts leading through autumn oaks up to Parrish Hall at Swarthmore College.",
    author: "Kungming2",
    license: "CC BY 3.0",
    licenseUrl: CC_BY_3,
    commonsUrl: "https://commons.wikimedia.org/wiki/File:Swarthmore_Parrish_Hall.jpg",
  },
  {
    schoolSlug: "william-and-mary",
    schoolName: "William & Mary",
    placeName: "Sunken Garden and the Wren Building",
    location: "Williamsburg, VA",
    webpSrc: "/quads/william-and-mary-sunken-garden.webp",
    jpgSrc: "/quads/william-and-mary-sunken-garden.jpg",
    width: 960,
    height: 640,
    alt: "A brick path and glowing lamppost leading across the Sunken Garden toward the historic Wren Building at William & Mary at dusk.",
    author: "Smash the Iron Cage",
    license: "CC BY-SA 4.0",
    licenseUrl: CC_BY_SA_4,
    commonsUrl: "https://commons.wikimedia.org/wiki/File:Wren_Building_from_Sunken_Garden.jpg",
  },
  {
    schoolSlug: "howard-university",
    schoolName: "Howard University",
    placeName: "Founders Library and The Yard",
    location: "Washington, DC",
    webpSrc: "/quads/howard-founders-library.webp",
    jpgSrc: "/quads/howard-founders-library.jpg",
    width: 960,
    height: 640,
    alt: "Georgian red-brick Founders Library and its white clocktower rising above green trees on The Yard at Howard University.",
    author: "Derek E. Morton",
    license: "CC BY-SA 4.0",
    licenseUrl: CC_BY_SA_4,
    commonsUrl: "https://commons.wikimedia.org/wiki/File:Howard_University_Washington_DC_-_Founders_Library.jpg",
  },
  {
    schoolSlug: "goshen-college",
    schoolName: "Goshen College",
    placeName: "The campus gate and quad",
    location: "Goshen, IN",
    webpSrc: "/about/goshen-college-gate.webp",
    jpgSrc: "/about/goshen-college-gate.jpg",
    width: 1200,
    height: 800,
    alt: "The stone pillars and wrought-iron Goshen College gate framed by green trees, looking down a walkway onto the open grass quad.",
    author: "Wikimedia Commons",
    license: "Public Domain",
    licenseUrl: null,
    commonsUrl: "https://commons.wikimedia.org/wiki/File:Goshen_College_Gate_Today.JPG",
  },
  {
    schoolSlug: "uva",
    schoolName: "University of Virginia",
    placeName: "The Lawn",
    location: "Charlottesville, VA",
    webpSrc: "/quads/uva-the-lawn.webp",
    jpgSrc: "/quads/uva-the-lawn.jpg",
    width: 960,
    height: 640,
    alt: "View past the Rotunda's stone balustrade across the emerald grass Lawn and white colonnades at the University of Virginia.",
    author: "Bestbudbrian",
    license: "CC BY-SA 3.0",
    licenseUrl: CC_BY_SA_3,
    commonsUrl: "https://commons.wikimedia.org/wiki/File:Rotunda_balustrade_and_Academical_Village_Green.jpg",
  },
  {
    schoolSlug: "stanford",
    schoolName: "Stanford University",
    placeName: "Main Quad",
    location: "Stanford, CA",
    webpSrc: "/quads/stanford-main-quad.webp",
    jpgSrc: "/quads/stanford-main-quad.jpg",
    width: 960,
    height: 640,
    alt: "Warm sandstone arches and red-tile roofs of the Main Quad looking over a green lawn at Stanford University.",
    author: "King of Hearts",
    license: "CC BY-SA 3.0",
    licenseUrl: CC_BY_SA_3,
    commonsUrl: "https://commons.wikimedia.org/wiki/File:Stanford_University_Main_Quad_May_2011_002.jpg",
  },
  {
    schoolSlug: "princeton",
    schoolName: "Princeton University",
    placeName: "Cannon Green and Nassau Hall",
    location: "Princeton, NJ",
    webpSrc: "/quads/princeton-cannon-green.webp",
    jpgSrc: "/quads/princeton-cannon-green.jpg",
    width: 960,
    height: 640,
    alt: "Ivy-covered sandstone Nassau Hall and its cupola framed by trees across Cannon Green at Princeton University.",
    author: "Ken Lund",
    license: "CC BY-SA 2.0",
    licenseUrl: CC_BY_SA_2,
    commonsUrl: "https://commons.wikimedia.org/wiki/File:Cannon_Green_and_Nassau_Hall,_Princeton_University.jpg",
  },
  {
    schoolSlug: "harvard",
    schoolName: "Harvard University",
    placeName: "Harvard Yard",
    location: "Cambridge, MA",
    webpSrc: "/quads/harvard-yard.webp",
    jpgSrc: "/quads/harvard-yard.jpg",
    width: 960,
    height: 640,
    alt: "A stone path winding beneath tall trees across the green lawns of Harvard Yard toward Memorial Church.",
    author: "Chris Rycroft",
    license: "CC BY 2.0",
    licenseUrl: CC_BY_2,
    commonsUrl: "https://commons.wikimedia.org/wiki/File:Memorial_Church_in_Harvard_Yard.jpg",
  },
];

/** One row of data/campus-quads.json (fields the site reads). */
export type CampusQuadManifestRow = {
  school_id: string;
  school_name: string;
  place_name: string;
  location: string;
  alt: string;
  author: string;
  license: string;
  license_url: string;
  commons_url: string;
  webp_path: string;
  jpg_path: string;
  homepage_eligible: boolean;
};

/** The pipeline renders every bucket photo at 960×640 (tools/quads/). */
const MANIFEST_WIDTH = 960;
const MANIFEST_HEIGHT = 640;

export function quadFromManifestRow(row: CampusQuadManifestRow): FeaturedQuad {
  return {
    schoolSlug: row.school_id,
    schoolName: row.school_name,
    placeName: row.place_name,
    location: row.location,
    webpSrc: campusPhotoUrl(row.webp_path),
    jpgSrc: campusPhotoUrl(row.jpg_path),
    width: MANIFEST_WIDTH,
    height: MANIFEST_HEIGHT,
    alt: row.alt,
    author: row.author,
    license: row.license,
    licenseUrl: row.license_url ? row.license_url : null,
    commonsUrl: row.commons_url,
  };
}

const MANIFEST_ROWS: readonly CampusQuadManifestRow[] = campusQuadsManifest.photos;
const STARTER_SLUGS = new Set(STARTER_QUADS.map((q) => q.schoolSlug));
// Starter set wins when a slug is in both.
const MANIFEST_ROWS_NEW = MANIFEST_ROWS.filter((row) => !STARTER_SLUGS.has(row.school_id));

/** Every school with a photo: starters plus the manifest (school pages). */
export const ALL_QUADS: readonly FeaturedQuad[] = [
  ...STARTER_QUADS,
  ...MANIFEST_ROWS_NEW.map(quadFromManifestRow),
];

// ── Homepage rotation order ─────────────────────────────────────────────────

const CENSUS_REGION: Record<string, "northeast" | "midwest" | "south" | "west"> = {};
for (const st of ["CT", "ME", "MA", "NH", "RI", "VT", "NJ", "NY", "PA"]) CENSUS_REGION[st] = "northeast";
for (const st of ["IL", "IN", "MI", "OH", "WI", "IA", "KS", "MN", "MO", "NE", "ND", "SD"]) CENSUS_REGION[st] = "midwest";
for (const st of ["DE", "DC", "FL", "GA", "MD", "NC", "SC", "VA", "WV", "AL", "KY", "MS", "TN", "AR", "LA", "OK", "TX"]) CENSUS_REGION[st] = "south";
for (const st of ["AZ", "CO", "ID", "MT", "NV", "NM", "UT", "WY", "AK", "CA", "HI", "OR", "WA"]) CENSUS_REGION[st] = "west";
const REGION_ORDER = ["west", "midwest", "south", "northeast", "other"] as const;

function stateOf(location: string): string {
  return location.split(",").pop()?.trim().toUpperCase() ?? "";
}

function regionOf(location: string): (typeof REGION_ORDER)[number] {
  return CENSUS_REGION[stateOf(location)] ?? "other";
}

/** FNV-1a: a stable, build-independent shuffle key. */
function stableHash(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h;
}

/**
 * Interleave across census regions and states so consecutive days show
 * different parts of the country and never repeat the same state back to back.
 */
export function interleaveByRegion(quads: readonly FeaturedQuad[]): FeaturedQuad[] {
  const byRegion = new Map<string, FeaturedQuad[]>(REGION_ORDER.map((r) => [r, []]));
  for (const q of quads) byRegion.get(regionOf(q.location))!.push(q);
  for (const list of byRegion.values()) {
    list.sort((a, b) => stableHash(a.schoolSlug) - stableHash(b.schoolSlug) || a.schoolSlug.localeCompare(b.schoolSlug));
  }
  const out: FeaturedQuad[] = [];
  let prevRegion = "";
  let prevState = "";
  while (out.length < quads.length) {
    const nonEmpty = REGION_ORDER.filter((r) => byRegion.get(r)!.length > 0);
    // Prefer a different region from yesterday, picking the largest remaining
    // region so one big region never dumps a same-region tail at the end.
    const candidates = nonEmpty.filter((r) => r !== prevRegion);
    const pool = candidates.length > 0 ? candidates : nonEmpty;
    pool.sort((a, b) => byRegion.get(b)!.length - byRegion.get(a)!.length);
    const chosenRegion = pool[0];
    const list = byRegion.get(chosenRegion)!;
    // Within the chosen region, prefer an entry from a different state than yesterday.
    const idx = list.findIndex((q) => stateOf(q.location) !== prevState);
    const [picked] = list.splice(idx >= 0 ? idx : 0, 1);
    out.push(picked);
    prevRegion = chosenRegion;
    prevState = stateOf(picked.location);
  }
  return out;
}

function alternate(first: readonly FeaturedQuad[], second: readonly FeaturedQuad[]): FeaturedQuad[] {
  const out: FeaturedQuad[] = [];
  for (let i = 0; i < Math.max(first.length, second.length); i++) {
    if (i < first.length) out.push(first[i]);
    if (i < second.length) out.push(second[i]);
  }
  return out;
}

/**
 * Homepage "Quad of the day" rotation: the starters (UNC first, so the launch
 * offset below still opens on Polk Place) alternating with homepage-eligible
 * manifest photos, which are themselves interleaved by region.
 */
export const HOMEPAGE_QUADS: readonly FeaturedQuad[] = alternate(
  STARTER_QUADS,
  interleaveByRegion(
    MANIFEST_ROWS_NEW.filter((row) => row.homepage_eligible).map(quadFromManifestRow),
  ),
);

/** Kept for existing callers: the homepage rotation. */
export const FEATURED_QUADS: readonly FeaturedQuad[] = HOMEPAGE_QUADS;

const QUAD_BY_SLUG = new Map<string, FeaturedQuad>(ALL_QUADS.map((q) => [q.schoolSlug, q]));

/** Deterministic UTC day-index selector so SSR and ISR pick one stable quad per day. */
export function pickDailyQuad(date: Date = new Date()): FeaturedQuad {
  const utcDay = Math.floor(
    Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()) / 86_400_000,
  );
  const n = HOMEPAGE_QUADS.length;
  // Offset so day-1 launch opened on UNC Polk Place rather than an arbitrary mid-list index.
  const idx = (((utcDay - 20798) % n) + n) % n;
  return HOMEPAGE_QUADS[idx];
}

/**
 * The author to print after "Photo:", or null when the record names only the
 * hosting site ("Wikimedia Commons"), which the credit already links.
 */
export function creditedAuthor(quad: FeaturedQuad): string | null {
  const author = quad.author.trim();
  return author && author.toLowerCase() !== "wikimedia commons" ? author : null;
}

/** The photo for any school in the starter set or the manifest, else null. */
export function quadForSchool(schoolSlug: string): FeaturedQuad | null {
  return QUAD_BY_SLUG.get(schoolSlug) ?? null;
}
