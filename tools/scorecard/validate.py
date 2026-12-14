"""Release validation for the Scorecard loader (PRD 050, "Release validation").

Checks 1-5. Every function returns its failures as strings naming the check and
the variable; an empty list is a pass. Nothing here writes anywhere. The loader
(``refresh_summary.py``) refuses to write unless checks 1-4 pass and rolls back
unless check 5 does.
"""

from __future__ import annotations

import collections
import contextlib
import csv
import datetime as dt
import hashlib
import io
import re
import zipfile
from dataclasses import dataclass, field
from decimal import Decimal, InvalidOperation
from pathlib import Path, PurePosixPath
from typing import Any, Iterable, Iterator, Mapping

from tools.scorecard.columns import (
    BOOL_COLUMNS, COLUMNS, SAME_PERIOD_GROUPS, Column, ColumnOverflow,
    to_column_type)
from tools.scorecard.dictionary import Dictionary, DictionaryError, Period, parse_period

csv.field_size_limit(10**9)

MISSING = frozenset({"", "NA", "NULL"})
SUPPRESSED = frozenset({"PS", "PrivacySuppressed"})

# A comparison with fewer rows than this is too little evidence to pass.
MIN_ROWS = 100
NET_PRICE_MATCH_SHARE = 0.99

Rows = dict[str, dict[str, str]]  # UNITID -> {column: raw CSV string}


class InputError(ValueError):
    pass


def is_null(raw: str | None) -> bool:
    return raw is None or raw.strip() in MISSING or raw.strip() in SUPPRESSED


def same_value(a: str, b: str) -> bool:
    """Exact equality: numbers as numbers, suppression tokens as each other."""
    if a in SUPPRESSED or b in SUPPRESSED:
        return a in SUPPRESSED and b in SUPPRESSED
    try:
        return float(a) == float(b)
    except ValueError:
        return a == b


# ── input files ─────────────────────────────────────────────────────────


@contextlib.contextmanager
def _open_member(source: Path, basename_pattern: str, binary: bool = False) -> Iterator[Any]:
    """Text (or binary) handle for the one file in a .zip or directory whose base name
    matches. The folder name inside a federal zip is not checked."""
    regex = re.compile(basename_pattern)
    if source.is_dir():
        found = [p for p in source.rglob("*") if p.is_file() and regex.fullmatch(p.name)]
        if len(found) != 1:
            raise InputError(f"{source}: expected one file matching {basename_pattern}, found {len(found)}")
        with (open(found[0], "rb") if binary
              else open(found[0], encoding="utf-8-sig", newline="")) as handle:
            yield handle
        return
    with zipfile.ZipFile(source) as z:
        names = [
            n for n in z.namelist()
            if not n.startswith("__MACOSX/") and regex.fullmatch(PurePosixPath(n).name)
        ]
        if len(names) != 1:
            raise InputError(f"{source}: expected one file matching {basename_pattern}, found {len(names)}")
        with z.open(names[0]) as member:
            yield member if binary else io.TextIOWrapper(member, encoding="utf-8-sig", newline="")


def _read_rows(handle: Any, columns: Iterable[str], label: str) -> Rows:
    reader = csv.reader(handle)
    header = next(reader)
    index = {name: i for i, name in enumerate(header)}
    wanted = list(dict.fromkeys(["UNITID", *columns]))
    missing = [c for c in wanted if c not in index]
    if missing:
        raise InputError(f"{label} is missing {len(missing)} columns: {', '.join(missing)}")
    picks = [(c, index[c]) for c in wanted]
    out: Rows = {}
    for line in reader:
        row = {c: line[i] for c, i in picks}
        out[row["UNITID"]] = row  # last row wins, as the upsert would
    return out


