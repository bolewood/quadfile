"""
Tier 4 CDS extractor: convert a flattened PDF to markdown via Docling.

Flattened CDS PDFs have no AcroForm fields — the Tier 2 pypdf path
can't read them. Docling converts the visual layout back to structured
markdown using its PDF pipeline (layout analysis + TableFormer for
table structure recovery).

The output is raw markdown, not canonical question-number-keyed values.
A schema-targeting cleaner that maps Docling markdown → canonical CDS
fields is a follow-up. For now, the markdown is stored as-is in the
canonical artifact so the extraction_pending queue clears and consumers
can read the full CDS content in a structured text format.

Configuration: uses the tuned Tier 4 Docling config (TableFormer FAST,
OCR on but not forced, 1x DPI, orphan layout clusters disabled). The
no-orphan layout setting was selected in PRD 0111A's 2024-25+ spike because
it increased full-cleaner field recovery without introducing conflicts.
"""

from __future__ import annotations

import contextlib
import json
import re
import shutil
import subprocess
import tempfile
import warnings
from datetime import datetime, timezone
from pathlib import Path
from typing import Iterator

# Docling's models load pages through a torch DataLoader with pin_memory=True.
# With no GPU (the hosted runner, an owned machine run on CPU) torch warns
# about it for every page batch: hundreds of identical lines a run. Only that
# message is ignored; every other warning still prints.
def ignore_noisy_warnings() -> None:
    warnings.filterwarnings(
        "ignore",
        message=r"'pin_memory' argument is set as true but no accelerator is found",
        category=UserWarning,
    )


ignore_noisy_warnings()


PRODUCER_NAME = "tier4_docling"
PRODUCER_VERSION = "0.3.53"
DOCLING_CONFIG_NAME = "production-fast-no-orphan-clusters"
DOCLING_NATIVE_TABLES_VERSION = "docling_table_cells_compact_v1"
SCANNED_ADMISSIONS_OCR_MAX_PAGE = 35
VISUAL_OCR_TOOLS = ("pdftoppm", "tesseract")
DOCLING_PACKAGES = ("docling", "docling-core", "docling-parse", "docling-ibm-models")


def docling_package_versions() -> dict[str, str | None]:
    """Installed Docling package versions, recorded on every artifact so a
    field-count change can be traced to the Docling build that caused it."""
    from importlib.metadata import PackageNotFoundError, version

    versions: dict[str, str | None] = {}
    for name in DOCLING_PACKAGES:
        try:
            versions[name] = version(name)
        except PackageNotFoundError:
            versions[name] = None
    return versions


def _missing_visual_ocr_tools() -> list[str]:
    return [tool for tool in VISUAL_OCR_TOOLS if not shutil.which(tool)]


def _matches_visual_ocr_trigger(text: str) -> bool:
    normalized = re.sub(r"\s+", " ", text.lower())
    triggers = (
        "c1. first-time",
        "c. first-time, first-year admission",
        "first-time, first-year admission",
        "first-time, first-year student applicants",
        "first-time, first-year student admits",
        "first-time, first-year student enrollees",
        "residency breakdowns for total applicants",
        "total first-time, first-year (degree-seeking) who applied",
        "c2. first time",
        "c2. first-time",
        "waiting listtotal",
        "c9. percent",
        "percent and number of first-time",
        "submitting sat scores",
        "percent of first-time, first-year students with scores in each range",
        "b1. institutional enrollment",
        "institutional enrollment - men and women",
        "full-timepart-timemen women undergraduate students",
        "all other degree-seeking undergraduate students",
    )
    return any(trigger in normalized for trigger in triggers)


def _extract_pdf_layout_text(pdf_path: Path) -> str:
    """Best-effort embedded-text layout supplement for Docling blind spots."""
    try:
        from pdf_text import ROTATED_TEXT, PdfPageTexts

        before = ROTATED_TEXT.count
        pages = PdfPageTexts(pdf_path)
        text = "\n\n".join(pages.text(i, layout=True) or "" for i in range(len(pages)))
        rotated = ROTATED_TEXT.count - before
        if rotated:
            print(
                f"    layout_text: rotated text on {rotated} page(s) is missing or out of place in the layout text",
                flush=True,
            )
        return text
    except Exception:
        return ""


