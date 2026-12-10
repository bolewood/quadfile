import { NextResponse } from "next/server";
import { DATA_ATTRIBUTION, DATA_LICENSE, DATA_LICENSE_NAME } from "@/lib/data-license";
import { COMPARE_CATEGORIES, COMPARE_VIEWS, FACT_CATEGORIES, MCP_TOOL_NAMES } from "@/lib/mcp/manifest";
import { selectableFactKeys } from "@/lib/public-data";
import { POSITIONING_WORDING } from "@/lib/shortlist/positioning-bands";
import { SITE_NAME, SITE_ORIGIN } from "@/lib/site";

export const revalidate = 3600;

// Views, categories and tool names come from the MCP manifest (lib/mcp/manifest.ts).
const COMPARE_VIEW_NAMES = COMPARE_VIEWS.map((view) => view.name);
const VIEW_DESCRIPTION = COMPARE_VIEWS.map((view) => `${view.name}: ${view.description}`).join("; ");
const SCORE_BAND_SCHEMA = {
  type: "object",
  properties: {
    p25: { type: ["number", "null"] },
    p50: { type: ["number", "null"] },
    p75: { type: ["number", "null"] },
    submit_rate: { type: ["number", "null"], description: "Share of enrolled first-years who submitted this test (0-1)." },
  },
};
const CLIENT_HEADER = {
  name: "X-Quadfile-Client",
  in: "header",
  required: false,
  schema: { type: "string" },
  description: "Short app name (for example my-app-name). Optional. Helps us count API usage by client; no API key is required.",
};

const ERROR_RESPONSE = {
  content: {
    "application/json": {
      schema: {
        type: "object",
        required: ["error"],
        properties: { error: { type: "string" }, message: { type: "string" } },
      },
    },
  },
};

const REDIRECT_RESPONSE = {
  description:
    "308 redirect to the same endpoint under the canonical school_id, when the requested slug is an alias. Follow redirects.",
  headers: { Location: { schema: { type: "string" } } },
};

