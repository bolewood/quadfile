"""A preflight comparison cannot substitute for a release decision."""
from copy import deepcopy
from hashlib import sha256
import unittest

from tools.editions.replacement import check_replacement


class Replacement(unittest.TestCase):
    def test_fresh_review(self):
        parts = [b"one", b"two"]
        url = "https://example.edu/cds.pdf"
        provenance = "school_direct"
        old = "a" * 64
        doc = dict(id="d", school_id="school", cds_year="2025-26", detected_year=None, removed_at=None,
                   source_sha256=old, participation_status="published", source_gone_at=None,
                   data_quality_flag=None, sub_institutional=None)
        source = dict(id="s", document_id="d", sha256=old, kind="source")
        hold = dict(reason="different_bytes", prior_artifact_id="s", prior_sha256=old,
                    document_id="d", school_id="school", cds_year="2025-26",
                    source_url=url, source_provenance=provenance,
                    incoming_sha256=sha256(b"combined").hexdigest(),
                    notes={"source_package": {"parts": [{"sha256": sha256(p).hexdigest()} for p in parts]}})
        original = deepcopy(hold)
        evidence = dict(body=b"combined", parts=parts, url=url, provenance=provenance,
                        rights_confirmed=True, suppression_clear=True, document=doc, source=source)
        check_replacement(hold, **evidence)
        check_replacement(hold | {"notes": {}}, **(evidence | {"parts": []}))
        for change in (dict(rights_confirmed=False), dict(suppression_clear=None),
                       dict(body=None), dict(body=b"changed"), dict(url=url+"?2"),
                       dict(provenance="operator_manual"), dict(parts=[]), dict(parts=parts[::-1]),
                       dict(source=source | {"id": "other"}), dict(document=doc | {"source_sha256": "b"*64}),
                       dict(document=doc | {"participation_status": "withdrawn"}),
                       dict(document=doc | {"data_quality_flag": "wrong_file"})):
            with self.subTest(change=change), self.assertRaises(ValueError):
                check_replacement(hold, **(evidence | change))
        self.assertEqual(hold, original)
