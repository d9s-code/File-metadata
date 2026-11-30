"""Discard on an MDF and a Platform: what "Not saved" lists, put back as the
latest saved version had it — pins, dwell files, a Platform's own exported
fields — audited; refused with nothing saved or nothing to discard."""

from tests.integration.test_emitter_report_api import FIXED, _emitter, _platform
from tests.integration.test_mdf_plan_api import _save


def _unsaved(client, kind, item_id):
    return client.get(f"/{kind}/{item_id}/unsaved").json()["entries"]


def test_discard_an_mdf(editor_client):
    client = editor_client
    one = _emitter(client, "Disc Radar", None, [("Search", "fixed", FIXED)])
    alpha = _platform(client, "Disc Alpha", one)
    pa = _save(client, "platforms", alpha["id"])
    bravo = _platform(client, "Disc Bravo", one)
    pb = _save(client, "platforms", bravo["id"])
    mdf = client.post("/mdfs", json={"name": "Disc MDF"}).json()
    assert client.post(f"/mdfs/{mdf['id']}/discard").status_code == 409  # nothing saved yet
    client.post(f"/mdfs/{mdf['id']}/links", json={"platform_id": alpha["id"], "platform_version_id": pa["id"]})
    _save(client, "mdfs", mdf["id"])
    assert client.post(f"/mdfs/{mdf['id']}/discard").status_code == 409  # nothing to discard

    # Not saved: Alpha unpinned, Bravo pinned.
    assert client.delete(f"/mdfs/{mdf['id']}/links/{alpha['id']}").status_code == 204
    client.post(f"/mdfs/{mdf['id']}/links", json={"platform_id": bravo["id"], "platform_version_id": pb["id"]})
    assert len(_unsaved(client, "mdfs", mdf["id"])) == 2

    r = client.post(f"/mdfs/{mdf['id']}/discard")
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["back_to_version"] == 1 and len(body["discarded"]) == 2 and body["not_put_back"] == []
    assert _unsaved(client, "mdfs", mdf["id"]) == []
    links = client.get(f"/mdfs/{mdf['id']}/links").json()
    assert [(link["platform_id"], link["platform_version_id"]) for link in links] == [(alpha["id"], pa["id"])]
    audit = client.get("/audit-log", params={"entity_id": mdf["id"]}).json()
    rows = audit["items"] if isinstance(audit, dict) else audit
    assert any("Discarded unsaved changes in MDF 'Disc MDF' — back to v1" in a["summary"] for a in rows)


def test_discard_a_platform(editor_client):
    client = editor_client
    one = _emitter(client, "Disc Radar P", None, [("Search", "fixed", FIXED)])
    two = _emitter(client, "Disc Radar Q", None, [("Track", "fixed", FIXED)])
    p = _platform(client, "Disc Ship", one)
    client.patch(f"/platforms/{p['id']}", json={"hostility": "HOSTILE", "speed_max": 30})
    _save(client, "platforms", p["id"])
    # Not saved: another Emitter pinned, the affiliation and speed changed.
    client.post(f"/platforms/{p['id']}/links", json={"emitter_id": two[0]["id"], "emitter_version_id": two[1]["id"]})
    client.patch(f"/platforms/{p['id']}", json={"hostility": "FRIEND", "speed_max": 45})
    assert len(_unsaved(client, "platforms", p["id"])) >= 3

    r = client.post(f"/platforms/{p['id']}/discard")
    assert r.status_code == 200, r.text
    assert _unsaved(client, "platforms", p["id"]) == []
    got = client.get(f"/platforms/{p['id']}").json()
    assert got["hostility"] == "HOSTILE" and float(got["speed_max"]) == 30
    assert [link["emitter_id"] for link in client.get(f"/platforms/{p['id']}/links").json()] == [one[0]["id"]]
    # Nothing left to discard.
    assert client.post(f"/platforms/{p['id']}/discard").status_code == 409
