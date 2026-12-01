"""Linked plan parameters: a value planned in one operational mode used by
others (the same param_id). Changed "in all", it's set in every plan that has
it; changed here only, it becomes a parameter of its own. Named once, the
name shows everywhere. A plan reads, compares and exports as before."""

from tests.integration.test_emitter_scans_api import _emitter


def _ids(op: dict, key: str) -> list[str]:
    return [x["param_id"] for x in (op["plan"] or {}).get(key, [])]


def test_every_planned_value_gets_an_id_and_a_value_used_elsewhere_keeps_it(editor_client):
    e, _g, _s = _emitter(editor_client)
    url = f"/emitters/{e['id']}/operational-modes"
    a = editor_client.post(url, json={"name": "A", "plan": {"rf": [{"min": 9400, "max": 9450}], "pri": [{"min": 100}]}}).json()
    [rf_id], [pri_id] = _ids(a, "rf"), _ids(a, "pri")
    assert rf_id and pri_id and rf_id != pri_id
    # B uses A's PRI: linked, the same id (its note is its own).
    b = editor_client.post(url, json={"name": "B", "plan": {"pri": [{"min": 100, "param_id": pri_id, "note": "B's"}]}}).json()
    assert _ids(b, "pri") == [pri_id]
    # Changed in B only: B's is a parameter of its own now; A's stays.
    r = editor_client.patch(f"{url}/{b['id']}", json={"plan": {"pri": [{"min": 110, "param_id": pri_id}]}})
    assert r.status_code == 200, r.text
    assert _ids(r.json(), "pri") != [pri_id]
    assert editor_client.get(url).json()[0]["plan"]["pri"] == [{"min": 100, "param_id": pri_id}]


def test_changed_in_all_it_is_set_in_every_plan_that_uses_it(editor_client):
    e, _g, _s = _emitter(editor_client)
    url = f"/emitters/{e['id']}/operational-modes"
    a = editor_client.post(url, json={"name": "A", "plan": {"pri": [{"min": 100}]}}).json()
    [pid] = _ids(a, "pri")
    editor_client.post(
        url, json={"name": "B", "plan": {"pri": [{"min": 100, "param_id": pid, "note": "kept"}, {"min": 200}], "pri_dwell_switch": True}}
    ).json()
    r = editor_client.patch(f"{url}/{a['id']}", json={"plan": {"pri": [{"min": 105, "max": 106, "param_id": pid}]}, "sync_params": [pid]})
    assert r.status_code == 200, r.text
    rows = {x["name"]: x for x in editor_client.get(url).json()}
    assert rows["B"]["plan"]["pri"][0] == {"min": 105, "max": 106, "param_id": pid, "note": "kept"}
    assert rows["B"]["plan"]["pri_dwell_switch"] is True
    log = [x["summary"] for x in editor_client.get("/audit-log", params={"emitter_id": e["id"]}).json()["items"]]
    assert "Updated operational mode 'B' — linked parameter set from 'A'" in log
    # Named: everywhere.
    r = editor_client.patch(f"{url}/parameters/{pid}", json={"name": "Trk-PRI"})
    assert r.status_code == 200, r.text
    names = {x["name"]: x["plan"]["pri"][0].get("param_name") for x in editor_client.get(url).json()}
    assert names == {"A": "Trk-PRI", "B": "Trk-PRI"}
    assert editor_client.patch(f"{url}/parameters/nope", json={"name": "X"}).status_code == 404
    # The name doesn't change how the plan reads in compare.
    editor_client.post(f"/emitters/{e['id']}/versions", json={"change_summary": "v1"})
    editor_client.patch(f"{url}/parameters/{pid}", json={"name": "Other"})
    v2 = editor_client.post(f"/emitters/{e['id']}/versions", json={"change_summary": "v2"}).json()
    diff = editor_client.get(f"/emitters/{e['id']}/versions/{v2['version_number']}/diff").json()["entries"]
    assert not [d for d in diff if d["label"] == "Plan"]
    # B dwell & switch with A's stagger can't be: a change that doesn't fit another plan is refused, nothing changed.
    st = editor_client.post(url, json={"name": "C", "plan": {"pri_stagger": [{"steps": [1, 2], "pw_steps": [1, 1]}], "pri_pw_paired": True}}).json()
    [sid] = _ids(st, "pri_stagger")
    editor_client.post(url, json={"name": "D", "plan": {"pri_stagger": [{"steps": [1, 2], "param_id": sid}]}})
    d = next(x for x in editor_client.get(url).json() if x["name"] == "D")
    r = editor_client.patch(
        f"{url}/{d['id']}", json={"plan": {"pri_stagger": [{"steps": [1, 2, 3], "param_id": sid}]}, "sync_params": [sid]}
    )
    assert r.status_code == 422 and "Can't change it in 'C' too" in r.json()["detail"], r.text
    assert next(x for x in editor_client.get(url).json() if x["name"] == "D")["plan"]["pri_stagger"][0]["steps"] == [1, 2]


def test_ids_survive_revert_and_duplicate(editor_client):
    e, _g, _s = _emitter(editor_client)
    url = f"/emitters/{e['id']}/operational-modes"
    a = editor_client.post(url, json={"name": "A", "plan": {"rf": [{"min": 9400}]}}).json()
    [rid] = _ids(a, "rf")
    editor_client.post(url, json={"name": "B", "plan": {"rf": [{"min": 9400, "param_id": rid}]}})
    v1 = editor_client.post(f"/emitters/{e['id']}/versions", json={"change_summary": "v1"}).json()
    editor_client.patch(f"{url}/{a['id']}", json={"plan": None})
    assert editor_client.post(f"/emitters/{e['id']}/versions/{v1['version_number']}/revert").status_code == 200
    assert {x["name"]: _ids(x, "rf") for x in editor_client.get(url).json()} == {"A": [rid], "B": [rid]}
    copy = editor_client.post(f"/emitters/{e['id']}/duplicate", json={"new_name": "MFR copy"}).json()
    copied = {x["name"]: _ids(x, "rf") for x in editor_client.get(f"/emitters/{copy['id']}/operational-modes").json()}
    assert copied["A"] == copied["B"] and len(copied["A"]) == 1
