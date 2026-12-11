#!/usr/bin/env python3
"""Curate harvested campus photo candidates and build contact sheets.

Three steps, all reading/writing the scratch output dir (default
scratch/campus-quad-archive/):

  review   Render review grids: one row per school, its (up to 4) labeled
           candidates. A person (or Claude) inspects these and writes
           decisions.json.
  vision   Ask a vision model on OpenRouter to pick per school and write
           decisions-vision.json. Logs tokens and dollar spend; capped by
           --max-usd. Checkpoints every 20 schools; --resume continues a run
           (spend included) and --skip-decisions leaves out schools a manual
           decisions file already approved. Spot-check its picks on the
           contact sheet before use.
  sheets   Re-render contact sheets from approved.json (--prefix,
           --homepage-only) without re-optimizing.
  apply    Read a decisions file (--decisions), optimize each approved photo
           to EXIF-stripped 960x640 WebP + JPEG (quality 80) in optimized/,
           write approved.json and the labeled contact sheet(s).

decisions.json maps school slug -> either
  {"pick": <candidate index>, "quality_score": 1-5, "homepage_eligible": bool,
   "place_name": "...", "alt": "...", "crop_y": 0.0-1.0 (optional, 0.5 = center)}
or {"pick": null, "reject_reason": "..."}.

    python3 tools/quads/curate_photos.py review
    python3 tools/quads/curate_photos.py apply --decisions scratch/campus-quad-archive/decisions.json
    python3 tools/quads/curate_photos.py vision --max-usd 0.50
"""

from __future__ import annotations

import argparse
import base64
import hashlib
import io
import json
import os
import re
import sys
import time
from pathlib import Path
from typing import Optional

from PIL import Image, ImageDraw, ImageFont, ImageOps

if __package__ in (None, ""):
    sys.path.insert(0, str(Path(__file__).resolve().parents[2]))

from tools.quads.licenses import license_url_for, normalize_author
from tools.quads.manifest import object_paths, validate_record

REPO_ROOT = Path(__file__).resolve().parents[2]
DEFAULT_OUT = REPO_ROOT / "scratch" / "campus-quad-archive"  # gitignored
OUT_W, OUT_H = 960, 640
QUALITY = 80
PAPER = (0xF5, 0xF1, 0xE6)
INK = (0x22, 0x1F, 0x1A)
MUTED = (0x6B, 0x64, 0x58)
ACCENT = (0x8A, 0x3B, 0x12)
DEFAULT_VISION_MODEL = "google/gemini-2.5-flash"
OPENROUTER_URL = "https://openrouter.ai/api/v1/chat/completions"


# --------------------------------------------------------------------------
# Image processing


def _to_srgb(img: Image.Image) -> Image.Image:
    icc = img.info.get("icc_profile")
    if icc:
        try:
            from PIL import ImageCms

            src = ImageCms.ImageCmsProfile(io.BytesIO(icc))
            dst = ImageCms.createProfile("sRGB")
            img = ImageCms.profileToProfile(img.convert("RGB"), src, dst, outputMode="RGB")
        except Exception:
            pass
    return img.convert("RGB")


def crop_3x2(img: Image.Image, crop_y: float = 0.5) -> Image.Image:
    """Largest 3:2 crop; horizontal center, vertical position crop_y (0 top, 1 bottom)."""
    w, h = img.size
    if w * 2 >= h * 3:  # too wide: trim sides
        cw, ch = round(h * 1.5), h
        left, top = (w - cw) // 2, 0
    else:  # too tall: trim top/bottom
        cw, ch = w, round(w / 1.5)
        left, top = 0, round((h - ch) * min(max(crop_y, 0.0), 1.0))
    return img.crop((left, top, left + cw, top + ch))


