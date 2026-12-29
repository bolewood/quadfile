"""Name the v1 format from bytes. Hold encrypted, active and unsupported files. Nothing is executed."""
import io
import re
import struct
import zipfile
import zlib
from html.parser import HTMLParser
from xml.etree import ElementTree

APPROVED = ("pdf",)  # The only format cleared for live intake.
MAX_BYTES = 64 * 1024 * 1024
MAX_EXPANDED = 256 * 1024 * 1024
MAIN = {f"application/vnd.openxmlformats-officedocument.{kind}.main+xml": name for kind, name in
        (("spreadsheetml.sheet", "xlsx"), ("wordprocessingml.document", "docx"))}
ACTIVE_PART = re.compile(r"vbaproject|vbadata|activex|/embeddings/|externallinks/|macrosheets/|dialogsheets/"
                         r"|/connections\.xml|webextension|customui", re.I)
ACTIVE_TAG = re.compile(r"<\s*(script|iframe|frame|object|embed|applet|base|svg)\b", re.I)
HTML_START = re.compile(r"\s*+((?><\?xml[^>]*>|<!--.*?-->)\s*+)*+<(!doctype\s+html|html|head|body|title|meta|main|section"
                        r"|div|table|h[1-6]|p)\b", re.I | re.S)


class Review(Exception):
    """A known eligibility, content or permissions hold, never an operational exception."""


def unescape(data):
    return re.sub(rb"#([0-9A-Fa-f]{2})", lambda m: bytes.fromhex(m[1].decode()), data)


def pdf(data):
    # Names can be hex-escaped or packed in compressed object streams.
    parts, budget, effort = [data], MAX_EXPANDED, 4 * len(data)
    if any(b"#" in m[0] and unescape(m[0]) == b"/ObjStm"
           for m in re.finditer(rb"/[a-zA-Z0-9#]{1,21}", data)):
        raise Review("content")
    for match in re.finditer(rb"/ObjStm\b.{0,512}?stream\r?\n", data, re.S):
        if b"/DecodeParms" in data[max(0, match.start() - 512):match.end()]:
            raise Review("content")
        end = data.find(b"endstream", match.end())
        found = b""
        for stop in (end if end > 0 else len(data), len(data)):  # The marker can also occur inside a stream.
            effort -= stop - match.end()
            if effort < 0 or budget <= 0:
                raise Review("content")
            stream = zlib.decompressobj()
            try:
                found = stream.decompress(data[match.end():stop], budget)
            except zlib.error:
                if b"/Filter" in data[max(0, match.start() - 512):match.end()]:
                    raise Review("content")  # Cannot be inspected.
                break  # Unfiltered, so already in the raw scan.
            if stream.unconsumed_tail:
                raise Review("content")
            if stream.eof:
                break
        else:
            raise Review("content")  # No complete compressed stream.
        parts.append(found)
        budget -= len(found)
    for part in parts:
        plain = unescape(part)
        if re.search(rb"/(JavaScript|Launch|RichMedia|EmbeddedFiles?)\b", plain):
            raise Review("content")
    return "pdf"


def package(data):
    def xml(name):
        if archive.getinfo(name).file_size > 4 * 1024 * 1024:
            raise Review("content")
        raw = archive.read(name)
        if b"\0" in raw or b"<!DOCTYPE" in raw or b"<!ENTITY" in raw:
            raise Review("content")
        return ElementTree.fromstring(raw)

    archive = zipfile.ZipFile(io.BytesIO(data))
    entries = archive.infolist()
    names = [e.filename for e in entries]
    if len(entries) > 5000 or sum(e.file_size for e in entries) > MAX_EXPANDED or any(e.flag_bits & 1 for e in entries):
        raise Review("content")
    if len({n.lower() for n in names}) != len(names) or any(n.startswith("/") or ".." in n or "\\" in n for n in names):
        raise ValueError("unsafe package")
    for entry in entries:
        if entry.compress_type not in (zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED):
            raise Review("content")
        with archive.open(entry) as stream:
            total = 0
            while chunk := stream.read(65536):
                total += len(chunk)
                if total > entry.file_size:
                    raise ValueError("damaged package")
            if total != entry.file_size:
                raise ValueError("damaged package")
    types = [e.attrib for e in xml("[Content_Types].xml")]
    found = [MAIN[t["ContentType"]] for t in types
             if t["ContentType"] in MAIN and t.get("PartName", "")[1:] in names]
    if any(ACTIVE_PART.search("/" + text) for text in names + [t["ContentType"] for t in types]):
        raise Review("content")
    for name in names:
        if name.endswith(".rels") and any(r.get("TargetMode") == "External" and not r.get("Type", "").endswith("/hyperlink")
                                          for r in xml(name)):
            raise Review("content")
    if len(found) != 1:  # Includes macro-enabled, template and presentation packages.
        raise Review("format")
    return found[0]


