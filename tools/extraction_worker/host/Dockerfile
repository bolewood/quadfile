# Local worker. The wrapper mounts the reviewed checkout at runtime.
FROM python:3.12-slim@sha256:5b5fe805d367f8f5a359ded6ab2652b7f9a206453ee6ee789c0045ba6ec15016

ENV PIP_NO_CACHE_DIR=1 PYTHONDONTWRITEBYTECODE=1
# Retain page text tools and the separate template overlay OCR lane.
RUN apt-get update && apt-get install -y --no-install-recommends poppler-utils tesseract-ocr \
    && rm -rf /var/lib/apt/lists/*
COPY requirements.lock /build/requirements.lock
RUN pip install -r /build/requirements.lock && pip check
WORKDIR /repo
