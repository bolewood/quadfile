# Releasing the npm packages and the MCP Registry entry

Two packages are published to npm under the `@quadfile` scope:

| Package | Source | Commands | Tag prefix |
|---|---|---|---|
| `@quadfile/cli` | `packages/cli` | `quadfile` (and the deprecated alias `collegedata`) | `cli-v` |
| `@quadfile/mcp-server` | `packages/mcp-server` | `quadfile-mcp` (and the deprecated alias `collegedata-mcp`) | `mcp-server-v` |

The MCP Registry entry `org.quadfile/quadfile` is described by `server.json` at the
repository root. It lists the hosted endpoint (`https://www.quadfile.org/api/mcp`) and
the npm package `@quadfile/mcp-server`.

First releases: `@quadfile/cli` 0.1.0 and `@quadfile/mcp-server` 0.2.0 on
2026-11-29 (#571, #572), registry entry 0.3.1.

## How publishing is secured

Publishing runs only in `.github/workflows/npm-publish.yml`, with npm trusted
publishing (OIDC). No npm token is stored anywhere, and every version gets a
provenance statement. Four settings outside the repo decide who can publish; keep
them as they are:

1. **npm, each package → Settings → Trusted Publisher:** GitHub Actions,
   `bolewood` / `quadfile`, workflow `npm-publish.yml`, environment `npm-publish`,
   with **npm publish** ticked under allowed actions.
2. **npm, each package → Settings → Publishing access:** "Require two-factor
   authentication and disallow bypass 2fa tokens". Trusted publishing still works,
   because it doesn't use tokens.
3. **GitHub → Settings → Environments → `npm-publish`:** the maintainer is the
   required reviewer ("Prevent self-review" unticked, so the maintainer can approve
   their own runs); deployments are limited to branch `main` and tags `cli-v*` and
   `mcp-server-v*`.
4. **GitHub → Settings → Rules → Rulesets → `npm-publish`:** a tag ruleset on
   `cli-v*` and `mcp-server-v*` that restricts creating, moving and deleting those
   tags; only the maintainer can bypass it.

## Cutting a release

1. In a PR, bump `version` in the package's `package.json` and update its README if
   behaviour changed. The workflow refuses a version that is already on npm.
2. If it is `@quadfile/mcp-server`, also update `server.json` in the same PR:
   set `packages[0].version` to the new package version and bump the top-level
   `version` (the registry rejects a version it already has). The package test
   `packages/mcp-server/collegedata-mcp.test.js` checks that `server.json` lists the
   package under the right `mcpName`.
3. Merge to `main`.
4. Start the publish, either way:
   ```sh
   # manual dispatch from main
   gh workflow run npm-publish.yml --repo bolewood/quadfile --ref main -f package=cli
   gh workflow run npm-publish.yml --repo bolewood/quadfile --ref main -f package=mcp-server

   # or a tag on a main commit; the version must equal package.json
   git tag cli-v0.1.1 && git push origin cli-v0.1.1
   ```
5. The run's first job tests the package, checks the name and version and that the
   version is not on npm yet. The publish job then waits: open the run, click
   **Review deployments**, tick `npm-publish`, **Approve and deploy**.
6. Check it. A new version can take a few minutes to appear on the registry.
   ```sh
   npm view @quadfile/cli dist-tags --prefer-online
   npm view @quadfile/cli@<version> dist.attestations --json --prefer-online | head
   cd "$(mktemp -d)" && npx -y @quadfile/cli --help
   ```
   For the MCP server, check that `npx -y @quadfile/mcp-server` answers an MCP
   `initialize` over stdio.

## Republishing the MCP Registry entry

Do this from a fresh `main` after any change to `server.json`, and for an
`@quadfile/mcp-server` release only after the new version is visible on npm (the
registry checks the package's `mcpName` against what npm serves).

The namespace `org.quadfile` is proven by a DNS TXT record on `quadfile.org`
(`v=MCPv1; k=ed25519; p=…`). The matching private key is in the maintainer's local
`.env` as `MCP_REGISTRY_PRIVATE_KEY`; keep a copy in the password manager. Never print
it or commit it.

```sh
cd /Users/santhonys/Projects/quadfile && git switch main && git pull --ff-only
mcp-publisher login dns --domain quadfile.org \
  --private-key "$(grep '^MCP_REGISTRY_PRIVATE_KEY=' .env | cut -d= -f2-)"
mcp-publisher publish
curl -s "https://registry.modelcontextprotocol.io/v0/servers?search=org.quadfile" \
  | python3 -c "import json,sys; [print(s['server']['version'], s['_meta']['io.modelcontextprotocol.registry/official']['isLatest']) for s in json.load(sys.stdin)['servers']]"
```

The newest version should show `True`.

## If something breaks

- **Publish job fails with a 403 or "not authorized":** check the trusted publisher
  on npm (repository, workflow file name, environment name, and that **npm
  publish** is allowed). Renaming the workflow file or the environment breaks it.
- **Run never reaches the approval step, or is rejected by the environment:** it was
  started from a branch or tag the `npm-publish` environment doesn't allow.
- **Lost `MCP_REGISTRY_PRIVATE_KEY`:** generate a new ed25519 key pair, replace the
  `p=` value in the `quadfile.org` TXT record with the new public key, store the new
  private key, then log in and publish again.
- **Adding a new package under `@quadfile`:** npm attaches a trusted publisher only to
  a package that already exists. The first version has to be published by hand by an
  org owner with 2FA (in 2026 we published `0.0.0-bootstrap.0` with
  `--tag bootstrap`), then the trusted publisher is added, then the real version goes
  out through the workflow within 2 days (an unused trusted publisher expires), and
  the placeholder is deprecated and its tag removed. npm also creates a
  `0.0.0-stage` placeholder on a new package; deprecate it too. The full steps used
  for the first release are in #571.