def read_csv(source: Path, columns: Iterable[str]) -> Rows:
    """The Most-Recent CSV, given as the .csv itself or the release .zip."""
    if source.suffix.lower() == ".csv":
        with open(source, encoding="utf-8-sig", newline="") as handle:
            return _read_rows(handle, columns, str(source))
    with _open_member(source, r"Most-Recent[^/]*\.csv") as handle:
        return _read_rows(handle, columns, str(source))


def csv_sha256(source: Path) -> str:
    """SHA-256 of the CSV itself: the file, or the member inside the zip. The
    zip has its own, different hash."""
    digest = hashlib.sha256()
    if source.suffix.lower() == ".csv":
        context = open(source, "rb")
    else:
        context = _open_member(source, r"Most-Recent[^/]*\.csv", binary=True)
    with context as handle:
        for block in iter(lambda: handle.read(1 << 20), b""):
            digest.update(block)
    return digest.hexdigest()


def release_stamp(csv_path: Path) -> dt.date | None:
    """'…_06102026.zip' -> 2026-06-10."""
    m = re.search(r"_(\d{8})\.(?:csv|zip)$", csv_path.name)
    if not m:
        return None
    try:
        return dt.datetime.strptime(m.group(1), "%m%d%Y").date()
    except ValueError:
        return None


# ── check 1: every column has a parsed period ───────────────────────────


@dataclass(frozen=True)
class ColumnPeriod:
    column: Column
    period: Period
    cohort_map_text: str
    merged_file: str | None


def coverage_losses(rows: Rows, previous: Rows) -> dict[str, tuple[int, int, int]]:
    """Lost, previously known and gained, for the same institutions and stored columns.

    Count false and zero as observations. Switching between PUB and PRIV
    sources is not a loss when the stored measure is still available.
    """
    overlap = rows.keys() & previous.keys()
    losses = {}
    for column in COLUMNS:
        known = {i for i in overlap if expected_value(column, previous[i]) is not None}
        current = {i for i in overlap if expected_value(column, rows[i]) is not None}
        if known - current:
            losses[column.name] = (len(known - current), len(known), len(current - known))
    return losses


def check1(
    dictionary: Dictionary, columns: tuple[Column, ...] = COLUMNS
) -> tuple[dict[str, ColumnPeriod], list[str]]:
    periods: dict[str, ColumnPeriod] = {}
    failures: list[str] = []
    for column in columns:
        entries = [dictionary.cohort_map.get(v) for v in column.variables]
        absent = [v for v, e in zip(column.variables, entries) if e is None]
        if absent:
            failures += [f"check 1: {v}: not in the dictionary's cohort map" for v in absent]
            continue
        texts = " | ".join(dict.fromkeys(e.text for e in entries))
        files = list(dict.fromkeys(e.merged_file for e in entries))
        if column.unverified_reason:
            periods[column.name] = ColumnPeriod(
                column, Period("unverified", ""), texts, files[0] if len(files) == 1 else None
            )
            continue
        parsed: list[Period] = []
        for variable, entry in zip(column.variables, entries):
            try:
                parsed.append(parse_period(entry.text, column.kind))
            except DictionaryError as exc:
                failures.append(f"check 1: {variable}: {exc}")
        if len(parsed) != len(column.variables):
            continue
        if len(set(parsed)) != 1 or len(files) != 1:
            failures.append(
                f"check 1: {' and '.join(column.variables)}: source variables of "
                f"{column.name} map to different periods or merged files"
            )
            continue
        if files[0] is None and column.kind != "as_of":
            failures.append(f"check 1: {column.variables[0]}: cohort map names no merged file")
            continue
        periods[column.name] = ColumnPeriod(column, parsed[0], texts, files[0])
    for group in SAME_PERIOD_GROUPS:
        members = [periods[n] for n in group if n in periods]
        if len({(m.period, m.merged_file) for m in members}) > 1:
            names = ", ".join(v for m in members for v in m.column.variables)
            failures.append(f"check 1: {names}: must all carry one period and merged file")
    return periods, failures


# ── check 2: values and labels move together ────────────────────────────


