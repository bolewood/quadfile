"""Prepare one captured HTML file as ordered, inert evidence blocks.

prepare(data) -> [{"at": "p1.b1", "text": "<h1>...</h1>"}, ...]

Output is rebuilt from parsed text with a small attribute-free tag set; no source
markup is ever copied through. Nothing is executed or fetched. Contact details,
URLs and tracking identifiers become a neutral "[redacted]" so a removed value is
not mistaken for a blank answer. Anything that cannot be prepared safely, or only
by dropping possibly material content, raises Hold with a fixed category and never
source text. Output describes source markup, not what a browser would display:
external CSS and script effects are unknown here.

A table row is normally <tr><td>a</td><td>b</td></tr>. Only when a whole file does not
fit that way is it written compactly: rows as <tr>a|b|, list items without their optional
end tags, a label spanning several columns once with blanks after it, and neighbouring
paragraphs and lists in one block. Both forms hold the same text in the same order, and
privacy checks always see the full columns.
"""
from __future__ import annotations

import colorsys
import html
import json
import re
import unicodedata
from html.parser import HTMLParser

MAX_BYTES = 4_000_000
MAX_JSON_BYTES = 100_000
MAX_TEXT = 400_000                           # shown or hidden, outside scripts and styles
MAX_NODES = 150_000
MAX_DEPTH = 200
MAX_WORK = 2_000_000                         # style rules compared with elements
MAX_SELECTORS = 50_000
MAX_CELLS = 500_000                          # table positions, including empty and spanned ones
MAX_COLUMNS = 5_000
TABLE_CHARS = 8_000
CODES = frozenset({
    "input", "empty", "unsafe_content", "too_large", "too_deep", "not_html", "encoding", "unicode",
    "markup", "truncated", "table", "hidden_content", "image_content", "css_content",
    "external_content", "ambiguous_input", "credential", "private", "private_scope",
    "ambiguous_contact", "no_content"})


class Hold(ValueError):
    """Evidence was not prepared. `code` is one of CODES; no source text is included."""

    def __init__(self, code: str):
        self.code = code if code in CODES else "input"
        super().__init__(self.code)


# ---------------------------------------------------------------- characters

R = "[redacted]"
# Private-use characters are refused in input, so they can carry inline tags safely.
MARKS = {"sup": "\ue000\ue001", "sub": "\ue002\ue003", "del": "\ue004\ue005"}
MARK_HTML = {ord(c): t for name, pair in MARKS.items()
             for c, t in zip(pair, (f"<{name}>", f"</{name}>"))}
LINK = "\ue006"                              # precedes an entry in a menu of other editions
LINK_TEXT = "[link to another page] "
MARK_NONE = dict.fromkeys((*MARK_HTML, ord(LINK)))
DROP_CHARS = dict.fromkeys(map(ord, "\u00ad\u200b\u200c\u200d\u200e\u200f\u2060\ufeff\ufe0e\ufe0f"))


def _chars(text: str) -> str:
    text = text.translate(DROP_CHARS)
    for c in set(text):
        if c == "\ufffd":
            raise Hold("encoding")
        if c not in "\t\n\r\f" and unicodedata.category(c) in ("Cc", "Cf", "Co", "Cs", "Cn"):
            raise Hold("unicode")
    return unicodedata.normalize("NFC", text)


def _decode(raw: bytes) -> str:
    if raw.startswith((b"%PDF", b"PK\x03\x04", b"\xd0\xcf\x11\xe0", b"\x1f\x8b", b"{\\rtf")):
        raise Hold("not_html")
    meta = re.search(rb"<meta[^>]{0,300}?charset\s*=\s*[\"']?\s*([\w-]{1,40})", raw[:4096], re.I)
    declared = meta[1].decode().lower() if meta else ""
    try:
        if raw.startswith((b"\xff\xfe", b"\xfe\xff")):
            text = raw.decode("utf-16")
        else:
            try:
                text = raw.decode("utf-8-sig")
                # Valid non-ASCII UTF-8 outranks a stale Latin label, never another script's.
                if not raw.isascii() and declared not in (
                        "", "utf-8", "utf8", "iso-8859-1", "latin1", "windows-1252", "us-ascii"):
                    raise Hold("encoding")
                if raw.isascii() and declared.startswith(("utf-7", "iso-2022", "hz")):
                    raise Hold("encoding")
            except UnicodeDecodeError:
                if declared not in ("iso-8859-1", "latin1", "windows-1252", "cp1252"):
                    raise
                text = raw.decode("cp1252")
    except UnicodeDecodeError:
        raise Hold("encoding") from None
    return _chars(text)


# ---------------------------------------------------------------- CSS

def _css(text: str) -> str:
    text = re.sub(r"/\*.*?(?:\*/|\Z)", " ", text, flags=re.S)

    def unescape(m):
        n = int(m[1], 16) if m[1] else ord(m[2])
        return chr(n) if 0 < n < 0x110000 and not 0xD800 <= n < 0xE000 else " "
    return re.sub(r"\\(?:([0-9a-f]{1,6})\s?|(.))", unescape, text, flags=re.I | re.S)


def _decls(text: str) -> dict:
    """Declarations by name. Important ones win and are repeated under "!"."""
    out, strong = {}, {}
    for item in text.split(";"):
        name, sep, value = item.partition(":")
        if sep:
            value, important, _ = value.lower().partition("!")
            (strong if important else out)[name.strip().lower()] = value.strip()
    return {**out, **strong, "!": strong} if strong else out


OFF = re.compile(r"-\d{3,}(?:\.\d+)?(?:px|em|rem|vw|vh|%|pt)?\b")
ZERO = re.compile(r"(?:0+(?:\.0*)?|\.0+)(?:px|em|rem|%|pt)?$")


def _hides(d: dict) -> bool:
    g = d.get
    if (g("display") == "none" or g("visibility") in ("hidden", "collapse")
            or g("content-visibility") == "hidden" or ZERO.match(g("opacity", "1"))
            or any(g(k) and _color(g(k))[1] < .15 for k in ("color", "-webkit-text-fill-color"))
            or re.search(r"opacity\(\s*0*\.?0*%?\s*\)", g("filter", "")) or "scale(0" in g("transform", "")
            and "scale(0." not in g("transform", "")):
        return True
    size = re.match(r"(\d*\.?\d+)(px|pt|em|rem|%)?", g("font-size", "") or g("font", ""))
    if size and float(size[1]) <= {"em": .15, "rem": .15, "%": 15}.get(size[2], 2):
        return True
    if any(OFF.search(g(k, "")) for k in
           ("left", "top", "right", "bottom", "margin-left", "margin-top", "margin",
            "text-indent", "transform")):
        return True
    if g("clip", "").startswith("rect(") and not re.search(r"\d{2,}", g("clip")):
        return True
    if re.search(r"inset\((?:50|100)%|circle\(0", g("clip-path", "")):
        return True
    return "hidden" in g("overflow", "") + g("overflow-y", "") + g("overflow-x", "") and any(
        re.match(r"[01]?(?:\.0+)?(?:px)?$", g(k, "x") or "x")
        for k in ("height", "width", "max-height", "max-width"))


NAMED = {"white": "fff", "black": "000", "snow": "fffafa", "ivory": "fffff0", "whitesmoke": "f5f5f5",
         "ghostwhite": "f8f8ff", "navy": "000080", "maroon": "800000", "gray": "808080", "grey": "808080",
         "silver": "c0c0c0", "red": "f00", "green": "008000", "blue": "00f", "darkblue": "00008b",
         "darkred": "8b0000", "darkgreen": "006400", "purple": "800080", "teal": "008080"}
CHANNEL = r"([\d.]{1,12})(%?)"
ALPHA = r"(?:\s*[,/]\s*([\d.]{1,12})(%?))?"
COLOR = re.compile(rf"#(?P<hex>[0-9a-f]{{8}}|[0-9a-f]{{6}}|[0-9a-f]{{3,4}})\b"
                   rf"|rgba?\(\s*{CHANNEL}[\s,]+{CHANNEL}[\s,]+{CHANNEL}{ALPHA}"
                   rf"|hsla?\(\s*([\d.]{{1,12}})(?:deg)?[\s,]+([\d.]{{1,12}})%[\s,]+([\d.]{{1,12}})%{ALPHA}"
                   rf"|\b(?P<name>{'|'.join(NAMED)}|transparent)\b(?!-)")


def _color(value: str):
    """Return (red, green, blue) or None when unknown, and the opacity."""
    m = COLOR.search(re.sub(r"url\([^)]*\)", " ", value))
    if not m:
        return None, 1
    if m["name"] == "transparent":
        return None, 0
    if h := m["hex"] or NAMED.get(m["name"]):
        h = h if len(h) > 4 else "".join(c * 2 for c in h)
        return tuple(int(h[i:i + 2], 16) for i in (0, 2, 4)), int(h[6:8] or "ff", 16) / 255
    try:
        if m[2]:
            rgb = tuple(float(m[i]) * (2.55 if m[i + 1] else 1) for i in (2, 4, 6))
            alpha, percent = m[8], m[9]
        else:
            rgb = tuple(255 * c for c in colorsys.hls_to_rgb(
                float(m[10]) / 360 % 1, min(float(m[12]) / 100, 1), min(float(m[11]) / 100, 1)))
            alpha, percent = m[13], m[14]
        return rgb, float(alpha) / (100 if percent else 1) if alpha else 1
    except ValueError:                       # "1.2.3" is not a number
        return None, 1


