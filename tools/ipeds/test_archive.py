import importlib.util
import tempfile
import unittest
from pathlib import Path

from tools.ipeds.archive import export_table, raw_fingerprint, fact_fingerprints


class ArchiveTests(unittest.TestCase):
    def test_raw_order_and_duplicates(self):
        a = {"UNITID": "1", "X": "é"}
        b = {"UNITID": "2", "X": "0"}
        self.assertEqual(raw_fingerprint([a, b]), raw_fingerprint([b, dict(reversed(a.items()))]))
        with self.assertRaises(ValueError):
            raw_fingerprint([a, a])

    def test_scale_and_visibility(self):
        row = dict(source_table="ADM", field_key="count", unitid=1, source_variable="A",
                   value_numeric="10.00", value_text=None, value_label=None,
                   quality_flag="reported", imputation_flag=None, public_visible=True)
        digest = fact_fingerprints([row])
        self.assertEqual(digest, fact_fingerprints([dict(row, value_numeric=10)]))
        self.assertNotEqual(digest, fact_fingerprints([dict(row, public_visible=False)]))

    @unittest.skipUnless(importlib.util.find_spec("duckdb"), "offline archive dependency")
    def test_parquet_roundtrip(self):
        with tempfile.TemporaryDirectory() as tmp:
            csv = Path(tmp) / "ADM.csv"
            csv.write_text('UNITID,VALUE,NOTE\n001,,"a,b"\n002,0,é\n')
            target, count = export_table(csv, Path(tmp))
            self.assertEqual(count, 2)
            self.assertEqual(export_table(csv, Path(tmp)), (target, count))
            csv.write_text("UNITID,unitid\n1,2\n")
            with self.assertRaises(ValueError):
                export_table(csv, Path(tmp))
