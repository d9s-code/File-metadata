"""Every comment in a JSON import file, wherever it is, and what it's about. A comment is any key with "comment" in its
name ("rf-comments", "general_comment", "comments"), or an entry whose sub_kind / kind / type says comment
({"sub_kind": "pri-comments", "value": "…"}); its text a string, a list of them, or an object with text / value /
comment / body. What it's about comes from its own name first (rf, pri or prf, pw or pd, scan, general), else from where
it sits (an RF group's values: RF; a sequence: that sequence), else it's general. Where: in a parametric set, that set
(its Source), else the file (the Emitter)."""

import re

from pydantic import BaseModel

PARAMETERS = ("rf", "pri", "pw", "scan", "sequence")

_WORDS = {
    "rf": "rf",
    "freq": "rf",
    "frequency": "rf",
    "pri": "pri",
    "prf": "pri",
    "pw": "pw",
    "pd": "pw",
    "pulsewidth": "pw",
    "scan": "scan",
    "general": "general",
    "overall": "general",
    "emitter": "general",
}
_GROUP_KIND = {"rf": "rf", "pri": "pri", "pw_pd": "pw", "pw": "pw", "pd": "pw", "scan": "scan"}


class ImportComment(BaseModel):
    text: str
    # rf, pri, pw, scan, sequence — or None: general (it goes on the Emitter).
    parameter: str | None = None
    # The parametric set it's in (its Source), if any.
    set_name: str | None = None
    # A sequence's name, when it's about one.
    sequence: str | None = None
    # Where in the file, in words: "SET-1 › rf group › rf-comments".
    where: str


def _about(name: str) -> str | None:
    """rf / pri / pw / scan / general, from a key or kind like "rf-comments" or "PulseWidth_Comment"; None: it doesn't say."""
    for word in re.split(r"[^a-z0-9]+", name.lower().replace("pulse-width", "pulsewidth").replace("pulse_width", "pulsewidth")):
        if word in _WORDS:
            return _WORDS[word]
    return None


def _texts(value) -> list[str]:
    if isinstance(value, str):
        return [value.strip()] if value.strip() else []
    if isinstance(value, list):
        return [t for v in value for t in _texts(v)]
    if isinstance(value, dict):
        for k in ("text", "value", "comment", "body", "note"):
            if k in value:
                return _texts(value[k])
        return [t for v in value.values() for t in _texts(v)]
    return []


def _is_comment_name(name) -> bool:
    return isinstance(name, str) and "comment" in name.lower()


def find_comments(file: dict) -> list[ImportComment]:
    """Every comment in one file of the import, once each, in file order."""
    found: list[ImportComment] = []
    seen: set[tuple] = set()

    def add(texts: list[str], label: str, ctx: dict):
        about = _about(label)
        parameter = ctx["param"] if about is None else (None if about == "general" else about)
        for t in texts:
            key = (t, parameter, ctx["set"], ctx["sequence"])
            if key in seen:
                continue
            seen.add(key)
            found.append(
                ImportComment(
                    text=t,
                    parameter=parameter,
                    set_name=ctx["set"],
                    sequence=ctx["sequence"] if parameter == "sequence" else None,
                    where=" › ".join([*ctx["path"], label]),
                )
            )

    def walk(node, ctx: dict):
        if isinstance(node, list):
            for item in node:
                walk(item, ctx)
            return
        if not isinstance(node, dict):
            return
        # An entry that is a comment: {"sub_kind": "rf-comments", "value": "…"}.
        kind = next((node.get(k) for k in ("sub_kind", "kind", "type") if _is_comment_name(node.get(k))), None)
        if kind:
            add(_texts({k: v for k, v in node.items() if k not in ("sub_kind", "kind", "type")}), kind, ctx)
            return
        ctx = dict(ctx)
        if ctx["set"] is None and "set_id" in node and ("groups" in node or "signal-type" in node):
            ctx["set"] = str(node.get("set_id"))
            ctx["param"] = None
            ctx["path"] = [*ctx["path"], ctx["set"]]
        if node.get("type") == "independent" and node.get("kind") in _GROUP_KIND:
            ctx["param"] = _GROUP_KIND[node["kind"]]
            ctx["path"] = [*ctx["path"], f"{node['kind']} group"]
        elif node.get("type") == "sequence":
            ctx["param"] = "sequence"
            ctx["sequence"] = str(node.get("name") or "unnamed")
            ctx["path"] = [*ctx["path"], f"sequence {ctx['sequence']}"]
        for k, v in node.items():
            if _is_comment_name(k):
                add(_texts(v), k, ctx)
            else:
                walk(v, ctx)

    walk(file, {"set": None, "param": None, "sequence": None, "path": []})
    return found
