"""Render a Word (.docx) or Excel (.xlsx) CDS to PDF so Tier 4 can read it.

Docling can read .docx directly, but on four filled CDS files it mapped
61 to 384 fields, against 458 to 501 for the same files rendered to PDF by
LibreOffice and read by the normal Tier 4 path. So Word files go through
LibreOffice first and then through Tier 4 unchanged.

The PDF is a working copy: it is never stored, and the artifact still names
the archived .docx bytes as its source. When LibreOffice is not installed the
caller keeps today's behaviour (the document fails as ``stub_docx``), so an
image built before this change extracts exactly what it did before.

Excel workbooks take the same route when Tier 1 cannot read them (#622): a
visual-only workbook (2023-24 and older templates have no hidden lookup layer)
with no Question Number / Answer columns reads as a handful of fields, while
its PDF rendering reads like any flattened CDS. Without LibreOffice the worker
keeps the Tier 1 result.
"""

from __future__ import annotations

import shutil
import subprocess
import tempfile
from dataclasses import dataclass
from pathlib import Path

CONVERT_TIMEOUT_SECONDS = 180


@dataclass(frozen=True)
class DocxConversion:
    pdf_bytes: bytes
    converter: str
    converter_version: str | None
    from_format: str = "docx"

    def note(self) -> dict[str, str | None]:
        """What the artifact records about the rendering."""
        return {
            "from_format": self.from_format,
            "converter": self.converter,
            "converter_version": self.converter_version,
        }


class DocxConversionError(RuntimeError):
    pass


def find_converter() -> str | None:
    """Path to LibreOffice's command-line binary, or None."""
    for name in ("soffice", "libreoffice"):
        path = shutil.which(name)
        if path:
            return path
    return None


def converter_version(binary: str) -> str | None:
    try:
        out = subprocess.run(
            [binary, "--version"], capture_output=True, text=True, timeout=60,
        )
    except (OSError, subprocess.SubprocessError):
        return None
    line = (out.stdout or "").strip().splitlines()
    return line[0][:120] if line else None


def convert_docx_to_pdf(
    docx_bytes: bytes,
    *,
    binary: str | None = None,
    timeout: int = CONVERT_TIMEOUT_SECONDS,
) -> DocxConversion | None:
    """The PDF rendering of ``docx_bytes``; None when LibreOffice is absent.

    Raises DocxConversionError when LibreOffice is present but fails.
    """
    return convert_office_to_pdf(
        docx_bytes, from_format="docx", binary=binary, timeout=timeout,
    )


def convert_xlsx_to_pdf(
    xlsx_bytes: bytes,
    *,
    binary: str | None = None,
    timeout: int = CONVERT_TIMEOUT_SECONDS,
) -> DocxConversion | None:
    """The PDF rendering of ``xlsx_bytes``; None when LibreOffice is absent.

    Raises DocxConversionError when LibreOffice is present but fails.
    """
    return convert_office_to_pdf(
        xlsx_bytes, from_format="xlsx", binary=binary, timeout=timeout,
    )


def convert_office_to_pdf(
    data: bytes,
    *,
    from_format: str,
    binary: str | None = None,
    timeout: int = CONVERT_TIMEOUT_SECONDS,
) -> DocxConversion | None:
    """The PDF rendering of an office file; None when LibreOffice is absent.

    ``from_format`` is the file's extension (``docx`` or ``xlsx``): LibreOffice
    picks its import filter partly by it. Each call uses its own LibreOffice
    profile directory, so concurrent or crashed runs never share a lock, and a
    hard timeout bounds a hung render. Raises DocxConversionError when
    LibreOffice is present but fails.
    """
    binary = binary or find_converter()
    if not binary:
        return None
    with tempfile.TemporaryDirectory(prefix=f"{from_format}2pdf-") as tmp:
        work = Path(tmp)
        source = work / f"source.{from_format}"
        source.write_bytes(data)
        out_dir = work / "out"
        out_dir.mkdir()
        command = [
            binary,
            f"-env:UserInstallation={(work / 'profile').as_uri()}",
            "--headless",
            "--norestore",
            "--convert-to",
            "pdf",
            "--outdir",
            str(out_dir),
            str(source),
        ]
        try:
            result = subprocess.run(
                command, capture_output=True, text=True, timeout=timeout,
            )
        except subprocess.TimeoutExpired as e:
            raise DocxConversionError(f"LibreOffice timed out after {timeout}s") from e
        except OSError as e:
            # A binary that is found but cannot run (a broken link, no
            # execute permission) fails the render, not the worker.
            raise DocxConversionError(f"LibreOffice could not start: {e}") from e
        pdf = out_dir / "source.pdf"
        if result.returncode != 0 or not pdf.exists():
            detail = (result.stderr or result.stdout or "").strip()[:300]
            raise DocxConversionError(
                f"LibreOffice exit {result.returncode}, no PDF: {detail}"
            )
        data = pdf.read_bytes()
        if not data.startswith(b"%PDF"):
            raise DocxConversionError("LibreOffice output is not a PDF")
        return DocxConversion(
            pdf_bytes=data,
            converter="libreoffice",
            converter_version=converter_version(binary),
            from_format=from_format,
        )
