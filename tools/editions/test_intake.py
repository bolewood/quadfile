"""Archive event to verified receipt, offline. Every byte here is invented."""
import io
import json
import os
import re
import struct
import tempfile
import time
import unittest
import zipfile
import zlib
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest.mock import patch

from tools.editions import __main__ as cli
from tools.editions import acquisition as a
from tools.editions.exchange import Directory, Filing, decode, digest, encode
from tools.editions.feed import checked_reviews
from tools.editions.formats import Review, identify
from tools.editions.progress import evidence, progress
from tools.editions import test_exchange

SPEC = Path(__file__).resolve().parents[2] / "tests/fixtures/editions-v1"
OFFICE = "application/vnd.openxmlformats-officedocument."
HTML = b"<h2>C Admission</h2><p>Offered 8</p>"
FORMATS = ("pdf", "xls", "xlsx", "docx", "html")
POPPLER = Path("/usr/bin/pdftotext").exists()


def pdf(text=True, extra="", tag=""):
    words = f"Synthetic Common Data Set {tag} " + "first-year applicants 1204 zero blank " * 3
    draw = f"BT /F 9 Tf 9 90 Td ({words}) Tj ET" if text else "q 99 0 0 99 0 0 cm /I Do Q"
    objects = [f"<</Type/Catalog/Pages 2 0 R {extra}>>", "<</Type/Pages/Kids[3 0 R]/Count 1>>",
               "<</Type/Page/Parent 2 0 R/MediaBox[0 0 900 99]/Contents 4 0 R/Resources<</Font<</F 5 0 R>>/XObject<</I 6 0 R>>>>>>",
               f"<</Length {len(draw)}>>stream\n{draw}\nendstream", "<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>",
               f"<</Type/XObject/Subtype/Image/Width 1/Height 1/BitsPerComponent 8/ColorSpace/DeviceGray/Length 1>>stream\n{tag[:1] or 'x'}\nendstream",
               "<</FT/Tx/T(count)/V(1204)/Subtype/Widget/Rect[0 0 9 9]/P 3 0 R>>"]
    out, at = b"%PDF-1.6\n", []
    for n, body in enumerate(objects, 1):
        at.append(len(out))
        out += f"{n} 0 obj{body}endobj\n".encode()
    table = "".join(f"{n:010} 00000 n \n" for n in at)
    return out + (f"xref\n0 {len(at)+1}\n0000000000 65535 f \n{table}trailer<</Size {len(at)+1}/Root 1 0 R>>\n"
                  f"startxref\n{len(out)}\n%%EOF").encode()


def office(kind="xlsx", main=None, **parts):
    part, name = (("xl/workbook.xml", "spreadsheetml.sheet") if kind == "xlsx" else
                  ("word/document.xml", "wordprocessingml.document"))
    types = f'<Types><Override PartName="/{part}" ContentType="{main or OFFICE + name + ".main+xml"}"/></Types>'
    out = io.BytesIO()
    with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as z:
        for path, body in {"[Content_Types].xml": types, part: "<x/>", **parts}.items():
            z.writestr(path, body)
    return out.getvalue()


def xls(*records, stream="Workbook", also=()):
    book = b"".join(struct.pack("<HH", k, len(v)) + v for k, v in [(0x809, b"\0\6\5\0"), *records]).ljust(4096, b"\0")

    def entry(name, kind, start, size):
        raw = (name + "\0").encode("utf-16-le")
        return raw.ljust(64, b"\0") + struct.pack("<HB", len(raw), kind) + bytes(49) + struct.pack("<III", start, size, 0)

    folder = entry("Root Entry", 5, 0xFFFFFFFE, 0) + entry(stream, 2, 2, len(book))
    folder += b"".join(entry(n, 1, 0, 0) for n in also)
    fat = [0xFFFFFFFD, 0xFFFFFFFE, *range(3, 10), 0xFFFFFFFE]
    header = b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1".ljust(24, b"\0") + struct.pack("<HHHHH", 62, 3, 0xFFFE, 9, 6)
    header = header.ljust(44, b"\0") + struct.pack("<IIIIIIII", 1, 1, 0, 4096, 0xFFFFFFFE, 0, 0xFFFFFFFE, 0)
    header += struct.pack("<109I", 0, *[0xFFFFFFFF] * 108)
    return header + struct.pack("<128I", *fat, *[0xFFFFFFFF] * 118) + folder.ljust(512, b"\0") + book


