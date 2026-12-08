"""The AI's synopsis of an Emitter: written in the background from everything it has, edited, put back, rewritten
with the edits kept, out of date when its data changes, and read by the chat."""

from datetime import UTC, datetime, timedelta

from app.config import settings
from app.models.emitter_synopsis import EmitterSynopsis
from app.services import synopsis_service
from tests.integration.test_ai_review_api import fake_llm  # noqa: F401  (fixture)

SECTIONS = ["overview", "parameters", "operational_modes", "not_placed", "open_questions"]


def _emitter(client, sources=2, description="", name="Synopsis Radar"):
    e = client.post("/emitters", json={"name": name}).json()
    srcs = []
    for i in range(sources):
        s = client.post(
            f"/emitters/{e['id']}/sources",
            json={"name": f"Sheet {chr(65 + i)}", "source_date": f"2024-0{1 + i % 9}-01", "description": description or f"Sheet {i}: RF 9400 MHz"},
        ).json()
        srcs.append(s)
    client.post(f"/emitters/{e['id']}/sources/{srcs[0]['id']}/notes", json={"body": "PRI given as pd-value."})
    client.post(f"/emitters/{e['id']}/notes", json={"body": "Naval fire control."})
    client.post(f"/emitters/{e['id']}/operational-modes", json={"name": "TRACK", "plan": {"rf": [{"min": 9400, "max": 9450}]}})
    client.post(f"/emitters/{e['id']}/ai-corrections", json={"body": "Sheet B is the export variant."})
    return e, srcs


def _texts(*extra):
    return [{"text": t} for t in extra] + [{"text": f"The {k} section."} for k in SECTIONS[len(extra):]]


def test_without_a_model_it_says_so(editor_client):
    e, _ = _emitter(editor_client)
    got = editor_client.get(f"/emitters/{e['id']}/synopsis").json()
    assert got["status"] == "none" and got["ai_enabled"] is False and got["sections"] == []
    resp = editor_client.post(f"/emitters/{e['id']}/synopsis/write")
    assert resp.status_code == 503 and "LLM_BASE_URL" in resp.json()["detail"]


def test_it_reads_everything_and_writes_each_section(editor_client, viewer_client, fake_llm):  # noqa: F811
    e, srcs = _emitter(editor_client)
    assert viewer_client.post(f"/emitters/{e['id']}/synopsis/write").status_code == 403
    fake_llm.replies = _texts("Synopsis Radar is a naval fire-control radar; Sheet A gives RF 9400 MHz, Sheet B 9999 MHz.")
    resp = editor_client.post(f"/emitters/{e['id']}/synopsis/write")
    assert resp.status_code == 202, resp.text

    got = viewer_client.get(f"/emitters/{e['id']}/synopsis").json()
    assert got["status"] == "done", got
    assert [s["key"] for s in got["sections"]] == SECTIONS
    assert [s["title"] for s in got["sections"]] == ["Overview", "Parameters", "Operational modes", "Not placed", "Open questions"]
    overview = got["sections"][0]
    assert overview["flagged"] == ["9999"]  # in nothing it read
    assert {"text": "Sheet A", "url": f"/emitters/{e['id']}?tab=setup&source={srcs[0]['id']}"} in overview["links"]
    assert got["read_counts"]["sources"] == 2 and got["read_counts"]["source_notes"] == 1
    assert got["read_counts"]["operational_modes"] == 1 and got["read_counts"]["corrections"] == 1
    assert got["changed_since"] == [] and got["written_by_name"] == "editor_t"
    assert got["meta"]["calls"] == 5 and got["meta"]["read_in"] == 0 and got["meta"]["model"] == "fake-gemma"

    # One call per section, each with the whole Emitter: Sources in full (they fit), comments, operational modes,
    # corrections — and the sections written before it.
    assert len(fake_llm.requests) == 5
    first, last = (r["messages"][1]["content"] for r in (fake_llm.requests[0], fake_llm.requests[-1]))
    for text in (first, last):
        assert "Its 2 Sources, in full:" in text and "Source Sheet A" in text and "PRI given as pd-value." in text
        assert "Naval fire control." in text and "- TRACK [" in text and "RF 9400–9450 MHz" in text
        assert "Sheet B is the export variant." in text
    assert 'Write the section "Overview"' in first
    assert "The sections you wrote so far:" in last and "[Not placed]\nThe not_placed section." in last
    assert fake_llm.requests[0]["max_tokens"] == settings.llm_synopsis_max_tokens


