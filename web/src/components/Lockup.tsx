// The Quadfile lockup: the lantern beside the word "Quadfile", as delivered in public/brand/.
// The word is outlined in the SVG, so no font loads for it. The site has no dark theme (the page
// stays paper), so the ink files are right in both colour schemes. Rules: web/DESIGN_SYSTEM.md.

export const LOCKUP_SRC = {
  full: "/brand/quadfile-lockup-ink.svg",
  // Wider gap between lantern and word, for wordmarks set below 32 px.
  compact: "/brand/quadfile-lockup-compact-ink.svg",
} as const;

// viewBox width and height of each file, for the aspect ratio.
const VIEWBOX = { full: [9698, 1976], compact: [9818, 1976] } as const;

function widthAt(variant: keyof typeof VIEWBOX, height: number): number {
  const [w, h] = VIEWBOX[variant];
  return Math.round((height * w) / h);
}

// Header sizes. The full lockup needs a wordmark of 32 px or more (about 32 px tall);
// phones get the compact lockup at 24 px tall.
export const HEADER_LOCKUP = {
  full: { height: 32, width: widthAt("full", 32) },
  compact: { height: 24, width: widthAt("compact", 24) },
  // Must match the .cd-header-lockup height switch in tokens.css (the nav-row wrap breakpoint).
  phoneQuery: "(max-width: 820px)",
} as const;

export function Lockup({
  variant = "full",
  height,
}: {
  variant?: keyof typeof LOCKUP_SRC;
  height: number;
}) {
  return (
    <img
      src={LOCKUP_SRC[variant]}
      alt="Quadfile"
      width={widthAt(variant, height)}
      height={height}
      style={{ display: "block", height, width: "auto" }}
    />
  );
}

// Full lockup at desktop widths, compact lockup on phones: one img, so one accessible name.
export function HeaderLockup() {
  const { full, compact, phoneQuery } = HEADER_LOCKUP;
  return (
    <picture>
      <source
        media={phoneQuery}
        srcSet={LOCKUP_SRC.compact}
        width={compact.width}
        height={compact.height}
      />
      <img
        className="cd-header-lockup"
        src={LOCKUP_SRC.full}
        alt="Quadfile"
        width={full.width}
        height={full.height}
      />
    </picture>
  );
}
