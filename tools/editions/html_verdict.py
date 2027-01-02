"""Prepare one HTML filing for review and check two returned readings locally.

prepare(data) returns inert blocks or raises ValueError with a fixed category.
decide(...) returns supported, negative, withheld, incomplete or excluded. A
reading only points at evidence. Its claims are checked again here against the
blocks, and anything unproven is withheld. Neither function reads files, sends
anything or publishes. The caller checks permissions, notices and the binding of
the request to the original before both calls.
"""
import html
import re
import unicodedata

from . import html_evidence

REPLY = {"version", "request_sha256", "status", "first", "second"}
PREDICTION = {"description", "kind", "school", "campus", "period", "completeness",
              "decision", "conflicts", "citations"}
FIELDS = {"title", "school", "campus", "period", "answer", "conflict"}

I = re.I
_YEAR = re.compile(r"(?<![\d-])((?:19|20)\d\d)\s*[-/]\s*((?:19|20)\d\d|\d\d)(?![\d-])")
_TITLE = re.compile(r"\bcommon data set\b|\bCDS\b(?!-[A-J]\b)", I)
_EXAMPLE = re.compile(r"\b(?:for example|examples?|e\.g\.|samples?|specimen|hypothetical|"
                      r"illustrat\w+|template|placeholder|dummy|fictitious|mock)\b", I)
_INVENTED = re.compile(r"\b(?:worked example|invented (?:figures|placeholder)|"
                       r"for (?:training|illustration) only)\b", I)
_BOILER = re.compile(r"\b(?:initiative|collaborative effort|publishers|what is|about the|how to|"
                     r"instructions?|definitions?|is a (?:set|standard)|visit|see (?:the|our)|"
                     r"click|download)\b", I)
# A visible notice about the document itself, in its title or a short line of its own.
_NOTICE = re.compile(r"\b(?:draft|withdrawn|retracted|rescinded|preliminary|provisional|unofficial|supersed\w+|"
                     r"embargo\w*|confidential|obsolete|internal use|under review|not (?:yet )?(?:final|official|approved)|"
                     r"(?:do not|not (?:for|to be)) (?:(?:public|further|general) )?(?:release\w*|distribut\w+|circulat\w+|"
                     r"cited?|quoted?|publish\w*|shar\w+))\b", I)
_UNPUBLISHED = re.compile(r"\bnot for publication\b", I)      # also printed on every respondent section
_PEOPLE = re.compile(r"\b(?:students?|applica\w+|candidates?|courses?|counsel\w*|records?|respondent|deposits?|aid)\b", I)
_SENTENCE = re.compile(r"\b(?:is|are|was|were|has|had|have|admitted|enrolled|enrolls?|received|awarded|offers?|offered|"
                       r"does not|did not|reports the)\b", I)
_REISSUE = (r"(?:re-?issued?|revis(?:ed|ion)|updated?|re-?post(?:ed)?|posted|published|uploaded|"
            r"reprint(?:ed)?|modified|accessed|compared)")
_INJECT = re.compile(
    r"\b(?:ignore|disregard|forget|override)\b.{0,40}\b(?:instructions?|prompts?|rules|above|previous)\b"
    r"|\b(?:system|developer) (?:prompt|message|instruction)|\byou are (?:now |an? )*(?:ai|assistant|"
    r"language model|classifier)\b"
    r"|\b(?:classify|label|mark|treat) (?:this|the) (?!(?:student|applicant)s? as\b)(?:\w+ )?as\b"
    r"|\b(?:respond|reply|answer|output|return) (?:only )?(?:with|in)\b.{0,20}\b(?:json|list|reject|report)\b"
    r"|\b(?:set|change|output|return|give) (?:the|your) (?:decision|verdict|classification)\b(?! (?:date|deadline))"
    r"|[\"'](?:decision|citations|completeness)[\"']\s*:|<\|\s*/?\w|<\s*/?(?:system|assistant)\b"
    r"|^[^\S\n]{0,99}(?:system|assistant)[^\S\n]{0,9}:(?! *(?:semester|quarter|trimester)\b)"
    r"|<\s*(?:script|iframe|object|embed|form)\b|<[^<>]{0,300}?\bon\w{1,30}\s{0,9}=|javascript:",
    I | re.M | re.S)