def test_edit_put_back_out_of_date_rewrite_with_the_edits_and_restore(editor_client, fake_llm):  # noqa: F811
    e, srcs = _emitter(editor_client)
    fake_llm.replies = _texts("First overview, 9999 MHz.")
    editor_client.post(f"/emitters/{e['id']}/synopsis/write")
    base = f"/emitters/{e['id']}/synopsis"

    got = editor_client.patch(f"{base}/sections/overview", json={"text": "A naval fire-control radar; Sheet A is the one to trust."}).json()
    s = got["sections"][0]
    assert s["text"].startswith("A naval") and s["written_text"] == "First overview, 9999 MHz."
    assert s["edited_by_name"] == "editor_t" and s["flagged"] == []
    assert editor_client.patch(f"{base}/sections/nope", json={"text": "x"}).status_code == 404

    back = editor_client.post(f"{base}/sections/overview/revert").json()["sections"][0]
    assert back["text"] == "First overview, 9999 MHz." and back["edited_by_name"] is None and back["written_text"] is None
    assert back["flagged"] == ["9999"]  # the AI's text is checked again
    editor_client.patch(f"{base}/sections/overview", json={"text": "A naval fire-control radar; Sheet A is the one to trust."})

    # What it read changes: it says what.
    editor_client.post(f"/emitters/{e['id']}/sources/{srcs[1]['id']}/notes", json={"body": "Seen once."})
    editor_client.post(f"/emitters/{e['id']}/ai-corrections", json={"body": "TRACK is the only mode."})
    assert editor_client.get(base).json()["changed_since"] == ["comments and notes", "corrections"]

    # Rewritten: the edited section is given to it, and stays as the analyst wrote it — the AI's new version is
    # offered beside it. The one before is kept to go back to.
    fake_llm.requests.clear()
    fake_llm.replies = _texts("Second overview, 7777 MHz.")
    editor_client.post(f"{base}/write")
    got = editor_client.get(base).json()
    assert got["status"] == "done" and got["changed_since"] == [] and got["previous_written_at"]
    ov = got["sections"][0]
    assert ov["text"].startswith("A naval") and ov["edited_by_name"] == "editor_t"
    assert ov["new_ai_version"] is True and ov["written_text"] == "Second overview, 7777 MHz." and ov["written_flagged"] == ["7777"]
    assert got["sections"][1]["text"] == "The parameters section." and got["sections"][1]["new_ai_version"] is False
    sent = fake_llm.requests[0]["messages"][1]["content"]
    assert "The analysts edited these sections of the last synopsis" in sent
    assert "[Overview]\nA naval fire-control radar; Sheet A is the one to trust." in sent
    assert "Seen once." in sent and "TRACK is the only mode." in sent
    # Kept: the AI's new version set aside.
    kept = editor_client.post(f"{base}/sections/overview/keep").json()["sections"][0]
    assert kept["new_ai_version"] is False and kept["text"].startswith("A naval")

    restored = editor_client.post(f"{base}/restore").json()
    assert restored["sections"][0]["written_text"] == "First overview, 9999 MHz."
    assert restored["changed_since"] == ["comments and notes", "corrections"]
    # And back again: the rewrite was kept in its place; its new version taken.
    editor_client.post(f"{base}/restore")
    took = editor_client.post(f"{base}/sections/overview/revert").json()["sections"][0]
    assert took["text"] == "Second overview, 7777 MHz." and took["edited_by_name"] is None and took["flagged"] == ["7777"]

    audit = editor_client.get(f"/audit-log?emitter_id={e['id']}").json()
    rows = audit["items"] if isinstance(audit, dict) else audit
    summaries = [r["summary"] for r in rows]
    assert any("Edited 'Overview' in the synopsis of Emitter 'Synopsis Radar'" in x for x in summaries)
    assert any("Had the AI rewrite the synopsis" in x for x in summaries)