@dataclass
class Previous:
    release_date: dt.date
    rows: Rows
    dictionary: Dictionary


def check2_dates(
    release_date: dt.date,
    csv_path: Path,
    dictionary: Dictionary,
    previous: Previous | None,
    errata_reason: str | None,
) -> list[str]:
    failures = []
    stamp = release_stamp(csv_path)
    if stamp is None:
        failures.append(
            f"check 2: {csv_path.name} carries no _MMDDYYYY date stamp; pass the release's "
            "dated CSV or zip"
        )
    elif stamp != release_date:
        failures.append(f"check 2: --release-date {release_date} is not the file's stamp {stamp}")
    if dictionary.released > release_date and not errata_reason:
        failures.append(
            f"check 2: dictionary released {dictionary.released}, after the data file "
            f"({release_date}); a federal errata needs --errata-dictionary <reason>"
        )
    if previous and dictionary.released < previous.dictionary.released:
        failures.append(
            f"check 2: dictionary released {dictionary.released} is older than the previous "
            f"load's ({previous.dictionary.released})"
        )
    return failures


def check2_values(
    rows: Rows,
    dictionary: Dictionary,
    previous: Previous,
    check4_passed: set[str],
    restated: Mapping[str, str] | None = None,
    columns: tuple[Column, ...] = COLUMNS,
    min_rows: int = MIN_ROWS,
) -> tuple[list[str], dict[str, int]]:
    restated = restated or {}
    failures: list[str] = []
    counts = {"compared": 0, "exempt_as_of": 0}
    for column in columns:
        for variable in column.variables:
            if column.kind == "as_of":
                counts["exempt_as_of"] += 1
                continue
            entry = dictionary.cohort_map.get(variable)
            before = previous.dictionary.cohort_map.get(variable)
            if entry is None:
                continue  # check 1 reports it
            comparable = changed = 0
            for unitid, row in rows.items():
                old = previous.rows.get(unitid)
                if old is None or is_null(row[variable]) or is_null(old[variable]):
                    continue
                comparable += 1
                changed += not same_value(row[variable], old[variable])
            if comparable < min_rows:
                failures.append(
                    f"check 2: {variable}: only {comparable} rows comparable with the previous "
                    f"release (needs {min_rows})"
                )
                continue
            counts["compared"] += 1
            text_changed = before is None or before.text != entry.text
            if not text_changed and changed / comparable > 0.5 and column.name not in restated:
                failures.append(
                    f"check 2: {variable}: values changed on {changed:,} of {comparable:,} rows "
                    "but its cohort map text did not (stale dictionary, or a restatement that "
                    f"needs --restated-period {column.name} <reason>)"
                )
            elif text_changed and (comparable - changed) / comparable >= 0.99:
                merged_moved = before is None or before.merged_file != entry.merged_file
                if not (merged_moved and variable in check4_passed):
                    failures.append(
                        f"check 2: {variable}: cohort map text moved but "
                        f"{comparable - changed:,} of {comparable:,} values did not, and check 4 "
                        "does not confirm a new merged file"
                    )
    return failures, counts


# ── check 3: population ─────────────────────────────────────────────────


def population_variables() -> list[str]:
    return [
        f"{stem}{i}_{suffix}"
        for suffix in ("PUB", "PRIV")
        for stem in ("NPT4", "NUM4")
        for i in range(1, 6)
    ] + ["NPT4_PUB", "NPT4_PRIV"]