def workbook(data):
    """BIFF workbook inside an OLE container. Bounded walk, no cell parsing."""
    shift, = struct.unpack_from("<H", data, 30)
    if shift not in (9, 12):
        raise ValueError("invalid container")
    size = 1 << shift

    def ints(raw):
        return struct.unpack(f"<{len(raw) // 4}I", raw)

    def sector(n):
        raw = data[(n + 1) * size:(n + 2) * size]
        if len(raw) != size:
            raise ValueError("truncated container")
        return raw

    def chain(n):
        visited = set()
        while n < 0xFFFFFFFA:
            if n in visited:
                raise ValueError("cyclic container")
            visited.add(n)
            yield sector(n)
            n = fat[n]

    table, extra, visited = list(ints(data[76:512])), ints(data[68:72])[0], set()
    while extra < 0xFFFFFFFA:
        if extra in visited:
            raise ValueError("cyclic container")
        visited.add(extra)
        *more, extra = ints(sector(extra))
        table += more
        if len(table) > len(data) // size + 109 + size // 4:
            raise ValueError("oversized allocation table")
    used = [s for s in table if s < 0xFFFFFFFA]
    if len(used) != len(set(used)) or len(used) * size > len(data):
        raise ValueError("invalid allocation table")
    fat = [n for s in used for n in ints(sector(s))]
    raw = b"".join(chain(ints(data[48:52])[0]))
    streams = {}
    for at in range(0, len(raw), 128):
        length, kind = struct.unpack_from("<HB", raw, at + 64)
        if kind:
            name = raw[at:at + min(length, 64)].decode("utf-16-le").rstrip("\0").lower()
            streams[name] = struct.unpack_from("<II", raw, at + 116)
    if any(n in ("encryptedpackage", "vba", "macros", "\x01ole10native") or n.startswith(("_vba", "mbd")) for n in streams):
        raise Review("content")
    start, length = streams.get("workbook") or streams.get("book") or (0, 0)
    if length < 4096:  # Not a workbook, or one no spreadsheet program writes.
        raise Review("format")
    book, at = b"".join(chain(start))[:length], 0
    if len(book) != length or book[:2] != b"\x09\x08":
        raise ValueError("invalid workbook")
    while at + 4 <= length:
        record, count = struct.unpack_from("<HH", book, at)
        body = book[at + 4:at + 4 + count]
        if (record == 0x2F or (record == 0x85 and body[5:6] in (b"\1", b"\6"))  # encrypted, macro sheet
                or (record == 0x1AE and body[2:4] not in (b"\1\4", b"\1\x3a"))):  # external or DDE link
            raise Review("content")
        at += 4 + count
    return "xls"


class Attributes(HTMLParser):
    def handle_starttag(self, tag, attrs):
        for name, value in attrs:
            value = re.sub(r"[\x00-\x20]", "", value or "").lower()
            if (name.startswith("on") or value.startswith(("javascript:", "vbscript:", "data:text/html"))
                    or (tag, name, value) == ("meta", "http-equiv", "refresh")):
                raise Review("content")


def html(data):
    if b"\0" in data:
        raise Review("format")
    try:
        text = data.decode("utf-8-sig")
    except UnicodeDecodeError:
        text = data.decode("cp1252", "replace")
    if not HTML_START.match(text):
        raise Review("format")
    if ACTIVE_TAG.search(text):
        raise Review("content")
    parser = Attributes()
    parser.feed(text)
    parser.close()
    return "html"


def identify(data, *, expected=None):
    """Return html, pdf, docx, xls or xlsx. Review is a known hold, ValueError is damage."""
    if not 0 < len(data) <= MAX_BYTES:
        raise ValueError("source length")
    check = (pdf if data.startswith(b"%PDF-") else package if data.startswith(b"PK\3\4")
             else workbook if data.startswith(b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1") else html)
    allowed = {pdf: ("pdf",), package: ("xlsx", "docx"), workbook: ("xls", "xlsx", "docx"), html: ("html",)}
    if expected and expected not in allowed[check]:
        raise ValueError("unexpected file signature")
    try:
        return check(data)
    except (struct.error, zipfile.BadZipFile, zlib.error, ElementTree.ParseError, KeyError, IndexError,
            EOFError, NotImplementedError) as exc:
        raise ValueError("unreadable source") from exc