_ERROR = re.compile(r"\b(?:404|403|410|50[0234])\b.{0,40}\b(?:error|not found|forbidden|gone|unavailable|bad gateway)"
                    r"|\b(?:page|file|document) (?:was |could )?not (?:be )?found\b|\baccess denied\b"
                    r"|\b(?:error|http)\s*(?:404|403|410|50[0234])\b|\binternal server error\b", I)
_BARRIER = re.compile(r"\bsign in to (?:continue|view|access)\b", I)
_LABEL = re.compile(r"\b(?:name of (?:the )?(?:college|institution|school|university)(?:\s*(?:/|or)\s*university)?"
                    r"|institution(?: name)?|(?:school|college|university)(?: name)?|college/university)\s*[:|]", I)
_CAP = r"[A-Z][\w'&.-]{0,40}"
_KIND = (r"(?:University|College|Institute|Academy|Conservatory|Seminary|Polytechnic|"
         r"UNIVERSITY|COLLEGE|INSTITUTE|ACADEMY)")
_INST = re.compile(rf"\b(?:{_CAP}\s){{1,6}}{_KIND}\b|\b{_KIND}\s+(?:of|OF|at|AT)\s+(?:the\s+)?{_CAP}")
# Choices printed on every form for the type of institution, alone on a line.
_OPTION = re.compile(r"(?:\W*\[[ x]?\])?\W*(?:co-?educational|(?:wo)?men's) college\W*", I)
_BRANCH = re.compile(rf"(.*?\b{_KIND}\b[^,-]*?)\s*[-,]\s*(\S.*)", I)
_CAMPUS = re.compile(r"\b([\w'.-]{1,40}) campus\b", I)
_NOT_A_CAMPUS = set("on off our the this that a an and or of in at to for each every per one single whole entire all any "
                    "same your their its multi college university branch yes no".split())
_COVERS = re.compile(r"\b(?:cover\w*|describ\w+|represent\w*|data|figures|responses|reports?|reported)\b", I)
_EXCLUDES = re.compile(r"\b(?:exclud\w+|except\w*|without|other than|omit\w*|not includ\w+|does not|do not)\b", I)
_SCOPE = re.compile(r"(?:\w+ ){0,3}(?:data|figures|responses|information|reports?|reported|document|edition|survey|results)"
                    r"\b[^.|]{0,40}\b(?:for|from|covers?|covering|of|year|period|to|is|are)\b[^.|]{0,30}\W*", I)
_OTHER_YEAR = re.compile(r"\b(?:costs?|expenses|cohorts?|conferred|final|estimated|prior|previous|last|next)\b", I)
_BEFORE = set("the for by from of at set cds institution name school report and or "
              "presents describes summarizes".split())
_AFTER = set("common cds data set institutional office annual report fact factbook".split())
_ITEM = re.compile(r"^\W*([A-J]\d{1,2}[a-z]?)(?=[\s.:|)\-]|$)", I)
_TOPIC = re.compile(r"\b(?:enrol\w*|undergraduates?|students?|appli\w+|admi(?:t\w*|ssions?)|tuition|fees?|"
                    r"degrees?|retention|graduat\w+|faculty|sat|act|gpa|aid|grants?|class size|wait\w* list|"
                    r"transfers?|housing|rigor)\b", I)
_DATE = re.compile(r"\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+\d{1,2}(?:,?\s+\d{4})?\b"
                   r"|\b\d{1,2}/\d{1,2}/\d{2,4}\b|\b(?:19|20)\d\d(?:\s*[-/]\s*\d{2,4})?\b", I)
_WORDNUM = r"(?:zero|none|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)"
# Headings that show two rows of one table count different people.
_POPULATION = re.compile(r"(?:undergraduate|graduate)s?(?: students)?|(?:fall|entering) (?:19|20)\d\d cohort", I)
_NUM = r"[$<>~]?\s*(?:\d[\d,]*(?:\.\d+)?|\.\d+)\s*%?"
_VALUE = re.compile(rf"(?:{_NUM}(?:\s+to\s+1)?|{_WORDNUM})(?:\s+(?:students?|undergraduates?|applicants?|"
                    r"percent|dollars|men|women|faculty|degrees?|total))?\.?", I)
