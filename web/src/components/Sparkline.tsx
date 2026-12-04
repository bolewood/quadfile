// Tiny inline sparkline. Designed to sit baseline-aligned next to numbers.
//
// `data` draws one unbroken line. `segments` draws each run as its own
// `M ... L ...` subpath, placed on a shared x axis by `x` (the year), so a
// missing year or a source switch is never bridged by a line.

const PAD = 1.5;

export type SparklinePoint = { x: number; y: number };

/** One subpath per segment, on an x axis spanning every segment, plus the last point drawn. */
export function sparklinePaths(
  segments: readonly (readonly SparklinePoint[])[],
  w: number,
  h: number,
): { paths: string[]; last: SparklinePoint | null } {
  const points = segments.flat().filter((p) => Number.isFinite(p.x) && Number.isFinite(p.y));
  if (points.length === 0) return { paths: [], last: null };
  const xs = points.map((p) => p.x);
  const ys = points.map((p) => p.y);
  const [xMin, xMax, yMin, yMax] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const nx = (x: number) => (xMax === xMin ? w / 2 : PAD + ((x - xMin) / (xMax - xMin)) * (w - PAD * 2));
  const ny = (y: number) => (yMax === yMin ? h / 2 : PAD + (1 - (y - yMin) / (yMax - yMin)) * (h - PAD * 2));
  const paths: string[] = [];
  let last: SparklinePoint | null = null;
  let lastX = -Infinity;
  for (const segment of segments) {
    const run = segment.filter((p) => Number.isFinite(p.x) && Number.isFinite(p.y));
    if (run.length === 0) continue;
    paths.push(`M${run.map((p) => `${nx(p.x).toFixed(2)},${ny(p.y).toFixed(2)}`).join(" L ")}`);
    const end = run[run.length - 1];
    if (end.x >= lastX) {
      lastX = end.x;
      last = { x: nx(end.x), y: ny(end.y) };
    }
  }
  return { paths, last };
}

export function Sparkline({
  data = [],
  segments,
  w = 48,
  h = 14,
  color = "var(--forest)",
  dot = true,
  area = true,
}: {
  data?: number[];
  /** Separate runs placed by x; takes precedence over `data`. No area fill is drawn. */
  segments?: SparklinePoint[][];
  w?: number;
  h?: number;
  color?: string;
  dot?: boolean;
  area?: boolean;
}) {
  const svgStyle = { verticalAlign: "baseline", display: "inline-block", marginLeft: 6 } as const;
  if (segments) {
    const { paths, last } = sparklinePaths(segments, w, h);
    if (paths.length === 0) return null;
    return (
      <svg width={w} height={h} viewBox={`0 0 ${w} ${h}`} style={svgStyle} aria-hidden="true">
        {paths.map((d) => {
          const [cx, cy] = d.slice(1).split(",").map(Number);
          // A one-point run is drawn as a dot so an isolated year still shows,
          // unless it is the last point, which gets the larger end dot below.
          if (!d.includes(" L ") && dot && last && Math.abs(cx - last.x) < 0.01 && Math.abs(cy - last.y) < 0.01) return null;
          return d.includes(" L ") ? (
            <path
              key={d}
              d={d}
              stroke={color}
              strokeWidth="1.25"
              fill="none"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          ) : (
            <circle key={d} cx={cx} cy={cy} r="1.1" fill={color} />
          );
        })}
        {dot && last && <circle cx={last.x} cy={last.y} r="1.6" fill={color} />}
      </svg>
    );
  }
  if (!data.length) return null;
  const min = Math.min(...data);
  const max = Math.max(...data);
  const pad = PAD;
  const nx = (i: number) => pad + (i / (data.length - 1)) * (w - pad * 2);
  const ny = (v: number) => {
    if (max === min) return h / 2;
    return pad + (1 - (v - min) / (max - min)) * (h - pad * 2);
  };
  const pts = data.map((v, i) => `${nx(i).toFixed(2)},${ny(v).toFixed(2)}`);
  const d = "M" + pts.join(" L ");
  const areaD = `${d} L ${nx(data.length - 1).toFixed(2)},${h} L ${nx(0).toFixed(2)},${h} Z`;
  const lx = nx(data.length - 1);
  const ly = ny(data[data.length - 1]);
  return (
    <svg width={w} height={h} viewBox={`0 0 ${w} ${h}`} style={svgStyle} aria-hidden="true">
      {area && <path d={areaD} fill={color} opacity="0.12" />}
      <path d={d} stroke={color} strokeWidth="1.25" fill="none" strokeLinecap="round" strokeLinejoin="round" />
      {dot && <circle cx={lx} cy={ly} r="1.6" fill={color} />}
    </svg>
  );
}