class Sheet:
    """Rules in embedded styles that can hide, strike or recolour text."""

    def __init__(self, css: str):
        self.rules: dict[str, list] = {}
        self.work = selectors = 0
        css = _css(css)
        out, i = [], 0                       # print-only rules do not affect the screen
        for m in re.finditer(r"@media\s+(?:only\s+)?print\s*\{", css, re.I):
            if m.start() < i:
                continue
            out.append(css[i:m.start()])
            depth, i = 1, m.end()
            while i < len(css) and depth:
                depth += {"{": 1, "}": -1}.get(css[i], 0)
                i += 1
        css = "".join(out) + css[i:]
        parts = re.split(r"([{}])", css)     # text and braces alternate
        for i in range(2, len(parts) - 1, 2):
            if parts[i - 1] != "{" or parts[i + 1] != "}":
                continue
            d = _decls(parts[i])
            words = re.findall(r"[\"']([^\"']*)[\"']", d.get("content", ""))
            material = bool(MATERIAL.search(" ".join(words)) or re.search(r"\d", " ".join(words)))
            shown = re.findall(r"attr\(\s*([\w-]+)", d.get("content", ""))
            hide, strike = _hides(d), "line-through" in str(d)
            if not (material or shown or hide or strike or "text-decoration" in d or "text-decoration-line" in d
                    or "color" in d or "background" in d or "background-color" in d):
                continue
            for selector in parts[i - 2].rpartition(";")[2].split(","):
                selector = selector.strip()
                selectors += 1
                if selectors > MAX_SELECTORS:
                    raise Hold("too_large")
                if len(selector) > 1_000:
                    raise Hold("css_content")
                if material or shown:
                    selector = re.sub(r"::?(?:before|after)$", "", selector) or "*"
                if not selector or selector[0] in "@%" or re.search(
                        r"::|:(?:before|after|hover|focus|active|empty|visited)", selector):
                    continue
                if re.fullmatch(r"from|to|[\d.]+%", selector):
                    continue
                # A sibling condition cannot be ruled out cheaply, so assume it holds.
                sure = not re.search(r"[+~]|:(?:not|is|where|has|checked|target|disabled|enabled|lang)\b", selector)
                selector = re.sub(r"[^\s>+~]+\s*[+~]\s*", "", selector)
                chain = [self._compound(c) for c in re.split(r"[\s>+~]+", selector) if c]
                if not chain:
                    continue
                weight = tuple(sum(map(len, c)) for c in zip(*(
                    (i, [*k, *a], [g] if g else []) for g, i, k, a in chain)))
                tag, ids, classes, attrs = chain[-1]
                key = "#" + ids[0] if ids else "." + classes[0] if classes else tag or "*"
                self.rules.setdefault(key, []).append(
                    (chain, d, hide, sure, material, strike, shown, weight))

    @staticmethod
    def _compound(text: str):
        attrs = re.findall(r"\[\s*([\w-]+)", text)
        text = re.sub(r"\[[^\]]*\]|:[\w-]+(?:\([^)]*\))?", "", text)
        tag = re.match(r"[\w-]+", text)
        return (tag[0].lower() if tag else "", re.findall(r"#([\w-]+)", text),
                re.findall(r"\.([\w-]+)", text), [a.lower() for a in attrs])

    @staticmethod
    def _is(node, compound) -> bool:
        tag, ids, classes, attrs = compound
        return ((not tag or tag == node.tag) and all(i == node.attrs.get("id") for i in ids)
                and all(c in node.classes for c in classes) and all(a in node.attrs for a in attrs))

    def match(self, node, ancestors):
        """Return declarations in cascade order, important ones, whether any rule may hide or
        strike the element, and the attributes that a rule prints beside it."""
        rules, hidden, struck, printed = [], False, False, []
        keys = ["*", node.tag, "#" + node.attrs.get("id", "")] + ["." + c for c in dict.fromkeys(node.classes)]
        for key in keys:
            for chain, d, hide, sure, material, strike, shown, weight in self.rules.get(key, ()):
                self.work += 1
                if self.work > MAX_WORK:
                    raise Hold("too_large")
                if not self._is(node, chain[-1]):
                    continue
                rest = chain[:-1]
                if rest:
                    self.work += len(ancestors)
                    for a in reversed(ancestors):
                        if rest and self._is(a, rest[-1]):
                            rest = rest[:-1]
                if rest:
                    continue
                if material:
                    raise Hold("css_content")
                printed += [node.attrs[a] for a in shown if node.attrs.get(a)]
                hidden = hidden or hide
                struck = struck or strike and not sure
                if sure and not shown:
                    rules.append((weight, d))
        rules.sort(key=lambda r: r[0])       # stable, so a later equal rule still wins
        found, strong = {}, {}
        for _, d in rules:
            found.update(d)
            strong.update(d.get("!", ()))
        return found, strong, hidden, struck, printed


# ---------------------------------------------------------------- tree

VOID = set("area base br col embed hr img input link meta param source track wbr".split())
BLOCK = set("address article aside body center details dialog div fieldset figcaption figure footer "
            "form header hgroup hr html main menu nav section summary table tbody tfoot thead tr td th "
            "ul ol dl li dt dd p pre blockquote h1 h2 h3 h4 h5 h6 caption title legend optgroup".split())
TEXTUAL = set("h1 h2 h3 h4 h5 h6 p pre blockquote title caption li dt dd".split())
IMPLIED = set("p li dt dd td th tr thead tbody tfoot option optgroup colgroup".split())
SCOPE = {"li": ({"li"}, {"ul", "ol", "menu", "table"}), "dt": ({"dt", "dd"}, {"dl", "table"}),
         "dd": ({"dt", "dd"}, {"dl", "table"}), "td": ({"td", "th"}, {"tr", "table"}),
         "th": ({"td", "th"}, {"tr", "table"}), "tr": ({"tr", "td", "th", "caption"}, {"table"}),
         "tbody": ({"thead", "tbody", "tfoot", "caption"}, {"table"}),
         "option": ({"option"}, {"select"}), "optgroup": ({"optgroup", "option"}, {"select"})}
SCOPE["thead"] = SCOPE["tfoot"] = SCOPE["tbody"]


class Node:
    __slots__ = ("tag", "attrs", "classes", "kids", "closed", "nested")

    def __init__(self, tag, attrs=()):
        self.tag, self.kids, self.closed, self.nested = tag, [], tag in VOID, False
        self.attrs = {}
        for k, v in attrs:                   # browsers keep the first duplicate
            self.attrs.setdefault(k.lower(), _chars(v or ""))
        self.classes = self.attrs.get("class", "").split()


