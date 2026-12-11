#!/usr/bin/env python3
"""Curate harvested campus photo candidates and build contact sheets.

Three steps, all reading/writing the scratch output dir (default
scratch/campus-quad-archive/):

  review   Render review grids: one row per school, its (up to 4) labeled
           candidates. A person (or Claude) inspects these and writes
           decisions.json.
  vision   Ask a vision model on OpenRouter to pick per school and write
           decisions-vision.json. Logs tokens and dollar spend; capped by
           --max-usd. Spot-check its picks on the contact sheet before use.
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
import sys
import time
from pathlib import Path
from typing import Optional

from PIL import Image, ImageDraw, ImageFont, ImageOps

if __package__ in (None, ""):
    sys.path.insert(0, str(Path(__file__).resolve().parents[2]))

from tools.quads.licenses import license_url_for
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
            "author": cand["author"],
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


def render_contact_sheets(out: Path, approved: list[dict], per_sheet: int = 25) -> list[Path]:
    cols, tw, th, pad, cap = 5, 384, 256, 18, 74
    title_f, name_f, small = _font(30), _font(17), _font(13)
    paths = []
    chunks = [approved[i:i + per_sheet] for i in range(0, len(approved), per_sheet)] or [[]]
    for n, chunk in enumerate(chunks, 1):
        rows = max(1, (len(chunk) + cols - 1) // cols)
        W = pad + cols * (tw + pad)
        H = 70 + rows * (th + cap + pad) + pad
        sheet = Image.new("RGB", (W, H), PAPER)
        d = ImageDraw.Draw(sheet)
        d.text((pad, 20), f"Campus quad pilot: approved photos ({n}/{len(chunks)}).  HOMEPAGE badge = homepage eligible",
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
        path = out / f"pilot-contact-sheet{suffix}.jpg"
        sheet.save(path, "JPEG", quality=88)
        paths.append(path)
    return paths


# --------------------------------------------------------------------------
# Vision mode (OpenRouter)

VISION_PROMPT = """You are curating ONE campus photo for a college website hero image.
School: {name} ({location}). Below are {n} candidate photos, numbered 0..{last} in order.
Reject any that show: parking lots or cars as the subject, signs or logos, interiors,
stadiums or sports, people as the main subject, construction, blur, heavy noise, bad
exposure, or a crop that cuts the main building awkwardly. Prefer a striking outdoor
view of a quad, lawn, green or signature building in good light.
Reply with JSON only:
{{"pick": <index or null>, "quality_score": <1-5>, "homepage_eligible": <true only if
quality_score >= 4 and genuinely striking>, "place_name": "<short name of the place
shown, e.g. 'Old Main' or 'Main Quad'>", "alt": "<plain descriptive English, <= 140
chars>", "reject_reason": "<if pick is null>"}}"""


def _b64_jpeg(path: str, max_side: int = 768) -> str:
    with Image.open(path) as im:
        im = ImageOps.exif_transpose(im).convert("RGB")
        im.thumbnail((max_side, max_side))
        buf = io.BytesIO()
        im.save(buf, "JPEG", quality=80)
    return base64.b64encode(buf.getvalue()).decode()


def run_vision(out: Path, model: str, max_usd: float, api_key: str) -> dict:
    import requests

    decisions, spend = {}, {"model": model, "calls": 0, "prompt_tokens": 0, "completion_tokens": 0, "usd": 0.0}
    for rec in load_harvest(out):
        if not rec["candidates"]:
            decisions[rec["school_id"]] = {"pick": None, "reject_reason": "no candidates"}
            continue
        if spend["usd"] >= max_usd:
            print(f"stopping: spend ${spend['usd']:.4f} reached --max-usd {max_usd}")
            break
        content = [{"type": "text", "text": VISION_PROMPT.format(
            name=rec["school_name"], location=rec["location"], n=len(rec["candidates"]),
            last=len(rec["candidates"]) - 1)}]
        for c in rec["candidates"]:
            content.append({"type": "image_url", "image_url": {"url": "data:image/jpeg;base64," + _b64_jpeg(str(candidate_path(out, rec, c)))}})
        resp = requests.post(OPENROUTER_URL, timeout=120, headers={"Authorization": f"Bearer {api_key}"}, json={
            "model": model, "messages": [{"role": "user", "content": content}],
            "response_format": {"type": "json_object"}, "usage": {"include": True}, "temperature": 0,
        })
        resp.raise_for_status()
        body = resp.json()
        usage = body.get("usage") or {}
        spend["calls"] += 1
        spend["prompt_tokens"] += int(usage.get("prompt_tokens") or 0)
        spend["completion_tokens"] += int(usage.get("completion_tokens") or 0)
        spend["usd"] += float(usage.get("cost") or 0.0)
        text = body["choices"][0]["message"]["content"].strip().removeprefix("```json").removesuffix("```")
        dec = json.loads(text)
        if dec.get("pick") is not None and int(dec.get("quality_score", 0)) < 4:
            dec["homepage_eligible"] = False
        decisions[rec["school_id"]] = dec
        print(f"{rec['school_id']}: pick={dec.get('pick')} q={dec.get('quality_score')} ${spend['usd']:.4f}")
        time.sleep(0.2)
    (out / "decisions-vision.json").write_text(json.dumps(decisions, indent=2, sort_keys=True) + "\n")
    (out / "vision-spend.json").write_text(json.dumps(spend, indent=2) + "\n")
    print(f"vision spend: {spend}")
    return decisions


def main(argv: Optional[list[str]] = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("step", choices=("review", "vision", "apply"))
    ap.add_argument("--out", type=Path, default=DEFAULT_OUT)
    ap.add_argument("--mode", choices=("manual", "vision"), default="manual",
                    help="apply: manual reads --decisions; vision reads decisions-vision.json")
    ap.add_argument("--decisions", type=Path)
    ap.add_argument("--model", default=DEFAULT_VISION_MODEL)
    ap.add_argument("--max-usd", type=float, default=1.0)
    ap.add_argument("--env", type=Path, default=REPO_ROOT / ".env")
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
        run_vision(args.out, args.model, args.max_usd, key)
        return 0
    dec_path = args.decisions or (args.out / ("decisions-vision.json" if args.mode == "vision" else "decisions.json"))
    decisions = json.loads(dec_path.read_text())
    approved = apply_decisions(args.out, decisions)
    sheets = render_contact_sheets(args.out, approved)
    print(f"approved {len(approved)} of {len(decisions)}; contact sheets: {', '.join(map(str, sheets))}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
