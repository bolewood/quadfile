# Quadfile MCP server

Read-only MCP wrapper for the public Quadfile friendly API.

**Default path:** paste `https://www.quadfile.org/api/mcp` as a Claude
custom connector (Settings → Connectors → Add custom connector). Streamable
HTTP, no API key. That is the URL for web, desktop, mobile, and Cowork.
The hosted endpoint is listed in the official MCP Registry as
`org.quadfile/quadfile` ([`server.json`](https://github.com/bolewood/quadfile/blob/main/server.json) at the repository root).

This package is the same server over stdio, for Claude Code, Claude Desktop
and other local MCP clients. One Node file, no dependencies, Node 20 or
newer. Stdio is newline-delimited JSON-RPC. It is listed in the MCP Registry
next to the hosted endpoint, under the same name.

Claude Code:

```bash
claude mcp add quadfile -- npx -y @quadfile/mcp-server
```

Claude Desktop: add this to `claude_desktop_config.json` (macOS:
`~/Library/Application Support/Claude/claude_desktop_config.json`; Windows:
`%APPDATA%\Claude\claude_desktop_config.json`), then fully quit and reopen
Claude:

```json
{
  "mcpServers": {
    "quadfile": {
      "command": "npx",
      "args": ["-y", "@quadfile/mcp-server"]
    }
  }
}
```

If Claude reports `spawn npx ENOENT`, set `command` to the path that
`which npx` prints. To skip `npx`, run `npm install -g @quadfile/mcp-server`
and use `"command": "quadfile-mcp"` with no `args`. The package also installs
`collegedata-mcp`, an alias kept from before the rename. It is deprecated and
may be removed in a later release; use `quadfile-mcp`.

`QUADFILE_BASE_URL` is optional and defaults to `https://www.quadfile.org`.
Point it at `http://localhost:3000` when developing the friendly API locally.
`QUADFILE_API_BASE`, `COLLEGEDATA_BASE_URL` and `COLLEGEDATA_API_BASE` still
work, in that order after `QUADFILE_BASE_URL`.

On `initialize` and `tools/list` the server asks the hosted `POST /api/mcp`
for the current instructions and tool list (3-second timeout), so new compare
views and field keys reach you without a package update. A hosted answer is
kept for the life of the process. If the site cannot be reached, times out,
or answers with anything unexpected, the server uses the copy bundled in this
package instead, silently, and asks the site again a minute later, in the
background; when that brings a different tool list it sends
`notifications/tools/list_changed`, so a client that lists tools once per
session picks up the hosted list without reconnecting. A hosted
tool this package cannot run yet is left out of the list, and a hosted
argument this package does not pass on is left out of the tool's schema until
a package update. These fetches identify themselves as `mcp-stdio-proxy`, so
they are counted apart from hosted connector use.

`QUADFILE_MCP_MANIFEST_TIMEOUT_MS` (default 3000) and
`QUADFILE_MCP_MANIFEST_RETRY_MS` (default 60000) change the timeout and the
retry wait; a value that is not a positive number uses the default.

Tools (the same six as the hosted endpoint, defined in [`web/src/lib/mcp/manifest.ts`](https://github.com/bolewood/quadfile/blob/main/web/src/lib/mcp/manifest.ts)):

- `search_schools` (`query`, optional `limit`)
- `get_school_facts` (`school_id`, optional `categories`)
- `compare_schools` (`school_ids`, optional `view`, `categories`, `fields`, `compact`)
- `get_source_documents` (`school_id`)
- `get_field_dictionary` (optional `category`)
- `get_positioning_bands` (`school_ids` only): published SAT/ACT bands,
  average GPA, admit rates, caveats and the `/match` rules. It never takes a
  student's scores or GPA; apply the rules on your side.

The `finance` category (endowment values and spending) is available through `get_school_facts` and `get_field_dictionary`, not `compare_schools`.

The server does not use a service-role key and exposes no write tools.
`api.quadfile.org` is PostgREST, not MCP — do not paste that host as a
connector URL.

## Developing

From a clone of this repository, run the file directly and run the tests:

```bash
git clone https://github.com/bolewood/quadfile.git
cd quadfile/packages/mcp-server
node bin/collegedata-mcp.js
npm test
```

To point Claude Desktop at a clone, use `"command": "node"` with the
**absolute path** to `packages/mcp-server/bin/collegedata-mcp.js` as the only
argument.

## Using the data?

Tell us what you're building, researching, or using in your work.
A link and a sentence are plenty: https://www.quadfile.org/feedback.
You can also [open an issue](https://github.com/bolewood/quadfile/issues)
or [star this repository](https://github.com/bolewood/quadfile).
No account or response is required to use the data.
