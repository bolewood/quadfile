"""Private v1 exchange over a private archive and conditional writes, one writer per filing."""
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
    return (json.dumps(value, allow_nan=False, ensure_ascii=False, separators=(",", ":")) + "\n").encode()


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
            return "created"
        except FileExistsError:
            require(path.read_bytes() == data, "conflicting bytes")
            return "identical"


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


class Directory:
    """Offline counterpart for rehearsals."""
    def __init__(self, root):
        self.root = Path(root) / "v1"

    def get(self, key):
        return (self.root / key).read_bytes()

    def put(self, key, data):
        return create(self.root / key, data)

    def keys(self, prefix):
        if prefix.endswith("/"):
            return [prefix + p.name for p in (self.root / prefix).glob("*.json")]
        return [prefix] if (self.root / prefix).is_file() else []


class S3:
    """An operator-supplied client scoped to the agreed private exchange."""
    def __init__(self, client, bucket, prefix):
        self.client, self.bucket = client, bucket
        self.root = prefix.rstrip("/") + "/" if prefix else ""
        self.root += "v1/"

    def get(self, key):
        response = self.client.get_object(Bucket=self.bucket, Key=self.root + key)
        with response["Body"] as body:
            return body.read()

    def put(self, key, data):
        try:
            self.client.put_object(Bucket=self.bucket, Key=self.root + key,
                                   Body=data, IfNoneMatch="*")
            return "created"
        except self.client.exceptions.ClientError as exc:
            if exc.response["ResponseMetadata"]["HTTPStatusCode"] != 412:
                raise
            require(self.get(key) == data, "conflicting bytes")
            return "identical"

    def keys(self, prefix):
        pages = self.client.get_paginator("list_objects_v2")
        for page in pages.paginate(Bucket=self.bucket, Prefix=self.root + prefix):
            for item in page.get("Contents", []):
                yield item["Key"][len(self.root):]


