# Extraction worker image for an owned machine (#574). Built on that machine by
# quadfile_worker.py; never pushed to any registry: it contains the Microsoft
# core fonts under their EULA, which allows installing them but not
# redistributing them. The GitHub runner fallback does not use this image.
#
# Code is not baked in. Each run bind-mounts a clean main checkout read-only at
# /repo. The tag is a hash of this file, requirements.lock and .python-version,
# so a change to any of them builds a new image on the next run.
#
# Build context (assembled by quadfile_worker.py): this Dockerfile,
# requirements.lock, warmup.py, sample.pdf (a blank CDS template) and a copy of
# tools/extraction_worker and the schema JSON under repo/.
FROM python:3.12-slim@sha256:5b5fe805d367f8f5a359ded6ab2652b7f9a206453ee6ee789c0045ba6ec15016

ENV PIP_NO_CACHE_DIR=1 PYTHONDONTWRITEBYTECODE=1 HOME=/root

# Fonts: DejaVu plus the Microsoft core fonts (Times New Roman, Arial, ...),
# never Liberation. docling-parse draws each page with an installed font when
# the PDF does not embed one, and Liberation makes the layout model miss
# checkboxes and merge lines. The Microsoft fonts recovered two tables DejaVu
# alone lost (see "Installed fonts change the output" in the worker README).
RUN set -eux; \
    sed -i 's/^Components: main$/Components: main contrib/' /etc/apt/sources.list.d/debian.sources; \
    echo "ttf-mscorefonts-installer msttcorefonts/accepted-mscorefonts-eula select true" | debconf-set-selections; \
    apt-get update; \
    DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
        poppler-utils tesseract-ocr fonts-dejavu-core fontconfig libglib2.0-0 ttf-mscorefonts-installer \
        libreoffice-writer-nogui libreoffice-calc-nogui; \
    rm -rf /var/lib/apt/lists/*; \
    fc-cache -f; \
    soffice --version

# libreoffice-writer-nogui renders Word (.docx) CDS files to PDF for Tier 4
# (docx_to_pdf.py, #521), and libreoffice-calc-nogui renders Excel (.xlsx)
# workbooks that have no Tier 1 template map (#639). Writer alone cannot open
# a workbook: "source file could not be loaded" (NYU 2023-24, December 2026).
# Without recommends neither brings Liberation fonts; the check below would
# fail the build if one ever did.

# Fail the build on the wrong font set, and print what is installed.
RUN set -eu; \
    for d in /usr/share/fonts /usr/local/share/fonts /root/.fonts /root/.local/share/fonts; do \
      [ -d "$d" ] || continue; \
      if [ -n "$(find "$d" -iname 'liberation*' -print -quit)" ]; then echo "Liberation fonts present in $d" >&2; exit 1; fi; \
    done; \
    for f in DejaVuSans.ttf times.ttf arial.ttf; do \
      if [ -z "$(find /usr/share/fonts -iname "$f" -print -quit)" ]; then echo "missing font $f" >&2; exit 1; fi; \
    done; \
    fc-list : family | sort -u

COPY requirements.lock /build/requirements.lock
RUN pip install -r /build/requirements.lock

# Bake every model the worker uses, so runs can stay offline from Hugging Face:
# one Tier 4 conversion with automatic OCR and one with forced OCR (forced OCR
# alone did not fetch every EasyOCR model). The models live under HOME, made
# readable for the unprivileged user the containers run as (docker run --user).
ENV HOME=/opt/quadfile-home
COPY warmup.py sample.pdf /build/warmup/
COPY repo /build/warmup/repo
RUN mkdir -p "$HOME" \
 && python -I /build/warmup/warmup.py /build/warmup/repo /build/warmup/sample.pdf \
 && rm -rf /build/warmup \
 && chmod -R a+rX "$HOME"

ENV HF_HUB_OFFLINE=1 TRANSFORMERS_OFFLINE=1 CUDA_VISIBLE_DEVICES=
WORKDIR /repo
