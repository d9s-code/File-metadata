"""An operational mode can use several scans, and a Mode can be in several
operational modes. The single scan_id / operational_mode_id is the first of
each list; either can be sent. Counted, moved, versioned, compared, reverted,
duplicated — and the planner gets every scan a Mode can be in."""

from tests.integration.test_emitter_scans_api import _coverage, _emitter, _mode


def _scans(client, e):
    url = f"/emitters/{e['id']}/scans"
    rotate = client.post(url, json={"name": "Rotate", "pattern": "circular", "params": {"period_s": 10}, "beam_az_deg": 2}).json()
    sector = client.post(url, json={"name": "Sector", "pattern": "sector_bi", "params": {"sector_deg": 90, "sweep_s": 2}}).json()
    return rotate, sector


def test_an_operational_mode_uses_several_scans(editor_client):
    e, g, s = _emitter(editor_client)
    rotate, sector = _scans(editor_client, e)
    url = f"/emitters/{e['id']}/operational-modes"
    r = editor_client.post(url, json={"name": "SEARCH", "scan_ids": [rotate["id"], sector["id"]]})
    assert r.status_code == 201, r.text
    op = r.json()
    assert (op["scan_ids"], op["scan_id"]) == ([rotate["id"], sector["id"]], rotate["id"])
    # The single one alone: a list of one; none: empty.
    r = editor_client.patch(f"{url}/{op['id']}", json={"scan_id": sector["id"]})
    assert (r.json()["scan_ids"], r.json()["scan_id"]) == ([sector["id"]], sector["id"])
    r = editor_client.patch(f"{url}/{op['id']}", json={"scan_ids": []})
    assert (r.json()["scan_ids"], r.json()["scan_id"]) == ([], None)
    r = editor_client.patch(f"{url}/{op['id']}", json={"scan_ids": [sector["id"], rotate["id"]]})
    assert r.json()["scan_ids"] == [sector["id"], rotate["id"]]
    # Another Emitter's scan can't be one of them.
    other, _, _ = _emitter(editor_client, "Other")
    foreign = editor_client.post(f"/emitters/{other['id']}/scans", json={"name": "F", "pattern": "steady"}).json()
    assert editor_client.patch(f"{url}/{op['id']}", json={"scan_ids": [rotate["id"], foreign["id"]]}).status_code == 404
    counts = {x["name"]: x["operational_modes_count"] for x in editor_client.get(f"/emitters/{e['id']}/scans").json()}
    assert counts == {"Rotate": 1, "Sector": 1}
    log = editor_client.get("/audit-log", params={"emitter_id": e["id"]}).json()["items"]
    assert any("Sector, Rotate" in str(x.get("changes")) for x in log)

    # A scan deleted: it leaves the list, the rest stay.
    assert editor_client.delete(f"/emitters/{e['id']}/scans/{sector['id']}").status_code == 204
    [row] = editor_client.get(url).json()
    assert (row["scan_ids"], row["scan_id"]) == ([rotate["id"]], rotate["id"])

    _mode(editor_client, g, s, "M", operational_mode_id=op["id"])


def test_a_mode_in_several_operational_modes(editor_client):
    e, g, s = _emitter(editor_client)
    url = f"/emitters/{e['id']}/operational-modes"
    search = editor_client.post(url, json={"name": "SEARCH"}).json()
    track = editor_client.post(url, json={"name": "TRACK"}).json()
    sub = editor_client.post(url, json={"name": "Track 2", "parent_id": track["id"]}).json()
    m = _mode(editor_client, g, s, "M", operational_mode_ids=[search["id"], sub["id"]])
    assert (m["operational_mode_ids"], m["operational_mode_id"]) == ([search["id"], sub["id"]], search["id"])
    counts = {x["name"]: x["modes_count"] for x in editor_client.get(url).json()}
    assert counts["SEARCH"] == 1 and counts["Track 2"] == 1

    # Batch edit: also add to one, remove from one, move to one (replaces all).
    batch = f"/emitters/{e['id']}/modes/batch-edit"
    r = editor_client.post(batch, json={"mode_ids": [m["id"]], "fields": {"add_operational_mode_id": track["id"]}})
    assert r.status_code == 200, r.text
    modes = f"/ew-groups/{g['id']}/modes"
    now = next(x for x in editor_client.get(modes).json() if x["id"] == m["id"])
    assert now["operational_mode_ids"] == [search["id"], sub["id"], track["id"]]
    editor_client.post(batch, json={"mode_ids": [m["id"]], "fields": {"remove_operational_mode_id": search["id"]}})
    now = next(x for x in editor_client.get(modes).json() if x["id"] == m["id"])
    assert (now["operational_mode_ids"], now["operational_mode_id"]) == ([sub["id"], track["id"]], sub["id"])
    editor_client.post(batch, json={"mode_ids": [m["id"]], "fields": {"operational_mode_id": search["id"]}})
    now = next(x for x in editor_client.get(modes).json() if x["id"] == m["id"])
    assert now["operational_mode_ids"] == [search["id"]]
    other, _, _ = _emitter(editor_client, "Other")
    foreign = editor_client.post(f"/emitters/{other['id']}/operational-modes", json={"name": "F"}).json()
    r = editor_client.post(batch, json={"mode_ids": [m["id"]], "fields": {"add_operational_mode_id": foreign["id"]}})
    assert r.status_code == 404

    # An operational mode deleted: its Modes go to the one above it (once), the rest stay.
    editor_client.patch(f"{modes}/{m['id']}", json={"operational_mode_ids": [sub["id"], track["id"], search["id"]]})
    assert editor_client.delete(f"{url}/{sub['id']}").status_code == 204
    now = next(x for x in editor_client.get(modes).json() if x["id"] == m["id"])
    assert now["operational_mode_ids"] == [track["id"], search["id"]]


