"""One-run relay between the private archive and the exchange for single HTML filings.

The archive side owns the socket and decides what to ask. The exchange side holds the
storage credential and moves only approved classification requests, their results,
cancellations and the current health document. It can also say, without writing, that
an exact request is still waiting. Each side checks who is on the other end.
Nothing keeps listening after the one connection is accepted. Every failure leaves the
filing unpublished.

Storage is never listed. An unreadable object may be absent or refused, so a failed read
proves nothing. Result and health bytes are carried unopened and are untrusted here: the
archive side must verify their signature before parsing or acting on them.

    python3 -m tools.editions.html_relay <socket path> <expected producer login>
"""
import argparse
import json
import os
import pwd
import re
import socket
import stat
import struct
import sys
import time
from contextlib import closing, contextmanager
from pathlib import Path

from .exchange import S3, decode, digest, require

EXCHANGE_HOME = Path("/var/lib/quadfile-exchange")
POLICY = dict(use="public", retention="safety", training=False, logging=False)
REQUEST_CAP = 256_000
BLOCKS_CAP = 100_000
RESULT_CAP = 256_129  # 256000 payload bytes after a 129-byte signature line
HEALTH_CAP = 1_153  # 1024 payload bytes after the same line
SLOT = 900  # seconds covered by one health document
LIFETIME = 3600
WAIT, IDLE, SESSION = 60, 120, 540  # seconds: peer readiness, one frame, one run
HEADER = struct.Struct(">cI")
ASKS = {b"R": REQUEST_CAP, b"C": 64, b"H": 0, b"W": 64}
REPLIES = {b"K": RESULT_CAP, b"N": 0, b"E": 0}
DATABASE_SETTING = re.compile(r"SUPABASE|SERVICE_ROLE|DATABASE|POSTGRES|^PG|GATE_TOKEN|GATE_PROOF_KEY|PUBLIC_JWT|HTML_ADMISSION|OPENROUTER")


def canonical(value):
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"))


def check_request(data, now):
    """Return the expiry of a well-formed request. Anything off the wire format raises."""
    require(len(data) <= REQUEST_CAP and data.endswith(b"\n"), "invalid request")
    request = decode(data)
    require((canonical(request) + "\n").encode() == data, "noncanonical request")
    require(type(request) is dict and set(request) ==
            {"version", "operation", "expires_at", "policy", "blocks"}, "invalid request")
    version, expires, blocks = request["version"], request["expires_at"], request["blocks"]
    # Compare the policy as JSON: in Python, 0 == False.
    require(type(version) is int and version == 1 and request["operation"] == "classify"
            and canonical(request["policy"]) == canonical(POLICY), "unapproved request")
    require(type(expires) is int and expires <= now + LIFETIME, "invalid expiry")
    require(type(blocks) is list and blocks, "invalid blocks")
    last = 0
    for block in blocks:
        require(type(block) is dict and set(block) == {"at", "text"} and type(block["at"]) is str
                and type(block["text"]) is str and block["text"], "invalid block")
        at = re.fullmatch(r"p1\.b([1-9][0-9]*)", block["at"])
        require(at and int(at[1]) > last, "invalid block order")
        last = int(at[1])
    require(len(canonical(blocks).encode()) <= BLOCKS_CAP, "blocks too large")
    return expires


def names(ident):
    return (f"requests/html-gate/{ident}.json", f"requests/html-gate/cancel/{ident}.json",
            f"results/html-gate/{ident}.json")


def attempt(store, key):
    """The object's bytes, or None when they cannot be read, for whatever reason."""
    try:
        return store.get(key)
    except Exception:
        return None


def hand_off(store, key, data):
    """Create-only, then read the exact bytes back whether the object was new or not."""
    state = store.put(key, data)
    require(store.get(key) == data, "unconfirmed handoff")
    return state


