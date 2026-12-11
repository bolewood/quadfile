"""Strict open-license verification for Wikimedia Commons files.

A file passes only when BOTH sources agree it is openly licensed:

1. ``extmetadata.LicenseShortName`` normalizes to an allowlisted license, and
2. the file page's raw wikitext carries at least one allowlisted license
   template and no forbidden one (NonCommercial, NoDerivatives, fair use,
   non-free, copyrighted).

Allowlist: Public Domain (PD-* templates), CC0 1.0, CC BY 2.0/2.5/3.0/4.0 and
CC BY-SA 2.0/2.5/3.0/4.0, including jurisdiction ports of those versions
(e.g. ``cc-by-sa-3.0-de``). Everything else is rejected: version 1.0, GFDL
without a CC BY/BY-SA template, "Copyrighted free use", Flickr "No known
copyright restrictions", unknown or missing licenses.
"""

from __future__ import annotations

import html
import re
from dataclasses import dataclass
from typing import Optional

ALLOWED_CC_VERSIONS = ("4.0", "3.0", "2.5", "2.0")
FAMILIES = ("Public Domain", "CC0", "CC BY", "CC BY-SA")


@dataclass(frozen=True)
class LicenseVerdict:
    ok: bool
    label: Optional[str]  # canonical label, e.g. "CC BY-SA 4.0"
    family: Optional[str]  # one of FAMILIES
    reason: str


def _reject(reason: str) -> LicenseVerdict:
    return LicenseVerdict(False, None, None, reason)


_TAG_RE = re.compile(r"<[^>]+>")
_WS_RE = re.compile(r"\s+")


def clean_text(value: Optional[str]) -> str:
    """Strip HTML tags, unescape entities and collapse whitespace."""
    if not value:
        return ""
    text = _TAG_RE.sub(" ", value)
    text = html.unescape(text)
    return _WS_RE.sub(" ", text).strip()


# Commons {{Unknown|author}} renders "Unknown author", often twice and with a
# trailing note ("Unknown author Unknown author or not provided").
_UNKNOWN_RE = re.compile(r"^(unknown (?:author|artist|photographer))\b.*$", re.I)
# "{{Original uploader|X|wikipedia|en}}" and its plain-text variants.
_UPLOADER_RE = re.compile(
    r"^(?:the )?original uploader was (?P<name>.+?)"
    r"(?: (?:at|of) (?:the )?(?:[a-z-]+\.wikipedia(?:\.org)?|[A-Z][a-z]+ Wikipedia)\b.*)?\.?$",
    re.I,
)
_ASSUMED_RE = re.compile(r"^no machine-readable author provided\. (?P<name>.+?) assumed\b.*$", re.I)


def normalize_author(artist: Optional[str], credit: Optional[str] = None) -> str:
    """Author string from extmetadata Artist (falling back to Credit), with
    Commons template boilerplate reduced to the name. Idempotent, so it can
    clean an already-stored credit."""
    author = clean_text(artist) or clean_text(credit)
    # Commons often appends "(talk)" or a trailing pipe from user signatures.
    author = re.sub(r"\s*\(\s*(talk|contribs)\s*\)\s*$", "", author, flags=re.I).strip(" |,;")
    m = _UNKNOWN_RE.match(author)
    if m:
        return m.group(1)[0].upper() + m.group(1)[1:].lower()
    # "Tim Zink. Original uploader was Twzink at en.wikipedia": keep the named author.
    if not re.match(r"(?:the )?original uploader was ", author, re.I):
        author = re.sub(r"(?<=\S)\.?\s+(?:the )?original uploader was .*$", "", author, flags=re.I)
    for pattern in (_UPLOADER_RE, _ASSUMED_RE):
        m = pattern.match(author)
        if m:
            author = m.group("name").strip(" .,;|")
            break
    author = re.sub(r"~commonswiki$", "", author)
    return author


# Forbidden markers, checked in both sources. Hyphen/space/underscore variants.
_SEP = r"[-_ ]"
_FORBIDDEN_RE = re.compile(
    r"\bby" + _SEP + r"(?:sa" + _SEP + r")?nc\b"  # by-nc, by-nc-sa, by-sa-nc
    r"|\bby" + _SEP + r"nd\b"  # by-nd
    r"|\bnc" + _SEP + r"(?:nd|sa)\b"  # nc-nd, nc-sa
    r"|non" + _SEP + r"?commercial"
    r"|no" + _SEP + r"?derivative"
    r"|fair" + _SEP + r"use"
    r"|non" + _SEP + r"?free"
    r"|\bcopyrighted\b"
    r"|all rights reserved",
    re.I,
)


def normalize_short_name(short_name: Optional[str]) -> LicenseVerdict:
    """Normalize ``extmetadata.LicenseShortName`` to a canonical label."""
    raw = clean_text(short_name)
    if not raw:
        return _reject("missing LicenseShortName")
    if _FORBIDDEN_RE.search(raw):
        return _reject(f"forbidden license {raw!r}")
    low = raw.lower()
    if low in ("public domain", "pd") or low.startswith("pd-") or low.startswith("public domain "):
        return LicenseVerdict(True, "Public Domain", "Public Domain", "short name")
    if re.fullmatch(r"cc[-_ ]?(0|zero)( 1\.0)?( universal)?", low):
        return LicenseVerdict(True, "CC0 1.0", "CC0", "short name")
    m = re.fullmatch(
        r"cc[-_ ]by(?P<sa>[-_ ]sa)?[-_ ](?P<versions>\d\.\d(?:\s*[,/]\s*\d\.\d)*)(?P<port>[-_ ][a-z]{2,})?",
        low,
    )
    if m:
        versions = re.findall(r"\d\.\d", m.group("versions"))
        allowed = [v for v in ALLOWED_CC_VERSIONS if v in versions]
        if not allowed:
            return _reject(f"unsupported CC version {raw!r}")
        family = "CC BY-SA" if m.group("sa") else "CC BY"
        label = f"{family} {allowed[0]}"
        port = (m.group("port") or "").strip("-_ ")
        if port and port not in ("migrated",):
            label += f" {port.upper()}"
        return LicenseVerdict(True, label, family, "short name")
    return _reject(f"unrecognized license {raw!r}")


