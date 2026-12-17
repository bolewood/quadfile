from tools.browser_backend.approved import cells, filing, library


def test_only_current_approved_document_can_supply_a_projection():
    key = "5a07340a-dc1d-4248-9465-ff5e28a55577"
    row = library()["purdue"][key]
    doc = dict(document_id=key, school_id="purdue", canonical_year=row["year"],
               source_sha256=row["pdf"],
               participation_status="published")
    approved = dict(cells(filing(doc)))
    assert approved["C.118"]["value"] == 39272
    assert approved["C.118"]["status"] == "Calculated"
    assert all(approved[k] is None for k in ["C.103", "C.104", "C.113"])
    for field in ("source_sha256", "canonical_year",
                  "participation_status", "removed_at", "data_quality_flag"):
        assert filing({**doc, field: "changed"}) is None


def test_all_approved_cell_references_resolve():
    for docs in library().values():
        for item in docs.values():
            for key, count in cells(item):
                if key in ("C.201", "C.2101"):
                    assert count["value"] in ("Yes", "No")
                    continue
                assert count is None or isinstance(count["value"], int)


def test_rebuild_from_original_identity_without_an_extraction():
    from tools.browser_backend.project_browser_data import build_projection_rows, load_schema_definitions

    key, item = next((i, f) for i, f in library()["bates"].items() if f["year"] == "2025-26")
    doc = dict(document_id=key, school_id="bates", school_name="Bates", canonical_year=item["year"],
               source_sha256=item["pdf"], participation_status="published")
    definitions = load_schema_definitions()
    rows, browser = build_projection_rows(doc, [], definitions)
    assert browser["producer"] == "approved_history"
    assert rows and all(r["producer_version"] == item["edition"] for r in rows)
    assert {r["field_id"] for r in rows} == set(dict(cells(item)))
    for change in (dict(source_sha256="other"), dict(participation_status="withdrawn")):
        assert build_projection_rows({**doc, **change}, [], definitions) == ([], None)