def fetch(store, data, clock=time.time):
    """Return the result object's unverified bytes, or None to keep waiting.

    Offers the request on every call. A call that creates it never accepts a result.
    """
    expires = check_request(data, clock())
    ident = digest(data)
    request, cancelled, result = names(ident)

    def live():
        # A readable marker cancels. An unreadable one proves nothing: the archive side's
        # own hold and the far side's checks are what keep a cancelled filing out.
        return clock() < expires and attempt(store, cancelled) is None

    if not live():
        return None
    if hand_off(store, request, data) == "created":
        return None
    reply = attempt(store, result)
    if reply is None:
        return None
    require(len(reply) <= RESULT_CAP, "result too large")
    return reply if live() else None


def waiting(store, ident, clock=time.time):
    """Defer only for an exact offer. No readable result or cancellation is not proof of absence."""
    require(re.fullmatch("[0-9a-f]{64}", ident), "invalid ID")
    request, cancelled, result = names(ident)

    def probe(key, limit):
        try:
            response = store.client.get_object(Bucket=store.bucket, Key=store.root + key)
        except Exception:
            return None  # Missing and denied are indistinguishable.
        # Once opened, a broken stream is a failure, never a reason to wait.
        with closing(response["Body"]) as body:
            return body.read(limit)

    data = probe(request, REQUEST_CAP + 1)
    if data is None or digest(data) != ident:
        return False
    expires = check_request(data, clock())
    # Even an empty readable object requires the full path. Never copy a result into this hint.
    return probe(cancelled, 1) is None and probe(result, 1) is None and clock() < expires


def withdraw(store, ident):
    require(re.fullmatch("[0-9a-f]{64}", ident), "invalid ID")
    hand_off(store, names(ident)[1], b"{}\n")


def health(store, clock=time.time):
    """Unverified bytes of the current slot's health object, or None. Never an older slot."""
    data = attempt(store, f"results/html-gate/health/{int(clock()) // SLOT}.json")
    require(data is None or len(data) <= HEALTH_CAP, "health too large")
    return data


def peer(conn):
    size = struct.calcsize("3i")
    return struct.unpack("3i", conn.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, size))[1]


def read(conn, size, deadline):
    data = bytearray()
    while len(data) < size:
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            raise TimeoutError("relay timeout")
        conn.settimeout(remaining)
        chunk = conn.recv(size - len(data))
        if not chunk:
            break
        data += chunk
    return bytes(data)


def send(conn, kind, body, deadline):
    conn.settimeout(max(deadline - time.monotonic(), 0.001))
    conn.sendall(HEADER.pack(kind, len(body)) + body)


def receive(conn, limits, deadline):
    """One bounded frame of a known kind, or None at a clean end."""
    head = read(conn, HEADER.size, deadline)
    if not head:
        return None
    require(len(head) == HEADER.size, "truncated frame")
    kind, size = HEADER.unpack(head)
    require(kind in limits and size <= limits[kind], "unknown frame")
    body = read(conn, size, deadline)
    require(len(body) == size, "truncated frame")
    return kind, body


@contextmanager
def connect_archive(path, exchange_uid, *, wait=WAIT, timeout=IDLE):
    """Archive side. Yield relay(request) and relay(None, ...) with cancel=id, health=True or waiting=id.

    A request or health call returns exact unverified bytes or None. waiting returns a bool.
    A refused or failed operation raises ValueError or OSError. Admit nothing on either.
    """
    path = Path(path)
    parent = path.parent.lstat()
    require(stat.S_ISDIR(parent.st_mode) and parent.st_uid == os.geteuid()
            and not parent.st_mode & 0o027, "unsafe socket directory")
    try:
        left = path.lstat()
    except FileNotFoundError:
        pass
    else:
        # Remove only a socket this account left behind after an interrupted run.
        require(stat.S_ISSOCK(left.st_mode) and left.st_uid == os.geteuid(), "unexpected socket path")
        path.unlink()
    with socket.socket(socket.AF_UNIX) as server:
        server.bind(str(path))
        try:
            path.chmod(0o660)
            server.listen(1)
            server.settimeout(wait)
            conn, _ = server.accept()
        finally:
            path.unlink(missing_ok=True)
    with conn:
        require(peer(conn) == exchange_uid, "wrong peer")

        def relay(request=None, *, cancel=None, health=False, waiting=None):
            require((request is not None) + (cancel is not None) + bool(health)
                    + (waiting is not None) == 1, "one operation")
            if health:
                kind, body = b"H", b""
            elif waiting is not None:
                kind, body = b"W", waiting.encode("ascii")
            elif cancel is None:
                kind, body = b"R", request
            else:
                kind, body = b"C", cancel.encode("ascii")
            require(type(body) is bytes and len(body) <= ASKS[kind], "invalid request")
            deadline = time.monotonic() + timeout
            try:
                send(conn, kind, body, deadline)
                frame = receive(conn, REPLIES, deadline)
                require(frame, "relay closed")
            except (OSError, ValueError):
                conn.close()  # A late reply must never answer the next request.
                raise
            kind, body = frame
            require(kind != b"E", "relay failed")
            if waiting is not None:
                require(not body, "unexpected hint")
                return kind == b"K"
            return body if kind == b"K" else None

        yield relay