export async function GET() {
  const factKeys = selectableFactKeys();
  return NextResponse.json(
    {
      openapi: "3.1.0",
      info: {
        title: `${SITE_NAME} friendly API`,
        version: "0.2.0",
        description:
          `Task-oriented, no-auth JSON endpoints for source-linked college facts, school search, comparisons, sources, and field definitions. The structured CDS extracts are licensed ${DATA_LICENSE_NAME}; credit them with: ${DATA_ATTRIBUTION} Federal IPEDS, College Scorecard and FSA facts keep their own source credit. The code is MIT-licensed.`,
        license: { name: DATA_LICENSE_NAME, identifier: DATA_LICENSE },
      },
      servers: [{ url: SITE_ORIGIN }],
      paths: {
        "/api/schools/search": {
          get: {
            summary: "Search schools",
            parameters: [
              CLIENT_HEADER,
              { name: "q", in: "query", required: false, schema: { type: "string" }, description: "Name or alias. Required unless ipeds_id is given." },
              { name: "ipeds_id", in: "query", required: false, schema: { type: "string", pattern: "^\\d{6}$" }, description: "Exact lookup by six-digit IPEDS unit id. Takes precedence over q." },
              { name: "limit", in: "query", required: false, schema: { type: "integer", minimum: 1, maximum: 25, default: 10 } },
            ],
            responses: {
              "200": { description: "School search results" },
              "400": { ...ERROR_RESPONSE, description: "Missing q (error: missing_query) or malformed ipeds_id (error: invalid_ipeds_id)" },
            },
          },
        },
        "/api/schools/{school_id}/facts": {
          get: {
            summary: "Get source-labeled school facts",
            parameters: [
              CLIENT_HEADER,
              { name: "school_id", in: "path", required: true, schema: { type: "string" } },
              {
                name: "categories",
                in: "query",
                required: false,
                schema: {
                  type: "string",
                  description: `Comma-separated categories. Valid: ${FACT_CATEGORIES}. Use finance for endowment values and spending (IPEDS Part H, fiscal years 2020+); unknown categories are ignored.`,
                },
              },
              {
                name: "fields",
                in: "query",
                required: false,
                schema: { type: "string", description: `Comma-separated field keys. V1 keys include: ${factKeys.join(", ")}` },
              },
            ],
            responses: {
              "200": {
                description: "Facts with provenance",
                content: {
                  "application/json": {
                    schema: {
                      type: "object",
                      additionalProperties: true,
                      properties: {
                        school_id: { type: "string" },
                        facts: { type: "array", items: { $ref: "#/components/schemas/PublicFact" } },
                        trends: {
                          type: ["object", "null"],
                          description:
                            "Gated yearly values per metric and source from fall 2022 on (school_trend_years). Rates are fractions; a year that failed a quality gate is left out. College Scorecard metrics are single-release levels. Null when none.",
                          additionalProperties: true,
                        },
                        insight: {
                          type: ["object", "null"],
                          description:
                            `A multi-year summary paragraph ${SITE_NAME} generated from these facts and checked against them (paragraph, source_summary, updated_with_cds_year, published_at, license CC-BY-4.0, attribution). Null until one is published.`,
                          additionalProperties: true,
                        },
                      },
                    },
                  },
                },
              },
              "308": REDIRECT_RESPONSE,
              "400": { ...ERROR_RESPONSE, description: "No recognized categories (error: invalid_categories)" },
              "404": { ...ERROR_RESPONSE, description: "Unknown school (error: school_not_found)" },
            },
          },
        },
        "/api/schools/{school_id}/sources": {
          get: {
            summary: "Get source ledger for a school",
            parameters: [CLIENT_HEADER, { name: "school_id", in: "path", required: true, schema: { type: "string" } }],
            responses: {
              "200": { description: "Source ledger" },
              "308": REDIRECT_RESPONSE,
              "404": { ...ERROR_RESPONSE, description: "Unknown school" },
            },
          },
        },
        "/api/compare": {
          get: {
            summary: "Compare schools across friendly fact fields",
            parameters: [
              CLIENT_HEADER,
              {
                name: "schools",
                in: "query",
                required: true,
                schema: { type: "string" },
                description: "Comma-separated canonical school IDs. At most 25 are read; extras are ignored.",
              },
              {
                name: "categories",
                in: "query",
                required: false,
                schema: { type: "string" },
                description: `Comma-separated categories. Valid for compare: ${COMPARE_CATEGORIES}. The finance category is facts-only (per-school endpoint), not comparable.`,
              },
              {
                name: "fields",
                in: "query",
                required: false,
                schema: { type: "string" },
                description:
                  "Comma-separated field keys (up to 50). Unknown keys are dropped, but none known at all is an error (invalid_fields). Overrides categories.",
              },
              {
                name: "view",
                in: "query",
                required: false,
                schema: { type: "string", enum: [...COMPARE_VIEW_NAMES] },
                description: `A column preset (${VIEW_DESCRIPTION}). Cannot be combined with categories or fields (error: view_conflict).`,
              },
              {
                name: "compact",
                in: "query",
                required: false,
                schema: { type: "string", enum: ["true", "false", "1", "0"] },
                description:
                  "true for the compact format (format: \"compact\"): lean cells with column defaults, source_layers and source_refs keyed <school_id>:<family>:<vintage>. Default false: the v1 shape with a source object on every value.",
              },
            ],
            responses: {
              "200": {
                description:
                  "Comparison matrix. Each school carries found; unknown ids list did_you_mean suggestions and are never resolved silently; an alias resolves to its canonical id and echoes requested_id. When a batch read fails the payload carries warnings and is served with Cache-Control: no-store.",
                content: {
                  "application/json": {
                    schema: {
                      type: "object",
                      required: ["generated_at", "schools", "unknown_school_ids", "columns", "rows"],
                      properties: {
                        generated_at: { type: "string", format: "date-time" },
                        format: {
                          type: "string",
                          enum: ["compact"],
                          description: "Present only in compact mode (compact=true). Absent in the v1 shape.",
                        },
                        view: { type: "string", enum: [...COMPARE_VIEW_NAMES], description: "The preset used, when one was requested." },
                        warnings: {
                          type: "array",
                          items: { type: "string" },
                          description: "Present only when a batch read failed or timed out: missing values may not be real gaps.",
                        },
                        schools: {
                          type: "array",
                          items: {
                            type: "object",
                            properties: {
                              school_id: { type: "string" },
                              school_name: { type: ["string", "null"] },
                              found: { type: "boolean" },
                              requested_id: { type: "string" },
                              error: { type: "string", enum: ["invalid_school_id"] },
                              did_you_mean: {
                                type: "array",
                                items: {
                                  type: "object",
                                  properties: { school_id: { type: "string" }, name: { type: "string" }, state: { type: ["string", "null"] } },
                                },
                              },
                            },
                          },
                        },
                        unknown_school_ids: { type: "array", items: { type: "string" } },
                        columns: {
                          type: "array",
                          description:
                            "v1: {key, label, category, unit, caveat?}. Compact: {key, label, type, unit?, source?, vintage?, flag?, note?, labels?, caveat?}, where a missing caveat is source_layers[source].caveat and null means none.",
                          items: { type: "object" },
                        },
                        rows: {
                          type: "array",
                          description:
                            "v1: values keyed by field, each a full fact with source and quality. Compact: {school_id, refs?, values}, each value a bare v or {v, d?, ref?, flag?, note?}; the compare_schools MCP tool description gives every decoding rule.",
                          items: { type: "object" },
                        },
                        mixed_vintages: { type: "boolean", description: "Compact only: true when one column holds more than one data year." },
                        vintage_note: { type: ["string", "null"], description: "Compact only: which data years the comparison spans." },
                        source_layers: {
                          type: "object",
                          description:
                            "Compact only, keyed by source family (cds, scorecard, ipeds, ipeds_gr, fsa, early, directory): name, usual vintage, fields every source of the family shares, link templates with {school_id} and {vintage}, and a caveat its columns share.",
                          additionalProperties: { type: "object", additionalProperties: { type: "string" } },
                        },
                        source_refs: {
                          type: "object",
                          description:
                            "Compact only: fields of one source beyond its layer, keyed <school_id>:<family>:<vintage> with :2, :3 for a variant. A key with nothing of its own has no entry.",
                          additionalProperties: { type: "object", additionalProperties: { type: "string" } },
                        },
                      },
                    },
                  },
                },
              },
              "400": {
                ...ERROR_RESPONSE,
                description:
                  "missing_schools, invalid_categories, unsupported_categories (finance is not comparable), invalid_view, view_conflict, invalid_compact or invalid_fields",
              },
            },
          },
        },
        "/api/shortlist/positioning-bands": {
          get: {
            summary: "Published academic bands and positioning rules for a shortlist",
            description: `Zero-PII: takes school ids only and never a student's scores or GPA; any score-, test- or GPA-shaped parameter is refused (error: student_data_not_accepted). Apply the returned rules to a student's scores on your side. ${POSITIONING_WORDING.c9_scores} ${POSITIONING_WORDING.not_a_probability}`,
            parameters: [
              CLIENT_HEADER,
              {
                name: "schools",
                in: "query",
                required: true,
                schema: { type: "string" },
                description:
                  "Comma-separated canonical school IDs; repeated schools parameters are merged and duplicates dropped. At most 25 distinct ids: more is a 400 (error: too_many_schools). Aliases resolve (requested_id is echoed); unknown ids get found: false and did_you_mean. Besides schools, only the client-attribution markers qf_client, qf_client_version, qf_tool, qf_command and their cd_ forms are accepted; any other parameter is a 400.",
              },
            ],
            responses: {
              "200": {
                description:
                  "Bands per school. Cache-Control is public for an hour unless warnings is present, then no-store.",
                content: {
                  "application/json": {
                    schema: {
                      type: "object",
                      required: ["format", "wording", "rules", "schools"],
                      properties: {
                        format: { type: "string", enum: ["positioning_bands"] },
                        wording: {
                          type: "object",
                          description: "Copy to quote verbatim.",
                          additionalProperties: { type: "string" },
                        },
                        rules: {
                          type: "object",
                          description: "The deterministic /match thresholds (academic fit, admissions outlook, sub-15% suppression, low submit rate, stale CDS).",
                          additionalProperties: true,
                        },
                        warnings: {
                          type: "array",
                          items: { type: "string" },
                          description: "Present only when a batch read failed or timed out: missing values may not be real gaps.",
                        },
                        schools: {
                          type: "array",
                          items: {
                            type: "object",
                            required: ["school_id", "found"],
                            properties: {
                              school_id: { type: "string" },
                              requested_id: { type: "string" },
                              found: { type: "boolean" },
                              error: { type: "string", enum: ["invalid_school_id"] },
                              did_you_mean: { type: "array", items: { type: "object" } },
                              school_name: { type: ["string", "null"] },
                              cds_year: { type: ["string", "null"] },
                              sat: SCORE_BAND_SCHEMA,
                              act: SCORE_BAND_SCHEMA,
                              avg_hs_gpa: { type: ["number", "null"], description: "CDS C12 average high-school GPA of enrolled first-years." },
                              hs_gpa_submit_rate: { type: ["number", "null"] },
                              acceptance_rate: { type: ["number", "null"] },
                              test_policy_signal: { type: ["string", "null"] },
                              early_plan_code: { type: ["string", "null"], description: "From the early-round tracker (source_layers.early), not CDS." },
                              early_index: { type: ["number", "null"], description: "Derived from the school's CDS (Early Index)." },
                              early_index_year: {
                                type: "string",
                                description: "The CDS year early_index was derived from; present only when it is not cds_year.",
                              },
                              flags: {
                                type: "object",
                                description: "Values withheld for a reason: not_tracked, suppressed or low_confidence_extract. A bare null means no public value.",
                                additionalProperties: { type: "string", enum: ["not_tracked", "suppressed", "low_confidence_extract"] },
                              },
                              caveats: { type: "array", items: { type: "string" } },
                            },
                          },
                        },
                        unknown_school_ids: { type: "array", items: { type: "string" } },
                        source_layers: {
                          type: "object",
                          description:
                            "cds: the source name and the mirror-link template ({school_id} and {vintage} from the school's row); early: the early-round tracker behind early_plan_code.",
                          additionalProperties: { type: "object" },
                        },
                        source_refs: {
                          type: "object",
                          description:
                            "Keyed <school_id>:cds:<cds_year> from each school's row: url is the school's own file; archive_url appears only when it differs from the layer template.",
                          additionalProperties: {
                            type: "object",
                            properties: {
                              url: { type: ["string", "null"] },
                              archive_url: { type: ["string", "null"] },
                            },
                          },
                        },
                      },
                    },
                  },
                },
              },
              "400": {
                ...ERROR_RESPONSE,
                description:
                  "missing_schools, too_many_schools (more than 25), unknown_parameter or student_data_not_accepted (always no-store)",
              },
            },
          },
        },
        "/api/facts/{school_id}": {
          get: {
            summary: "Flat quick-citation facts for one school (deprecated)",
            deprecated: true,
            description:
              "Deprecated: use /api/schools/{school_id}/facts. Flat summary of the most recent extracted Common Data Set filing (applied, admitted, enrolled, acceptance and yield rates, source URLs). Counts come from the year-aware projection, which covers 2024-25 and later filings; older filings return null counts. The raw block keeps legacy keys but fills them only where the CDS question number means what the key says for that year (see raw_note).",
            parameters: [CLIENT_HEADER, { name: "school_id", in: "path", required: true, schema: { type: "string" } }],
            responses: {
              "200": {
                description: "Flat fact object",
                content: {
                  "application/json": {
                    schema: {
                      type: "object",
                      additionalProperties: true,
                      properties: {
                        school_id: { type: "string" },
                        school_name: { type: "string" },
                        cds_year: { oneOf: [{ type: "string" }, { type: "null" }] },
                        applied: { oneOf: [{ type: "integer" }, { type: "null" }] },
                        admitted: { oneOf: [{ type: "integer" }, { type: "null" }] },
                        enrolled: { oneOf: [{ type: "integer" }, { type: "null" }] },
                        acceptance_rate_pct: { oneOf: [{ type: "number" }, { type: "null" }] },
                        yield_rate_pct: { oneOf: [{ type: "number" }, { type: "null" }] },
                        deprecated: { type: "boolean" },
                        replacement: { type: "string" },
                        raw_note: { type: "string" },
                        source_url: { oneOf: [{ type: "string" }, { type: "null" }] },
                        archive_url: { type: "string" },
                        raw: { type: "object", additionalProperties: true },
                      },
                    },
                  },
                },
              },
              "308": REDIRECT_RESPONSE,
              "404": { ...ERROR_RESPONSE, description: "No extracted filing (error: school_not_found_or_not_extracted)" },
            },
          },
        },
        "/api/mcp": {
          post: {
            summary: "MCP Streamable HTTP endpoint",
            description:
              `JSON-RPC MCP server. Paste ${SITE_ORIGIN}/api/mcp as a Claude custom connector. No API key. Tools: ${MCP_TOOL_NAMES.join(", ")}.`,
            requestBody: {
              required: true,
              content: {
                "application/json": {
                  schema: { type: "object", additionalProperties: true },
                },
              },
            },
            responses: { "200": { description: "JSON-RPC result" } },
          },
        },
        "/api/fields": {
          get: {
            summary: "List V1 friendly field definitions",
            parameters: [
              {
                name: "category",
                in: "query",
                required: false,
                schema: { type: "string", description: `Single category filter. Valid: ${FACT_CATEGORIES}.` },
              },
            ],
            responses: { "200": { description: "Field dictionary" } },
          },
        },
        "/api/snapshots": {
          get: {
            summary: "List public snapshot files",
            description:
              "Links to schools.jsonl, school_facts.jsonl, sources.jsonl, and field_dictionary.json. Files are usually regenerated from live data within the hour (check generated_at); the dated path is an alias, not a frozen copy.",
            responses: { "200": { description: "Snapshot manifest links" } },
          },
        },
      },
      components: {
        schemas: {
          PublicFact: {
            type: "object",
            additionalProperties: true,
            required: ["key", "label", "value", "display_value", "unit", "category", "source", "quality"],
            properties: {
              key: { type: "string" },
              label: { type: "string" },
              value: { oneOf: [{ type: "string" }, { type: "number" }, { type: "boolean" }, { type: "null" }] },
              display_value: { type: "string" },
              unit: { oneOf: [{ type: "string" }, { type: "null" }] },
              category: { type: "string" },
              source: { oneOf: [{ type: "object", additionalProperties: true }, { type: "null" }] },
              quality: {
                type: "object",
                properties: {
                  flag: { type: "string" },
                  note: { oneOf: [{ type: "string" }, { type: "null" }] },
                },
              },
            },
          },
        },
      },
    },
    {
      headers: {
        "Cache-Control": "public, s-maxage=3600, stale-while-revalidate=86400",
      },
    },
  );
}
