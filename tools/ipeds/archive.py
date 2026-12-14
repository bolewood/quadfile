"""Offline, lossless IPEDS research copies and PostgreSQL parity fingerprints."""
from __future__ import annotations

import csv
import hashlib
import json
import tempfile
from pathlib import Path


def fingerprint(lines):
    digest = hashlib.sha256()
    for line in lines:
        digest.update(hashlib.sha256(line.encode("utf-8")).digest())
    return digest.hexdigest()


def raw_fingerprint(rows):
    """Mirror jsonb::text for flat text records, including PostgreSQL key order."""
    keyed = {}
    for row in rows:
        uid = int(row["UNITID"])
        if uid in keyed:
            raise ValueError(f"Duplicate UNITID {uid} in single-row export")
        keyed[uid] = row
    return fingerprint(json.dumps(dict(sorted(keyed[k].items(),
        key=lambda item: (len(item[0].encode()), item[0].encode()))),
        ensure_ascii=False) for k in sorted(keyed))


def export_table(source: Path, directory: Path):
    """Keep original header, empty strings, leading zeroes and all survey columns."""
    import duckdb

    directory.mkdir(parents=True, exist_ok=True)
    with source.open("rb") as f:
        sha = hashlib.file_digest(f, "sha256").hexdigest()
    target = directory / f"{source.stem}-{sha}.parquet"
    with tempfile.TemporaryDirectory(dir=directory) as tmp, duckdb.connect() as db:
        db.execute("set threads=2")
        out = target if target.exists() else Path(tmp) / "snapshot.parquet"
        with source.open(encoding="utf-8-sig", newline="") as f:
            reader = csv.reader(f)
            header = next(reader)
            if len(set(h.upper() for h in header)) != len(header):
                raise ValueError("duplicate column names")
            if not out.exists():
                db.read_csv(str(source), header=True, all_varchar=True, delimiter=",",
                            force_not_null=header).write_parquet(str(out), compression="zstd")
            result = db.execute("select * from read_parquet(?)", [str(out)])
            if [col[0] for col in result.description] != header:
                raise ValueError("Parquet header mismatch")
            count = 0
            for count, row in enumerate(reader, 1):
                if tuple(row) != result.fetchone():
                    raise ValueError(f"Parquet mismatch at row {count}")
            if result.fetchone() is not None or not count:
                raise ValueError("Parquet row count mismatch")
        if out != target:
            target.hardlink_to(out)
    return target, count


def fact_fingerprints(facts):
    """Compare projected values and disclosure flags by table and field."""
    from collections import defaultdict
    from decimal import Decimal

    groups = defaultdict(list)
    for fact in facts:
        groups[fact["source_table"], fact["field_key"]].append(fact)

    def line(row):
        value = row["value_numeric"]
        if value is not None:
            value = format(Decimal(str(value)), "f")
            if "." in value:
                value = value.rstrip("0").rstrip(".")
            if value == "-0":
                value = "0"
        return json.dumps([row["unitid"], row["source_variable"], value, row["value_text"],
                           row["value_label"], row["quality_flag"], row["imputation_flag"],
                           row["public_visible"]], ensure_ascii=False)

    result = {}
    for key, rows in groups.items():
        rows.sort(key=lambda r: (r["unitid"], r["source_variable"]))
        result[key] = (len(rows), fingerprint(map(line, rows)))
    return result


def verify_release(directory: Path, release: dict):
    """Replay one private catalog entry entirely offline, including withheld rows."""
    import duckdb
    from .metadata import parse_tablesdoc, sha256_file
    from .mappings import fact_mappings_for_data_year, resolve_fact_mappings_for_columns
    from .project import project_rows_to_facts

    def checked(item):
        path = (directory / item["file"]).resolve()
        if not path.is_relative_to(directory.resolve()) or sha256_file(path) != item["sha256"]:
            raise ValueError(f"Archive checksum mismatch: {item['file']}")
        return path

    doc = parse_tablesdoc(checked(release["metadata"]))
    year = release["data_year"]
    mappings = resolve_fact_mappings_for_columns(fact_mappings_for_data_year(year), doc.columns)
    data = {}
    with duckdb.connect() as db:
        db.execute("set threads=2")
        for table, item in release["tables"].items():
            result = db.execute("select * from read_parquet(?)", [str(checked(item))])
            columns = [c[0].upper() for c in result.description]
            rows = [dict(zip(columns, row)) for row in result.fetchall()]
            if len(rows) != item["rows"] or raw_fingerprint(rows) != item["raw_fingerprint"]:
                raise ValueError(f"Raw data mismatch: {table}")
            data[table] = rows
    facts = project_rows_to_facts(
        data, mappings, doc.columns, doc.value_labels,
        release_id=release["release_id"], collection_year=release["collection_year"],
        data_year=year, release_type=release["release_type"],
    )
    expected = {(t, field): (n, sha) for t, field, n, sha in release["facts"]}
    actual = fact_fingerprints(facts)
    changed = sorted(k for k in expected.keys() | actual.keys() if expected.get(k) != actual.get(k))
    if changed:
        raise ValueError(f"Projection mismatch: {changed}")
    return len(facts)


if __name__ == "__main__":
    import argparse

    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(required=True, dest="command")
    export = commands.add_parser("export")
    export.add_argument("csv", type=Path)
    export.add_argument("directory", type=Path)
    verify = commands.add_parser("verify")
    verify.add_argument("catalog", type=Path)
    args = parser.parse_args()
    if args.command == "export":
        print(*export_table(args.csv, args.directory))
    else:
        for release in json.loads(args.catalog.read_text()):
            print(release["collection_year"], verify_release(args.catalog.parent, release), flush=True)
