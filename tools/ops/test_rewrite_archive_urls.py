import io
import json
import unittest
import urllib.parse

from tools.ops.rewrite_archive_urls import Rest, new_url, run

OLD = "https://www.collegedata.fyi/schools/a/2024-25"


class Fake:
    """The three tables, enough of PostgREST for the tool."""

    def __init__(self):
        self.tables = {
            "school_browser_rows": [{"document_id": "d1", "archive_url": OLD},
                                    {"document_id": "d2", "archive_url": new_url(OLD)}],
            "cds_fields": [{"document_id": "d1", "archive_url": OLD}, {"document_id": "d1", "archive_url": OLD}],
            "cds_documents": [{"id": "d1"}, {"id": "d3"}],
            "cds_field_change_events": [{"id": "e1", "from_archive_url": OLD, "to_archive_url": None}],
        }
        self.writes = []

    def __call__(self, request, timeout=0):
        url = urllib.parse.urlsplit(request.full_url)
        table = url.path.rsplit("/", 1)[1]
        params = dict(urllib.parse.parse_qsl(url.query))
        rows = self.tables[table]
        for key, value in params.items():
            op, _, want = value.partition(".")
            if key in ("select", "order", "limit", "offset", "or", "extraction_status"):
                continue
            if op == "eq":
                rows = [r for r in rows if r.get(key) == want]
            elif op == "like":
                rows = [r for r in rows if want.strip("*") in (r.get(key) or "")]
        if request.get_method() == "PATCH":
            self.writes.append(table)
            for row in rows:
                row.update(json.loads(request.data))
            rows = []
        response = io.BytesIO(json.dumps(rows).encode())
        response.headers = {"Content-Range": f"0-0/{len(rows)}"}
        return response


class RewriteTests(unittest.TestCase):
    def test_dry_run_counts_and_writes_nothing(self):
        fake = Fake()
        counts = run(Rest("https://api", "k", 0, fake), apply=False)
        self.assertEqual(fake.writes, [])
        self.assertEqual(
            (counts["school_browser_rows"], counts["cds_fields"], counts["cds_field_change_events.from_archive_url"]),
            (1, 2, 1),
        )

    def test_apply_leaves_no_old_url(self):
        fake = Fake()
        run(Rest("https://api", "k", 0, fake), apply=True)
        self.assertNotIn("collegedata.fyi", json.dumps(fake.tables))

    def test_an_unknown_old_shape_raises(self):
        with self.assertRaises(ValueError):
            new_url("http://collegedata.fyi/x")


if __name__ == "__main__":
    unittest.main()
