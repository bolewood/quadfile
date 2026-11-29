import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { ImageResponse } from "next/og";
import { APEX_HOST, SITE_NAME } from "@/lib/site";

// The site's default share card, drawn on the layout of the identity package's card: the lockup,
// the promise, the three sources and the domain, on white under an 8 px forest band.
// Libre Caslon Text and JetBrains Mono are static TTFs because the renderer cannot read WOFF2.

const HEADLINE = "Straight from the source.";
const LINE = "Every figure sourced and dated.";
const SOURCES = "Common Data Set · IPEDS · College Scorecard";

export const alt = `${SITE_NAME}: ${HEADLINE} ${LINE}`;
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

const INK = "#1c1e1b";
const INK_2 = "#3a3b37";
const INK_3 = "#65645d";
const FOREST = "#3f5b3a";
const RULE = "#ded6c3";

// Lockup viewBox is 9698 × 1976; at 100 px tall it is 491 px wide.
const LOCKUP_HEIGHT = 100;
const LOCKUP_WIDTH = Math.round((LOCKUP_HEIGHT * 9698) / 1976);

export default async function Image() {
  const root = process.cwd();
  const [caslon, mono, lockup] = await Promise.all([
    readFile(join(root, "src/app/fonts/LibreCaslonText-Regular.ttf")),
    readFile(join(root, "src/app/fonts/JetBrainsMono-Regular.ttf")),
    readFile(join(root, "public/brand/quadfile-lockup-ink.svg"), "base64"),
  ]);

  return new ImageResponse(
    (
      <div
        style={{
          width: "100%",
          height: "100%",
          display: "flex",
          flexDirection: "column",
          background: "#ffffff",
          borderTop: `8px solid ${FOREST}`,
          padding: "104px 80px 0",
          fontFamily: "Libre Caslon Text",
          color: INK,
        }}
      >
        <img
          src={`data:image/svg+xml;base64,${lockup}`}
          alt=""
          width={LOCKUP_WIDTH}
          height={LOCKUP_HEIGHT}
        />
        <div style={{ display: "flex", fontSize: 56, lineHeight: 1.15, marginTop: 108 }}>
          {HEADLINE}
        </div>
        <div style={{ display: "flex", fontSize: 32, lineHeight: 1.3, color: INK_2, marginTop: 12 }}>
          {LINE}
        </div>
        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            marginTop: "auto",
            marginBottom: 62,
            paddingTop: 26,
            borderTop: `1px solid ${RULE}`,
            fontFamily: "JetBrains Mono",
            fontSize: 20,
            color: INK_3,
          }}
        >
          <span>{SOURCES}</span>
          <span>{APEX_HOST}</span>
        </div>
      </div>
    ),
    {
      ...size,
      fonts: [
        { name: "Libre Caslon Text", data: caslon, weight: 400, style: "normal" },
        { name: "JetBrains Mono", data: mono, weight: 400, style: "normal" },
      ],
    },
  );
}