def test_the_planner_gets_every_scan_a_mode_can_be_in(editor_client):
    e, g, s = _emitter(editor_client)
    rotate, sector = _scans(editor_client, e)
    url = f"/emitters/{e['id']}/operational-modes"
    search = editor_client.post(url, json={"name": "SEARCH", "scan_ids": [rotate["id"]]}).json()
    track = editor_client.post(url, json={"name": "TRACK", "scan_ids": [sector["id"], rotate["id"]]}).json()
    below = editor_client.post(url, json={"name": "Track 2", "parent_id": track["id"]}).json()
    _mode(editor_client, g, s, "Both", operational_mode_ids=[search["id"], below["id"]])
    _mode(editor_client, g, s, "Own", operational_mode_ids=[search["id"], track["id"]], scan_id=sector["id"])

    _v, plan = _coverage(editor_client, e, "Many")
    both = plan["Both"]
    assert both["operational_mode"] == "SEARCH; TRACK › Track 2"
    assert both["operational_modes"] == ["SEARCH", "TRACK › Track 2"]
    assert [(x["scan"]["name"], x["scan_from_operational"]) for x in both["scans"]] == [("Rotate", "SEARCH"), ("Sector", "TRACK")]
    assert (both["scan"]["name"], both["scan_from"]) == ("Rotate", "operational")
    # Its own scan: only that one.
    assert [(x["scan"]["name"], x["scan_from"]) for x in plan["Own"]["scans"]] == [("Sector", "mode")]


def test_the_lists_are_versioned_compared_reverted_and_duplicated(editor_client):
    e, g, s = _emitter(editor_client)
    rotate, sector = _scans(editor_client, e)
    url = f"/emitters/{e['id']}/operational-modes"
    search = editor_client.post(url, json={"name": "SEARCH", "scan_ids": [rotate["id"]]}).json()
    track = editor_client.post(url, json={"name": "TRACK"}).json()
    m = _mode(editor_client, g, s, "M", operational_mode_ids=[search["id"]])
    v1 = editor_client.post(f"/emitters/{e['id']}/versions", json={"change_summary": "v1"}).json()

    editor_client.patch(f"{url}/{search['id']}", json={"scan_ids": [rotate["id"], sector["id"]]})
    editor_client.patch(f"/ew-groups/{g['id']}/modes/{m['id']}", json={"operational_mode_ids": [search["id"], track["id"]]})
    v2 = editor_client.post(f"/emitters/{e['id']}/versions", json={"change_summary": "v2"}).json()
    diff = editor_client.get(f"/emitters/{e['id']}/versions/{v2['version_number']}/diff").json()["entries"]
    seen = {(d["scope"], d["label"], d["old_value"], d["new_value"]) for d in diff}
    assert ("Operational mode 'SEARCH'", "Scan", "Rotate", "Rotate, Sector") in seen
    assert ("Mode 'M'", "Operational mode", "SEARCH", "SEARCH, TRACK") in seen

    copy = editor_client.post(f"/emitters/{e['id']}/duplicate", json={"new_name": "MFR copy"}).json()
    ops = {x["name"]: x for x in editor_client.get(f"/emitters/{copy['id']}/operational-modes").json()}
    scans = {x["name"]: x["id"] for x in editor_client.get(f"/emitters/{copy['id']}/scans").json()}
    assert ops["SEARCH"]["scan_ids"] == [scans["Rotate"], scans["Sector"]]
    [copy_group] = editor_client.get(f"/emitters/{copy['id']}/ew-groups").json()
    [copy_mode] = editor_client.get(f"/ew-groups/{copy_group['id']}/modes").json()
    assert copy_mode["operational_mode_ids"] == [ops["SEARCH"]["id"], ops["TRACK"]["id"]]

    assert editor_client.post(f"/emitters/{e['id']}/versions/{v1['version_number']}/revert").status_code == 200
    rows = {x["name"]: x for x in editor_client.get(url).json()}
    assert rows["SEARCH"]["scan_ids"] == [rotate["id"]]
    now = next(x for x in editor_client.get(f"/ew-groups/{g['id']}/modes").json() if x["id"] == m["id"])
    assert now["operational_mode_ids"] == [search["id"]]
