"""The drain reads every pending row, not the first max_rows (#483)."""

import unittest

from worker import fetch_all_pages, pending_doc_priority_key

MAX_ROWS = 7  # stands in for PostgREST's max_rows (1,000 in production)


class _Result:
    def __init__(self, data):
        self.data = data


class _CappedQuery:
    """Orders and slices like PostgREST, and never returns more than MAX_ROWS."""

    def __init__(self, rows):
        self._rows = rows
        self._order: list[str] = []
        self._range: tuple[int, int] | None = None

    def order(self, column):
        self._order.append(column)
        return self

    def range(self, start, end):
        self._range = (start, end)
        return self

    def execute(self):
        rows = sorted(self._rows, key=lambda r: tuple(r[c] for c in self._order))
        if self._range is not None:
            start, end = self._range
            rows = rows[start:end + 1]
        return _Result(rows[:MAX_ROWS])


def _rows(n):
    # Alphabetically late schools hold the newest years: the case a single
    # capped read sorted by school_id loses.
    return [
        {"id": f"{i:04d}", "school_id": f"school-{i:04d}",
         "cds_year": "2025-26" if i >= n - 3 else "2019-20",
         "detected_year": None, "discovered_at": "2026-01-01T00:00:00Z"}
        for i in range(n)
    ]


class FetchAllPagesTests(unittest.TestCase):
    def test_reads_past_the_row_cap(self):
        rows = _rows(23)
        got = fetch_all_pages(lambda: _CappedQuery(rows), page_size=MAX_ROWS)
        self.assertEqual(sorted(r["id"] for r in got), sorted(r["id"] for r in rows))

    def test_exact_multiple_of_page_size_ends(self):
        rows = _rows(14)
        got = fetch_all_pages(lambda: _CappedQuery(rows), page_size=MAX_ROWS)
        self.assertEqual(len(got), 14)

    def test_newest_year_of_late_school_reaches_the_front(self):
        rows = _rows(23)
        got = fetch_all_pages(lambda: _CappedQuery(rows), page_size=MAX_ROWS)
        first = sorted(got, key=pending_doc_priority_key)[0]
        self.assertEqual(first["cds_year"], "2025-26")

    def test_single_unpaged_read_would_lose_them(self):
        # Guards the test itself: one capped read misses the late schools.
        rows = _rows(23)
        one_read = _CappedQuery(rows).order("school_id").execute().data
        self.assertNotIn("2025-26", {r["cds_year"] for r in one_read})


if __name__ == "__main__":
    unittest.main()
