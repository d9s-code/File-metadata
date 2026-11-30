"""An operational mode's scans and a Mode's operational modes, as lists.

Each is kept as a list of ids, in order (scan_ids, operational_mode_ids); the
single scan_id / operational_mode_id beside it is the first of the list, kept
for what reads one. Read and write them through here, so the two never
disagree; a version saved before the lists has only the single one."""

from collections.abc import Iterable
from uuid import UUID

from sqlalchemy import Text
from sqlalchemy.dialects.postgresql import array


def id_list(values: Iterable | None) -> list[str]:
    """Ids as strings, each once, in order; blanks left out."""
    out: list[str] = []
    for v in values or []:
        s = str(v) if v else ""
        if s and s not in out:
            out.append(s)
    return out


def scans_of(row) -> list[str]:
    """An operational mode's (or its snapshot's) scans, in order."""
    get = row.get if isinstance(row, dict) else lambda k, d=None: getattr(row, k, d)
    ids = get("scan_ids")
    if ids:
        return id_list(ids)
    single = get("scan_id")
    return [str(single)] if single else []


def operational_modes_of(row) -> list[str]:
    """A Mode's (or its snapshot's) operational modes, in order."""
    get = row.get if isinstance(row, dict) else lambda k, d=None: getattr(row, k, d)
    ids = get("operational_mode_ids")
    if ids:
        return id_list(ids)
    single = get("operational_mode_id")
    return [str(single)] if single else []


def set_scans(row, ids: Iterable | None) -> None:
    row.scan_ids = id_list(ids)
    row.scan_id = UUID(row.scan_ids[0]) if row.scan_ids else None


def set_operational_modes(mode, ids: Iterable | None) -> None:
    mode.operational_mode_ids = id_list(ids)
    mode.operational_mode_id = UUID(mode.operational_mode_ids[0]) if mode.operational_mode_ids else None


def any_of(column, ids: Iterable) -> object:
    """A filter: the JSON list holds any of these ids."""
    return column.has_any(array([str(i) for i in ids], type_=Text))