def optimize(src: Path, crop_y: float = 0.5) -> tuple[bytes, bytes]:
    """960x640 3:2 WebP and JPEG bytes with no EXIF/XMP/ICC metadata."""
    with Image.open(src) as im:
        im = ImageOps.exif_transpose(im)
        im = _to_srgb(im)
    im = crop_3x2(im, crop_y).resize((OUT_W, OUT_H), Image.LANCZOS)
    clean = Image.new("RGB", im.size)
    clean.paste(im)
    clean.info = {}
    webp, jpg = io.BytesIO(), io.BytesIO()
    clean.save(webp, "WEBP", quality=QUALITY, method=6)
    clean.save(jpg, "JPEG", quality=QUALITY, optimize=True, progressive=True)
    return webp.getvalue(), jpg.getvalue()


def _font(size: int) -> ImageFont.ImageFont:
    for path in (
        "/System/Library/Fonts/Supplemental/Georgia.ttf",
        "/System/Library/Fonts/Helvetica.ttc",
        "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
    ):
        if os.path.exists(path):
            return ImageFont.truetype(path, size)
    try:
        return ImageFont.load_default(size=size)
    except TypeError:
        return ImageFont.load_default()


def _fit(draw: ImageDraw.ImageDraw, text: str, font, width: int) -> str:
    if draw.textlength(text, font=font) <= width:
        return text
    while text and draw.textlength(text + "…", font=font) > width:
        text = text[:-1]
    return text + "…"


# --------------------------------------------------------------------------
# Loading


def load_harvest(out: Path) -> list[dict]:
    recs = []
    for path in sorted((out / "candidates").glob("*/candidates.json")):
        recs.append(json.loads(path.read_text()))
    sel = out / "selection.json"
    if sel.exists():
        order = {s["slug"]: i for i, s in enumerate(json.loads(sel.read_text()))}
        recs.sort(key=lambda r: order.get(r["school_id"], 10**6))
    return recs


def candidate_path(out: Path, rec: dict, cand: dict) -> Path:
    """Candidate image under <out>/candidates/<slug>/; the stored local_path is
    informational, so the output dir can be moved or renamed."""
    return out / "candidates" / rec["school_id"] / Path(cand["local_path"]).name


# --------------------------------------------------------------------------
# Review grids


def render_review(out: Path, per_sheet: int = 8) -> list[Path]:
    recs = [r for r in load_harvest(out) if r["candidates"]]
    tw, th = 420, 280
    label_w, pad, row_h = 230, 10, 280 + 44
    paths = []
    big, small = _font(20), _font(15)
    for sheet_no, start in enumerate(range(0, len(recs), per_sheet), 1):
        chunk = recs[start:start + per_sheet]
        W = label_w + 4 * (tw + pad) + pad
        H = len(chunk) * row_h + pad
        sheet = Image.new("RGB", (W, H), PAPER)
        d = ImageDraw.Draw(sheet)
        for r_i, rec in enumerate(chunk):
            y = pad + r_i * row_h
            d.text((pad, y + 4), _fit(d, rec["school_id"], big, label_w - 2 * pad), fill=INK, font=big)
            d.text((pad, y + 32), _fit(d, rec["location"], small, label_w - 2 * pad), fill=MUTED, font=small)
            for c in rec["candidates"]:
                x = label_w + c["index"] * (tw + pad)
                with Image.open(candidate_path(out, rec, c)) as im:
                    im = ImageOps.exif_transpose(im).convert("RGB")
                    im.thumbnail((tw, th))
                    sheet.paste(im, (x, y))
                d.text((x, y + th + 2), f"#{c['index']}  {c['license']}  {c['orig_width']}x{c['orig_height']}",
                       fill=ACCENT, font=small)
                d.text((x, y + th + 21), _fit(d, c["commons_file"].removeprefix("File:"), small, tw),
                       fill=MUTED, font=small)
        path = out / "review" / f"review-{sheet_no:02d}.jpg"
        path.parent.mkdir(parents=True, exist_ok=True)
        sheet.save(path, "JPEG", quality=85)
        paths.append(path)
    return paths


# --------------------------------------------------------------------------
# Apply decisions


