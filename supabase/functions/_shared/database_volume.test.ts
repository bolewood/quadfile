import { assertEquals } from "jsr:@std/assert";
import { parseVolume } from "./database_volume.ts";

// Fictional figures, in the form the exporter writes them.
const NOW = 1_800_000_000.5;
const REF = "abcdefghijklmnopqrst";
const VOLUME = { mountpoint: "/data", device: "/dev/fiction", size: 12_000_000_000 };
const AT = 'device="/dev/fiction",fstype="ext4",mountpoint="/data"';
const GOOD = [
  "# HELP node_filesystem_avail_bytes Filesystem space available to non-root users in bytes.",
  "# TYPE node_filesystem_avail_bytes gauge",
  'node_filesystem_avail_bytes{device="/dev/other",fstype="ext4",mountpoint="/"} 1e+09',
  `node_filesystem_avail_bytes{${AT}} 7.000000003e+09`,
  `node_filesystem_size_bytes{${AT}} 1.2e+10`,
  `node_filesystem_readonly{${AT}} 0`,
  "node_time_seconds 1.79999999025e+09",
];
const [, , , AVAIL, SIZE, READONLY, TIME] = GOOD;

function parse(lines: string[], volume = VOLUME, end = "\n"): unknown {
  try {
    return parseVolume(lines.join("\n") + end, volume, REF, NOW);
  } catch (e) {
    return (e as Error).message;
  }
}
const swap = (from: string, to: string) => GOOD.map((line) => line === from ? to : line);
const all = (from: string, to: string) => GOOD.map((line) => line.replace(from, to));
const READ = { free: 7_000_000_003, size: 12_000_000_000, observed: 1_799_999_990 };
const NO = "unusable metrics";

Deno.test("one complete, recent, writable volume is read exactly", () => {
  assertEquals(parse(GOOD), READ);
  const accepted = [
    [...GOOD].reverse(),
    all('fstype="ext4"', 'device_error="",fstype="ext4"'),
    all('mountpoint="/data"}', `mountpoint="/data",supabase_project_ref="${REF}"}`),
    [...GOOD, `node_filesystem_device_error{${AT}} 0`, 'node_scrape_collector_success{collector="filesystem"} 1'],
    [...GOOD, 'node_scrape_collector_success{collector="wifi"} 0', "node_time_zone_offset_seconds 0", "other{x=} nonsense"],
    [...GOOD, `node_filesystem_avail_bytes{${AT.replace("/data", "/data2")}} 5`],
  ];
  for (const lines of accepted) assertEquals(parse(lines), READ, lines.join("\n"));
  const odd = { ...VOLUME, mountpoint: '/a"\\b\n' };
  assertEquals(parse(all('"/data"', '"/a\\"\\\\b\\n"'), odd), READ);
});

Deno.test("a missing, repeated or different series is refused", () => {
  for (const line of [AVAIL, SIZE, READONLY, TIME]) {
    assertEquals([parse(GOOD.filter((l) => l !== line)), parse([...GOOD, line])], [NO, NO], line);
    assertEquals(parse([...GOOD, `  ${line}`]), NO);
  }
  const refused = [
    [...GOOD, AVAIL.replace("ext4", "xfs")], // same place, two series
    [...GOOD, AVAIL.replace("/dev/fiction", "/dev/other")], // something else mounted over it
    all("/dev/fiction", "/dev/fiction2"), all('"/data"', '"/data/"'), all('"/data"', '"/DATA"'),
    swap(SIZE, SIZE.replace("ext4", "xfs")), swap(READONLY, READONLY.replace("/dev/fiction", "/dev/other")),
    swap(SIZE, SIZE.replace("}", ',host="b"}')),
    all("/data\"}", '/data",host="a"}').map((l) => l === TIME ? TIME.replace("seconds", 'seconds{host="b"}') : l), // two hosts
    all('mountpoint="/data"}', `mountpoint="/data",supabase_project_ref="${"b".repeat(20)}"}`),
    swap(TIME, TIME.replace("seconds", `seconds{supabase_project_ref="${"b".repeat(20)}"}`)),
    swap(AVAIL, AVAIL.replace('fstype="ext4"', 'fstype="ext4",fstype="ext4"')),
  ];
  for (const lines of refused) assertEquals(parse(lines), NO, lines.join("\n"));
});

Deno.test("trouble the exporter reports is refused", () => {
  const refused = [
    swap(READONLY, READONLY.replace("} 0", "} 1")), all('fstype="ext4"', 'device_error="I/O error",fstype="ext4"'),
    [...GOOD, `node_filesystem_device_error{${AT}} 1`],
    ...["filesystem", "time"].map((name) => [...GOOD, `node_scrape_collector_success{collector="${name}"} 0`]),
  ];
  for (const lines of refused) assertEquals(parse(lines), NO, lines.join("\n"));
});

Deno.test("the size must be the configured one and the figures whole and possible", () => {
  assertEquals([1.2e10 - 1, 1.2e10 + 1].map((size) => parse(GOOD, { ...VOLUME, size })), [NO, NO]);
  assertEquals(parse(swap(SIZE, SIZE.replace("1.2e+10", "0")), { ...VOLUME, size: 0 }), NO);
  for (const value of ["0", "1.3e+10", "1.5", "-1", "+1", "NaN", "+Inf", "1e400", "0x10", "1_000", "", "1 2 3", "7e9 x"]) {
    assertEquals(parse(swap(AVAIL, `node_filesystem_avail_bytes{${AT}} ${value}`)), NO, value);
  }
});

Deno.test("only the host's own recent time counts", () => {
  const at = (seconds: number | string) => parse(swap(TIME, `node_time_seconds ${seconds}`));
  assertEquals(at(1_800_000_000.9), { ...READ, observed: 1_800_000_000 });
  assertEquals(at(1_799_999_821), { ...READ, observed: 1_799_999_821 });
  for (const seconds of [1_799_999_820, 1_800_000_001, 0, "1e400", "NaN"]) assertEquals(at(seconds), NO, String(seconds));
  // A line's own time makes the reading older, never newer.
  for (const line of [AVAIL, SIZE, READONLY, TIME]) {
    assertEquals(parse(swap(line, `${line} 1799999900000`)), { ...READ, observed: 1_799_999_900 });
    assertEquals(parse(swap(line, `${line} 1799999000000`)), NO);
    assertEquals(parse(swap(line, `${line} 1800000002000`)), NO);
  }
});

Deno.test("text that was cut short or is malformed where it matters is refused", () => {
  assertEquals([parse(GOOD, VOLUME, ""), parse([]), parse(["<html>"])], [NO, NO, NO]);
  const labels = [`${AT},,`, `${AT} `, AT.replace('"/data"', "/data"), AT.replace('"/data"', '"/data'), AT.replace("/data", "/da\\ta"), AT.replace(",", ", ")];
  for (const list of labels) assertEquals(parse(swap(AVAIL, `node_filesystem_avail_bytes{${list}} 7e+09`)), NO, list);
  assertEquals(parse([...GOOD, `node_filesystem_avail_bytes{x="${"} ".repeat(50_000)}`]), NO);
  assertEquals(parse(GOOD.map((line) => line + "\r")), NO);
});