SAMPLES = dict(pdf=pdf(), xls=xls(), xlsx=office(), docx=office("docx"), html=HTML)


class FormatTest(unittest.TestCase):
    def test_supported_bytes(self):
        for name, data in SAMPLES.items():
            self.assertEqual(identify(data), name)
        link = '<Relationships><Relationship Type="x/hyperlink" TargetMode="External" Target="https://school.edu"/></Relationships>'
        self.assertEqual(identify(office(**{"xl/_rels/workbook.xml.rels": link})), "xlsx")

    def test_unsupported_and_active_content_is_held(self):
        packed = b"%PDF-1.6 <</Type/ObjStm/Filter/FlateDecode>>stream\n" + zlib.compress(b"<</S/Java#53cript>>")
        link = '<Relationships><Relationship Type="x/oleObject" TargetMode="External"/></Relationships>'
        for data in (b"plain text", b"GIF89a", b"<svg onload=x>", b"<p>\0", b"<p><script>x</script>", b"<p onclick=x>",
                     b"<a href=' java\nscript:x'>", b"<html><meta http-equiv=refresh>", packed, pdf(extra="/A<</S/Launch>>"),
                     office(main="application/vnd.ms-excel.sheet.macroEnabled.main+xml"), office(**{"xl/vbaProject.bin": "x"}),
                     office(**{"xl/externalLinks/externalLink1.xml": "x"}), office(**{"xl/_rels/a.rels": link}),
                     office(**{"_rels/.rels": "<!DOCTYPE x><x/>"}), xls(also=["_VBA_PROJECT_CUR"]), xls(also=["EncryptedPackage"]),
                     xls((0x2F, b"\0" * 6)), xls((0x85, b"\0\0\0\0\0\1")), xls(stream="WordDocument")):
            with self.subTest(data[:60]), self.assertRaises(Review):
                identify(data)

    def test_incomplete_or_too_large_object_stream_is_held(self):
        head = b"%PDF-1.6 /ObjStm /Filter/FlateDecode stream\n"
        stream = zlib.compress(b"a" * 1000)
        with patch("tools.editions.formats.MAX_EXPANDED", 128), self.assertRaises(Review):
            identify(head + stream)
        with self.assertRaises(Review):
            identify(head + stream[:-2])

    def test_hostile_repetition_is_bounded(self):
        began = time.monotonic()
        for head, unit in ((b"%PDF-", b"/ObjStm stream\n"), (b"%PDF-", b"/Filter/ObjStm stream\nx"), (b"", b"<!-- -->"), (b"<p>", b"<!--")):
            try:
                identify(head + unit * 100_000)
            except Review:
                pass
        self.assertLess(time.monotonic() - began, 10)
        # A hidden action cannot follow an early end marker inside the stream.
        packer = zlib.compressobj(0)
        body = packer.compress(b"endstream <</S/Launch>>") + packer.flush()
        with self.assertRaises(Review):
            identify(b"%PDF-1.6 <</Type/ObjStm/Filter/FlateDecode>>stream\n" + body + b"endstream")

    def test_package_limits_and_ambiguous_objects(self):
        data = bytearray(SAMPLES["xls"])
        data[80:84] = data[76:80]
        with self.assertRaises(ValueError):
            identify(bytes(data))
        for raw in (b"%PDF-1.6 /Obj#53tm", b"%PDF-1.6 /ObjStm /DecodeParms <<>>stream\n",
                    xls((0x1AE, b"\0\0\x01\x00"))):
            with self.assertRaises(Review):
                identify(raw)

    def test_damage_is_a_failure(self):
        for data in (b"", SAMPLES["xlsx"][:-30], SAMPLES["xls"][:700], SAMPLES["xls"][:20], office(**{"../x": "x"}),
                     office(**{"_rels/.rels": "<x"})):
            with self.subTest(data[:20]), self.assertRaises(ValueError):
                identify(data)

    @unittest.skipUnless(os.getenv("EDITION_CASES"), "requires the synthetic seven-case directory")
    def test_seven_contract_cases(self):
        found = {p.parent.name: identify(p.read_bytes()) for p in Path(os.environ["EDITION_CASES"]).glob("*/source.*")}
        self.assertEqual(found, dict(flat="pdf", fillable="pdf", scan="pdf", xls="xls", xlsx="xlsx", docx="docx", html="html"))


class IntakeTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.run_dir, self.state = self.root / "run", self.root / "state"
        (self.run_dir / "sources").mkdir(parents=True)
        self.remote = Directory(self.root / "exchange")
        pins = patch.dict(cli.SCHEMAS, {n: digest((SPEC / n).read_bytes()) for n in cli.SCHEMAS})
        pins.start()
        self.addCleanup(pins.stop)
        for name in cli.SCHEMAS:
            (self.root / name).write_bytes((SPEC / name).read_bytes())
        self.policy = dict(since="2026-12-17", origins={"orchard-example": ["school.edu"]}, digests=[], ids=[], holds=[],
                           revisions={}, filings=[["orchard-example", "2025-26"]])
        self.events, self.rows, self.paths, self.blobs, self.calls = [], {}, {}, {}, []

    def add(self, data, extension="pdf", doc=None, **changes):
        """One archive write: event, current document and source artifact."""
        n = len(self.events) + 1
        doc, sha = doc or f"00000000-0000-4000-8000-{n:012}", digest(data)
        row = dict(id=doc, school_id="orchard-example", school_name="Orchard Example", cds_year="2026-27",
                   detected_year=None, source_provenance="school_direct", source_sha256=sha,
                   source_url="https://school.edu/report", participation_status="published", sub_institutional=None,
                   removed_at=None, source_gone_at=None, data_quality_flag=None)
        event = dict(id=n, document_id=doc, event_type="refreshed" if doc in self.rows else "inserted")
        self.rows[doc] = row | {k: v for k, v in changes.items() if k in row}
        event |= {k: self.rows[doc][k] for k in ("school_id", "cds_year", "source_sha256", "source_provenance")}
        self.events.append(event | {k: v for k, v in changes.items() if k in event})
        self.paths[doc] = f"orchard-example/{self.rows[doc]['cds_year']}/{sha}.{extension}"
        self.blobs[self.paths[doc]] = data
        return doc

    def get(self, table, query):
        self.calls.append(table)
        if table == "cds_publish_events":
            after, size = (int(re.search(p, query)[1]) for p in (r"id=gt\.(\d+)", r"limit=(\d+)"))
            return [e for e in self.events if e["id"] > after][:size]
        if table == "cds_documents":
            return [self.rows[d] for d in re.search(r"id=in\.\((.*)\)", query)[1].split(",")]
        doc = re.search(r"document_id=eq\.([^&]+)", query)[1]
        return [dict(storage_path=self.paths[doc], sha256=self.rows[doc]["source_sha256"], notes=None)]

    def export(self, formats=a.APPROVED):
        a.export(self.run_dir, self.policy, self.get, self.blobs.__getitem__, formats)
        return json.loads((self.run_dir / "current.json").read_bytes())

    def poll(self):
        (self.root / "history.json").write_bytes(encode(self.policy))
        return list(cli.ordinary(self.remote, self.state, self.root, self.run_dir, enabled=True))

    def deliver(self, doc, **changes):
        self.doc, self.f = doc, Filing(self.state, self.remote, self.root, doc)
        rev = self.f.latest(self.f.requests)
        request = decode((self.f.requests / f"{rev}.json").read_bytes())
        result = decode((SPEC / "result.example.json").read_bytes()) | dict(document_id=doc, revision=rev)
        result["edition"]["document"].update({k: request[k] for k in
                                              ("institution", "institution_id", "edition", "format", "source_sha256")})
        question = result["edition"]["sections"][0]["questions"][0]
        if request["format"] == "pdf":
            question["pages"] = [1]
            del question["locations"]
        return test_exchange.ExchangeTest.deliver(self, result, **changes)

    def states(self, **options):
        report = progress(self.state, self.run_dir, **options)
        self.assertTrue(all(set(r) == {"event_id", "state"} for r in report["rows"]))
        self.assertEqual([r["event_id"] for r in report["rows"]], [e["id"] for e in self.events])
        return [r["state"] for r in report["rows"]]

    @unittest.skipUnless(POPPLER, "requires Poppler")
    def test_every_format_reaches_a_receipt_for_a_new_year(self):
        docs = [self.add(SAMPLES[name], name) for name in FORMATS]
        self.export(FORMATS)
        for n, doc in enumerate(docs):
            self.assertEqual((self.poll()[-1]["state"], self.poll()[-1]["state"]), ("submitted", "pending"))
            self.assertEqual(self.states(), ["partial"] * n + ["submitted"] + ["discovered"] * (4 - n))
            request = decode(self.remote.get(f"requests/{doc}/1.json"))
            self.assertEqual((request["format"], request["edition"]), (FORMATS[n], "2026-27"))
            self.assertNotIn("supersedes", request)
            self.assertEqual(self.deliver(doc)[0], "accepted")
        self.poll()
        self.assertEqual(self.states(), ["partial"] * 5)

    @unittest.skipUnless(POPPLER, "requires Poppler")
    def test_live_policy_is_pdf_only_and_forms_pass(self):
        self.add(pdf(extra="/AcroForm<</Fields[7 0 R]>>"))
        for name in FORMATS[1:]:
            self.add(SAMPLES[name], name)
        feed = self.export()
        self.assertEqual([d["event_id"] for d in feed["documents"]], [1])
        self.assertEqual(feed["reviews"], [2, 3, 4, 5])

    @unittest.skipUnless(POPPLER, "requires Poppler")
    def test_unresolved_scan_never_blocks_the_next_filing(self):
        scan, good = pdf(text=False), pdf()
        doc = self.add(scan)
        # An earlier release had already cached and offered this file.
        (self.run_dir / "sources" / digest(scan)).write_bytes(scan)
        with patch.object(a, "poppler", return_value=b"Encrypted: no\n" + b"x" * 50):
            self.export()
        # It was staged here, but the upload never started.
        with patch.object(self.remote, "put", side_effect=OSError), self.assertRaises(OSError):
            self.poll()
        self.assertEqual(list(cli.ordinary(self.remote, self.state, self.root, self.run_dir, enabled=False)), [])
        self.add(good)
        feed = self.export()
        self.assertEqual((feed["reviews"], feed["events"][0]["reason"]), ([1], "scan"))
        self.assertEqual([r["state"] for r in self.poll()], ["review", "submitted"])
        self.assertEqual(list(self.remote.keys(f"requests/{doc}/")), [])
        self.assertEqual(self.states(), ["review", "submitted"])

    def test_delayed_event_101_is_inspected_next_pass(self):
        for n in range(100):
            self.add(HTML + str(n).encode(), "html", data_quality_flag="wrong_file")
        self.add(HTML, "html")
        first = self.export(("html",))
        self.assertEqual((first["remaining"], first["documents"], first["events"][100]["checked_at"]), (1, [], None))
        self.assertEqual(sum(e["checked_at"] == first["checked_at"] for e in first["events"]), 100)
        self.assertEqual([r["state"] for r in self.poll()], ["review"])
        self.assertEqual(self.states(now=time.time()+1801)[-1], "unknown")
        second = self.export(("html",))
        self.assertEqual([d["event_id"] for d in second["documents"]], [101])
        self.assertEqual([r["state"] for r in self.poll()], ["review", "submitted"])
        self.assertEqual(self.states(), ["review"] * 100 + ["submitted"])
        # A reboot loses the export, never the submission.
        (self.run_dir / "current.json").unlink()
        self.export(("html",))
        self.assertEqual(self.poll()[0]["state"], "pending")
        self.assertEqual(len(list(self.remote.root.glob("requests/*/*"))), 1)

    def test_events_on_one_document_share_the_cap_and_one_submission(self):
        doc = self.add(HTML, "html")
        self.events += [dict(self.events[0], id=n) for n in range(2, 151)]
        feed = self.export(("html",))
        self.assertEqual((self.calls.count("cds_artifacts"), feed["remaining"]), (1, 0))
        self.assertEqual([d["event_id"] for d in feed["documents"]], [1])
        self.assertEqual(self.poll()[0]["state"], "submitted")
        self.export(("html",))
        self.assertEqual(self.states(), ["submitted"] + ["duplicate"] * 149)
        self.assertEqual(len(list(self.remote.keys(f"requests/{doc}/"))), 1)

    def test_repeats_share_current_failure_and_never_authorize_from_last_pass(self):
        self.add(HTML, "html")
        self.events.append(dict(self.events[0], id=2))
        self.assertEqual(len(self.export(("html",))["documents"]), 1)
        with patch.object(a, "retain", side_effect=ValueError):
            feed = self.export(("html",))
        self.assertEqual([e["state"] for e in feed["events"]], ["failed", "failed"])
        self.assertFalse(feed["documents"])
        self.events[-1]["event_type"] = "unrecognized"
        self.assertFalse(self.export(("html",))["documents"])

    def test_return_to_prior_bytes_still_requires_a_predecessor(self):
        doc = self.add(HTML, "html")
        self.add(HTML + b"2", "html", doc)
        self.add(HTML, "html", doc)
        feed = self.export(("html",))
        self.assertEqual([(e["state"], e["reason"]) for e in feed["events"]],
                         [("superseded", "changed")] * 2 + [("review", "predecessor")])
        self.assertEqual(feed["documents"], [])
        self.assertEqual([r["state"] for r in self.poll()], ["review"])
        self.assertFalse(list(self.remote.keys("requests/")))

    def test_second_insert_after_changed_bytes_is_not_new(self):
        doc = self.add(HTML, "html")
        self.add(HTML + b"2", "html", doc, event_type="inserted")
        self.add(HTML, "html", doc, event_type="inserted")
        feed = self.export(("html",))
        self.assertEqual(feed["reviews"], [3])
        self.assertFalse(feed["documents"])

    def test_refresh_after_interruption_cannot_issue_the_old_insert(self):
        doc = self.add(HTML, "html")
        first = self.export(("html",))
        with patch.object(self.remote, "put", side_effect=OSError), self.assertRaises(OSError):
            self.poll()
        self.add(HTML, "html", doc)
        feed = self.export(("html",))
        self.assertEqual(feed["reviews"], [2])
        self.assertEqual(feed["documents"], [])
        self.assertEqual([r["state"] for r in self.poll()], ["review"])
        self.assertFalse(list(self.remote.keys("requests/")))
        # Even an older exporter leaving both events active cannot authorize the insert.
        feed["events"][0] = first["events"][0] | {"checked_at": feed["checked_at"]}
        feed["documents"] = first["documents"]
        with self.assertRaises(ValueError):
            checked_reviews(feed, time.time())

    def test_newer_event_voids_carried_eligibility(self):
        doc = self.add(HTML, "html")
        self.export(("html",))
        self.add(HTML, "html", doc)  # Same bytes again. The earlier inspection still no longer counts.
        with patch.object(a, "PASS_SECONDS", -1):
            feed = self.export(("html",))
        self.assertEqual(feed["events"][0]["state"], "superseded")
        self.assertIsNone(feed["events"][1]["checked_at"])
        for change in (dict(data=HTML + b"2"), dict(data=HTML + b"2", cds_year="2027-28")):
            data = change.pop("data")
            self.add(data, "html", doc, **change)
            with patch.object(a, "PASS_SECONDS", -1):  # No inspection fits in this pass.
                feed = self.export(("html",))
            self.assertEqual({e["state"] for e in feed["events"][:-1]}, {"superseded"})
            self.assertEqual((feed["events"][-1]["checked_at"], feed["documents"]), (None, []))
        self.assertEqual(self.export(("html",))["reviews"], [4])  # A revision needs an approved predecessor.
        self.assertEqual([r["state"] for r in self.poll()], ["review"])
        self.assertEqual(self.states(), ["superseded"] * 3 + ["review"])

    def test_every_provenance_and_unknown_type_is_listed(self):
        self.add(HTML, "html", source_provenance="mirror")
        self.add(HTML, "html", event_type="restored")
        self.add(HTML, "html", cds_year="unknown")
        self.add(HTML, "exe")
        self.add(HTML, "pdf")  # Extension and bytes disagree.
        self.policy["digests"] = [digest(HTML + b"old")]
        self.add(HTML + b"old", "html")
        feed = self.export(FORMATS)
        self.assertEqual([(e["state"], e["reason"]) for e in feed["events"]], [
            ("review", "provenance"), ("unknown", "event_type"), ("review", "year"), ("failed", "ValueError"),
            ("failed", "ValueError"), ("duplicate", "history")])
        self.assertEqual((feed["held"], feed["reviews"], feed["documents"]), ([2, 3, 4, 5], [3], []))

    def test_section_files_are_held_by_name(self):
        for name in ("CDS_2025-26_Section%20C.pdf", "C.pdf", "CDS_C_2526_0.pdf", "cds_2025-26_a1.pdf",
                     "C.%20First-Time%20Admission.pdf"):
            self.add(HTML, "html", source_url="https://school.edu/" + name)
        for name in ("CDS_2025-2026.pdf", "cds_2025-26_final.pdf", "common-data-set.pdf"):
            self.add(HTML, "html", source_url="https://school.edu/" + name)
        feed = self.export(("html",))
        self.assertEqual([e["reason"] for e in feed["events"]], ["scope"] * 5 + [None] * 3)

    def test_damaged_or_wrong_format_is_not_routine_review(self):
        self.add(b"<html><script>error()</script>", "pdf")
        self.add(b"wrong", "pdf")
        self.add(b"bad workbook", "xlsx")
        feed = self.export(FORMATS)
        self.assertEqual((feed["held"], feed["reviews"]), ([1, 2, 3], []))

    def test_expired_budget_does_not_hide_failed_lookup(self):
        self.add(HTML, "html")
        lookup = self.get

        def get(table, query):
            if table == "cds_documents":
                raise TimeoutError
            return lookup(table, query)

        with patch.object(self, "get", get), patch.object(a, "PASS_SECONDS", -1):
            self.assertEqual(self.export()["events"][0]["state"], "failed")

    def test_unrelated_waiting_event_cannot_hide_an_interruption(self):
        self.add(HTML, "html")
        self.export(("html",))
        with patch.object(self.remote, "put", side_effect=OSError), self.assertRaises(OSError):
            self.poll()
        self.policy["digests"].append(digest(HTML))
        self.add(HTML + b"2", "html")
        with patch.object(a, "PASS_SECONDS", -1):
            self.assertEqual(self.export(("html",))["remaining"], 1)
        with self.assertRaisesRegex(ValueError, "interrupted acquisition missing"):
            self.poll()

    def test_slow_source_is_cut_off_and_others_proceed(self):
        self.add(HTML, "html")
        self.add(HTML + b"2", "html")
        blobs = self.blobs
        self.blobs = type("Slow", (dict,), {"__getitem__": lambda s, k: time.sleep(9) if k == self.paths[
            self.events[0]["document_id"]] else dict.__getitem__(s, k)})(blobs)
        began = time.monotonic()
        with patch.object(a, "ITEM_SECONDS", 0.05):
            feed = self.export(("html",))
        self.assertLess(time.monotonic() - began, 5)
        self.assertEqual((feed["held"], [d["event_id"] for d in feed["documents"]]), ([1], [2]))

    def test_event_bound_and_order_fail_closed(self):
        self.add(HTML, "html")
        with patch.object(a, "MAX_EVENTS", 0), self.assertRaisesRegex(ValueError, "baseline"):
            self.export()
        self.events.append(self.events[0])
        with self.assertRaisesRegex(ValueError, "event ID"):
            self.export()
        self.assertFalse((self.run_dir / "current.json").exists())

    def test_bad_row_does_not_starve_a_later_filing(self):
        self.add(HTML, "html")
        self.add(HTML + b"2", "html")
        self.export(("html",))
        (self.run_dir / "sources" / digest(HTML)).unlink()
        reports = self.poll()
        self.assertEqual([r["state"] for r in reports], ["failed", "submitted"])
        with patch("builtins.print"):
            self.assertEqual(cli.report_exit(reports), 1)

    def test_live_poll_refuses_snapshot_without_ledger(self):
        import pwd
        account = pwd.getpwuid(os.getuid())
        stamp = datetime.now(timezone.utc).isoformat()
        (self.run_dir / "current.json").write_bytes(encode(dict(checked_at=stamp, documents=[], held=[], reviews=[])))
        self.run_dir.chmod(0o750)
        (self.run_dir / "sources").chmod(0o750)
        (self.run_dir / "current.json").chmod(0o640)
        (self.root / "history.json").write_bytes(encode(self.policy))
        with patch.object(cli.pwd, "getpwuid", return_value=account), self.assertRaisesRegex(ValueError, "content checks"):
            list(cli.ordinary(self.remote, self.state, self.root, self.run_dir, enabled=True, producer_home=Path(account.pw_dir)))
        with self.assertRaisesRegex(ValueError, "ledger"):
            progress(self.state, self.run_dir)

    def test_tampered_ledger_is_refused(self):
        self.add(HTML, "html")
        feed = self.export(("html",))
        now = time.time()
        self.assertEqual(checked_reviews(feed, now), [])
        for change in (dict(remaining=None), dict(events=[]), dict(held=[1]), dict(extra=1),
                       dict(events=[feed["events"][0] | dict(state="accepted")]),
                       dict(events=[feed["events"][0] | dict(checked_at=None)])):
            with self.subTest(change), self.assertRaises(ValueError):
                checked_reviews(feed | change, now)

    def test_progress_outcomes_and_age(self):
        doc = self.add(HTML, "html")
        self.add(HTML, "html")
        self.export(("html",))
        with self.assertRaises(FileNotFoundError):
            progress(self.state, self.run_dir)  # No completed poll yet.
        self.poll()
        self.assertEqual(self.states(), ["submitted", "duplicate"])
        self.assertEqual(self.deliver(doc, issue="check")[0], "exception")
        self.poll()
        self.assertEqual(self.states(), ["failed", "duplicate"])
        before = {p: p.read_bytes() for p in self.root.rglob("*") if p.is_file()}
        report = progress(self.state, self.run_dir)
        self.assertEqual(before, {p: p.read_bytes() for p in self.root.rglob("*") if p.is_file()})
        self.assertEqual(datetime.fromisoformat(report["checked_at"]).utcoffset(), timedelta(0))
        self.assertEqual(evidence(self.state, self.run_dir)["rows"][0]["revision"], 1)
        status = self.state / "status.json"
        saved = status.read_bytes()
        status.write_bytes(encode(decode(saved) | dict(checked_at="2026-12-17T00:00:00Z")))
        self.assertEqual(self.states(), ["unknown", "duplicate"])  # The poll is old, the archive check is not.
        status.write_bytes(saved)
        later = time.time() + 1801
        self.assertEqual(self.states(now=later), ["unknown", "unknown"])
        with self.assertRaisesRegex(ValueError, "future"):
            progress(self.state, self.run_dir, now=0)
        self.remote.put(f"notices/{doc}/1.json", b"notice")
        prior = evidence(self.state, self.run_dir)
        self.poll()
        after = evidence(self.state, self.run_dir)
        self.assertEqual(after["acquired_at"], prior["acquired_at"])
        self.assertLess(datetime.fromisoformat(prior["polled_at"]), datetime.fromisoformat(after["polled_at"]))
        self.assertEqual(set(progress(self.state, self.run_dir)), {"checked_at", "rows"})
        self.assertEqual(self.states(), ["withdrawn", "duplicate"])
        self.assertEqual(self.states(now=later)[0], "withdrawn")

    def test_rejected_unverified_and_later_hold(self):
        doc = self.add(HTML, "html")
        self.export(("html",))
        self.poll()
        with patch.object(self.remote, "keys", side_effect=OSError):
            self.poll()
        self.assertEqual(self.states(), ["unknown"])
        self.assertEqual(self.deliver(doc, request_sha256="0" * 64, restriction="review")[0], "exception")
        self.poll()
        self.assertEqual(self.states(), ["failed"])
        self.rows[doc]["data_quality_flag"] = "wrong_file"
        self.export(("html",))
        self.assertEqual(self.states(), ["review"])

    def test_submission_orders_after_the_poll_before_it(self):
        self.add(HTML, "html")
        self.export(("html",))
        saved, store = [], cli.store
        with patch.object(cli, "store", lambda path, data: (saved.append(decode(data)["checked_at"]), store(path, data))):
            self.poll()
        self.assertEqual(len(saved), 2)
        self.assertLess(*map(datetime.fromisoformat, saved))


if __name__ == "__main__":
    unittest.main()