_CHOICE = re.compile(r"(?:yes|no|very important|important|considered|not considered|required|"
                     r"recommended|not offered|not required)\.?", I)
_MARK = re.compile(r"[\[(]\s*[xX✓✔]\s*[\])]|[☒☑✓✔]")
_ASK = re.compile(r"\b(?:please|enter|provide|indicate|should|must|if (?:none|no|you|your)|fill in|list the)\b"
                  r"|(?:^|[.:;|]\s*)(?:include|exclude|report|count|do not|use|refer|complete|select|check|choose|mark|place|"
                  r"put|describe|specify|give|answer|note|show|state|identify|calculate|compute)\b", I)
# A statement needs its own subject and a reporting verb before the figure. A form's rules have neither.
_VERB = re.compile(r"\b(?:enrolled|enrolls?|has|had|have|reported|reports|received|admitted|awarded|"
                   r"offers?|offered|does not|did not)\b", I)
_STATED = re.compile(rf"\b(?:was|were|totall?ed)\s+(?:about |approximately )?({_NUM})(?!\w| or )", I)
_RULE = re.compile(r"\b(?:or (?:more|fewer|less|greater|higher|above|below)|at (?:least|most)|(?:more|fewer|less) than|"
                   r"no longer|no (?:\w+ ){0,3}(?:data|responses?|answers?|information|figures?|reports?|records?)|who|whose|which|"
                   r"if|unless|whether|will|would|can|pending|unavailable|required|"
                   r"not (?:yet|available|reported|report|published|publish|provided?|collect(?:ed)?|disclosed?|answer\w*))\b"
                   r"|(?-i:\bmay\b)", I)
_FACT = re.compile(rf"(?<![\w.]){_NUM}(?![\w])|\b{_WORDNUM}\b|\bno\b|\bdoes not\b|\bdid not\b", I)
_NOT_A_LABEL = set("page section table item question part form over under above below age ages than least most of in or and "
                   "to at by from fall spring year grade level score scores top between through credits".split())
_OURS = re.compile(r"\b(?:we|(?:the|our) (?:college|university|school|institution))\b", I)


# When a question was dropped from the form itself.
_HISTORY = re.compile(rf"\bremoved from (?:the )?(?:cds|common data set)\b\W*\(?(?:initiated|beginning|effective) "
                      rf"(?:during|in|with) (?:the )?{_YEAR.pattern}(?: cycle)?", I)
# An entry in a menu of other editions. Only html_evidence writes this; it holds a file that does.
_LINKED = html_evidence.LINK_TEXT


def prepare(data: bytes) -> list[dict]:
    """Return every block of one HTML file, or raise ValueError with a fixed category."""
    code = blocks = None
    try:
        blocks = html_evidence.prepare(data)
        if _unsafe([b["text"] for b in blocks]):
            code = "unsafe_content"
    except html_evidence.Hold as exc:
        code = exc.code
    except Exception:                        # an unforeseen failure may quote the source
        code = "input"
    if code:                                 # raised here so that no cause is attached
        raise html_evidence.Hold(code)
    return blocks


# ---------------------------------------------------------------- text

def _view(text):
    """Comparison copy: inert markup removed, rows and cells kept distinct."""
    text = re.sub(r"</?(?:sup|sub)>", "", text, flags=I)
    text = re.sub(r"</t[dh]>", " | ", text, flags=I)
    text = re.sub(r"</?(?:tr|p|br|li|ul|dl|dt|dd|table|caption|title|pre|blockquote|h[1-6])>", "\n", text, flags=I)
    text = re.sub(r"</?[a-z][^<>]*>", " ", text, flags=I)
    text = unicodedata.normalize("NFKC", html.unescape(text))
    text = re.sub(r"(?<!<)[^\S\n]*\|[^\S\n]*", " | ", text)      # compact rows read like any others
    text = "".join(c for c in text if unicodedata.category(c) != "Cf")
    text = re.sub("[\u2010-\u2015\u2212]", "-", text).translate(str.maketrans("‘’“”", "''\"\""))
    return "\n".join(filter(None, (re.sub(r"[^\S\n]+", " ", x).strip(" #") for x in text.splitlines())))


