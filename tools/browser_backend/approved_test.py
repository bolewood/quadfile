from tools.browser_backend.approved import cells, filing, library


def test_only_current_approved_document_can_supply_a_projection():
    key = "5a07340a-dc1d-4248-9465-ff5e28a55577"
    row = library()["purdue"][key]
    doc = dict(document_id=key, school_id="purdue", canonical_year=row["year"],
               source_sha256=row["pdf"], latest_canonical_artifact_id=row["artifact"],
               participation_status="published")
    approved = dict(cells(filing(doc)))
    assert approved["C.118"]["value"] == 39272
    assert approved["C.118"]["status"] == "Calculated"
    assert all(approved[k] is None for k in ["C.103", "C.104", "C.113"])
    for field in ("source_sha256", "latest_canonical_artifact_id", "canonical_year",
                  "participation_status", "removed_at", "data_quality_flag"):
        assert filing({**doc, field: "changed"}) is None


def test_all_approved_cell_references_resolve():
    for docs in library().values():
        for item in docs.values():
            for key, count in cells(item):
                if key == "C.201":
                    assert count["value"] in ("Yes", "No")
                    continue
                assert count is None or isinstance(count["value"], int)
