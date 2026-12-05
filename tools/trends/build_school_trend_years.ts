#!/usr/bin/env node
// PRD 041: build public.school_trend_years.
//
// CLI only. The reads live in ./trend-builder.ts and every gate and row in
// web/src/lib/trend-gates.ts (which calls c1-hub-gate.ts,
// acceptance-history.ts and campus-filings.ts), imported as TypeScript
// through ./register-ts.mjs, so the table holds the numbers the site's own
// code computes.
//
// Dry run is the default: it reads with the anon key, builds, and writes a
// JSON report to scratch/trends/. --apply writes through the
// replace_school_trend_years RPC with the service-role key, one school per
// transaction.
//
// --schools-file PATH reads the list from a file (one slug per line, or
// comma-separated); an empty file builds nothing. --quiet keeps school ids out
// of the console for public workflow logs (ops-page-refresh.yml); the report
// still lists them.
//
//   node --import ./tools/trends/register-ts.mjs tools/trends/build_school_trend_years.ts \
//     --schools harvard,unc,earlham-college
//
// See tools/trends/README.md.

import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import { makeRest, parseSchoolList, readSchoolsFile, redactError, runBuild } from "./trend-builder.ts";

const ROOT = dirname(dirname(dirname(fileURLToPath(import.meta.url))));

type Options = {
  schools: string[] | null;
  apply: boolean;
  delayMs: number;
  limit: number | null;
  out: string | null;
  quiet: boolean;
};

export function parseOptions(argv: string[]): Options {
  const { values } = parseArgs({
    args: argv,
    options: {
      schools: { type: "string" },
      "schools-file": { type: "string" },
      quiet: { type: "boolean", default: false },
      apply: { type: "boolean", default: false },
      "dry-run": { type: "boolean", default: false },
      "delay-ms": { type: "string", default: "1500" },
      limit: { type: "string" },
      out: { type: "string" },
      help: { type: "boolean", default: false },
    },
  });
  if (values.help) {
    console.log(
      "Usage: build_school_trend_years.ts [--schools a,b,c | --schools-file path] [--quiet] [--limit N] [--delay-ms 1500] [--out path] [--dry-run | --apply]",
    );
    process.exit(0);
  }
  if (values.apply && values["dry-run"]) throw new Error("--apply and --dry-run are exclusive");
  if (values.schools != null && values["schools-file"] != null) throw new Error("--schools and --schools-file are exclusive");
  const delayMs = Number(values["delay-ms"]);
  if (!Number.isFinite(delayMs) || delayMs < 0) throw new Error("--delay-ms must be a non-negative number");
  const limit = values.limit == null ? null : Number(values.limit);
  if (limit != null && (!Number.isInteger(limit) || limit <= 0)) throw new Error("--limit must be a positive integer");
  return {
    // An empty --schools-file is [] (zero schools), never null (the full catalog).
    schools:
      values["schools-file"] != null
        ? readSchoolsFile(values["schools-file"])
        : values.schools != null
          ? parseSchoolList(values.schools)
          : null,
    apply: Boolean(values.apply),
    delayMs,
    limit,
    out: values.out ?? null,
    quiet: Boolean(values.quiet),
  };
}

async function main() {
  const options = parseOptions(process.argv.slice(2));
  if (options.schools && options.schools.length === 0) {
    // Nothing changed: no reads, no writes, no report.
    console.log(`${options.apply ? "APPLY" : "DRY RUN"}: 0 school(s); nothing to build`);
    return;
  }
  const baseUrl = (process.env.SUPABASE_URL ?? process.env.NEXT_PUBLIC_SUPABASE_URL ?? "").replace(/\/$/, "");
  if (!baseUrl) throw new Error("Set SUPABASE_URL (or NEXT_PUBLIC_SUPABASE_URL).");
  // A dry run reads with the anon key when one is set, else the service key
  // (the scheduled workflow holds only the service key).
  const key = options.apply
    ? process.env.SUPABASE_SERVICE_ROLE_KEY
    : process.env.SUPABASE_ANON_KEY ?? process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!key) {
    throw new Error(
      options.apply
        ? "--apply needs SUPABASE_SERVICE_ROLE_KEY."
        : "A dry run reads with the anon key: set SUPABASE_ANON_KEY (or NEXT_PUBLIC_SUPABASE_ANON_KEY), or SUPABASE_SERVICE_ROLE_KEY.",
    );
  }

  const report = await runBuild(makeRest(baseUrl, key), options);

  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const out = options.out ?? join(ROOT, "scratch", "trends", `school_trend_years-${stamp}.json`);
  await mkdir(dirname(out), { recursive: true });
  await writeFile(out, `${JSON.stringify(report, null, 2)}\n`);
  const s = report.summary;
  console.log(
    `rows ${s.rows} (passed ${s.passed}, suppressed ${s.suppressed}); ` +
      `C1 vs /acceptance-rate: ${s.c1_differs_from_acceptance_history.length} differ, ` +
      `${s.c1_suppressed_but_on_acceptance_history.length} withheld here but shown there, ` +
      `${s.c1_shown_but_not_on_acceptance_history.length} shown here only; failures ${report.failures.length}`,
  );
  console.log(`report: ${out}`);
  if (report.failures.length > 0) process.exitCode = 1;
}

// Run only as the entry script (tests import parseOptions without starting a run).
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((error) => {
    // Counts-only logs: an error's URL query can carry school ids.
    console.error(process.argv.includes("--quiet") ? redactError(error) : error);
    process.exit(1);
  });
}