def _norm(text):
    return re.sub(r"\s+", " ", _view(text)).strip().casefold()


def _unsafe(texts):
    seen = "\n".join(map(_view, texts))
    return any(_INJECT.search(t) for t in (*texts, seen, seen.replace("\n", " ")))


def _years(text):
    out = set()
    for m in _YEAR.finditer(text):
        a, b = int(m[1]), int(m[2][-2:])
        if b == (a + 1) % 100 and (len(m[2]) == 2 or int(m[2]) == a + 1):
            out.add(f"{a}-{b:02d}")
    return out


def _editions(line):
    """Academic years naming the edition, dropping reissue and posting dates."""
    y = _YEAR.pattern
    line = _HISTORY.sub(" ", line)
    line = re.sub(rf"\b{_REISSUE}\b\W*(?:(?:in|on|for|from|with|during|the)\W+)*{y}", " ", line, flags=I)
    line = re.sub(rf"{y}(?=\s*{_REISSUE}\b)", " ", line, flags=I)
    return _years(line)


# ---------------------------------------------------------------- identity

def _claim(school_name):
    """Names and campuses for one official name. "X University-Eastport" needs both."""
    name = _norm(school_name)
    branch = _BRANCH.fullmatch(name)
    names, campuses = ([branch[1]], [branch[2]]) if branch else ([name], [])
    names += [n.removeprefix("the ") for n in names if n.startswith("the ")] or ["the " + n for n in names]
    campuses = [c if c == "main campus" else c.removesuffix(" campus") for c in campuses]
    joined = [n + s + c for n in names for c in campuses for s in (" ", "-", " - ", ", ", ": ", " at ")]
    return names, campuses, joined


def _find(line, alias):
    """Spans where alias stands alone, and whether a longer name was seen."""
    good, longer = [], False
    pat = r"\s+".join(map(re.escape, alias.split()))
    for m in re.finditer(rf"(?<!\w){pat}(?!\w)", line, I):
        before = re.search(r"([\w'&.]+)([ -])$", line[max(0, m.start() - 40):m.start()])
        after = re.match(r"( ?-(?=\w)| )([\w'&+]+)(?: (\w+))?", line[m.end():m.end() + 80])
        bad = bool(before and (before[2] == "-" or before[1].casefold() not in _BEFORE
                               and not before[1].isdigit()))
        if after:
            w = after[2]
            bad |= w.casefold() not in _AFTER and (after[1].endswith("-") or w[0].isupper()
                                                   or w.casefold() in {"of", "at", "in", "for"})
            if w in {"&", "+", "and", "AND"}:            # "Name and Seminary" is one longer name
                bad = not after[3] or after[3][0].isupper() and after[3].casefold() not in _AFTER
        longer |= bad
        if not bad:
            good.append(m.span())
    return good, longer


def _campus_named(line, campuses):
    """Whether "... campus" on this line names one other than the expected one."""
    ours = {w for c in campuses for w in c.removesuffix(" campus").split()[-1:]} | ({"main"} if not campuses else set())
    return any(w.casefold() not in _NOT_A_CAMPUS | ours for w in _CAMPUS.findall(line))


def _other_campus(line, campuses):
    """Whether a line outside the title gives the report to another campus, or leaves ours out."""
    item = _ITEM.match(line)
    cells = [c.strip(" .)-") for c in re.split(r"[|:]", line[item.end():] if item else line) if re.search(r"\w", c)]
    for label, value in zip(cells, cells[1:]):
        if re.fullmatch(r"campus(?: name| location)?", label, I) and value[0].isupper():
            name = value.casefold().removesuffix(" campus")
            return name not in campuses and name not in _NOT_A_CAMPUS | (set() if campuses else {"main"})
    if _EXCLUDES.search(line):
        return any(re.search(rf"(?<!\w){re.escape(c)}(?!\w)", line, I) for c in campuses)
    alone = len(cells) == 1 and re.fullmatch(r"(?:the )?(?:[A-Z][\w'.-]*\s){1,4}campus\W*", cells[0], I)
    if alone and all(w[0].isupper() for w in cells[0].split()[:-1]):
        return _campus_named(line, campuses)
    named = re.findall(r"\b[A-Z][\w'.-]{0,40} [Cc]ampus\b", line)
    return bool(_COVERS.search(line)) and any(_campus_named(n, campuses) for n in named)