def test_many_sources_are_read_a_few_at_a_time(editor_client, fake_llm, monkeypatch):  # noqa: F811
    monkeypatch.setattr(synopsis_service, "_budget", lambda db: 6_000)
    e, _ = _emitter(editor_client, sources=6, description="A long datasheet. " * 90)
    # Notes for each Source read, then the sections. Sheet F is left out of the notes: it's kept, cut short.
    fake_llm.replies = [
        {"sources": [{"name": "Sheet A", "notes": "A: RF 9400 MHz."}, {"name": "Sheet B", "notes": "B: export."}]},
        {"sources": [{"name": "Sheet C", "notes": "C: PRI 800 µs."}, {"name": "Sheet D", "notes": "D: PW 1 µs."}]},
        {"sources": [{"name": "Sheet E", "notes": "E: scan 4 s."}]},
        *_texts(),
    ]
    editor_client.post(f"/emitters/{e['id']}/synopsis/write")
    got = editor_client.get(f"/emitters/{e['id']}/synopsis").json()
    assert got["status"] == "done", got
    assert got["meta"]["read_in"] == 3 and got["meta"]["calls"] == 8

    reads = [r["messages"][1]["content"] for r in fake_llm.requests[:3]]
    assert all("take notes on each" in r and "Sheet B is the export variant." in r and "- TRACK [" in r for r in reads)
    assert "Source Sheet A" in reads[0] and "Source Sheet B" in reads[0] and "Source Sheet C" not in reads[0]
    assert fake_llm.requests[0]["response_format"]["json_schema"]["name"] == "_ReadBatch"
    written = fake_llm.requests[3]["messages"][1]["content"]
    assert "Notes taken on each of its 6 Sources:" in written
    assert "Source Sheet C:\nC: PRI 800 µs." in written
    assert "Source Sheet F:\nSource Sheet F [" in written  # not in its notes: as it is


def test_a_failure_is_kept_and_a_run_cut_short_is_shown_as_failed(editor_client, fake_llm, db_session):  # noqa: F811
    e, _ = _emitter(editor_client)
    fake_llm.raw_content = "Sorry, I can't."
    editor_client.post(f"/emitters/{e['id']}/synopsis/write")
    got = editor_client.get(f"/emitters/{e['id']}/synopsis").json()
    assert got["status"] == "failed" and "expected form" in got["error"] and got["sections"] == []

    row = db_session.query(EmitterSynopsis).filter_by(emitter_id=e["id"]).one()
    row.status = "running"
    row.updated_at = datetime.now(UTC)
    db_session.commit()
    assert editor_client.post(f"/emitters/{e['id']}/synopsis/write").status_code == 409
    got = editor_client.get(f"/emitters/{e['id']}/synopsis").json()
    assert got["status"] == "running"

    row.updated_at = datetime.now(UTC) - timedelta(hours=1)
    db_session.commit()
    got = editor_client.get(f"/emitters/{e['id']}/synopsis").json()
    assert got["status"] == "failed" and "cut short" in got["error"]


def test_the_chat_reads_the_synopsis(editor_client, fake_llm):  # noqa: F811
    e, _ = _emitter(editor_client)
    fake_llm.replies = _texts("A naval radar.")
    editor_client.post(f"/emitters/{e['id']}/synopsis/write")
    editor_client.patch(f"/emitters/{e['id']}/synopsis/sections/open_questions", json={"text": "Is Sheet B the export variant?"})
    editor_client.post(f"/emitters/{e['id']}/notes", json={"body": "One more."})

    fake_llm.requests.clear()
    fake_llm.replies = [
        {"action": "get_emitter", "target": "Synopsis Radar"},
        {"action": "get_synopsis", "target": "Synopsis Radar"},
        {"action": "answer", "answer": "Done."},
    ]
    body = editor_client.post("/ai/chat", json={"messages": [{"role": "user", "content": "Sum up Synopsis Radar"}]}).json()
    about, synopsis = (r["messages"][-1]["content"] for r in fake_llm.requests[1:3])
    assert "A synopsis was written" in about and "get_synopsis to read it" in about
    assert "Synopsis of Synopsis Radar [" in synopsis and "out of date: its comments and notes changed since" in synopsis
    assert "[Overview]\nA naval radar." in synopsis
    assert "[Open questions (edited by the analyst editor_t)]\nIs Sheet B the export variant?" in synopsis
    assert "Sheet B is the export variant." in synopsis  # the corrections, with it
    assert [s["label"] for s in body["steps"]] == ["Emitter Synopsis Radar", "Synopsis of Synopsis Radar"]

    other = editor_client.post("/emitters", json={"name": "Bare Radar"}).json()
    fake_llm.requests.clear()
    fake_llm.replies = [{"action": "get_synopsis", "target": "Bare Radar"}, {"action": "answer", "answer": "None."}]
    editor_client.post("/ai/chat", json={"messages": [{"role": "user", "content": "Sum up Bare Radar"}]})
    assert "No synopsis of Bare Radar" in fake_llm.requests[1]["messages"][-1]["content"]
    assert other["id"]
