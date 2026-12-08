"""The model's reply read as JSON: a code block inside an answer's text must
not be mistaken for the reply itself."""

import json

import pytest
from pydantic import BaseModel

from app.services.llm_client import LlmError, _parse


class Step(BaseModel):
    action: str
    answer: str | None = None


ANSWER = "The PRI steps:\n```\n800\n860\n920\n```\nA 3-step stagger."


def test_plain_json():
    assert _parse('{"action": "answer", "answer": "ok"}', Step).answer == "ok"


def test_code_block_inside_the_answer_is_kept():
    reply = _parse(json.dumps({"action": "answer", "answer": ANSWER}), Step)
    assert reply.answer == ANSWER


def test_whole_reply_fenced():
    content = "```json\n" + json.dumps({"action": "answer", "answer": "ok"}) + "\n```"
    assert _parse(content, Step).answer == "ok"


def test_whole_reply_fenced_with_a_code_block_inside():
    content = "```json\n" + json.dumps({"action": "answer", "answer": ANSWER}) + "\n```"
    assert _parse(content, Step).answer == ANSWER


def test_chatty_reply_with_a_code_block_inside():
    content = "Here it is: " + json.dumps({"action": "answer", "answer": ANSWER}) + " Hope that helps."
    assert _parse(content, Step).answer == ANSWER


def test_no_json_at_all():
    with pytest.raises(LlmError, match="expected form"):
        _parse("I can't help with that.", Step)


def test_incomplete():
    with pytest.raises(LlmError, match="incomplete"):
        _parse('{"answer": "no action"}', Step)
