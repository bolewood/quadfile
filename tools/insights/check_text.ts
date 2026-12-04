#!/usr/bin/env node
// Runs checks.ts on one tagged paragraph, so tools/insights/review.py `edit`
// checks an operator's edit with the same code the worker uses (no second
// implementation in Python).
//
//   echo '{"tagged_text": "...", "fact_sheet": {...}}' | \
//     node --import ./tools/trends/register-ts.mjs tools/insights/check_text.ts
//
// Prints the CheckResult as JSON. Exit 0 when every check passes, 1 when any
// fails, 2 on bad input.

import { checkDraft } from "./checks.ts";
import type { FactSheet } from "./fact_sheet.ts";

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString("utf8");
}

const input = JSON.parse(await readStdin()) as { tagged_text?: unknown; fact_sheet?: unknown };
if (typeof input.tagged_text !== "string" || !input.fact_sheet || typeof input.fact_sheet !== "object") {
  console.error("expected {\"tagged_text\": string, \"fact_sheet\": object}");
  process.exit(2);
}
const result = checkDraft(input.tagged_text, input.fact_sheet as FactSheet);
console.log(JSON.stringify(result));
process.exit(result.pass ? 0 : 1);