# Allowed wikitext license templates (lower-cased template names).
_ALLOWED_TEMPLATE_RE = re.compile(
    r"^(?:"
    r"pd-[a-z0-9-]+"  # PD-self, PD-user, PD-USGov, PD-old-100, PD-Highsmith, ...
    r"|cc-zero|cc0(?:-1\.0)?"
    r"|cc-by(?:-sa)?-(?:4\.0|3\.0|2\.5|2\.0)(?:[-,][a-z0-9.,-]*)?"
    r"|cc-by(?:-sa)?-all"
    r")$"
)
_TEMPLATE_HEAD_RE = re.compile(r"\{\{\s*([^{}|]+?)\s*(\|[^{}]*)?\}\}")


def _norm_template(name: str) -> str:
    name = name.strip().lower().replace("_", "-").replace(" ", "-")
    return name.removeprefix("template:")


def wikitext_license_templates(wikitext: str, transcluded: Optional[list[str]] = None) -> list[str]:
    """License-like template names in wikitext, including ``{{self|...}}`` params,
    plus the page's transcluded templates (``prop=templates``). The latter catch
    licenses set through a user template such as ``{{User:Foo/License}}``."""
    names: list[str] = []
    for m in _TEMPLATE_HEAD_RE.finditer(wikitext or ""):
        head = m.group(1).strip().lower().replace("_", "-").replace(" ", "-")
        if head in ("self", "self2", "multi-license", "multilicense"):
            for param in (m.group(2) or "").split("|"):
                param = param.strip().lower().replace("_", "-").replace(" ", "-")
                if param and "=" not in param:
                    names.append(param)
        else:
            names.append(head)
    names += [_norm_template(t) for t in transcluded or []]
    return names


def verify_wikitext(wikitext: Optional[str], transcluded: Optional[list[str]] = None) -> LicenseVerdict:
    if not wikitext or not wikitext.strip():
        return _reject("missing wikitext")
    names = wikitext_license_templates(wikitext, transcluded)
    bad = [n for n in names if _FORBIDDEN_RE.search(n.replace("-", " ")) or _FORBIDDEN_RE.search(n)]
    if bad or re.search(r"\{\{\s*(non-free|fair[ _]use|copyrighted)", wikitext, re.I):
        return _reject(f"forbidden template {bad[:3]!r}")
    allowed = [n for n in names if _ALLOWED_TEMPLATE_RE.match(n)]
    if not allowed:
        return _reject("no allowlisted license template in wikitext")
    first = allowed[0]
    if first.startswith("pd-"):
        return LicenseVerdict(True, "Public Domain", "Public Domain", first)
    if first.startswith("cc-zero") or first.startswith("cc0"):
        return LicenseVerdict(True, "CC0 1.0", "CC0", first)
    family = "CC BY-SA" if first.startswith("cc-by-sa") else "CC BY"
    return LicenseVerdict(True, family, family, first)


def verify_license(
    short_name: Optional[str], wikitext: Optional[str], transcluded: Optional[list[str]] = None
) -> LicenseVerdict:
    """Both sources must pass and agree on family; label comes from the short name.
    ``transcluded`` is the file page's template list (namespace 10)."""
    meta = normalize_short_name(short_name)
    if not meta.ok:
        return meta
    text = verify_wikitext(wikitext, transcluded)
    if not text.ok:
        return text
    # A file may be dual-licensed (e.g. GFDL + CC BY-SA). Require that the
    # wikitext carries a template of the same family the short name reports,
    # or any allowed template when the short name is public domain / CC0.
    names = [n for n in wikitext_license_templates(wikitext or "", transcluded) if _ALLOWED_TEMPLATE_RE.match(n)]
    want = {
        "Public Domain": ("pd-",),
        "CC0": ("cc-zero", "cc0"),
        "CC BY": ("cc-by-",),
        "CC BY-SA": ("cc-by-sa-",),
    }[meta.family]
    matches = [n for n in names if n.startswith(want)]
    if meta.family == "CC BY":
        matches = [n for n in matches if not n.startswith("cc-by-sa-")]
    if not matches:
        return _reject(f"short name {meta.label!r} not backed by wikitext templates {names[:4]!r}")
    return LicenseVerdict(True, meta.label, meta.family, "short name + wikitext")


def license_url_for(label: str) -> str:
    """Canonical deed URL for a canonical label; empty for Public Domain."""
    if label == "Public Domain":
        return ""
    if label == "CC0 1.0":
        return "https://creativecommons.org/publicdomain/zero/1.0/"
    m = re.fullmatch(r"CC BY(-SA)? (\d\.\d)(?: ([A-Z]{2,}))?", label)
    if not m:
        raise ValueError(f"not a canonical license label: {label!r}")
    kind = "by-sa" if m.group(1) else "by"
    port = f"{m.group(3).lower()}/" if m.group(3) else ""
    return f"https://creativecommons.org/licenses/{kind}/{m.group(2)}/{port}"