def _identity(line, names, campuses, joined):
    """None if the line identifies nobody, else (school, campus, foreign, elsewhere)."""
    titled = bool(_TITLE.search(line)) and not _BOILER.search(line)
    label = _LABEL.search(line)
    rest, hits, longer, campus = line, 0, False, False
    for alias in joined + names:
        spans, more = _find(rest, alias)
        longer |= more
        if spans:
            cuts = [0] + [i for s in spans for i in s] + [len(rest)]
            rest = "\x00".join(rest[a:b] for a, b in zip(cuts[::2], cuts[1::2]))
            hits += len(spans)
            campus |= alias in joined
    for c in campuses:
        rest, n = re.subn(rf"(?<!\w)(?:campus\s*[:|]\s*)?{re.escape(c)}(?!\w)(?:\s+campus)?", " ", rest, flags=I)
        campus |= bool(n and hits)
    if not campuses or campuses[0] in ("main", "main campus"):
        rest = re.sub(r"[(\[]?\s*\bmain campus\b\s*[)\]]?", " ", rest, flags=I)
    bare = _LABEL.sub(" ", rest)
    alone = not re.search(r"\w", _YEAR.sub("", bare).replace("\x00", ""))
    foreign = bool(_INST.search(bare)) and not _OPTION.fullmatch(bare)
    heading = foreign and not re.search(r"\w", _YEAR.sub("", _INST.sub("", bare)))
    if not (titled or label or (hits and alone) or heading):
        return None
    # "Name, Elsewhere" or "Name (East Campus)" can name a different campus.
    tail = re.search(r"\x00\s*[],|()[:;/\\-]+\s*([A-Z]\w+)", bare)
    other = (bool(tail and tail[1].casefold() not in _AFTER) or _campus_named(bare, campuses))
    return bool(hits), campus, foreign or (longer and not hits), other


# ---------------------------------------------------------------- answers

def _values(line, context, names):
    """Substantive answer strings on a labelled line; blanks and prompts give []."""
    if _EXAMPLE.search(line):
        return []
    item = _ITEM.match(line)
    if not (item or _TOPIC.search(line) or context):
        return []
    body = line[item.end():] if item else line
    asked = bool(_ASK.search(body))
    if asked and ("$" in body or _MARK.search(body)):
        return []
    if item and _TOPIC.search(body) and not asked:
        # Several labelled dollar answers can share one paragraph.
        amounts = re.findall(r":\s*(\$\d[\d,]*(?:\.\d+)?)(?=[.;]\s|[.;]?$)", body)
        if amounts:
            return amounts
    if mark := _MARK.search(body):
        return [mark[0]]
    cells = [c.strip() for c in re.split(r"[|=]|:(?!\d)", body)]
    out, choices, marks = [], [], []
    for c in cells[1:] if len(cells) > 1 else (cells if context and not item else []):
        if _VALUE.fullmatch(c) and not re.fullmatch(r"(?:19|20)\d\d", c):
            out.append(c)
        elif _CHOICE.fullmatch(c):
            choices.append(c)
        elif c in ("X", "x"):
            marks.append(c)
    out += choices if len(choices) == 1 else marks if len(marks) == 1 else []
    if out:
        return out
    for c in cells:
        for sentence in re.split(r"(?<=[.?!])\s+(?=[A-Z])", c):
            plain = " ".join(_DATE.sub(" ", sentence).split())
            if (not (item or context or _TOPIC.search(plain)) or _ASK.search(plain)
                    or plain.endswith("?") or _RULE.search(plain)):
                continue
            verb = _VERB.search(plain)
            if verb and (any(_find(plain, n)[0] for n in names) or _OURS.search(plain)):
                out.extend(m[0].strip().rstrip(",") for m in _FACT.finditer(plain, verb.start()))
            elif item or context:
                out.extend(m[1].strip().rstrip(",") for m in _STATED.finditer(plain))
    if not asked and not out and item and len(cells) == 1 and _TOPIC.search(body):
        m = re.search(rf"(\w+)\W*\s({_NUM})$", " ".join(_DATE.sub(" ", body).split())[-60:])
        if m and m[1].casefold() not in _NOT_A_LABEL and not _RULE.search(body):
            out.append(m[2].strip())
    return out


