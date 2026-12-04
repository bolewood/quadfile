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
//   node --import ./tools/trends/register-ts.mjs tools/trends/build_school_trend_years.ts \
//     --schools harvard,unc,earlham-college
//
// See tools/trends/README.md.

import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import { makeRest, runBuild } from "./trend-builder.ts";

const ROOT = dirname(dirname(dirname(fileURLToPath(import.meta.url))));

type Options = {
  schools: string[] | null;
  apply: boolean;
  delayMs: number;
  limit: number | null;
  out: string | null;
};

function parseOptions(argv: string[]): Options {
  const { values } = parseArgs({
    args: argv,
    options: {
      schools: { type: "string" },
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
      "Usage: build_school_trend_years.ts [--schools a,b,c] [--limit N] [--delay-ms 1500] [--out path] [--dry-run | --apply]",
    );
    process.exit(0);
  }
  if (values.apply && values["dry-run"]) throw new Error("--apply and --dry-run are exclusive");
  const delayMs = Number(values["delay-ms"]);
  if (!Number.isFinite(delayMs) || delayMs < 0) throw new Error("--delay-ms must be a non-negative number");
  const limit = values.limit == null ? null : Number(values.limit);
  if (limit != null && (!Number.isInteger(limit) || limit <= 0)) throw new Error("--limit must be a positive integer");
  return {
    schools: values.schools ? values.schools.split(",").map((s) => s.trim()).filter(Boolean) : null,
    apply: Boolean(values.apply),
    delayMs,
    limit,
    out: values.out ?? null,
  };
}

async function main() {
  const options = parseOptions(process.argv.slice(2));
  const baseUrl = (process.env.SUPABASE_URL ?? process.env.NEXT_PUBLIC_SUPABASE_URL ?? "").replace(/\/$/, "");
  if (!baseUrl) throw new Error("Set SUPABASE_URL (or NEXT_PUBLIC_SUPABASE_URL).");
  const key = options.apply
    ? process.env.SUPABASE_SERVICE_ROLE_KEY
    : process.env.SUPABASE_ANON_KEY ?? process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!key) {
    throw new Error(
      options.apply
        ? "--apply needs SUPABASE_SERVICE_ROLE_KEY."
        : "A dry run reads with the anon key: set SUPABASE_ANON_KEY (or NEXT_PUBLIC_SUPABASE_ANON_KEY).",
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

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
