"""Merging the same Mode across RF ranges / PW values into one (mode_group_service)."""

import pytest

from tests.integration.test_modes_api import FIXED_LINE, emitter_ctx  # noqa: F401  (fixture)


def _mode(client, ctx, name, **line):
    resp = client.post(
        f"/ew-groups/{ctx['ew_group']['id']}/modes",
        json={"source_id": ctx["source"]["id"], "name": name, "pri_type": "fixed", "line": {**FIXED_LINE, **line}},
    )
    assert resp.status_code == 201, resp.text
    return resp.json()


@pytest.fixture()
def bands(editor_client, emitter_ctx):  # noqa: F811
    """The same Mode in three RF bands and two PW values, and one with another PRI."""
    modes = [
        _mode(editor_client, emitter_ctx, "M1 RF1", rf_min_mhz=2900, rf_max_mhz=2950),
        _mode(editor_client, emitter_ctx, "M1 RF2", rf_min_mhz=3000, rf_max_mhz=3050),
        _mode(editor_client, emitter_ctx, "M1 RF3 PW2", rf_min_mhz=3100, rf_max_mhz=3150, pw_min_us=2, pw_max_us=2.5),
    ]
    other = _mode(editor_client, emitter_ctx, "M2", rf_min_mhz=2900, rf_max_mhz=2950, pri_min_us=300, pri_max_us=310)
    return {"emitter_id": emitter_ctx["emitter"]["id"], "modes": modes, "other": other}


def _listed(client, emitter_id):
    return {m["name"]: m for m in client.get(f"/emitters/{emitter_id}/modes").json()}


def test_suggests_the_same_mode_across_rf_and_pw(editor_client, bands):
    resp = editor_client.get(f"/emitters/{bands['emitter_id']}/modes/merge-suggestions")
    assert resp.status_code == 200, resp.text
    [s] = resp.json()
    assert sorted(s["names"]) == ["M1 RF1", "M1 RF2", "M1 RF3 PW2"]
    assert s["rf_count"] == 3 and s["pw_count"] == 2


def test_merge_and_unmerge(editor_client, bands):
    eid = bands["emitter_id"]
    ids = [m["id"] for m in bands["modes"]]
    resp = editor_client.post(f"/emitters/{eid}/modes/merge", json={"groups": [ids]})
    assert resp.status_code == 200, resp.text
    assert resp.json()["count"] == 3
    listed = _listed(editor_client, eid)
    group = listed["M1 RF1"]["merge_group_id"]
    assert group and listed["M1 RF2"]["merge_group_id"] == group == listed["M1 RF3 PW2"]["merge_group_id"]
    assert listed["M2"]["merge_group_id"] is None
    # Each band keeps its own line, so the export and matching still see it.
    assert listed["M1 RF2"]["line"]["rf_min_mhz"] == 3000
    # Merged already: nothing more to suggest.
    assert editor_client.get(f"/emitters/{eid}/modes/merge-suggestions").json() == []

    # Taking one out leaves the other two merged; taking a second out leaves one alone — not merged.
    editor_client.post(f"/emitters/{eid}/modes/unmerge", json={"mode_ids": [ids[2]]})
    listed = _listed(editor_client, eid)
    assert listed["M1 RF3 PW2"]["merge_group_id"] is None and listed["M1 RF1"]["merge_group_id"] == group
    resp = editor_client.post(f"/emitters/{eid}/modes/unmerge", json={"mode_ids": [ids[1]]})
    assert resp.json()["count"] == 2
    assert all(m["merge_group_id"] is None for m in _listed(editor_client, eid).values())


def test_merging_into_a_merged_mode_takes_its_members_along(editor_client, bands):
    eid = bands["emitter_id"]
    a, b, c = (m["id"] for m in bands["modes"])
    editor_client.post(f"/emitters/{eid}/modes/merge", json={"groups": [[a, b]]})
    resp = editor_client.post(f"/emitters/{eid}/modes/merge", json={"groups": [[a, c]]})
    assert resp.status_code == 200, resp.text
    groups = {m["merge_group_id"] for n, m in _listed(editor_client, eid).items() if n != "M2"}
    assert len(groups) == 1 and None not in groups


def test_refuses_modes_that_differ_beyond_rf_and_pw(editor_client, bands):
    eid = bands["emitter_id"]
    resp = editor_client.post(
        f"/emitters/{eid}/modes/merge", json={"groups": [[bands["modes"][0]["id"], bands["other"]["id"]]]}
    )
    assert resp.status_code == 422
    assert "PRI" in resp.json()["detail"]
    assert all(m["merge_group_id"] is None for m in _listed(editor_client, eid).values())


def test_refuses_a_single_mode(editor_client, bands):
    resp = editor_client.post(
        f"/emitters/{bands['emitter_id']}/modes/merge", json={"groups": [[bands["modes"][0]["id"]]]}
    )
    assert resp.status_code == 422