def apply_decisions(out: Path, decisions: dict) -> list[dict]:
    approved = []
    by_slug = {r["school_id"]: r for r in load_harvest(out)}
    opt_dir = out / "optimized"
    opt_dir.mkdir(parents=True, exist_ok=True)
    for stale in list(opt_dir.glob("*.webp")) + list(opt_dir.glob("*.jpg")):
        stale.unlink()  # rebuilt from the decisions; keep no rejected photos
    for slug, dec in sorted(decisions.items()):
        if dec.get("pick") is None:
            continue
        rec = by_slug[slug]
        cand = next(c for c in rec["candidates"] if c["index"] == dec["pick"])
        webp, jpg = optimize(candidate_path(out, rec, cand), float(dec.get("crop_y", 0.5)))
        sha = hashlib.sha256(webp).hexdigest()
        webp_path, jpg_path = object_paths(slug, sha)
        (opt_dir / Path(webp_path).name).write_bytes(webp)
        (opt_dir / Path(jpg_path).name).write_bytes(jpg)
        row = {
            "school_id": slug,
            "ipeds_id": int(rec["ipeds_id"]),
            "school_name": rec["school_name"],
            "place_name": dec["place_name"],
            "location": rec["location"],
            "alt": dec["alt"],
            "author": normalize_author(cand["author"]),  # re-clean credits stored by older harvests
            "license": cand["license"],
            "license_url": license_url_for(cand["license"]),
            "commons_file": cand["commons_file"],
            "commons_url": cand["commons_url"],
            "orig_width": cand["orig_width"],
            "orig_height": cand["orig_height"],
            "quality_score": int(dec["quality_score"]),
            "homepage_eligible": bool(dec["homepage_eligible"]),
            "sha256": sha,
            "webp_path": webp_path,
            "jpg_path": jpg_path,
            "license_family": cand["license_family"],
            "webp_bytes": len(webp),
            "jpg_bytes": len(jpg),
            "local_webp": str(opt_dir / Path(webp_path).name),
            "local_jpg": str(opt_dir / Path(jpg_path).name),
        }
        errors = validate_record(row)
        if errors:
            raise ValueError("; ".join(errors))
        approved.append(row)
    (out / "approved.json").write_text(json.dumps(approved, indent=2, sort_keys=True) + "\n")
    return approved


