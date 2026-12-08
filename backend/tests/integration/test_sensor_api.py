"""Sensor profiles, characterization tests and the library of operational-mode plans the app predicts from."""


def test_profiles_hold_each_value_with_its_source_and_one_is_the_default(editor_client, viewer_client):
    first = editor_client.post(
        "/sensor/profiles",
        json={
            "name": "SW 4.2",
            "values": {
                "pri_tol_us": {"value": 3, "source": "documented", "note": "Manual, table 7"},
                "min_pulses": {"value": 6, "source": "estimate"},
            },
        },
    )
    assert first.status_code == 201
    p1 = first.json()
    # The first is the default.
    assert p1["is_default"] is True
    assert p1["values"]["pri_tol_us"] == {"value": 3.0, "source": "documented", "note": "Manual, table 7", "test_id": None}
    p2 = editor_client.post("/sensor/profiles", json={"name": "SW 4.3", "is_default": True}).json()
    profiles = {p["name"]: p for p in viewer_client.get("/sensor/profiles").json()}
    assert profiles["SW 4.3"]["is_default"] and not profiles["SW 4.2"]["is_default"]
    # A name once; only known values; viewers read only.
    assert editor_client.post("/sensor/profiles", json={"name": "sw 4.2"}).status_code == 409
    assert editor_client.post("/sensor/profiles", json={"name": "X", "values": {"nonsense": {"value": 1}}}).status_code == 422
    assert viewer_client.post("/sensor/profiles", json={"name": "Y"}).status_code == 403
    # Changed, then the default deleted: another takes over.
    upd = editor_client.patch(f"/sensor/profiles/{p1['id']}", json={"values": {"pri_tol_pct": {"value": 2.5, "source": "measured"}}}).json()
    assert set(upd["values"]) == {"pri_tol_pct"}
    assert editor_client.delete(f"/sensor/profiles/{p2['id']}").status_code == 204
    assert viewer_client.get("/sensor/profiles").json()[0]["is_default"] is True


def test_characterization_tests_keep_their_setup_and_results(editor_client, viewer_client):
    p = editor_client.post("/sensor/profiles", json={"name": "Bench"}).json()
    created = editor_client.post(
        "/sensor/tests",
        json={
            "name": "Stagger step gap at 100 µs",
            "profile_id": p["id"],
            "kind": "stagger_gap",
            "setup": {"base": {"steps": [100, 140, 180]}, "steps": [0.5, 1, 2, 3, 5], "repeats": 10, "unit": "us"},
        },
    )
    assert created.status_code == 201
    t = created.json()
    results = [{"trials": 10, "ok": k * 2} for k in range(5)]
    saved = editor_client.patch(f"/sensor/tests/{t['id']}", json={"results": results}).json()
    assert [r["ok"] for r in saved["results"]] == [0, 2, 4, 6, 8]
    assert viewer_client.get(f"/sensor/tests?profile_id={p['id']}").json()[0]["id"] == t["id"]
    # More right than tried; an unknown kind: refused.
    assert editor_client.patch(f"/sensor/tests/{t['id']}", json={"results": [{"trials": 2, "ok": 3}]}).status_code == 422
    assert editor_client.post("/sensor/tests", json={"name": "x", "kind": "telepathy"}).status_code == 422
    # The profile gone, the test stays on its own.
    editor_client.delete(f"/sensor/profiles/{p['id']}")
    assert viewer_client.get(f"/sensor/tests/{t['id']}").json()["profile_id"] is None


def test_the_library_lists_every_operational_mode_with_its_plan(editor_client, viewer_client):
    e = editor_client.post("/emitters", json={"name": "Sensor Library Radar"}).json()
    url = f"/emitters/{e['id']}/operational-modes"
    top = editor_client.post(url, json={"name": "TRACK", "plan": {"pri_stagger": [{"steps": [100, 102, 140]}]}}).json()
    editor_client.post(url, json={"name": "Track 1", "parent_id": top["id"]})
    rows = [r for r in viewer_client.get("/sensor/library").json() if r["emitter_id"] == e["id"]]
    assert {r["name"] for r in rows} == {"TRACK", "Track 1"}
    track = next(r for r in rows if r["name"] == "TRACK")
    assert track["plan"]["pri_stagger"][0]["steps"] == [100, 102, 140]
    assert next(r for r in rows if r["name"] == "Track 1")["parent_id"] == top["id"]
