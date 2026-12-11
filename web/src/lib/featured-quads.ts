/**
 * Curated open-licensed campus quad photographs (Wikimedia Commons: Public
 * Domain, CC0, CC BY, or CC BY-SA). Keyed by canonical `school_id` slug so the
 * same registry powers both the homepage's daily "Quad of the day" and
 * individual school pages as coverage expands across U.S. colleges.
 */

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
  commonsUrl: string;
};

// Ordered to interleave public flagships, HBCUs, liberal arts colleges, and
// research universities rather than clustering top-20 elites together.
export const FEATURED_QUADS: readonly FeaturedQuad[] = [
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
    commonsUrl: "https://commons.wikimedia.org/wiki/File:Memorial_Church_in_Harvard_Yard.jpg",
  },
];

const QUAD_BY_SLUG = new Map<string, FeaturedQuad>(
  FEATURED_QUADS.map((q) => [q.schoolSlug, q]),
);

/** Deterministic UTC day-index selector so SSR and ISR pick one stable quad per day. */
export function pickDailyQuad(date: Date = new Date()): FeaturedQuad {
  const utcDay = Math.floor(
    Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()) / 86_400_000,
  );
  // Offset so day-1 launch opens on UNC Polk Place rather than an arbitrary mid-list index.
  const idx = ((utcDay - 20798) % FEATURED_QUADS.length + FEATURED_QUADS.length) % FEATURED_QUADS.length;
  return FEATURED_QUADS[idx];
}

export function quadForSchool(schoolSlug: string): FeaturedQuad | null {
  return QUAD_BY_SLUG.get(schoolSlug) ?? null;
}