def _visual_ocr_candidate_pages(pdf_path: Path) -> list[int]:
    """Return 1-indexed pages where visual OCR can recover high-value fields.

    Some PDFs have a normal text layer for labels but render filled-in values
    as drawing commands. Docling and pypdf then see blank cells even though the
    source PDF visibly contains the numbers. Keep this supplement focused on
    admissions pages so low-field documents do not trigger a full-corpus OCR tax.
    """
    try:
        from pdf_text import PdfPageTexts

        page_texts = PdfPageTexts(pdf_path)
        pages: set[int] = set()
        page_count = len(page_texts)
        for idx in range(1, page_count + 1):
            text = page_texts.text(idx - 1) or ""
            if _matches_visual_ocr_trigger(text):
                for page_no in (idx - 1, idx, idx + 1):
                    if 1 <= page_no <= page_count and page_no <= SCANNED_ADMISSIONS_OCR_MAX_PAGE:
                        pages.add(page_no)
        return sorted(pages)
    except Exception:
        return []


def _extract_visual_ocr_text(
    pdf_path: Path,
    *,
    fallback_page_count: int | None = None,
) -> tuple[str, list[int]]:
    """Best-effort Tesseract supplement for visually rendered table values."""
    if _missing_visual_ocr_tools():
        return "", []

    pages = _visual_ocr_candidate_pages(pdf_path)
    if not pages and fallback_page_count:
        pages = list(range(1, min(fallback_page_count, SCANNED_ADMISSIONS_OCR_MAX_PAGE) + 1))
    if not pages:
        return "", []

    chunks: list[str] = []
    with tempfile.TemporaryDirectory() as tmp_dir:
        tmp = Path(tmp_dir)
        for page_no in pages:
            prefix = tmp / f"page_{page_no}"
            try:
                subprocess.run(
                    [
                        "pdftoppm",
                        "-f",
                        str(page_no),
                        "-l",
                        str(page_no),
                        "-png",
                        "-r",
                        "240",
                        str(pdf_path),
                        str(prefix),
                    ],
                    check=True,
                    stdout=subprocess.DEVNULL,
                    stderr=subprocess.DEVNULL,
                    timeout=30,
                )
                images = sorted(tmp.glob(f"page_{page_no}-*.png"))
                if not images:
                    continue
                ocr = subprocess.run(
                    ["tesseract", str(images[0]), "stdout", "--psm", "4"],
                    check=True,
                    text=True,
                    stdout=subprocess.PIPE,
                    stderr=subprocess.DEVNULL,
                    timeout=30,
                ).stdout
            except Exception:
                continue
            if ocr.strip():
                chunks.append(f"\n\n--- OCR PAGE {page_no} ---\n{ocr}")
    return "\n".join(chunks), pages


def _needs_visual_ocr_supplement(markdown: str, values: dict[str, dict]) -> bool:
    if len(values) >= 100:
        return False
    c1_missing = (
        "first-time, first-year student" in markdown.lower()
        and not any(qn in values for qn in ("C.101", "C.117", "C.118", "C.119"))
    )
    c9_missing = (
        "submitting sat scores" in markdown.lower()
        and not any(qn in values for qn in ("C.901", "C.903", "C.905", "C.914"))
    )
    b1_missing = (
        (
            "b1. institutional enrollment" in markdown.lower()
            or "institutional enrollment - men and women" in markdown.lower()
            or "full-timepart-timemen women undergraduate students" in markdown.lower()
            or "all other degree-seeking undergraduate students" in markdown.lower()
        )
        and not any(qn in values for qn in ("B.101", "B.106", "B.176", "B.178"))
    )
    return c1_missing or c9_missing or b1_missing


def _has_populated_acroform_fields(pdf_path: Path) -> bool:
    """True when the PDF carries at least one non-empty, non-/Off AcroForm value."""
    try:
        import pypdf

        fields = pypdf.PdfReader(str(pdf_path)).get_fields() or {}
    except Exception:
        return False
    for meta in fields.values():
        if not isinstance(meta, dict):
            continue
        raw = meta.get("/V")
        if raw is None:
            continue
        text = str(raw).strip()
        if text and text.lower() != "/off":
            return True
    return False


@contextlib.contextmanager
def _flattened_acroform_pdf(pdf_path: Path) -> Iterator[tuple[Path, bool]]:
    """Flatten populated AcroForm widgets into page streams for Tier 4 reads."""
    if not _has_populated_acroform_fields(pdf_path) or not shutil.which("pdftocairo"):
        yield pdf_path, False
        return
    with tempfile.TemporaryDirectory() as tmp_dir:
        flattened = Path(tmp_dir) / "flattened.pdf"
        ok = False
        try:
            subprocess.run(
                ["pdftocairo", "-pdf", str(pdf_path), str(flattened)],
                check=True,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                timeout=120,
            )
            ok = flattened.is_file() and flattened.stat().st_size > 0
        except Exception:
            ok = False
        if ok:
            yield flattened, True
        else:
            yield pdf_path, False