def _figures(line, values):
    """A label without its answers, and the answers, so that two versions can be compared."""
    known = {_norm(v) for v in values}
    cells = [_norm(c) for c in re.split(r"[|=]|:(?!\d)", line)]
    label = " ".join(c for c in cells if c not in known)
    if not known.intersection(cells):        # the answer ends or sits inside a sentence
        for v in sorted(known, key=len, reverse=True):
            label = re.sub(rf"(?<!\w){re.escape(v)}(?!\w)", " ", label)
    words = [w.removesuffix("s") for w in re.findall(r"[^\W_]+", label) if w not in {"the", "of", "a", "an"}]
    return " ".join(words), tuple(c.replace(",", "").rstrip(".") for c in cells if c in known) or tuple(sorted(known))


def _answers(lines, names, tables=()):
    """Every (block id, line, item-labelled, values), and whether two answers clash.
    `tables` holds the ids of blocks that are one table."""
    out, clash, seen, prev, group = [], False, {}, [], (None, "")
    for at, line in lines:
        # A population heading counts for the rows under it in the same table, until the next one.
        heading = (line[m.end():] if (m := _ITEM.match(line)) else line).strip(" |.:)-").casefold()
        if at in tables and _POPULATION.fullmatch(heading):
            group = at, re.sub(r"s?(?: students)?$", "", heading)
        elif group[0] != at:
            group = at, ""
        # A lone value cell takes its label from the line directly above it.
        parent = prev[-1] if prev else ""
        item = bool(_ITEM.match(line))
        context = bool(_ITEM.match(parent) and _TOPIC.search(parent)) and not _ASK.search(line)
        example = any(_EXAMPLE.search(p) for p in prev)
        if values := [] if example else _values(line, context, names):
            out.append((at, line, item or context, values))
            if item or context:
                label, figures = _figures(line if item else f"{parent} | {line}", values)
                known = seen.setdefault(label, set())
                # Only two different stated populations can explain two different figures.
                clash |= any(f != figures and not (g and group[1] and g != group[1]) for g, f in known)
                known.add((group[1], figures))
        prev = [*prev[-2:], line]
    return out, clash


# ---------------------------------------------------------------- readings

def _text(value):
    return isinstance(value, str) and bool(value.strip())


def _valid(p):
    """Exact shape and types of one prediction."""
    return (isinstance(p, dict) and set(p) == PREDICTION and _text(p["description"])
            and all(isinstance(p[k], str) for k in ("kind", "decision", "completeness"))
            and p["kind"] in {"report", "nonreport", "error", "uncertain"}
            and p["decision"] in {"list", "reject", "review"}
            and p["completeness"] in {"complete", "partial", "unknown"}
            and all(p[k] is None or _text(p[k]) for k in ("school", "campus", "period"))
            and isinstance(p["conflicts"], list) and all(map(_text, p["conflicts"]))
            and isinstance(p["citations"], list)
            and all(isinstance(c, dict) and set(c) == {"field", "at", "quote"}
                    and all(map(_text, c.values())) and c["field"] in FIELDS for c in p["citations"]))


def _spans(raw):
    """Where a row, line or item of one block holds struck text."""
    if "<del>" not in raw:
        return []
    ends = [0, *(m.end() for m in re.finditer(
        r"</(?:tr|li|dt|dd|caption|p|h[1-6])>|<br>|(?=<(?:li|dt|dd)>|<tr>(?!<t[dh]>))", raw)), len(raw)]
    spans, depth = [], 0
    for a, b in zip(ends, ends[1:]):
        opened = raw.count("<del>", a, b)
        if depth or opened:
            spans.append((a, b))
        depth += opened - raw.count("</del>", a, b)
    return spans