class Filing:
    """The local archive must survive restores. Call poll again before every use."""

    def __init__(self, archive, exchange, schemas, doc, *, expected=None):
        require(str(UUID(doc)) == doc, "invalid ID")
        self.expected = expected
        self.doc = doc
        self.local = Path(archive)
        self.remote = Directory(exchange) if isinstance(exchange, (str, Path)) else exchange
        self.requests = self.local / "requests" / doc
        self.notices = f"notices/{doc}/"
        self.validators = {}
        for kind in ("request", "result"):
            schema = decode((Path(schemas) / f"{kind}.schema.json").read_bytes())
            self.validators[kind] = Draft202012Validator(schema).validate

    def verify_bytes(self, name, data):
        if self.expected is not None:
            require(digest(data) == self.expected[name], "unexpected exchange bytes")

    def latest(self, directory):
        return max((int(p.stem) for p in directory.glob("*.json")), default=0)

    def shared_revision(self):
        keys = self.remote.keys(f"requests/{self.doc}/")
        return max((int(Path(k).stem) for k in keys), default=0)

    def issue(self, rev, body, source=None, *, local_supersedes=None):
        require(type(rev) is int and 1 <= rev <= 999999999
                and rev >= max(self.latest(self.requests), self.shared_revision()),
                "stale revision")
        key = f"{self.doc}/{rev}.json"
        self.verify_bytes(f"{rev}.request", body)
        request = decode(body)
        if local_supersedes is not None:
            # An identical reissue can keep its predecessor outside the wire bytes.
            require(request["action"] == "submit" and "supersedes" not in request
                    and rev > 1 and (self.requests / f"{rev-1}.json").read_bytes() == body,
                    "local link requires an identical request")
            previous = (self.local / "results" / self.doc / f"{rev-1}.json").read_bytes()
            require("edition" in decode(previous) and digest(previous) == local_supersedes,
                    "wrong local predecessor")
            create(self.local / "supersedes" / self.doc / f"{rev}.sha256", local_supersedes.encode())
        if request["action"] == "submit":
            self.check_notices()
            base = request.copy()
            prior = base.pop("supersedes", None)
            self.validators["request"](base)
            results = self.local / "results" / self.doc
            for n in sorted((int(p.stem) for p in results.glob("*.json") if int(p.stem) < rev), reverse=True):
                old = (results / f"{n}.json").read_bytes()
                if "edition" in decode(old):
                    require(local_supersedes == digest(old) or (prior and prior["sha256"] == digest(old)),
                            "missing replacement link")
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
        source_state = None
        if request["action"] == "submit":
            source_state = self.remote.put(f"sources/{sha}", source)
        return source_state, self.remote.put("requests/" + key, body)

    def check_notices(self):
        # Even a late notice about an older revision pauses the whole filing.
        for key in self.remote.keys(self.notices):
            path = Path(key)
            saved = self.local / "notices" / self.doc / path.name
            if not saved.exists():
                latest = self.latest(self.requests)
                withdrawal = encode({"action": "withdraw"})
                # A crash after staging the withdrawal must retry the same key.
                rev = max(latest, int(path.stem)) + 1
                if latest > int(path.stem) and (self.requests / f"{latest}.json").read_bytes() == withdrawal:
                    rev = latest
                self.issue(rev, withdrawal)
                notice = self.remote.get(key)
                self.verify_bytes(f"{path.stem}.notice", notice)
                create(saved, notice)
                raise ValueError("notice received, withdrawal issued")
            require(saved.read_bytes() == self.remote.get(key), "changed notice")

    def poll(self):
        try:
            self.check_notices()
        except ValueError:
            return "suppressed", None
        rev = self.latest(self.requests)
        require(rev and rev == self.shared_revision(),
                "reconcile local and shared requests")
        key = f"{self.doc}/{rev}.json"
        body = (self.local / "requests" / key).read_bytes()
        request = decode(body)
        withdrawing = request["action"] == "withdraw"
        delivery = "deliveries/" + key
        if delivery not in self.remote.keys(delivery):
            return ("suppressed" if withdrawing else "pending"), None
        record = self.remote.get(delivery)
        receipt_path = self.local / "receipts" / key
        receipt = {"manifest_sha256": digest(record)}
        create(self.local / "deliveries" / key, record)
        try:
            self.verify_bytes(f"{rev}.delivery", record)
            m = decode(record)
            require(type(m["revision"]) is int, "invalid revision")
            raw = self.remote.get("results/" + key)
            self.verify_bytes(f"{rev}.result", raw)
            result = decode(raw)
            expected = dict(document_id=self.doc, revision=rev, schema_version="1",
                            request_sha256=digest(body), result_sha256=digest(raw),
                            state=result["status"], missing_sections=result.get("missing_sections", []))
            # Bare emergency withdrawals explicitly identify no source.
            expected["source_sha256"] = request.get("source_sha256")
            require(all(m[k] == v for k, v in expected.items()), "delivery mismatch")
            require(all(m.get(k) == request.get(k) for k in ("supersedes", "scope", "effective_at")),
                    "delivery scope mismatch")
            require(self.remote.get("requests/" + key) == body, "request mismatch")
            if not withdrawing:
                sha = request["source_sha256"]
                require(digest((self.local / "sources" / sha).read_bytes()) == sha, "source mismatch")
                # Only a prior acceptance of this exact manifest survives transfer expiry.
                accepted = encode(dict(receipt, disposition="accepted"))
                if not receipt_path.exists() or receipt_path.read_bytes() != accepted:
                    require(digest(self.remote.get("sources/" + sha)) == sha, "source mismatch")
            check_result(result, request, self.doc, rev, self.validators["result"])
            require(not m.get("issue") and not m.get("restriction"), "requires review")
            if result["status"] == "rejected":
                raise ValueError(result["reason"])
            create(self.local / "results" / key, raw)
            disposition = "suppressed" if withdrawing else "accepted"
        except (ValueError, KeyError, TypeError, AttributeError, FileNotFoundError, ValidationError):
            disposition = "exception"
        self.check_notices()
        if rev != self.latest(self.requests) or rev != self.shared_revision():
            return self.poll()
        receipt["disposition"] = disposition
        create(receipt_path, encode(receipt))
        self.remote.put("receipts/" + key, encode(receipt))
        return disposition, result if disposition == "accepted" else None
