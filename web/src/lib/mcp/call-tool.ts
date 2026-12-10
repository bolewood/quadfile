import {
  CompareRequestError,
  compareSchools,
  compareSchoolsCompact,
  getSchoolFacts,
  getSchoolSources,
  publicFieldDefinitions,
  searchSchools,
  type PublicFactCategory,
} from "@/lib/public-data";
import {
  parseCompareFactCategories,
  parsePublicFactCategories,
} from "@/lib/public-fact-category";
import { MAX_SCHOOLS, parseCompareView, parseMcpCompact, parseMcpFields } from "@/lib/compare/request";
import { getPositioningBands } from "@/lib/shortlist/positioning-bands";
import { MCP_TOOL_NAMES, type McpToolName } from "./tools";
import { SITE_NAME } from "../site";

export class McpToolError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "McpToolError";
  }
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function requiredString(value: unknown, label: string): string {
  if (typeof value !== "string" || !value.trim()) {
    throw new McpToolError(`${label} is required.`);
  }
  return value.trim();
}

function schoolIds(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value.map((item) => String(item).trim()).filter(Boolean);
  }
  if (typeof value === "string") {
    return value.split(",").map((item) => item.trim()).filter(Boolean);
  }
  return [];
}

/** A non-empty array of non-empty strings, as the tool schema says; stdio applies the same check. */
function strictSchoolIdArray(value: unknown): string[] {
  if (
    !Array.isArray(value) ||
    value.length === 0 ||
    !value.every((item) => typeof item === "string" && item.trim() !== "" && !item.includes(","))
  ) {
    throw new McpToolError("school_ids must be a non-empty array of school_id strings, one id per element.");
  }
  return value.map((item: string) => item.trim());
}

export async function callMcpTool(name: string, rawArgs: unknown): Promise<unknown> {
  if (!(MCP_TOOL_NAMES as readonly string[]).includes(name)) {
    // Never echo the caller's text back: it is untrusted input.
    throw new McpToolError("Unknown tool. Call tools/list for the available tools.");
  }
  const args = asRecord(rawArgs);
  const tool = name as McpToolName;

  if (tool === "get_positioning_bands") {
    // Zero-PII invariant: school_ids is the only argument. Anything else
    // (a score, a GPA) is refused without being read or echoed.
    if (Object.keys(args).some((key) => key !== "school_ids")) {
      throw new McpToolError(
        "get_positioning_bands takes school_ids only and never a student's scores or GPA. Apply the returned rules on your side.",
      );
    }
    const ids = strictSchoolIdArray(args.school_ids);
    if (new Set(ids.map((id) => id.toLowerCase())).size > MAX_SCHOOLS) {
      throw new McpToolError(`Pass at most ${MAX_SCHOOLS} school_ids per call.`);
    }
    try {
      return await getPositioningBands(ids);
    } catch (error) {
      if (error instanceof CompareRequestError) throw new McpToolError(error.message);
      throw error;
    }
  }

  if (tool === "search_schools") {
    const query = requiredString(args.query, "query");
    const limit = typeof args.limit === "number" ? args.limit : Number(args.limit ?? 10);
    return searchSchools(query, Number.isFinite(limit) ? limit : 10);
  }

  if (tool === "get_school_facts") {
    const schoolId = requiredString(args.school_id, "school_id");
    const rawCategories = typeof args.categories === "string" ? args.categories : null;
    const categories = parsePublicFactCategories(rawCategories);
    if (rawCategories !== null && categories?.length === 0) {
      throw new McpToolError("Pass at least one recognized public fact category.");
    }
    const payload = await getSchoolFacts(schoolId, { categories });
    if (!payload) {
      throw new McpToolError(
        `No public ${SITE_NAME} school, CDS, or federal baseline row was found for this school_id.`,
      );
    }
    return payload;
  }

  if (tool === "compare_schools") {
    const ids = schoolIds(args.school_ids);
    if (ids.length === 0) {
      throw new McpToolError("Pass one or more canonical school IDs.");
    }
    const rawCategories = typeof args.categories === "string" ? args.categories : null;
    const { categories, unsupported } = parseCompareFactCategories(rawCategories);
    if (rawCategories !== null && categories?.length === 0) {
      throw new McpToolError("Pass at least one recognized public fact category.");
    }
    if (unsupported.length > 0) {
      throw new McpToolError(
        "Finance facts are available from get_school_facts, not compare_schools.",
      );
    }
    try {
      const options = { categories, fields: parseMcpFields(args.fields), view: parseCompareView(args.view) };
      // Compact is the MCP default: agents pay for every token.
      return parseMcpCompact(args.compact)
        ? await compareSchoolsCompact(ids, options)
        : await compareSchools(ids, options);
    } catch (error) {
      if (error instanceof CompareRequestError) throw new McpToolError(error.message);
      throw error;
    }
  }

  if (tool === "get_source_documents") {
    const schoolId = requiredString(args.school_id, "school_id");
    const payload = await getSchoolSources(schoolId);
    if (!payload) {
      throw new McpToolError("No public source ledger is available for this school_id.");
    }
    return payload;
  }

  const category =
    typeof args.category === "string" ? (args.category as PublicFactCategory) : null;
  const fields = publicFieldDefinitions().filter((field) =>
    category ? field.category === category : true,
  );
  return {
    generated_at: new Date().toISOString(),
    fields,
  };
}