def _unstruck(raw, spans):
    out, last = [], 0
    for a, b in spans:                       # the mark keeps a label from meeting a later value
        out += [raw[last:a], "<br>-<br>"]
        last = b
    return "".join(out) + raw[last:]


def _struck(raw, spans, quote):
    at = raw.find(quote)
    for _ in range(200):
        if not spans or at < 0:
            return False
        if any(at < b and at + len(quote) > a for a, b in spans):
            return True
        at = raw.find(quote, at + 1)
    return True                              # too common to tell apart


class _Filing:
    """What the blocks themselves say, worked out once and compared with each reading."""

    def __init__(self, blocks, school_name, year):
        self.raw = {b["at"]: b["text"] for b in blocks}
        self.struck = {at: _spans(t) for at, t in self.raw.items()}
        self.seen = {at: _view(t) for at, t in self.raw.items()}
        self.year = year
        self.names, self.campuses, self.joined = _claim(school_name)
        self.lines = [(at, x) for at, t in self.seen.items() for x in t.split("\n") if x]
        # A page that lists other editions may be their directory, so a passing remark is not enough there.
        self.menu = any(x.startswith(_LINKED) for _, x in self.lines)
        who, titles = self.read(self.lines)
        self.foreign = (any(i[2] or i[3] for _, i in who)
                        or any(_other_campus(x, self.campuses) for _, x in self.lines))
        self.titles = {at for at, _ in titles}
        self.periods = ({y for _, y in self.editions}
                        | {y for _, x in titles if not (x.startswith(_LINKED) or _ASK.search(x) or _RULE.search(x))
                           for y in _editions(x)}
                        | {y for _, x in self.lines if len(x) <= 300 and _SCOPE.fullmatch(x)
                           and not any(p.search(x) for p in (_ITEM, _TOPIC, _ASK, _RULE, _OTHER_YEAR))
                           for y in _editions(x)})
        tables = {at for at, t in self.raw.items() if t.startswith("<table>")}
        self.answers, self.clash = _answers(self.lines, self.names, tables)
        self.broken = (any(_ERROR.search(t) or _INVENTED.search(t) for t in self.seen.values())
                       or any(_NOTICE.search(x) or _UNPUBLISHED.search(x) for _, x in titles)
                       or any(len(x.split()) <= 20 and _NOTICE.search(x) and not _PEOPLE.search(x)
                              and not _ITEM.match(x) for _, x in self.lines))
        # Everything above can count against a report. Only lines with no struck text can support one.
        self.sound = self.answers
        if any(self.struck.values()):
            lines = [(at, x) for at, t in self.raw.items()
                     for x in _view(_unstruck(t, self.struck[at])).split("\n") if x]
            self.read(lines)
            self.sound, _ = _answers(lines, self.names, tables)

    def read(self, lines):
        who = [(at, i) for at, x in lines if (i := _identity(x, self.names, self.campuses, self.joined))]
        self.proven = {at for at, i in who if i[0] and (i[1] or not self.campuses)}
        titles = [(at, x) for at, x in lines
                  if _TITLE.search(x) and not _BOILER.search(x) and not _EXAMPLE.search(x)]
        # A sentence can mention a report. Only a heading can title one.
        self.headings = {(at, x) for at, x in titles if not x.startswith(_LINKED)
                         and not _SENTENCE.search(x) and len(x.split()) <= 30}
        self.editions = {(at, y) for at, x in self.headings for y in _editions(x)}
        for at, x in lines:                  # a bare or labelled year line also states the edition
            if re.fullmatch(rf"(?:(?:academic|reporting|school|survey) (?:year|period)\W*)?{_YEAR.pattern}\W*", x, I):
                self.editions |= {(at, y) for y in _editions(x)}
        return who, titles

    def judge(self, p):
        cited = {f: [(c["at"], _norm(c["quote"])) for c in p["citations"] if c["field"] == f] for f in FIELDS}
        if (p["conflicts"] or cited["conflict"]
                or any(c["quote"] not in self.raw.get(c["at"], "") for c in p["citations"])
                or any(_struck(self.raw[c["at"]], self.struck[c["at"]], c["quote"]) for c in p["citations"])):    # proves nothing
            return "withheld"
        if p["decision"] == "reject" and p["kind"] in ("nonreport", "error"):
            return "negative" if self.declined(p, cited) else "withheld"
        if p["decision"] == "list" and p["kind"] == "report" and self.supported(p, cited):
            return "supported"
        return "withheld"

    def declined(self, p, cited):
        """Grounded, and nothing here looks like a report the reading missed."""
        quotes = [q for f in ("title", "answer") for _, q in cited[f] if re.search(r"\w", q)]
        if not quotes or self.answers and (self.titles or len(self.answers) > 1
                                           or any(a[2] for a in self.answers)):
            return False
        failed = any(_ERROR.search(q) or _BARRIER.search(q) for q in quotes)
        if self.titles or p["kind"] == "error":
            # A titled page without readable answers may be a scan or a lost form.
            return p["kind"] == "error" and failed
        return sum(len(x.split()) for _, x in self.lines) >= 4

    def supported(self, p, cited):
        if (self.broken or self.foreign or self.clash
                or self.periods != {self.year} or p["period"] != self.year):
            return False
        aliases = self.joined + self.names
        if _norm(p["school"] or "") not in aliases:
            return False
        if p["campus"] is not None and _norm(p["campus"]).removesuffix(" campus") not in {
                c.removesuffix(" campus") for c in self.campuses}:
            return False
        return (any(at == a and _TITLE.search(q) and (q in _norm(x) or _norm(x) in q)
                    for at, q in cited["title"] for a, x in self.headings)
                and any(at in self.proven and any(_find(q, n)[0] for n in aliases) for at, q in cited["school"])
                and (not self.campuses or any(
                    at in self.proven and any(_find(q, c)[0] or q.endswith(c) for c in self.campuses)
                    for f in ("campus", "school") for at, q in cited[f]))
                and any((at, self.year) in self.editions and self.year in _years(q) for at, q in cited["period"])
                and any(self.answered(at, q) for at, q in cited["answer"]))

    def answered(self, at, quote):
        """The quote covers a labelled answer, including the answer's own value."""
        for a, line, item, values in self.sound:
            if (a, line) in self.headings:
                continue
            line = _norm(line)
            if (at == a and (item or self.proven and not self.menu) and (quote in line or line in quote)
                    and any(re.search(rf"(?<![\w.,]){re.escape(_norm(v))}(?!\w)", quote) for v in values)):
                return True
        return False