def check3(rows: Rows, min_rows: int = MIN_ROWS) -> tuple[list[str], dict[str, int]]:
    """NPT4 equals the NUM4-weighted average of the five brackets within $1."""
    tested = within = with_average = 0
    for row in rows.values():
        suffix = next((s for s in ("PUB", "PRIV") if not is_null(row[f"NPT4_{s}"])), None)
        if suffix is None:
            continue
        with_average += 1
        prices = [row[f"NPT4{i}_{suffix}"] for i in range(1, 6)]
        weights = [row[f"NUM4{i}_{suffix}"] for i in range(1, 6)]
        if any(is_null(v) for v in prices + weights):
            continue
        total = sum(float(w) for w in weights)
        if total <= 0:
            continue
        tested += 1
        weighted = sum(float(p) * float(w) for p, w in zip(prices, weights)) / total
        within += abs(weighted - float(row[f"NPT4_{suffix}"])) <= 1
    counts = {"with_average": with_average, "tested": tested, "within_1": within}
    failures = []
    if tested < min_rows:
        failures.append(f"check 3: NPT4: only {tested} schools report all brackets and counts")
    elif within / tested < NET_PRICE_MATCH_SHARE:
        failures.append(
            f"check 3: NPT4: the NUM4-weighted brackets match the average for only "
            f"{within:,} of {tested:,} schools"
        )
    return failures, counts


# ── check 4: every value is explained by the merged file ────────────────


@dataclass
class VariableResult:
    variable: str
    column: str
    merged_file: str
    counts: collections.Counter = field(default_factory=collections.Counter)
    breakdown: collections.Counter = field(default_factory=collections.Counter)  # (control, preddeg)
    examples: list[str] = field(default_factory=list)

    @property
    def unexplained(self) -> int:
        return (self.counts["unexplained_num"] + self.counts["unexplained_ps"]
                + self.counts["unexplained_blank"])

    @property
    def numeric(self) -> int:
        return self.counts["exact_num"] + self.counts["roll_num"] + self.counts["unexplained_num"]


def check4_variables() -> list[str]:
    """Most-Recent columns check 4 reads besides the metrics themselves."""
    return ["OPEID6", "CONTROL", "PREDDEG"]


def check4(
    rows: Rows,
    periods: Mapping[str, ColumnPeriod],
    merged: Path,
    min_rows: int = MIN_ROWS,
) -> tuple[dict[str, VariableResult], list[str]]:
    by_file: dict[str, list[tuple[str, Column]]] = collections.defaultdict(list)
    for p in periods.values():
        if p.column.kind == "as_of" or p.merged_file is None:
            continue
        for variable in p.column.variables:
            by_file[p.merged_file].append((variable, p.column))

    results: dict[str, VariableResult] = {}
    failures: list[str] = []
    for code, variables in sorted(by_file.items()):
        try:
            with _open_member(merged, rf"MERGED{code}_PP\.csv") as handle:
                federal = _read_rows(handle, ["OPEID6", *[v for v, _ in variables]], f"MERGED{code}")
        except InputError as exc:
            failures += [f"check 4: {v}: {exc}" for v, _ in variables]
            continue
        # OPEID6 -> variable -> the non-missing values any of its rows carries.
        by_opeid: dict[str, dict[str, list[str]]] = collections.defaultdict(
            lambda: collections.defaultdict(list))
        opeids = {r["OPEID6"] for r in federal.values()}
        for r in federal.values():
            for variable, column in variables:
                if column.rollup and r[variable] not in MISSING:
                    by_opeid[r["OPEID6"]][variable].append(r[variable])

        for variable, column in variables:
            result = results[variable] = VariableResult(variable, column.name, code)
            for unitid, row in rows.items():
                value = row[variable]
                own = federal.get(unitid, {}).get(variable)
                if value in MISSING:  # rule 4
                    if own is None or own in MISSING:
                        continue
                    if column.rollup and row["OPEID6"] not in opeids:
                        result.counts["blank_explained"] += 1
                        continue
                    kind = "unexplained_blank"
                else:
                    suffix = "ps" if value in SUPPRESSED else "num"
                    if own is not None and same_value(value, own):
                        result.counts[f"exact_{suffix}"] += 1
                        continue
                    if column.rollup and any(
                        same_value(value, other)
                        for other in by_opeid.get(row["OPEID6"], {}).get(variable, ())
                    ):
                        result.counts[f"roll_{suffix}"] += 1
                        continue
                    kind = f"unexplained_{suffix}"
                result.counts[kind] += 1
                result.breakdown[(row["CONTROL"], row["PREDDEG"])] += 1
                if len(result.examples) < 3:
                    result.examples.append(f"UNITID {unitid}: {value!r} vs {own!r}")
            if result.unexplained:
                split = ", ".join(
                    f"control {c}/preddeg {p}: {n}" for (c, p), n in sorted(result.breakdown.items()))
                failures.append(
                    f"check 4: {variable}: {result.unexplained:,} values unexplained by "
                    f"MERGED{code} ({split}; e.g. {'; '.join(result.examples)})"
                )
            elif result.numeric < min_rows:
                failures.append(
                    f"check 4: {variable}: only {result.numeric} numeric values comparable "
                    f"(needs {min_rows})"
                )
    return results, failures


