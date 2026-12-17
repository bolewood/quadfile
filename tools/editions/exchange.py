"""Private v1 exchange over two trusted local directories, one writer per filing."""
import hashlib
import json
import re
from datetime import datetime
from pathlib import Path
from tempfile import NamedTemporaryFile
from uuid import UUID

from jsonschema import Draft202012Validator, ValidationError


def digest(data):
    return hashlib.sha256(data).hexdigest()


def encode(value):
    return json.dumps(value, allow_nan=False, sort_keys=True, separators=(",", ":")).encode()


def require(ok, reason):
    if not ok:
        raise ValueError(reason)


def decode(data):
    def unique(pairs):
        obj = dict(pairs)
        require(len(obj) == len(pairs), "duplicate key")
        return obj

    return json.loads(data.decode("utf8"), object_pairs_hook=unique,
                      parse_constant=lambda _: require(False, "invalid number"))


def create(path, data):
    """Atomic create only. Retry identical bytes or stop on conflict."""
    path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    with NamedTemporaryFile(dir=path.parent) as tmp:
        tmp.write(data)
        tmp.flush()
        try:
            path.hardlink_to(tmp.name)
        except FileExistsError:
            require(path.read_bytes() == data, "conflicting bytes")


def check_result(result, request, doc, revision, validate):
    validate(result)
    require((result["document_id"], result["revision"]) == (doc, revision), "wrong filing")
    status = result["status"]
    if status == "rejected":
        return
    require((status == "withdrawn") == (request["action"] == "withdraw"), "wrong action")
    if status == "withdrawn":
        return
    edition = result["edition"]
    require(all(edition["document"][k] == request[k] for k in
                ("institution", "institution_id", "edition", "format", "source_sha256")), "wrong source")
    codes = [s["code"] for s in edition["sections"]]
    missing = [k for k in "ABCDEFGHIJ" if k not in codes]
    require(codes == sorted(set(codes)) and missing == result["missing_sections"]
            and bool(missing) == (status == "partial"), "wrong coverage")

    def aligned(answer):
        for row in answer.get("rows", []):
            require(len(row["values"]) == len(answer["columns"]), "unaligned table")
        for item in answer.get("items", []):
            aligned(item)

    for section in edition["sections"]:
        for question in section["questions"]:
            require(("pages" in question) == (request["format"] == "pdf"), "wrong reference")
            for answer in question["answers"]:
                aligned(answer)


class Filing:
    """The local archive must survive restores. Call poll again before every use."""

    def __init__(self, archive, exchange, schemas, doc):
        require(str(UUID(doc)) == doc, "invalid ID")
        self.doc = doc
        self.local = Path(archive)
        self.remote = Path(exchange) / "v1"
        self.requests = self.local / "requests" / doc
        self.notices = self.remote / "notices" / doc
        self.validators = {}
        for kind in ("request", "result"):
            schema = decode((Path(schemas) / f"{kind}.schema.json").read_bytes())
            self.validators[kind] = Draft202012Validator(schema).validate

    def latest(self, directory):
        return max((int(p.stem) for p in directory.glob("*.json")), default=0)

    def issue(self, rev, body, source=None):
        require(type(rev) is int and 1 <= rev <= 999999999
                and rev >= max(self.latest(self.requests), self.latest(self.remote / "requests" / self.doc)),
                "stale revision")
        key = f"{self.doc}/{rev}.json"
        request = decode(body)
        if request["action"] == "submit":
            self.check_notices()
            base = request.copy()
            prior = base.pop("supersedes", None)
            self.validators["request"](base)
            results = self.local / "results" / self.doc
            for n in sorted((int(p.stem) for p in results.glob("*.json") if int(p.stem) < rev), reverse=True):
                old = (results / f"{n}.json").read_bytes()
                if "edition" in decode(old):
                    require(prior and prior["sha256"] == digest(old), "missing replacement link")
                    break
            if "supersedes" in request:
                require(isinstance(prior, dict) and set(prior) == {"sha256", "reason"}
                        and isinstance(prior["reason"], str) and prior["reason"].strip()
                        and re.fullmatch("[0-9a-f]{64}", prior["sha256"]), "invalid replacement")
            sha = digest(source)
            require(sha == request["source_sha256"], "source mismatch")
            create(self.local / "sources" / sha, source)
        else:
            require(request["action"] == "withdraw", "invalid action")
            if len(request) > 1:
                require(set(request) == {"action", "scope", "source_sha256", "effective_at"}
                        and request["scope"] and re.fullmatch("[0-9a-f]{64}", request["source_sha256"])
                        and datetime.fromisoformat(request["effective_at"]).tzinfo, "invalid withdrawal")
        # Retire the previous revision even if transfer is interrupted.
        create(self.requests / f"{rev}.json", body)
        if request["action"] == "submit":
            create(self.remote / "sources" / sha, source)
        create(self.remote / "requests" / key, body)

    def check_notices(self):
        # Even a late notice about an older revision pauses the whole filing.
        for path in self.notices.glob("*.json"):
            saved = self.local / "notices" / self.doc / path.name
            if not saved.exists():
                rev = max(self.latest(self.requests), int(path.stem)) + 1
                self.issue(rev, encode({"action": "withdraw"}))
                create(saved, path.read_bytes())
                raise ValueError("notice received, withdrawal issued")
            require(saved.read_bytes() == path.read_bytes(), "changed notice")

    def poll(self):
        try:
            self.check_notices()
        except ValueError:
            return "suppressed", None
        rev = self.latest(self.requests)
        require(rev and rev == self.latest(self.remote / "requests" / self.doc),
                "reconcile local and shared requests")
        key = f"{self.doc}/{rev}.json"
        body = (self.local / "requests" / key).read_bytes()
        request = decode(body)
        withdrawing = request["action"] == "withdraw"
        path = self.remote / "deliveries" / key
        if not path.exists():
            return ("suppressed" if withdrawing else "pending"), None
        record = path.read_bytes()
        receipt = {"manifest_sha256": digest(record)}
        create(self.local / "deliveries" / key, record)
        try:
            m = decode(record)
            require(type(m["revision"]) is int, "invalid revision")
            raw = (self.remote / "results" / key).read_bytes()
            result = decode(raw)
            expected = dict(document_id=self.doc, revision=rev, schema_version="1",
                            request_sha256=digest(body), result_sha256=digest(raw),
                            state=result["status"], missing_sections=result.get("missing_sections", []))
            for field in ("source_sha256", "supersedes", "scope", "effective_at"):
                if not withdrawing or field in request:
                    expected[field] = request.get(field)
            require(all(m.get(k) == v for k, v in expected.items()), "delivery mismatch")
            require((self.remote / "requests" / key).read_bytes() == body, "request mismatch")
            if not withdrawing:
                sha = request["source_sha256"]
                for root in (self.local, self.remote):
                    require(digest((root / "sources" / sha).read_bytes()) == sha, "source mismatch")
            check_result(result, request, self.doc, rev, self.validators["result"])
            require(not m.get("issue") and not m.get("restriction"), "requires review")
            if result["status"] == "rejected":
                raise ValueError(result["reason"])
            create(self.local / "results" / key, raw)
            disposition = "suppressed" if withdrawing else "accepted"
        except (ValueError, KeyError, TypeError, AttributeError, FileNotFoundError, ValidationError):
            disposition = "exception"
        self.check_notices()
        if rev != self.latest(self.requests):
            return self.poll()
        receipt["disposition"] = disposition
        create(self.local / "receipts" / key, encode(receipt))
        create(self.remote / "receipts" / key, encode(receipt))
        return disposition, result if disposition == "accepted" else None