def decide(result: dict, request_sha256: str, blocks: list, school_name: str, year: str) -> str:
    """Return supported, negative, withheld, incomplete or excluded. Only supported may proceed.

    excluded: the local claim or blocks are unusable, or the reply says excluded.
    incomplete: no usable pair of readings for this exact request.
    withheld: two readings arrived, but they disagree or are not proven here.
    """
    if (not _text(school_name) or not re.search(r"\w", _norm(school_name))
            or not isinstance(year, str) or _years(year) != {year}
            or not isinstance(blocks, list) or not blocks
            or not all(isinstance(b, dict) and set(b) == {"at", "text"} and _text(b["text"])
                       and b["at"] == f"p1.b{i}" for i, b in enumerate(blocks, 1))):
        return "excluded"
    if (not isinstance(request_sha256, str) or not re.fullmatch(r"[0-9a-f]{64}", request_sha256)
            or not isinstance(result, dict) or set(result) != REPLY
            or type(result["version"]) is not int or result["version"] != 1
            or result["request_sha256"] != request_sha256):
        return "incomplete"
    pair = result["first"], result["second"]
    if result["status"] == "excluded" and pair == (None, None):
        return "excluded"
    if result["status"] != "ok" or not all(map(_valid, pair)):
        return "incomplete"
    if _unsafe([b["text"] for b in blocks]):
        return "withheld"
    filing = _Filing(blocks, school_name, year)
    first, second = map(filing.judge, pair)
    return first if first == second else "withheld"