def _clean_with_supplements(
    markdown: str,
    pdf_path: Path,
    schema,
    page_count: int,
    force_ocr: bool,
) -> dict:
    """Run the cleaner on converted markdown with the PDF's text layer, and
    with the bounded OCR pass when headline tables came out blank.

    Everything the cleaner reads is either ``markdown`` or re-derived here
    from the PDF, which is what lets ``reclean`` reproduce ``extract`` from a
    stored conversion."""
    from tier4_cleaner import clean

    pdf_layout_text = _extract_pdf_layout_text(pdf_path)
    supplemental_text = pdf_layout_text
    values = clean(markdown, schema=schema, supplemental_text=supplemental_text)
    visual_ocr_text = ""
    visual_ocr_pages: list[int] = []
    visual_ocr_missing_tools: list[str] = []
    if _needs_visual_ocr_supplement(markdown, values):
        visual_ocr_missing_tools = _missing_visual_ocr_tools()
        # Scanned PDFs have no embedded text layer for pypdf to select pages
        # from. If Docling's full-page OCR still left admissions values blank,
        # use a bounded Tesseract pass over the front CDS sections instead of
        # silently skipping the visual supplement.
        fallback_page_count = page_count if force_ocr else None
        visual_ocr_text, visual_ocr_pages = _extract_visual_ocr_text(
            pdf_path,
            fallback_page_count=fallback_page_count,
        )
        if visual_ocr_text:
            # Put OCR first. Section slicers such as C9 stop at the first
            # C10 boundary they see; if embedded layout text comes first and
            # has blank cells, the later OCR repair block would be hidden.
            supplemental_text = f"{visual_ocr_text}\n\n{pdf_layout_text}"
            values = clean(markdown, schema=schema, supplemental_text=supplemental_text)
    c21_text_layer_fields = _fill_c21_counts_from_poppler(
        values, pdf_path, schema, pdf_layout_text=supplemental_text
    )
    return {
        "values": values,
        "pdf_layout_text": pdf_layout_text,
        "visual_ocr_text": visual_ocr_text,
        "visual_ocr_pages": visual_ocr_pages,
        "visual_ocr_missing_tools": visual_ocr_missing_tools,
        "c21_text_layer_fields": c21_text_layer_fields,
    }


def _extract_poppler_layout_text(pdf_path: Path) -> str:
    """Poppler's ``pdftotext -layout`` text, "" when it is unavailable."""
    if not shutil.which("pdftotext"):
        return ""
    try:
        return subprocess.run(
            ["pdftotext", "-layout", "-enc", "UTF-8", str(pdf_path), "-"],
            check=True,
            capture_output=True,
            timeout=60,
        ).stdout.decode("utf-8", errors="replace")
    except Exception:
        return ""


def _c21_pair_is_impossible(values: dict, applications_qn: str, admitted_qn: str) -> bool:
    """True when both counts were read and cannot both be right: more ED
    admits than ED applications, a negative count, or no applications with
    admits (Bennington 2024-25 read 2 applications and 5 admits)."""
    try:
        applications = float(str(values[applications_qn].get("value")).replace(",", ""))
        admitted = float(str(values[admitted_qn].get("value")).replace(",", ""))
    except (KeyError, TypeError, ValueError, AttributeError):
        return False
    return applications < 0 or admitted < 0 or admitted > applications


