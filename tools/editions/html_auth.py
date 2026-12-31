"""Authenticate the private delivery independently of the relay."""
import json
import re
from datetime import datetime, timedelta


def utc(value):
    stamp = datetime.fromisoformat(value.replace("Z", "+00:00"))
    if stamp.utcoffset() != timedelta(0):
        raise ValueError("not UTC")
    return stamp


def verified(data, kind, rules):
    from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey
    from cryptography.exceptions import InvalidSignature
    if (kind not in ("result", "health") or not isinstance(data, bytes)
            or not 129 < len(data) <= (1153 if kind == "health" else 256129)
            or not re.fullmatch(b"[0-9a-f]{128}\n", data[:129])
            or not all(re.fullmatch("[0-9a-f]{64}", rules[k]) for k in ("public_key", "release"))):
        raise ValueError("missing or invalid signed delivery")
    key = Ed25519PublicKey.from_public_bytes(bytes.fromhex(rules["public_key"]))
    activated = int(utc(rules["activation"]).timestamp())
    domain = f'AF-HTML-v1\n{kind}\n{rules["release"]}\n{activated}\n'.encode("ascii")
    payload = data[129:]
    try:
        key.verify(bytes.fromhex(data[:128].decode("ascii")), domain + payload)
    except InvalidSignature:
        raise ValueError("bad delivery signature") from None
    obj = json.loads(payload.decode("utf8"))
    if json.dumps(obj, allow_nan=False, ensure_ascii=False, sort_keys=True,
                  separators=(",", ":")).encode() != payload:
        raise ValueError("noncanonical delivery")
    return obj


def health(data, rules, now, *, monitor=False):
    h = verified(data, "health", rules)
    activation = int(utc(rules["activation"]).timestamp())
    if not (set(h) == {"version", "checked", "activated", "release", "readers", "budget"}
            and type(h["version"]) is int and h["version"] == 1
            and type(h["activated"]) is int and h["activated"] == activation
            and type(h["checked"]) is int and activation <= h["checked"] <= now
            and (now - h["checked"] <= 1800 if monitor else h["checked"] // 900 == now // 900)
            and h["release"] == rules["release"] and h["readers"] == h["budget"] == "ready"):
        raise ValueError("reader health unknown")
    return h
