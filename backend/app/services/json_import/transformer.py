import math
from datetime import datetime, date
from typing import Any, Dict, List

from app.schemas.import_batch import ImportPayload, ParametricSetImport
from app.schemas.mode_element import ModeElementCreate, ElementType
from app.schemas.parameter_sequence import ParameterSequenceCreate, ParameterSequenceStepIn
from app.core.enums import ElementType as CoreElementType
from app.services.json_import.comments import find_comments


def _parse_date_last_updated(raw: str | None) -> date | None:
    """Parses "10-06-2015 17:19:28 GMT" -> date(2015, 6, 10). Returns None
    (rather than silently defaulting to today) when the value is missing or
    malformed, so the caller can decide the right fallback."""
    if not raw:
        return None
    date_str = raw.split(" ")[0]
    try:
        return datetime.strptime(date_str, "%d-%m-%Y").date()
    except ValueError:
        return None


# JSON step key(s) -> (single-value field, range min field, range max field).
_STEP_JSON_KEYS: dict[str, tuple[str, str, str]] = {
    "pri-value": ("pri_us", "pri_min_us", "pri_max_us"),
    "rf-value": ("rf_mhz", "rf_min_mhz", "rf_max_mhz"),
    "pw-value": ("pw_us", "pw_min_us", "pw_max_us"),
}


def _number(raw) -> float | None:
    """A value as a finite float; None when it's missing or isn't a number
    (e.g. "N/A", "", "inf")."""
    if raw is None or isinstance(raw, bool):
        return None
    try:
        value = float(raw)
    except (TypeError, ValueError):
        return None
    return value if math.isfinite(value) else None


def _json_range(step: dict, key: str) -> tuple[float, float] | None:
    """A step's {"min", "max"} for one parameter, as floats, low to high. PW
    may come in as "pd-value" (pulse duration). None when it's missing or
    either end isn't a number — the step then just doesn't set it."""
    value = step.get(key)
    if value is None and key == "pw-value":
        value = step.get("pd-value")
    if not isinstance(value, dict) or "min" not in value or "max" not in value:
        return None
    lo, hi = _number(value["min"]), _number(value["max"])
    if lo is None or hi is None:
        return None
    return min(lo, hi), max(lo, hi)


def _step_number(step: dict) -> int | None:
    """A step's "step-num" as a whole number ("7" and "7.0" both give 7);
    None when it's missing or isn't a whole number."""
    raw = step.get("step-num")
    try:
        value = float(raw)
    except (TypeError, ValueError):
        return None
    return int(value) if value.is_integer() else None


def _number_steps(entries: list[tuple[dict, dict]]) -> list[tuple[int, dict]]:
    """Gives each parsed step entry its step number, merging entries that
    share one. `entries` are (raw step, {json key: (min, max)}) in file order.

    - Every entry numbered, each parameter at most once per number: entries
      with the same number are one step, split across rows (e.g. a row for
      its PRI, another for its RF) — merged.
    - Otherwise the numbers don't identify steps (missing, not whole
      numbers, restarting, or a parameter repeated under one number): steps
      are numbered by their position in the file instead.
    """
    numbers = [_step_number(raw) for raw, _ in entries]
    if all(n is not None for n in numbers):
        merged: dict[int, dict] = {}
        conflict = False
        for n, (_, params) in zip(numbers, entries):
            step = merged.setdefault(n, {})
            if step.keys() & params.keys():
                conflict = True
                break
            step.update(params)
        if not conflict:
            return sorted(merged.items())
    return [(position, params) for position, (_, params) in enumerate(entries, start=1)]


# A group's "kind" as it's said in a note.
_KIND_NAME = {"rf": "RF", "pri": "PRI", "pw_pd": "PW"}


def _reason(exc: Exception) -> str:
    """An error in a line, without pydantic's links and repeated headers."""
    errors = getattr(exc, "errors", None)
    if callable(errors):
        messages = [str(e.get("msg")) for e in errors() if isinstance(e, dict) and e.get("msg")]
        if messages:
            return "; ".join(messages)
    text = str(exc)
    return text.splitlines()[0] if text else exc.__class__.__name__