# ── check 5: stored values equal the CSV ────────────────────────────────


def expected_value(column: Column, row: Mapping[str, str]) -> str | None:
    """The CSV string a stored column must equal, or None for missing. A split
    column takes the public variable when populated, else the private one."""
    for variable in column.variables:
        if not is_null(row[variable]):
            return row[variable].strip()
    return None


def _equals_csv(column: Column, raw: str | None, stored: Any) -> bool:
    if raw is None or stored is None:
        return raw is None and stored is None
    if column.name == "school_name":
        return stored == raw
    try:
        number = Decimal(raw)
        if column.name in BOOL_COLUMNS:
            return isinstance(stored, bool) and number == int(stored)
        if column.sql_type is not None:
            number = to_column_type(number, column.sql_type)
        return number == Decimal(str(stored))
    except InvalidOperation:
        return False


def _overflows(column: Column, raw: str) -> bool:
    try:
        to_column_type(Decimal(raw), column.sql_type)
    except ColumnOverflow:
        return True
    except InvalidOperation:
        return False
    return False


def check5(
    expected_rows: Mapping[str, Mapping[str, str]],
    stored_rows: Mapping[str, Mapping[str, Any]],
    columns: tuple[Column, ...] = COLUMNS,
) -> tuple[list[str], dict[str, int]]:
    """``expected_rows`` (raw CSV rows) and ``stored_rows`` are keyed by
    ipeds_id. Each CSV number is converted to its column's type first; the
    comparison itself has no tolerance."""
    bad: collections.Counter = collections.Counter()
    examples: dict[str, str] = {}
    absent = [i for i in expected_rows if i not in stored_rows]
    overflow: collections.Counter = collections.Counter()
    for ipeds_id, row in expected_rows.items():
        stored = stored_rows.get(ipeds_id)
        if stored is None:
            continue
        for column in columns:
            raw = expected_value(column, row)
            if column.sql_type and raw is not None and _overflows(column, raw):
                overflow[column.name] += 1
                examples.setdefault(column.name, f"{ipeds_id}: CSV {raw!r}")
                continue
            if not _equals_csv(column, raw, stored.get(column.name)):
                bad[column.name] += 1
                examples.setdefault(
                    column.name, f"{ipeds_id}: CSV {raw!r}, stored {stored.get(column.name)!r}")
    by_name = {c.name: c for c in columns}
    failures = [
        f"check 5: {' / '.join(by_name[name].variables)} ({name}): {n:,} stored values differ "
        f"from the CSV (e.g. {examples[name]})"
        for name, n in bad.items()
    ]
    failures += [
        f"check 5: {' / '.join(by_name[name].variables)} ({name}): {n:,} CSV values overflow "
        f"{by_name[name].sql_type} (e.g. {examples[name]})"
        for name, n in overflow.items()
    ]
    if absent:
        failures.append(f"check 5: {len(absent):,} rows were not stored (e.g. {absent[0]})")
    return failures, {"rows": len(expected_rows), "values_differ": sum(bad.values()), "overflows": sum(overflow.values())}
