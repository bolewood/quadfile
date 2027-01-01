// Free space on the database's own volume, from the project's metrics endpoint.
//
// The endpoint is built from this project's reference and nothing else, because the
// request carries the service key. The figures are used only if they are complete,
// recent and can mean one mounted, writable volume. Every failure throws, and no
// error text is meant to leave the caller: it can name the project.

export interface Project {
  url: string;
  serviceRoleKey: string;
  fetch?: (url: string, init: RequestInit) => Promise<Response>;
}

export interface Volume {
  mountpoint: string;
  device: string;
  size: number; // bytes
}

export interface Reading {
  free: number; // bytes
  size: number; // bytes
  observed: number; // Unix seconds, by the database host's clock
}

export const MAX_METRICS_BYTES = 4 * 1024 * 1024;
export const MAX_AGE_SECONDS = 180;
const TIMEOUT_MS = 10_000;
const PROJECT_URL = /^https:\/\/([a-z0-9]{20})\.supabase\.co$/;

export async function readVolume(project: Project, volume: Volume): Promise<Reading> {
  const ref = project.url.match(PROJECT_URL)?.[1];
  if (!ref) throw new Error("not a project address");
  const response = await (project.fetch ?? fetch)(`https://${ref}.supabase.co/customer/v1/privileged/metrics`, {
    headers: { Authorization: `Basic ${btoa(`service_role:${project.serviceRoleKey}`)}` },
    redirect: "manual",
    signal: AbortSignal.timeout(TIMEOUT_MS), // covers the body too
  });
  if (response.status !== 200 || response.redirected || !response.body) {
    await response.body?.cancel();
    throw new Error("no metrics");
  }
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let text = "";
  let size = 0;
  for await (const part of response.body) {
    size += part.byteLength;
    if (size > MAX_METRICS_BYTES) throw new Error("too large");
    text += decoder.decode(part, { stream: true });
  }
  return parseVolume(text + decoder.decode(), volume, ref, Date.now() / 1000);
}

interface Sample {
  labels: Map<string, string>;
  value: number;
  at: number | null; // Unix seconds, when the line has its own time
}

const AVAIL = "node_filesystem_avail_bytes";
const SIZE = "node_filesystem_size_bytes";
const READONLY = "node_filesystem_readonly";
const FAILED = "node_filesystem_device_error";
const COLLECTED = "node_scrape_collector_success";
const TIME = "node_time_seconds";

export function parseVolume(text: string, volume: Volume, ref: string, now: number): Reading {
  const samples = new Map<string, Sample[]>([AVAIL, SIZE, READONLY, FAILED, COLLECTED, TIME].map((name) => [name, []]));
  if (!text.endsWith("\n")) refuse(); // the format ends with a line break, so this was cut short
  for (const line of text.split("\n")) {
    const found = samples.get(line.match(/^[ \t]*([a-zA-Z_:][a-zA-Z0-9_:]*)/)?.[1] ?? "");
    if (found) found.push(parseSample(line));
  }

  // Two filesystems at one mount point are refused even if only one is the right device.
  const mounted = (name: string) => samples.get(name)!.filter((s) => s.labels.get("mountpoint") === volume.mountpoint);
  const avail = only(mounted(AVAIL));
  const size = only(mounted(SIZE));
  const readonly = only(mounted(READONLY));
  const time = only(samples.get(TIME)!);
  const collected = samples.get(COLLECTED)!.filter((s) => ["filesystem", "time"].includes(s.labels.get("collector") ?? ""));
  if (
    avail.labels.get("device") !== volume.device || !sameLabels(avail, size) || !sameLabels(avail, readonly) ||
    // One host, and this project's.
    !agree(avail, time) || [avail, time].some((s) => (s.labels.get("supabase_project_ref") ?? ref) !== ref) ||
    // The exporter's own signs of trouble, where it gives them.
    (avail.labels.get("device_error") ?? "") !== "" || mounted(FAILED).some((s) => s.value !== 0) ||
    collected.some((s) => s.value !== 1) ||
    readonly.value !== 0 || size.value !== volume.size ||
    ![avail, size].every((s) => Number.isSafeInteger(s.value) && s.value > 0) || avail.value > size.value
  ) refuse();

  // The oldest time given counts, whether it is the host's clock or a line's own.
  const times = [time.value, ...[avail, size, readonly, time].flatMap((s) => s.at ?? [])].map(Math.floor);
  const observed = Math.min(...times);
  if (!Number.isSafeInteger(observed) || Math.max(...times) > now || now - observed > MAX_AGE_SECONDS) refuse();
  return { free: avail.value, size: size.value, observed };
}

function refuse(): never {
  throw new Error("unusable metrics");
}

function only(samples: Sample[]): Sample {
  return samples.length === 1 ? samples[0] : refuse();
}

function agree(a: Sample, b: Sample): boolean {
  return [...a.labels].every(([name, value]) => (b.labels.get(name) ?? value) === value);
}

function sameLabels(a: Sample, b: Sample): boolean {
  return a.labels.size === b.labels.size && [...a.labels].every(([name, value]) => b.labels.get(name) === value);
}

// name{label="value",...} number [milliseconds]
function parseSample(line: string): Sample {
  const parts = line.match(
    /^[ \t]*[a-zA-Z0-9_:]+(?:\{(.*)\})?[ \t]+([0-9]+(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?)(?:[ \t]+([0-9]+))?[ \t]*$/,
  );
  if (!parts) return refuse();
  const [, list = "", value, at] = parts;
  const labels = new Map<string, string>();
  const pair = /([a-zA-Z_][a-zA-Z0-9_]*)="((?:[^"\\]|\\[\\"n])*)"(?:,|$)/y;
  while (pair.lastIndex < list.length) {
    const label = pair.exec(list);
    if (!label || labels.has(label[1])) return refuse();
    labels.set(label[1], label[2].replace(/\\(.)/g, (_, c) => c === "n" ? "\n" : c));
  }
  return { labels, value: Number(value), at: at === undefined ? null : Number(at) / 1000 };
}