def _sequence_steps(raw_steps: list[dict]) -> list[ParameterSequenceStepIn]:
    entries = [(raw, {key: rng for key in _STEP_JSON_KEYS if (rng := _json_range(raw, key))}) for raw in raw_steps]
    # A row with no RF/PRI/PW value carries nothing to import.
    entries = [(raw, params) for raw, params in entries if params]
    numbered = _number_steps(entries)

    # A sequence that steps through more than one parameter type (e.g. RF
    # and PRI together) keeps each step's min/max; a single-parameter one
    # keeps one value per step.
    present = {key for _, params in numbered for key in params}
    keep_ranges = len(present) > 1

    steps = []
    for order, params in numbered:
        step_data: dict[str, Any] = {"order": order}
        for key, (v_min, v_max) in params.items():
            point_field, min_field, max_field = _STEP_JSON_KEYS[key]
            if abs(v_min - v_max) < 0.001:
                step_data[point_field] = v_min
            elif keep_ranges:
                step_data[min_field] = v_min
                step_data[max_field] = v_max
            else:
                step_data[point_field] = (v_min + v_max) / 2
        steps.append(ParameterSequenceStepIn(**step_data))
    return steps


def transform_json_to_payload(
    json_data: List[Dict[str, Any]],
    *,
    override_source_date: date | None = None,
    skipped: list[str] | None = None,
) -> ImportPayload:
    """
    Transforms the JSON format into our internal ImportPayload.

    JSON structure (one per file):
    {
        "file": str,
        "notation": str,
        "parametric_sets": [
            {
                "set_name": str,
                "date_last_updated": str (DD-MM-YYYY HH:MM:SS GMT),
                "groups": [
                    {"type": "sequence", "name": str, "steps": [...]},
                    {"type": "independent", "kind": "rf", "values": [...]}
                ]
            }
        ]
    }

    "date_last_updated" lives on each parametric set, not on the file as a
    whole — read per-set below, not once for the whole file. If a set has no
    parseable date of its own, `override_source_date` (typed in manually at
    import time) is used; failing that, today's date is the last resort.

    What can't be read is left out instead of failing the whole file, and
    said in `skipped` (when given): a sequence with no step that has an RF,
    PRI or PW; an element whose value isn't a number (or is otherwise
    invalid); a parametric set left with nothing. A step value that isn't a
    number is dropped from its step, and a min above its max is swapped.
    """
    notes: list[str] = skipped if skipped is not None else []
    if not json_data:
        raise ValueError("JSON data is empty")

    # We take the first file in the list as the document
    first_file = json_data[0]

    # Every comment in the file: a set's parameter comments go with its Source, the rest on the Emitter.
    comments = find_comments(first_file) if isinstance(first_file, dict) else []
    general_comments = [c for c in comments if c.parameter is None]

    parametric_sets = []
    
    for pset_json in first_file.get("parametric_sets", []):
        elements = []
        sequences = []
        source_description = pset_json.get("signal-type")
        set_name = pset_json.get("set_id")
        
        for group in pset_json.get("groups", []):
            if not isinstance(group, dict):
                continue
            if group.get("type") == "sequence":
                # Map to ParameterSequenceCreate
                steps = []
                raw_steps = group.get("steps", [])
                # JSON format can provide steps as a single object or a list of objects
                if isinstance(raw_steps, dict):
                    steps_to_process = [raw_steps]
                elif isinstance(raw_steps, list):
                    steps_to_process = raw_steps
                else:
                    steps_to_process = []

                where = f"Sequence '{group.get('name') or 'unnamed'}' in '{set_name}'"
                try:
                    steps = _sequence_steps([step for step in steps_to_process if isinstance(step, dict)])
                    if not steps:
                        notes.append(f"{where}: no step has an RF, PRI or PW — left out")
                        continue
                    sequences.append(ParameterSequenceCreate(
                        label=group.get("name"),
                        steps=steps,
                        sort_order=group.get("index", 0)
                    ))
                except (ValueError, TypeError) as exc:
                    notes.append(f"{where}: couldn't be read ({_reason(exc)}) — left out")

            elif group.get("type") == "independent":
                kind = group.get("kind")
                values = group.get("values", [])
                
                target_type = None
                if kind == "rf": target_type = ElementType.rf
                elif kind == "pri": target_type = ElementType.pri
                elif kind == "pw_pd": target_type = ElementType.pw
                
                if target_type:
                    for val_obj in values:
                        try:
                            sub_kind = val_obj.get("sub_kind")
                            val = val_obj.get("value")
                        
                            if not val: continue

                            if sub_kind in ["rf-legacy-term", "pri-legacy-term"]:
                                if not source_description or source_description == pset_json.get("signal-type"):
                                    source_description = str(val)
                                continue

                            if sub_kind in ["prf-typical", "prf-most-prob-values", "prf-extreme"]:
                                continue

                            # Override target type if sub_kind implies a different element type
                            # e.g. scan-primary-typical -> scan
                            effective_target_type = target_type
                            if "scan" in sub_kind:
                                effective_target_type = CoreElementType.scan

                            # Mapping subtype to variant
                            variant = "discrete"
                            if sub_kind:
                                sub_kind_lower = sub_kind.lower()
                                if any(x in sub_kind_lower for x in ["most-prob-values", "most_probable", "most-prob"]):
                                    variant = "most_probable"
                                elif "extreme" in sub_kind_lower:
                                    variant = "extreme"
                                elif "typical" in sub_kind_lower:
                                    variant = "typical"
                                elif "discrete" in sub_kind_lower:
                                    variant = "discrete"

                            if isinstance(val, dict):
                                actual_val = val
                                if "value" in val and isinstance(val["value"], dict):
                                    actual_val = val["value"]
                                
                                # Case 1: The value is a list of items (like pri-values)
                                if "value" in val and isinstance(val["value"], list):
                                    for item in val["value"]:
                                        item_min = float(item.get("min", 0))
                                        item_max = float(item.get("max", 0))
                                    
                                        el = ModeElementCreate(
                                            element_type=effective_target_type,
                                            value_min=item_min,
                                            value_max=item_max,
                                            variant=variant,
                                            label=sub_kind if sub_kind not in ["rf-typical", "rf-most-prob-values", "pri-typical", "pri-values", "pd-typical", "pd-most-prob-values"] else None
                                        )
                                        elements.append(el)
                                # Case 2: The value is a single range/dict
                                else:
                                    v_min = float(actual_val.get("min", 0))
                                    v_max = float(actual_val.get("max", 0))

                                    el = ModeElementCreate(
                                        element_type=effective_target_type,
                                        value_min=v_min,
                                        value_max=v_max,
                                        variant=variant,
                                        label=sub_kind if sub_kind not in ["rf-typical", "rf-most-prob-values", "pri-typical", "pri-values", "pd-typical", "pd-most-prob-values"] else None
                                    )
                                    elements.append(el)
                            elif isinstance(val, (int, float, str)):
                                # This handles single value scalars if they appear
                                try:
                                    v_val = float(val)
                                    el = ModeElementCreate(
                                        element_type=effective_target_type,
                                        value_min=v_val,
                                        value_max=v_val,
                                        variant=variant,
                                        label=sub_kind if sub_kind not in ["rf-typical", "rf-most-prob-values", "pri-typical", "pri-values", "pd-typical", "pd-most-prob-values"] else None
                                    )
                                    elements.append(el)
                                except (ValueError, TypeError):
                                    # Skip non-numeric values as they cannot be ModeElements
                                    continue
                        except (ValueError, TypeError, AttributeError) as exc:
                            what = val_obj.get("sub_kind") if isinstance(val_obj, dict) else None
                            notes.append(
                                f"An {_KIND_NAME.get(kind, str(kind))} element{f' ({what})' if what else ''} in '{set_name}': "
                                f"couldn't be read ({_reason(exc)}) — left out"
                            )

        source_date = (
            override_source_date
            or _parse_date_last_updated(pset_json.get("date_last_updated"))
            or date.today()
        )
        own = [c for c in comments if c.parameter is not None and c.set_name == str(set_name)]
        if not elements and not sequences:
            notes.append(f"Parametric set '{set_name}': nothing in it could be read — left out")
            # Its comments aren't lost: they go on the Emitter.
            general_comments += own
            continue
        parametric_sets.append(ParametricSetImport(
            source_name=pset_json.get("set_id"),
            source_description=source_description,
            source_date=source_date,
            elements=elements,
            sequences=sequences,
            comments=own,
        ))

    return ImportPayload(
        document_name=first_file.get("file"),
        document_reference=first_file.get("notation"),
        parametric_sets=parametric_sets,
        general_comments=general_comments,
    )
