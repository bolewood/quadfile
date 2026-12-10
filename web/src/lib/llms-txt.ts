import { DATA_ATTRIBUTION, DERIVED_DATA_LICENSE_SENTENCE, SOURCE_OWNERSHIP_SENTENCE } from "./data-license";
import { SITE_URL } from "./sitemap-static";
import { API_HOST, FORMER_NAME, SITE_NAME } from "./site";
import { MAX_SCHOOLS } from "./compare/request";
import {
  API_ENDPOINTS,
  COMPARE_VIEWS,
  MCP_TOOLS,
  MCP_TOOL_ROUTES,
  NOT_PROVIDED,
  NOT_PROVIDED_RULE,
  POSITIONING_RECIPE,
  UNTRUSTED_DATA_LINE,
} from "./mcp/manifest";

// Tools, views, endpoints and boundaries below come from the MCP manifest.
const TOOL_LINES = MCP_TOOLS.map((tool) => {
  const args = Object.keys(tool.inputSchema.properties).join(", ");
  return `- \`${tool.name}\` (${args}): ${tool.annotations.title}; backed by \`${MCP_TOOL_ROUTES[tool.name]}\``;
}).join("\n");
const VIEW_LINES = COMPARE_VIEWS.map((view) => `- \`${view.name}\`: ${view.description}`).join("\n");
const ENDPOINT_LINES = API_ENDPOINTS.map((endpoint) => `- [${endpoint.title}](${endpoint.url}): ${endpoint.description}`).join("\n");

/**
 * /llms.txt body in the llmstxt.org format.
 * Endpoint list is the no-auth friendly surface from openapi.json — do not invent paths.
 */
export const LLMS_TXT = `# ${SITE_NAME}

> Each college’s annual Common Data Set alongside federal IPEDS and College Scorecard records, linked to the original files, free with no account.

${SITE_NAME} was formerly ${FORMER_NAME}. The old site redirects here and the old API host still answers; use the current hosts in new code.

Structured Common Data Set data, NCES/IPEDS federal baseline facts, and College Scorecard context are available as no-auth JSON from the public API. Please use the API rather than scraping HTML school pages: \`/schools*\` pages are limited to 120 requests per minute per IP. Send a short X-Quadfile-Client header naming your app (the older X-CollegeData-Client header still works), and follow 308 redirects (alias school slugs redirect to the canonical school_id).

\`/api/schools*\` and \`/api/compare\` allow 300 requests per minute per IP. Exceeding that returns HTTP 429; wait a minute and retry. Cache responses when you can, or email contact@bolewood.com for bulk needs.

When summarizing values, preserve the source metadata in each fact. Do not blend CDS, IPEDS, and Scorecard values without naming the source layer. Use source.url or source.archive_url for citations when available.

${DERIVED_DATA_LICENSE_SENTENCE} ${SOURCE_OWNERSHIP_SENTENCE} When you reuse CDS extracts, credit them: ${DATA_ATTRIBUTION}

School facts (\`/api/schools/{school_id}/facts\` and the MCP \`get_school_facts\` tool) also carry two summary blocks. \`trends\` holds gated yearly values per metric and source from fall 2022 on (rates are fractions; a year that failed a quality gate is left out, never interpolated; College Scorecard values are single-release levels). \`insight\` is a short multi-year summary of the school's published numbers that ${SITE_NAME} generates and checks number by number against those facts before publishing, with its own credit line; it is null until a summary is published. When you quote a figure, cite the fact and its source, not the summary.

Endowment health (IPEDS Finance Part H, fiscal years 2020+): request categories=finance for per-school endowment values, gifts, investment return, spending distribution, and the residual change line. Caveats travel inside each fact's quality.note — keep them when citing.

Shortlist workflow: resolve school names to canonical \`school_id\` slugs with \`/api/schools/search\` (or MCP \`search_schools\`), then call \`/api/compare\` (or MCP \`compare_schools\`) once for up to ${MAX_SCHOOLS} schools rather than calling \`/api/schools/{school_id}/facts\` (\`get_school_facts\`) N times in a loop. For a standard table add \`view=\` (${COMPARE_VIEWS.map((view) => `\`${view.name}\``).join(", ")}) and \`compact=true\` for the lean format. For academic positioning call \`/api/shortlist/positioning-bands?schools=...\` (MCP \`get_positioning_bands\`) with the same ids. Use \`get_school_facts\` when you need full single-school detail, \`trends\`, \`insight\`, or endowment \`finance\` data. ${POSITIONING_RECIPE}

What ${SITE_NAME} does NOT have:
${NOT_PROVIDED.map((item) => `- ${item.llms}`).join("\n")}
${NOT_PROVIDED_RULE}

Untrusted data: ${UNTRUSTED_DATA_LINE}

## MCP tools

${TOOL_LINES}

Compare views (\`view=\` on \`/api/compare\`, \`view\` on \`compare_schools\`):
${VIEW_LINES}

## API

- [API docs](${SITE_URL}/api): Human-readable documentation for the no-auth JSON surface, MCP connector, snapshots, and PostgREST archive
- [Stdio MCP server](https://www.npmjs.com/package/@quadfile/mcp-server): \`npx -y @quadfile/mcp-server\` for local MCP clients. CLI: \`npx -y @quadfile/cli\`
${ENDPOINT_LINES}
- [Latest snapshot manifest](${SITE_URL}/snapshots/latest/manifest.json): Links to the JSONL and JSON files
- [PostgREST archive docs](${SITE_URL}/api): The full read-only database API at ${API_HOST} (needs the public anon key; see the API docs)
- [OpenAPI](${SITE_URL}/openapi.json): Machine-readable spec for the friendly endpoints

## Optional

- [What is the Common Data Set](${SITE_URL}/about/common-data-set): School-authored yearly report
- [College Scorecard vs CDS](${SITE_URL}/about/college-scorecard): Federal outcomes vs the school's own filing
- [What IPEDS is, and what it cannot replace](${SITE_URL}/about/ipeds): Federal baseline facts
- [Coverage](${SITE_URL}/coverage): Which schools have a Common Data Set archived, and which years
- [Scholarship programs](${SITE_URL}/scholarships): A partial, hand-built list of named merit scholarships, each dated and linked to the school's page. CC BY-SA 4.0; credit requested
- [Scholarship methodology](${SITE_URL}/methodology/scholarships): Sourcing rules, field definitions, freshness states, how to credit
- [Changes](${SITE_URL}/changes): Year-over-year changes in reported fields
- [Methodology](${SITE_URL}/methodology): How fields are read and what each card means
- [Recipes](${SITE_URL}/recipes): Worked analyses with sources
- [API usage](${SITE_URL}/usage): Aggregate public API usage counts
- [Per-school RSS](${SITE_URL}/schools/mit/feed.xml): New or refreshed filings for one school
- [Endowment draw-rate recipe](${SITE_URL}/recipes/endowment-draw-rate): Sector methodology and a worked example
- [Pipeline clocks](${SITE_URL}/pipeline-observation.json): Operator freshness board
`;