class Tree(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.root = Node("root")
        self.stack, self.nodes, self.text, self.css = [self.root], 0, 0, []

    def _pop_to(self, index):
        del self.stack[index:]

    def handle_starttag(self, tag, attrs):
        if tag in ("plaintext", "xmp"):
            raise Hold("markup")
        if tag in ("frameset", "frame"):
            raise Hold("external_content")
        self.nodes += 1
        if self.nodes > MAX_NODES:
            raise Hold("too_large")
        node = Node(tag, attrs)
        # Suppress editor state before table flattening or alternative text paths.
        if (tag in ("textarea", "datalist", "output") or node.attrs.get("contenteditable", "false").strip().lower() != "false"
                or node.attrs.get("role", "").lower() in ("textbox", "searchbox", "combobox")):
            node.attrs["data-omit-state"] = ""
        if tag in ("html", "body") and any(n.tag == tag for n in self.stack):
            node.kids = self.stack[-1].kids  # repeated wrapper: ignore, but honour hiding
            if _hides(_decls(_css(node.attrs.get("style", "")))) or "hidden" in node.attrs:
                raise Hold("markup")
            return
        if tag in BLOCK:
            self._close({"p"}, {"table", "td", "th", "caption", "button", "object"})
        if tag in SCOPE:
            self._close(*SCOPE[tag])
        if tag == "table":
            for n in self.stack:
                n.nested = n.nested or n.tag == "table"
        self.stack[-1].kids.append(node)
        if tag not in VOID:
            self.stack.append(node)
            if len(self.stack) > MAX_DEPTH:
                raise Hold("too_deep")

    def handle_startendtag(self, tag, attrs):
        # A trailing slash is ignored by HTML except on void elements.
        self.handle_starttag(tag, attrs)
        if tag in ("script", "style"):
            raise Hold("markup")

    def _close(self, tags, barrier):
        top = None
        for i in range(len(self.stack) - 1, 0, -1):
            if self.stack[i].tag in barrier:
                break
            if self.stack[i].tag in tags:
                top = i
        if top:
            self.stack[top].closed = True
            self._pop_to(top)

    def handle_endtag(self, tag):
        if tag == "br":
            self.stack[-1].kids.append(Node("br"))
        for i in range(len(self.stack) - 1, 0, -1):
            here = self.stack[i].tag
            if here == tag:
                self.stack[i].closed = True
                self._pop_to(i)
                return
            if here in ("td", "th", "caption", "table") and tag not in (
                    "table", "tr", "tbody", "thead", "tfoot", "td", "th", "caption"):
                return

    def handle_data(self, data):
        if any("data-omit-state" in n.attrs for n in self.stack):
            return
        top = self.stack[-1]
        if top.tag == "script":
            if "<!--" in data and re.search(r"<script", data, re.I):
                raise Hold("markup")
        elif top.tag == "style":
            self.css.append(data)
        else:
            self.nodes += 1
            self.text += len(data.strip())
            if self.text > MAX_TEXT:
                raise Hold("too_large")
            top.kids.append(_chars(data))

    def handle_comment(self, data):
        if data.startswith((">", "->")) or "--!>" in data:
            raise Hold("markup")

    def handle_pi(self, data):
        if not data.lower().startswith("xml"):
            raise Hold("markup")

    def unknown_decl(self, data):
        if not re.match(r"\s*(?:if\b|endif\b)", data, re.I):
            raise Hold("markup")


def _parse(source: str) -> Tree:
    if re.search(r"</(?:script|style)[^\s>]", source, re.I):
        raise Hold("markup")
    for m in re.finditer(r"<!--(?:.*?-->)?|<(script|style)\b[^>]*>(?:.*?</\1\s*>)?", source, re.I | re.S):
        if m[0] == "<!--":
            raise Hold("markup")             # unclosed, outside any script
        if m[1] and "</" not in m[0]:
            raise Hold("truncated")
    cut = source.rfind("<")
    if cut > source.rfind(">") and re.match(r"<[a-z/!?]", source[cut:], re.I):
        raise Hold("truncated")
    tree = Tree()
    try:
        tree.feed(source)
        tree.close()
    except Hold:
        raise
    except (AssertionError, ValueError, RecursionError):
        raise Hold("markup") from None
    if any(n.tag in ("script", "style", "template", "textarea", "title", "select")
           for n in tree.stack):
        raise Hold("truncated")
    return tree


# ---------------------------------------------------------------- flatten

MATERIAL = re.compile(
    r"common data set|\bcds\b|\b(?:19|20)\d\d\b|\d\s?%|enrol|classif|instruction|\bignore\b|"
    r"\bdisregard\b|\bdecision\b|withdrawn|draft|supersed|embargo|confidential|preliminary|"
    r"estimate|unofficial|not (?:final|official|for|be)|\berror\b|corrected|revised|"
    r"\bsystem prompt\b|\bassistant\b|\bapprove|\breject", re.I)
HIDDEN_CLASS = {"sr-only", "visually-hidden", "screen-reader-text", "d-none", "hidden", "invisible",
                "element-invisible", "hide"}
DOCUMENT = re.compile(r"\.(?:pdf|xlsx?|docx?|csv)\b|docs\.google|drive\.google|airtable|tableau|"
                      r"powerbi|issuu|scribd|office\.com|sharepoint|viewer", re.I)


CARD_TAGS = set("article aside div dl figure footer header li p section tr".split())
CARD_CLASS = {"contact", "contacts", "staff", "person", "profile", "vcard", "h-card"}
CARD_CHARS = 600                             # an unlabelled block longer than this is not a card


def _cards(root) -> set:
    """Elements presenting contact details: addresses, contact links and the small
    or labelled blocks around them. Text in these may name a person."""
    order, runs, todo = [], {}, [(root, id(root))]
    while todo:                              # join each block's text across inline tags
        n, block = todo.pop()
        if isinstance(n, str):
            runs.setdefault(block, []).append(n)
            continue
        order.append(n)
        if n.tag == "br":
            runs.setdefault(block, []).append(" ")
        block = id(n) if n.tag in BLOCK else block
        todo.extend((k, block) for k in reversed(n.kids))
    seen, cards = {}, set()
    for n in reversed(order):                # children first
        text = re.sub(r"\s+", " ", "".join(runs.get(id(n), ())))
        link = n.tag == "address" or n.tag == "a" and n.attrs.get(
            "href", "").strip().lower().startswith(("mailto:", "tel:", "sms:"))
        contact = link or bool(EMAIL.search(text) or PHONE.search(text)
                               or PHONE_CUE.search(text) and PHONE_LOOSE.search(text))
        size = sum(len(k.strip()) for k in n.kids if isinstance(k, str))
        page = n.tag in ("h1", "table")
        for k in n.kids:
            if not isinstance(k, str):
                found, length, whole = seen[id(k)]
                contact, size, page = contact or found, size + length, page or whole
        seen[id(n)] = contact, size, page
        names = {t for c in n.classes for t in (c.lower(), *re.split("[-_]", c.lower()))}
        if link or contact and (n.tag == "footer" or n.tag in CARD_TAGS and not page
                                and (size <= CARD_CHARS or names & CARD_CLASS)):
            cards.add(id(n))
    return cards


EDITION_LINK = re.compile(r"(?:common data set|cds)\W{1,3}(?:19|20)\d\d\s?[-–/]\s?(?:(?:19|20)\d\d|\d\d)\)?", re.I)


def _edition_menus(root) -> set:
    """Links in an element made only of links to different editions, each on its own page.

    One document cannot be all of them, so they are navigation. A heading, a link into
    this page, a lone link or a link with any other text beside it does not qualify.
    """
    found, todo = set(), [root]
    while todo:
        n = todo.pop()
        kids = [k for k in n.kids if not isinstance(k, str)]
        todo += kids
        if len(kids) < 2 or len(kids) < sum(not isinstance(k, str) or bool(k.strip()) for k in n.kids):
            continue
        links = {}
        for k in kids:
            while k.tag in ("li", "div", "p", "span"):
                inner = [x for x in k.kids if not isinstance(x, str) or x.strip()]
                if len(inner) != 1 or isinstance(inner[0], str):
                    break
                k = inner[0]
            text = _tidy("".join(x for x in k.kids if isinstance(x, str)))
            page = k.attrs.get("href", "").strip().partition("#")[0]
            if (k.tag != "a" or any(not isinstance(x, str) for x in k.kids) or not EDITION_LINK.fullmatch(text)
                    or not re.match(r"https?://|(?![\w+.-]*:)\S", page, re.I)):
                break
            links[id(k)] = page, re.search(r"\d{4}", text)[0]
        else:
            if all(len({v[i] for v in links.values()}) == len(kids) for i in (0, 1)):
                found |= set(links)
    return found


class Unit:
    """One paragraph, list item, or table row. `cells` holds its text."""
    __slots__ = ("tag", "group", "cells", "tags", "contact", "repeats")

    def __init__(self, tag, group, cells, tags=None, contact=False, repeats=()):
        self.tag, self.group, self.cells, self.tags = tag, group, cells, tags
        self.contact, self.repeats = contact, repeats        # cells filled by a span from their left

    def once(self) -> list[str]:
        """The cells, with a label that spans several columns only in the first."""
        return ["" if i in self.repeats and c == self.cells[i - 1] else c for i, c in enumerate(self.cells)]


def _tidy(text: str) -> str:
    text = re.sub(r"[^\S\n]+", " ", text)
    return re.sub(r" ?\n[ \n]*", "\n", text).strip()


def _words(text: str) -> str:
    return " ".join(text.translate(MARK_NONE).casefold().split())


class Flat:
    def __init__(self, tree: Tree, noscript=False, compact=False):
        self.compact, self.links = compact, _edition_menus(tree.root)
        self.sheet = Sheet("\n".join(tree.css))
        self.noscript = noscript
        self.units: list[Unit] = []
        self.size = self.positions = 0
        self.struck = False
        self.hidden: list[tuple[str, str]] = []
        self.buf: list[str] = []
        self.path: list[Node] = []
        self.tag, self.group, self.cell = "p", 0, False
        self.cards, self.depth, self.near = _cards(tree.root), 0, False
        self.kids(tree.root, ((255, 255, 255), None))
        self.flush()
        if not self.units and not noscript:
            return                           # the caller tries again with <noscript> shown
        seen = " " + " ".join(_words(c) for u in self.units for c in u.cells) + " "
        for code, text in self.hidden:
            text = _words(text)
            material = MATERIAL.search(text) or code == "css_content" and re.search(r"\d", text)
            if text and (code == "table" or material and f" {text} " not in seen):
                raise Hold("hidden_content" if code == "table" else code)

    def add(self, unit):
        """Stop before spans or repeated text expand far past what could be sent."""
        if self.compact:
            self.size += sum(len(c) + 1 for c in unit.once())
        else:
            self.size += sum(len(c) + 7 for c in unit.cells)     # "<p></p>" is the least markup
        if self.size > MAX_JSON_BYTES:
            raise Hold("too_large")
        self.units.append(unit)

    def flush(self):
        raw = "".join(self.buf)
        opened, closed = MARKS["del"]        # a struck region can hold several paragraphs
        self.buf = [opened] * max(raw.count(opened) - raw.count(closed), 0)
        text = raw.strip("\n").rstrip() if self.tag == "pre" else _tidy(raw)
        if text.translate(MARK_NONE).strip():
            self.add(Unit(self.tag, self.group, [text], contact=self.contact()))

    def contact(self) -> bool:
        """Whether the unit now being emitted holds text from a contact card."""
        found, self.near = self.depth > 0 or self.near, False
        return found

    def scoped(self, node, visit, *args):
        card = id(node) in self.cards
        self.depth += card
        visit(node, *args)
        self.depth -= card
        if card and any(s.strip() for s in self.buf):
            self.near = True                 # not emitted yet; remember where it came from

    def edge(self):
        if self.cell or self.tag in TEXTUAL - {"p", "blockquote"}:
            self.buf.append("\n")
        else:
            self.flush()

    def kids(self, node, bg):
        self.path.append(node)
        for kid in node.kids:
            if isinstance(kid, str):
                self.buf.append(kid if self.tag == "pre" and not self.cell
                                else re.sub(r"\s+", " ", kid))
            else:
                self.node(kid, bg)
        self.path.pop()

    @staticmethod
    def raw(node) -> str:
        out, todo = [], [node]
        while todo:
            n = todo.pop()
            if isinstance(n, str):
                out.append(n)
            elif n.tag not in ("script", "style") and "data-omit-state" not in n.attrs:
                if n.tag in ("img", "input"):
                    kind = n.attrs.get("type", "").lower()
                    if kind not in ("hidden", "submit", "button", "checkbox", "radio"):
                        out.append(n.attrs.get("alt") or n.attrs.get("value", ""))
                todo.extend(reversed(n.kids))
        return " ".join(out)

    def style(self, node, bg):
        """Return (hidden, struck, (background, ink)) as far as the source itself says."""
        a = node.attrs
        d, strong, hidden, struck, printed = self.sheet.match(node, self.path)
        self.hidden += [("css_content", text) for text in printed]
        own = _decls(_css(a.get("style", "")))
        d = {**d, **own, **strong, **own.get("!", {})}
        paint = d.get("background-color", "") or d.get("background", "") or a.get("bgcolor", "").lower()
        back, alpha = _color(paint)
        back = back if alpha >= .5 else None
        image = d.get("background", "") + d.get("background-image", "")
        if not back and ("url(" in image or "gradient" in image):
            back = (128, 128, 128)
        ink = _color(d.get("color", "") or a.get("color", "").lower())[0]
        both = back or bg[0], ink or bg[1]
        faint = bool((ink or back) and both[1]) and sum(abs(x - y) for x, y in zip(*both)) < 60
        hidden = (hidden or faint or "hidden" in a or _hides(d)
                  or not HIDDEN_CLASS.isdisjoint(node.classes)
                  or node.tag == "dialog" and "open" not in a)
        return hidden, struck or "line-through" in str(d), both

    def node(self, n, bg):
        t = n.tag
        if "data-omit-state" in n.attrs:
            self.buf.append(f" {R} ")
            return
        if t in ("script", "style", "link", "meta", "base", "col", "colgroup", "source", "track",
                 "param", "area", "wbr"):
            return
        hidden, struck, bg = self.style(n, bg)
        if t in ("template", "noembed", "noframes", "canvas", "audio", "video", "svg") or (
                t == "noscript" and not self.noscript):
            hidden = True
        if hidden:
            if not n.closed and t not in IMPLIED and t not in ("html", "body"):
                raise Hold("markup")         # extent of the hidden region is unknown
            if any(a.tag == "nav" or a.attrs.get("role") == "navigation" for a in (*self.path, n)):
                return
            in_table = any(p.tag in ("table", "tr", "td", "th") and not p.nested for p in self.path)
            text = self.raw(n)
            if text.strip():
                self.hidden.append(("table" if (in_table or t in ("table", "tr", "td"))
                                    and t not in ("svg", "noscript") else "hidden_content", text))
            return
        self.scoped(n, self.show, bg, struck)

    def show(self, n, bg, struck):
        t = n.tag
        if t in ("iframe", "object", "embed"):
            if DOCUMENT.search(n.attrs.get("src", "") + " " + n.attrs.get("data", "")):
                raise Hold("external_content")
            self.hidden.append(("external_content", self.raw(n)))
        elif t == "img":
            alt = n.attrs.get("alt", "")
            if not re.fullmatch(r"\s*(?:common data set|cds)\s+(?:logo|icon)\s*", alt, re.I):
                self.hidden.append(("image_content", alt))
        elif t in ("br", "hr"):
            self.buf.append("\n") if t == "br" else self.edge()
        elif t == "input":
            self.control(n)
        elif t == "select":
            self.select(n)
        elif t in ("sup", "sub", "del", "s", "strike") or struck and t not in BLOCK:
            pair = MARKS[t if t in ("sup", "sub") else "del"]
            self.buf.append(pair[0])
            self.kids(n, bg)
            self.buf.append(pair[1])
        elif t == "table" and not n.nested and not self.cell:
            self.table(n, bg, struck)
        elif t in BLOCK:
            self.block(n, bg, struck)
        else:
            if t in ("button", "label"):
                self.buf.append(" ")
            if id(n) in self.links:
                self.buf.append(LINK)
            self.kids(n, bg)
            if t in ("button", "label"):
                self.buf.append(" ")

    def block(self, n, bg, struck):
        t, old = n.tag, (self.tag, self.group)
        fresh = not self.cell and (t in TEXTUAL and not (t == "p" and self.tag in TEXTUAL - {"p"})
                                   or t in ("ul", "ol", "dl"))
        self.flush() if fresh else self.edge()
        if fresh and t in ("ul", "ol", "dl"):
            self.tag, self.group = "p", id(n)
        elif fresh:
            self.tag = t
        if struck:
            self.buf.append(MARKS["del"][0])
        self.kids(n, bg)
        if struck:
            self.buf.append(MARKS["del"][1])
        self.flush() if fresh else self.edge()
        self.tag, self.group = old

    def control(self, n):
        a = n.attrs
        kind, value = a.get("type", "text").lower().strip() or "text", a.get("value", "").strip()
        if kind in ("hidden", "image", "file", "color", "range", "reset"):
            return
        if kind in ("checkbox", "radio"):
            self.buf.append(" [x] " if "checked" in a else " [ ] ")
        elif kind in ("submit", "button") and value.casefold() in (
                "log in", "sign in", "continue", "submit", "continue to sign in"):
            self.buf.append(f" {value} ")
        elif value:
            # No free text, opaque IDs, credentials or guesses from placeholders.
            number = (kind in ("text", "number") and getattr(self, "answer_cell", False)
                      and not any(k in a for k in ("id", "name", "autocomplete"))
                      and re.fullmatch(r"[0-9]{1,5}(?:[.][0-9]{1,2})?%?", value))
            self.buf.append(f" {value if number else R} ")
        elif re.fullmatch(r"[\d.,%$ ]*\d[\d.,%$ ]*", a.get("placeholder", "")):
            raise Hold("ambiguous_input")
        else:
            self.buf.append(" ____ ")

    def select(self, n):
        options, todo = [], list(reversed(n.kids))
        while todo:
            k = todo.pop()
            if isinstance(k, str):
                if k.strip():
                    raise Hold("markup")
            elif k.tag == "option":
                options.append(k)
            else:
                todo.extend(reversed(k.kids))
        chosen = [o for o in options if "selected" in o.attrs]
        if not self.cell or not all(re.fullmatch(
                r"yes|no|20[0-9]{2}-[0-9]{2}", self.raw(o).strip(), re.I) for o in options):
            self.buf.append(f" {R} ")
            return
        for o in options:
            if self.raw(o).strip():
                self.buf.append(f" [{'x' if o in chosen else ' '}] {self.raw(o).strip()} ")

    def inside(self, n, bg) -> str:
        keep = self.buf, self.cell, self.tag
        self.buf, self.cell, self.tag = [], True, "p"
        self.kids(n, bg)
        text = _tidy("".join(self.buf))
        self.buf, self.cell, self.tag = keep
        return text

    def table(self, table, bg, struck):
        self.flush()
        gid, carry = id(table), {}           # carry: column -> [rows left, tag, text, repeat]
        outer, self.struck = self.struck, struck or MARKS["del"][0] in self.buf

        def emit(tags, cells, repeats=()):
            if self.struck:
                cells = [c.join(MARKS["del"]) if c else c for c in cells]
            if any(c.translate(MARK_NONE).strip() for c in cells):
                self.add(Unit("tr", gid, cells, tags, self.contact(), repeats))

        def row(tr, bg):
            cells = []
            for k in tr.kids:
                if isinstance(k, str):
                    if k.strip():
                        cells.append(("td", _tidy(k), 1, 1))
                    continue
                if k.tag not in ("td", "th"):
                    text = self.inside_one(k, bg)
                    if text:
                        cells.append(("td", text, 1, 1))
                    continue
                mark = len(self.hidden)
                hidden, struck, back = self.style(k, bg)
                if hidden:
                    self.path.append(tr)
                    self.node(k, bg)
                    self.path.pop()
                    if len(self.hidden) == mark:
                        cells.append((k.tag, "", 1, 1))
                    continue
                self.answer_cell = bool(cells and re.match(
                    r"^[A-J]\d{1,2}\b.{0,40}\b(?:applicants|enrollment|admitted|enrolled|graduates)\b",
                    cells[0][1], re.I))
                text = self.inside(k, back)
                self.answer_cell = False
                if struck and text:
                    text = text.join(MARKS["del"])
                spans = []
                for name in ("colspan", "rowspan"):
                    v = re.match(r"\s*(\d{1,6})", k.attrs.get(name, "1"))
                    spans.append(int(v[1]) if v else 1)
                if spans[0] > 100 or spans[1] > 1000:
                    raise Hold("table")
                cells.append((k.tag, text, max(spans[0], 1), spans[1]))
            tags, texts, repeats, col = [], [], set(), 0
            self.positions += len(carry) + sum(c[2] for c in cells) + 1
            if len(carry) + sum(c[2] for c in cells) > MAX_COLUMNS or self.positions > MAX_CELLS:
                raise Hold("too_large")

            def carried():
                nonlocal col
                while col in carry:
                    left, tag, text, repeat = carry[col]
                    if repeat:
                        repeats.add(col)
                    tags.append(tag)
                    texts.append(text)
                    if left <= 1:
                        del carry[col]
                    else:
                        carry[col][0] -= 1
                    col += 1
            alone = len(cells) == 1 and not carry
            for tag, text, across, down in cells:
                carried()
                # Repeat labels across a span; never repeat a figure as if reported twice.
                again = text if re.search(r"[^\W\d_]{2}", text) else ""
                for i in range(1 if alone else across):
                    tags.append(tag)
                    texts.append(again if i else text)
                    if i:
                        repeats.add(col)
                    if down != 1:
                        carry[col] = [down - 1 if down else 10 ** 6, tag, again, i > 0]
                    col += 1
            carried()
            emit(tags, texts, repeats)

        def section(node, bg):
            self.path.append(node)
            for k in node.kids:
                if isinstance(k, str):
                    emit(["td"], [_tidy(k)])
                    continue
                mark = len(self.hidden)
                hidden, struck, back = self.style(k, bg)
                keep, self.struck = self.struck, self.struck or struck
                if hidden or k.tag in ("script", "style", "col", "colgroup", "template"):
                    del self.hidden[mark:]   # node() looks at the same element again
                    self.node(k, bg)
                elif k.tag == "tr":
                    self.path.append(k)
                    self.scoped(k, row, back)
                    self.path.pop()
                elif k.tag in ("tbody", "thead", "tfoot"):
                    carry.clear()
                    section(k, back)
                    carry.clear()
                elif k.tag == "caption":
                    text = self.inside(k, back)
                    if text:
                        self.add(Unit("caption", gid, [text], contact=self.contact()))
                else:
                    emit(["td"], [self.inside_one(k, bg)])
                self.struck = keep
            self.path.pop()
        section(table, bg)
        self.struck = outer

    def inside_one(self, node, bg) -> str:
        keep = self.buf, self.cell, self.tag
        self.buf, self.cell, self.tag = [], True, "p"
        self.node(node, bg)
        text = _tidy("".join(self.buf))
        self.buf, self.cell, self.tag = keep
        return text


# ---------------------------------------------------------------- private data

TLD = r"(?:edu|com|org|net|gov|mil|info|io|us|ca|uk|co|biz|app|dev|ly|me|ai)"
DOT = r"(?:\.|\s?[\[({]\s?dot\s?[\])}]\s?)"
EMAIL = re.compile(
    rf"(?<![\w.+%'-])[\w.+%'-]{{1,64}}\s?(?:@|[\[({{]\s?at\s?[\])}}])\s?[\w-]{{1,63}}"
    rf"(?:{DOT}[\w-]{{1,63}}){{1,6}}"
    rf"|(?<!\S)[\w.+-]{{1,64}} at (?:[\w-]{{1,63}} dot ){{1,5}}{TLD}\b", re.I)
URL = re.compile(
    r"(?:\b(?:https?|ftp|file|wss?)\s?:\s?//|\bwww\d?\.|\b(?:mailto|tel|sms|javascript|vbscript|blob)"
    r":(?=\S)|\bdata:[\w/+.-]+[;,])[^\s<>\"]*[^\s<>\".,;:!?)\]]"
    rf"|(?<![\w.@-])(?:[a-z0-9-]{{1,63}}\.){{1,6}}{TLD}\b(?:[:/?#][^\s<>\"]*[^\s<>\".,;:!?)\]])?",
    re.I)
YEARS = r"(?!(?:19|20)\d\d\s?[-–/]\s?(?:(?:19|20)\d\d|\d\d)(?!\d))"
PHONE = re.compile(
    r"(?<![\w.,$-])(?:\+?1[\s.-]?)?(?:\(\d{3}\)[\s.-]{0,2}|\d{3}[.\u2010-\u2014-]\s?)\d{3}[\s.\u2010-\u2014-]\d{4}(?![\w,-]|\.\d)"
    r"(?:\s?,?\s?(?:x|ext\.?|extension)\s?\d{1,6})?"
    r"|(?<!\w)\+\d{1,3}[\s.(-][\d\s().-]{6,18}\d", re.I)
PHONE_CUE = re.compile(r"\b(?:tele)?phones?\b|\btel\b|\bfax\b|\bcall\b|\bmobile\b|\btoll.free\b", re.I)
PHONE_LOOSE = re.compile(rf"(?<![\w.,$-]){YEARS}\+?\(?\d[\d().\s-]{{5,18}}\d(?!\w|,\d|\s?%)")
PHONE_SPACED = re.compile(r"(?<![\d.,$] )(?<![\w.,$-])\d{3} \d{3} \d{4}(?![\w,-]|\.\d| \d)")
ROADS = ("Street St Avenue Ave Road Rd Drive Dr Boulevard Blvd Lane Ln Parkway Pkwy Highway Hwy Court Ct "
         "Circle Place Way").split()
STREET = re.compile(
    r"\b\d{1,6}[A-Z]?\s+(?:[NSEW]\.?\s+)?(?:(?:(?![a-z\d_])\w[\w.'’-]{0,30}|\d{1,3}(?:st|nd|rd|th|ST|ND|RD|TH))\s+){1,4}"
    rf"(?:{'|'.join(ROADS + [w.upper() for w in ROADS])})\b\.?"
    r"|(?i:\b\d{1,6}\s+(?:(?!(?:the|a|this|of|in|on|to|or|and)\b)[a-z][\w.'’-]{0,30}\s+){1,2}"
    r"(?:street|avenue|boulevard|parkway|highway|road)\b)"
    r"|(?i:\b(?:P\.?\s?O\.?|post office)\s+Box\s+\d+)")
TRACK = re.compile(
    r"\b(?:UA-\d{4,}-\d+|GTM-[A-Z0-9]{5,}|G-(?=[A-Z0-9]*\d)[A-Z0-9]{8,}|AW-\d{8,})\b"
    r"|\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b"
    r"|\b(?=[0-9a-f]{0,40}\d)(?=\d{0,40}[a-f])[0-9a-f]{20,}\b"
    r"|(?<![\w/+=-])(?=[\w/+=-]{0,200}\d)(?=[\w/+=-]{0,200}[A-Za-z])[A-Za-z0-9/+=-]{40,}"
    r"|(?<![\d.])(?:\d{1,3}\.){3}\d{1,3}(?![\d.])|\b(?:[0-9a-f]{1,4}:){4,7}[0-9a-f:]{1,}\b", re.I)
TRACK_LABEL = re.compile(
    r"\b((?:(?:ray|request|incident|support|session|trace|correlation|event|visitor|client|tracking)"
    r"\s?id|reference\s?(?:#|id|number|no\.?))\s*[:#]?\s*)(?=[\w.:-]*\d)[\w.:-]{6,}", re.I)
SECRET = re.compile(
    r"\b(?:sk-[\w-]{16,}|AKIA[0-9A-Z]{16}|gh[pousr]_\w{20,}|xox[baprs]-[\w-]{10,}|AIza[\w-]{30,}|"
    r"eyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]*)|-----BEGIN [A-Z ]*PRIVATE KEY|\bbearer\s+[\w.~+/-]{16,}"
    r"|(?i:\b(?:password|passwd|passcode|pwd|api[ _-]?key|client[ _-]?secret|secret[ _-]?key|"
    r"access[ _-]?(?:token|code)|auth[ _-]?token|username|user\s?id)\b\s*(?:[:=]|\bis\b)\s*"
    r"(?!_|\[|\(|\*|forgot|reset|required|enter|show|hide|log|sign|your|must|not|case|remember|submit|"
    r"continue|next|cancel|password|username|incorrect|invalid|please|need|help|a\b|the\b|too\b)"
    r"[^\s_]\S*)")
SSN = re.compile(r"(?<![\w-])\d{3}-\d{2}-\d{4}(?![\w-])")
CARD = re.compile(r"(?<![\w.,-])(?!(?:(?:19|20)\d\d[ -]?){3})(?:\d{4}([ -]?)\d{4}\1\d{4}\1\d{1,7}|"
                  r"3[47]\d\d([ -]?)\d{6}\2\d{5})(?![\w,-])")

INSTITUTION = set("""office institutional institution research college university school common data set
analysis assessment planning effectiveness admissions admission undergraduate graduate financial aid
registrar department division center centre committee board report reports survey information student
students services service affairs academic academics enrollment enrolment management association
state community technical polytechnic institute academy campus main general fall spring summer winter first
last year years time full part total men women degree degrees bachelor bachelors master masters
associate doctoral seeking questions contact please phone email fax mail address website web page the a
an our for of and or in on at to by from with if you your not yes no monday tuesday wednesday thursday
friday saturday sunday january february march april may june july august september october november
december section test scores score act sat gpa cds ipeds nces federal pell grant library hall building
united states access request form document documents password login log sign help desk technology
support error page found forbidden denied copyright rights reserved privacy policy home about""".split())
# These are also people's names, so on their own they do not mark an organisation or a date.
MAYBE_NAME = set("april may june august march winter summer spring fall hall grant page".split())
ORGANISATION = INSTITUTION - MAYBE_NAME
WORD = r"(?![a-z\d_])\w[\w'’-]{0,80}\.?"
PARTICLE = r"(?:(?:de|del|della|der|den|di|da|das|dos|du|la|las|le|los|van|von|bin|ibn|al|el) ){0,3}"
NAME = rf"{WORD}(?: {PARTICLE}{WORD}){{1,3}}"
RUN = re.compile(rf"(?<![\w.]){NAME}")
# Inside a contact card any capital, "Last, First" and short particles ("van der") may form a name.
CAP = r"(?![a-z\d_])\w[\w'’-]{0,80}\.?"
CAPS = re.compile(rf"(?<![\w.]){CAP}(?:,? (?:[a-z]{{1,4}}[ '’]){{0,3}}{CAP})+")
# Words that are never part of a name.
NOT_NAME = ORGANISATION | set("""us me our meet team staff send message view visit call write e-mail dr mr
mrs ms mx prof professor director dean provost president coordinator manager officer specialist analyst
administrator assistant associate senior interim""".split())
TITLED = re.compile(rf"\b(?:Dr|Mr|Mrs|Ms|Mx|Prof|Professor)\b\.? {WORD}(?: {PARTICLE}{WORD}){{0,3}}")
CUED = re.compile(
    rf"(?i:\b(?:contact(?: person| name)?|ask|(?:prepared|submitted|completed|compiled|reported|certified) by|"
    rf"respondent|attn|attention|director|dean|registrar|provost|vice president|analyst))"
    rf"(?:\s?[:,–-]\s?| )({NAME})")
ROLE = re.compile(rf"(?<![\w.])({NAME})(?=,? (?:\(|[-–—|] ?)?(?i:(?:(?:senior|associate|assistant|vice|interim|"
                  r"executive|deputy|institutional research|data) ){0,3}(?:director|analyst|registrar|dean|provost|"
                  r"president|coordinator|manager|officer|specialist|administrator)\b))")
AUTHOR = r"(?:prepared|submitted|completed|compiled|reported|certified) by"
ONE_AUTHOR = re.compile(rf"(?i:\b{AUTHOR})(?:\s?:\s?| )({WORD})(?=\W*$|,)")
AUTHOR_LINE = re.compile(rf"(.*\b{AUTHOR}\s?:\s*)(\S.*)", re.I)
# A label whose value can only be a person, then a bare "Name", which may be a college's.
NAME_LABEL = re.compile(
    rf"\W*(?:A\.?\d{{1,3}}\W*)?(?:(?:your\s+)?(?:(?:first|last|middle|full|given|family|contact|"
    rf"respondent(?:['’]?s)?|preferred|legal)\s+)+name|surname|{AUTHOR}|contact person|contact\s*:|respondent)\W*", re.I)
# Columns that show a neighbouring "Name" is a person's, and others that a contact table may add.
CONTACT_COLUMN = re.compile(r"\W*(?:(?:job )?title|position|role|office|department|phone|telephone|fax|e-?mail)\W*", re.I)
EXTRA_COLUMN = re.compile(r"\W*(?:campus|notes?|comments?|unit|division|location|building|room|status|section)\W*", re.I)
BARE_NAME = re.compile(r"\W*(?:A\.?\d{1,3}\W*)?name\W*", re.I)
PERSON = re.compile(r"[^\W\d_][\w'’.-]{0,80}(?:,? [^\W\d_][\w'’.-]{0,80}){0,4}")
OWN_NAME = re.compile(r"(\W*(?:A\.?\d{1,3}\W*)?(?:(?:first|last|middle|full|contact|respondent) name\b\W*?|"
                      r"name\s?):\s*)(\S.*)", re.I)
FLAG = re.compile(r"\W*(?:(?:yes|no|x|n/?a|none|[✓✔☐☑☒_]+|\[[x ]\])\W*)*", re.I)

LABEL = re.compile(
    r"\W*(?:A\.?0?\d{0,2}A?[.):]?\s+)?(?:"
    r"(?:first|last|middle|full|contact|respondent(?:'s)?)?\s*name|(?:job |position )?title|position|"
    r"office|department|(?:(?:street|mailing|e-?mail|office) )?address(?: line ?\d)?|"
    r"city ?/ ?state ?/ ?zip(?: ?/ ?country)?|city|state|zip ?(?:code)?|postal code|country|"
    r"(?:tele)?phone(?: number)?|fax(?: number)?|ext(?:ension)?|e-?mail|web(?:site| page)?|url)\b"
    r"(?:\s*\([^)]{0,40}\))?\s*:?", re.I)
PUBLIC_A0 = re.compile(
    r"\W*(?:A\.?0?\d{0,2}A?[.):]?\s+)?(?:are your responses to the cds posted|if yes, please provide the url|"
    r"we invite you to indicate|information (?:requested )?(?:below )?(?:is )?not for publication)", re.I)
A0_START = re.compile(
    r"\W*(?:section\s+)?(?:A\.?0(?:\d{0,2}A?)\b[.):]?(?:\s*[-–:]?\s*respondent\s+information)?|"
    r"(?:cds\s+)?respondent(?:'s)?\s+(?:contact\s+)?information)(?:\s*\(?not for publication\)?)?\W*", re.I)
# The next section, by name or by item code. "J. Marie" and "B104" are neither.
A0_NEXT = re.compile(
    r"\W*(?:section\s+[A-J]\b|address information|(?:A[.:)]\s*)?general information|[B-J][.:)]\s*(?=enrol|"
    r"first.time|freshm|transfer|academic (?:offer|polic|program)|student life|annual|financial aid|"
    r"instructional|disciplinary|degrees))", re.I)
A0_CODE = re.compile(r"\W*([A-J]\.?[1-9]\d?[A-Z]?)(?![\w-])\s*([.:)])?")
A0_TOPIC = re.compile(
    r"address information|name of (?:the )?(?:college|institution|university|school)|institution|classif|calendar|"
    r"degree|enrol|undergrad|student|applica|applied|admi(?:t|ssion)|tuition|faculty|freshm|first.time|transfer|"
    r"retention|graduat|mission|control", re.I)
A0_MATERIAL = re.compile(r"common data set|\bcds\b|enrol|(?:19|20)\d\d\s?[-–/]\s?\d\d|withdrawn|draft|"
                         r"preliminary|supersed|\d\s?%", re.I)
A0_MAX = 60
ROW_LABEL = re.compile(
    r"\W*(?:A\.?\d{1,3}\W*)?(?:(?:main|admissions?|office|toll-?free|institution(?:al)?|contact|respondent|"
    r"home|work|business|www|your)\s+){0,4}(?:(?:tele)?phone|fax|e-?mail|street address|mailing address|"
    r"home ?page address|(?:first|last|middle) name|zip|postal code|address(?= line)|contact(?: person| name)?|"
    r"(?:prepared|submitted|completed) by|respondent)(?:\s+(?:number|address|line|code|\d|\([^)]{0,40}\)))*"
    r"\W*$", re.I)


def _luhn(text: str) -> bool:
    digits = [int(c) for c in text if c.isdigit()][::-1]
    return (sum(digits[::2]) + sum(sum(divmod(2 * d, 10)) for d in digits[1::2])) % 10 == 0


def _forbid(text: str):
    if SECRET.search(text):
        raise Hold("credential")
    if SSN.search(text) or any(_luhn(m[0]) and len(set(m[0])) > 3 for m in CARD.finditer(text)):
        raise Hold("private")


# Records about one person. These are lexical, like the SSN and card prohibitions above.
# Column labels must match a whole cell, so questions and counts that mention them pass.
ID_LABELS = {"student id", "student id number", "student number", "student identification number",
             "student identifier", "sid", "emplid", "banner id", "university id", "campus id",
             "patient id", "medical record number", "mrn", "case id", "case number", "case no"}
PERSON_LABELS = {"name", "student", "recipient", "patient", "client"}
PRIVATE_LABELS = {"id", "id number", "id no", "gpa", "personal email", "date of birth", "dob", "diagnosis",
                  "disability", "accommodation", "home address", "home phone"}
# Dropped from the front of a column label. "Average GPA" and the like stay aggregate.
QUALIFIERS = {"full", "legal", "first", "last", "current", "cumulative", "student", "recipient",
              "patient", "client"}
ID_VALUE = (r"#?(?!(?:19|20)\d\d(?:[-–](?:19|20)?\d\d)?(?![\w-]))"    # not a year or year range
            r"(?=(?:[A-Za-z_-]{0,16}\d){3})[\w-]{3,}")
PERSON_ID = re.compile(
    r"(?i:\b(?:(?:student|patient|banner|university|campus)\s*(?:id(?:entification)?|identifier|number|no\.?|#)"
    r"(?:\s*(?:number|no\.?|#))?|medical record (?:number|no\.?|#)|mrn|emplid|sid)"
    rf"\s*(?:[:#=]|\bis\b)?\s*){ID_VALUE}")
CASE_ID = re.compile(
    rf"(?i:\bcase\s*(?:id|number|no\.?|ref(?:erence)?\.?|#)\s*[:#]?\s*){ID_VALUE}"
    r"|(?i:\bcase)\s+#?[A-Z]{1,5}-\d{2,}|(?i:\bcase\s+#?[a-z]{1,5}-)\d{3,}")
ONE_PERSON = r"(?:(?i:\b(?:i|he|she|(?:the|this) (?:student|patient|client)))|\b[A-Z][a-z]+) "
DIAGNOSED = re.compile(
    ONE_PERSON + r"(?i:(?:was|has been|had been) (?:recently )?diagnosed)\b"
    r"|" + ONE_PERSON + r"(?i:(?:disclosed|reported|shared|revealed) (?:a|an|their|his|her|my) "
    r"(?:[a-z-]+ ){0,3}diagnosis)\b|(?i:\bdiagnosis\s*:\s*[a-z])")
PERSONAL = re.compile(
    r"\b(?:he|she|his|her|(?:the|this) (?:student|patient|client|complainant|respondent)|diagnos\w+|"
    r"date of birth|dob|medical|disabilit\w+|counsel\w+|disciplinary|accommodations?)\b", re.I)
CASE_NOTES = re.compile(r"\bcase[ -](?:notes?|files?|logs?)\b", re.I)
INTERNAL = re.compile(r"\b(?:internal|confidential|private|restricted|open)\b", re.I)


def _label(cell: str) -> str:
    cell = re.sub(r"\([^)]{0,60}\)", " ", cell).replace("#", " number ")
    words = re.findall(r"[a-z]+", cell.casefold())
    start = 0
    while start + 1 < len(words) and words[start] in QUALIFIERS:
        # Avoid rebuilding an entire untrusted cell for every prefix.
        if len(words) - start <= 3 and " ".join(words[start:]) in ID_LABELS:
            break
        start += 1
    return " ".join(words[start:])


def _roster(rows):
    """Hold an identifier beside or above its value, or per-person columns with entries."""
    identified, headed = set(), set()
    for i, row in enumerate(rows):
        labels = [_label(c) for c in row]
        for col, name in enumerate(labels):
            if name in ID_LABELS and col not in identified:
                identified.add(col)
                values = row[col + 1:col + 2] + [r[col] for r in rows[i + 1:] if col < len(r)]
                if any(re.fullmatch(ID_VALUE, v.strip()) for v in values):
                    raise Hold("private")
        keys = tuple(c for c, n in enumerate(labels)
                     if n in ID_LABELS or n in PERSON_LABELS or n in PRIVATE_LABELS)
        found = {labels[c] for c in keys}
        if (len(keys) < 2 or keys in headed or not found & (ID_LABELS | PRIVATE_LABELS)
                or not found & (ID_LABELS | PERSON_LABELS)):
            continue
        headed.add(keys)
        if any(sum(not FLAG.fullmatch(r[c]) and bool(r[c].strip()) for c in keys if c < len(r)) > 1
               for r in rows[i + 1:]):
            raise Hold("private")


def _records(units):
    """Hold a student-level roster, case notes or a personal diagnosis."""
    tables, lists, lines, listed, seen = {}, {}, [], [], set()
    for u in units:
        cells = [c.translate(MARK_NONE) for c in u.cells]
        if u.tag == "tr" and sum(bool(c.strip()) for c in cells) > 1:
            tables.setdefault(u.group, []).append(cells)
        if u.tag in ("dt", "dd"):
            lists.setdefault(u.group, []).append((u.tag, cells[0]))
        new = [x.strip() for c in cells for x in c.split("\n") if x.strip()]
        lines += new
        listed += [x.split(",") for x in new if "," in x]
    delimited = [re.split(r"[|\t]", x.strip("|\t ")) for x in lines if "|" in x or "\t" in x]
    pairs = ([[a], [b]] for a, b in zip(lines, lines[1:]))     # a label, then its value
    for items in lists.values():             # one definition list as a header and its row
        fields = [(a, b) for (s, a), (t, b) in zip(items, items[1:]) if (s, t) == ("dt", "dd")]
        tables[id(items)] = [[a for a, _ in fields], [b for _, b in fields]]
    for rows in (*tables.values(), delimited, listed, *pairs):
        _roster(rows)
    text = "\n".join(lines)
    if PERSON_ID.search(text) or DIAGNOSED.search(text):
        raise Hold("private")
    if PERSONAL.search(text):
        seen.add("personal")
    if CASE_ID.search(text):
        seen.add("case")
    for line in lines:                       # a heading or label, not a sentence about practice
        if CASE_NOTES.search(line) and len(line.split()) <= 12 and not line.endswith((".", "?")):
            seen.add("case")
            if INTERNAL.search(line):
                raise Hold("private")
    if {"case", "personal"} <= seen:
        raise Hold("private")


class Redactor:
    def __init__(self, units):
        self.keep = _words(" ".join(c for u in units for c in u.cells
                                    if u.tag == "title" or u.tag == "h1" and not u.contact))
        self.a0 = 0
        self.waiting = False                 # the last respondent line was a label with no value
        self.expect = ""                     # "name" or "any" after a label on its own line
        self.columns = None, {}              # a table and its columns headed by a person's name

    def is_name(self, run: str) -> bool:
        words = [w.strip(".,'’").casefold() for w in run.split()]
        return (not any(w in ORGANISATION for w in words) and _words(run) not in self.keep
                and not (len(words) == 1 and words[0] in MAYBE_NAME))

    def personal(self, text: str) -> bool:
        """Whether a value beside an explicit name label could be a name, in any case."""
        text = text.strip(" .,:;")
        return bool(PERSON.fullmatch(text) and _words(text) not in self.keep and not LABEL.fullmatch(text)
                    and not any(w.strip(".,'’").casefold() in NOT_NAME for w in text.split()))

    def follows(self, label: str, text: str) -> bool:
        """Whether text, next to or under a label of this kind, must be removed."""
        text = text.translate(MARK_NONE).strip()
        return bool(label == "name" and self.personal(text)
                    or label and RUN.fullmatch(text) and self.is_name(text))

    @staticmethod
    def kind(text: str) -> str:
        return "name" if NAME_LABEL.fullmatch(text) else (
            "any" if ROW_LABEL.match(text) or BARE_NAME.fullmatch(text) else "")

    def lines(self, text: str, person=False, label="") -> str:
        """Redact one cell line by line. A label can sit above its value inside it."""
        out = []
        for line in text.split("\n"):
            out.append(R if self.follows(label, line) else self.scrub(line, person))
            if line.strip():
                label = self.kind(line.translate(MARK_NONE))
        return "\n".join(out)

    def unnamed(self, text: str) -> str:
        """Remove possible names from contact-card text. An organisation's words stay;
        its distinguishing name survives only if single or in the title or heading."""
        def names(m):
            out, run = [], []
            for word in [*m[0].split(" "), None]:
                bare = word.strip(",.'’").casefold() if word else ""
                if word and not (len(bare) > 1 and bare in NOT_NAME):     # "A." is an initial
                    run.append(word)
                    continue
                name = " ".join(run)
                capitals = sum(any(c.isupper() for c in w) for w in run)
                # "Hazel Dean": a lone word before a role may be a whole name.
                role = capitals == 1 and len(bare) > 2 and bare not in ORGANISATION
                if (capitals > 1 or role) and _words(name.rstrip(",")) not in self.keep:
                    if MATERIAL.search(name):
                        raise Hold("private_scope")
                    name, word = R, None if role else word
                out += ([name] if run else []) + ([word] if word else [])
                run = []
            return " ".join(out)
        text = CAPS.sub(names, text)
        plain = text.translate(MARK_NONE)
        if CAPS.sub(names, plain) != plain:
            raise Hold("private")            # a name split by markup
        return text

    def scrub(self, text: str, person=False) -> str:
        """Remove contact details, URLs and identifiers from one line."""
        # Common login cues can resemble credential assignments. Redact
        # the entire value of these standalone cues, never export it.
        if cue := re.fullmatch(r"(username|password)\s*:\s*(NetID|Change)", text, re.I):
            return cue[1] + ": " + R
        _forbid(text.translate(MARK_NONE))
        plain = unicodedata.normalize("NFKC", text.translate(MARK_NONE))
        if any(len(p.findall(plain)) > len(p.findall(text)) for p in (EMAIL, PHONE)):
            raise Hold("private")            # value split by markup or disguised by look-alikes
        text, emails = EMAIL.subn(R, text)
        text = URL.sub(R, text)
        text = TRACK_LABEL.sub(lambda m: m[1] + R, text)
        text = TRACK.sub(R, text)
        before = text
        text = PHONE.sub(R, text)
        if PHONE_CUE.search(text):
            text = PHONE_LOOSE.sub(R, text)
        elif PHONE_SPACED.search(text):
            raise Hold("ambiguous_contact")
        text = STREET.sub(R, text)
        contact = emails or text != before
        text = TITLED.sub(R, text)
        text = CUED.sub(lambda m: m[0].replace(m[1], R) if self.is_name(m[1]) else m[0], text)
        text = ONE_AUTHOR.sub(lambda m: m[0].replace(m[1], R) if self.is_name(m[1]) else m[0], text)
        by = AUTHOR_LINE.match(text)
        if by and self.personal(by[2].translate(MARK_NONE)):
            text = by[1] + R
        text = ROLE.sub(lambda m: R if self.is_name(m[1]) else m[0], text)
        own = OWN_NAME.match(text)
        if own and not FLAG.fullmatch(own[2]) and (
                "name" != re.sub(r"\W", "", own[1]).casefold() or self.is_name(own[2])):
            text = own[1] + R
        if contact or person:
            text = RUN.sub(lambda m: R if self.is_name(m[0]) else m[0], text)
        plain = unicodedata.normalize("NFKC", text.translate(MARK_NONE)).replace(R, " ")
        _forbid(plain)
        if any(p.search(plain) for p in (EMAIL, URL, PHONE, TRACK)):
            raise Hold("private")            # split or disguised value survived
        return text

    def respondent(self, text: str, before="") -> str:
        if not text.strip() or FLAG.fullmatch(text) or text.strip() == R:
            return text
        if PUBLIC_A0.match(text):
            return self.scrub(text)
        m = LABEL.match(text)
        # Redacting here must not swallow an answer that belongs to another section.
        room = LABEL.fullmatch(before.strip()) and "\n" not in text and not A0_TOPIC.search(text)
        if (not room and any(A0_NEXT.match(x) or A0_CODE.match(x) for x in text.split("\n")) or not m and (
                A0_MATERIAL.search(text) or len(text.split()) > 12)):
            raise Hold("private_scope")
        rest = text[m.end():] if m else text
        if A0_MATERIAL.search(rest):
            raise Hold("private_scope")
        if m and (not rest.strip() or FLAG.fullmatch(rest)):
            return text
        return f"{m[0].rstrip()} {R}" if m else R

    def leaves(self, cells: list[str]) -> bool:
        """Whether a line ends the respondent section. Hold when a room could pass for an item."""
        if A0_NEXT.match(cells[0]):
            return True
        m = A0_CODE.match(cells[0])
        if not m:
            return False
        beside = cells[0][m.end():].strip()
        if not beside and len(cells) == 1 and not self.waiting and m[1].upper().replace(".", "") == "A1":
            return True                      # any other bare code could be a room
        if A0_TOPIC.search(" ".join([beside, *cells[1:]])) and (
                m[1].upper().replace(".", "") == "A1" or m[2] or not beside):
            return True
        raise Hold("private_scope")

    def line(self, cells: list[str]) -> list[str]:
        """Redact one line or one table row, tracking the A0 respondent section."""
        filled = [i for i, c in enumerate(cells) if c.strip()]
        if not filled:
            return cells
        plain = [c.translate(MARK_NONE) for c in cells]
        first = plain[filled[0]]
        joined = " ".join(plain[i] for i in filled)
        start = A0_START.match(joined)
        if start:
            self.a0, self.waiting = 1, False
            out = []
            for c in plain:
                m = A0_START.match(c)
                out.append((m[0] + self.respondent(c[m.end():])).strip() if m else self.respondent(c))
            return out
        if self.a0:
            if self.leaves([plain[i] for i in filled]):
                self.a0 = 0
            else:
                self.a0 += 1
                if self.a0 > A0_MAX:
                    raise Hold("private_scope")
                if len(filled) > 1 and not (LABEL.match(first) or PUBLIC_A0.match(first)):
                    raise Hold("private_scope")
                self.waiting = len(filled) == 1 and bool(LABEL.fullmatch(first.strip()))
                return [self.respondent(c, b) for b, c in zip(["", *plain], plain)]
        if len(filled) == 1:
            i = filled[0]
            label, self.expect = self.expect, self.kind(first)       # value may be on the next line
            return [R if j == i and self.follows(label, first) else self.scrub(c) for j, c in enumerate(cells)]
        self.expect = ""
        return self.row(cells, plain)

    def row(self, cells, plain):
        out, whole, label, above = [], False, "", []
        person = any(p.search(c) for c in plain for p in (EMAIL, PHONE))   # staff-directory row
        for c, p in zip(cells, plain):
            rows, flat = p.split("\n"), p.replace("\n", " ")
            if ROW_LABEL.match(flat) or NAME_LABEL.fullmatch(flat):
                whole = True
                out.append(self.lines(c, person))
            elif whole and p.strip() and not FLAG.fullmatch(p):
                if len(rows) > 1 and (A0_MATERIAL.search(p) or len(p.split()) > 40):
                    raise Hold("private_scope")      # more than a contact value
                out.append(R)
            elif len(above) == len(rows) > 1:        # stacked labels beside stacked values
                out.append("\n".join(R if ROW_LABEL.match(a) and x.strip() and not FLAG.fullmatch(x)
                                     or self.follows(self.kind(a), x) else self.lines(y, person)
                                     for a, x, y in zip(above, rows, c.split("\n"))))
            elif label:
                out.append("\n".join(R if self.follows(label, x) else y for x, y in zip(
                    rows, self.lines(c, person).split("\n"))))
            else:
                out.append(self.lines(c, person))
            kinds = [self.kind(x) for x in rows]
            if any(kinds):
                label = "name" if "name" in kinds else "any"
                above = rows
        return out

    @staticmethod
    def heads(u, plain) -> dict:
        """Columns of a heading row that hold people's names, and the fewest words to remove."""
        filled = [i for i, p in enumerate(plain) if p.strip()]
        named = {i: 1 for i in filled if NAME_LABEL.fullmatch(plain[i])}
        if any(CONTACT_COLUMN.fullmatch(p) for p in plain):
            named |= {i: 2 for i in filled if BARE_NAME.fullmatch(plain[i])}
        # "First Name | Zelda | Last Name | Quill" is a row of values, not a heading.
        heading = (all(u.tags[i] == "th" for i in filled) or any(i + 1 in named for i in named)
                   or all(i in named or LABEL.fullmatch(plain[i].strip()) or EXTRA_COLUMN.fullmatch(plain[i])
                          for i in filled))
        return named if heading else {}

    def unit(self, u: Unit):
        if u.tag == "tr" and sum(bool(c.strip()) for c in u.cells) > 1:
            plain = [c.translate(MARK_NONE).replace("\n", " ") for c in u.cells]
            if named := self.heads(u, plain):
                self.columns = u.group, named
            elif self.columns[0] == u.group:
                u.cells = [R if self.columns[1].get(i, 9) <= len(p.split()) and self.personal(p) else c
                           for i, (c, p) in enumerate(zip(u.cells, plain))]
            u.cells = self.line(u.cells)
        else:
            u.cells = ["\n".join(self.line([x])[0] for x in c.split("\n")) if c.strip() else c
                       for c in u.cells]
        if u.contact:
            u.cells = [self.unnamed(c) for c in u.cells]


AT = re.compile(r"@|[\[({]\s?at\s?[\])}]", re.I)
LOCAL = re.compile(r"\w\s?(?:@|[\[({]\s?at\s?[\])}])\s?[\w.-]*$", re.I)
HANDLE = re.compile(r"(?:^|\s)@\w")
ENDS = re.compile(rf"{DOT}{TLD}\b", re.I)


def _split_addresses(units):
    """Hold an address spread over neighbouring lines, cells or paragraphs."""
    texts = [x for u in units for c in u.cells for x in (y.strip() for y in c.translate(MARK_NONE).split("\n")) if x]
    for i, text in enumerate(texts):
        if AT.search(text):                  # a whole address was already removed
            for gap in ("", " "):
                before, after = gap.join(texts[max(i - 4, 0):i])[-70:], gap.join(texts[i + 1:i + 5])[:200]
                found = EMAIL.search(gap.join((before, text, after)))
                if found and (not HANDLE.search(text) or ENDS.search(found[0])):
                    raise Hold("private")
            if LOCAL.search(f"{before} {text}") and after.startswith(R) and not re.fullmatch(
                    r"follow @\w+", text, re.I):
                raise Hold("private")        # the rest of the address was removed as a site name


# ---------------------------------------------------------------- output

def _safe(text: str, pre=False) -> str:
    # Marks come from properly nested elements; redaction can orphan one, so rebalance.
    out, stack = [], []
    for c in text:
        tag = MARK_HTML.get(ord(c))
        if not tag:
            out.append(html.escape(c, quote=False) if c in "&<>" else c)
        elif tag[1] != "/":
            stack.append(tag)
            out.append(tag)
        elif stack and stack[-1][1:] == tag[2:]:
            stack.pop()
            out.append(tag)
    out.extend("</" + t[1:] for t in reversed(stack))
    text = "".join(out).replace(LINK, LINK_TEXT)
    return text if pre else text.replace("\n", "<br>")


def _render(u: Unit, compact=False) -> str:
    if compact and u.tag == "tr" and not any("|" in c for c in u.cells):
        return "<tr>" + "".join(_safe(c) + "|" for c in u.once())
    if compact and u.tag in ("li", "dt", "dd"):
        return f"<{u.tag}>{_safe(u.cells[0])}"
    if u.tag == "tr":
        return "<tr>" + "".join(f"<{t}>{_safe(c)}</{t}>" for t, c in zip(u.tags, u.cells)) + "</tr>"
    return f"<{u.tag}>{_safe(u.cells[0], u.tag == 'pre')}</{u.tag}>"


def _blocks(units, compact=False) -> list[str]:
    out, last, size = [], None, 0
    for u in units:
        wrap = {"tr": "table", "caption": "table", "li": "ul", "dt": "dl", "dd": "dl"}.get(u.tag)
        text, key = _render(u, compact), (wrap, u.group)
        if wrap and key == last and size + len(text) <= TABLE_CHARS:
            out[-1][1].append(text)
            size += len(text)
        else:
            out.append((wrap, [text]))
            last, size = key if wrap else None, len(text)
    texts = [f"<{w}>{''.join(t)}</{w}>" if w else t[0] for w, t in out]
    if not compact:
        return texts
    merged, last = [], "table"
    for (kind, _), text in zip(out, texts):  # a table always keeps a block of its own
        if "table" not in (kind, last) and len(merged[-1]) + len(text) <= TABLE_CHARS:
            merged[-1] += text
        else:
            merged.append(text)
        last = kind
    return merged


def _evidence(tree: Tree, compact: bool) -> list[dict]:
    units = Flat(tree, compact=compact).units or Flat(tree, noscript=True, compact=compact).units
    for unit in units:                       # only this module may say that text is a link
        text = unicodedata.normalize("NFKC", " ".join(unit.cells).translate(MARK_NONE))
        if LINK_TEXT.strip() in " ".join(text.casefold().split()):
            raise Hold("markup")
    _records(units)                          # before redaction hides the values
    redactor = Redactor(units)
    for unit in units:
        redactor.unit(unit)
    _split_addresses(units)
    texts = _blocks(units, compact)
    if not any(re.search(r"\w", re.sub(r"<[^>]*>|_", "", t.replace(R, ""))) for t in texts):
        raise Hold("no_content")
    blocks = [{"at": f"p1.b{i}", "text": t} for i, t in enumerate(texts, 1)]
    if len(json.dumps(blocks, ensure_ascii=False, sort_keys=True,
                      separators=(",", ":")).encode()) > MAX_JSON_BYTES:
        raise Hold("too_large")
    return blocks


def prepare(data: bytes) -> list[dict]:
    """Return the whole file's evidence, in order, or raise Hold. Never returns a subset."""
    if not isinstance(data, bytes):
        raise Hold("input")
    if len(data) > MAX_BYTES:
        raise Hold("too_large")
    if not data.strip():
        raise Hold("empty")
    try:
        tree = _parse(_decode(data))
        try:
            return _evidence(tree, False)
        except Hold as exc:
            if exc.code != "too_large":
                raise
        return _evidence(tree, True)
    except RecursionError:
        raise Hold("too_deep") from None