def _fill_c21_counts_from_poppler(
    values: dict,
    pdf_path: Path,
    schema,
    pdf_layout_text: str = "",
) -> list[str]:
    """Fill missing C21 ED counts from poppler's layout text (#651), falling
    back to pypdf layout text when poppler is unavailable or misses C21.

    Runs when the cleaner left at least one count empty, or read a pair that
    cannot be right (more admits than applications). It fills only empty
    fields, except that an impossible pair is replaced whole: a valid count
    the cleaner read is never replaced, and a pair is used only when it
    agrees with any valid count already read. Returns the fields it filled,
    recorded on the artifact.
    """
    from tier4_cleaner import _get_schema, c21_count_qns, c21_counts_from_text_layer

    idx = schema if schema is not None else _get_schema(None)
    applications_qn, admitted_qn = c21_count_qns(idx)
    impossible = _c21_pair_is_impossible(values, applications_qn, admitted_qn)
    if applications_qn in values and admitted_qn in values and not impossible:
        return []
    found = c21_counts_from_text_layer(_extract_poppler_layout_text(pdf_path), idx)
    if not found and pdf_layout_text:
        found = c21_counts_from_text_layer(pdf_layout_text, idx)
    if not found:
        return []
    if impossible:
        for qn in (applications_qn, admitted_qn):
            values.pop(qn, None)
    for qn in (applications_qn, admitted_qn):
        if qn in values and str(values[qn].get("value")) != str(found[qn]["value"]):
            return []
    filled = [qn for qn in (applications_qn, admitted_qn) if qn not in values]
    for qn in filled:
        values[qn] = found[qn]
    if filled and str((values.get("C.2101") or {}).get("value", "")).lower() != "yes":
        values["C.2101"] = found["C.2101"]
        filled.append("C.2101")
    return filled


def extract(
    pdf_path: Path,
    force_ocr: bool = False,
    schema=None,
    schema_version: str | None = None,
    schema_fallback_used: bool = False,
) -> dict:
    from docling.datamodel.base_models import InputFormat
    from docling.datamodel.pipeline_options import (
        EasyOcrOptions,
        PdfPipelineOptions,
        TableFormerMode,
    )
    from docling.document_converter import DocumentConverter, PdfFormatOption

    pipeline = PdfPipelineOptions()
    pipeline.do_ocr = True
    # When force_ocr is set (pdf_scanned path), OCR every page with EasyOCR
    # explicitly. Docling's default "auto" OCR detection doesn't reliably
    # trigger on scanned PDFs in our corpus — verified on Kennesaw State
    # 2023-24 which produced 14 chars across 31 pages under auto mode but
    # full extracted content under force_full_page_ocr=True.
    if force_ocr:
        pipeline.ocr_options = EasyOcrOptions(force_full_page_ocr=True)
    pipeline.do_table_structure = True
    pipeline.table_structure_options.mode = TableFormerMode.FAST
    pipeline.table_structure_options.do_cell_matching = True
    pipeline.layout_options.create_orphan_clusters = False
    pipeline.images_scale = 1.0

    converter = DocumentConverter(
        format_options={InputFormat.PDF: PdfFormatOption(pipeline_options=pipeline)}
    )

    from tier4_native_tables import compact_tables

    with _flattened_acroform_pdf(pdf_path) as (working_pdf, acroform_flattened):
        result = converter.convert(str(working_pdf))
        doc = result.document
        markdown = doc.export_to_markdown()

        page_count = 0
        try:
            page_count = len(doc.pages)
        except Exception:
            pass

        # Run the schema-targeting cleaner to map markdown → canonical fields.
        cleaned = _clean_with_supplements(markdown, working_pdf, schema, page_count, force_ocr)
        values = cleaned["values"]
        pdf_layout_text = cleaned["pdf_layout_text"]
        visual_ocr_text = cleaned["visual_ocr_text"]
        visual_ocr_pages = cleaned["visual_ocr_pages"]
        visual_ocr_missing_tools = cleaned["visual_ocr_missing_tools"]
        native_tables = compact_tables(doc)

    artifact = {
        "producer": PRODUCER_NAME,
        "producer_version": PRODUCER_VERSION,
        "schema_version": schema_version or getattr(schema, "schema_version", None) or "2025-26",
        "schema_fallback_used": schema_fallback_used,
        "docling_config": {
            "name": DOCLING_CONFIG_NAME,
            "do_ocr": pipeline.do_ocr,
            "force_ocr": force_ocr,
            "do_table_structure": pipeline.do_table_structure,
            "table_structure_mode": str(pipeline.table_structure_options.mode.value),
            "do_cell_matching": pipeline.table_structure_options.do_cell_matching,
            "layout_create_orphan_clusters": pipeline.layout_options.create_orphan_clusters,
            "native_tables_version": DOCLING_NATIVE_TABLES_VERSION,
            "package_versions": docling_package_versions(),
        },
        "source_pdf": pdf_path.name,
        "extracted_at": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "stats": {
            "markdown_length": len(markdown),
            "page_count": page_count,
            "schema_fields_populated": len(values),
            "native_table_count": native_tables["table_count"],
            "native_table_cell_count": native_tables["cell_count"],
            "pdf_layout_text_length": len(pdf_layout_text),
            "acroform_flattened": acroform_flattened,
            "c21_text_layer_fields": cleaned["c21_text_layer_fields"],
            "visual_ocr_text_length": len(visual_ocr_text),
            "visual_ocr_pages": visual_ocr_pages,
            "visual_ocr_missing_tools": visual_ocr_missing_tools,
        },
        "markdown": markdown,
        "native_tables": native_tables,
        "values": values,
    }
    return artifact