def dial(path, wait):
    """Connect to the archive side, waiting a bounded time for it to listen."""
    end = time.monotonic() + wait
    while True:
        conn = socket.socket(socket.AF_UNIX)
        try:
            conn.settimeout(wait)
            conn.connect(str(path))
            return conn
        except (FileNotFoundError, ConnectionRefusedError, PermissionError):
            conn.close()
            if time.monotonic() >= end:
                raise
            time.sleep(0.1)
        except BaseException:
            conn.close()
            raise


def serve(path, producer_uid, store, *, wait=WAIT, idle=IDLE, session=SESSION):
    """Exchange side. Answer one connection until the archive side closes it."""
    counts = dict(requests=0, results=0, cancelled=0, health=0, waiting=0, failed=0)
    end = time.monotonic() + session
    with dial(path, wait) as conn:
        require(peer(conn) == producer_uid, "wrong peer")
        while True:
            frame = receive(conn, ASKS, min(end, time.monotonic() + idle))
            if frame is None:
                return counts
            kind, body = frame
            reply = b"N", b""
            try:
                if kind == b"R":
                    counts["requests"] += 1
                    result = fetch(store, body)
                    if result is not None:
                        counts["results"] += 1
                        reply = b"K", result
                elif kind == b"C":
                    withdraw(store, body.decode("ascii"))
                    counts["cancelled"] += 1
                elif kind == b"W":
                    if waiting(store, body.decode("ascii")):
                        counts["waiting"] += 1
                        reply = b"K", b""
                else:
                    document = health(store)
                    if document is not None:
                        counts["health"] += 1
                        reply = b"K", document
            except Exception:
                # No detail crosses or is logged: an error can quote filing text or storage names.
                counts["failed"] += 1
                reply = b"E", b""
            send(conn, *reply, min(end, time.monotonic() + idle))


def check_identity():
    root = EXCHANGE_HOME
    require(pwd.getpwuid(os.getuid()).pw_name == root.name == root.owner(), "wrong identity")


def check_environment():
    # A publishing credential must never sit beside the storage credential. Names only.
    require(not any(DATABASE_SETTING.search(name.upper()) for name in os.environ),
            "database setting present")


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("socket", type=Path)
    parser.add_argument("producer")
    args = parser.parse_args(argv)
    try:
        check_identity()
        check_environment()
        producer = pwd.getpwnam(args.producer).pw_uid
        require(producer != os.getuid(), "identities not isolated")
        import boto3
        from botocore.config import Config
        # One attempt per call, so a failure is never silently repeated.
        config = Config(connect_timeout=5, read_timeout=10, retries=dict(total_max_attempts=1))
        client = boto3.Session(profile_name="default", region_name="us-east-1").client("s3", config=config)
        counts = serve(args.socket, producer, S3(client, os.environ["QUADFILE_EXCHANGE_BUCKET"], ""))
    except Exception as exc:
        print(json.dumps(dict(state="failed", error=type(exc).__name__)))
        return 1
    print(json.dumps(dict(state="failed" if counts["failed"] else "relayed", **counts)))
    return int(bool(counts["failed"]))


if __name__ == "__main__":
    sys.exit(main())
