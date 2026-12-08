"""Comments in a JSON import file, wherever they are: general ones become notes on the Emitter, a parameter's notes on
its set's Source tagged with the parameter — found by their name, or by where they sit."""

import json

from app.services.json_import.comments import find_comments
from app.services.json_import.transformer import transform_json_to_payload

RF = {"type": "independent", "kind": "rf", "values": [
    {"sub_kind": "rf-typical", "value": {"min": "9000", "max": "9100"}},
    # A comment as one of a group's entries.
    {"sub_kind": "rf-comments", "value": "Agile within the band."},
]}
PRI = {"type": "independent", "kind": "pri", "comments": ["Measured on the 2019 trial.", "Low confidence."],
       "values": [{"sub_kind": "pri-typical", "value": {"min": "1000", "max": "1000"}}]}
SEQ = {"type": "sequence", "name": "Burst", "comment": {"text": "Only seen at short range."},
       "steps": [{"step-num": "1", "pri-value": {"min": "800", "max": "800"}}]}


def _file():
    return [{
        "file": "doc.xml",
        "notation": "N-1",
        "general-comments": "Fire control radar, naval.",
        "parametric_sets": [
            {"set_id": "SET-1", "date_last_updated": "10-06-2015 17:19:28 GMT", "pw-comments": "PW is pulse duration here.",
             "general_comment": "Primary mode set.", "groups": [RF, PRI, SEQ]},
            # Nothing readable: its comments still go on the Emitter.
            {"set_id": "EMPTY", "groups": [], "scan_comments": "Sector scan suspected."},
        ],
    }]


def test_every_comment_is_found_and_linked():
    found = find_comments(_file()[0])
    got = {(c.text, c.parameter, c.set_name) for c in found}
    assert got == {
        ("Fire control radar, naval.", None, None),
        ("PW is pulse duration here.", "pw", "SET-1"),
        ("Primary mode set.", None, "SET-1"),
        ("Agile within the band.", "rf", "SET-1"),
        ("Measured on the 2019 trial.", "pri", "SET-1"),
        ("Low confidence.", "pri", "SET-1"),
        ("Only seen at short range.", "sequence", "SET-1"),
        ("Sector scan suspected.", "scan", "EMPTY"),
    }
    seq = next(c for c in found if c.parameter == "sequence")
    assert seq.sequence == "Burst" and seq.where == "SET-1 › sequence Burst › comment"


def test_the_payload_carries_them_where_they_go():
    payload = transform_json_to_payload(_file())
    [pset] = payload.parametric_sets
    assert sorted((c.parameter, c.text) for c in pset.comments) == [
        ("pri", "Low confidence."), ("pri", "Measured on the 2019 trial."), ("pw", "PW is pulse duration here."),
        ("rf", "Agile within the band."), ("sequence", "Only seen at short range."),
    ]
    # General ones, and those of the set left out, on the Emitter.
    assert sorted(c.text for c in payload.general_comments) == ["Fire control radar, naval.", "Primary mode set.", "Sector scan suspected."]
    # The RF comment isn't read as a value.
    assert [(e.value_min, e.value_max) for e in pset.elements if str(e.element_type.value) == "rf"] == [(9000, 9100)]


def test_imported_they_are_notes_on_the_source_and_the_emitter(editor_client):
    eid = editor_client.post("/emitters", json={"name": "Commented import"}).json()["id"]
    upload = {"file": ("f.json", json.dumps(_file()).encode(), "application/json")}
    preview = editor_client.post(f"/emitters/{eid}/imports/json-import/preview", files=upload, data={"source_date": "2026-03-01"}).json()
    assert len(preview["sets"][0]["comments"]) == 5 and len(preview["general_comments"]) == 3
    upload = {"file": ("f.json", json.dumps(_file()).encode(), "application/json")}
    resp = editor_client.post(f"/emitters/{eid}/imports/json-import", files=upload, data={"source_date": "2026-03-01"})
    assert resp.status_code == 201, resp.text
    [sid] = resp.json()["created_source_ids"]
    notes = editor_client.get(f"/emitters/{eid}/sources/{sid}/notes").json()
    assert {(n["parameter"], n["body"]) for n in notes} >= {("rf", "Agile within the band."), ("sequence", "Burst: Only seen at short range.")}
    assert all(n["imported_from"] == "doc.xml" for n in notes)
    general = editor_client.get(f"/emitters/{eid}/notes").json()
    assert {n["body"] for n in general} == {"Fire control radar, naval.", "SET-1: Primary mode set.", "EMPTY: Sector scan suspected."}
    assert all(n["imported_from"] == "doc.xml" for n in general)
