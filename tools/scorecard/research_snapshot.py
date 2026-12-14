"""Optional offline copy of every federal column. Run as a module with DuckDB installed."""
import argparse
import csv
import shutil
import tempfile
from pathlib import Path

from tools.scorecard import validate


def export(archive: Path, directory: Path) -> Path:
    import duckdb

    date = validate.release_stamp(archive)
    if not date:
        raise validate.InputError("expected a dated Most-Recent institution ZIP")
    directory.mkdir(parents=True, exist_ok=True)
    target = directory / f"{date}-{validate.csv_sha256(archive)}.parquet"
    with tempfile.TemporaryDirectory(dir=directory) as tmp, duckdb.connect() as db:
        plain = Path(tmp) / "source.csv"
        out = Path(tmp) / "snapshot.parquet"
        with validate._open_member(archive, r"Most-Recent[^/]*\.csv", binary=True) as source:
            with plain.open("wb") as file:
                shutil.copyfileobj(source, file)
        with plain.open(encoding="utf-8-sig", newline="") as file:
            reader = csv.reader(file)
            header = next(reader)
            count = sum(1 for _ in reader)
        # Keep identifiers, zeroes and federal suppression tokens as written.
        db.execute("set threads=2")
        db.read_csv(str(plain), header=True, all_varchar=True, delimiter=",",
                    force_not_null=header).write_parquet(str(out), compression="zstd")
        result = db.read_parquet(str(out))
        if result.columns != header or result.count("*").fetchall()[0][0] != count:
            raise validate.InputError("Parquet shape differs from the institution CSV")
        if not target.exists():
            target.hardlink_to(out)
        elif target.read_bytes() != out.read_bytes():
            raise validate.InputError("existing snapshot differs, refusing to overwrite")
    return target


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", type=Path)
    parser.add_argument("archives", type=Path, nargs="+")
    args = parser.parse_args()
    for archive in args.archives:
        print(export(archive, args.directory))
