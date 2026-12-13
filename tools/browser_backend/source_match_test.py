"""#712: the shared match cases (the TypeScript and SQL copies run them too) and the paged artifact read."""
from __future__ import annotations

import json
import unittest
from pathlib import Path

from tools.browser_backend import project_browser_data as pbd
from tools.browser_backend.source_match import extraction_matches_source

CASES = json.loads((Path(__file__).with_name("fixtures") / "source_match_cases.json").read_text())["cases"]


class SharedCases(unittest.TestCase):
    def test_every_case_in_either_source_order(self):
        for case in CASES:
            sources = [{**s, "kind": "source"} for s in case["sources"]]
            for rows in (sources, sources[::-1]):
                with self.subTest(case["name"]):
                    got = extraction_matches_source(case["canonical"], case["document_sha"], rows)
                    self.assertEqual(got, case["matches"])


class _CappedClient:
    """cds_artifacts behind a REST API that returns at most 1000 rows, in the order asked for."""

    def __init__(self, rows):
        self.rows = rows

    def table(self, _name):
        return _Query(self.rows)


class _Query:
    def __init__(self, rows, order=(), span=None):
        self.rows, self._order, self.span = rows, order, span
        self.data = None

    def _with(self, rows=None, order=None, span=None):
        return _Query(self.rows if rows is None else rows, self._order if order is None else order, span or self.span)

    def select(self, _columns):
        return self

    def eq(self, column, value):
        return self._with(rows=[r for r in self.rows if r.get(column) == value])

    def neq(self, column, value):
        return self._with(rows=[r for r in self.rows if r.get(column) != value])

    def in_(self, column, values):
        return self._with(rows=[r for r in self.rows if r.get(column) in values])

    def order(self, column):
        return self._with(order=(*self._order, column))

    def range(self, start, end):
        return self._with(span=(start, end))

    def execute(self):
        start, end = self.span or (0, 999)
        ordered = sorted(self.rows, key=lambda r: tuple(str(r[c]) for c in self._order))
        self.data = ordered[start : min(end + 1, start + 1000)]
        return self


class PagedRead(unittest.TestCase):
    def test_a_source_past_the_row_cap_is_still_read(self):
        def row(i, kind, sha, created_at):
            return {"id": f"{i:05d}", "document_id": "d", "kind": kind, "producer": "p", "sha256": sha,
                    "created_at": created_at, "notes": {}}

        rows = [row(i, "source", "old", f"2026-01-01T00:{i // 60:02d}:{i % 60:02d}+00:00") for i in range(1500)]
        rows += [row(2000, "source", "now", "2026-02-01T00:00:00+00:00"),
                 row(3000, "canonical", None, "2026-03-01T00:00:00+00:00")]
        got = pbd.fetch_artifacts(_CappedClient(rows), "d")
        self.assertEqual(len(got), 1502)
        canonical = next(a for a in got if a["kind"] == "canonical")
        self.assertTrue(extraction_matches_source(canonical, "now", got))


if __name__ == "__main__":
    unittest.main()
