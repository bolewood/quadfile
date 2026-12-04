import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  INSIGHT_NOTE,
  isMissingRelationError,
  JUDGE_KINDS,
  JUDGE_VERDICTS,
  publicInsightBlock,
  REVIEW_STATUSES,
  WRITER_KINDS,
} from "./school-insights";
import { DATA_LICENSE } from "./data-license";

const SQL = readFileSync(
  resolve(__dirname, "../../../supabase/migrations/20261204130000_school_insights.sql"),
  "utf8",
);
const flat = SQL.replace(/--[^\n]*/g, "").replace(/\s+/g, " ");
const checkList = (constraint: string) => {
  const m = new RegExp(`constraint ${constraint} check \\(\\w+ in \\(([^)]*)\\)\\)`).exec(flat);
  if (!m) throw new Error(`no CHECK list for ${constraint}`);
  return m[1].split(",").map((s) => s.trim().replace(/^'|'$/g, ""));
};

describe("school_insights migration contract", () => {
  it("CHECK lists match the TypeScript constants", () => {
    expect(checkList("school_insights_writer_kind_valid")).toEqual([...WRITER_KINDS]);
    expect(checkList("school_insights_judge_kind_valid")).toEqual([...JUDGE_KINDS]);
    expect(checkList("school_insights_judge_verdict_valid")).toEqual([...JUDGE_VERDICTS]);
    expect(checkList("school_insights_review_status_valid")).toEqual([...REVIEW_STATUSES]);
  });

  it("is hidden by default and public only after review", () => {
    expect(flat).toContain("public_visible boolean not null default false");
    expect(flat).toContain("review_status text not null default 'pending'");
    expect(flat).toContain(
      "constraint school_insights_public_needs_review check (not public_visible or review_status in ('approved', 'edited'))",
    );
    expect(flat).toContain("constraint school_insights_public_has_published_at check (not public_visible or published_at is not null)");
    expect(flat).toContain("judge_confidence numeric(5, 4)");
  });

  it("lets the public read published paragraphs only, and fact sheets only behind them", () => {
    expect(flat).toContain("alter table public.school_insights enable row level security");
    expect(flat).toContain("alter table public.school_fact_sheets enable row level security");
    expect(flat).toMatch(/create policy school_insights_public_read on public\.school_insights for select to anon, authenticated using \(public_visible = true\)/);
    expect(flat).toMatch(/create policy school_fact_sheets_public_read on public\.school_fact_sheets for select to anon, authenticated using \(exists \(.*i\.public_visible = true/);
    // No write policy for anon or authenticated, and writes revoked explicitly.
    expect(flat).not.toMatch(/for (insert|update|delete|all) to (anon|authenticated)/);
    for (const table of ["school_insights", "school_fact_sheets"]) {
      expect(flat).toContain(`revoke all on table public.${table} from public`);
      expect(flat).toContain(`revoke all on table public.${table} from anon, authenticated`);
      expect(flat).toContain(`grant select on public.${table} to anon, authenticated`);
      expect(flat).toContain(`grant all on table public.${table} to service_role`);
    }
  });

  it("writes through a security-invoker RPC the public cannot call", () => {
    expect(flat).toMatch(/function public\.replace_school_insight_bundle\( p_school_id text, p_fact_sheet jsonb, p_insight jsonb default null \) returns text language plpgsql security invoker set search_path = public/);
    expect(flat).toContain("revoke all on function public.replace_school_insight_bundle(text, jsonb, jsonb) from public");
    expect(flat).toContain("grant execute on function public.replace_school_insight_bundle(text, jsonb, jsonb) to service_role");
  });

  it("hides paragraphs and deletes fact sheets on an ADR 0008 takedown", () => {
    expect(flat).toMatch(/function public\.hide_insights_for_hidden_document\(\) returns trigger language plpgsql security definer set search_path = public/);
    expect(flat).toContain("revoke all on function public.hide_insights_for_hidden_document() from public");
    expect(flat).toContain("set public_visible = false, review_status = 'suppressed'");
    expect(flat).toContain("delete from public.school_fact_sheets where school_id = any (v_school_ids)");
    // Same takedown states as school_trend_years (20261204120000).
    expect(flat).toContain("after update of participation_status, removed_at on public.cds_documents");
    expect(flat).toContain("new.participation_status in ('withdrawn', 'verified_absent') or new.removed_at is not null");
    expect(flat).toContain("f.fact_sheet_json -> 'source_document_ids' ? new.id::text");
  });
});

describe("publicInsightBlock", () => {
  const row = {
    school_id: "example-college",
    paragraph_text: "Example College admitted 24% of applicants for fall 2025.",
    source_summary: "Based on CDS 2022–23 to 2025–26",
    updated_with_cds_year: "2025–26",
    published_at: "2026-12-04T00:00:00Z",
    public_visible: true,
  };

  it("returns the public paragraph with its license", () => {
    expect(publicInsightBlock(row)).toEqual({
      paragraph: row.paragraph_text,
      source_summary: row.source_summary,
      updated_with_cds_year: "2025–26",
      published_at: row.published_at,
      generated_by: "quadfile",
      license: DATA_LICENSE,
      license_url: "https://creativecommons.org/licenses/by/4.0/",
      attribution: "Summary from Quadfile (https://www.quadfile.org/schools/example-college), CC BY 4.0 (https://creativecommons.org/licenses/by/4.0/).",
      note: INSIGHT_NOTE,
    });
  });

  it("never returns a hidden draft, even when a client could read it", () => {
    expect(publicInsightBlock({ ...row, public_visible: false })).toBeNull();
    expect(publicInsightBlock({ ...row, paragraph_text: "  " })).toBeNull();
    expect(publicInsightBlock(null)).toBeNull();
  });
});

describe("isMissingRelationError", () => {
  it("recognises a table the migration has not created yet", () => {
    expect(isMissingRelationError({ code: "PGRST205", message: "Could not find the table 'public.school_insights' in the schema cache" })).toBe(true);
    expect(isMissingRelationError({ code: "42P01", message: 'relation "public.school_insights" does not exist' })).toBe(true);
    expect(isMissingRelationError({ status: 404 })).toBe(true);
  });

  it("does not hide real failures", () => {
    expect(isMissingRelationError({ code: "57014", message: "canceling statement due to statement timeout" })).toBe(false);
    expect(isMissingRelationError(null)).toBe(false);
  });
});
