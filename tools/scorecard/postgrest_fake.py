"""Test fake: like PostgREST, hand back only the columns a query selects."""

from __future__ import annotations


def project(rows, select: str):
    if select == "*":
        return [dict(row) for row in rows]
    keys = [key.strip() for key in select.split(",")]
    return [{key: row[key] for key in keys if key in row} for row in rows]


def get_all(tables):
    """A stand-in for postgrest_get_all(base_url, api_key, table, params)."""
    return lambda _url, _key, table, params: project(tables.get(table, []), params["select"])