def render_contact_sheets(out: Path, approved: list[dict], per_sheet: int = 25, *,
                          prefix: str = "pilot-contact-sheet", homepage_only: bool = False) -> list[Path]:
    """Labeled grids of approved photos, written as <out>/<prefix>[-N].jpg.
    homepage_only keeps just the homepage-eligible photos."""
    cols, tw, th, pad, cap = 5, 384, 256, 18, 74
    title_f, name_f, small = _font(30), _font(17), _font(13)
    paths = []
    if homepage_only:
        approved = [r for r in approved if r["homepage_eligible"]]
    label = prefix.removesuffix("-contact-sheet").replace("-", " ").strip().capitalize() or "Campus quads"
    scope = "homepage-eligible photos" if homepage_only else "approved photos"
    chunks = [approved[i:i + per_sheet] for i in range(0, len(approved), per_sheet)] or [[]]
    for n, chunk in enumerate(chunks, 1):
        rows = max(1, (len(chunk) + cols - 1) // cols)
        W = pad + cols * (tw + pad)
        H = 70 + rows * (th + cap + pad) + pad
        sheet = Image.new("RGB", (W, H), PAPER)
        d = ImageDraw.Draw(sheet)
        d.text((pad, 20), f"{label} campus quads: {scope} ({n}/{len(chunks)}).  HOMEPAGE badge = homepage eligible",
               fill=INK, font=title_f)
        for i, row in enumerate(chunk):
            x = pad + (i % cols) * (tw + pad)
            y = 70 + (i // cols) * (th + cap + pad)
            with Image.open(row["local_jpg"]) as im:
                sheet.paste(im.resize((tw, th), Image.LANCZOS), (x, y))
            if row["homepage_eligible"]:
                d.rectangle((x + 8, y + 8, x + 112, y + 32), fill=ACCENT)
                d.text((x + 16, y + 11), "HOMEPAGE", fill=PAPER, font=small)
            d.text((x, y + th + 4), _fit(d, row["school_name"], name_f, tw), fill=INK, font=name_f)
            d.text((x, y + th + 26), _fit(d, f"{row['place_name']} · {row['location']}", small, tw), fill=MUTED, font=small)
            d.text((x, y + th + 44), _fit(d, f"q{row['quality_score']} · {row['license']} · {row['author']}", small, tw),
                   fill=ACCENT, font=small)
        suffix = "" if len(chunks) == 1 else f"-{n}"
        path = out / f"{prefix}{suffix}.jpg"
        sheet.save(path, "JPEG", quality=88)
        paths.append(path)
    return paths


# --------------------------------------------------------------------------
# Vision mode (OpenRouter)

VISION_HEADER = """You are curating ONE campus photo for a college website hero image that
parents and students will see. School: {name} ({location}). Below are {n} candidate photos,
numbered 0..{last}. Each image is preceded by a line with its Wikimedia Commons file name,
author (uploader credit), license and original size.
Reject a candidate when:
- its author name or username is sexually explicit, profane, slurring or otherwise
  inappropriate to print as a photo credit on a family-facing college website;
- it shows parked cars or a parking lot, traffic signals or a road as a main element,
  logos, signs, plaques or banners as the subject, an interior, a stadium or sports,
  an event crowd or people as the main subject, construction, or a map/diagram;
- it is blurred, noisy, badly exposed, or cropped awkwardly through the main building.
Prefer a striking outdoor view of a quad, lawn, green or signature building in good light.
Name the place accurately (e.g. "Norlin Quadrangle", "Old Main"), using the file name and
what you can see; never invent a landmark. If unsure, use a plain description such as
"Campus lawn"."""

VISION_FOOTER = """Reply with JSON only:
{"pick": <candidate index or null>, "quality_score": <1-5>, "homepage_eligible": <true
ONLY for a genuinely striking outdoor quad or campus shot with quality_score >= 4>,
"place_name": "<accurate short name of the place shown>", "alt": "<plain descriptive
English, <= 140 chars>", "crop_y": <vertical center for a 3:2 crop, 0.3-0.7, default 0.5;
lower keeps a tall spire, higher drops sky>, "reject_reason": "<short reason if pick is null>"}"""

VISION_ERROR = "vision_parse_error"
VISION_ATTEMPTS = 3
CHECKPOINT_EVERY = 20
VISION_MAX_TOKENS = 2048
CROP_Y_MIN, CROP_Y_MAX = 0.3, 0.7


class VisionRetry(Exception):
    """A transient or malformed answer worth asking again."""


def _b64_jpeg(path: str, max_side: int = 768) -> str:
    with Image.open(path) as im:
        im = ImageOps.exif_transpose(im).convert("RGB")
        im.thumbnail((max_side, max_side))
        buf = io.BytesIO()
        im.save(buf, "JPEG", quality=80)
    return base64.b64encode(buf.getvalue()).decode()


def candidate_line(c: dict) -> str:
    return (f"Candidate #{c['index']}: file \"{c['commons_file'].removeprefix('File:')}\"; "
            f"author \"{c.get('author', '')}\"; license {c.get('license', '')}; "
            f"{c.get('orig_width')}x{c.get('orig_height')} px")


def vision_content(out: Path, rec: dict, encode=None) -> list[dict]:
    """Message parts: header, then each candidate's metadata line directly
    before its image (so indexes map unambiguously), then the reply format."""
    encode = encode or (lambda p: _b64_jpeg(str(p)))
    cands = rec["candidates"]
    parts = [{"type": "text", "text": VISION_HEADER.format(
        name=rec["school_name"], location=rec["location"], n=len(cands), last=len(cands) - 1)}]
    for c in cands:
        parts.append({"type": "text", "text": candidate_line(c)})
        parts.append({"type": "image_url", "image_url": {
            "url": "data:image/jpeg;base64," + encode(candidate_path(out, rec, c))}})
    parts.append({"type": "text", "text": VISION_FOOTER})
    return parts


def parse_vision_reply(text: str, indexes: set[int]) -> dict:
    """Parse and normalize one answer; VisionRetry when it is unusable."""
    text = (text or "").strip().removeprefix("```json").removeprefix("```").removesuffix("```").strip()
    try:
        dec = json.loads(text)
    except ValueError as exc:
        raise VisionRetry(f"invalid JSON: {exc}") from exc
    if not isinstance(dec, dict) or "pick" not in dec:
        raise VisionRetry("no pick field")
    pick = dec["pick"]
    if pick is None:
        return {"pick": None, "reject_reason": str(dec.get("reject_reason") or "vision rejected all")}
    if isinstance(pick, bool) or not isinstance(pick, int) or pick not in indexes:
        raise VisionRetry(f"pick {pick!r} is not a candidate index")
    try:
        q = int(dec.get("quality_score"))
    except (TypeError, ValueError) as exc:
        raise VisionRetry("quality_score missing") from exc
    if not 1 <= q <= 5:
        raise VisionRetry(f"quality_score {q} out of range")
    place, alt = str(dec.get("place_name") or "").strip(), str(dec.get("alt") or "").strip()
    if not place or not alt:
        raise VisionRetry("empty place_name or alt")
    try:
        crop_y = float(dec.get("crop_y", 0.5))
    except (TypeError, ValueError):
        crop_y = 0.5
    return {
        "pick": pick, "quality_score": q, "homepage_eligible": bool(dec.get("homepage_eligible")) and q >= 4,
        "place_name": place, "alt": alt[:140], "crop_y": round(min(max(crop_y, CROP_Y_MIN), CROP_Y_MAX), 2),
    }


def _write_json_atomic(path: Path, data) -> None:
    tmp = path.with_name(path.name + ".tmp")
    tmp.write_text(json.dumps(data, indent=2, sort_keys=True) + "\n")
    tmp.replace(path)


def is_vision_error(dec: Optional[dict]) -> bool:
    return bool(dec) and dec.get("pick") is None and str(dec.get("reject_reason", "")).startswith("vision_")


def ask_vision(post, api_key: str, model: str, content: list[dict], indexes: set[int], spend: dict,
               *, attempts: int = VISION_ATTEMPTS, sleep=time.sleep, reasoning_effort: Optional[str] = None) -> dict:
    """One school's decision, retrying 429/5xx, network errors and unusable
    answers with exponential backoff. Every billed call is added to spend.
    After the last failed attempt the school is recorded as VISION_ERROR
    rather than aborting the run. 401/402/403/404 (key, credit, retired
    model) raise. reasoning_effort is passed as OpenRouter's
    reasoning.effort; reasoning tokens bill at the output rate."""
    payload = {
        "model": model, "messages": [{"role": "user", "content": content}],
        "response_format": {"type": "json_object"}, "usage": {"include": True}, "temperature": 0,
        "max_tokens": VISION_MAX_TOKENS,  # the default reserves 65536 against the credit balance
    }
    if reasoning_effort:
        payload["reasoning"] = {"effort": reasoning_effort}
    last = ""
    for attempt in range(attempts):
        if attempt:
            sleep(2 ** attempt)
        try:
            resp = post(OPENROUTER_URL, timeout=180, headers={"Authorization": f"Bearer {api_key}"}, json=payload)
        except Exception as exc:  # timeout, connection reset
            last = f"network: {exc!r}"[:200]
            continue
        if resp.status_code in (401, 402, 403, 404):  # key, credit, or a retired model: every school would fail
            raise SystemExit(f"OpenRouter HTTP {resp.status_code}: {resp.text[:200]}")
        if resp.status_code == 429 or resp.status_code >= 500:
            last = f"HTTP {resp.status_code}"
            continue
        if resp.status_code >= 400:
            return {"pick": None, "reject_reason": f"vision_http_{resp.status_code}", "detail": resp.text[:200]}
        try:
            body = resp.json()
        except ValueError:
            last = "non-JSON response body"
            continue
        usage = body.get("usage") or {}
        spend["calls"] += 1
        spend["prompt_tokens"] += int(usage.get("prompt_tokens") or 0)
        spend["completion_tokens"] += int(usage.get("completion_tokens") or 0)
        spend["usd"] = round(spend["usd"] + float(usage.get("cost") or 0.0), 6)
        try:
            text = body["choices"][0]["message"]["content"]
            return parse_vision_reply(text, indexes)
        except (KeyError, IndexError, TypeError, VisionRetry) as exc:
            last = f"answer: {exc}"[:200]
            continue
    print(f"  giving up after {attempts} attempts: {last}")
    return {"pick": None, "reject_reason": VISION_ERROR, "detail": last}


def approved_slugs(path: Optional[Path]) -> set[str]:
    """Schools a decisions file approved (non-null pick). Rejections are not
    skipped: a re-harvest may have found better candidates for them."""
    if not path:
        return set()
    return {k for k, v in json.loads(Path(path).read_text()).items() if v.get("pick") is not None}


def run_vision(out: Path, model: str, max_usd: float, api_key: str, *, resume: bool = False,
               skip_decisions: Optional[Path] = None, checkpoint_every: int = CHECKPOINT_EVERY,
               limit: Optional[int] = None, post=None, sleep=time.sleep, encode=None,
               reasoning_effort: Optional[str] = None) -> dict:
    """Decide each harvested school with a vision model.

    --resume keeps decisions-vision.json and the running spend in
    vision-spend.json (so --max-usd caps the whole run) and re-asks only
    schools without a decision or with a vision_* error. Schools approved in
    --skip-decisions are left out. Both files are rewritten atomically every
    ``checkpoint_every`` schools and on exit, even after an exception.
    """
    if post is None:
        import requests

        post = requests.Session().post
    dec_path, spend_path = out / "decisions-vision.json", out / "vision-spend.json"
    decisions: dict = {}
    spend = {"model": model, "calls": 0, "prompt_tokens": 0, "completion_tokens": 0, "usd": 0.0}
    if resume and dec_path.exists():
        decisions = json.loads(dec_path.read_text())
    if resume and spend_path.exists():
        spend.update(json.loads(spend_path.read_text()))
    skip = approved_slugs(skip_decisions)
    asked = 0

    def checkpoint() -> None:
        _write_json_atomic(dec_path, decisions)
        _write_json_atomic(spend_path, spend)

    try:
        for rec in load_harvest(out):
            slug = rec["school_id"]
            if slug in skip:
                decisions.pop(slug, None)
                continue
            if slug in decisions and not is_vision_error(decisions[slug]):
                continue
            if not rec["candidates"]:
                decisions[slug] = {"pick": None, "reject_reason": "no candidates"}
                continue
            if spend["usd"] >= max_usd:
                print(f"stopping: spend ${spend['usd']:.4f} reached --max-usd {max_usd}")
                break
            if limit is not None and asked >= limit:
                break
            indexes = {c["index"] for c in rec["candidates"]}
            dec = ask_vision(post, api_key, model, vision_content(out, rec, encode), indexes, spend, sleep=sleep,
                             reasoning_effort=reasoning_effort)
            decisions[slug] = dec
            asked += 1
            print(f"{slug}: pick={dec.get('pick')} q={dec.get('quality_score')} "
                  f"{dec.get('place_name') or dec.get('reject_reason')} ${spend['usd']:.4f}", flush=True)
            if asked % checkpoint_every == 0:
                checkpoint()
            sleep(0.2)
    finally:
        checkpoint()
    print(f"vision spend: {spend}")
    return decisions


# Words that must not appear in a printed photo credit. Commons usernames are
# free-form; the vision prompt also screens authors, this is the hard check.
# Matched anywhere in the credit, so they catch run-together usernames.
AUTHOR_BLOCK_ANYWHERE = (
    "fuck", "cunt", "pussy", "porn", "xxx", "sexy", "nude", "naked", "slut", "whore", "bitch",
    "nazi", "hitler", "horny", "milf", "dildo", "retard", "boob", "nigger", "asshole",
)
# Matched only as whole words: each also lives inside ordinary names
# (Sussex, Matsushita, Hancock, Grapevine, Fagan, Penistone, Cummings). "Dick" is left
# out: it is a common first name in real photo credits ("Dick Rochester").
AUTHOR_BLOCK_WORD = (
    "shit", "cock", "penis", "vagina", "tits", "sex", "anal", "rape", "fag", "piss",
    "crap", "cum", "bastard", "ass",
)


def author_flag(author: str) -> Optional[str]:
    """The blocklisted word an author credit contains, else None."""
    low = (author or "").lower()
    for word in AUTHOR_BLOCK_ANYWHERE:
        if word in low:
            return word
    for word in AUTHOR_BLOCK_WORD:
        if re.search(rf"(?<![a-z]){word}(?![a-z])", low):
            return word
    return None


def main(argv: Optional[list[str]] = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("step", choices=("review", "vision", "apply", "sheets"),
                    help="sheets: re-render contact sheets from approved.json without re-optimizing")
    ap.add_argument("--out", type=Path, default=DEFAULT_OUT)
    ap.add_argument("--mode", choices=("manual", "vision"), default="manual",
                    help="apply: manual reads --decisions; vision reads decisions-vision.json")
    ap.add_argument("--decisions", type=Path)
    ap.add_argument("--model", default=DEFAULT_VISION_MODEL)
    ap.add_argument("--max-usd", type=float, default=1.0)
    ap.add_argument("--env", type=Path, default=REPO_ROOT / ".env")
    ap.add_argument("--resume", action="store_true",
                    help="vision: keep decisions-vision.json and spend; ask only undecided schools")
    ap.add_argument("--skip-decisions", type=Path,
                    help="vision: skip schools this decisions file approved (e.g. the manual pilot)")
    ap.add_argument("--limit", type=int, help="vision: ask at most N schools this run")
    ap.add_argument("--reasoning-effort", choices=("none", "minimal", "low", "medium", "high"),
                    help="vision: OpenRouter reasoning.effort (default: the model's own)")
    ap.add_argument("--prefix", default="pilot-contact-sheet", help="apply/sheets: contact sheet file prefix")
    ap.add_argument("--homepage-only", action="store_true", help="apply/sheets: only homepage-eligible photos")
    args = ap.parse_args(argv)

    if args.step == "review":
        for p in render_review(args.out):
            print(p)
        return 0
    if args.step == "vision":
        if args.env.exists():
            from dotenv import load_dotenv

            load_dotenv(args.env)
        key = os.environ.get("OPENROUTER_API_KEY")
        if not key:
            raise SystemExit("OPENROUTER_API_KEY not set")
        run_vision(args.out, args.model, args.max_usd, key, resume=args.resume,
                   skip_decisions=args.skip_decisions, limit=args.limit, reasoning_effort=args.reasoning_effort)
        return 0
    if args.step == "sheets":
        approved = json.loads((args.out / "approved.json").read_text())
        sheets = render_contact_sheets(args.out, approved, prefix=args.prefix, homepage_only=args.homepage_only)
        print(f"contact sheets: {', '.join(map(str, sheets))}")
        return 0
    dec_path = args.decisions or (args.out / ("decisions-vision.json" if args.mode == "vision" else "decisions.json"))
    decisions = json.loads(dec_path.read_text())
    approved = apply_decisions(args.out, decisions)
    sheets = render_contact_sheets(args.out, approved, prefix=args.prefix, homepage_only=args.homepage_only)
    print(f"approved {len(approved)} of {len(decisions)}; contact sheets: {', '.join(map(str, sheets))}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
