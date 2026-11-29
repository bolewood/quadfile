# Quadfile CLI

Thin command-line wrapper for the public Quadfile friendly API (`/api/schools/search`, `/api/schools/{id}/facts`, `/api/compare`, `/api/schools/{id}/sources`, `/api/fields`, and the `/snapshots/latest/` files). One Node file, no dependencies, Node 20 or newer.

Run it without installing:

```bash
npx -y @quadfile/cli search mit
```

Or install the `quadfile` command:

```bash
npm install -g @quadfile/cli
quadfile facts mit --categories admissions,cost
```

The package also installs `collegedata`, an alias for `quadfile` kept from before the rename. It is deprecated and may be removed in a later release; use `quadfile`.

## Commands

| Command | What it does |
|---|---|
| `search <query> [--format json]` | Find canonical `school_id`s by name, alias, city or state. |
| `facts <school_id> [--categories admissions,cost,outcomes] [--format json\|table]` | Source-labeled facts for one school. Categories: `identity`, `admissions`, `enrollment`, `cost`, `aid`, `finance`, `outcomes`, `sources`. |
| `compare <school_id...> [--categories ...] [--fields applied,admitted] [--format json\|csv\|table]` | Side-by-side facts for several schools. |
| `sources <school_id>` | Source documents, archive URLs, federal release metadata and coverage status (always JSON). |
| `fields [--category admissions] [--format json\|table]` | The field dictionary. |
| `export <snapshot> [--format jsonl\|json]` | Prints a public data file from `/snapshots/latest/`: `schools`, `school_facts` and `sources` as `jsonl`; `field_dictionary` as `json`. |

`--format` defaults to `table` in a terminal and `json` when piped. For `export`, `--format` is the file extension, so it defaults to `jsonl`; the `duckdb` extension is not served. `help` or `--help` prints usage.

```bash
quadfile facts mit --categories admissions,cost
quadfile compare mit yale university-of-chicago --format csv
quadfile export schools > schools.jsonl
```

Set `QUADFILE_API_BASE` (default `https://www.quadfile.org`) to point at a preview or local server. Requests carry `cd_client=cli`, the CLI version and the command name so usage can be attributed (see [`docs/api-usage-attribution.md`](https://github.com/bolewood/quadfile/blob/main/docs/api-usage-attribution.md)).

## Developing

From a clone of this repository, run the file directly and run the tests:

```bash
git clone https://github.com/bolewood/quadfile.git
cd quadfile/packages/cli
node bin/collegedata.js search mit
npm test
```

## Using the data?

Tell us what you're building, researching, or using in your work.
A link and a sentence are plenty: https://www.quadfile.org/feedback.
You can also [open an issue](https://github.com/bolewood/quadfile/issues)
or [star this repository](https://github.com/bolewood/quadfile).
No account or response is required to use the data.