def reclean(
    pdf_path: Path,
    conversion: dict,
    force_ocr: bool = False,
    schema=None,
    schema_version: str | None = None,
    schema_fallback_used: bool = False,
) -> dict:
    """A new artifact from a stored conversion of the same PDF: today's
    cleaner, no Docling.

    ``conversion`` is what an earlier artifact stored: its ``markdown``,
    ``native_tables``, ``docling_config`` and ``page_count``, plus where it
    came from (``artifact_id``, ``producer_version``, ``converted_at``). The
    PDF is read again only for its text layer and, when the cleaner asks for
    it, the bounded OCR pass, exactly as ``extract`` does after converting.
    The artifact has the shape ``extract`` writes, and adds ``conversion`` to
    say which artifact's conversion it reused.
    """
    markdown = conversion.get("markdown")
    if not isinstance(markdown, str) or not markdown.strip():
        raise ValueError("stored conversion has no markdown")
    page_count = int(conversion.get("page_count") or 0)
    native_tables = conversion.get("native_tables")
    if not isinstance(native_tables, dict):
        native_tables = {}

    with _flattened_acroform_pdf(pdf_path) as (working_pdf, acroform_flattened):
        cleaned = _clean_with_supplements(markdown, working_pdf, schema, page_count, force_ocr)
    values = cleaned["values"]

    return {
        "producer": PRODUCER_NAME,
        "producer_version": PRODUCER_VERSION,
        "schema_version": schema_version or getattr(schema, "schema_version", None) or "2025-26",
        "schema_fallback_used": schema_fallback_used,
        # The settings and package versions of the run that converted the PDF.
        "docling_config": conversion.get("docling_config") or {},
        "conversion": {
            "reused": True,
            "from_artifact_id": conversion.get("artifact_id"),
            "from_producer_version": conversion.get("producer_version"),
            "converted_at": conversion.get("converted_at"),
        },
        "source_pdf": pdf_path.name,
        "extracted_at": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "stats": {
            "markdown_length": len(markdown),
            "page_count": page_count,
            "schema_fields_populated": len(values),
            "native_table_count": int(native_tables.get("table_count") or 0),
            "native_table_cell_count": int(native_tables.get("cell_count") or 0),
            "pdf_layout_text_length": len(cleaned["pdf_layout_text"]),
            "acroform_flattened": acroform_flattened,
            "c21_text_layer_fields": cleaned["c21_text_layer_fields"],
            "visual_ocr_text_length": len(cleaned["visual_ocr_text"]),
            "visual_ocr_pages": cleaned["visual_ocr_pages"],
            "visual_ocr_missing_tools": cleaned["visual_ocr_missing_tools"],
        },
        "markdown": markdown,
        "native_tables": native_tables,
        "values": values,
    }


def reclean_from_bytes(
    pdf_bytes: bytes,
    conversion: dict,
    force_ocr: bool = False,
    schema=None,
    schema_version: str | None = None,
    schema_fallback_used: bool = False,
) -> dict:
    with tempfile.NamedTemporaryFile(suffix=".pdf", delete=True) as tmp:
        tmp.write(pdf_bytes)
        tmp.flush()
        return reclean(
            Path(tmp.name),
            conversion,
            force_ocr=force_ocr,
            schema=schema,
            schema_version=schema_version,
            schema_fallback_used=schema_fallback_used,
        )


def extract_from_bytes(
    pdf_bytes: bytes,
    force_ocr: bool = False,
    schema=None,
    schema_version: str | None = None,
    schema_fallback_used: bool = False,
) -> dict:
    with tempfile.NamedTemporaryFile(suffix=".pdf", delete=True) as tmp:
        tmp.write(pdf_bytes)
        tmp.flush()
        return extract(
            Path(tmp.name),
            force_ocr=force_ocr,
            schema=schema,
            schema_version=schema_version,
            schema_fallback_used=schema_fallback_used,
        )
